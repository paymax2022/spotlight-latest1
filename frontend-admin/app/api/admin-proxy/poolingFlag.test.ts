// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './[...path]/route';

/**
 * The pooling console's SERVER-side flag gate.
 *
 * `src/config/feature-flags.ts` claims the admin proxy refuses pooling traffic while the
 * flag is off. A claim like that is exactly the kind that silently becomes false the
 * moment someone "cleans up" the route, so it is pinned here instead of asserted in a
 * comment. This is also what makes the console's flag more than a UI preference: an
 * operator who guesses the URL, or a stale bundle whose client-side check never ran,
 * still cannot read pools on a deployment that has not enabled them.
 *
 * Two directions matter: the pooling path must be refused, and every OTHER admin path
 * must be untouched — a gate that spills over would take the rest of the console down
 * with it.
 */

const POOL_PATH = ['api', 'finance', 'admin', 'transport', 'pools'];

function request(url: string) {
  return new Request(url, { method: 'GET' }) as never;
}

function ctx(path: string[]) {
  return { params: Promise.resolve({ path }) } as never;
}

beforeEach(() => {
  // Enforce off so the test exercises the flag gate, not the session gate; the session
  // path is middleware.test.ts's job.
  process.env.ADMIN_MIDDLEWARE_ENFORCE = '0';
});

afterEach(() => {
  delete process.env.ADMIN_MIDDLEWARE_ENFORCE;
  delete process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED;
  vi.unstubAllGlobals();
});

describe('admin-proxy pooling flag refusal', () => {
  it('refuses a pool list when the flag is not literally "true"', async () => {
    delete process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED;
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const res = await GET(request('http://localhost:3001/api/admin-proxy/api/finance/admin/transport/pools?state=OPEN'), ctx(POOL_PATH));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe('FEATURE_DISABLED');
    // Refused BEFORE forwarding: the admin key is never attached to pooling traffic here.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a pool void too, not just the read', async () => {
    process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED = 'false';
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const res = await GET(
      request('http://localhost:3001/api/admin-proxy/api/finance/admin/transport/pools/pool_1/void'),
      ctx([...POOL_PATH, 'pool_1', 'void']),
    );
    expect(res.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('forwards pooling traffic once the flag is on', async () => {
    process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED = 'true';
    const fetchSpy = vi.fn(async (url: string) =>
      new Response('{"pools":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchSpy);

    const res = await GET(request('http://localhost:3001/api/admin-proxy/api/finance/admin/transport/pools'), ctx(POOL_PATH));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toContain('/api/finance/admin/transport/pools');
    expect(res.status).toBe(200);
  });

  it('leaves every other admin path alone while pooling is off', async () => {
    delete process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED;
    const fetchSpy = vi.fn(async () => new Response('{"tickets":[]}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    const res = await GET(
      request('http://localhost:3001/api/admin-proxy/api/finance/admin/transport/bus/tickets'),
      ctx(['api', 'finance', 'admin', 'transport', 'bus', 'tickets']),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
  });

  it('does not refuse a path that merely starts with the same letters', async () => {
    delete process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED;
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    await GET(
      request('http://localhost:3001/api/admin-proxy/api/finance/admin/transport/poolside/report'),
      ctx(['api', 'finance', 'admin', 'transport', 'poolside', 'report']),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
