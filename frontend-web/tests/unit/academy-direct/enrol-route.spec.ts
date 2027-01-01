import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../academy/fakeDb';

afterEach(() => vi.unstubAllEnvs());

const h = vi.hoisted(() => ({ db: null as unknown, user: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => h.db }));
vi.mock('@/src/lib/auth/request', () => ({
  requireRequestUser: async () => { if (!h.user) throw new Error('UNAUTHORIZED'); return h.user; },
}));
import { POST } from '@/app/api/academy/enrol/route';

const req = (body: unknown) =>
  new Request('http://localhost/api/academy/enrol', {
    method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'k1' },
    body: JSON.stringify(body),
  });

describe('POST /api/academy/enrol', () => {
  it('requires authentication', async () => {
    h.user = null; h.db = fakeDb({});
    const res = await POST(req({ batchId: 'b1', areaSlug: 'directing', paymentMode: 'full' }));
    expect(res.status).toBe(401);
  });

  it('rejects a missing paymentMode with 400', async () => {
    h.user = { id: 'u1' }; h.db = fakeDb({});
    const res = await POST(req({ batchId: 'b1', areaSlug: 'directing' }));
    expect(res.status).toBe(400);
  });

  it('creates the checkout and reports the paystack public key field', async () => {
    // A4 moved the gate server-side: only a usable publishable key lets a row
    // be minted at all, so this success case must present one.
    vi.stubEnv('NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY', 'pk_test_academye2efake123');
    h.user = { id: 'u1' };
    h.db = fakeDb({
      academy_direct_offers: [{
        id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
        enrol_opens_at: null, enrol_closes_at: null, capacity: null,
        full_pay_price_ngn: '50000.00', allow_instalments: false,
        instalments_count: null, fee_frequency: null, fee_start_offset_days: 0, terms_version: 'v2',
      }],
      academy_self_enrolments: [], academy_applications: [],
      academy_installment_plans: [], academy_installment_payments: [],
    });
    const res = await POST(req({
      batchId: 'b1', areaSlug: 'directing', paymentMode: 'full',
      fullName: 'Ada', email: 'ada@example.com', phone: '+2348012345678', termsVersion: 'v2',
    }));
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.amountKobo).toBe(5000000);
    expect(typeof json.paystackPublicKey).toBe('string');
  });
});

// A4 (brief commit A): a misconfigured deployment must not mint a pending order
// it cannot pay. The POST checks the env key BEFORE the service runs, so the
// refusal leaves zero rows behind — the panel's after-POST check only ever
// fires on a server that lied about being configurable.
describe('POST /api/academy/enrol gateway-config gate (A4)', () => {
  const offerTables = () => ({
    academy_direct_offers: [{
      id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
      enrol_opens_at: null, enrol_closes_at: null, capacity: null,
      full_pay_price_ngn: '50000.00', allow_instalments: false,
      instalments_count: null, fee_frequency: null, fee_start_offset_days: 0, terms_version: 'v2',
    }],
    academy_self_enrolments: [], academy_applications: [],
    academy_installment_plans: [], academy_installment_payments: [],
  });

  for (const [label, key] of [['unset', ''], ['filler literal', 'pk_test_xxx'], ['no prefix', 'replace-with-paystack-test-key']] as const) {
    it(`refuses with 503 + envelope when the key is ${label}, creating no row`, async () => {
      vi.stubEnv('NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY', key);
      h.user = { id: 'u1' };
      h.db = fakeDb(offerTables());
      const res = await POST(req({
        batchId: 'b1', areaSlug: 'directing', paymentMode: 'full',
        fullName: 'Ada', email: 'ada@example.com', phone: '+2348012345678', termsVersion: 'v2',
      }));
      expect(res.status).toBe(503);
      const json = (await res.json()) as Record<string, unknown>;
      expect(json).toMatchObject({
        success: false,
        code: 'invalid',
        error: 'The payment gateway is not configured. Please contact admissions.',
      });
      expect((h.db as ReturnType<typeof fakeDb>).inserts).toHaveLength(0);
    });
  }
});
