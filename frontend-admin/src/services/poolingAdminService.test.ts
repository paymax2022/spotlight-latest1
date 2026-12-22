// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import { listPools, getPool, voidPool, voidReasonError, PoolAdminError, isSettledConflict } from './poolingAdminService';
import { operationKey } from './idempotency';

/**
 * The pooling admin data path, pinned at the request level: what URL is hit, which query
 * names go out, and what rides on the money mutation.
 *
 * The two things that must never silently disappear are the reason (a void with no
 * reason is refused rather than defaulted) and the Idempotency-Key. Both have been
 * dropped before in this codebase — the header allowlist in app/api/admin-proxy once
 * swallowed every idempotency key (AUTH note in that file), so a test that only checks
 * "the call resolved" proves nothing about whether the backend could dedupe it.
 */

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function captured() {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return jsonResponse({ pools: [] });
  }));
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('poolingAdminService', () => {
  it('asks for the contract\'s own query names and drops unset ones', async () => {
    const calls = captured();
    await listPools({ state: 'OPEN', exceptionOnly: true });
    await listPools({});
    await listPools({ tripId: '  7f0a  ' });

    expect(calls[0].url).toContain('/api/finance/admin/transport/pools?state=OPEN&exceptionOnly=true');
    expect(calls[1].url).toMatch(/\/api\/finance\/admin\/transport\/pools$/);
    expect(calls[2].url).toContain('tripId=7f0a');
    // The proxy needs the session cookie; there is no client-side Authorization any more.
    expect(calls[0].init.credentials).toBe('include');
    expect(calls[0].init.headers).not.toHaveProperty('Authorization');
  });

  it('reads one pool by id without inventing query params', async () => {
    const calls = captured();
    await getPool('pool/9f3a');
    expect(calls[0].url).toContain(`/pools/${encodeURIComponent('pool/9f3a')}`);
    expect(calls[0].url).not.toContain('?');
  });

  it('sends a required reason plus a derived Idempotency-Key on the void', async () => {
    const calls = captured();
    await voidPool('pool_9f3a', { reason: '  Driver never arrived.  ', stateVersion: 4 });

    const { url, init } = calls[0];
    expect(url).toContain('/api/finance/admin/transport/pools/pool_9f3a/void');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ reason: 'Driver never arrived.' });
    expect(new Headers(init.headers as Record<string, string>).get('Idempotency-Key'))
      .toBe(operationKey('pool:void', 'pool_9f3a', 4));
  });

  it('keys the void by the state_version it was shown, so a later attempt is a new operation', async () => {
    const calls = captured();
    await voidPool('pool_1', { reason: 'Trip cancelled by the driver.', stateVersion: 7 });
    await voidPool('pool_1', { reason: 'Trip cancelled by the driver.', stateVersion: 7 });
    await voidPool('pool_1', { reason: 'Trip cancelled by the driver.', stateVersion: 8 });

    const key = (i: number) => new Headers(calls[i].init.headers as Record<string, string>).get('Idempotency-Key');
    expect(key(0)).toBe(key(1)); // the same view of the same pool dedupes
    expect(key(0)).not.toBe(key(2)); // a genuinely later operation is not swallowed
  });

  it('refuses a blank or too-short reason before anything is sent', async () => {
    const calls = captured();
    await expect(voidPool('pool_1', { reason: '   ', stateVersion: 1 })).rejects.toThrow(/at least 3 characters/);
    await expect(voidPool('pool_1', { reason: 'ab', stateVersion: 1 })).rejects.toThrow(/at least 3/);
    await expect(voidPool('pool_1', { reason: 'x'.repeat(501), stateVersion: 1 })).rejects.toThrow(/under 500/);
    expect(calls).toHaveLength(0);
    expect(voidReasonError('Valid reason.')).toBeNull();
  });

  it('carries the HTTP status so the UI can answer 403/404/409 differently', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ error: 'Pool already SETTLED — use the refund rail', code: 'POOL_STATE_CONFLICT' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } })));

    const e = await voidPool('pool_1', { reason: 'Settled by mistake.', stateVersion: 3 }).catch((x) => x);
    expect(e).toBeInstanceOf(PoolAdminError);
    expect((e as PoolAdminError).status).toBe(409);
    expect(isSettledConflict(e)).toBe(true);
    expect((e as PoolAdminError).message).toContain('[POOL_STATE_CONFLICT]');
  });

  it('surfaces the proxy flag refusal as a code, not a generic failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ success: false, code: 'FEATURE_DISABLED', error: 'Ride pooling is not enabled in this deployment.' }),
        { status: 503, headers: { 'Content-Type': 'application/json' } })));
    const e = await listPools({}).catch((x) => x);
    expect(e).toBeInstanceOf(PoolAdminError);
    expect((e as PoolAdminError).code).toBe('FEATURE_DISABLED');
    expect((e as PoolAdminError).status).toBe(503);
  });

  it('an unreachable backend is status 0, never an empty pool list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network down'); }));
    const e = await listPools({}).catch((x) => x);
    expect(e).toBeInstanceOf(PoolAdminError);
    expect((e as PoolAdminError).status).toBe(0);
  });

  it('a well-formed empty answer is an empty list, not an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({})));
    await expect(listPools({})).resolves.toEqual({ pools: [] });
  });
});
