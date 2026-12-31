// frontend-web/tests/unit/golden-path/academy-direct-enrol.spec.ts
// Full backend chain: enrol -> go-rail settle -> verify -> approved application ->
// listPublicDirectOffers reflects the taken seat. Fake rails stand in for Go; the
// RPC result is scripted exactly as Task 2's replay proves the real one behaves.
import { describe, expect, it } from 'vitest';
import { fakeDb } from '../academy/fakeDb';
import {
  createSelfEnrolment, listPublicDirectOffers, settleSelfEnrolment,
} from '@/src/server/services/academy/directEnrol';

const now = new Date('2027-01-15T12:00:00Z');

describe('academy direct enrolment golden path', () => {
  it('full pay: enrolment, payment settle, seat taken', async () => {
    const db = fakeDb({
      academy_direct_offers: [{
        id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
        enrol_opens_at: null, enrol_closes_at: null, capacity: 2,
        full_pay_price_ngn: '75000.00', allow_instalments: true,
        instalments_count: 3, fee_frequency: 'monthly', fee_start_offset_days: 0, terms_version: 'v2',
      }],
      academy_batches: [{ id: 'b1', status: 'scheduled', start_date: '2027-02-01', duration_weeks: 6 }],
      academy_interest_areas: [{ slug: 'directing', label: 'Directing', is_active: true }],
      academy_self_enrolments: [], academy_applications: [],
      academy_installment_plans: [], academy_installment_payments: [],
    });

    const before = await listPublicDirectOffers(db, now);
    expect(before.offers[0]).toMatchObject({ seatsLeft: 2, fullPayPriceNgn: 75000 });

    const enrol = await createSelfEnrolment(db, {
      userId: 'u1', batchId: 'b1', areaSlug: 'directing', paymentMode: 'full',
      fullName: 'Ada', email: 'ada@example.com', phone: '+2348012345678',
      termsVersion: 'v2', idempotencyKey: 'k1',
    }, now);
    expect(enrol.ok).toBe(true);
    if (!enrol.ok) return;

    // The Go rail settles installment #1 (conditional UPDATE -> status 'paid').
    // Simulate the rail by marking the created row paid in the fixture set.
    const settledRow = db.inserts.filter((i) => i.table === 'academy_installment_payments');
    expect(settledRow).toHaveLength(1);
    (settledRow[0].row as Record<string, unknown>).status = 'paid';

    db.setRpc('confirm_direct_enrolment', ({ p_enrolment_id }) => {
      // mirror the real RPC's effect on the fake tables
      const enrolments = (db as unknown as { inserts: Array<{ table: string; row: Record<string, unknown> }> })
        .inserts.filter((i) => i.table === 'academy_self_enrolments');
      const row = enrolments.find((i) => i.row.id === p_enrolment_id);
      if (row) { row.row.status = 'paid'; row.row.confirmed_at = now.toISOString(); }
      const apps = db.inserts.filter((i) => i.table === 'academy_applications');
      if (apps[0]) apps[0].row.status = 'approved';
      return { data: 'approved', error: null };
    });

    const settle = await settleSelfEnrolment(db, enrol.enrolmentId);
    expect(settle).toEqual({ result: 'approved', applicationId: enrol.applicationId });

    const after = await listPublicDirectOffers(db, now);
    expect(after.offers[0].seatsLeft).toBe(1);
  });
});
