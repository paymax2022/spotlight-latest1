/**
 * Estate dues by CARD — the BFF half of the rail promoted ON in production on
 * 2026-12-02 (frontend-web/config/production-module-flags.env).
 *
 * Go mounts these routes only when FEATURE_ESTATE_DUES_PAYSTACK_CHECKOUT_ENABLED
 * is set (backend/internal/app/finance_routes.go), and before this change the web
 * plane had no route at all: even with Go serving the rail, www.spotlightng.com
 * could not reach it. Same belt-and-braces shape as
 * app/api/v1/restaurant/[id]/orders/paystack/initiate/route.ts, and the ids are
 * validated before proxying because the Go handler interpolates them.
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
  featureFlags: { estate: vi.fn(), estateDuesPaystackCheckout: vi.fn() },
}));
vi.mock('@/src/lib/auth/request', () => ({ requireRequestUser: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock('@/src/lib/go-backend', () => ({ proxyToGoBackend: vi.fn() }));

import { POST as initiate } from '../../../app/api/v1/estate/[id]/dues/invoices/[invoiceId]/pay/paystack/initiate/route';
import { GET as status } from '../../../app/api/v1/estate/[id]/dues/paystack/[reference]/status/route';
import { featureFlags } from '@/src/lib/feature-flags';
import { requireRequestUser } from '@/src/lib/auth/request';
import { ApiError } from '@/src/lib/api/responses';
import { proxyToGoBackend } from '@/src/lib/go-backend';

const ESTATE = '0f0e0d0c-0b0a-4908-8706-050403020100';
const INVOICE = '11111111-2222-4333-8444-555555555555';
const REFERENCE = 'SPT-ESTATE-2026-abcdef';

const two = (a: string, b: string) => ({ params: Promise.resolve({ id: a, invoiceId: b } as any) });
const ref = (id: string, reference: string) => ({ params: Promise.resolve({ id, reference } as any) });

function req(method: string) {
  return new Request(`http://localhost/api/v1/estate/${ESTATE}/dues`, {
    method,
    headers: { Authorization: 'Bearer t' },
  });
}

beforeEach(() => {
  vi.mocked(featureFlags.estate).mockReturnValue(true);
  vi.mocked(featureFlags.estateDuesPaystackCheckout).mockReturnValue(true);
  vi.mocked(requireRequestUser).mockResolvedValue({ id: 'resident-a' } as any);
  vi.mocked(proxyToGoBackend).mockReset();
  vi.mocked(proxyToGoBackend).mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
});

describe('estate dues paystack checkout BFF', () => {
  it('503s both routes when the rail flag is off', async () => {
    vi.mocked(featureFlags.estateDuesPaystackCheckout).mockReturnValue(false);
    expect((await initiate(req('POST'), two(ESTATE, INVOICE))).status).toBe(503);
    expect((await status(req('GET'), ref(ESTATE, REFERENCE))).status).toBe(503);
    expect(proxyToGoBackend).not.toHaveBeenCalled();
  });

  it('503s when the estate module itself is off, whatever the rail says', async () => {
    vi.mocked(featureFlags.estate).mockReturnValue(false);
    expect((await initiate(req('POST'), two(ESTATE, INVOICE))).status).toBe(503);
    expect((await status(req('GET'), ref(ESTATE, REFERENCE))).status).toBe(503);
    expect(proxyToGoBackend).not.toHaveBeenCalled();
  });

  it('authenticates before proxying', async () => {
    vi.mocked(requireRequestUser).mockRejectedValue(new ApiError('missing bearer token', 401));
    expect((await initiate(req('POST'), two(ESTATE, INVOICE))).status).toBe(401);
    expect((await status(req('GET'), ref(ESTATE, REFERENCE))).status).toBe(401);
    expect(proxyToGoBackend).not.toHaveBeenCalled();
  });

  it('refuses malformed estate, invoice and reference ids before proxying', async () => {
    expect((await initiate(req('POST'), two('not-a-uuid', INVOICE))).status).toBe(400);
    expect((await initiate(req('POST'), two(ESTATE, '2; drop'))).status).toBe(400);
    expect((await status(req('GET'), ref('..', REFERENCE))).status).toBe(400);
    expect((await status(req('GET'), ref(ESTATE, '../evil'))).status).toBe(400);
    expect((await status(req('GET'), ref(ESTATE, 'x'.repeat(121)))).status).toBe(400);
    expect(proxyToGoBackend).not.toHaveBeenCalled();
  });

  it('forwards to the estate-scoped Go routes Go actually registers', async () => {
    await initiate(req('POST'), two(ESTATE, INVOICE));
    await status(req('GET'), ref(ESTATE, REFERENCE));
    expect(vi.mocked(proxyToGoBackend).mock.calls.map((c) => c[1])).toEqual([
      `/api/finance/estate/${ESTATE}/dues/invoices/${INVOICE}/pay/paystack/initiate`,
      `/api/finance/estate/${ESTATE}/dues/paystack/${REFERENCE}/status`,
    ]);
  });

  it('passes the Go status through (a 404 invoice must not become a 200)', async () => {
    vi.mocked(proxyToGoBackend).mockResolvedValue(
      new Response('{"error":"invoice not found"}', { status: 404 }),
    );
    expect((await initiate(req('POST'), two(ESTATE, INVOICE))).status).toBe(404);
  });
});
