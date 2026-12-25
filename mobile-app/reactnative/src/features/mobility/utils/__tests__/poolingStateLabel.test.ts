// Behaviour: a pool state, said in words a person already has. Run with npm run test:mobility
//
// Rank 13 (docs/RIDE_POOLING_STATE_AUDIT_2026_12_25.md) was that the backend never wrote
// IN_TRIP, so three screens carried copy for a state that could not arrive. The backend now
// writes the edge on the first verified handover, which makes that copy live — and live copy is
// where two problems showed up:
//
//   app/mobility/driver/pool/[id].tsx rendered the header as `pool.state.toLowerCase()`, so a
//   confirmed ride said "confirmed" and a riding one said "in_trip": an enum from the wire,
//   printed to a person holding the phone in traffic.
//
//   app/mobility/ride-share/seat/[tripId].tsx answered IN_TRIP with "You are on board". A pool
//   moves to IN_TRIP on the FIRST handover, and a three-seat run boards people one at a time, so
//   the commuter waiting at the third pickup was told they were already aboard. There is no
//   per-seat boarding marker in the schema — trip_pool_participants has decided_at, joined_at,
//   left_at and paid_at, never boarded_at — so nothing on this screen can honestly say "you".
//   Until a boarding flag exists, the state gets ride-shaped words.
//
// These are source guards plus a unit check of the helper itself, the convention in this folder
// (see poolingJourney.test.ts). Screens are read with comments stripped so a guard can only pass
// on rendered code — the copy is exactly the kind of string an explanatory comment also contains.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { poolStateLabel } from '../poolingWire.ts';
import type { PoolState } from '../../types/pooling.ts';

const here = fileURLToPath(import.meta.url).slice(0, fileURLToPath(import.meta.url).lastIndexOf('/'));
const appRoot = join(here, '..', '..', '..', '..', '..');

/** The file's code, comment lines removed, so no guard below can match an explanation of itself. */
function strip(abs: string): string {
  return readFileSync(abs, 'utf8')
    .split('\n')
    .map((l) => l.trimStart())
    .filter((l) => !l.startsWith('//') && !l.startsWith('*') && !l.startsWith('/*'))
    .join('\n');
}

function code(rel: string): string {
  return strip(join(appRoot, rel));
}

/** Every screen under app/mobility, as repo-relative paths. */
function screens(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...screens(abs));
    else if (entry.name.endsWith('.tsx')) out.push(relative(appRoot, abs));
  }
  return out.sort();
}

const DRIVER = 'app/mobility/driver/pool/[id].tsx';
const SEAT = 'app/mobility/ride-share/seat/[tripId].tsx';
const API = 'src/features/mobility/api/pooling.api.ts';

const ALL: PoolState[] = ['OPEN', 'CONFIRMED', 'IN_TRIP', 'SETTLED', 'CANCELLED'];

test('every pool state has words, and none of them is the enum', () => {
  const seen = new Set<string>();
  for (const s of ALL) {
    const label = poolStateLabel(s);
    assert.ok(label.length > 0, `${s} must be labelled, not blank`);
    assert.notEqual(label, s, `${s} echoed the wire value`);
    assert.notEqual(label, s.toLowerCase(), `${s} was lowercased rather than translated`);
    assert.doesNotMatch(label, /_/, `${s} produced "${label}", which still carries a slug`);
    seen.add(label);
  }
  assert.equal(seen.size, ALL.length, 'two states share a label, so the header cannot tell them apart');
});

test('an unknown state says something plain instead of leaking the token', () => {
  // A server that grows a sixth state must not turn the driver header into a constant.
  const label = poolStateLabel('RESCHEDULED_BY_SOMEONE_ELSE');
  assert.ok(label.length > 0);
  assert.doesNotMatch(label, /RESCHEDULED/);
  assert.doesNotMatch(label, /_/);
});

test('IN_TRIP describes the ride, never the reader’s body', () => {
  // The server has no per-seat boarding flag, so "you are aboard" is a claim this screen cannot
  // check for the commuter whose pickup has not happened yet.
  const label = poolStateLabel('IN_TRIP');
  assert.match(label, /ride|road/i, `IN_TRIP should name the ride, got "${label}"`);
  assert.doesNotMatch(label, /\byou\b/i, `IN_TRIP spoke about the reader: "${label}"`);
});

test('the driver header no longer prints a raw enum', () => {
  const driver = code(DRIVER);
  assert.doesNotMatch(driver, /pool\.state\.toLowerCase\(\)/, 'the header still renders the wire value');
  assert.match(driver, /poolStateLabel\(pool\.state\)/, 'the header should render the shared label');
  // The screens' one import path for this feature is the api module (pooling.api.ts:73-76).
  assert.match(code(API), /poolStateLabel,/, 'poolStateLabel must stay re-exported for the screens');
});

test('the seat screen’s IN_TRIP copy stops claiming the commuter is aboard', () => {
  const seat = code(SEAT);
  const from = seat.indexOf('IN_TRIP: {');
  const to = seat.indexOf('SETTLED: {');
  assert.ok(from >= 0, 'the seat screen no longer has an IN_TRIP block to inspect');
  assert.ok(to > from, 'the seat screen no longer has a SETTLED block after IN_TRIP');
  const block = seat.slice(from, to);
  assert.doesNotMatch(block, /you are on board/i,
    'IN_TRIP fires on the first handover, so a later pickup would be lied to');
  assert.match(block, /PIN/, 'a commuter still at the kerb needs to know what the code is for');
});

test('no mobility screen prints a wire state token anywhere', () => {
  // Rank 13's copy bug was never confined to one Text: once the backend could reach IN_TRIP, every
  // `x.state.toLowerCase()` in the feature started saying "in_trip" to a person. The census is the
  // guard, so a new screen cannot reintroduce the leak without failing here.
  const leaks = screens(join(appRoot, 'app/mobility')).filter((rel) =>
    /\.state\.toLowerCase\(\)/.test(code(rel)),
  );
  assert.deepEqual(leaks, [], `these screens render a raw pool state: ${leaks.join(', ')}`);
});
