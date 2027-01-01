// Direct-enrolment rules for the Film Academy — the pure part.
//
// Everything here is decision arithmetic with no database, no clock beyond an
// optional injected `now` and no Paystack: which state a direct offer is in,
// how a total divides into instalments, when each one is due, and whether an
// admin's offer input is internally consistent. The repository/handler layers
// import these so the HTTP surface, the webhook path and the admin endpoints
// can never disagree about the same offer.
//
// Money is handled in naira with kobo precision: a split is built from integer
// kobo and the last instalment absorbs the remainder, so the parts always sum
// back to the total.

import type { createAdminClient } from '@/lib/supabase/server';
import { isIntakeOpen } from './catalogue';
import { ensureEnrollment } from './index';

type Db = ReturnType<typeof createAdminClient>;

export type PaymentMode = 'full' | 'instalments';
export type EnrolmentStatus = 'pending' | 'paid' | 'failed' | 'expired' | 'flagged' | 'captured_no_seat';
export type DirectOfferState = 'scheduled' | 'open' | 'closed' | 'retired';
export type InstalFrequency = 'weekly' | 'biweekly' | 'monthly';
export interface DirectOfferRow {
  id: string; batch_id: string; area_slug: string;
  enrol_opens_at: string | null; enrol_closes_at: string | null;
  capacity: number | null; full_pay_price_ngn: number | string;
  allow_instalments: boolean; instalments_count: number | null;
  fee_frequency: string | null; fee_start_offset_days: number | null;
  is_active: boolean; terms_version: string | null;
}
export interface SelfEnrolmentRow {
  id: string; user_id: string; offer_id: string; batch_id: string; area_slug: string;
  application_id: string; payment_mode: PaymentMode;
  price_snapshot_ngn: number | string; status: EnrolmentStatus;
  paystack_reference: string; idempotency_key: string; confirmed_at: string | null;
}
export interface OfferInput {
  batchId?: string; areaSlug?: string;
  enrolOpensAt?: string | null; enrolClosesAt?: string | null;
  capacity?: number | null; fullPayPriceNgn?: number | string | null;
  allowInstalments?: boolean; instalmentsCount?: number | null;
  feeFrequency?: string | null; feeStartOffsetDays?: number | null;
}

export function directOfferState(
  offer: Pick<DirectOfferRow, 'is_active' | 'enrol_opens_at' | 'enrol_closes_at'>,
  now = new Date(),
): DirectOfferState {
  if (!offer.is_active) return 'retired';
  if (offer.enrol_opens_at && now < new Date(offer.enrol_opens_at)) return 'scheduled';
  if (offer.enrol_closes_at && now > new Date(offer.enrol_closes_at)) return 'closed';
  return 'open';
}

export function splitInstalments(totalNgn: number, count: number): number[] {
  if (!Number.isFinite(totalNgn) || totalNgn <= 0 || !Number.isInteger(count) || count < 1) return [];
  const cents = Math.round(totalNgn * 100);
  const base = Math.floor(cents / count);
  const out: number[] = [];
  let remaining = cents;
  for (let i = 0; i < count; i++) {
    const take = i === count - 1 ? remaining : base;
    out.push(Number((take / 100).toFixed(2)));
    remaining -= take;
  }
  return out;
}

export function dueDatesFor(start: Date, count: number, frequency: InstalFrequency): string[] {
  const stepDays = frequency === 'weekly' ? 7 : frequency === 'biweekly' ? 14 : null;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(start.getTime());
    if (stepDays !== null) d.setUTCDate(d.getUTCDate() + stepDays * i);
    else d.setUTCMonth(d.getUTCMonth() + i);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

export function validateOfferInput(input: OfferInput): string[] {
  const errors: string[] = [];
  if (!input.batchId || !input.areaSlug) errors.push('batchId and areaSlug are required');
  if (input.enrolOpensAt && input.enrolClosesAt &&
      new Date(input.enrolClosesAt) <= new Date(input.enrolOpensAt)) {
    errors.push('enrol_closes_at must be after enrol_opens_at');
  }
  const price = Number(input.fullPayPriceNgn);
  if (!Number.isFinite(price) || price <= 0) errors.push('full_pay_price_ngn must be greater than 0');
  if (input.capacity !== null && input.capacity !== undefined) {
    if (!Number.isInteger(input.capacity) || (input.capacity as number) <= 0) {
      errors.push('capacity must be a positive integer (or null for unlimited)');
    }
  }
  if (input.allowInstalments) {
    const c = input.instalmentsCount;
    if (!Number.isInteger(c) || (c as number) < 2 || (c as number) > 12) {
      errors.push('instalments require a count between 2 and 12');
    }
    if (!['weekly', 'biweekly', 'monthly'].includes(String(input.feeFrequency))) {
      errors.push("instalments require a frequency of 'weekly', 'biweekly' or 'monthly'");
    }
  } else if (input.instalmentsCount != null || input.feeFrequency != null) {
    errors.push('instalment settings are only valid when allow_instalments is true');
  }
  if (input.feeStartOffsetDays != null && (!Number.isInteger(input.feeStartOffsetDays) || input.feeStartOffsetDays < 0)) {
    errors.push('fee_start_offset_days must be 0 or greater');
  }
  return errors;
}

export interface PublicDirectOffer {
  offerId: string; batchId: string; areaSlug: string; areaLabel: string;
  enrolOpensAt: string | null; enrolClosesAt: string | null;
  fullPayPriceNgn: number;
  instalments: { count: number; frequency: InstalFrequency } | null;
  seatsLeft: number | null; // capacity - paid; null when uncapped
  termsVersion: string | null; // echoed back at enrol; M-FR-2 guards against a stale value
}
export interface PublicOffersResult { offers: PublicDirectOffer[]; degraded: boolean }

/**
 * The public direct-offer wall: only offers that are open right now, whose
 * batch still takes people and whose area is still published. A missing
 * `academy_direct_offers` table (unmigrated stack) degrades to an empty list
 * with `degraded: true` so the page shows a banner instead of a 500.
 */
export async function listPublicDirectOffers(db: Db, now = new Date()): Promise<PublicOffersResult> {
  const { data: rows, error } = await db.from('academy_direct_offers').select('*');
  if (error) return { offers: [], degraded: true }; // unmigrated DB -> banner, not a 500
  const live = ((rows ?? []) as unknown as DirectOfferRow[]).filter((o) => directOfferState(o, now) === 'open');
  if (live.length === 0) return { offers: [], degraded: false };

  const uniq = <T,>(vals: T[]) => Array.from(new Set(vals));
  const batchIds = uniq(live.map((o) => o.batch_id));
  const slugs = uniq(live.map((o) => o.area_slug));

  const [{ data: batches, error: bErr }, { data: areas, error: aErr }] = await Promise.all([
    db.from('academy_batches')
      .select('id, status, start_date, duration_weeks')
      .in('id', batchIds),
    // R11: `is_active` is NOT NULL DEFAULT true on academy_interest_areas, so the
    // published filter is applied in memory from the read column rather than as
    // a `.eq('is_active', true)` modifier — same rows, and the shared fake
    // harness can keep supplying bare area rows.
    db.from('academy_interest_areas')
      .select('slug, label, is_active')
      .in('slug', slugs),
  ]);
  // R12: a failed supporting read must degrade, not masquerade as "no offers"
  if (bErr || aErr) return { offers: [], degraded: true };
  const openBatches = ((batches ?? []) as unknown as Array<{ id: string; status: string; start_date: string | null; duration_weeks: number | null }>)
    .filter((b) => isIntakeOpen(b, now))
    .map((b) => b.id);
  const labels = new Map(
    ((areas ?? []) as unknown as Array<{ slug: string; label: string; is_active?: boolean | null }>)
      .filter((a) => a.is_active !== false)
      .map((a) => [a.slug, a.label]),
  );

  const { data: paidRows, error: pErr } = await db
    .from('academy_self_enrolments')
    .select('offer_id')
    .in('offer_id', uniq(live.map((o) => o.id)))
    .eq('status', 'paid');
  if (pErr) return { offers: [], degraded: true }; // seatsLeft would be commercial fiction without the paid count
  const seatsUsed = new Map<string, number>();
  for (const r of (paidRows ?? []) as unknown as Array<{ offer_id: string }>) {
    seatsUsed.set(r.offer_id, (seatsUsed.get(r.offer_id) ?? 0) + 1);
  }

  const offers: PublicDirectOffer[] = live
    .filter((o) => openBatches.includes(o.batch_id) && labels.has(o.area_slug))
    .map((o) => ({
      offerId: o.id,
      batchId: o.batch_id,
      areaSlug: o.area_slug,
      areaLabel: labels.get(o.area_slug) as string,
      enrolOpensAt: o.enrol_opens_at,
      enrolClosesAt: o.enrol_closes_at,
      fullPayPriceNgn: Number(o.full_pay_price_ngn),
      instalments: o.allow_instalments && o.instalments_count && o.fee_frequency
        ? { count: Number(o.instalments_count), frequency: o.fee_frequency as InstalFrequency }
        : null,
      seatsLeft: o.capacity == null ? null : Math.max(0, Number(o.capacity) - (seatsUsed.get(o.id) ?? 0)),
      termsVersion: o.terms_version,
    }));
  return { offers, degraded: false };
}

// ---------------------------------------------------------------------------
// Task 5 — the self-service checkout. Same tuition rails the admin approval
// path uses (application -> plan -> schedule), opened directly by the learner.
// No money moves here; this only materialises the rows and returns the
// parameters the client hands to Paystack.
// ---------------------------------------------------------------------------

export interface EnrolInput {
  userId: string; batchId: string; areaSlug: string; paymentMode: PaymentMode;
  fullName: string; email: string; phone: string; termsVersion: string; idempotencyKey: string;
}
export interface EnrolOk {
  ok: true; enrolmentId: string; applicationId: string; planId: string; paymentId: string;
  reference: string; amountKobo: number; resumed: boolean;
}
export interface EnrolFail {
  ok: false; status: 400 | 404 | 409 | 410 | 503;
  code: 'invalid' | 'mode_conflict' | 'no_offer' | 'window_closed' | 'already_enrolled' | 'terms_stale';
  message: string;
}
export type EnrolResult = EnrolOk | EnrolFail;

const fail = (status: EnrolFail['status'], code: EnrolFail['code'], message: string): EnrolFail =>
  ({ ok: false, status, code, message });

/** IM-1: a read the rails could not complete is never reported as a verdict
 *  about the learner's enrolment — it is a retryable server-side failure. */
const READ_UNAVAILABLE = 'We could not check this enrolment — try again in a moment.';

async function replayPayload(db: Db, row: SelfEnrolmentRow): Promise<EnrolResult> {
  let planId = '';
  let paymentId = '';
  let amount = Number(row.price_snapshot_ngn);
  const { data: plan, error: planErr } = await db
    .from('academy_installment_plans').select('id').eq('application_id', row.application_id).maybeSingle();
  if (planErr) {
    console.error('[academy/direct] replay plan read failed', planErr);
    return fail(503, 'invalid', READ_UNAVAILABLE);
  }
  if (plan) {
    planId = String((plan as { id: string }).id);
    const { data: first, error: firstErr } = await db
      .from('academy_installment_payments').select('id, amount_ngn')
      .eq('plan_id', planId).eq('installment_number', 1).maybeSingle();
    if (firstErr) {
      console.error('[academy/direct] replay first-payment read failed', firstErr);
      return fail(503, 'invalid', READ_UNAVAILABLE);
    }
    if (first) {
      paymentId = String((first as { id: string }).id);
      amount = Number((first as { amount_ngn: number | string }).amount_ngn);
    }
  }
  // A replay that cannot name the plan and installment-#1 rows would hand the
  // client a 201 whose charge the webhook cannot route (`planId: ''`). Refuse
  // instead — an empty id is an integrity fault, not a resumable checkout.
  if (!planId || !paymentId) {
    console.error('[academy/direct] replay row has no routable plan/payment pair', { enrolmentId: String(row.id) });
    return fail(503, 'invalid', READ_UNAVAILABLE);
  }
  return {
    ok: true, enrolmentId: String(row.id), applicationId: row.application_id,
    planId, paymentId, reference: row.paystack_reference,
    amountKobo: Math.round(amount * 100), resumed: true,
  };
}

export async function createSelfEnrolment(db: Db, input: EnrolInput, now = new Date()): Promise<EnrolResult> {
  const fullName = input.fullName.trim();
  const email = input.email.trim();
  const phone = input.phone.trim();
  if (!fullName || !email || !phone) return fail(400, 'invalid', 'Full name, email and phone are required');
  if (input.paymentMode !== 'full' && input.paymentMode !== 'instalments') {
    return fail(400, 'invalid', 'paymentMode must be "full" or "instalments"');
  }

  // 1. idempotent replay: same user + same key returns the original checkout
  const { data: keyed, error: keyedErr } = await db
    .from('academy_self_enrolments').select('*')
    .eq('user_id', input.userId).eq('idempotency_key', input.idempotencyKey).maybeSingle();
  if (keyedErr) {
    console.error('[academy/direct] keyed replay read failed', keyedErr);
    return fail(503, 'invalid', READ_UNAVAILABLE);
  }
  if (keyed) {
    const row = keyed as unknown as SelfEnrolmentRow;
    // R13: paid is terminal — a retry on the SAME key must not re-present a
    // settled checkout as resumable (double-charge exposure on the money plane).
    if (row.status === 'paid') return fail(409, 'already_enrolled', 'You are already enrolled — open your classroom.');
    // CR-1: the rails refuse a plan switch rather than re-pricing the stored
    // order. Re-pricing would rewrite payment_mode, the plan's
    // installments_count/frequency and the schedule rows — money records —
    // under a partial unique index, and that belongs to the admin console,
    // not to a learner-side replay. Same mode resumes; different mode is
    // refused so the other plan's amount can never be charged under this one.
    if (row.payment_mode !== input.paymentMode) {
      return fail(
        409,
        'mode_conflict',
        'You already have a different payment plan open for this cohort — finish that payment, or ask admissions to close it, before switching.',
      );
    }
    return replayPayload(db, row);
  }

  // 2. one checkout per learner per offer plane (spec §8)
  const { data: existing, error: existingErr } = await db
    .from('academy_self_enrolments').select('*')
    .eq('user_id', input.userId).eq('batch_id', input.batchId).eq('area_slug', input.areaSlug).maybeSingle();
  if (existingErr) {
    console.error('[academy/direct] cohort replay read failed', existingErr);
    return fail(503, 'invalid', READ_UNAVAILABLE);
  }
  if (existing) {
    const row = existing as unknown as SelfEnrolmentRow;
    if (row.status === 'paid') return fail(409, 'already_enrolled', 'You are already enrolled — open your classroom.');
    if (row.status === 'expired' || row.status === 'flagged') {
      return fail(409, 'already_enrolled', 'This enrolment needs academy staff review.');
    }
    // CR-1: same rule as the keyed site above — refusing (409 mode_conflict)
    // instead of re-pricing keeps the stored money records immutable from the
    // storefront; re-pricing an open order is an admin-console operation.
    if (row.payment_mode !== input.paymentMode) {
      return fail(
        409,
        'mode_conflict',
        'You already have a different payment plan open for this cohort — finish that payment, or ask admissions to close it, before switching.',
      );
    }
    return replayPayload(db, row); // pending/failed -> resume the SAME enrolment + reference
  }

  // 3. the server re-reads the offer; the client never sends an amount
  const { data: offerRow, error: offerErr } = await db
    .from('academy_direct_offers').select('*')
    .eq('batch_id', input.batchId).eq('area_slug', input.areaSlug).maybeSingle();
  if (offerErr) {
    // IM-1: a failed read is NOT `no_offer` — "the cohort closed" would tell
    // the learner not to retry when the server merely could not look.
    console.error('[academy/direct] offer read failed', offerErr);
    return fail(503, 'invalid', READ_UNAVAILABLE);
  }
  if (!offerRow) return fail(404, 'no_offer', 'This cohort is not open for self-enrolment.');
  const offer = offerRow as unknown as DirectOfferRow;
  const state = directOfferState(offer, now);
  if (state !== 'open') {
    return fail(410, 'window_closed', state === 'retired'
      ? 'Enrolment for this cohort has closed.'
      : 'Enrolment for this cohort is not open right now.');
  }
  if (input.paymentMode === 'instalments' && !offer.allow_instalments) {
    return fail(400, 'invalid', 'Instalments are not offered for this cohort.');
  }
  // M-FR-2: spec §8 "Terms version bumped mid-flow -> 409; re-present checkbox".
  // An offer whose terms were revised since the checkout opened must not mint an
  // application stamped with a terms version the learner never saw (the insert
  // below snapshots it). Null/empty offer terms = nothing to be stale against.
  if (offer.terms_version && input.termsVersion !== offer.terms_version) {
    return fail(409, 'terms_stale', 'The terms have changed — please review them again.');
  }

  const price = Number(offer.full_pay_price_ngn);
  const count = input.paymentMode === 'full' ? 1 : Math.max(2, Math.min(12, Number(offer.instalments_count ?? 2)));
  const frequency: InstalFrequency = input.paymentMode === 'full'
    ? 'monthly' // "upfront is not a cadence" — single payment stored as monthly count 1
    : (String(offer.fee_frequency) as InstalFrequency);
  const amounts = splitInstalments(price, count);
  // I-1: splitInstalments floors each slice and gives the remainder to the
  // last row, so a low-priced multi-instalment offer can produce amounts[0]=0
  // — a Paystack sheet opened at 0 kobo AFTER pending application/plan/payment
  // rows exist. Nothing may reach the gateway priced at zero.
  if (!(Number(amounts[0]) > 0)) {
    return fail(400, 'invalid', 'This offer price is too low to split into instalments.');
  }

  // 4. the self-approving application (same row the approval flow reviews)
  const reference = `academy-direct-${crypto.randomUUID()}`;
  const { data: application, error: appErr } = await db.from('academy_applications').insert({
    batch_id: input.batchId,
    user_id: input.userId,
    full_name: fullName,
    email,
    phone,
    talent_category: 'film_production',
    status: 'pending',
    payment_status: 'pending',
    payment_preference: input.paymentMode === 'full' ? 'one_off' : 'installment',
    tuition_total_ngn: price,
    areas_of_interest: [offer.area_slug],
    terms_accepted: true,
    terms_accepted_at: now.toISOString(),
    selected_options: {
      direct_offer: true,
      offer_id: offer.id,
      payment_mode: input.paymentMode,
      terms_version: input.termsVersion || offer.terms_version || '',
      instalments_count: count,
      fee_frequency: frequency,
    },
  }).select('id').single();
  if (appErr || !application) return fail(400, 'invalid', 'Could not create the enrolment application.');
  const applicationId = String((application as { id: string }).id);

  // 5. normal rails: plan + schedule (full pay = installments_count 1)
  const { data: plan, error: planErr } = await db.from('academy_installment_plans').insert({
    application_id: applicationId,
    batch_id: input.batchId,
    total_amount_ngn: price,
    installments_count: count,
    frequency,
    status: 'active',
  }).select('id').single();
  if (planErr || !plan) return fail(400, 'invalid', 'Could not create the tuition plan.');
  const planId = String((plan as { id: string }).id);

  const startDate = new Date(now.getTime());
  startDate.setUTCDate(startDate.getUTCDate() + Math.max(0, Number(offer.fee_start_offset_days ?? 0)));
  const dates = dueDatesFor(startDate, count, frequency);
  const { data: paymentRows, error: payErr } = await db.from('academy_installment_payments')
    .insert(amounts.map((amount, i) => ({
      plan_id: planId, installment_number: i + 1, amount_ngn: amount,
      due_date: dates[i], status: 'pending', payment_provider: 'paystack',
    })))
    .select('id, installment_number');
  if (payErr) return fail(400, 'invalid', 'Could not create the payment schedule.');
  const first = ((paymentRows ?? []) as unknown as Array<{ id: string; installment_number: number }>)
    .find((p) => p.installment_number === 1);
  if (!first) return fail(400, 'invalid', 'Could not create the payment schedule.');

  // 6. checkout row (enrolment last: it links everything)
  const { data: enrolment, error: enrolErr } = await db.from('academy_self_enrolments').insert({
    user_id: input.userId,
    offer_id: offer.id,
    batch_id: input.batchId,
    area_slug: input.areaSlug,
    application_id: applicationId,
    payment_mode: input.paymentMode,
    price_snapshot_ngn: price,
    status: 'pending',
    paystack_reference: reference,
    idempotency_key: input.idempotencyKey,
  }).select('id').single();
  if (enrolErr || !enrolment) return fail(409, 'already_enrolled', 'An enrolment for this cohort already exists.');

  return {
    ok: true,
    enrolmentId: String((enrolment as { id: string }).id),
    applicationId, planId, paymentId: first.id, reference,
    amountKobo: Math.round(Number(amounts[0]) * 100),
    resumed: false,
  };
}

// ---------------------------------------------------------------------------
// Task 6 — settling. Money truth lives on the normal tuition rails (the Go
// confirm rail marks installment #1 paid); this is the seat-guarded promotion of
// the enrolment row that follows it. Nothing here approves on trust: the RPC
// re-verifies the payment under locks, so a caller that lies about a webhook
// still gets 'unpaid' back.
// ---------------------------------------------------------------------------

/** Every scalar `confirm_direct_enrolment` can return (migration 20273300000001). */
export type RpcEnrolmentResult =
  | 'approved' | 'noop' | 'sold_out' | 'unpaid' | 'not_found'
  | 'failed' | 'expired' | 'flagged' | 'captured_no_seat';

export async function settleSelfEnrolment(db: Db, enrolmentId: string): Promise<{ result: RpcEnrolmentResult; applicationId?: string }> {
  const { data, error } = await db.rpc('confirm_direct_enrolment', { p_enrolment_id: enrolmentId });
  if (error) {
    console.error('[academy/direct] confirm_direct_enrolment failed', error);
    return { result: 'unpaid' }; // fail closed: nothing is approved on RPC trouble
  }
  const result = String(data ?? 'not_found') as RpcEnrolmentResult;
  if (result === 'approved' || result === 'noop') {
    const { data: row } = await db.from('academy_self_enrolments').select('application_id').eq('id', enrolmentId).maybeSingle();
    return { result, applicationId: row ? String((row as { application_id: string }).application_id) : undefined };
  }
  return { result };
}

/**
 * Idempotent settle used by every post-payment path (verify route, member
 * confirm, webhook fulfilment). Cheap for ordinary applications: one indexed
 * select that finds nothing. Only pending/failed rows are promoted — the RPC
 * itself re-verifies installment #1, so this never approves on trust.
 */
export async function settleSelfEnrolmentByApplication(db: Db, applicationId: string): Promise<RpcEnrolmentResult | 'not_direct'> {
  const { data: row } = await db.from('academy_self_enrolments').select('id, status').eq('application_id', applicationId).maybeSingle();
  if (!row) return 'not_direct';
  const status = String((row as { status: string }).status);
  if (status === 'paid') return 'noop';
  if (status !== 'pending' && status !== 'failed') return status as RpcEnrolmentResult;
  const settled = await settleSelfEnrolment(db, String((row as { id: string }).id));
  if (settled.result === 'approved') {
    await ensureEnrollment(db, applicationId).catch((e) => {
      console.error('[academy/direct] ensureEnrollment after settle failed', e);
    });
  }
  return settled.result;
}
