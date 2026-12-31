import { describe, expect, it } from 'vitest';
import { fakeDb } from '../academy/fakeDb';
import { createSelfEnrolment } from '@/src/server/services/academy/directEnrol';

const now = new Date('2027-01-15T12:00:00Z');
const offer = {
  id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
  enrol_opens_at: '2027-01-01T00:00:00Z', enrol_closes_at: '2027-01-31T00:00:00Z',
  capacity: 5, full_pay_price_ngn: '100000.00', allow_instalments: true,
  instalments_count: 3, fee_frequency: 'monthly', fee_start_offset_days: 7, terms_version: 'v2',
};
const input = {
  userId: 'u1', batchId: 'b1', areaSlug: 'directing', paymentMode: 'full' as const,
  fullName: ' Ada O ', email: ' ada@example.com ', phone: '+2348012345678',
  termsVersion: 'v2', idempotencyKey: 'k1',
};

function tables(over: Record<string, Record<string, unknown>[]> = {}) {
  return {
    academy_direct_offers: [offer],
    academy_self_enrolments: [],
    academy_applications: [],
    academy_installment_plans: [],
    academy_installment_payments: [],
    ...over,
  };
}

describe('createSelfEnrolment', () => {
  it('full pay materialises application, 1× monthly plan, one payment, pending enrolment', async () => {
    const db = fakeDb(tables());
    const res = await createSelfEnrolment(db, input, now);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const app = db.inserts.find((i) => i.table === 'academy_applications');
    expect(app?.row).toMatchObject({
      batch_id: 'b1', user_id: 'u1', full_name: 'Ada O', email: 'ada@example.com',
      talent_category: 'film_production', status: 'pending', payment_preference: 'one_off',
      tuition_total_ngn: 100000, terms_accepted: true,
    });
    const plan = db.inserts.find((i) => i.table === 'academy_installment_plans');
    expect(plan?.row).toMatchObject({ installments_count: 1, frequency: 'monthly', status: 'active' });
    const payments = db.inserts.filter((i) => i.table === 'academy_installment_payments');
    expect(payments).toHaveLength(1);
    expect(payments[0].row).toMatchObject({ installment_number: 1, amount_ngn: 100000, status: 'pending' });
    const enrol = db.inserts.find((i) => i.table === 'academy_self_enrolments');
    expect(enrol?.row).toMatchObject({
      offer_id: 'o1', payment_mode: 'full', price_snapshot_ngn: 100000,
      status: 'pending', idempotency_key: 'k1',
    });
    expect(res.reference).toMatch(/^academy-direct-/);
    expect(res.amountKobo).toBe(10000000);
    expect(res.resumed).toBe(false);
  });

  it('instalments mode splits the snapshot price over the offer cadence with offset due dates', async () => {
    const db = fakeDb(tables());
    const res = await createSelfEnrolment(db, { ...input, paymentMode: 'instalments' }, now);
    if (!res.ok) { expect(res).toBe(true); return; }
    const payments = db.inserts.filter((i) => i.table === 'academy_installment_payments').map((i) => i.row);
    expect(payments.map((p) => p.amount_ngn)).toEqual([33333.33, 33333.33, 33333.34]);
    expect(payments.map((p) => p.due_date)).toEqual(['2027-01-22', '2027-02-22', '2027-03-22']);
    const plan = db.inserts.find((i) => i.table === 'academy_installment_plans');
    expect(plan?.row).toMatchObject({ installments_count: 3, frequency: 'monthly' });
    const app = db.inserts.find((i) => i.table === 'academy_applications');
    expect(app?.row.payment_preference).toBe('installment');
    // amount due now = installment #1
    expect(res.amountKobo).toBe(3333333);
  });

  it('replays the original response for the same idempotency key', async () => {
    const db = fakeDb(tables({
      academy_self_enrolments: [{
        id: 'e-old', user_id: 'u1', offer_id: 'o1', batch_id: 'b1', area_slug: 'directing',
        application_id: 'a-old', payment_mode: 'full', price_snapshot_ngn: '100000.00',
        status: 'pending', paystack_reference: 'academy-direct-old', idempotency_key: 'k1',
      }],
      academy_installment_plans: [{ id: 'p-old', application_id: 'a-old' }],
      academy_installment_payments: [{ id: 'pay-old', plan_id: 'p-old', installment_number: 1, amount_ngn: '100000.00' }],
    }));
    const res = await createSelfEnrolment(db, input, now);
    expect(res).toMatchObject({ ok: true, enrolmentId: 'e-old', applicationId: 'a-old', planId: 'p-old', paymentId: 'pay-old', reference: 'academy-direct-old', resumed: true });
    expect(db.inserts.filter((i) => i.table === 'academy_applications')).toHaveLength(0);
  });

  it('paid enrolment refuses with 409 already_enrolled', async () => {
    const db = fakeDb(tables({
      academy_self_enrolments: [{
        id: 'e1', user_id: 'u1', batch_id: 'b1', area_slug: 'directing', application_id: 'a1',
        status: 'paid', paystack_reference: 'r', idempotency_key: 'k0',
      }],
    }));
    const res = await createSelfEnrolment(db, input, now);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res).toMatchObject({ status: 409, code: 'already_enrolled' });
  });

  it('a paid enrolment retried on the SAME idempotency key is refused, not resumed (R13)', async () => {
    const db = fakeDb(tables({
      academy_self_enrolments: [{
        id: 'e1', user_id: 'u1', offer_id: 'o1', batch_id: 'b1', area_slug: 'directing',
        status: 'paid', paystack_reference: 'academy-direct-paid', idempotency_key: 'k1',
      }],
    }));
    const res = await createSelfEnrolment(db, input, now);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res).toMatchObject({ status: 409, code: 'already_enrolled' });
    expect(db.inserts).toHaveLength(0);
  });

  it('a failed checkout resumes the same enrolment and reference (spec §8)', async () => {
    const db = fakeDb(tables({
      academy_self_enrolments: [{
        id: 'e1', user_id: 'u1', offer_id: 'o1', batch_id: 'b1', area_slug: 'directing',
        application_id: 'a1', payment_mode: 'full', price_snapshot_ngn: '100000.00',
        status: 'failed', paystack_reference: 'academy-direct-x', idempotency_key: 'k0',
      }],
      academy_installment_plans: [{ id: 'p1', application_id: 'a1' }],
      academy_installment_payments: [{ id: 'pay1', plan_id: 'p1', installment_number: 1, amount_ngn: '100000.00' }],
    }));
    const res = await createSelfEnrolment(db, { ...input, idempotencyKey: 'k9' }, now);
    expect(res).toMatchObject({ ok: true, enrolmentId: 'e1', reference: 'academy-direct-x', resumed: true });
  });

  it('closed window is 410, missing offer 404, instalments-only refusal 400', async () => {
    const closed = fakeDb(tables({ academy_direct_offers: [{ ...offer, enrol_closes_at: '2027-01-01T00:00:00Z' }] }));
    expect(await createSelfEnrolment(closed, input, now)).toMatchObject({ ok: false, status: 410, code: 'window_closed' });
    const none = fakeDb(tables({ academy_direct_offers: [] }));
    expect(await createSelfEnrolment(none, input, now)).toMatchObject({ ok: false, status: 404, code: 'no_offer' });
    const noInst = fakeDb(tables({ academy_direct_offers: [{ ...offer, allow_instalments: false, instalments_count: null, fee_frequency: null }] }));
    expect(await createSelfEnrolment(noInst, { ...input, paymentMode: 'instalments' }, now))
      .toMatchObject({ ok: false, status: 400, code: 'invalid' });
  });

  it('a terms version bumped mid-flow is 409 terms_stale before any insert (spec §8)', async () => {
    // The offer fixture carries terms_version 'v2'; the learner accepted 'v1'.
    // Without the guard this same call inserts and stamps 'v1' as accepted.
    const db = fakeDb(tables());
    const res = await createSelfEnrolment(db, { ...input, termsVersion: 'v1' }, now);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res).toMatchObject({ status: 409, code: 'terms_stale' });
    expect(db.inserts).toHaveLength(0);
  });

  it('missing contact fields are rejected before any insert', async () => {
    const db = fakeDb(tables());
    const res = await createSelfEnrolment(db, { ...input, phone: '  ' }, now);
    expect(res).toMatchObject({ ok: false, status: 400, code: 'invalid' });
    expect(db.inserts).toHaveLength(0);
  });
});
