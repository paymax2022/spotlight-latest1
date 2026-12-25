import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Public pool-invite BFF route — the web half of the invite journey (audit F-1 / F-3 / spec §B2-A12).
 *
 *   GET /api/v1/mobility/public/pool-invites/:token
 *        → Go GET /api/finance/mobility/public/pool-invites/:token   (NO session)
 *
 * The backend mints invite URLs pointing at /ride/pool/invite/<token>. Opening that page calls this
 * route, and the caller is a stranger with no Supabase bearer — so the three things that make the
 * link work, and that these specs pin, are:
 *   1. no requireRequestUser anywhere on the path (the sibling [...path] catch-all gates every verb
 *      behind a session, which answered 401 for every invitee);
 *   2. the exact upstream path, including the /public/ segment, since Go mounts the anonymous read
 *      on its own unauthenticated group;
 *   3. Cache-Control: no-store, because a resolve whose answer a cache holds lets a second reader
 *      (or a link-preview bot) see a manifest for a seat that is already gone.
 */

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: ResponseInit) =>
      new Response(JSON.stringify(body), {
        ...init,
        headers: { 'Content-Type': 'application/json' },
      }),
  },
}));

vi.mock('@/src/lib/feature-flags', () => ({
  featureFlags: { transport: vi.fn(() => true) },
}));

// Mock the proxy so the specs assert the UPSTREAM PATH the route builds, without a live Go backend.
// A session-less route must not forward an Authorization header either, which the real proxy does
// when the browser happens to carry one — that is the proxy's own tested behaviour.
vi.mock('@/src/lib/go-backend', () => ({
  GO_BACKEND_URL: 'http://localhost:8080',
  proxyToGoBackend: vi.fn(async () => new Response('{"pool":{"id":"p1"},"invite":{}}', { status: 200 })),
}));

import { featureFlags } from '@/src/lib/feature-flags';
import { proxyToGoBackend } from '@/src/lib/go-backend';
import { GET } from '../../../app/api/v1/mobility/public/pool-invites/[token]/route';

// A real token: base64url of 32 random bytes, unpadded (poolInviteTokenBytes = 32).
const TOKEN = 'AbCdEfGhiJkLmNoPqRsTuVwXyZ0123456789_-Abc';

function params(token: string) {
  return { params: Promise.resolve({ token }) };
}

function request(token: string) {
  return new Request(`https://web.test/api/v1/mobility/public/pool-invites/${token}`, {
    headers: { authorization: 'Bearer stale-browser-token' },
  });
}

describe('GET /api/v1/mobility/public/pool-invites/[token]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(featureFlags.transport).mockReturnValue(true);
    vi.mocked(proxyToGoBackend).mockResolvedValue(
      new Response('{"pool":{"id":"p1"},"invite":{}}', { status: 200 }) as never,
    );
  });

  it('proxies a real base64url token to the PUBLIC Go mount', async () => {
    const res = await GET(request(TOKEN), params(TOKEN));

    expect(res.status).toBe(200);
    expect(proxyToGoBackend).toHaveBeenCalledTimes(1);
    const goPath = vi.mocked(proxyToGoBackend).mock.calls[0][1];
    expect(goPath).toBe(`/api/finance/mobility/public/pool-invites/${TOKEN}`);
  });

  it('answers an anonymous caller — no session is required to read an invitation', async () => {
    // The invitee has no account. If this route demanded one, every invitation link would be a 401
    // dead end for exactly the person it was sent to (audit F-3).
    const anonymous = new Request(
      `https://web.test/api/v1/mobility/public/pool-invites/${TOKEN}`,
    );
    const res = await GET(anonymous, params(TOKEN));

    expect(res.status).toBe(200);
    expect(proxyToGoBackend).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['empty', ''],
    ['a traversal attempt', '..%2f..%2fetc'],
    ['a query/fragment smuggle', 'abc?x=1'],
    ['a dot', 'a.b'],
    ['a space', 'abc def'],
    ['a plus (form-encoded space)', 'abc+def'],
  ])('rejects %s before the proxy can run', async (_label, bad) => {
    const res = await GET(request(bad), params(bad));

    expect(res.status).toBe(400);
    expect(proxyToGoBackend).not.toHaveBeenCalled();
    await expect(res.json()).resolves.toMatchObject({ success: false });
  });

  it('is 503 while transport is off, and never touches the upstream', async () => {
    vi.mocked(featureFlags.transport).mockReturnValue(false);

    const res = await GET(request(TOKEN), params(TOKEN));

    expect(res.status).toBe(503);
    expect(proxyToGoBackend).not.toHaveBeenCalled();
  });

  it('marks the resolve no-store so a single-use answer is not cached', async () => {
    const res = await GET(request(TOKEN), params(TOKEN));

    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('passes Go status codes through untouched so the page can tell 410 from 409 from 404', async () => {
    // The copy differs per code (expired/used/withdrawn vs full vs broken link), so the BFF must not
    // flatten them into one generic failure.
    for (const [status, body] of [
      [410, '{"code":"POOL_INVITE_INVALID","error":"that invitation is expired"}'],
      [409, '{"code":"POOL_FULL","error":"every seat on this pool is already reserved"}'],
      [404, '{"code":"POOL_NOT_FOUND","error":"no pool with that id"}'],
    ] as const) {
      vi.mocked(proxyToGoBackend).mockResolvedValueOnce(new Response(body, { status }) as never);

      const res = await GET(request(TOKEN), params(TOKEN));

      expect(res.status).toBe(status);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
  });

  it('turns a thrown proxy failure into a handled error, not an unhandled rejection', async () => {
    vi.mocked(proxyToGoBackend).mockRejectedValueOnce(new Error('upstream down'));

    const res = await GET(request(TOKEN), params(TOKEN));

    expect(res.status).toBe(500);
  });
});
