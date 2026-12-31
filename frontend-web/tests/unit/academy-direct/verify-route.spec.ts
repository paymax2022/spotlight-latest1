import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../academy/fakeDb';

const h = vi.hoisted(() => ({
  db: null as unknown,
  user: { id: 'u1' } as unknown,
  go: { status: 200, body: {} as Record<string, unknown> },
}));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => h.db }));
vi.mock('@/src/lib/auth/request', () => ({ requireRequestUser: async () => h.user }));
vi.mock('@/src/lib/go-backend', () => ({
  proxyToGoBackend: vi.fn(async () => ({
    status: h.go.status,
    ok: h.go.status >= 200 && h.go.status < 300,
    json: async () => h.go.body,
  })),
}));
vi.mock('@/src/server/services/academy', () => ({ ensureEnrollment: vi.fn(async () => undefined) }));
vi.mock('@/src/lib/email', () => ({ sendTransactionalEmail: vi.fn(async () => undefined) }));
import { POST } from '@/app/api/academy/enrol/verify/route';
import { proxyToGoBackend } from '@/src/lib/go-backend';

const req = (body: unknown) =>
  new Request('http://localhost/api/academy/enrol/verify', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

function enrolmentDb(over: Record<string, unknown> = {}) {
  return fakeDb({
    academy_self_enrolments: [{
      id: 'e1', user_id: 'u1', application_id: 'a1', status: 'pending',
      paystack_reference: 'academy-direct-x', offer_id: 'o1', batch_id: 'b1',
      area_slug: 'directing', payment_mode: 'full', price_snapshot_ngn: '100000.00',
      idempotency_key: 'k1', ...over,
    }],
    academy_installment_plans: [{ id: 'p1', application_id: 'a1' }],
    academy_installment_payments: [{ id: 'pay1', plan_id: 'p1', installment_number: 1, status: 'paid', amount_ngn: '100000.00' }],
    academy_applications: [{ id: 'a1', full_name: 'Ada', email: 'ada@example.com' }],
  });
}

beforeEach(() => {
  vi.mocked(proxyToGoBackend).mockClear();
  h.user = { id: 'u1' };
  h.go = { status: 200, body: { data: { applicationId: 'a1' } } };
});

describe('POST /api/academy/enrol/verify', () => {
  it('confirms through the Go rail with the derived idempotency key, then runs the RPC', async () => {
    h.db = enrolmentDb();
    (h.db as ReturnType<typeof fakeDb>).setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, status: 'approved' });
    expect(proxyToGoBackend).toHaveBeenCalledWith(
      expect.anything(),
      '/api/finance/academy/tuition/confirm',
      expect.objectContaining({
        body: { planId: 'p1', paymentId: 'pay1', reference: 'academy-direct-x' },
        headers: { 'Idempotency-Key': 'academy-tuition-confirm:pay1:academy-direct-x' },
      }),
    );
    expect((h.db as ReturnType<typeof fakeDb>).rpcCalls).toHaveLength(1);
  });

  it('a 409 idempotency_collision proceeds to the RPC (first attempt already settled)', async () => {
    h.db = enrolmentDb();
    (h.db as ReturnType<typeof fakeDb>).setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    h.go = { status: 409, body: { code: 'idempotency_collision' } };
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(await res.json()).toMatchObject({ success: true, status: 'approved' });
  });

  it('gateway failure never fail-opens: honest pending, RPC untouched', async () => {
    h.db = enrolmentDb();
    h.go = { status: 502, body: { error: 'provider unreachable' } };
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(await res.json()).toMatchObject({ success: true, status: 'pending' });
    expect((h.db as ReturnType<typeof fakeDb>).rpcCalls).toHaveLength(0);
  });

  it('foreign enrolments are refused with 403', async () => {
    h.db = enrolmentDb();
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(res.status).toBe(200); // sanity: owner path works
    h.user = { id: 'someone-else' };
    const res2 = await POST(req({ enrolmentId: 'e1' }));
    expect(res2.status).toBe(403);
  });

  it('already-paid enrolments short-circuit to approved', async () => {
    h.db = enrolmentDb({ status: 'paid' });
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(await res.json()).toMatchObject({ success: true, status: 'approved' });
    expect(proxyToGoBackend).not.toHaveBeenCalled();
  });
});
