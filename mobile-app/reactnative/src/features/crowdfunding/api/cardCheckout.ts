// Pure helpers for the Crowdfunding card-direct rail (issue #5): fund a campaign
// contribution by debit card / bank transfer straight through Paystack — no
// wallet top-up, no wallet debit, and therefore no KYC-tier gate.
//
// Backend contract: backend/internal/crowdfunding/paystackcheckout mounts
//   POST /api/finance/crowdfunding/campaigns/:id/contribute/paystack/initiate
//   GET  /api/finance/crowdfunding/contributions/paystack/:reference/status
// which the frontend-web proxies under app/api/v1/crowdfunding/… — the paths this
// file builds. Shared status/copy helpers live in
// src/features/mobility/utils/cardDirect.ts; this file only holds what is
// crowdfunding specific. No React / RN / network / runtime imports, so it runs
// under `node --experimental-strip-types --test` (npm run test:crowdfunding).
//
// HOW THIS RAIL DIFFERS FROM ESTATE DUES. src/features/dues/cardDirect.ts forbids
// the client from speaking an amount at all, because an invoice already exists
// with a server-owned price. A donation has no such row: the donor chooses the
// figure on the contribute screen, so `amount_kobo` IS client input here. What
// stays server-owned is everything derived from it — Go re-quotes the fee split,
// freezes the amount on the intent row (crowdfunding_paystack_intents), and only
// writes the contribution after verifying the charge against that frozen amount.
// So the rule narrows rather than disappears: the client may say what it intends
// to give, and may not say what the platform keeps.
//
// WALLETFREE RULE: this rail must stay wallet-free end to end. The intent has no
// wallet leg (DR gateway-clearing / CR escrow settlement via
// settlement.EscrowExternal with funding_source 'external'), and the shared
// webhook dispatcher must keep routing `cfcontrib-` BEFORE its wallet-topup
// metadata fallback — a cfcontrib- charge that fell through there would credit a
// wallet with card money, which every audit of this product has rejected.

import type { CardDirectStatus, CardDirectStatusValue } from '../../mobility/utils/cardDirect';

export type { CardDirectStatus, CardDirectStatusValue };

/**
 * Mirrors paystackcheckout/model.go's ReferencePrefix. The server DERIVES the
 * reference from the Idempotency-Key (referenceFor), so the client never sends
 * this — it is here so the reference a caller receives can be validated, and so
 * the unit test pins the value the webhook dispatcher routes on.
 */
export const CF_REFERENCE_PREFIX = 'cfcontrib-';

/** The BFF validates the campaign id as a UUID before proxying (400, not a Go 500). */
export const CF_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Mirrors the status proxy's REFERENCE_RE
 * (frontend-web/app/api/v1/crowdfunding/contributions/paystack/[reference]/status/route.ts:10)
 * and the reference Go derives. Hyphen only — no '_': the key that produces a
 * reference is constrained to `^[A-Za-z0-9-]+$` server-side
 * (paystackcheckout/model.go idempotencyKeyRe) because Paystack's transaction
 * reference charset is "letters, digits and - . =" and underscore is not in it.
 */
export const CF_REFERENCE_RE = /^[A-Za-z0-9-]{1,120}$/;

/**
 * The server's key rule: backend/internal/crowdfunding/paystackcheckout/model.go
 * `idempotencyKeyRe = ^[A-Za-z0-9-]+$` with maxIdempotencyKeyLen = 110, so
 * prefix(10) + key stays inside the 120 the status proxy allows. The key DERIVES
 * the Paystack reference, so a rejected key is a rejected checkout — refusing here
 * means the donor sees a message instead of a gateway error.
 *
 * This is NARROWER than the mobility/dues rails' documented
 * `^[A-Za-z0-9._=-]{8,100}$`: that class admits '_', which the gateway itself
 * refuses, so it was never a safe contract. See tests/unit/crowdfunding/card-checkout.spec.ts.
 */
export const CF_KEY_RE = /^[A-Za-z0-9-]{8,110}$/;

/**
 * crowdfunding.ContributionMinimumKobo, and the wallet rail's
 * `binding:"required,min=100"`. ₦1. Refusing locally means a bad figure never
 * reaches Paystack as a quote.
 */
export const CF_MIN_AMOUNT_KOBO = 100;

function requireCampaignId(value: string): string {
  if (!CF_UUID_RE.test(value)) {
    throw new Error('Cannot start the card payment: the campaign id is missing or malformed.');
  }
  return value;
}

function requireReference(value: string): string {
  if (!CF_REFERENCE_RE.test(value)) {
    throw new Error('Cannot check this payment: the reference is missing or malformed.');
  }
  return value;
}

/** POST /api/v1/crowdfunding/campaigns/:id/contribute/paystack/initiate */
export function contributionInitiatePath(campaignId: string): string {
  requireCampaignId(campaignId);
  return `/api/v1/crowdfunding/campaigns/${encodeURIComponent(campaignId)}/contribute/paystack/initiate`;
}

/** GET /api/v1/crowdfunding/contributions/paystack/:reference/status */
export function contributionStatusPath(reference: string): string {
  requireReference(reference);
  return `/api/v1/crowdfunding/contributions/paystack/${encodeURIComponent(reference)}/status`;
}

/**
 * Route the Paystack WebView hands off to once the SDK reports success.
 *
 * The status endpoint is contributor-scoped only (Go reads the intent's owner), so
 * the reference alone is enough to poll. `campaignId` is carried so a CONFIRMED
 * donation can auto-return to the contribution success/receipt screen — which lives
 * under /crowdfunding/contribute/[id]/… and needs the campaign. Deep links without
 * it still resolve: the status screen simply stops at PROCESSING/CONFIRMED without
 * the thank-you redirect.
 */
export function contributionResolverRoute(reference: string, campaignId?: string): string {
  requireReference(reference);
  const base = `/crowdfunding/paystack/${encodeURIComponent(reference)}`;
  return campaignId && CF_UUID_RE.test(campaignId) ? `${base}?campaignId=${encodeURIComponent(campaignId)}` : base;
}

/**
 * Body for POST …/contribute/paystack/initiate. Go's initiateRequest binds ONLY
 * amount_kobo, email, idempotency_key and callback_url. The key is sent as the
 * Idempotency-Key header (contract), so it is not repeated here; the amount is
 * validated at the floor Go applies, because a 400 after the donor has been
 * charged is not a recoverable error.
 */
export function buildContributionCardBody(req: {
  amountKobo: number;
  email?: string;
  callbackUrl?: string;
}): Record<string, unknown> {
  const amount = req.amountKobo;
  if (!Number.isInteger(amount) || !Number.isFinite(amount) || amount < CF_MIN_AMOUNT_KOBO) {
    throw new Error(
      `Cannot start the card payment: the amount must be a whole number of kobo of at least ${CF_MIN_AMOUNT_KOBO}.`,
    );
  }
  const body: Record<string, unknown> = { amount_kobo: amount };
  if (req.email) body.email = req.email;
  if (req.callbackUrl) body.callback_url = req.callbackUrl;
  return body;
}

/**
 * Server shape → client shape. `contributionId` is set only once confirmed, and is
 * what the success/receipt screens key on. A status this rail does not currently
 * write ('refunding' is restaurant/transport-only) still flows through unchanged:
 * the shared screen treats anything unknown as non-terminal, which is the safe
 * guess for money whose state we cannot read.
 */
export function normalizeContributionStatus(raw: {
  reference: string;
  status: CardDirectStatusValue;
  amountKobo?: number;
  contributionId?: string | null;
}): CardDirectStatus & { contributionId?: string } {
  return {
    reference: raw.reference,
    status: raw.status,
    amountKobo: raw.amountKobo,
    contributionId: raw.contributionId ?? undefined,
  };
}

/**
 * Mock fixtures use short ids ('cf1'); the BFF answers 400 for them. A campaign
 * whose id is not a UUID can still be funded from the wallet, but not by card —
 * say so instead of opening a checkout that cannot exist.
 */
export function contributionCardDirectAvailable(campaignId?: string | null): boolean {
  return !!campaignId && CF_UUID_RE.test(campaignId);
}
