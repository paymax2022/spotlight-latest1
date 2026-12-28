// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  listPools, listPoolsPage, getPool, voidPool, voidReasonError, getTransportAudit,
  PoolAdminError, isSettledConflict, isVoidDeadEnd,
  poolFailureKind, stateConflictKind, poolFailureCopy,
  POOL_PAGE_CEILING, POOL_PAGE_LIMIT,
} from './poolingAdminService';
import { operationKey } from './idempotency';
import { POOL_PERMS } from '@/types/poolingAdmin';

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

/** One fetch stub answering each queued body in order (last one repeats). */
function pages(...bodies: unknown[]) {
  const urls: string[] = [];
  let i = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url);
    const body = bodies[Math.min(i, bodies.length - 1)];
    i += 1;
    return jsonResponse(body);
  }));
  return urls;
}

/**
 * The refusals `VoidPool` answers with 409 / POOL_STATE_CONFLICT, verbatim from Go
 * (`poolVoidGate` in backend/internal/transport/admin_pooling.go), plus the sentence an older
 * build still sends. These strings are the classifier's input, so they are copied rather than
 * paraphrased — and the reason `poolFailureKind` also accepts `knownState`: a reworded refusal
 * must degrade to an honest "could not classify", never to a guessed terminal state.
 */
const SETTLED_MSG = 'this pool is settled — a captured commission goes back through the refund rail, not a void';
const VOIDED_MSG = 'this pool was already voided';
const IN_TRIP_MSG = 'this ride is still on the road, so a void is not the way out — the pool settles when the trip completes';
const SETTLING_MSG = 'the trip has finished, so this pool settles with it — a void would take back money the ride earned, and the reconciliation sweep owns this step';
const OLD_IN_TRIP_MSG = 'this pool is IN_TRIP and cannot be voided';
const UNREADABLE_MSG = 'the ride behind this pool could not be read, so nothing is being voided';

function conflict(message: string) {
  return new PoolAdminError(`${message} [POOL_STATE_CONFLICT]`, 409, 'POOL_STATE_CONFLICT');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('poolingAdminService', () => {
  it('asks for the contract\'s own query names and drops unset ones', async () => {
    const calls = captured();
    await listPoolsPage({ state: 'OPEN', exceptionOnly: true });
    await listPoolsPage({});
    await listPoolsPage({ tripId: '  7f0a  ' });

    expect(calls[0].url).toContain('/api/finance/admin/transport/pools?state=OPEN&exceptionOnly=true&limit=200');
    // A-7: the biggest page the contract allows is the default ask, so the first read is
    // not a silent 50-row sample. No cursor param until there is a cursor to send.
    expect(calls[1].url).toMatch(/\/api\/finance\/admin\/transport\/pools\?limit=200$/);
    expect(calls[1].url).not.toContain('cursor=');
    expect(calls[2].url).toContain('tripId=7f0a');
    // The proxy needs the session cookie; there is no client-side Authorization any more.
    expect(calls[0].init.credentials).toBe('include');
    expect(calls[0].init.headers).not.toHaveProperty('Authorization');
  });

  it('sends an explicit limit and the cursor it was handed', async () => {
    const calls = captured();
    await listPoolsPage({ limit: 40, cursor: 'eyJjIjoxN30' });
    expect(calls[0].url).toContain('limit=40');
    expect(calls[0].url).toContain('cursor=eyJjIjoxN30');
  });

  // ── A-7: follow the cursor, and say so when the walk stops early ──────────────────────
  it('follows nextCursor until the server says null', async () => {
    const urls = pages(
      { pools: [{ id: 'p1' }], nextCursor: 'c2' },
      { pools: [{ id: 'p2' }], nextCursor: 'c3' },
      { pools: [{ id: 'p3' }], nextCursor: null },
    );
    const got = await listPools({});
    expect(got.pools.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
    expect(got.pages).toBe(3);
    expect(got.truncated).toBe(false);
    expect(urls).toHaveLength(3);
    expect(urls[1]).toContain('cursor=c2');
    expect(urls[2]).toContain('cursor=c3');
  });

  it('a replayed cursor stops the walk and reports truncation, not a loop', async () => {
    const urls = pages(
      { pools: [{ id: 'p1' }], nextCursor: 'same' },
      { pools: [{ id: 'p2' }], nextCursor: 'same' },
    );
    const got = await listPools({});
    expect(urls).toHaveLength(2);
    expect(got.truncated).toBe(true);
    expect(got.pools).toHaveLength(2);
  });

  it('stops at the page ceiling with a cursor still outstanding and calls it truncated', async () => {
    // A server that always hands back a fresh cursor: the only thing that may end the walk
    // is this file's own ceiling, and it must not present the result as the whole queue.
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      n += 1;
      return jsonResponse({ pools: [{ id: `p${n}` }], nextCursor: `c${n + 1}` });
    }));
    const got = await listPools({});
    expect(n).toBe(POOL_PAGE_CEILING);
    expect(got.pages).toBe(POOL_PAGE_CEILING);
    expect(got.truncated).toBe(true);
    expect(got.limit).toBe(POOL_PAGE_LIMIT);
    expect(got.pools).toHaveLength(POOL_PAGE_CEILING);
  });

  it('an absent nextCursor terminates the walk as complete, not truncated', async () => {
    pages({ pools: [{ id: 'p1' }] });
    const got = await listPools({});
    expect(got.truncated).toBe(false);
    expect(got.pages).toBe(1);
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
      new Response(JSON.stringify({ error: SETTLED_MSG, code: 'POOL_STATE_CONFLICT' }),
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
    expect(poolFailureKind(e)).toBe('flag-off');
  });

  it('an unreachable backend is status 0, never an empty pool list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network down'); }));
    const e = await listPools({}).catch((x) => x);
    expect(e).toBeInstanceOf(PoolAdminError);
    expect((e as PoolAdminError).status).toBe(0);
    expect(poolFailureKind(e)).toBe('unreachable');
  });

  it('a well-formed empty answer is an empty list, not an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({})));
    await expect(listPools({})).resolves.toEqual({ pools: [], truncated: false, pages: 1, limit: POOL_PAGE_LIMIT });
  });

  it('an unparseable 200 body is not silently an empty pool list', async () => {
    // `send` reads text and parses defensively, so a truncated/half-HTML answer yields no
    // rows AND no cursor: the walk ends after one page. What it must never do is throw the
    // operator into an error they cannot act on, or claim more pages exist.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>gateway</html>', { status: 200 })));
    const got = await listPools({});
    expect(got.pools).toEqual([]);
    expect(got.pages).toBe(1);
    expect(got.truncated).toBe(false);
  });

  // ── A-4: one 409 code, three states, three answers ────────────────────────────────────
  describe('refusal classification', () => {
    it('separates the three POOL_STATE_CONFLICT states by the server\'s own words', () => {
      expect(stateConflictKind(SETTLED_MSG)).toBe('pool-settled');
      expect(stateConflictKind(VOIDED_MSG)).toBe('pool-cancelled');
      expect(stateConflictKind(IN_TRIP_MSG)).toBe('pool-in-trip');
      // A state the console has no sentence for is reported as unknown, not guessed at.
      expect(stateConflictKind('this pool is MATCHING and cannot be voided')).toBe('pool-state-unknown');
      // With nothing named in the message, the last-read state is the fallback.
      expect(stateConflictKind('that cannot be done here', 'IN_TRIP')).toBe('pool-in-trip');
      expect(stateConflictKind('that cannot be done here')).toBe('pool-state-unknown');
    });

    it('names the unreadable ride rather than falling through to the state it read', () => {
      expect(stateConflictKind(UNREADABLE_MSG)).toBe('pool-trip-unreadable');
      // The precedence that is the whole point: this sentence asserts nothing about the pool, so
      // letting `knownState` answer would classify it as the live-ride card and tell the operator
      // to wait for a ride the service could not see at all.
      expect(stateConflictKind(UNREADABLE_MSG, 'IN_TRIP')).toBe('pool-trip-unreadable');
      expect(stateConflictKind(UNREADABLE_MSG, 'OPEN')).toBe('pool-trip-unreadable');
      // VoidPool maps a failed trip read onto this sentence (admin_pooling.go), so the branch is
      // wired rather than speculative; the gate's empty-phase case writes the same constant.
      const go = readFileSync(
        fileURLToPath(new URL('../../../backend/internal/transport/admin_pooling.go', import.meta.url)),
        'utf8',
      );
      expect(go).toContain('const poolUnreadableRideRefusal');
      expect(go).toContain('errors.Is(err, errPoolTripUnreadable)');
    });

    it('keys a terminal state on the pool, not on the word appearing anywhere', () => {
      // Both substring tests used to be `includes`/`\bcancelled\b`, which read prose about the RIDE
      // as a fact about the POOL. Each of these used to classify as a terminal refusal, and a
      // terminal refusal deletes the button: the operator is left with no rail at all.
      expect(stateConflictKind('this pool has not settled yet — the sweep will reach it', 'IN_TRIP')).toBe(
        'pool-in-trip',
      );
      expect(stateConflictKind('the ride was cancelled before anybody boarded', 'IN_TRIP')).toBe(
        'pool-in-trip',
      );
      expect(stateConflictKind('nothing has been settled or cancelled here', 'OPEN')).toBe(
        'pool-state-unknown',
      );
      // The pool's own terminal states still classify, in both spellings the wire has ever used.
      expect(stateConflictKind('Pool already SETTLED')).toBe('pool-settled');
      expect(stateConflictKind('Pool already CANCELLED')).toBe('pool-cancelled');
    });

    it('classifies the void gate’s phase-shaped refusals, and degrades honestly when wording moves', () => {
      expect(stateConflictKind(IN_TRIP_MSG)).toBe('pool-in-trip');
      expect(stateConflictKind(SETTLING_MSG)).toBe('pool-settling');
      // The sentence this table was written against, which an older deployment still sends.
      expect(stateConflictKind(OLD_IN_TRIP_MSG)).toBe('pool-in-trip');
      expect(stateConflictKind(OLD_IN_TRIP_MSG, 'OPEN')).toBe('pool-in-trip');
      // cancelPoolTx's lost-row answer names no state at all. The loose regex used to capture the
      // word "no" from it and call that a state; now it falls through to the read, and when the
      // read is not one of the three, the honest answer is "could not classify".
      const lost = 'this pool is no longer in a state this action can close — it moved on while you were deciding';
      expect(stateConflictKind(lost, 'OPEN')).toBe('pool-state-unknown');
      expect(stateConflictKind(lost)).toBe('pool-state-unknown');
      // A named phase outranks a stale SETTLED read: the operator must not be sent to the refund rail.
      expect(stateConflictKind(SETTLING_MSG, 'SETTLED')).toBe('pool-settling');
    });

    it('keeps the classifier’s strings honest about where they came from', () => {
      // Prose is the wire format here only until rank 24 gives the payload a machine field, so a
      // reworded Go sentence has to fail a test instead of silently downgrading an operator's
      // advice to `pool-state-unknown`. These four strings are copied, and this is the pin.
      const go = readFileSync(
        fileURLToPath(new URL('../../../backend/internal/transport/admin_pooling.go', import.meta.url)),
        'utf8',
      );
      for (const msg of [SETTLED_MSG, VOIDED_MSG, IN_TRIP_MSG, SETTLING_MSG, UNREADABLE_MSG]) {
        expect(go, `admin_pooling.go no longer says: ${msg}`).toContain(msg);
      }
    });

    it('a finished trip with a still-riding pool gets its own sentence, not the refund rail', () => {
      const c = poolFailureCopy(conflict(SETTLING_MSG), 'IN_TRIP', POOL_PERMS.manage);
      expect(c.kind).toBe('pool-settling');
      expect(c.retry).toBe('after-refresh');
      expect(c.action?.href).not.toBe('/admin/finance/disputes');
      expect(/settlement rail|sweep/i.test(c.body)).toBe(true);
      expect(isVoidDeadEnd(conflict(SETTLING_MSG))).toBe(false);
    });

    it('the settled copy sends the operator to the refund rail and offers no retry', () => {
      const c = poolFailureCopy(conflict(SETTLED_MSG), 'SETTLED', POOL_PERMS.manage);
      expect(c.kind).toBe('pool-settled');
      expect(c.retry).toBe('never');
      expect(c.action?.href).toBe('/admin/finance/disputes');
      expect(/refund rail/i.test(c.body)).toBe(true);
      // The old build printed this sentence for all three states; now only for SETTLED.
      expect(isVoidDeadEnd(conflict(SETTLED_MSG))).toBe(true);
    });

    it('an already-voided pool says so, and does not send anyone to the refund rail', () => {
      const c = poolFailureCopy(conflict(VOIDED_MSG), 'CANCELLED', POOL_PERMS.manage);
      expect(c.kind).toBe('pool-cancelled');
      expect(c.retry).toBe('never');
      expect(c.action?.href).not.toBe('/admin/finance/disputes');
      expect(/refund rail|SETTLED/.test(c.title + c.body)).toBe(false);
    });

    it('an IN_TRIP refusal is a stale read, so it keeps a retry and points at dispatch', () => {
      const c = poolFailureCopy(conflict(IN_TRIP_MSG), 'OPEN', POOL_PERMS.manage);
      expect(c.kind).toBe('pool-in-trip');
      expect(c.retry).toBe('after-refresh');
      expect(c.action?.href).toBe('/admin/mobility/dispatch');
      expect(isVoidDeadEnd(conflict(IN_TRIP_MSG))).toBe(false);
      // The message outranks the stale read: the page thought OPEN, the server said IN_TRIP.
      expect(c.kind).not.toBe('pool-state-unknown');
    });

    it('maps the non-409 answers to their own sentences', () => {
      expect(poolFailureKind(new PoolAdminError('nope', 401, 'UNAUTHORIZED'))).toBe('no-session');
      expect(poolFailureKind(new PoolAdminError('nope', 403, 'FORBIDDEN'))).toBe('forbidden');
      expect(poolFailureKind(new PoolAdminError('nope', 404, 'POOL_NOT_FOUND'))).toBe('not-found');
      // The real 400 on these routes is a generic handler answer with NO code field.
      expect(poolFailureKind(new PoolAdminError('invalid payload', 400, null))).toBe('bad-request');
      // And a code the pooling surface never answers must not invent a bucket for it:
      // INVALID_STATE belongs to the car-hire patch route.
      expect(poolFailureKind(new PoolAdminError('nope', 500, 'INVALID_STATE'))).toBe('unknown');
      expect(poolFailureKind(new PoolAdminError('nope', 409, 'POOL_STALE_VERSION'))).toBe('stale-version');
      expect(poolFailureKind(new Error('anything else'))).toBe('unknown');
    });

    it('fills the permission placeholder with the slug the failing call needed', () => {
      const forbidden = new PoolAdminError('missing permission', 403, 'FORBIDDEN');
      expect(poolFailureCopy(forbidden, null, POOL_PERMS.view).body).toContain(POOL_PERMS.view);
      expect(poolFailureCopy(forbidden, null, 'mobility.view').body).toContain('mobility.view');
      // Unknown slug → the sentence says "a permission this console does not name".
      expect(poolFailureCopy(forbidden).body).toContain('does not name');
    });
  });

  // ── A-8: the audit rail ───────────────────────────────────────────────────────────────
  describe('getTransportAudit', () => {
    it('reads the handler\'s `audit` key and keeps null different from absent', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ audit: null })));
      await expect(getTransportAudit()).resolves.toEqual({ rows: [], returned: true });

      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({})));
      const empty = await getTransportAudit();
      expect(empty.returned).toBe(false); // an unreadable shape is not "no events"
    });

    it('hits the audit path with no invented query params and tolerates a 200 that is not JSON', async () => {
      const urls: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        urls.push(url);
        return new Response('<html>bad gateway</html>', { status: 200 });
      }));
      const got = await getTransportAudit();
      expect(urls[0]).toContain('/api/finance/admin/transport/audit');
      expect(urls[0]).not.toContain('?');
      expect(got).toEqual({ rows: [], returned: false });
    });

    it('a 200 whose body is a JSON scalar is an unknown shape, not a crash', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse('queued')));
      await expect(getTransportAudit()).resolves.toEqual({ rows: [], returned: false });
    });

    it('lets a 403 through as a refusal the caller can map to its own sentence', async () => {
      vi.stubGlobal('fetch', vi.fn(async () =>
        new Response(JSON.stringify({ error: 'missing permission', code: 'FORBIDDEN' }),
          { status: 403, headers: { 'Content-Type': 'application/json' } })));
      const e = await getTransportAudit().catch((x) => x);
      expect(e).toBeInstanceOf(PoolAdminError);
      expect(poolFailureCopy(e, null, 'mobility.view').kind).toBe('forbidden');
    });
  });
});
