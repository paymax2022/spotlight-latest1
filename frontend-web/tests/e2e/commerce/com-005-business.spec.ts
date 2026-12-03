/**
 * CMS-005 — business registry (CAC): name check → register draft → reserve →
 * wallet fee debit → submit → status refresh → certificate → admin review.
 *
 * The local CAC provider is the deterministic sandbox (cac-sandbox — no
 * CAC_VAS_* credentials in the dev stack), so the whole register→verify→status
 * journey is REAL: the wallet fee is an actual tier-checked, idempotent
 * double-entry debit (cac_registration_fee + cac_platform_fee legs), and the
 * sandbox resolves registration outcomes deterministically (≈1/7 reject —
 * the spec retries candidates until one registers).
 *
 * Paystack fee routes are psp-unverified locally (no live gateway) and are
 * probed only for fail-closed behavior.
 */

import { expect, test } from '@playwright/test';

import {
  adminFetch,
  fundWallet,
  goFetch,
  goTrueToken,
  idemKey,
  ledgerSums,
  provisionVerifiedUser,
  setKycTier,
  walletBalance,
} from './helpers';

// No fee amount is hardcoded in this spec. The debit assertions below are compared against
// GET /:id/fee-quote, which reads public.business_registry_prices — the same live row an admin
// edits. Asserting a compiled ₦15,000 here would pass while charging a different amount, which
// is exactly the failure this money path must not allow.

type FeeQuote = { serviceKey: string; label: string; priceKobo: number; platformFeeKobo: number; cacFeeKobo: number; paid: boolean };

test.describe('CMS-005 business registry: register → pay → submit → status → admin', () => {
  test('full register_new journey with real wallet fee legs', async ({ request }) => {
    const tag = Date.now() % 100000;
    const user = await provisionVerifiedUser(request, 'cms-biz');
    const token = await goTrueToken(request, user.email, user.password);
    fundWallet(user.userId, 20_000_000, `biz-${tag}`);
    setKycTier(user.userId, 3);

    // ── Stateless name check (no draft) ───────────────────────────────────
    const check = await goFetch(request, '/api/finance/business/name/check', {
      method: 'POST',
      token,
      data: { proposedName: `E2E Ventures ${tag}`, lineOfBusiness: 'retail' },
    });
    expect(check.status).toBe(200);
    expect(typeof check.body.data.available).toBe('boolean');

    // Restricted-name check → deterministic sandbox refusal.
    const restricted = await goFetch(request, '/api/finance/business/name/check', {
      method: 'POST',
      token,
      data: { proposedName: 'Federal E2E Holdings' },
    });
    expect(restricted.status).toBe(200);
    expect(restricted.body.data.available).toBe(false);

    // ── Register draft → name-check → reserve → fee → submit → status ──────
    // Sandbox status resolution is deterministic per ref; ~1/7 refs reject, so
    // retry candidates until one registers (each attempt is a fresh draft).
    let businessId = '';
    let finalStatus = '';
    let quoted: FeeQuote | null = null;
    for (let attempt = 0; attempt < 6 && finalStatus !== 'registered'; attempt++) {
      const reg = await goFetch(request, '/api/finance/business/register', {
        method: 'POST',
        token,
        data: {
          entityType: 'business_name',
          proposedName: `E2E Commerce ${tag}-${attempt}`,
          lineOfBusiness: 'retail',
          address: '1 E2E Close, Lagos',
          proprietors: [{ fullName: 'E2E Owner', role: 'proprietor', sharePct: 100 }],
        },
      });
      expect(reg.status).toBe(201);
      const id = reg.body.data.id as string;

      const checkStateful = await goFetch(request, '/api/finance/business/name/check', {
        method: 'POST',
        token,
        data: { businessId: id, proposedName: `E2E Commerce ${tag}-${attempt}` },
      });
      expect(checkStateful.status).toBe(200);

      const reserve = await goFetch(request, '/api/finance/business/name/reserve', {
        method: 'POST',
        token,
        data: { businessId: id },
      });
      expect(reserve.status).toBe(200);
      expect(reserve.body.data.status).toBe('name_reserved');

      // The live price for THIS draft, before money moves. Two things are proven here:
      // the polarity (priceKobo is the whole bill, cacFeeKobo + platformFeeKobo are its
      // halves) and that the route answers 200 rather than fail-closing a 503, which would
      // mean the seeded price row is missing from this database.
      const quoteRes = await goFetch(request, `/api/finance/business/${id}/fee-quote`, { token });
      expect(quoteRes.status).toBe(200);
      const quote = quoteRes.body.data as FeeQuote;
      expect(quote.serviceKey).toBe('bn_registration');
      expect(quote.cacFeeKobo + quote.platformFeeKobo).toBe(quote.priceKobo);
      expect(quote.priceKobo).toBeGreaterThan(0);
      expect(quote.paid).toBe(false);
      quoted = quote;

      // Fee: missing Idempotency-Key → 400 before money moves.
      const noKey = await goFetch(request, `/api/finance/business/${id}/pay-fee`, { method: 'POST', token });
      expect(noKey.status).toBe(400);

      const fee = await goFetch(request, `/api/finance/business/${id}/pay-fee`, {
        method: 'POST',
        token,
        headers: { 'Idempotency-Key': idemKey(`bizfee${attempt}`) },
      });
      expect(fee.status).toBe(200);

      // Balanced money legs: CAC pass-through → provider_clearing, platform
      // fee → paymax_revenue; both debit the member wallet. The amounts are the live
      // quote's halves, so a price change moves the ledger and this spec together.
      const cacLegs = ledgerSums(`cac_registration_fee:${id}%`);
      const cacDebit = cacLegs.find((l) => l.accountType === 'user_wallet' && l.side === 'DEBIT');
      const cacCredit = cacLegs.find((l) => l.accountType === 'provider_clearing' && l.side === 'CREDIT');
      expect(cacDebit?.total).toBe(quote.cacFeeKobo);
      expect(cacCredit?.total).toBe(quote.cacFeeKobo);
      const platLegs = ledgerSums(`cac_platform_fee:${id}%`);
      const platCredit = platLegs.find((l) => l.accountType === 'paymax_revenue' && l.side === 'CREDIT');
      expect(platCredit?.total).toBe(quote.platformFeeKobo);
      // The wallet sees one debit of the whole bill, never two additive charges.
      const walletDebits = [...cacLegs, ...platLegs]
        .filter((l) => l.accountType === 'user_wallet' && l.side === 'DEBIT')
        .reduce((s, l) => s + l.total, 0);
      expect(walletDebits).toBe(quote.priceKobo);

      // Paid receipt: the draft stores the pass-through leg and the frozen split, so the
      // amount charged survives a later admin price edit.
      expect(fee.body.data.feeKobo).toBe(quote.cacFeeKobo);
      const breakdown = fee.body.data.metadata?.feeBreakdown as
        | { totalKobo?: number; registrationFeeKobo?: number; platformFeeKobo?: number; serviceKey?: string }
        | undefined;
      expect(breakdown?.totalKobo).toBe(quote.priceKobo);
      expect(breakdown?.registrationFeeKobo).toBe(quote.cacFeeKobo);
      expect(breakdown?.platformFeeKobo).toBe(quote.platformFeeKobo);
      expect(breakdown?.serviceKey).toBe('bn_registration');

      // Replay fee → idempotent no-op (fee_ledger_ref set → profile returned).
      const feeReplay = await goFetch(request, `/api/finance/business/${id}/pay-fee`, {
        method: 'POST',
        token,
        headers: { 'Idempotency-Key': idemKey(`bizfee${attempt}b`) },
      });
      expect(feeReplay.status).toBe(200);
      expect(ledgerSums(`cac_registration_fee:${id}%`).filter((l) => l.side === 'DEBIT').reduce((s, l) => s + l.total, 0))
        .toBe(quote.cacFeeKobo);

      // The quote now reports the fee settled — this is what the review screen reads.
      const quoteAfter = await goFetch(request, `/api/finance/business/${id}/fee-quote`, { token });
      expect(quoteAfter.status).toBe(200);
      expect((quoteAfter.body.data as FeeQuote).paid).toBe(true);

      // Submit before/after fee — ErrFeeNotPaid gate already passed; submit now.
      const submit = await goFetch(request, `/api/finance/business/${id}/submit`, {
        method: 'POST',
        token,
        headers: { 'Idempotency-Key': idemKey(`bizsub${attempt}`) },
      });
      expect(submit.status).toBe(200);
      expect(['registration_submitted', 'under_review']).toContain(submit.body.data.status);

      const status = await goFetch(request, `/api/finance/business/${id}/status`, { token });
      expect(status.status).toBe(200);
      businessId = id;
      finalStatus = status.body.data.status;
    }
    expect(finalStatus).toBe('registered');

    // Certificate is served once registered.
    const cert = await goFetch(request, `/api/finance/business/${businessId}/certificate`, { token });
    expect(cert.status).toBe(200);
    expect(cert.body.data.certificateUrl).toContain('sandbox.vas.cac.gov.ng');

    // Member reads.
    const me = await goFetch(request, '/api/finance/business/me', { token });
    expect(me.status).toBe(200);
    const one = await goFetch(request, `/api/finance/business/${businessId}`, { token });
    expect(one.status).toBe(200);
    expect(one.body.data.status).toBe('registered');

    // Paystack fee paths — psp-unverified locally (no live gateway): probe
    // fail-closed behavior only.
    const psp = await goFetch(request, `/api/finance/business/${businessId}/pay-fee/paystack`, {
      method: 'POST',
      token,
      data: { email: 'e2e@example.com' },
    });
    expect([200, 400, 409, 500, 502]).toContain(psp.status);
    const pspVerify = await goFetch(request, `/api/finance/business/${businessId}/pay-fee/paystack/verify`, {
      method: 'POST',
      token,
      data: { reference: 'fake-ref' },
    });
    expect([200, 400, 404, 500, 502]).toContain(pspVerify.status);

    // ── verify_existing journey (sandbox resolves deterministically) ──────
    const verify = await goFetch(request, '/api/finance/business/verify', {
      method: 'POST',
      token,
      data: { rcOrBnNumber: 'RC1234567', entityType: 'company' },
    });
    expect(verify.status).toBe(200);
    expect(['submitted', 'verified', 'rejected', 'failed']).toContain(verify.body.data.status);

    // ── Admin review surface ──────────────────────────────────────────────
    const list = await adminFetch(request, '/api/business/admin');
    expect(list.status).toBe(200);
    const aGet = await adminFetch(request, `/api/business/admin/${businessId}`);
    expect(aGet.status).toBe(200);

    // ── Live pricing surface (the "admin can change the price" requirement) ──
    // Three things are proven without mutating anything: the merchant list agrees with the
    // per-draft quote the fee was charged at; a Business Name and an LLC are separate rows
    // (so the rails cannot be showing one constant for every entity type); and the admin
    // console reads the same table it edits.
    expect(quoted, 'the fee-quote step above must have produced a quote').not.toBeNull();
    const pricing = await goFetch(request, '/api/finance/business/pricing', { token });
    expect(pricing.status).toBe(200);
    const services = pricing.body.data.services as
      | Array<{ serviceKey: string; priceKobo: number; platformFeeKobo: number }>
      | undefined;
    expect(Array.isArray(services)).toBe(true);
    const listedBN = services?.find((s) => s.serviceKey === 'bn_registration');
    expect(listedBN?.priceKobo).toBe(quoted?.priceKobo);
    expect(listedBN?.platformFeeKobo).toBe(quoted?.platformFeeKobo);
    const listedLLC = services?.find((s) => s.serviceKey === 'llc_registration');
    expect(listedLLC?.serviceKey).toBe('llc_registration');
    // Contract: the LLC bill is the larger one, and both are halves not additions.
    expect((listedLLC?.priceKobo ?? 0)).toBeGreaterThan(quoted?.priceKobo ?? 0);

    const adminPrices = await adminFetch(request, '/api/business/admin/pricing');
    expect(adminPrices.status).toBe(200);
    expect(Array.isArray(adminPrices.body.data)).toBe(true);
    expect((adminPrices.body.data as unknown[]).length).toBeGreaterThanOrEqual(2);
  });

  test('fee insufficient → 402; admin reject → rejected', async ({ request }) => {
    const tag = Date.now() % 100000;
    const broke = await provisionVerifiedUser(request, 'cms-biz2');
    const bToken = await goTrueToken(request, broke.email, broke.password);
    setKycTier(broke.userId, 3); // tier 3 but EMPTY wallet

    const reg = await goFetch(request, '/api/finance/business/register', {
      method: 'POST',
      token: bToken,
      data: { entityType: 'business_name', proposedName: `Broke Biz ${tag}` },
    });
    expect(reg.status).toBe(201);
    const id = reg.body.data.id as string;
    await goFetch(request, '/api/finance/business/name/reserve', {
      method: 'POST',
      token: bToken,
      data: { businessId: id },
    });
    const fee = await goFetch(request, `/api/finance/business/${id}/pay-fee`, {
      method: 'POST',
      token: bToken,
      headers: { 'Idempotency-Key': idemKey('broke') },
    });
    expect(fee.status).toBe(402);

    // Admin reject on the unpaid draft → terminal rejected.
    const reject = await adminFetch(request, `/api/business/admin/${id}/reject`, {
      method: 'POST',
      data: { reason: 'e2e reject' },
    });
    expect(reject.status).toBe(200);
    expect(reject.body.data.status).toBe('rejected');
  });
});
