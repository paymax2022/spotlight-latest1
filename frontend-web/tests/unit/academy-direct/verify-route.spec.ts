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
  // R17: a real Response mirrors go-backend.ts's Promise<NextResponse> contract —
  // .json() genuinely consumes the body, so a route that returned a consumed
  // upstream (pre-R16) fails the passthrough test instead of passing tautologically.
  proxyToGoBackend: vi.fn(async () =>
    new Response(JSON.stringify(h.go.body), { status: h.go.status }),
  ),
}));
vi.mock('@/src/server/services/academy', () => ({ ensureEnrollment: vi.fn(async () => undefined) }));
vi.mock('@/src/lib/email', () => ({ sendTransactionalEmail: vi.fn(async () => undefined) }));
import { POST } from '@/app/api/academy/enrol/verify/route';
import { proxyToGoBackend } from '@/src/lib/go-backend';
import { ensureEnrollment } from '@/src/server/services/academy';
import { sendTransactionalEmail } from '@/src/lib/email';

const req = (body: unknown) =>
  new Request('http://localhost/api/academy/enrol/verify', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

function enrolmentDb(over: Record<string, unknown> = {}, failing: string[] = []) {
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
  }, failing);
}

beforeEach(() => {
  vi.mocked(proxyToGoBackend).mockClear();
  vi.mocked(ensureEnrollment).mockClear();
  vi.mocked(sendTransactionalEmail).mockClear();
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

  it('a client-echoed reference cannot change the rail payload (R15)', async () => {
    h.db = enrolmentDb();
    (h.db as ReturnType<typeof fakeDb>).setRpc('confirm_direct_enrolment', () => ({ data: 'noop', error: null }));
    await POST(req({ enrolmentId: 'e1', reference: 'academy-direct-swap' }));
    expect(proxyToGoBackend).toHaveBeenCalledWith(
      expect.anything(),
      '/api/finance/academy/tuition/confirm',
      expect.objectContaining({
        method: 'POST',
        body: { planId: 'p1', paymentId: 'pay1', reference: 'academy-direct-x' },
        headers: { 'Idempotency-Key': 'academy-tuition-confirm:pay1:academy-direct-x' },
      }),
    );
  });

  it('a non-collision 409 passes through with its body intact (R16)', async () => {
    h.db = enrolmentDb();
    h.go = { status: 409, body: { code: 'reference_reused' } };
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'reference_reused' });
    expect((h.db as ReturnType<typeof fakeDb>).rpcCalls).toHaveLength(0);
  });

  it('a rail wire fault answers honest pending AND logs (R14)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.db = enrolmentDb();
    h.go = { status: 502, body: { error: 'provider unreachable' } };
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(await res.json()).toMatchObject({ success: true, status: 'pending' });
    expect(warn).toHaveBeenCalledWith(
      '[academy/enrol/verify] confirm rail not ok',
      expect.objectContaining({ status: 502 }),
    );
    warn.mockRestore();
  });

  it('approved-observed-here runs ensureEnrollment + email exactly once; noop runs neither (R9 invariant)', async () => {
    h.db = enrolmentDb();
    (h.db as ReturnType<typeof fakeDb>).setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(await res.json()).toMatchObject({ success: true, status: 'approved' });
    expect(ensureEnrollment).toHaveBeenCalledTimes(1);
    expect(sendTransactionalEmail).toHaveBeenCalledTimes(1);

    vi.mocked(ensureEnrollment).mockClear();
    vi.mocked(sendTransactionalEmail).mockClear();
    const h2 = enrolmentDb();
    h2.setRpc('confirm_direct_enrolment', () => ({ data: 'noop', error: null }));
    h.db = h2;
    const res2 = await POST(req({ enrolmentId: 'e1' }));
    expect(await res2.json()).toMatchObject({ success: true, status: 'approved' });
    expect(ensureEnrollment).not.toHaveBeenCalled();
    expect(sendTransactionalEmail).not.toHaveBeenCalled();
  });
});

// IM-1 (brief commit A): every row read on the POST rails must fail CLOSED.
// A transport error used to be destructured away, so a dead `academy_self_
// enrolments` read answered 404 "Enrolment not found" — telling the learner
// their order does not exist when the server merely could not look. The fix
// answers 503 + logs; the deliberate rail-fault→pending behaviour (R14) stays.
describe('POST /api/academy/enrol/verify fail-closed reads', () => {
  it('a failing enrolment row read answers 503 with a logged error, not 404', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.db = enrolmentDb({}, ['academy_self_enrolments']);
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ success: false });
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('[academy/enrol/verify]'), expect.anything());
    errSpy.mockRestore();
  });

  it('a failing plan read answers 503 instead of the 500 "plan not found" fiction', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.db = enrolmentDb({}, ['academy_installment_plans']);
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(res.status).toBe(503);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('[academy/enrol/verify]'), expect.anything());
    errSpy.mockRestore();
  });

  it('a failing first-payment read answers 503 and never calls the Go rail', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.db = enrolmentDb({}, ['academy_installment_payments']);
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(res.status).toBe(503);
    expect(proxyToGoBackend).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
