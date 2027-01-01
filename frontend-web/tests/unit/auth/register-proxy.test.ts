import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The register route is a PROXY to Go now. These pin the seam, because the last
// time web and Go each owned a registration they drifted until only one of them
// attributed referrals and only the other wrote an audit event.
const ORIGINAL_FETCH = globalThis.fetch;

async function callRoute(body: unknown) {
  const { POST } = await import('@/app/api/auth/register/route');
  return POST(new Request('http://localhost/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

function mockUpstream(status: number, payload: unknown) {
  const spy = vi.fn(async () => new Response(JSON.stringify(payload), {
    status, headers: { 'Content-Type': 'application/json' },
  }));
  globalThis.fetch = spy as unknown as typeof fetch;
  return spy;
}

beforeEach(() => { vi.resetModules(); });
afterEach(() => { globalThis.fetch = ORIGINAL_FETCH; vi.restoreAllMocks(); });

describe('POST /api/auth/register', () => {
  it('forwards to Go and passes the referral code through', async () => {
    const spy = mockUpstream(201, {
      success: true, needsVerification: true,
      user: { id: 'u-1', email: 'ada@example.test', fullName: 'Ada Obi' },
      tokens: { accessToken: '', refreshToken: '' },
    });

    const res = await callRoute({
      fullName: 'Ada Obi', email: 'Ada@Example.test', phone: '08031234567',
      password: 'Str0ngPass!23', referralCode: 'SPOT-XYZ',
    });

    expect(res.status).toBe(200);
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/api/auth/register');
    const sent = JSON.parse(String(init.body));
    // the move to Go, which means the code has to reach it.
    expect(sent.referralCode).toBe('SPOT-XYZ');
    expect(sent.email).toBe('ada@example.test');   // normalised
    expect(sent.fullName).toBe('Ada Obi');
  });

  it('reports needsVerification when Go returns no session', async () => {
    mockUpstream(201, { success: true, needsVerification: true, user: { id: 'u-1' }, tokens: {} });
    const res = await callRoute({ fullName: 'A B', email: 'a@b.test', password: 'Str0ngPass!23' });
    const body = await res.json();
    expect(body.needsVerification).toBe(true);
    expect(body.tokens.accessToken).toBe('');
  });

  it('defaults needsVerification to TRUE when Go omits it', async () => {
    // unconfirmed account straight into the app.
    mockUpstream(201, { success: true, user: { id: 'u-1' }, tokens: {} });
    const res = await callRoute({ fullName: 'A B', email: 'a@b.test', password: 'Str0ngPass!23' });
    expect((await res.json()).needsVerification).toBe(true);
  });

  it('passes a session through when confirmation is off', async () => {
    mockUpstream(201, {
      success: true, needsVerification: false,
      user: { id: 'u-2' }, tokens: { accessToken: 'at', refreshToken: 'rt' },
    });
    const body = await (await callRoute({ fullName: 'A B', email: 'a@b.test', password: 'Str0ngPass!23' })).json();
    expect(body.needsVerification).toBe(false);
    expect(body.tokens).toEqual({ accessToken: 'at', refreshToken: 'rt' });
  });

  it('rejects an incomplete body before calling upstream', async () => {
    const spy = mockUpstream(201, {});
    const res = await callRoute({ email: 'a@b.test' });
    expect(res.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });

  it('does not enrich the upstream error', async () => {
    // Go answers generically so a taken address is indistinguishable from a
    // rejected one. Adding detail here would rebuild the enumeration oracle.
    mockUpstream(400, { error: "We couldn't create this account. Try signing in if you have one, or use Forgot Password — otherwise, double-check your details and try again." });
    const res = await callRoute({ fullName: 'A B', email: 'a@b.test', password: 'Str0ngPass!23' });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).not.toMatch(/already|exists|registered/i);
  });

  it('answers 504 when Go is unreachable, not 500', async () => {
    globalThis.fetch = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    const res = await callRoute({ fullName: 'A B', email: 'a@b.test', password: 'Str0ngPass!23' });
    expect(res.status).toBe(504);
  });

  // The mobile sign-up redesign asks two consent questions and sends them (see
  // mobile-app/reactnative/src/api/auth.api.ts: acceptsTerms, marketingOptIn), and
  // handlers.SignupConsenter is the only place the answer becomes provable. This route
  // re-serialises the body field by field, so a field it does not name is silently
  // dropped — sign-up then returns 200 with the tick on screen and no ledger row.
  it('forwards both consent answers so the sign-up ledger can be written', async () => {
    const spy = mockUpstream(201, { success: true, user: { id: 'u-1' }, tokens: {} });

    await callRoute({
      fullName: 'Ada Obi', email: 'ada@example.test', phone: '08031234567',
      password: 'Str0ngPass!23', acceptsTerms: true, marketingOptIn: false,
    });

    const [, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    const sent = JSON.parse(String(init.body));
    expect(sent.acceptsTerms).toBe(true);
    // false is an answer too: an unchecked marketing box must arrive as a refusal,
    // not vanish into "not asked".
    expect(sent.marketingOptIn).toBe(false);
  });

  // Go reads an absent consent field as "not asked" (domain.RegisterRequest: NOT
  // binding:"required", because web sign-up and apps/mobile-starter post here as well).
  // So the route may only forward what the caller supplied — defaulting to false here
  // would turn every existing web registration into a recorded refusal.
  it('omits consent keys the caller never sent', async () => {
    const spy = mockUpstream(201, { success: true, user: { id: 'u-1' }, tokens: {} });

    await callRoute({
      fullName: 'Ada Obi', email: 'ada@example.test', password: 'Str0ngPass!23',
    });

    const [, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    const sent = JSON.parse(String(init.body));
    expect('acceptsTerms' in sent).toBe(false);
    expect('marketingOptIn' in sent).toBe(false);
  });
});
