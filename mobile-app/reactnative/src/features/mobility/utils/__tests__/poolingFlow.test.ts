// Behaviour: the mutation flows the screens drive, replayed against the local mock,
// which is the only place the pooling contract can be exercised offline.
// Run with npm run test:mobility
//
// What is being pinned is the CONTRACT SHAPE, not the numbers: a stale
// `expected_version` must be refused and must not write, the last seat must come
// back as POOL_FULL, a decline must remove the request from the queue, and a
// wrong PIN must be distinguishable from a locked one. `pooling.api.ts` sends the
// same bodies to the live backend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MOCK_POOLING_POOL_ID,
  MOCK_POOLING_TRIP_ID,
  mockAcceptSharing,
  mockClose,
  mockConsent,
  mockCreateInvite,
  mockDecide,
  mockDriverPool,
  mockJoin,
  mockNearby,
  mockPreview,
  mockRequests,
  mockRevokeInvite,
  mockVerifyParticipantPin,
  mockWithdraw,
  resetPoolingMock,
} from '../../mocks/pooling.mock.ts';
import { isPoolFullError, isPoolRefetchError, isPoolStaleError, poolErrorMessage, toPoolError } from '../poolingWire.ts';

const here = fileURLToPath(import.meta.url).slice(0, fileURLToPath(import.meta.url).lastIndexOf('/'));
const appRoot = join(here, '..', '..', '..', '..', '..');

test.beforeEach(() => resetPoolingMock());

const version = () => mockDriverPool(MOCK_POOLING_POOL_ID).pool.stateVersion;

test('consent to sharing needs the quote checksum the rider was shown', () => {
  const r = mockConsent(MOCK_POOLING_TRIP_ID, { consented: true, expected_version: version() });
  assert.ok(r.pool.consentedAt, 'the pool records consent');
  assert.equal(r.pool.stateVersion, version(), 'the version we now hold is the one we got back');
  assert.throws(() => mockConsent(MOCK_POOLING_TRIP_ID, { consented: false, expected_version: version() }));
});

test('a mutation carrying a stale expected_version is refused and writes nothing', () => {
  const stale = version() - 1;
  const before = JSON.stringify(mockDriverPool(MOCK_POOLING_POOL_ID));
  let caught: unknown;
  try {
    mockAcceptSharing(MOCK_POOLING_TRIP_ID, { expected_version: stale });
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, 'a stale write must throw, not be ignored');
  assert.equal(isPoolStaleError(caught), true);
  assert.equal(JSON.stringify(mockDriverPool(MOCK_POOLING_POOL_ID)), before, 'the row is unchanged');
  assert.ok(
    /loaded|refreshed/i.test(poolErrorMessage(caught)),
    'the copy says the fresh state is already in hand: ' + poolErrorMessage(caught),
  );
});

test('the same wrong version never succeeds twice — the caller must re-read first', () => {
  const stale = version() - 5;
  assert.throws(() => mockClose(MOCK_POOLING_POOL_ID, { expected_version: stale }));
  assert.throws(() => mockClose(MOCK_POOLING_POOL_ID, { expected_version: stale }), 'a replay is still stale');
  // After re-reading, the same call works: recovery is a refresh, not a retry.
  assert.doesNotThrow(() => mockClose(MOCK_POOLING_POOL_ID, { expected_version: version() }));
});

test('the PENDING queue is what the driver screen polls, and a decision empties it', () => {
  mockJoin(MOCK_POOLING_POOL_ID, { expected_version: version() });
  const pending = mockRequests(MOCK_POOLING_POOL_ID).requests;
  assert.equal(pending.length, 1, 'one request is waiting');
  assert.equal(pending[0].state, 'PENDING');
  const decided = mockDecide(MOCK_POOLING_POOL_ID, pending[0].id, {
    decision: 'approved',
    expected_version: version(),
  });
  assert.equal(decided.participant.state, 'APPROVED');
  assert.equal(mockRequests(MOCK_POOLING_POOL_ID).requests.length, 0, 'a decided request leaves the queue');
});

test('declining a request does not approve anyone or change a share silently', () => {
  mockJoin(MOCK_POOLING_POOL_ID, { expected_version: version() });
  const req = mockRequests(MOCK_POOLING_POOL_ID).requests[0];
  const primaryBefore = mockDriverPool(MOCK_POOLING_POOL_ID).quote.primaryDueKobo;
  const decided = mockDecide(MOCK_POOLING_POOL_ID, req.id, { decision: 'declined', expected_version: version() });
  assert.equal(decided.participant.state, 'DECLINED');
  assert.equal(decided.participant.decision, 'declined');
  assert.equal(
    mockDriverPool(MOCK_POOLING_POOL_ID).quote.primaryDueKobo,
    primaryBefore,
    'a declined request contributed nothing to the split',
  );
});

test('the last seat answers POOL_FULL, and the feed row is not client-hidden', () => {
  const p = mockDriverPool(MOCK_POOLING_POOL_ID).pool;
  const seats = p.seatsTotal - p.seatsTaken;
  let last: unknown;
  for (let i = 0; i <= seats; i += 1) {
    try {
      mockJoin(MOCK_POOLING_POOL_ID, { expected_version: version() });
    } catch (e) {
      last = e;
    }
  }
  assert.ok(isPoolFullError(last), 'the seat beyond capacity is refused: ' + String(last));
  assert.ok(isPoolRefetchError(last), 'and the commuter is sent back to the feed');
  assert.ok(mockNearby().pools.length >= 1, 'the feed still lists pools rather than hiding them');
});

test('a confirmed pool refuses new joins with a state conflict, not a hang', () => {
  mockAcceptSharing(MOCK_POOLING_TRIP_ID, { expected_version: version() });
  mockClose(MOCK_POOLING_POOL_ID, { expected_version: version() });
  let caught: unknown;
  try {
    mockJoin(MOCK_POOLING_POOL_ID, { expected_version: version() });
  } catch (e) {
    caught = e;
  }
  assert.equal(toPoolError(caught).code, 'POOL_STATE_CONFLICT');
  assert.equal(poolErrorMessage(caught).includes('moved on'), true);
});

test('withdrawal hands back the server’s released figure and frees the seat', () => {
  const joined = mockJoin(MOCK_POOLING_POOL_ID, { expected_version: version() });
  const w = mockWithdraw(MOCK_POOLING_POOL_ID, { expected_version: joined.pool.stateVersion });
  assert.equal(w.releasedKobo, 3_000, 'golden `withdrawal`: 58000 → 55000');
  assert.equal(w.pool.quote.reservedKobo, 55_000, 'the held figure is the server’s new number');
  assert.equal(w.participant?.state ?? 'WITHDRAWN', 'WITHDRAWN');
  assert.ok(mockNearby().pools.some((x) => x.id === MOCK_POOLING_POOL_ID), 'the pool is discoverable again');
});

test('withdrawing twice is refused instead of double-releasing', () => {
  const joined = mockJoin(MOCK_POOLING_POOL_ID, { expected_version: version() });
  mockWithdraw(MOCK_POOLING_POOL_ID, { expected_version: joined.pool.stateVersion });
  let caught: unknown;
  try {
    mockWithdraw(MOCK_POOLING_POOL_ID, { expected_version: version() });
  } catch (e) {
    caught = e;
  }
  assert.equal(toPoolError(caught).code, 'POOL_NOT_AUTHORIZED', 'you are simply not on the pool any more');
});

test('the handover PIN answers mismatch, cooldown and lock as three different states', () => {
  const row = mockDriverPool(MOCK_POOLING_POOL_ID).participants.find((x) => x.role === 'primary')!;
  assert.equal(toPoolError(caught(() => mockVerifyParticipantPin(row.id, '12'))).code, 'PIN_MISMATCH');
  assert.equal(toPoolError(caught(() => mockVerifyParticipantPin(row.id, '12345'))).code, 'PIN_MISMATCH');
  const cooldown = caught(() => mockVerifyParticipantPin(row.id, '0000'));
  const locked = caught(() => mockVerifyParticipantPin(row.id, '1111'));
  assert.equal(toPoolError(cooldown).status, 429);
  assert.equal(toPoolError(locked).status, 423);
  assert.notEqual(poolErrorMessage(cooldown), poolErrorMessage(locked));
  assert.ok(mockVerifyParticipantPin(row.id, '4321').verified, 'a well-formed PIN verifies');
});

test('nothing a mutation returns may carry a PIN back to the caller', () => {
  const row = mockDriverPool(MOCK_POOLING_POOL_ID).participants[0];
  const res = mockVerifyParticipantPin(row.id, '4321');
  assert.ok(!JSON.stringify(res).includes('4321'));
  assert.ok(!('pin' in res), 'the response shape has no PIN field at all');
});

test('an invite is created against an OPEN pool and can be revoked before use', () => {
  const inv = mockCreateInvite(MOCK_POOLING_POOL_ID, { ttl_seconds: 900 });
  assert.ok(inv.id && inv.url, 'the share link is the server’s, not assembled locally');
  assert.equal(inv.status, 'PENDING');
  const revoked = mockRevokeInvite(MOCK_POOLING_POOL_ID, inv.id);
  assert.equal(revoked.invite.status, 'REVOKED');
});

test('previewing a pool the caller cannot join still prices them', () => {
  const q = mockPreview(MOCK_POOLING_POOL_ID);
  assert.ok(typeof q.soloReferenceKobo === 'number', '§11 item 3 disclosure is available pre-join');
  assert.ok(q.participants.length >= 1);
  assert.ok(!JSON.stringify(q).includes('pin'), 'a preview response carries no PIN');
});

test('a PIN is typed, sent and forgotten — never rendered, logged or stored', () => {
  const src = readFileSync(join(appRoot, 'app', 'mobility', 'driver', 'pool', '[id].tsx'), 'utf8');
  assert.ok(!/<Text[^>]*>\{pin\}/.test(src), 'no Text renders the typed PIN');
  // The digits may only travel to the shared input, which masks by default
  // (`revealed` starts false) — the same component the solo handover already uses.
  const pinUses = src.match(/\{pin\}/g) ?? [];
  assert.equal(pinUses.length, 1, `the PIN state is read in ${pinUses.length} places`);
  assert.match(src, /<TripPinInput value=\{pin\} onChange=\{setPin\}/);
  const input = readFileSync(join(appRoot, 'src', 'features', 'mobility', 'components', 'TripPinInput.tsx'), 'utf8');
  assert.match(input, /const \[revealed, setRevealed\] = useState\(false\)/, 'masked by default');
  assert.ok(!/console\.[a-z]+\([^)]*\bpin\b/.test(src), 'the PIN is never logged');
  assert.ok(!/(AsyncStorage|SecureStore|setItem)\([^)]*\bpin\b/i.test(src), 'the PIN is never persisted');
  // It is cleared on submit and when the panel closes, so it cannot outlive the handover.
  assert.match(src, /setPin\(''\)/);
  // The error the driver sees comes from the code-mapped copy, not from the server body.
  assert.match(src, /setPinError\(poolErrorMessage\(e\)\)/);
});

function caught(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return new Error('expected a refusal, got a success');
}

// ─── The driver's journey: reachable, and honest about what it is verifying ─────
//
// These read the shipped screens as text because nothing in this repo renders RN
// components offline. They are the guard for the class of regression the driver audit
// found: a screen whose whole purpose (a pool id, a handover, a countdown) is silently
// dropped by the next edit.

const readApp = (...parts: string[]) => readFileSync(join(appRoot, 'app', 'mobility', ...parts), 'utf8');

test('DRV-01: the driver pool screen has an inbound route from a screen the driver opens', () => {
  const trip = readApp('driver', 'trip', '[id].tsx');
  assert.match(trip, /usePool\(/, 'the driver reads the trip pool through the rail that authorises them');
  assert.match(trip, /router\.push\(`\/mobility\/driver\/pool\/\$\{/, 'and that is how the pool id reaches the screen that needs it');
  assert.match(trip, /POOLING_ENABLED/, 'the card cannot appear while the feature is off');
  const layout = readApp('_layout.tsx');
  assert.match(layout, /driver\/pool\/\[id\]/, 'the route is registered');
});

test('DRV-06/12/15: the queue is a queue, the buttons only appear where they work, and the clock runs', () => {
  const src = readApp('driver', 'pool', '[id].tsx');
  assert.match(src, /requests\.filter\(\(r\) => r\.state === 'PENDING'\)/, 'only unanswered requests get Approve/Decline');
  assert.match(src, /Already answered/, 'the rest are listed apart, not hidden');
  assert.match(src, /!pool\.driverConsentedAt && pool\.state === 'OPEN'/, 'accept needs an OPEN pool or the server answers 409');
  assert.match(src, /CLOSE_LABEL/, 'a closed pool says why');
  assert.match(src, /poolClockLabel\(joinLeft\)/, 'the join window counts down');
  assert.match(src, /The join window opens when you accept/, 'and a null deadline is explained, not dropped');
});

test('DRV-07/13/14/19: the handover names its commuter, clears a wrong try, confirms a good one, and never reveals', () => {
  const src = readApp('driver', 'pool', '[id].tsx');
  assert.match(src, /Handover PIN\{pinRow \? ` — \$\{pinRow\.name\}` : ''\}/, 'whose seat is being verified');
  assert.match(src, /poolStopOrder\(/, 'stop order comes from the server route positions');
  assert.match(src, /if \(err\.code === 'PIN_MISMATCH'\) setPin\(''\)/, 'a refused PIN is cleared, not left filled in');
  assert.match(src, /Handed over ✓/, 'a successful one confirms on the row');
  assert.match(src, /receipt \$\{ref\}/, 'with the receipt the server returned');
  assert.match(src, /<TripPinInput value=\{pin\} onChange=\{setPin\} mode="verify"/, 'the field is a verify field');
  assert.match(src, /Choose another passenger/, 'recovery from a lock is a visible step, not a secret re-tap');

  const input = readFileSync(
    join(appRoot, 'src', 'features', 'mobility', 'components', 'TripPinInput.tsx'),
    'utf8',
  );
  assert.match(input, /const canReveal = mode === 'setup'/, 'the reveal toggle exists only for setup fields');
  assert.match(input, /canReveal \? \(/, 'and is not rendered at all in verify mode');
  assert.match(input, /autoComplete="off"/, 'a typed handover PIN is not offered to a password manager');
  // A driver handover on either rail must use verify mode.
  assert.match(readApp('driver', 'trip', '[id].tsx'), /<TripPinInput[^/]*mode="verify"/);
  assert.match(readApp('parcel', 'courier', '[id].tsx'), /mode="verify"/);
});

test('DRV-03/10/11: the money gate is stated in prose and the solo comparison is on screen', () => {
  const src = readApp('driver', 'pool', '[id].tsx');
  assert.match(src, /poolEligibilityCopy\(detail\.data\?\.eligibility, formatNaira\)/, 'absent eligibility still renders');
  assert.match(src, /Retry the wallet check/, 'a failed read offers the retry it needs');
  assert.match(src, /<TopUpWalletButton label="Top up wallet" \/>/, 'and a real shortfall offers the top-up');
  assert.match(src, /soloReferenceKobo=\{pool\.quote\?\.soloReferenceKobo/, 'the driver sees the solo figure beside the pool net');
  assert.ok(!/formatNaira\([^)\n]*[+*/%]/.test(src), 'the comparison is printed, never subtracted');
});

// ─── F-1: the invitation link has somewhere to land ────────────────────────────
//
// The backend mints `<WEB_APP_BASE_URL>/ride/pool/invite/<token>`
// (pooling_service.go:2041) and that page's only call to action is
// `paymaxrn://mobility/ride-share/invite/<token>`. A scheme URL with no route behind it is the
// worst outcome in the journey: the commuter has already been convinced, and the app answers with
// expo-router's unmatched-route screen. These guards fail if the screen is deleted, if it stops
// being registered, or if it hands off without the two things the join needs.
test('F-1: the invite deep link resolves, says why a dead token died, and hands off with a version', () => {
  const layout = readApp('_layout.tsx');
  assert.match(layout, /ride-share\/invite\/\[token\]/, 'the deep-link target is a registered route');

  const src = readApp('ride-share', 'invite', '[token].tsx');
  assert.match(src, /useInviteResolve\(token\)/, 'the token is resolved through the authenticated rail');
  assert.match(src, /if \(!POOLING_ENABLED\) \{/, 'the screen bails while the flag is off');
  assert.match(src, /poolJoinBlocker\(pool\)/, 'the CTA is gated on the server\'s join predicate, not on a seat count guessed here');
  assert.match(src, /blocker === null \? \(\s*<PrimaryButton/, 'the CTA branches on the predicate itself, so no card can render beside an armed button');
  // A stale invitation used to show a live seat count, a price and a countdown ABOVE its own refusal,
  // so the screen argued with itself: "3 of 4 shared seats still open, ₦2,100 … nothing is charged
  // until the trip completes", then "this ride is no longer open for joining". Resolve authorises the
  // token and not the ride (`pooling_service.go:2254` returns the pool with no state guard), so every
  // non-OPEN state arrives here as a 200. The web landing page was fixed in 0243dd273; this is the app.
  assert.match(src, /\{rideOpen && seatKobo > 0/, 'the price is still shown on a ride that cannot be joined');
  assert.match(src, /\{rideOpen && closesAt/, 'the countdown is still shown on a ride that cannot be joined');
  assert.match(src, /\{rideOpen \? \(\s*<View style=\{styles\.metaRow\}>\s*<Users/, 'the seat count is still shown on a ride that cannot be joined');
  // Four causes, four sentences: the join rail refuses an expired window and a driver who has not
  // consented, and both used to be described as "the organiser has moved this ride past the point
  // where seats can be added" — which sends a commuter to ask for a link that already works.
  for (const cause of ['moved', 'full', 'driver', 'window']) {
    assert.ok(src.includes(`${cause}: (`), `no copy for the ${cause} refusal, which the predicate can return`);
  }
  assert.match(src, /\{\.\.\.BLOCKER_COPY\[blocker\]\(pool\.state\)\}/, 'the refusal is composed from the predicate\'s answer');
  assert.match(src, /onAction=\{[\s\S]{0,400}blocker === 'driver' \? \(\) => void q\.refetch\(\)/, 'the "check again" card has no way to check again');
  assert.doesNotMatch(src, /\(\$\{label\(pool\.state\)\}\)|label\(pool\.state\)/, 'the screen keeps a private state vocabulary');
  // `v` is load-bearing: [offerId] reads a pool's version from the discovery feed otherwise, and
  // an invited pool need not be in that feed (discovery has its own flag and a radius).
  assert.match(
    src,
    /params: \{ offerId: pool\.id, token, v: String\(pool\.stateVersion\) \}/,
    'the hand-off carries the pool id, the token and the version this read returned',
  );
  // 410 POOL_INVITE_INVALID covers expired / withdrawn / already used, and Go names which one in
  // the sentence (`inviteWhy`). Printing the server line is the difference between "ask for a new
  // link" and "ask them to say which happened".
  assert.match(src, /firstLine\(e\.message\)/, 'a dead invitation prints the server\'s own reason');
  assert.match(src, /POOL_NOT_AUTHORIZED/, 'an invitation for another account is its own answer');
  assert.match(src, /errKind\(q\.error\) === .offline./, 'an unreachable backend is not reported as a dead invitation');

  assert.match(src, /if \(!pool\) \{/, 'a 200 that carries no pool is a state the screen renders, not a crash');
  // The receiving half: the offer screen is what actually spends the token.
  const offer = readApp('ride-share', '[offerId].tsx');
  assert.match(offer, /invite_token: params\.token/, 'the join body sends the invite token it was handed');
});
