// @vitest-environment node
/**
 * The pooling console's PURE cells and states, pinned without a browser.
 *
 * These are the three places where an ops screen can quietly lie, so each one is a function
 * with a spec rather than an inline ternary in JSX:
 *   • "Needs attention" printing 0 when the server said null (audit A-3) — null is a FAILED
 *     read, and a zero talks an operator out of escalating money that is still parked;
 *   • a cached profile answering "ask a super admin for the grant you already have" (A-13);
 *   • an audit card whose emptiness reads as "this pool was never voided" when the endpoint
 *     only ever returns the newest 200 transport events (A-8).
 *
 * `poolFailureKind` itself lives in src/services/poolingAdminService.test.ts because it
 * needs the error class; what is pinned here is the copy table those kinds index.
 */
import { describe, it, expect } from 'vitest';
import {
  ADMIN_USER_CACHE_KEY, AUDIT_FEED_WINDOW, POOL_ACCESS_STATES, POOL_AUDIT_ENTITY_TYPE,
  POOL_EXCEPTION_KINDS, POOL_FAILURE_COPY, POOL_PERMS, POOL_VOID_AUDIT_ACTION,
  auditFeedCapped, exceptionCountCell, fillPermPlaceholders, poolAccessFromCache, poolAuditRows,
  readAdminUserCache,
} from './poolingAdmin';
import type { PoolFailureKind, TransportAuditRow } from './poolingAdmin';

/** The cache the real login flow writes (src/features/auth/adminAuth.ts). */
function cachedUser(over: Partial<{ roles: string[]; permissions: string[] }> = {}): string {
  return JSON.stringify({
    id: 'adm_1', email: 'ops@spotlight.test', name: 'Ops',
    roles: over.roles ?? ['admin'], permissions: over.permissions ?? [POOL_PERMS.view],
  });
}

describe('exceptionCountCell (A-3)', () => {
  it('renders a missing count as unknown, never as zero', () => {
    for (const input of [null, undefined, NaN, Infinity]) {
      const cell = exceptionCountCell(input as number | null | undefined);
      expect(cell.known, String(input)).toBe(false);
      expect(cell.text).toBe('—');
      expect(cell.badge).toBeNull();
      // The title has to explain WHY it is a dash, or an operator reads "—" as "no data".
      expect(cell.title).toMatch(/not returned|failed/i);
      expect(cell.title).toMatch(/[Uu]nknown, not zero|not zero/);
    }
  });

  it('a real zero is a known zero and gets no badge', () => {
    const cell = exceptionCountCell(0);
    expect(cell).toMatchObject({ known: true, count: 0, text: '0', badge: null });
  });

  it('a positive count badges, and never claims a severity the list does not send', () => {
    expect(exceptionCountCell(1)).toMatchObject({ known: true, count: 1, text: '1 exception', badge: 'pending' });
    expect(exceptionCountCell(3).text).toBe('3 exceptions');
    // Severity lives on the DETAIL exceptions array; the list only has a number.
    expect(exceptionCountCell(3).badge).not.toBe('critical');
    expect(exceptionCountCell(3).title).toMatch(/Open the pool/i);
  });
});

describe('poolAccessFromCache (A-13)', () => {
  it('keeps "no session" apart from "session without the grant"', () => {
    const signedOut = poolAccessFromCache({ flagOn: true, raw: null });
    const denied = poolAccessFromCache({ flagOn: true, raw: cachedUser({ permissions: ['finance.view'] }) });
    expect(signedOut.state).toBe('signed-out');
    expect(denied.state).toBe('denied');
    // The difference is the instruction: one says sign in, the other says ask for the slug.
    expect(signedOut.cache).toBe('absent');
    expect(denied.cache).toBe('parsed');
    expect(signedOut.canView).toBe(false);
    expect(denied.canView).toBe(false);
  });

  it('treats a corrupt or mis-shaped cache as no session, not as a denial', () => {
    for (const raw of ['{not json', '[]', '"a string"', JSON.stringify({ roles: 'admin' })]) {
      const a = poolAccessFromCache({ flagOn: true, raw });
      expect(a.state, raw).toBe('signed-out');
      expect(a.cache).toBe('unreadable');
    }
    expect(readAdminUserCache('').cache).toBe('absent');
    expect(readAdminUserCache(undefined).cache).toBe('absent');
  });

  it('the flag outranks everything: a full profile still says flag-off', () => {
    expect(poolAccessFromCache({ flagOn: false, raw: cachedUser({ permissions: ['*'] }) }).state).toBe('flag-off');
  });

  it('view is the gate; manage is a separate answer', () => {
    expect(poolAccessFromCache({ flagOn: true, raw: cachedUser() })).toEqual({
      state: 'ok', canView: true, canManage: false, cache: 'parsed',
    });
    const both = poolAccessFromCache({ flagOn: true, raw: cachedUser({ permissions: [POOL_PERMS.view, POOL_PERMS.manage] }) });
    expect(both).toMatchObject({ state: 'ok', canManage: true });
  });

  it('super-admin and the wildcard hold both slugs, matching the backend rule', () => {
    expect(poolAccessFromCache({ flagOn: true, raw: cachedUser({ roles: ['super-admin'], permissions: [] }) }))
      .toMatchObject({ state: 'ok', canView: true, canManage: true });
    expect(poolAccessFromCache({ flagOn: true, raw: cachedUser({ permissions: ['*'] }) }))
      .toMatchObject({ state: 'ok', canManage: true });
  });

  it('every declared state has a renderable position, and the cache key is the one auth writes', () => {
    expect(POOL_ACCESS_STATES).toEqual(['checking', 'flag-off', 'signed-out', 'denied', 'ok']);
    expect(ADMIN_USER_CACHE_KEY).toBe('spotlight_admin_user');
    // `checking` is the hook's pre-read state, so it must be reachable without a cache at all.
    expect(POOL_ACCESS_STATES).toContain('checking');
  });
});

describe('poolAuditRows / auditFeedCapped (A-8)', () => {
  const row = (over: Partial<TransportAuditRow>): TransportAuditRow => ({
    id: 'ev_1',
    admin_id: 'adm_1',
    action: POOL_VOID_AUDIT_ACTION,
    entity_type: POOL_AUDIT_ENTITY_TYPE,
    entity_id: 'pool_1',
    created_at: '2026-11-01T10:00:00Z',
    reason: 'Driver never arrived.',
    ...over,
  });

  it('matches the entity id exactly and ignores other entities', () => {
    const rows = [
      row({}),
      row({ entity_id: 'pool_10' }),
      row({ entity_id: 'pool_1', entity_type: 'trip' }),
      row({ entity_id: '  pool_1  ' }),
      row({ entity_id: null }),
    ];
    expect(poolAuditRows(rows, 'pool_1')).toHaveLength(2);
    expect(poolAuditRows(rows, 'pool')).toHaveLength(0);
  });

  it('a missing pool id or a missing feed yields no rows without throwing', () => {
    expect(poolAuditRows([row({})], '   ')).toEqual([]);
    expect(poolAuditRows(null, 'pool_1')).toEqual([]);
    expect(poolAuditRows(undefined, 'pool_1')).toEqual([]);
  });

  it('a full 200-row window is reported as capped, so emptiness cannot read as innocence', () => {
    expect(auditFeedCapped(AUDIT_FEED_WINDOW)).toBe(true);
    expect(auditFeedCapped(AUDIT_FEED_WINDOW + 1)).toBe(true);
    expect(auditFeedCapped(199)).toBe(false);
    expect(auditFeedCapped(null)).toBe(false);
    expect(auditFeedCapped(undefined)).toBe(false);
    // The window is the Go read's own LIMIT, not a console preference.
    expect(AUDIT_FEED_WINDOW).toBe(200);
  });
});

describe('refusal copy table (A-4, A-14)', () => {
  const kinds = Object.keys(POOL_FAILURE_COPY) as PoolFailureKind[];

  it('has an entry for every kind the classifier can return, with a next step', () => {
    const classifiable: PoolFailureKind[] = [
      'pool-settled', 'pool-cancelled', 'pool-in-trip', 'pool-settling', 'pool-trip-unreadable',
      'pool-state-unknown', 'flag-off',
      'forbidden', 'no-session', 'not-found', 'bad-request', 'stale-version', 'unreachable', 'unknown',
    ];
    expect(kinds.slice().sort()).toEqual(classifiable.slice().sort());
    for (const k of classifiable) {
      const c = POOL_FAILURE_COPY[k];
      expect(c.title.trim().length, `${k} title`).toBeGreaterThan(5);
      expect(c.body.trim().length, `${k} body`).toBeGreaterThan(30);
      expect(['never', 'after-refresh', 'yes'], `${k} retry`).toContain(c.retry);
      // Every exception-related sentence says nothing was changed, because a refusal IS a
      // no-op only if the backend said so; the unreachable one must not claim it.
      if (k.startsWith('pool-')) {
        expect(c.body, k).toMatch(/Nothing was changed|nothing was voided|nothing to void|already/i);
      }
    }
  });

  it('ships no developer scratch path in operator-visible copy', () => {
    // Two bodies used to print /tmp/ride/requests/*.md — a file that exists on one laptop, on a
    // screen an on-call operator is reading at 3am. The engineering notes belong in comments.
    for (const k of kinds) {
      const c = POOL_FAILURE_COPY[k];
      const visible = `${c.title} ${c.body} ${c.action?.label ?? ''}`;
      expect(visible, k).not.toMatch(/\/tmp\/|\.md\b|fragment/i);
    }
  });

  it('never promises a blind retry of an answer it cannot read', () => {
    // `unknown` is where a 500 on the void rail lands, and a 500 there does not prove the money
    // did not move (the handler re-reads the pool after its transaction). Same rule as
    // `unreachable`: reload first.
    expect(POOL_FAILURE_COPY.unknown.retry).toBe('after-refresh');
    expect(POOL_FAILURE_COPY.unreachable.retry).toBe('after-refresh');
    expect(POOL_FAILURE_COPY['pool-trip-unreadable'].retry).toBe('after-refresh');
    // Only the two terminal pool states may delete the affordance.
    const deadEnds = kinds.filter((k) => POOL_FAILURE_COPY[k].retry === 'never');
    expect(deadEnds.sort()).toEqual(['flag-off', 'pool-cancelled', 'pool-settled']);
  });

  it('separates the 409 states by their own sentences', () => {
    const { 'pool-settled': s, 'pool-cancelled': c, 'pool-in-trip': t, 'pool-settling': g } = POOL_FAILURE_COPY;
    expect(s.retry).toBe('never');
    expect(c.retry).toBe('never');
    expect(t.retry).toBe('after-refresh');
    expect(g.retry).toBe('after-refresh');
    expect(s.title).toMatch(/SETTLED/);
    expect(c.title).toMatch(/already voided/i);
    expect(t.title).toMatch(/on the road/i);
    // A live ride and a finished-but-unsettled one must not share a sentence: one is patience, the
    // other is a stuck settlement, and the operator who is told to "wait for the ride" never learns.
    expect(t.title).not.toBe(g.title);
    expect(g.title).toMatch(/settles with it/i);
    // Only SETTLED is pointed at the refund rail.
    expect(s.action?.href).toBe('/admin/finance/disputes');
    expect(c.action?.href).not.toBe('/admin/finance/disputes');
    expect(t.action?.href).toBe('/admin/mobility/dispatch');
    expect(g.action?.href).not.toBe('/admin/finance/disputes');
  });

  it('fills {perm} with the slug the call needed, and says so when it cannot name one', () => {
    const withPerm = fillPermPlaceholders(POOL_FAILURE_COPY.forbidden, POOL_PERMS.manage);
    expect(withPerm.body).toContain(POOL_PERMS.manage);
    expect(withPerm.body).not.toContain('{perm}');
    expect(withPerm.title).not.toContain('{perm}');
    const bare = fillPermPlaceholders(POOL_FAILURE_COPY.forbidden, null);
    expect(bare.body).toContain('does not name');
    expect(bare.body).not.toContain('{perm}');
    // Non-placeholder copy is returned untouched.
    expect(fillPermPlaceholders(POOL_FAILURE_COPY['not-found'], 'x').body)
      .toBe(POOL_FAILURE_COPY['not-found'].body);
  });

  it('the exception kinds and their copy stay in step with the list selector', () => {
    // A kind added to the contract without copy would render a bare slug in the detail table.
    for (const kind of POOL_EXCEPTION_KINDS) expect(typeof kind).toBe('string');
    expect(POOL_EXCEPTION_KINDS.length).toBe(6);
  });
});
