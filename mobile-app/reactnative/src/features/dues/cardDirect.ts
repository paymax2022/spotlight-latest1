// Pure helpers for the Estate Dues card-direct rail (pay an invoice by debit
// card / bank transfer straight through Paystack — no wallet, no KYC-tier gate).
// Backend contract: backend/internal/estate/paystackcheckout (handler.go mounts
//   POST /:id/dues/invoices/:invoiceId/pay/paystack/initiate
//   GET  /:id/dues/paystack/:reference/status
// onto the estate group), reached through the frontend-web proxies under
// app/api/v1/estate/[id]/dues/…, which are the routes this file builds. Shared
// status/copy helpers live in ../mobility/utils/cardDirect.ts; this file only
// holds what is dues specific. No React / RN / network / runtime imports so it
// runs under `node --experimental-strip-types --test`.
//
// IRON RULE: the amount is NEVER built or sent from the client. Go quotes it
// from public.estate_dues_invoices (QuoteDuesInvoice, "never trusted as final"),
// freezes it on the intent row, and only records the payment after verifying the
// charge against that frozen amount (Service.OnChargeSuccess → amount_mismatch
// otherwise). The body below therefore carries no money field at all.
//
// WALLETFREE RULE: this rail must stay wallet-free end to end. It is wired to
// usePurchasePayment's `onCard` escape hatch, whose own guard (the KYC spend
// pre-check) is deliberately skipped for onCard — that skip is only sound while
// no wallet credit happens anywhere on the path. paystackcheckout/model.go's
// intent has no wallet leg (DR provider-clearing / CR settlement), so keep it
// that way if you touch the Go side.

import type { CardDirectStatus, CardDirectStatusValue } from '../mobility/utils/cardDirect';

export type { CardDirectStatus, CardDirectStatusValue };

/** The BFF validates both ids as UUIDs before proxying (400 instead of a Go 500). */
export const ESTATE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Mirrors the status proxy's REFERENCE_RE — Go prefixes references with "duespay-". */
export const DUES_REFERENCE_RE = /^[A-Za-z0-9_-]{1,120}$/;

/**
 * Idempotency keys must satisfy the server's `^[A-Za-z0-9._=-]{8,100}$` (same
 * rule the mobility rail documents), and the key DERIVES the reference
 * (referenceFor(idempotencyKey)), so a rejected key is a rejected checkout.
 */
export const DUES_KEY_RE = /^[A-Za-z0-9._=-]{8,100}$/;

function requireUuid(kind: 'estate' | 'invoice', value: string): string {
  if (!ESTATE_UUID_RE.test(value)) {
    throw new Error(`Cannot start the card payment: the ${kind} id is missing or malformed.`);
  }
  return value;
}

/**
 * The resident-scoped list (/api/v1/estate/dues) derives the estate server-side,
 * so the client only learns the estate from each invoice row's `estateId`
 * (frontend-web/src/server/estate/dues.ts → mapInvoice). The card rail is
 * estate-scoped, so that id is required here.
 */
export function estateDuesInitiatePath(estateId: string, invoiceId: string): string {
  requireUuid('estate', estateId);
  requireUuid('invoice', invoiceId);
  return `/api/v1/estate/${encodeURIComponent(estateId)}/dues/invoices/${encodeURIComponent(invoiceId)}/pay/paystack/initiate`;
}

export function estateDuesStatusPath(estateId: string, reference: string): string {
  requireUuid('estate', estateId);
  if (!DUES_REFERENCE_RE.test(reference)) {
    throw new Error('Cannot check this payment: the reference is missing or malformed.');
  }
  return `/api/v1/estate/${encodeURIComponent(estateId)}/dues/paystack/${encodeURIComponent(reference)}/status`;
}

/** Route the Paystack WebView hands off to once the SDK reports success. */
export function estateDuesResolverRoute(estateId: string, reference: string): string {
  requireUuid('estate', estateId);
  return `/dues/paystack/${encodeURIComponent(estateId)}/${encodeURIComponent(reference)}`;
}

/**
 * Body for POST …/pay/paystack/initiate. Go's initiateRequest binds ONLY
 * `email` and `callback_url`; both are optional, and billingemail owns the
 * "registered email wins, else ask once" rule, so the first attempt sends
 * nothing and lets the server answer `email_required`.
 */
export function buildDuesCardDirectBody(req: { email?: string; callbackUrl?: string } = {}): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (req.email) body.email = req.email;
  if (req.callbackUrl) body.callback_url = req.callbackUrl;
  return body;
}

/** Server shape → client shape ("paymentId" is the estate_payments row id). */
export function normalizeDuesStatus(raw: {
  reference: string;
  status: CardDirectStatusValue;
  amountKobo?: number;
  paymentId?: string | null;
}): CardDirectStatus & { paymentId?: string } {
  return {
    reference: raw.reference,
    status: raw.status,
    amountKobo: raw.amountKobo,
    paymentId: raw.paymentId ?? undefined,
  };
}

/**
 * The invoice list the mobile app renders is the BFF's mapped shape, whose
 * `estateId` is the only bridge to the estate-scoped card routes. A row without
 * it can be paid from the wallet (resident-scoped) but NOT by card — say so
 * instead of building a path that would 400.
 */
export function duesCardDirectAvailable(invoice: { id?: string; estateId?: string | null }): boolean {
  return !!invoice.id && !!invoice.estateId && ESTATE_UUID_RE.test(invoice.estateId);
}
