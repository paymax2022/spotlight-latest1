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
