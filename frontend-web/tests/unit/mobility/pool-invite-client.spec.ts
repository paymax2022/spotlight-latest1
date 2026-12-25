import { describe, it, expect } from 'vitest';

/**
 * The invite landing page's decision logic (audit spec §B2-A15).
 *
 * The page has five states and the backend distinguishes them on purpose, so the mapping from
 * (HTTP status, machine code) to state — and the copy each state prints — is the part a reader
 * actually trusts. Both helpers are pure and exported, so this runs in the node environment with
 * no DOM: the assertions below are the ones that would silently rot if the fetch branch were edited.
 */

import {
  mapResolveResponse,
  nextSeatKobo,
  STATUS_COPY,
} from '../../../app/ride/pool/invite/[token]/PoolInviteClient';

const OPEN_POOL = { id: 'p1', seatsTotal: 4, seatsTaken: 2, quote: { joinerDueKobo: [50000, 40000] } };

describe('mapResolveResponse', () => {
  it('renders a resolved invitation', () => {
    expect(mapResolveResponse(200, { pool: OPEN_POOL, invite: { status: 'PENDING' } })).toBe('found');
  });

  it('unwraps a {data:{…}} envelope as well as Go’s bare {pool,invite}', () => {
    expect(mapResolveResponse(200, { data: { pool: OPEN_POOL } })).toBe('found');
  });

  it('treats a 410 as gone — expired, used or withdrawn, never "invalid"', () => {
    expect(mapResolveResponse(410, { code: 'POOL_INVITE_INVALID', error: 'that invitation is used' })).toBe('gone');
  });

  it('treats 409 POOL_FULL as full', () => {
    expect(mapResolveResponse(409, { code: 'POOL_FULL', error: 'every seat on this pool is already reserved' })).toBe(
      'full',
    );
  });

  it('does not read an unrelated 409 as full', () => {
    expect(mapResolveResponse(409, { code: 'POOL_STATE_CONFLICT', error: 'this pool is CANCELLED' })).toBe('error');
  });

  it('reads a seat-full pool off a 200 — resolve does not re-check seats', () => {
    expect(mapResolveResponse(200, { pool: { ...OPEN_POOL, seatsTaken: 4 } })).toBe('full');
  });

  it.each([[400], [401], [403], [404], [429], [500], [503], [504]])(
    'degrades %i to the generic error card',
    (status) => {
      expect(mapResolveResponse(status, { error: 'nope' })).toBe('error');
    },
  );

  it('treats an unparseable body and an empty 200 as errors, never as a rendered invitation', () => {
    expect(mapResolveResponse(200, null)).toBe('error');
    expect(mapResolveResponse(200, {})).toBe('error');
    expect(mapResolveResponse(200, { pool: null })).toBe('error');
  });
});

describe('STATUS_COPY', () => {
  it('says expired / used / withdrawn on a gone invitation', () => {
    const copy = `${STATUS_COPY.gone.heading} ${STATUS_COPY.gone.body}`;
    expect(copy).toMatch(/expired/i);
    expect(copy).toMatch(/used/i);
    expect(copy).toMatch(/withdrawn/i);
  });

  it('never calls a gone invitation "invalid" — that word belongs to a malformed link, not a spent one', () => {
    expect(`${STATUS_COPY.gone.heading} ${STATUS_COPY.gone.body}`).not.toMatch(/invalid/i);
  });

  it('separates a full pool from a gone invitation', () => {
    expect(STATUS_COPY.full.heading).not.toBe(STATUS_COPY.gone.heading);
    expect(`${STATUS_COPY.full.heading} ${STATUS_COPY.full.body}`).toMatch(/seat/i);
  });
});

describe('nextSeatKobo', () => {
  it('quotes the LAST joinerDueKobo row — in approval order that is the next seat', () => {
    expect(nextSeatKobo({ joinerDueKobo: [433333] })).toBe(433333);
    expect(nextSeatKobo({ joinerDueKobo: [350000, 210000, 140000] })).toBe(140000);
  });

  it('falls back to the same-route solo reference when the manifest has no joiner row yet', () => {
    expect(nextSeatKobo({ joinerDueKobo: [], soloReferenceKobo: 900000 })).toBe(900000);
  });

  it('quotes nothing rather than ₦0 when there is no honest price', () => {
    expect(nextSeatKobo({ joinerDueKobo: [] })).toBeNull();
    expect(nextSeatKobo({ joinerDueKobo: [0] })).toBeNull();
    expect(nextSeatKobo(null)).toBeNull();
    expect(nextSeatKobo(undefined)).toBeNull();
  });
});
