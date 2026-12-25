// @vitest-environment node
/**
 * The void dialog's gating rule, pinned as a function.
 *
 * A-4 was one banner reading "This pool is already SETTLED" for every 409, plus a removed
 * retry affordance that a state-dependent refusal should never have caused. The rendered
 * half of that is covered by VoidPoolDialog.test.tsx; this file covers the DECISION — which
 * refusals end the conversation, which one keeps the button, and what the button says — so
 * the rule stays a test even though it now lives outside the JSX.
 *
 * Node environment on purpose: `voidGate` and `voidFailure` are pure, and the component
 * render lane needs jsdom, which cannot start on this machine's Node (undici 8 needs
 * zlib.createZstdDecompress, added in Node 22.15). See the report.
 */
import { describe, it, expect } from 'vitest';
import { voidGate, voidTerminalState, voidFailure } from './VoidPoolDialog';
import { PoolAdminError } from '@/services/poolingAdminService';
import { POOL_PERMS } from '@/types/poolingAdmin';

const SETTLED_MSG = 'this pool is settled — a captured commission goes back through the refund rail, not a void';
const VOIDED_MSG = 'this pool was already voided';
const IN_TRIP_MSG = 'this pool is IN_TRIP and cannot be voided';

function conflict(message: string) {
  return new PoolAdminError(`${message} [POOL_STATE_CONFLICT]`, 409, 'POOL_STATE_CONFLICT');
}

describe('voidTerminalState', () => {
  it('names only the two states a void can never act on again', () => {
    expect(voidTerminalState('SETTLED')).toBe('SETTLED');
    expect(voidTerminalState('CANCELLED')).toBe('CANCELLED');
    for (const s of ['OPEN', 'CONFIRMED', 'IN_TRIP', 'MATCHING', '', null, undefined]) {
      expect(voidTerminalState(s as string | null | undefined)).toBeNull();
    }
  });
});

describe('voidGate', () => {
  it('a pool the page read as SETTLED or CANCELLED is blocked before any send', () => {
    for (const state of ['SETTLED', 'CANCELLED'] as const) {
      const g = voidGate({ poolState: state });
      expect(g.terminal, state).toBe(true);
      expect(g.blocked, state).toBe(true);
    }
    expect(voidGate({ poolState: 'SETTLED' }).blockedNote).toMatch(/refund rail/i);
    expect(voidGate({ poolState: 'CANCELLED' }).blockedNote).toMatch(/Already voided/i);
  });

  it('IN_TRIP is not treated as terminal just because it is inconvenient', () => {
    const g = voidGate({ poolState: 'IN_TRIP' });
    expect(g.blocked).toBe(false);
    expect(g.submitLabel).toBe('Void pool');
  });

  it('a never-retry refusal removes the affordance; any other keeps it', () => {
    expect(voidGate({ poolState: 'OPEN', failureRetry: 'never' })).toMatchObject({ terminal: true, blocked: true });
    const reload = voidGate({ poolState: 'OPEN', failureRetry: 'after-refresh' });
    expect(reload.blocked).toBe(false);
    expect(reload.submitLabel).toMatch(/reload/i);
    const grant = voidGate({ poolState: 'OPEN', failureRetry: 'yes' });
    expect(grant.blocked).toBe(false);
    expect(grant.submitLabel).toMatch(/try the void again/i);
  });

  it('a succeeded void closes the dialog for further sends', () => {
    const g = voidGate({ poolState: 'OPEN', done: true });
    expect(g.blocked).toBe(true);
    expect(g.blockedNote).toMatch(/Pool voided/i);
  });

  it('while a request is in flight the label is the in-flight word, not a call to action', () => {
    expect(voidGate({ poolState: 'OPEN', submitting: true }).submitLabel).toBe('Voiding…');
  });

  it('the three 409 states get three different gates, end to end', () => {
    const settled = voidFailure(conflict(SETTLED_MSG), 'OPEN');
    const voided = voidFailure(conflict(VOIDED_MSG), 'OPEN');
    const inTrip = voidFailure(conflict(IN_TRIP_MSG), 'OPEN');

    expect(settled.kind).toBe('pool-settled');
    expect(voidGate({ poolState: 'OPEN', failureRetry: settled.retry }).blocked).toBe(true);
    expect(voided.kind).toBe('pool-cancelled');
    expect(voidGate({ poolState: 'OPEN', failureRetry: voided.retry }).blocked).toBe(true);
    expect(inTrip.kind).toBe('pool-in-trip');
    expect(voidGate({ poolState: 'OPEN', failureRetry: inTrip.retry }).blocked).toBe(false);

    // The server's own sentence is what the dialog prints as evidence, unedited.
    expect(inTrip.detail).toContain(IN_TRIP_MSG);
    expect(inTrip.detail).toContain('[POOL_STATE_CONFLICT]');
    // …and the three titles are three different sentences, not one reused banner.
    expect(new Set([settled.title, voided.title, inTrip.title]).size).toBe(3);
  });

  it('keeps the non-409 refusals honest about their next step', () => {
    expect(voidFailure(new PoolAdminError('nope', 403, null), 'OPEN')).toMatchObject({
      kind: 'forbidden', retry: 'yes',
    });
    expect(voidFailure(new PoolAdminError('nope', 403, null)).body).toContain(POOL_PERMS.manage);
    expect(voidFailure(new PoolAdminError('off', 503, 'FEATURE_DISABLED'), 'OPEN')).toMatchObject({
      kind: 'flag-off', retry: 'never',
    });
    expect(voidFailure(new PoolAdminError('gone', 404, 'POOL_NOT_FOUND'), 'OPEN')).toMatchObject({
      kind: 'not-found', retry: 'yes',
    });
    // An unreachable service is UNKNOWN effect, so the gate must not call it settled.
    expect(voidFailure(new PoolAdminError('dead', 0, 'UPSTREAM_UNREACHABLE'), 'OPEN')).toMatchObject({
      kind: 'unreachable', retry: 'after-refresh',
    });
  });
});
