// Step 7 — one aggregated startup request.
//
// What the mobile dashboard does today (mobile-app/reactnative/src/api/dashboard.api.ts):
// three round trips in `Promise.allSettled` — a narrow `user_profiles` select of
// `full_name, phone`, the wallet read, and a `utility_transactions` select whose first
// column is a literal `*` plus two joins — with the module registry answered separately at
// boot. Meanwhile `services` is hardcoded `{ airtime: true, data: true, … }` (line 57), so
// the grid ignores the registry answer entirely.
//
// The obvious aggregate — a route that awaits four service calls and returns 200 — has three
// failure modes this file exists to prevent:
//
//   1. `Promise.allSettled` today means a dead wallet API still leaves the user their name
//      and their recent activity. A server aggregate that awaits everything and throws would
//      turn a partial outage into a blank dashboard. So assembly reports per-section status
//      and never lets one failure erase the others.
//   2. "unknown" and "nothing" are different answers. An unreachable module registry must not
//      hide every module (src/features/modules/visibility.ts), and an unreadable wallet must not
//      be shown as ₦0.00 (src/api/wallet.api.ts:26 — "a fabricated ₦0.00 would mask money the
//      user actually has"). null is the correct answer and this file pins it; the client's
//      aggregate mapping (mobile-app/reactnative/src/api/dashboard.aggregate.ts) turns that null
//      into `balanceUnavailable`, which is the screen's existing "could not read" state.
//   3. A `*` select server-side means the aggregate ships columns the dashboard never
//      renders. The projection has to be explicit for that to be true.
//
// Field names follow what the client already parses (mapTransactionFromSupabase,
// mapWalletFromSupabase), not a new style: the point of the aggregate is to remove round
// trips, not to force a rewrite of the dashboard.
import { describe, it, expect } from 'vitest';
import { assembleHome, type Settled } from '../../../src/server/home/assemble';

const ok = <T,>(value: T): Settled<T> => ({ status: 'ok', value });
const bad = (reason: string): Settled<never> => ({ status: 'failed', reason });

const user = { id: 'user-1', email: 'a@b.c' };

const profileRow = {
  id: 'user-1',
  full_name: 'Amara Okafor',
  phone: '+2348031234567',
  kyc_document_url: 'https://storage/private/passport.png',
  internal_note: 'flagged for manual review',
  kyc_tier: 2,
};

const walletRow = { available_kobo: 1250000, currency: 'NGN', account_id: 'acct-1' };

const txRow = {
  id: 'tx-1',
  user_id: 'user-1',
  category: 'electricity',
  status: 'successful',
  amount_kobo: 500000,
  convenience_fee_kobo: 300,
  retail_amount_kobo: 500300,
  receipt_number: 'RCT-1',
  created_at: '2026-12-17T09:00:00.000Z',
  provider_reference: 'internal-should-not-travel',
  biller: { name: 'IKEDC' },
  product: { name: 'PREPAID 5MB' },
};

describe('assembleHome — partial failure is the design, not the edge case', () => {
  it('keeps every section that succeeded when one fails, and names the failure', () => {
    const home = assembleHome({
      user,
      profile: ok(profileRow),
      wallet: bad('wallet service unreachable'),
      activity: ok([txRow]),
      modules: ok(new Set(['airtime', 'bills'])),
    });

    expect(home.sections).toEqual({ profile: 'ok', wallet: 'failed', activity: 'ok', modules: 'ok' });
    expect(home.degraded).toBe(true);
    expect(home.user.fullName).toBe('Amara Okafor');
    expect(home.recentTransactions).toHaveLength(1);
    expect(home.modules).toEqual(['airtime', 'bills']);
  });

  it('reports a wallet it could not read as absent, never as a zero balance', () => {
    // wallet.api.ts documents the rule dashboard.api.ts:48 breaks: a fabricated ₦0.00 masks
    // money the user actually has.
    const home = assembleHome({
      user, profile: ok(profileRow), wallet: bad('timeout'), activity: ok([]), modules: ok(null),
    });
    expect(home.wallet).toBeNull();
    expect(JSON.stringify(home)).not.toContain('"available_kobo":0');
  });

  it('reports a wallet row that carries no figure as absent, not as a zero', () => {
    // The read succeeding is not the same as a balance existing: a `wallet_balance` row can hold
    // a NULL column, or the service can answer an object without the key. `sections.wallet` stays
    // "ok" because the call worked; the figure stays absent because there was none to read.
    const home = assembleHome({
      user, profile: ok(profileRow), wallet: ok({ currency: 'NGN', account_id: 'acct-1' }),
      activity: ok([]), modules: ok(null),
    });
    expect(home.sections.wallet).toBe('ok');
    expect(home.wallet).toBeNull();
    expect(JSON.stringify(home)).not.toContain('"available_kobo"');
  });

  it('keeps an unreachable module registry as unknown, not as "nothing is published"', () => {
    const unknown = assembleHome({
      user, profile: ok(profileRow), wallet: ok(walletRow), activity: ok([]), modules: bad('registry unreachable'),
    });
    expect(unknown.modules).toBeNull();
    expect(unknown.sections.modules).toBe('failed');

    const publishedNothing = assembleHome({
      user, profile: ok(profileRow), wallet: ok(walletRow), activity: ok([]), modules: ok(new Set<string>()),
    });
    expect(publishedNothing.modules).toEqual([]);
    // A registry that answered "nothing is published" succeeded; `degraded` reports failed calls,
    // not empty lists. (expect().toBe() takes no message in vitest — it silently ignored one.)
    expect(publishedNothing.degraded).toBe(false);
  });

  it('is not degraded when everything succeeds', () => {
    const home = assembleHome({
      user, profile: ok(profileRow), wallet: ok(walletRow), activity: ok([txRow]), modules: ok(new Set(['wallet'])),
    });
    expect(home.degraded).toBe(false);
    expect(Object.values(home.sections).every((s) => s === 'ok')).toBe(true);
  });

  it('marks a failed profile read as failed while still greeting the user', () => {
    const home = assembleHome({
      user, profile: bad('profiles unreachable'), wallet: ok(walletRow), activity: ok([]), modules: ok(null),
    });
    expect(home.sections.profile).toBe('failed');
    expect(home.user.fullName).toBe('a@b.c');
  });
});

describe('assembleHome — the payload is a projection, not a row dump', () => {
  it('does not carry columns the dashboard never renders', () => {
    const home = assembleHome({
      user, profile: ok(profileRow), wallet: ok(walletRow), activity: ok([txRow]), modules: ok(null),
    });
    const wire = JSON.stringify(home);
    // Named per leak: expect() has no message argument in vitest, and a bare not.toContain on a
    // loop reports only the last iteration.
    for (const leak of ['kyc_document_url', 'internal_note', 'passport.png', 'provider_reference', 'acct-1', 'user-1']) {
      expect({ leak, shipped: wire.includes(leak) }).toEqual({ leak, shipped: false });
    }
    expect(home.user).toEqual({ fullName: 'Amara Okafor', phone: '+2348031234567' });
  });

  it('names a transaction with the keys mapTransactionFromSupabase already reads', () => {
    const home = assembleHome({
      user, profile: ok(profileRow), wallet: ok(walletRow), activity: ok([txRow]), modules: ok(null),
    });
    expect(home.recentTransactions[0]).toEqual({
      id: 'tx-1',
      category: 'electricity',
      status: 'successful',
      amount_kobo: 500000,
      convenience_fee_kobo: 300,
      retail_amount_kobo: 500300,
      receipt_number: 'RCT-1',
      created_at: '2026-12-17T09:00:00.000Z',
      biller: { name: 'IKEDC' },
      product: { name: 'PREPAID 5MB' },
    });
  });

  it('leaves a missing join out as null instead of inventing a biller', () => {
    const home = assembleHome({
      user, profile: ok(profileRow), wallet: ok(walletRow),
      activity: ok([{ id: 'tx-2', status: 'initiated', amount_kobo: 100 }]), modules: ok(null),
    });
    expect(home.recentTransactions[0].biller).toBeNull();
    expect(home.recentTransactions[0].retail_amount_kobo).toBeNull();
  });

  it('leaves a join that came back nameless out as null as well', () => {
    // The row above covers an absent join. This one covers the join that is present and empty —
    // PostgREST hands back `biller: [{}]` when the link resolves to a row whose name is null, and
    // a label invented here would appear in the activity list as a biller that does not exist.
    const home = assembleHome({
      user, profile: ok(profileRow), wallet: ok(walletRow), modules: ok(null),
      activity: ok([{ id: 'tx-3', status: 'successful', amount_kobo: 10, created_at: '2026-12-17T09:00:00.000Z', biller: [{}] }]),
    });
    expect(home.recentTransactions[0].biller).toBeNull();
  });

  it('falls back to the account email for a profile with no name, as the client does today', () => {
    const home = assembleHome({
      user: { id: 'user-1', email: 'amina@example.com' },
      profile: ok({ full_name: '', phone: '' }), wallet: ok(walletRow), activity: ok([]), modules: ok(null),
    });
    expect(home.user).toEqual({ fullName: 'amina@example.com', phone: '' });
  });

  it('survives a profile row that is simply absent (maybeSingle returned null)', () => {
    const home = assembleHome({
      user: { id: 'user-1', email: 'amina@example.com' },
      profile: ok(null), wallet: ok(walletRow), activity: ok([]), modules: ok(null),
    });
    expect(home.sections.profile).toBe('ok');
    expect(home.user).toEqual({ fullName: 'amina@example.com', phone: '' });
  });
});

describe('assembleHome — money stays in the unit the client already uses', () => {
  it('passes kobo through unchanged rather than re-scaling', () => {
    // mapWalletFromSupabase divides by 100 for the UI. A second ÷100 in the aggregate, or a
    // ×100 in the wrong mapper, is an order-of-magnitude bug on the balance the user trusts —
    // vote_packages.amount already taught this repo that lesson.
    const home = assembleHome({
      user, profile: ok(profileRow), wallet: ok({ available_kobo: 12345678, currency: 'NGN', account_id: 'x' }),
      activity: ok([]), modules: ok(null),
    });
    expect(home.wallet).toEqual({ available_kobo: 12345678, currency: 'NGN' });
  });

  it('refuses to invent a currency the service did not return', () => {
    const home = assembleHome({
      user, profile: ok(profileRow), wallet: ok({ available_kobo: 100 }), activity: ok([]), modules: ok(null),
    });
    expect(home.wallet?.currency).toBeNull();
  });

  it('keeps a real zero balance visible as zero', () => {
    // The opposite of the fabricated-zero case: a genuine ₦0.00 is an answer, not an outage.
    const home = assembleHome({
      user, profile: ok(profileRow), wallet: ok({ available_kobo: 0, currency: 'NGN' }), activity: ok([]), modules: ok(null),
    });
    expect(home.wallet).toEqual({ available_kobo: 0, currency: 'NGN' });
    expect(home.sections.wallet).toBe('ok');
  });
});
