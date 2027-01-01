// Direct-enrolment client layer for the Film Academy Signature Studio storefront.
//
// Everything money-related stays server-owned. The BFF's `GET /api/academy/apply`
// publishes `directOffers` (prices in NAIRA — `academy_batches.training_fee_ngn`
// predates the kobo convention used across finance), `POST /api/academy/enrol`
// answers with `amountKobo` for the Paystack handshake, and this layer carries
// that kobo figure through untouched: no multiplication, no division, no
// rounding of a charge amount. `formatNgn` below is a GROUPING formatter for the
// naira numbers it is handed; it never converts anything.
//
// Refusals arrive as the server's envelope `{ success:false, error, code }`. The
// codes are the contract, so `enrolCopyFor` owns the UI wording for each one and
// a screen never branches on a raw string it invented.

import { getErrorMessage } from '@/utils/errorMapper';

/**
 * One purchasable cohort as the public endpoint describes it. Mirrors the BFF's
 * `directOffers` item exactly — including `termsVersion`, which the checkout
 * echoes back so a terms edit between browse and pay fails with `terms_stale`
 * instead of binding a learner to text they never saw.
 */
export interface PublicDirectOffer {
  offerId: string;
  batchId: string;
  areaSlug: string;
  areaLabel: string;
  enrolOpensAt: string | null;
  enrolClosesAt: string | null;
  fullPayPriceNgn: number;
  instalments: { count: number; frequency: 'weekly' | 'biweekly' | 'monthly' } | null;
  seatsLeft: number | null;
  termsVersion: string | null;
}

/** A cohort can appear once per area, so both keys must agree — not just the batch. */
export function findOffer(
  offers: PublicDirectOffer[],
  batchId: string,
  areaSlug: string,
): PublicDirectOffer | undefined {
  return offers.find((offer) => offer.batchId === batchId && offer.areaSlug === areaSlug);
}

/**
 * Group-only naira formatting: 25000 -> "25,000". No symbol (callers own the ₦
 * so a screen can style it), no decimals, no conversion.
 */
export function formatNgn(n: number): string {
  return Math.round(n).toLocaleString('en-NG', { useGrouping: true, maximumFractionDigits: 0 });
}

/** `null` is uncapped, not unknown — the server sends null for "no seat limit". */
export function seatsLabel(seatsLeft: number | null): string {
  if (seatsLeft == null) return 'Unlimited seats';
  if (seatsLeft <= 0) return 'Sold out';
  return `${seatsLeft} seats left`;
}

export type CtaMode = 'enrol' | 'enrol_full' | 'apply' | 'classroom';

/**
 * The one CTA rule for a cohort row, so no screen can offer payment to someone
 * who is already entitled. A sold-out cohort still reads as `enrol_full` rather
 * than vanishing: the learner sees why the button is inert instead of finding a
 * hole in the page.
 */
export function ctaMode({ offer, applied, entitled }: { offer?: PublicDirectOffer; applied: boolean; entitled: boolean }): CtaMode {
  if (entitled) return 'classroom';
  if (offer) return offer.seatsLeft === 0 ? 'enrol_full' : 'enrol';
  return applied ? 'classroom' : 'apply';
}

/**
 * Server enrol codes -> honest copy. These are the codes the landed
 * `POST /api/academy/enrol` handler can return; each sentence says what happened
 * and what to do, and never implies money moved when the server said it did not.
 * Codes this table owns: invalid, mode_conflict, no_offer, window_closed,
 * already_enrolled, terms_stale — `frontend-web/tests/unit/academy-direct/
 * copy-parity.spec.ts` keeps this set, the web twin `enrolCopy` and the
 * server's `EnrolFail['code']` union in lockstep.
 */
const ENROL_COPY: Record<string, { headline: string; body: string }> = {
  invalid: {
    headline: 'Check your details',
    body: 'Some required details are missing or invalid — fix them and try again.',
  },
  mode_conflict: {
    headline: 'A different plan is already open',
    body: 'You already have a different payment plan open for this cohort — finish that payment, or ask admissions to close it, before switching.',
  },
  no_offer: {
    headline: 'This offer is no longer listed',
    body: 'The cohort closed or was retired while you were checking out.',
  },
  window_closed: {
    headline: 'Enrolment is not open',
    body: "This cohort's enrolment window is not open right now.",
  },
  already_enrolled: {
    headline: 'You are already enrolled',
    body: 'You have an active enrolment for this cohort — go to your classroom instead of paying again.',
  },
  terms_stale: {
    headline: 'The terms have changed',
    body: 'Please review the terms again and continue.',
  },
};

/** The unknown-code fallback names the reference because that is what support needs. */
const ENROL_COPY_FALLBACK: { headline: string; body: string } = {
  headline: 'Something went wrong',
  body: 'The server refused the enrolment. Quote the reference to support if money left your account.',
};

export function enrolCopyFor(code: string): { headline: string; body: string } {
  return ENROL_COPY[code] ?? ENROL_COPY_FALLBACK;
}

/**
 * Idempotency key for `POST /api/academy/enrol`. Hermes has no `crypto`, so the
 * global is probed the way `src/features/health/api/symptomSearch.api.ts` probes
 * it and the fallback builds the uuid locally — `randomUUID` is never called
 * bare. A retried tap replays the same key and the server replays the same
 * checkout instead of opening a second Paystack transaction.
 */
export function newIdempotencyKey(): string {
  const c = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/**
 * What `POST /api/academy/enrol/verify` can end up meaning for a checkout. The
 * route answers 200 with the RAW RPC verdict, so the client needs a total,
 * honest routing of it: a terminal state must never be folded into `pending`,
 * or a dead order polls forever.
 */
export type EnrolVerdict = 'approved' | 'pending' | 'declined' | 'review';

/**
 * Pure mapper for the raw RPC verdict in verify's 200 body:
 * `approved | pending | unpaid | failed | expired | sold_out | not_found |
 * flagged | captured_no_seat`. Only a transient wait stays `pending`; anomalies
 * go to `review` so a screen can send the learner to staff.
 */
export function mapVerifyStatus(status: string): EnrolVerdict {
  if (status === 'approved' || status === 'noop') return 'approved';
  if (status === 'pending' || status === 'unpaid') return 'pending';
  if (status === 'failed' || status === 'expired') return 'declined';
  return 'review'; // sold_out | not_found | flagged | captured_no_seat: anomalies need staff, never a false terminal
}

/** What an accepted enrolment gives the checkout: enough to open Paystack, nothing to trust. */
export interface EnrolAccepted {
  enrolmentId: string;
  reference: string;
  /** Kobo, exactly as the server sent it. Paystack charges this number. */
  amountKobo: number;
  planId: string;
  paystackPublicKey: string;
}

/**
 * A failed call that keeps the two things a screen must branch on: the HTTP
 * status (409 terms_stale / already_enrolled / window_closed vs. 400 invalid vs.
 * a dead network at 0) and the server's code. The message is the server's own
 * sentence where it had one, so a refusal never reads as a generic failure.
 */
export interface ApiFail extends Error {
  status: number;
  code?: string;
}

/** Normalises an axios rejection into an ApiFail. Never returns a bare Error. */
export function asApiFail(error: unknown): ApiFail {
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  const status = typeof response?.status === 'number' ? response.status : 0;
  const data = response?.data as { code?: unknown } | undefined;
  const code = typeof data?.code === 'string' ? data.code : undefined;
  const fail = new Error(getErrorMessage(error)) as ApiFail;
  fail.name = 'ApiFail';
  fail.status = status;
  if (code !== undefined) fail.code = code;
  return fail;
}
