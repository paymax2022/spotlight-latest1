// Step 7 (client half) — mapping the aggregate into the screen's existing shape.
//
// Two failure modes are worth more than the happy path here.
//
// The first is a half-deployed plane. The mobile app talks to whichever Next.js host
// EXPO_PUBLIC_API_BASE_URL names; if that host has no /api/v1/home yet, or answers a 404 with
// an HTML error page, or answers the old shape, the dashboard must fall back to the three calls
// it makes today — not render an empty wallet, an empty list and a blank greeting. So the
// payload is validated by structure before a single field is read.
//
// The second is money. A failed wallet read must not render ₦0.00 for a user whose balance
// merely could not be read — the exact thing src/api/wallet.api.ts:26 warns against.
// app/(tabs)/home.tsx already knows how to display `balanceUnavailable`, so both the aggregate
// path and the legacy path in dashboard.api.ts report an outage that way.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isHomePayload, dashboardFromHome, needsWalletFallback } from '@/api/dashboard.aggregate';
import type { HomeResponse } from '@/api/dashboard.aggregate';

const email = 'amina@example.com';

const homePayload = {
  success: true,
  user: { fullName: 'Amara Okafor', phone: '+2348031234567' },
  wallet: { available_kobo: 1250000, currency: 'NGN' },
  recentTransactions: [
    {
      id: 'tx-1', category: 'electricity', status: 'successful', amount_kobo: 500000,
      retail_amount_kobo: 500300, created_at: '2026-12-17T09:00:00.000Z',
      biller: { name: 'IKEDC' }, product: { name: 'PREPAID 5MB' },
    },
  ],
  modules: ['wallet', 'airtime'],
  sections: { profile: 'ok', wallet: 'ok', activity: 'ok', modules: 'ok' },
  degraded: false,
};

describe('isHomePayload — only a real aggregate may skip the legacy path', () => {
  it('accepts the body the route returns', () => {
    assert.equal(isHomePayload(homePayload), true);
  });

  it('rejects the shapes a wrong or half-deployed host produces', () => {
    // A 404 page, an error envelope, an old server, an unexpected array — every one of these
    // would otherwise be read as "the user has no transactions and an empty name".
    for (const v of [
      undefined,
      null,
      '<!DOCTYPE html><html><body>404</body></html>',
      { error: 'Not Found' },
      {},
      [],
      { user: { fullName: 'x' }, recentTransactions: [] },          // no sections
      { sections: {}, user: { fullName: 'x' } },                     // no transactions array
      { sections: {}, recentTransactions: [], user: 'Amara' },       // user is not an object
    ]) {
      assert.equal(isHomePayload(v), false, `must not accept ${JSON.stringify(v) ?? String(v)}`);
    }
  });

  it('rejects an array body that carries every aggregate property', () => {
    // A proxy or a mistuned route can answer a JSON array. Fields on an array still satisfy the
    // per-field checks, so the only thing standing between this and a "valid" payload is the
    // top-level Array.isArray — which the case above (bare []) does not reach.
    const weird: unknown[] = [];
    Object.assign(weird, homePayload);
    assert.equal(isHomePayload(weird), false);
  });
});

describe('dashboardFromHome — money keeps its meaning', () => {
  it('converts kobo to naira once, the way mapWalletFromSupabase does', () => {
    const data = dashboardFromHome(homePayload, email);
    assert.equal(data.wallet.balance, 12500);
    assert.equal(data.wallet.currency, 'NGN');
    assert.equal(data.wallet.balanceUnavailable, undefined, 'a real balance is not flagged unavailable');
  });

  it('marks an unreadable balance unavailable instead of showing ₦0.00', () => {
    const data = dashboardFromHome({ ...homePayload, wallet: null }, email);
    assert.equal(data.wallet.balanceUnavailable, true);
  });

  it('treats a genuine zero as a zero, not as an outage', () => {
    const data = dashboardFromHome({ ...homePayload, wallet: { available_kobo: 0, currency: 'NGN' } }, email);
    assert.equal(data.wallet.balance, 0);
    assert.equal(data.wallet.balanceUnavailable, undefined);
  });
});

describe('dashboardFromHome — the screen shape does not change', () => {
  it('carries the greeting and the phone through', () => {
    const data = dashboardFromHome(homePayload, email);
    assert.deepEqual(data.user, { fullName: 'Amara Okafor', phone: '+2348031234567' });
  });

  it('falls back to the email when the profile section failed', () => {
    const degraded = {
      ...homePayload,
      user: { fullName: '', phone: '' },
      sections: { ...homePayload.sections, profile: 'failed' },
      degraded: true,
    };
    assert.equal(dashboardFromHome(degraded, email).user.fullName, email);
  });

  it('maps transactions through the same mapper the direct-Supabase path uses', () => {
    const [tx] = dashboardFromHome(homePayload, email).recentTransactions;
    assert.equal(tx.id, 'tx-1');
    assert.equal(tx.status, 'SUCCESSFUL', 'DB status is translated by the mapper, not by the server');
    assert.equal(tx.amount, 500000, 'kobo reaches the mapper untouched');
    assert.equal(tx.providerName, 'IKEDC');
    assert.equal(tx.productName, 'PREPAID 5MB');
  });

  it('yields an empty list when the activity section failed', () => {
    const degraded = {
      ...homePayload,
      recentTransactions: [],
      sections: { ...homePayload.sections, activity: 'failed' },
    };
    assert.deepEqual(dashboardFromHome(degraded, email).recentTransactions, []);
  });

  it('leaves the service grid as it is today, and says why', () => {
    // The four tiles are keyed airtime/data/electricity/cableTv, which are NOT names the module
    // registry publishes (grep of src/lib/feature-flags.ts finds none of them), so deriving the
    // grid from `modules` would switch tiles off for everyone. The aggregate carries modules so
    // the boot-time registry read can be seeded from it later; that is a separate decision.
    const data = dashboardFromHome({ ...homePayload, modules: [] }, email);
    assert.deepEqual(data.services, { airtime: true, data: true, electricity: true, cableTv: true });
  });

  it('keeps modules distinguishable: unknown stays null, empty stays empty', () => {
    assert.equal(dashboardFromHome({ ...homePayload, modules: null }, email).modules, null);
    assert.deepEqual(dashboardFromHome({ ...homePayload, modules: [] }, email).modules, []);
  });
});

describe('needsWalletFallback — the aggregate must not lose the client\'s own balance read', () => {
  // src/api/wallet.api.ts:41 catches a refusing BFF (wallet flag off, KYC below the API gate,
  // Next.js down) and reads `wallet_balance` straight from Supabase under user_id RLS. The
  // aggregate has no such fallback: its wallet section is whatever the BFF could produce. So an
  // absent wallet figure has to send the caller back to getWallet() rather than settle for
  // `balanceUnavailable` — otherwise the new path is worse than the one it replaces for exactly
  // the users that fallback was written for.
  it('asks for the legacy read when the aggregate could not answer for the wallet', () => {
    assert.equal(needsWalletFallback({ ...homePayload, wallet: null }), true);
    assert.equal(needsWalletFallback({ ...homePayload, wallet: undefined }), true);
    assert.equal(needsWalletFallback({ ...homePayload, wallet: { currency: 'NGN' } }), true,
      'a wallet with no available_kobo is not a balance');
  });

  it('does not ask twice when a figure did arrive', () => {
    assert.equal(needsWalletFallback(homePayload), false);
    // The genuine zero matters most: refetching on it would put the round trip back where the
    // optimisation just removed it, and ₦0.00 is an answer here, not an outage.
    assert.equal(needsWalletFallback({ ...homePayload, wallet: { available_kobo: 0, currency: 'NGN' } }), false);
  });

  it('is not fooled by a zero-shaped value that is not a number', () => {
    assert.equal(needsWalletFallback({ ...homePayload, wallet: { available_kobo: '0', currency: 'NGN' } }), true);
    // An array is what a mistuned proxy or a `{ data: [...] }` wrapper can answer. The predicate is
    // a runtime shape test, so the probe is cast past the declared field type rather than dropped.
    const arrayWallet = [] as unknown as HomeResponse['wallet'];
    assert.equal(needsWalletFallback({ ...homePayload, wallet: arrayWallet }), true);
  });
});
