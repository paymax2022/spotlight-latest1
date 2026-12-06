/**
 * Crowdfunding contribution by CARD — the BFF half of issue #5's rail.
 *
 * Go mounts these two routes only when both a Paystack client exists AND
 * FEATURE_CROWDFUNDING_PAYSTACK_CHECKOUT_ENABLED is set
 * (backend/internal/app/finance_routes.go), and app-level proof shows they answer
 * 404 with the flag off. The proxy therefore gates on the same pair of flags for
 * SHAPE — a clean 503 "not available" instead of a proxied 404 the client cannot
 * tell apart from a bad campaign id — and forwards the caller's request untouched so
 * the Idempotency-Key header survives (the money iron rule lives on that header, not
 * in the body). Same belt-and-braces shape as
 * app/api/v1/estate/[id]/dues/invoices/[invoiceId]/pay/paystack/initiate/route.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', () => ({
  NextResponse: class {
    static json(body: unknown, init?: ResponseInit) {
      return new Response(JSON.stringify(body), {
        ...init,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  },
}));
vi.mock('@/src/lib/feature-flags', () => ({
  featureFlags: { crowdfunding: vi.fn(), crowdfundingPaystackCheckout: vi.fn() },
}));
vi.mock('@/src/lib/auth/request', () => ({ requireRequestUser: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock('@/src/lib/go-backend', () => ({ proxyToGoBackend: vi.fn() }));

import { POST as initiate } from '../../../app/api/v1/crowdfunding/campaigns/[id]/contribute/paystack/initiate/route';
import { GET as status } from '../../../app/api/v1/crowdfunding/contributions/paystack/[reference]/status/route';
import { featureFlags } from '@/src/lib/feature-flags';
import { requireRequestUser } from '@/src/lib/auth/request';
import { ApiError } from '@/src/lib/api/responses';
import { proxyToGoBackend } from '@/src/lib/go-backend';

const CAMPAIGN = '0f0e0d0c-0b0a-4908-8706-050403020100';
const REFERENCE = 'cfcontrib-1a2b3c4d5e6f';

const one = (id: string) => ({ params: Promise.resolve({ id } as any) });
const ref = (reference: string) => ({ params: Promise.resolve({ reference } as any) });

function req(method: string) {
  return new Request(`http://localhost/api/v1/crowdfunding/${method === 'POST' ? 'x' : 'y'}`, {
    method,
    headers: { Authorization: 'Bearer t', 'Idempotency-Key': 'cfkey-00000001' },
  });
}

beforeEach(() => {
  vi.mocked(featureFlags.crowdfunding).mockReturnValue(true);
  vi.mocked(featureFlags.crowdfundingPaystackCheckout).mockReturnValue(true);
  vi.mocked(requireRequestUser).mockResolvedValue({ id: 'contributor-a' } as any);
  vi.mocked(proxyToGoBackend).mockReset();
  vi.mocked(proxyToGoBackend).mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
});

describe('crowdfunding paystack checkout BFF', () => {
  it('503s both routes when the rail flag is off', async () => {
    vi.mocked(featureFlags.crowdfundingPaystackCheckout).mockReturnValue(false);
    expect((await initiate(req('POST'), one(CAMPAIGN))).status).toBe(503);
    expect((await status(req('GET'), ref(REFERENCE))).status).toBe(503);
    expect(proxyToGoBackend).not.toHaveBeenCalled();
  });

  it('503s when the crowdfunding module itself is off, whatever the rail says', async () => {
    vi.mocked(featureFlags.crowdfunding).mockReturnValue(false);
    expect((await initiate(req('POST'), one(CAMPAIGN))).status).toBe(503);
    expect((await status(req('GET'), ref(REFERENCE))).status).toBe(503);
    expect(proxyToGoBackend).not.toHaveBeenCalled();
  });

  it('authenticates before proxying', async () => {
    vi.mocked(requireRequestUser).mockRejectedValue(new ApiError('missing bearer token', 401));
    expect((await initiate(req('POST'), one(CAMPAIGN))).status).toBe(401);
    expect((await status(req('GET'), ref(REFERENCE))).status).toBe(401);
    expect(proxyToGoBackend).not.toHaveBeenCalled();
  });

  it('refuses malformed campaign ids and references before proxying', async () => {
    expect((await initiate(req('POST'), one('not-a-uuid'))).status).toBe(400);
    expect((await initiate(req('POST'), one('../../etc/passwd'))).status).toBe(400);
    expect((await status(req('GET'), ref('..'))).status).toBe(400);
    expect((await status(req('GET'), ref('../evil'))).status).toBe(400);
    expect((await status(req('GET'), ref('x'.repeat(121)))).status).toBe(400);
    expect(proxyToGoBackend).not.toHaveBeenCalled();
  });

  it('refuses a reference the gateway itself would refuse', async () => {
    // The proxy class must not be wider than what the server accepts, or a junk
    // reference rides through to Go and on to a provider verify call. '.' in
    // particular is what the '..' cases above rely on being impossible.
    // Go's paystackcheckout idempotencyKeyRe is `^[A-Za-z0-9-]+$` and the reference
    // it derives ('cfcontrib-' + key) is what a real caller can bring back here.
    for (const bad of [
      'cfcontrib-idem_1700000000000_abc123de',
      'cfcontrib-a.b',
      'cfcontrib-a=b',
      'cfcontrib a',
      'cfcontrib%41',
    ]) {
      expect((await status(req('GET'), ref(bad))).status, bad).toBe(400);
    }
    expect(proxyToGoBackend).not.toHaveBeenCalled();
  });

  it('forwards to the exact Go paths that package registers', async () => {
    await initiate(req('POST'), one(CAMPAIGN));
    await status(req('GET'), ref(REFERENCE));
    expect(vi.mocked(proxyToGoBackend).mock.calls.map((c) => c[1])).toEqual([
      `/api/finance/crowdfunding/campaigns/${CAMPAIGN}/contribute/paystack/initiate`,
      `/api/finance/crowdfunding/contributions/paystack/${REFERENCE}/status`,
    ]);
  });

  it('forwards the caller request object, so Idempotency-Key and auth survive', async () => {
    const r = req('POST');
    await initiate(r, one(CAMPAIGN));
    const call = vi.mocked(proxyToGoBackend).mock.calls[0];
    expect(call[0]).toBe(r);
    expect(call[0].headers.get('Idempotency-Key')).toBe('cfkey-00000001');
  });

  it('passes the Go status through (an unknown reference must not become a 200)', async () => {
    vi.mocked(proxyToGoBackend).mockResolvedValue(
      new Response('{"error":"unknown_reference"}', { status: 404 }),
    );
    expect((await status(req('GET'), ref(REFERENCE))).status).toBe(404);
  });
});
