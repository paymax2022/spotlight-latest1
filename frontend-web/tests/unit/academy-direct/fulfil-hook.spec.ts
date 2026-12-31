// frontend-web/tests/unit/academy-direct/fulfil-hook.spec.ts
import { describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../academy/fakeDb';
import { settleSelfEnrolmentByApplication } from '@/src/server/services/academy/directEnrol';

// postInstallmentPaidEffects is imported from the fulfil module; it takes the
// supabase client as a parameter, so no module mocks are needed for the settle
// path. Email is skipped because the payments fixture has no joined application
// email (the function returns before sending).
vi.mock('@/src/server/services/academy', () => ({ ensureEnrollment: vi.fn(async () => undefined) }));
// Member-path mocks: the pay route builds its own admin client, so the fake db
// below is handed to it through createAdminClient.
vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: ResponseInit) =>
      new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json' } }),
  },
}));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: vi.fn() }));
vi.mock('@/src/lib/auth/request', () => ({ requireRequestUser: vi.fn(async () => ({ id: 'user-1' })) }));
vi.mock('@/src/lib/go-backend', () => ({ GO_BACKEND_URL: 'http://go.test', proxyToGoBackend: vi.fn() }));
vi.mock('@/src/lib/email', () => ({ sendTransactionalEmail: vi.fn(async () => undefined) }));
import { fulfilAcademyInstallment, postInstallmentPaidEffects } from '@/src/server/payments/academy-tuition-fulfil';
import { POST as PAY } from '../../../app/api/academy/installments/pay/route';
import { createAdminClient } from '@/lib/supabase/server';
import { proxyToGoBackend } from '@/src/lib/go-backend';

describe('direct-enrolment settle hook', () => {
  it('a webhook-settled payment promotes the linked direct enrolment exactly once', async () => {
    const db = fakeDb({
      academy_self_enrolments: [{ id: 'e1', application_id: 'a1', status: 'pending' }],
      academy_installment_payments: [{ id: 'pay1', installment_number: 1, amount_ngn: 50000 }],
    });
    db.setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    await postInstallmentPaidEffects(db, 'pay1', 'a1', 'ref-1');
    expect(db.rpcCalls.filter((c) => c.fn === 'confirm_direct_enrolment')).toHaveLength(1);
  });

  it('ordinary applications never touch the RPC', async () => {
    const db = fakeDb({
      academy_self_enrolments: [],
      academy_installment_payments: [{ id: 'pay1', installment_number: 2, amount_ngn: 25000 }],
    });
    await postInstallmentPaidEffects(db, 'pay1', 'a-plain', 'ref-1');
    expect(db.rpcCalls).toHaveLength(0);
  });

  it('settleSelfEnrolmentByApplication is idempotent on the paid status', async () => {
    const db = fakeDb({ academy_self_enrolments: [{ id: 'e1', application_id: 'a1', status: 'paid' }] });
    expect(await settleSelfEnrolmentByApplication(db, 'a1')).toBe('noop');
    expect(db.rpcCalls).toHaveLength(0);
  });

  it('the member confirm route settles the linked direct enrolment too', async () => {
    const db = fakeDb({
      academy_self_enrolments: [{ id: 'e1', application_id: 'a1', status: 'pending' }],
      academy_installment_payments: [{ id: 'pay1', installment_number: 1, amount_ngn: 50000 }],
    });
    db.setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    vi.mocked(createAdminClient).mockReturnValue(db);
    vi.mocked(proxyToGoBackend).mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: { applicationId: 'a1' } }), { status: 200 }),
    );

    const res = await PAY(
      new Request('http://localhost/api/academy/installments/pay', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
        body: JSON.stringify({ planId: 'plan-1', paymentId: 'pay1', reference: 'ref-1' }),
      }),
    );

    expect(res.status).toBe(200);
    expect(db.rpcCalls.filter((c) => c.fn === 'confirm_direct_enrolment')).toHaveLength(1);
    expect(db.rpcCalls[0]?.args).toEqual({ p_enrolment_id: 'e1' });
  });

  // M-FR-1: the rail's 409 replay carries no applicationId and used to return
  // before the hook, so a member confirm that died after its commit left the
  // direct enrolment paid-but-pending. The webhook must settle the replay too.
  it('a 409 idempotency collision from the rail still runs the settle hook once', async () => {
    const db = fakeDb({
      academy_installment_payments: [{ id: 'pay1', plan_id: 'plan-1', installment_number: 1, status: 'pending' }],
      academy_installment_plans: [{ id: 'plan-1', application_id: 'a1' }],
      academy_self_enrolments: [{ id: 'e1', application_id: 'a1', status: 'pending' }],
    });
    db.setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    vi.mocked(createAdminClient).mockReturnValue(db);

    const token = process.env.LEDGER_SERVICE_TOKEN;
    process.env.LEDGER_SERVICE_TOKEN = 'svc-token-test';
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'tuition: duplicate idempotency key', code: 'idempotency_collision' }), { status: 409 }),
    ) as unknown as typeof fetch;
    try {
      const outcome = await fulfilAcademyInstallment('ref-collide-1', {
        custom_fields: [
          { variable_name: 'plan_id', value: 'plan-1' },
          { variable_name: 'installment_number', value: '1' },
        ],
      });
      expect(outcome).toBe('fulfilled');
      expect(db.rpcCalls.filter((c) => c.fn === 'confirm_direct_enrolment')).toHaveLength(1);
      expect(db.rpcCalls[0]?.args).toEqual({ p_enrolment_id: 'e1' });
    } finally {
      globalThis.fetch = originalFetch;
      if (token === undefined) delete process.env.LEDGER_SERVICE_TOKEN;
      else process.env.LEDGER_SERVICE_TOKEN = token;
    }
  });
});
