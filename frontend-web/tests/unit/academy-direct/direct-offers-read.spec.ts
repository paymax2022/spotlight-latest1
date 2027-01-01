import { describe, expect, it } from 'vitest';
import { fakeDb } from '../academy/fakeDb';
import { listPublicDirectOffers } from '@/src/server/services/academy/directEnrol';

const now = new Date('2027-01-15T12:00:00Z');
const batch = { id: 'b1', status: 'scheduled', start_date: '2027-02-01', duration_weeks: 6 };
const area = { slug: 'directing', label: 'Directing' };

function baseTables(over: Record<string, Record<string, unknown>[]> = {}) {
  return {
    academy_direct_offers: [],
    academy_batches: [batch],
    academy_interest_areas: [area],
    academy_self_enrolments: [],
    ...over,
  };
}

describe('listPublicDirectOffers', () => {
  it('returns an open offer with seats computed', async () => {
    const db = fakeDb(baseTables({
      academy_direct_offers: [{
        id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
        enrol_opens_at: '2027-01-01T00:00:00Z', enrol_closes_at: '2027-01-31T00:00:00Z',
        capacity: 10, full_pay_price_ngn: '50000.00', allow_instalments: true,
        instalments_count: 4, fee_frequency: 'monthly', fee_start_offset_days: 0,
        terms_version: 'v3',
      }],
      academy_self_enrolments: [
        { id: 'e1', offer_id: 'o1', status: 'paid' },
        { id: 'e2', offer_id: 'o1', status: 'pending' },
      ],
    }));
    const res = await listPublicDirectOffers(db, now);
    expect(res.degraded).toBe(false);
    expect(res.offers).toHaveLength(1);
    expect(res.offers[0]).toMatchObject({
      offerId: 'o1', batchId: 'b1', areaSlug: 'directing', areaLabel: 'Directing',
      fullPayPriceNgn: 50000, seatsLeft: 9,
      instalments: { count: 4, frequency: 'monthly' },
    });
    expect(res.offers[0]).toMatchObject({ termsVersion: 'v3' });
  });

  it('surfaces a null terms version — the M-FR-2 nothing-to-be-stale-against path', async () => {
    const db = fakeDb(baseTables({
      academy_direct_offers: [{
        id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
        enrol_opens_at: null, enrol_closes_at: null, capacity: null,
        full_pay_price_ngn: 20000, allow_instalments: false, instalments_count: null, fee_frequency: null,
        terms_version: null,
      }],
    }));
    const res = await listPublicDirectOffers(db, now);
    expect(res.offers[0]).toMatchObject({ termsVersion: null });
  });

  it('hides retired, scheduled, closed, completed-batch and inactive-area offers', async () => {
    const db = fakeDb(baseTables({
      academy_direct_offers: [
        { id: 'r', batch_id: 'b1', area_slug: 'directing', is_active: false, enrol_opens_at: null, enrol_closes_at: null, capacity: null, full_pay_price_ngn: 1, allow_instalments: false, instalments_count: null, fee_frequency: null },
        { id: 's', batch_id: 'b1', area_slug: 'directing', is_active: true, enrol_opens_at: '2027-02-01T00:00:00Z', enrol_closes_at: null, capacity: null, full_pay_price_ngn: 1, allow_instalments: false, instalments_count: null, fee_frequency: null },
        { id: 'c', batch_id: 'b1', area_slug: 'directing', is_active: true, enrol_opens_at: null, enrol_closes_at: '2027-01-01T00:00:00Z', capacity: null, full_pay_price_ngn: 1, allow_instalments: false, instalments_count: null, fee_frequency: null },
        { id: 'x', batch_id: 'gone', area_slug: 'directing', is_active: true, enrol_opens_at: null, enrol_closes_at: null, capacity: null, full_pay_price_ngn: 1, allow_instalments: false, instalments_count: null, fee_frequency: null },
        { id: 'y', batch_id: 'b1', area_slug: 'inactive-craft', is_active: true, enrol_opens_at: null, enrol_closes_at: null, capacity: null, full_pay_price_ngn: 1, allow_instalments: false, instalments_count: null, fee_frequency: null },
      ],
      academy_interest_areas: [area, { slug: 'inactive-craft', label: 'Off', is_active: false }],
    }));
    // academy_batches filter: 'gone' is not in the batch table => invisible
    (db as any).__unused = null;
    const res = await listPublicDirectOffers(db, now);
    expect(res.offers).toEqual([]);
  });

  it('uncapped offers report seatsLeft null', async () => {
    const db = fakeDb(baseTables({
      academy_direct_offers: [{
        id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
        enrol_opens_at: null, enrol_closes_at: null, capacity: null,
        full_pay_price_ngn: 20000, allow_instalments: false, instalments_count: null, fee_frequency: null,
      }],
    }));
    const res = await listPublicDirectOffers(db, now);
    expect(res.offers[0].seatsLeft).toBeNull();
    expect(res.offers[0].instalments).toBeNull();
  });

  it('degrades instead of throwing when the offers table is missing', async () => {
    const db = fakeDb(baseTables(), ['academy_direct_offers']);
    const res = await listPublicDirectOffers(db, now);
    expect(res).toEqual({ offers: [], degraded: true });
  });

  it('degrades — never stale seats — when a supporting read fails', async () => {
    const db = fakeDb(baseTables({
      academy_direct_offers: [{
        id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
        enrol_opens_at: null, enrol_closes_at: null, capacity: 10,
        full_pay_price_ngn: 50000, allow_instalments: false, instalments_count: null, fee_frequency: null,
      }],
      academy_self_enrolments: [{ id: 'e1', offer_id: 'o1', status: 'paid' }],
    }), ['academy_self_enrolments']);
    const res = await listPublicDirectOffers(db, now);
    expect(res).toEqual({ offers: [], degraded: true });
  });
});
