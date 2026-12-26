// @vitest-environment node
/**
 * The pooling console's badge parts, pinned as a pure function (node environment: no render, and
 * `poolBadgeParts` touches no DOM).
 *
 * Rank 13 of docs/RIDE_POOLING_STATE_AUDIT_2026_12_25.md is the reason this file exists. The
 * backend never wrote IN_TRIP, so the console's `StateBadge` had never been asked about it, and
 * `Badge` answers an unlisted status with the raw token inside a `capitalize` span. The moment the
 * handover rail started moving pools to IN_TRIP, every operator looking at a riding run would have
 * read "In_trip" — underscore included — in the muted fallback colour, while the row beside it read
 * "Confirmed" in green and "Open" in red.
 *
 * The statuses asserted below are keys in app/admin/mobility/_ui.tsx:STATUS_COLORS. They are named
 * literally rather than looked up because that palette is not exported: if a key is ever renamed,
 * the mapping falls back to the raw token and the badge silently loses its colour, which is exactly
 * the failure this file is meant to catch.
 */
import { describe, it, expect } from 'vitest';
import { poolBadgeParts } from './_ui';

const POOL_STATES = ['OPEN', 'CONFIRMED', 'IN_TRIP', 'SETTLED', 'CANCELLED'];

describe('poolBadgeParts', () => {
  it('never prints a constant, whatever the state', () => {
    for (const state of POOL_STATES) {
      const { label } = poolBadgeParts(state);
      expect(label).not.toContain('_');
      expect(label.trim().length).toBeGreaterThan(0);
    }
  });

  it('keeps the five states distinguishable from the label alone', () => {
    const labels = POOL_STATES.map((s) => poolBadgeParts(s).label);
    expect(new Set(labels).size).toBe(POOL_STATES.length);
    expect(labels).toContain('in trip');
  });

  it('colours IN_TRIP with a status the shared palette actually knows', () => {
    expect(poolBadgeParts('IN_TRIP')).toEqual({ status: 'in_progress', label: 'in trip' });
    // OPEN must not borrow the palette's `open`, which is the ticket-console red for "unresolved".
    expect(poolBadgeParts('OPEN').status).not.toBe('open');
    expect(poolBadgeParts('SETTLED').status).toBe('completed');
    expect(poolBadgeParts('CANCELLED').status).toBe('cancelled');
  });

  it('passes an unlisted state through instead of inventing a meaning for it', () => {
    // A future server state keeps its own word (with the underscore smoothed) and the palette's
    // fallback colour. Silently mapping it to something green would be the worse failure.
    expect(poolBadgeParts('REASSIGNED')).toEqual({ status: 'reassigned', label: 'reassigned' });
  });

  it('says unknown when the console has nothing to say', () => {
    expect(poolBadgeParts(null).label).toBe('unknown');
    expect(poolBadgeParts(undefined).label).toBe('unknown');
    expect(poolBadgeParts('')).toEqual({ status: 'unknown', label: 'unknown' });
  });

  it('reads participant and invite states the same way it reads pool states', () => {
    // The same component renders `invite.status`, `participant.state` and `sum.settlementState`,
    // where tokens such as `no_show` were already reaching the span with their underscore in them.
    expect(poolBadgeParts('NO_SHOW').label).toBe('no show');
    expect(poolBadgeParts('PARTIALLY_REFUNDED').label).toBe('partially refunded');
  });
});
