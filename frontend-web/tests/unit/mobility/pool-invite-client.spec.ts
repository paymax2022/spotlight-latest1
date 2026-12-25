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
  copyFor,
  mapResolveResponse,
  nextSeatKobo,
  STATUS_COPY,
  closedReason,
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

  it.each([[401], [403], [429], [500], [503], [504]])(
    'degrades %i to the generic error card',
    (status) => {
      expect(mapResolveResponse(status, { error: 'nope' })).toBe('error');
    },
  );

  it.each([[400], [404]])('reads %i as a mangled link, not as a transient failure', (status) => {
    expect(mapResolveResponse(status, { error: 'nope' })).toBe('broken');
  });

  it('treats an unparseable body and an empty 200 as errors, never as a rendered invitation', () => {
    expect(mapResolveResponse(200, null)).toBe('error');
    expect(mapResolveResponse(200, {})).toBe('error');
    expect(mapResolveResponse(200, { pool: null })).toBe('error');
  });
});

describe('a resolved invitation to a ride that has moved on', () => {
  // Resolve authorises the TOKEN, not the ride: every state below arrives as a 200 with the pool
  // inside it, and every one of them is refused by the join rail (pooling_service.go:263-266) and
  // by the preview rail as a 404 (:2388-2391). Before this card existed, the page rendered all of
  // them as an invitation the reader could still take.
  it.each([
    ['CONFIRMED', 'confirmed'],
    ['IN_TRIP', 'under way'],
    ['SETTLED', 'finished'],
    ['CANCELLED', 'cancelled'],
  ])('a 200 pool in %s is not offered as a joinable ride', (state, word) => {
    expect(mapResolveResponse(200, { pool: { ...OPEN_POOL, state } })).toBe('closed');
    expect(closedReason(state)).toMatch(new RegExp(word, 'i'));
  });

  it('says the seats are gone rather than full, even when the count still has room', () => {
    // The wrong explanation is the one an operator… a reader cannot act on: "every seat is taken"
    // invites them to wait for a cancellation that will never reopen the pool.
    const body = { pool: { ...OPEN_POOL, state: 'CONFIRMED' } };
    expect(mapResolveResponse(200, body)).toBe('closed');
    expect(copyFor('closed', 'CONFIRMED')?.heading).not.toBe(STATUS_COPY.full.heading);
  });

  it('keeps an OPEN pool with seats left on the invitation card', () => {
    expect(mapResolveResponse(200, { pool: { ...OPEN_POOL, state: 'OPEN' } })).toBe('found');
    expect(copyFor('found', 'OPEN')).toBeNull();
  });

  it('treats a pool the payload never states as an invitation, not as a refusal', () => {
    // `state` is optional on the wire type. Inventing a "this ride is over" card from a missing
    // field would be worse than the bug this fixes.
    expect(mapResolveResponse(200, { pool: OPEN_POOL })).toBe('found');
  });

  it.each([['IN_TRIP'], ['SETTLED'], ['CANCELLED'], ['CONFIRMED'], ['REASSIGNED_BY_SOMEONE_ELSE'], ['']])(
    'never prints the state %s, and never prints nothing either',
    (state) => {
      const copy = copyFor('closed', state);
      expect(copy).not.toBeNull();
      const rendered = `${copy?.heading} ${copy?.body}`;
      expect(rendered).not.toMatch(/IN_TRIP|SETTLED|CANCELLED|CONFIRMED|REASSIGNED/);
      expect(rendered).not.toMatch(/_/);
      expect(rendered).toMatch(/nothing was charged/i);
    },
  );

  it('points a reader whose ride is settled at a new link, not at a refund', () => {
    // Nothing on this page takes or returns money; the honest fact is that this reader was never
    // charged, because a join never happened.
    expect(closedReason('SETTLED')).toMatch(/fresh link|new ride/i);
    expect(closedReason('SETTLED')).not.toMatch(/refund/i);
  });

  it('gives every card its own heading, and loading none', () => {
    const headings = [
      copyFor('gone'),
      copyFor('full'),
      copyFor('error'),
      copyFor('broken'),
      copyFor('closed', 'IN_TRIP'),
    ];
    expect(new Set(headings.map((h) => h?.heading)).size).toBe(5);
    expect(copyFor('loading')).toBeNull();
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

  it('names a mangled link as a mangled link, and never as something worth retrying', () => {
    // The common real case: a chat app trims the tail of a bare URL or attaches its punctuation, so
    // the token that arrives was never issued. Go cannot tell that reader anything about the ride —
    // it only knows the hash matched no row — so the honest sentence is about the link.
    const copy = `${STATUS_COPY.broken.heading} ${STATUS_COPY.broken.body}`;
    expect(copy).toMatch(/incomplete|cut the link|sent it again/i);
    expect(copy).not.toMatch(/try this link again in a moment/i);
    expect(copy).not.toMatch(/expired|been used|withdrawn/i);
    expect(STATUS_COPY.broken.heading).not.toBe(STATUS_COPY.gone.heading);
    expect(STATUS_COPY.broken.heading).not.toBe(STATUS_COPY.error.heading);
  });

  it('keeps the retry sentence on the card where waiting can help', () => {
    expect(STATUS_COPY.error.body).toMatch(/again in a moment/i);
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
