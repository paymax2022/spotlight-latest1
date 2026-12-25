// Behaviour: every leg of the shared-ride journey is REACHABLE from the previous one, by tap.
// Run with npm run test:mobility
//
// Why this file exists. The module passed its unit tests while three of its journeys were dead in
// the shipped app: a commuter who joined was `router.replace`d onto `/mobility/trip/[id]` (the
// ORGANISER's screen — `GetTrip` answers 403 to a joiner, mobility_service.go:530-540), so the
// handover code they had just been issued was never rendered; `/mobility/trip/[id]/share` existed
// with no navigation entry anywhere, so no rider could ever opt a trip into sharing; and the seat
// had no recovery read, so an approved commuter could not find their own ride again after a
// restart. None of that is a logic bug in a mapper, so no mapper test could see it.
//
// These are source guards — the convention in this folder. They pin the wiring (a route registered,
// a path navigated to, a read called), not a render. Checked as literal substrings of the code with
// comments stripped, for the reason given in poolingPrivacy.test.ts: a regular expression here
// matches prose in an explanatory comment, and a guard that passes on prose tells you nothing when
// the wiring is later removed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url).slice(0, fileURLToPath(import.meta.url).lastIndexOf('/'));
const appRoot = join(here, '..', '..', '..', '..', '..');
const file = (rel: string) => readFileSync(join(appRoot, rel), 'utf8');

/** The file's code, with comment lines removed so a guard can never match an explanation of itself. */
function code(rel: string): string {
  return file(rel)
    .split('\n')
    .map((l) => l.trimStart())
    .filter((l) => !l.startsWith('//') && !l.startsWith('*') && !l.startsWith('/*'))
    .join('\n');
}

const OFFER = 'app/mobility/ride-share/[offerId].tsx';
const FEED = 'app/mobility/ride-share/index.tsx';
const SEAT = 'app/mobility/ride-share/seat/[tripId].tsx';
const TRIP = 'app/mobility/trip/[id].tsx';
const SHARE = 'app/mobility/trip/[id]/share.tsx';
const LAYOUT = 'app/mobility/_layout.tsx';
const API = 'src/features/mobility/api/pooling.api.ts';
const HOOKS = 'src/features/mobility/hooks/usePooling.ts';
const MOCK = 'src/features/mobility/mocks/pooling.mock.ts';
const WIRE = 'src/features/mobility/utils/poolingWire.ts';

// ─── Leg 1 · the organiser ────────────────────────────────────────────────────

test('B1: the organiser screen has an in-app door from the live trip', () => {
  const c = code(TRIP);
  assert.ok(c.includes('/mobility/trip/${id}/share'), 'the trip screen must navigate to the share screen');
  assert.ok(c.includes('testID="pooling-share-entry"'), 'the door is a named affordance, not incidental prose');
  assert.ok(c.includes('POOLING_ENABLED'), 'the door does not exist while the client mirror is off');
  // A card-direct trip is refused by consent (D-14), so the door must not appear for it.
  assert.ok(c.includes('cardDirectFunded('), 'a Paystack-funded trip cannot be pooled — hide the door');
  // The screen itself must still guard its own flag; a door is not an authorisation.
  assert.ok(code(SHARE).includes('if (!POOLING_ENABLED)'), 'the share screen guards the mirror itself');
});

test('the payment rail on a live trip is never mislabelled', () => {
  const c = code(TRIP);
  // "paystack" is a real value of the TEXT column (service.go:1118) and is absent from the client
  // union; the old ternary fell through to "Cash" for it.
  assert.ok(c.includes('paystack'), 'the card-direct spelling has a label of its own');
  assert.ok(!/paymentMethod === 'card' \? 'Card' : 'Cash'/.test(file(TRIP)), 'the old two-way ternary is gone');
});

// ─── Leg 2 · joining, and where a joiner lands ────────────────────────────────

test('B2: a successful join lands on the seat screen, never on the organiser trip screen', () => {
  const c = code(OFFER);
  assert.ok(c.includes("'/mobility/ride-share/seat/[tripId]'"), 'the join success handler routes to the seat');
  assert.ok(c.includes('tripId: res.pool.tripId'), 'and names the trip whose seat it is');
  // The participant id is what lets the seat screen find this rider's own row for their share.
  assert.ok(c.includes('seatId: res.participant.id'), 'it carries the server-issued seat id');
  assert.ok(
    !c.includes("'/mobility/trip/[id]'") && !c.includes('/mobility/trip/${'),
    'a joiner has no authorisation on the organiser trip screen (403) — never route there',
  );
});

test('the seat route is registered and resolves to a real screen', () => {
  assert.ok(existsSync(join(appRoot, 'app', 'mobility', 'ride-share', 'seat', '[tripId].tsx')), 'the seat file exists');
  assert.ok(
    code(LAYOUT).includes('name="ride-share/seat/[tripId]"'),
    'expo-router only navigates to a declared Stack.Screen — the reroute target must be registered',
  );
});

test('the seat screen shows the handover code under its own name', () => {
  const c = code(SEAT);
  assert.ok(c.includes('usePoolSeat('), 'it reads the seat-scoped pooling read, which is where the PIN lives');
  assert.ok(c.includes('TripPinDisplay'), 'it renders the code');
  assert.ok(c.includes('pin={handoverPin}'), 'from the self-scoped envelope field, not off a roster row');
  assert.ok(c.includes('label="Your handover PIN"'), 'and not under the solo trip PIN label');
});

test('a commuter amount only ever comes from a server-issued seat id', () => {
  assert.ok(
    code(WIRE).includes('export function myPoolRow(') && code(WIRE).includes('r.id === seatId'),
    'the own-row lookup is keyed on the id the server gave this caller',
  );
  const c = code(SEAT);
  assert.ok(c.includes('myPoolRow(pool, params.seatId)'), 'the seat screen uses it');
  // Positional money is the failure mode: joinerDueKobo is an ORDERED ARRAY, so index 0 is whoever
  // was approved first, not the viewer.
  assert.ok(!c.includes('joinerDueKobo['), 'the seat screen must not read a share by position');
  assert.ok(!c.includes('participants[0]'), 'nor by index into the roster');
  assert.ok(!c.includes('riderId'), 'nor by the stripped identity field');
});

test('the seat copy names the rail that actually holds the money', () => {
  const c = code(SEAT);
  // D-16: on a cash pool the platform reserve is taken against the DRIVER, so "your share is held"
  // was a promise about money the passenger never committed.
  assert.ok(c.includes('paysCash'), 'the screen branches on the rail');
  assert.ok(c.includes('You pay your share to the driver at the end of the ride'), 'and says so in cash terms');
});

// ─── Leg 3 · coming back for the code ─────────────────────────────────────────

test('a seat survives an app restart: the recovery read is wired end to end', () => {
  assert.ok(code(API).includes('/mobility/pools/mine'), 'the api module calls the contract route');
  const h = code(HOOKS);
  assert.ok(h.includes('export function useMyPoolSeats('), 'a hook owns it');
  assert.ok(h.includes("K('seats')"), 'with its own query key');
  const f = code(FEED);
  assert.ok(f.includes('useMyPoolSeats()'), 'the feed renders the caller’s own seats');
  assert.ok(f.includes('role === '), 'and routes a host differently from a passenger');
});

test('the recovery read carries no roster and no credential, on either side', () => {
  // The server projects it that way (poolView(nil) has neither quote nor participants); the mock must
  // not teach a screen to expect them, or the screen breaks against the real route.
  const m = code(MOCK);
  const fn = m.slice(m.indexOf('export function mockMySeats('));
  const body = fn.slice(0, fn.indexOf('\n}\n') + 1);
  assert.ok(body.includes('participants: _roster'), 'the mock drops the roster');
  assert.ok(body.includes('quote: _quote'), 'and the quote');
  assert.ok(!body.includes('handoverPin'), 'and never a PIN');
  // Same rule on the screen: the feed lists seats, it does not disclose their codes.
  assert.ok(!code(FEED).includes('handoverPin'), 'the feed never holds a handover code');
});

// ─── Leg 4 · the driver deciding ──────────────────────────────────────────────

const DRIVE = 'app/mobility/driver/pool/[id].tsx';

test('the driver is never handed a PIN field for a seat that has no PIN', () => {
  const c = code(DRIVE);
  // D-8: the organiser's participant row is created with no handover PIN at all — her handover IS
  // the trip PIN — and an empty stored value never matches while STILL counting the attempt
  // (pin_attempts.go:32-34, :70-117). Five guesses was a 15-minute cooldown and fifteen a lock
  // until support cleared it, on the seat of the person riding the car.
  assert.ok(c.includes("row.role === 'primary'"), 'the host row is found by its role, not by its position');
  assert.ok(c.includes("'Organiser — uses the trip PIN'"), 'and is labelled with the code that actually boards her');
  assert.ok(
    c.includes("!isHost && row.state === 'APPROVED' && !handed"),
    'no handover entry point opens for the host row — only for an approved commuter',
  );
});

test('a request the server can only refuse is not offered as a button', () => {
  const c = code(DRIVE);
  // DecidePoolRequest answers POOL_STATE_CONFLICT unless the pool is OPEN (pooling_service.go
  // :3096-3098). Approving the last joiner flips it to CONFIRMED with locked totals, so the queue
  // used to keep offering buttons whose every press was a guaranteed error.
  assert.ok(c.includes("const canDecide = pool?.state === 'OPEN'"), 'the screen tracks the server’s own guard');
  assert.ok(c.includes('{canDecide ? ('), 'and renders the Approve/Decline pair behind it');
  assert.ok(c.includes('decide.variables?.participantId === r.id'), 'the tapped row carries the spinner');
  assert.ok(
    c.includes('decide.variables?.participantId !== r.id'),
    'the others go inert instead of queueing a second decision the version guard rejects',
  );
});

test('accepting sharing can be undone from the app', () => {
  const c = code(DRIVE);
  // DriverDeclineSharing accepts OPEN **or CONFIRMED** (pool_driver_service.go:382-384) — it is the
  // supported reversal of an acceptance, and releasing the commission hold is how a rider who is
  // already aboard learns the shared ride is off. The screen only offered decline BEFORE consent,
  // so the one driver who most needed the button had none.
  assert.ok(
    c.includes("(pool.state === 'OPEN' || pool.state === 'CONFIRMED')"),
    'the reversal is offered on exactly the states the route accepts it in',
  );
  assert.ok(c.includes('pool.driverConsentedAt &&'), 'and only once there is something to undo');
  assert.ok(c.includes('label="Stop sharing this ride"'), 'named for what happens, not for the endpoint');
  assert.ok(c.includes('onPress={onDecline}'), 'wired to the documented decline route');
});

test('an expired join window tells the truth about what happens next', () => {
  const c = code(DRIVE);
  // The countdown reaching zero is not the end of the road: accepting re-arms the window
  // (COALESCE fills join_deadline_at when the stored one is already past) because a ride is only
  // approachable once the driver says yes. Both branches have to be said out loud, or "closed"
  // reads as "there is no point pressing Accept".
  assert.ok(c.includes("' — it ran out while you were deciding. Accepting starts a fresh window.'"),
    'before consent: the window is not fatal');
  assert.ok(c.includes("' — the window has closed, so no new rider can ask to join.'"),
    'after consent: the window is genuinely shut');
});

// ─── Cross-cutting ────────────────────────────────────────────────────────────

test('a deep link does not need a version to be joinable', () => {
  const c = code(OFFER);
  // The join CAS tolerates a null version ($2::bigint IS NULL OR state_version = $2), and the seat
  // guard is inside the same UPDATE. Requiring a number here used to leave the button permanently
  // disabled when the feed re-read — at a fixed Lagos coordinate — did not return this pool.
  assert.ok(c.includes('disabled={!stops || preview.isLoading}'), 'the button is gated on the stops, not on a version');
  assert.ok(c.includes('...(typeof version === '), 'the version is sent only when known');
  // Fallback searches are centred on the device, and wide enough to contain the ride being linked to.
  assert.ok(c.includes('useDeviceCoords()'), 'a deep link searches from the rider, not from a fixed city');
  assert.ok(c.includes('radiusM: 20_000'), 'with a window that can actually contain the pool');
});

test('pooling mutations do not reject twice', () => {
  // @tanstack/query-core v5 turns an exception thrown from `onError` into a rejected mutation promise
  // while the call-site onError still receives the original error (mutation.js:201-215). The app has
  // no global handler, so every routine POOL_FULL or PIN_MISMATCH also produced an unhandled
  // rejection — noise that looked like a crash in the dev overlay.
  const h = code(HOOKS);
  assert.ok(!h.includes('throw new Error('), 'no hook throws on a refusal; screens own the copy');
  assert.ok(h.includes('isPoolRefetchError(e)'), 'the hook only refreshes the reads a refusal invalidated');
});
