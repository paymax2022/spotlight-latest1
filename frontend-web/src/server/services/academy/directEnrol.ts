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
    }));
  return { offers, degraded: false };
}
