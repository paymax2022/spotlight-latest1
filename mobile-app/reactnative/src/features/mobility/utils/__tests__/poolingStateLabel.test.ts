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
import {
  poolStateLabel,
  poolInviteLabel,
  poolSeatNote,
  poolRideMovedWords,
  poolJoinBlocker,
  isPoolJoinable,
} from '../poolingWire.ts';
import type { PoolState } from '../../types/pooling.ts';

const here = fileURLToPath(import.meta.url).slice(0, fileURLToPath(import.meta.url).lastIndexOf('/'));
const appRoot = join(here, '..', '..', '..', '..', '..');

/**
 * The file's code, comments removed, so no guard below can match an explanation of itself.
 *
 * Both shapes matter. `//` lines and block-comment bodies are dropped line-wise, and a JSX comment
 * span is dropped whole — that form is how commentary sits inside a return, and a screen that no
 * longer prints an enum but keeps a comment that once described it would otherwise still trip (or,
 * worse, still satisfy) a census written over rendered code.
 */
function strip(abs: string): string {
  return readFileSync(abs, 'utf8')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, ' ')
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
const SHARE = 'app/mobility/trip/[id]/share.tsx';
const FEED = 'app/mobility/ride-share/index.tsx';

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

const LEAK_FORMS: Array<[RegExp, string]> = [
  [/\.state\.toLowerCase\(\)/, 'lowercases the enum into a sentence'],
  [/\$\{[\w.]+\.(state|status)\}/, 'interpolates the enum straight into a sentence'],
  [/<Text[^>]*>\s*\{[\w.]+\.(state|status)\}\s*<\/Text>/, 'renders the enum as the whole text node'],
];

test('no mobility screen prints a wire state token anywhere', () => {
  // Rank 13's copy bug was never confined to one Text: once the backend could reach IN_TRIP, every
  // `x.state.toLowerCase()` in the feature started saying "in_trip" to a person. The census is the
  // guard, so a new screen cannot reintroduce the leak without failing here.
  //
  // `toLowerCase()` was only the first form the bug took. `{p.state}` on the host's share screen and
  // `{i.status}` in its invite roster were the same defect with no method call in it, so the census
  // now names the family: any bare wire enum reaching a Text.
  const leaks = screens(join(appRoot, 'app/mobility')).flatMap((rel) => {
    const src = code(rel);
    return LEAK_FORMS.filter(([re]) => re.test(src)).map(([, why]) => `${rel} — ${why}`);
  });
  assert.deepEqual(leaks, [], `these screens render a raw wire state:\n  ${leaks.join('\n  ')}`);
});

// ─── the rest of the feature's vocabulary, same rule ─────────────────────────
// rank 13 is not only about `trip_pools.state`. Every wire enum this feature ships has the same
// failure mode: the schema's word becomes the person's word. `trip_pool_invites.status`
// (PENDING / ACCEPTED / REVOKED / EXPIRED, migration 20273000000000:188-189) was printed raw on the
// host's share screen, where "PENDING" and "EXPIRED" are two facts that need two different next
// actions from the person who has to decide whether to send another link.
const INVITE_STATUSES = ['PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED'];

test('every invitation status has words, they are not the enum, and no two share a sentence', () => {
  const seen = new Set<string>();
  for (const st of INVITE_STATUSES) {
    const label = poolInviteLabel(st);
    assert.notEqual(label, st, `${st} echoed the wire value`);
    assert.notEqual(label, st.toLowerCase(), `${st} was lowercased rather than translated`);
    assert.doesNotMatch(label, /_/, `${st} produced "${label}", which still carries a slug`);
    assert.ok(label.length > 0);
    seen.add(label);
  }
  assert.equal(seen.size, INVITE_STATUSES.length, 'two invite statuses read identically to the host');
});

test('an invitation status says who did the thing', () => {
  // REVOKED is the host's own action ("You withdrew it"); EXPIRED is nobody's. Conflating them makes
  // a host hunt for a bug in their own app, and the share screen is where they decide to re-send.
  assert.match(poolInviteLabel('REVOKED'), /you/i, 'a revoked invite reads as if it happened to them');
  assert.doesNotMatch(poolInviteLabel('EXPIRED'), /\byou\b/i, 'an expired invite blames the host for the clock');
  assert.match(poolInviteLabel('ACCEPTED'), /seat|used/i, 'the host needs to know the link was spent');
});

test('an unknown invitation status, a blank one and none at all all still read as prose', () => {
  for (const st of ['RESENT_BY_SOMEONE_ELSE', '', null, undefined]) {
    const label = poolInviteLabel(st);
    assert.ok(label.length > 0, `${String(st)} produced nothing`);
    assert.doesNotMatch(label, /RESENT|_/);
  }
});

test('the host screen no longer prints a raw invite status or a raw pool state', () => {
  const share = code(SHARE);
  assert.match(share, /\{poolInviteLabel\(i\.status\)\}/, 'the roster still renders trip_pool_invites.status as-is');
  assert.match(share, /<Stat label="Status" value=\{poolStateLabel\(p\.state\)\} \/>/, 'the header still renders the pool state as-is');
  assert.match(code(API), /poolInviteLabel,/, 'poolInviteLabel must stay re-exported for the screens');
});

// "Leave this shared ride" on the host's own screen was the seat screen's bug in a different costume.
// WithdrawFromPool refuses a primary in EVERY state — the role check at pooling_service.go:3421-3423
// ("you opened this pool — close it instead of withdrawing") sits behind a state guard at :3418 that
// already only admits OPEN and CONFIRMED, so both halves of the pool's life answer 409. The button
// could never succeed; it could only cost a confirmation sheet and a refusal.
test('the host screen offers no withdrawal it cannot complete', () => {
  const share = code(SHARE);
  assert.doesNotMatch(share, /useWithdrawPool/, 'the share screen still wires a withdrawal mutation');
  assert.doesNotMatch(share, /Leave this shared ride/, 'the share screen still renders the always-refused button');
  // The organiser's real exit is close, and it is still there.
  assert.match(share, /useClosePool/, 'removing the dead action also removed the live one');
});

test('a seat note never claims a confirmed seat on a dead ride, and never prints the enum', () => {
  // The card used to branch on `stateLabel(pool.state) === 'Open to joins'` — a translated string —
  // so rewording a chip changed behaviour, and its default sentence was "Your seat is confirmed",
  // which is the one thing a commuter must not read about a ride that was called off.
  for (const st of ALL) {
    const note = poolSeatNote(st, 'APPROVED');
    assert.doesNotMatch(note, /\bOPEN|CONFIRMED|IN_TRIP|SETTLED|CANCELLED\b/, `${st} leaked a token: ${note}`);
    assert.doesNotMatch(note, /_/, `${st} leaked a slug: ${note}`);
    assert.ok(note.length > 0);
    if (st === 'CANCELLED' || st === 'SETTLED') {
      assert.doesNotMatch(note, /confirmed/i, `${st} still tells the reader their seat stands: ${note}`);
    }
  }
  assert.match(poolSeatNote('CANCELLED', 'APPROVED'), /cancel/i, 'a cancelled ride does not say so');
  assert.match(poolSeatNote(undefined, 'PENDING'), /approve/i, 'an unanswered request is not the same as a seat');
  // A PENDING seat outranks the pool's state: the host has not answered yet whatever the ride did.
  assert.equal(poolSeatNote('SETTLED', 'PENDING'), poolSeatNote('OPEN', 'PENDING'));
});

test('the feed card reads its sentence from the state, not from a label', () => {
  const feed = code(FEED);
  assert.doesNotMatch(feed, /stateLabel\(pool\.state\) ===/, 'behaviour still branches on a translated chip');
  assert.doesNotMatch(feed, /const STATE_LABEL: Record<PoolState/, 'the feed keeps a second pool vocabulary');
  assert.match(feed, /poolSeatNote\(pool\.state, state\)/, 'the card does not use the shared seat sentence');
  assert.match(feed, /\{poolStateLabel\(pool\.state\)\}/, 'the chip does not use the shared label');
});

test('the moved-ride sentence is one map, not a per-screen copy', () => {
  // Four surfaces had four private copies (app invite, web landing, driver card, feed); the same pool
  // could read as "under way" here and "confirmed" there.
  for (const st of ALL) {
    const words = poolRideMovedWords(st);
    assert.doesNotMatch(words, /\bOPEN|CONFIRMED|IN_TRIP|SETTLED|CANCELLED\b/, `${st} leaked the token: ${words}`);
    assert.doesNotMatch(words, /_/, `${st} leaked a slug: ${words}`);
    assert.ok(words.length > 0);
  }
  assert.notEqual(poolRideMovedWords('IN_TRIP'), poolRideMovedWords('CANCELLED'));
  assert.match(poolRideMovedWords('RESCHEDULED_BY_SOMEONE_ELSE'), /ride/i, 'an unknown state stopped being about the ride');
  assert.doesNotMatch(poolRideMovedWords('RESCHEDULED_BY_SOMEONE_ELSE'), /RESCHEDULED/);
});

// ─── the join predicate, which is what the CTA and the refusal are made of ───
// `joinable()` in Go asks four things (pooling_service.go:263-276): the pool is OPEN, a seat is
// offered, the DRIVER has consented, and the join window is still open. The client checked the first
// two, so an invitation could arm "Continue to this ride" that the join then refused with a sentence
// about a driver or a clock the reader had no way to see.
function pool(over: Record<string, unknown>): any {
  return {
    state: 'OPEN',
    maxSeatsOffered: 2,
    driverConsentedAt: '2026-12-25T09:00:00Z',
    joinDeadlineAt: '2099-01-01T00:00:00Z',
    ...over,
  };
}

const NOW = Date.parse('2026-12-25T10:00:00Z');

test('the join predicate matches the server\'s four conditions, and says which one refused', () => {
  assert.equal(poolJoinBlocker(pool({}), NOW), null);
  assert.equal(isPoolJoinable(pool({}), NOW), true);
  assert.equal(poolJoinBlocker(pool({ state: 'CONFIRMED' }), NOW), 'moved');
  assert.equal(poolJoinBlocker(pool({ state: 'CANCELLED' }), NOW), 'moved');
  assert.equal(poolJoinBlocker(pool({ maxSeatsOffered: 0 }), NOW), 'full');
  assert.equal(poolJoinBlocker(pool({ driverConsentedAt: null }), NOW), 'driver');
  assert.equal(poolJoinBlocker(pool({ joinDeadlineAt: '2026-12-25T09:59:59Z' }), NOW), 'window');
  for (const bad of ['CONFIRMED', 'IN_TRIP', 'SETTLED', 'CANCELLED']) {
    assert.equal(isPoolJoinable(pool({ state: bad }), NOW), false, `${bad} was joinable here and refused by the rail`);
  }
});

test('the predicate tests the conditions in the server\'s order, so the sentence matches the refusal', () => {
  // A cancelled, full, unconsented, expired pool is a CANCELLED pool first: the join rail answers
  // with its state check, and "every seat is taken" would send a reader to wait for a cancellation
  // that has already happened and will never reopen anything.
  const everything = pool({
    state: 'CANCELLED',
    maxSeatsOffered: 0,
    driverConsentedAt: null,
    joinDeadlineAt: '2020-01-01T00:00:00Z',
  });
  assert.equal(poolJoinBlocker(everything, NOW), 'moved');
  const fullAndExpired = pool({ maxSeatsOffered: 0, joinDeadlineAt: '2020-01-01T00:00:00Z' });
  assert.equal(poolJoinBlocker(fullAndExpired, NOW), 'full');
});

test('a field the payload never carried is not read as a refusal', () => {
  // PoolView sends driverConsentedAt without omitempty (pooling_service.go:900), so a real "the driver
  // has not agreed" is `null`. A projection that omits the key — the narrower feed row, the mock
  // fixtures poolingTrace.test.ts builds — must not lose its call to action to a field it was never
  // given. Known-and-absent refuses; unknown does not.
  assert.equal(poolJoinBlocker({ state: 'OPEN', maxSeatsOffered: 1 }, NOW), null);
  assert.equal(poolJoinBlocker({ state: 'OPEN', maxSeatsOffered: 1, driverConsentedAt: null }, NOW), 'driver');
  assert.equal(poolJoinBlocker({ state: 'OPEN', maxSeatsOffered: 1, joinDeadlineAt: null }, NOW), null);
  assert.equal(isPoolJoinable(null, NOW), false, 'no pool is not a joinable pool');
  assert.equal(isPoolJoinable(undefined, NOW), false);
});

test('an unparseable deadline does not silently close a ride', () => {
  assert.equal(poolJoinBlocker(pool({ joinDeadlineAt: 'tomorrow-ish' }), NOW), null);
});

// The leave affordance is rank 13's other half. Making the seat screen SAY IN_TRIP in words was
// half of it; the screen also had a live "Leave this ride" in that state, because until the
// handover rail wrote IN_TRIP the only states a commuter could meet were the ones the button was
// already disabled for. A pool moves to IN_TRIP on the first verified handover, and
// WithdrawFromPool refuses anything outside OPEN and CONFIRMED ("a ride already on the road cannot
// be unpooled", pooling_service.go:3418-3419 — the same 409 the local mock returns at
// pooling.mock.ts:387). So a commuter in a moving car armed a withdrawal, tapped twice, and got a
// refusal. The rule lives in the server; what is pinned here is that the screen never offers an
// action the server cannot honour, and explains itself where it withholds one.
test('the seat screen offers a withdrawal only from the states that accept one', () => {
  const seat = code(SEAT);
  const listed = seat.match(/const LEAVE_STATES: PoolState\[\] = \[([^\]]*)\]/);
  assert.ok(listed, 'the seat screen no longer names the states a seat may be given up from');
  const states = listed[1]
    .split(',')
    .map((x) => x.trim().replace(/['"]/g, ''))
    .filter(Boolean);
  assert.deepEqual(
    [...states].sort(),
    ['CONFIRMED', 'OPEN'],
    `the app offers "leave" for ${states.join('/')}, but the server only withdraws from OPEN and CONFIRMED`,
  );
  for (const s of states) {
    assert.ok(ALL.includes(s as PoolState), `LEAVE_STATES lists ${s}, which is not a pool state`);
  }

  // The button must be withheld, not merely greyed: `disabled` was the old shape, and a dimmed
  // control that never says why is the same dead end with better manners.
  assert.doesNotMatch(
    seat,
    /<PrimaryButton[^>]*label=\{leaveArmed[^}]*\}[^>]*disabled=\{pool\.state/,
    'the leave button is disabled by state instead of being withheld with an explanation',
  );

  const from = seat.indexOf('const NO_LEAVE_COPY');
  const to = seat.indexOf('export default function RideShareSeatScreen');
  assert.ok(from >= 0 && to > from, 'the seat screen has no per-state reason for withholding the action');
  const notes = seat.slice(from, to);
  for (const s of ['IN_TRIP', 'SETTLED', 'CANCELLED']) {
    assert.ok(notes.includes(`${s}:`), `${s} withholds the action with no sentence to read`);
  }
  // The sentences only — the object's KEYS are the wire tokens by design, so a guard over the whole
  // block would fail on the spelling the code needs.
  const inTrip = noteFor(notes, 'IN_TRIP');
  for (const token of ['OPEN', 'CONFIRMED', 'IN_TRIP', 'SETTLED', 'CANCELLED']) {
    assert.ok(!inTrip.includes(token), `the IN_TRIP note prints the wire token ${token}: ${inTrip}`);
  }
  assert.doesNotMatch(inTrip, /\byou\b/i, `the pool moves on the FIRST handover, so a later pickup may still be at the kerb: ${inTrip}`);
  assert.match(inTrip, /ride|road/i, `IN_TRIP should name the ride, as the state label does: ${inTrip}`);
  assert.match(inTrip, /driver|support/i, `a commuter who cannot leave needs somewhere to go: ${inTrip}`);
  for (const s of ['SETTLED', 'CANCELLED']) {
    assert.ok(noteFor(notes, s).length > 0, `${s} has an empty note`);
  }
});

/** The string a NO_LEAVE_COPY line renders, quotes removed. */
function noteFor(src: string, state: string): string {
  const line = src.split('\n').find((l) => l.trim().startsWith(`${state}:`));
  assert.ok(line, `${state} has no note line to read`);
  const parts = Array.from(line.slice(line.indexOf(':') + 1).matchAll(/'([^']*)'|"([^"]*)"/g)).map((m) => m[1] ?? m[2]);
  assert.ok(parts.length, `${state}'s note is not a plain sentence: ${line.trim()}`);
  return parts.join(' ');
}
