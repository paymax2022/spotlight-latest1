// Behaviour: when the reader of a shared-ride seat screen is the person who OPENED the ride, the
// screen says so, and drops the two things that only ever made sense to a passenger.
// Run with npm run test:mobility
//
// The bug this guards is a routing one, and it survives every individual rail being correct. A pool is
// always attached to its organiser's own trip, so `GET /mobility/rides/{id}/pooling` answers her — the
// trip's rider — with the same payload it gives a commuter. The seat screen used to render that
// payload exactly once, and for a host it promised two things that will never arrive:
//
//   • "Your handover PIN isn't available yet … as soon as the server records your seat". Her seat IS
//     recorded. `ShareRide` writes her participant row with no `pin` column at all, because her
//     handover is the trip PIN (design D-8), so the wait is permanent.
//   • "Leave this ride" in OPEN and CONFIRMED. `WithdrawFromPool` refuses a primary in every state
//     ("you opened this pool — close it instead of withdrawing"), so the button could only ever spend
//     a confirmation sheet and return a 409.
//
// Discovery no longer offers a host her own ride (`ListNearbyPools` skips it — see
// backend/internal/transport/pool_discovery_test.go), which closes the door that made this reachable
// by tapping. This file holds the other half: a deep link, a cached feed or a push notification must not
// reproduce the dead-end, and the predicate that decides has to be the caller's OWN row, because every
// roster contains exactly one `primary` row and "is anyone hosting this?" is always yes.
//
// Mixed idiom, as in poolingStateLabel.test.ts: the predicate is a pure function, so it is tested by
// calling it; the screen is React, so it is tested as source with comments stripped (`code` below, same
// reasoning as poolingPrivacy.test.ts — a regex that matches an explanatory comment guards nothing).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { poolReaderHosts } from '../poolingWire.ts';

const here = fileURLToPath(import.meta.url).slice(0, fileURLToPath(import.meta.url).lastIndexOf('/'));
const appRoot = join(here, '..', '..', '..', '..', '..');
const SEAT = 'app/mobility/ride-share/seat/[tripId].tsx';
const WIRE = 'src/features/mobility/utils/poolingWire.ts';
const MOCK = 'src/features/mobility/mocks/pooling.mock.ts';

/** `trip_pools.state` (migration 20273000000000), as `PoolState` spells it. */
const POOL_STATES = ['OPEN', 'CONFIRMED', 'IN_TRIP', 'SETTLED', 'CANCELLED'];

function code(rel: string): string {
  return readFileSync(join(appRoot, rel), 'utf8')
    .split('\n')
    .map((l) => l.trimStart())
    .filter((l) => !l.startsWith('//') && !l.startsWith('*') && !l.startsWith('/*'))
    .join('\n');
}

/** One `pools/mine` row, shaped like the server projects it: pool + seat, four seat fields, no money. */
function seatEntry(tripId: string, role: 'primary' | 'joiner'): any {
  return { pool: { id: `pool_${tripId}`, tripId }, seat: { id: `pp_${tripId}`, role, state: 'APPROVED', joinedAt: '2026-12-25T09:00:00Z' } };
}

// ─── the predicate ────────────────────────────────────────────────────────────

test('the caller’s own primary row makes them the host', () => {
  assert.equal(poolReaderHosts({ mineRole: 'primary' }), true);
  assert.equal(poolReaderHosts({ mineRole: 'primary', seats: [], tripId: 't1' }), true);
});

test('the caller’s own joiner row never does, whatever else the pool looks like', () => {
  // The roster always carries a `primary` — somebody opened every pool. Reading the roster instead of
  // the caller's row is the wrong question and it always answers yes, which would send every commuter
  // to the host view and hide their handover code, the one thing this screen exists for.
  assert.equal(poolReaderHosts({ mineRole: 'joiner' }), false);
  assert.equal(
    poolReaderHosts({
      mineRole: 'joiner',
      seats: [seatEntry('t1', 'joiner')],
      tripId: 't1',
    }),
    false,
  );
});

test('a seat list decides when the read carried no seat id', () => {
  // A deep link gives the screen a tripId and nothing else. `pools/mine` is keyed by the caller, so it
  // still answers; the roster on this read cannot, because nothing in it is addressed to anyone.
  assert.equal(poolReaderHosts({ seats: [seatEntry('t1', 'primary')], tripId: 't1' }), true);
  assert.equal(poolReaderHosts({ seats: [seatEntry('t1', 'joiner')], tripId: 't1' }), false);
});

test('hosting some OTHER ride does not make this one yours', () => {
  // The seat list is a list. Matching on "does the caller host anything" would turn every seat screen
  // a host opens into the host view, including her commuter seat on a friend's ride.
  assert.equal(
    poolReaderHosts({ seats: [seatEntry('t9', 'primary')], tripId: 't1' }),
    false,
    'the trip id is the only thing that ties a seat row to this screen',
  );
});

test('no evidence of hosting reads as a passenger, not as a host', () => {
  for (const input of [
    {},
    { mineRole: null },
    { mineRole: undefined, seats: undefined, tripId: 't1' },
    { seats: [], tripId: 't1' },
    { seats: [seatEntry('t1', 'primary')], tripId: '' },
    { seats: [seatEntry('t1', 'primary')] },
  ]) {
    assert.equal(poolReaderHosts(input), false, `${JSON.stringify(input)} claimed a host`);
  }
});

test('a half-shaped seat list cannot throw or invent a host', () => {
  // The query is `enabled` on the master flag and can hand back anything from `undefined` to an entry
  // whose pool was dropped by `mapPool`. A screen that throws on a shape it did not expect is worse
  // than a screen that shows the passenger view for one render.
  for (const seats of [
    null,
    [null],
    [{ seat: { role: 'primary' } }],
    [{ pool: null, seat: { role: 'primary' } }],
    [{ pool: { tripId: 't1' } }],
  ] as any[]) {
    assert.equal(poolReaderHosts({ seats, tripId: 't1' }), false);
  }
});

// ─── the screen ───────────────────────────────────────────────────────────────

test('the seat screen asks the question instead of assuming a passenger', () => {
  const c = code(SEAT);
  assert.ok(code(WIRE).includes('export function poolReaderHosts('), 'the predicate does not live in the pure wire module, where it can be tested');
  assert.ok(c.includes('poolReaderHosts({'), 'the screen never consults the predicate');
  assert.ok(c.includes('mineRole: mine?.role'), 'not from the caller’s own roster row on this read');
  assert.ok(c.includes('seats: mySeats.data?.seats'), 'not from the caller-keyed recovery read');
});

test('a host is branched before the commuter’s PIN block, not under it', () => {
  const c = code(SEAT);
  const guard = c.indexOf('if (hosts)');
  const pin = c.indexOf('pin={handoverPin}');
  assert.ok(guard >= 0, 'the seat screen no longer branches on hosting');
  assert.ok(pin > guard, 'the commuter PIN block runs ahead of the host branch, so a host still meets it');
});

test('the host view shows no waiting-for-a-code promise and no leave affordance', () => {
  const c = code(SEAT);
  const block = c.slice(c.indexOf('if (hosts)'), c.indexOf('const paysCash'));
  assert.ok(block.length > 0, 'the host branch is not between the guard and the commuter half');
  for (const dead of ['Leave this ride', "isn't available yet", 'Waiting for the host']) {
    assert.ok(!block.includes(dead), `the host view still shows "${dead}"`);
  }
  // What replaces them: her own words for her own state, the code she actually uses, and two ways
  // forward that the server honours.
  assert.ok(block.includes('HOST_COPY[pool.state]'), 'the host view has no copy of its own keyed on state');
  assert.ok(block.includes('Your handover code is your trip PIN'), 'the host is not told to wait for a seat code');
  assert.ok(block.includes("'/mobility/trip/[id]/share'"), 'the host gets the screen where she decides requests');
  assert.ok(block.includes("'/mobility/trip/[id]/pin'"), 'and the screen that shows the code she hands over with');
});

test('host copy is one flat map, one sentence per pool state, and never the token', () => {
  const c = code(SEAT);
  const from = c.indexOf('const HOST_COPY');
  assert.ok(from >= 0, 'the host sentences are gone from the screen');
  const decl = c.slice(from, c.indexOf('};', from));
  const said: string[] = [];
  for (const st of POOL_STATES) {
    const m = decl.match(new RegExp(`^\\s*${st}: '([^']+)',?$`, 'm'));
    assert.ok(m, `no host sentence for ${st}`);
    assert.ok(m[1].length > 30, `${st} hands the host a fragment: "${m[1]}"`);
    assert.ok(!m[1].includes(st), `${st} leaked its wire token into the host sentence: "${m[1]}"`);
    said.push(m[1]);
  }
  assert.equal(new Set(said).size, POOL_STATES.length, 'two pool states tell the host the same thing');
  // The commuter map is located by the text `IN_TRIP: {` in poolingStateLabel.test.ts. A nested host
  // map would move that anchor and change what that guard inspects while looking like a copy edit.
  assert.ok(!decl.includes('IN_TRIP: {'), 'host copy became nested and took the commuter map’s anchor');
});

test('the host copy names her real exit instead of the action the rails refuse', () => {
  // The reason the leave button came out: `WithdrawFromPool` answers a primary with a refusal in every
  // state, so the honest affordance is the close rail, named as living where it actually lives.
  const c = code(SEAT);
  const block = c.slice(c.indexOf('if (hosts)'), c.indexOf('const paysCash'));
  assert.match(block, /Closing the ride/i, 'the host is not told what her real exit is');
  assert.doesNotMatch(block, /useWithdrawPool/, 'the host view wires the refusal it just declined to show');
});

test('the offline mock agrees with the server about whose ride belongs in a feed', () => {
  // The mock is what `poolingFlow.test.ts` rehearses the journey against, and what a screen is built
  // against while the rails are down. Its `me.joined` is the same roster match the server's is, so it
  // needs the same skip — otherwise a fixture that ever gives the caller a ride of her own teaches the
  // feed to offer it back to her. No current fixture reaches it (every 'You' row here is a joiner),
  // which is exactly why the guard is textual rather than behavioural.
  const m = code(MOCK);
  const at = m.indexOf('export function mockNearby');
  assert.ok(at >= 0, 'the mock no longer has a nearby read to inspect');
  const body = m.slice(at, m.indexOf('\n}', at));
  assert.ok(body.includes('!callerHosts(p)'), 'the mock lists a hosted ride in the caller’s own feed');
  assert.ok(body.includes('Boolean(activeSeat(p))'), 'and `me.joined` stopped being the roster match — re-derive whether the skip is still needed');
});
