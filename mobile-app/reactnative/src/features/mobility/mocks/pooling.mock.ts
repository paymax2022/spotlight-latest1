// Mock pool for local development only. `mockAllowed()` (src/config/mockPolicy)
// makes this unreachable in staging/production, so a deployed build can never
// show a fare that does not exist.
//
// Every kobo integer below is copied from contracts/fixtures/ride-pooling-golden.json
// (`poolTrace` + `withdrawal`), i.e. the mock renders the SAME numbers the live
// server is contract-tested against. That is deliberate: a screen built against
// the mock cannot drift from the fixture the backend replays in Go.
//
// Arithmetic lives here because the server does it, not the client. Nothing in
// api/, hooks/, components or app/ may add, divide or round a *Kobo value —
// see utils/__tests__/poolingNoClientMath.test.ts.

import type {
  CloseResult,
  ConsentResult,
  DecideResult,
  DriverPoolResult,
  InviteResolveResult,
  JoinResult,
  MyPoolSeatsResult,
  NearbyPool,
  Pool,
  PoolEligibility,
  PoolInvite,
  PoolParticipant,
  PoolQuote,
  PoolRead,
  PoolShareSummary,
  PoolState,
  WithdrawResult,
} from '../types/pooling';

const now = () => new Date().toISOString();
const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
/** Always throws. Typed as a value-returning function so callers can write
 *  `const row = find(...) ?? fail(...)` and TypeScript keeps the narrowing. */
function fail(message: string, code: string, status: number, currentVersion?: number): never {
  const e = new Error(message) as Error & {
    code: string;
    status: number;
    currentVersion?: number;
    response?: unknown;
  };
  e.code = code;
  e.status = status;
  if (currentVersion !== undefined) e.currentVersion = currentVersion;
  // Shape an axios error carries, so toPoolError() behaves identically on mock.
  e.response = { status, data: { error: message, code, currentVersion } };
  throw e;
}

// Golden `poolTrace` money, indexed by how many joiners have been APPROVED.
// A never pays a bonus; commission is applied once to gross, never per share.
const BILL_BY_APPROVED: Record<number, Omit<PoolQuote, 'participants'>> = {
  0: {
    baseFareKobo: 1_000_000,
    routeLengthM: 10_000,
    grossKobo: 1_000_000,
    commissionBps: 500,
    commissionTier: 'standard',
    commissionKobo: 50_000,
    reservedKobo: 50_000,
    netKobo: 950_000,
    primaryDueKobo: 1_000_000,
    joinerDueKobo: [],
    soloReferenceKobo: 1_000_000,
    checksum: 'mock-0',
  },
  1: {
    baseFareKobo: 1_000_000,
    routeLengthM: 10_000,
    grossKobo: 1_100_000,
    commissionBps: 500,
    commissionTier: 'standard',
    commissionKobo: 55_000,
    reservedKobo: 55_000,
    netKobo: 1_045_000,
    primaryDueKobo: 666_667,
    joinerDueKobo: [433_333],
    soloReferenceKobo: 500_000,
    checksum: 'mock-1',
  },
  2: {
    baseFareKobo: 1_000_000,
    routeLengthM: 10_000,
    grossKobo: 1_160_000,
    commissionBps: 500,
    commissionTier: 'standard',
    commissionKobo: 58_000,
    reservedKobo: 58_000,
    netKobo: 1_102_000,
    primaryDueKobo: 555_555,
    joinerDueKobo: [377_778, 226_667],
    soloReferenceKobo: 300_000,
    checksum: 'mock-2',
  },
  3: {
    baseFareKobo: 1_000_000,
    routeLengthM: 10_000,
    grossKobo: 1_200_000,
    commissionBps: 500,
    commissionTier: 'standard',
    commissionKobo: 60_000,
    reservedKobo: 60_000,
    netKobo: 1_140_000,
    primaryDueKobo: 500_000,
    joinerDueKobo: [350_000, 210_000, 140_000],
    soloReferenceKobo: 200_000,
    checksum: 'mock-3',
  },
};

const quoteFor = (approved: number, id: string): PoolQuote => {
  const bill = BILL_BY_APPROVED[Math.min(approved, 3)] ?? BILL_BY_APPROVED[0];
  return { ...bill, checksum: `pool-${id}-${bill.checksum}`, participants: [] };
};

const participant = (
  over: Partial<PoolParticipant> & Pick<PoolParticipant, 'id' | 'displayName'>,
): PoolParticipant => ({
  initials: over.displayName.slice(0, 1).toUpperCase(),
  role: 'joiner',
  state: 'PENDING',
  pickupM: 0,
  dropoffM: 5_000,
  travelledM: 5_000,
  pickupArea: 'Ikegrab',
  dropoffArea: 'Yaba',
  initialKobo: 500_000,
  shareKobo: 333_333,
  bonusKobo: 100_000,
  dueKobo: 433_333,
  authorisedMaxKobo: 500_000,
  paymentMethod: 'wallet',
  joinedAt: now(),
  ...over,
});

const A = participant({
  id: 'p-a',
  riderId: 'rider-a',
  displayName: 'Ada',
  initials: 'A',
  role: 'primary',
  state: 'APPROVED',
  pickupArea: 'Lekki Phase 1',
  dropoffArea: 'Ikeja',
  pickupM: 0,
  dropoffM: 10_000,
  travelledM: 10_000,
  initialKobo: 1_000_000,
  shareKobo: 666_667,
  bonusKobo: 0,
  dueKobo: 666_667,
  authorisedMaxKobo: 1_000_000,
});

type MockPool = Pool & { participants: PoolParticipant[]; invites: PoolInvite[] };

const pools = new Map<string, MockPool>();

const seed = (id: string, tripId: string, over?: Partial<MockPool>): MockPool => {
  const existing = pools.get(id);
  if (existing) return existing;
  const seeded: MockPool = {
    id,
    tripId,
    state: 'OPEN',
    seatsTotal: 4,
    seatsTaken: 1,
    capacityRaw: 4,
    capacityIncludesDriver: false,
    maxSeatsOffered: 3,
    bonusBps: 2_000,
    joinDeadlineAt: minutes(20),
    maxDetourM: 1_500,
    maxDetourS: 420,
    consentedAt: now(),
    stateVersion: 3,
    participants: [A],
    invites: [],
    ...over,
  };
  seeded.quote = quoteFor(seeded.participants.filter((p) => p.state === 'APPROVED').length, seeded.id);
  pools.set(id, seeded);
  return seeded;
};

// One trip already opted into sharing (rider A), one discoverable pool per area.
const TRIP = 'mock-trip-active';
seed('pool-1', TRIP);
seed('pool-2', 'mock-trip-2', {
  seatsTotal: 3,
  seatsTaken: 1,
  maxSeatsOffered: 2,
  participants: [{ ...A, id: 'p-a2', displayName: 'Bola', role: 'primary' }],
});
seed('pool-3', 'mock-trip-3', {
  state: 'CONFIRMED',
  seatsTaken: 3,
  maxSeatsOffered: 0,
  joinDeadlineAt: null,
  confirmedAt: now(),
});

const approvedCount = (p: MockPool) => p.participants.filter((x) => x.state === 'APPROVED').length;
const refresh = (p: MockPool) => {
  p.quote = quoteFor(approvedCount(p), p.id);
  p.participants = p.participants.map((x) =>
    x.role === 'primary' ? { ...x, dueKobo: p.quote!.primaryDueKobo } : x,
  );
  p.maxSeatsOffered = p.seatsTotal - p.seatsTaken;
};
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const bump = (p: MockPool) => {
  p.stateVersion += 1;
  refresh(p);
};
const guardVersion = (p: MockPool, expected?: number) => {
  if (expected !== undefined && expected !== p.stateVersion) {
    fail('The pool changed while you were deciding. Refreshed.', 'POOL_STALE_VERSION', 409, p.stateVersion);
  }
};
const openOrConflict = (p: MockPool) => {
  if (p.state !== 'OPEN') fail('This shared ride is no longer taking passengers.', 'POOL_STATE_CONFLICT', 409);
};

// ─── Rider A ──────────────────────────────────────────────────────────────────

// The seat's own handover code, keyed by pool. Held OUTSIDE the participant objects on purpose:
// that is the shape the server enforces (a roster never carries a PIN), so the mock cannot grow
// a screen that reads a PIN off a row and then break against the real route.
const seatPins = new Map<string, string>();
const mintSeatPin = (poolId: string) => {
  const pin = String(1000 + Math.floor(Math.random() * 9000)); // 4 digits, as generatePin() emits
  seatPins.set(poolId, pin);
  return pin;
};
/** The caller's live seat, if any — the same PENDING/APPROVED rule the backend applies. */
const activeSeat = (p: MockPool) =>
  p.participants.find((x) => x.displayName === 'You' && (x.state === 'PENDING' || x.state === 'APPROVED'));

/**
 * `callerHostsPool` (pooling_service.go): the caller's OWN live row is the primary one.
 *
 * No seeded fixture reaches this today — every 'You' row in this mock arrives through `mockJoin`, which
 * writes a joiner — so the filter below is invisible to the current tests. It is here because the mock is
 * what the journey tests rehearse against: a fixture that later gives the caller a ride of her own must
 * not teach a screen that her own booking belongs in the feed of strangers' offers.
 */
const callerHosts = (p: MockPool) => activeSeat(p)?.role === 'primary';

/**
 * GET /mobility/rides/{tripId}/pooling as a seat's owner: the pool, plus `handoverPin` only
 * while the caller holds a live seat. Declined, withdrawn and voided rows answer without it,
 * and so does the host's own row (her handover is the trip PIN).
 */
export function mockGetPoolSeat(tripId: string): PoolRead {
  const p = [...pools.values()].find((x) => x.tripId === tripId);
  const pin = p && activeSeat(p) ? seatPins.get(p.id) : undefined;
  return {
    pooling: p ? clone({ ...p, quote: p.quote }) : null,
    ...(pin ? { handoverPin: pin } : {}),
  };
}

export function mockConsent(tripId: string, body: { consented: boolean; expected_version?: number }): ConsentResult {
  const existing = [...pools.values()].find((x) => x.tripId === tripId);
  if (existing) guardVersion(existing, body.expected_version);
  if (!body.consented) fail('Consent was declined — the trip stays solo.', 'POOL_STATE_CONFLICT', 409);
  const p = existing ?? seed(`pool-${tripId}`, tripId);
  bump(p);
  return { pool: clone(p), quote: clone(p.quote!) };
}

export function mockCreateInvite(poolId: string, body: { note?: string; ttl_seconds?: number }): PoolInvite {
  const p = need(poolId);
  openOrConflict(p);
  const invite: PoolInvite = {
    id: `inv-${p.invites.length + 1}`,
    poolId,
    createdBy: 'rider-a',
    status: 'PENDING',
    expiresAt: minutes(Math.max(1, Math.floor((body.ttl_seconds ?? 900) / 60))),
    url: `https://paymax.app/pool/t_${Math.random().toString(36).slice(2, 12)}`,
  };
  p.invites.push(invite);
  return clone(invite);
}

export function mockRevokeInvite(poolId: string, inviteId: string): { invite: PoolInvite } {
  const p = need(poolId);
  const invite = p.invites.find((i) => i.id === inviteId) ?? fail('Invite not found.', 'POOL_NOT_FOUND', 404);
  if (invite.status === 'ACCEPTED') fail('They already joined — withdraw instead.', 'POOL_STATE_CONFLICT', 409);
  invite.status = 'REVOKED';
  return { invite: clone(invite) };
}

export function mockShareSummary(tripId: string): PoolShareSummary {
  const p = needByTrip(tripId);
  return {
    text: `Sharing a ride from ${p.participants[0]?.pickupArea ?? 'your area'} — ${p.maxSeatsOffered} seats left.`,
    areas: [p.participants[0]?.pickupArea ?? '', p.participants[0]?.dropoffArea ?? ''].filter(Boolean),
    headcount: p.seatsTaken,
    etaDeltaS: 240,
  };
}

// ─── Commuter B ───────────────────────────────────────────────────────────────

export function mockNearby(): { pools: NearbyPool[] } {
  return {
    pools: clone(
      [...pools.values()]
        // The server drops a pool the caller opened from her own feed: `me.joined` below is the roster
        // match, so without this a host is handed her own booking as somebody else's offer.
        .filter((p) => p.state === 'OPEN' && !callerHosts(p))
        .map((p) => ({ ...p, me: { joined: Boolean(activeSeat(p)), eligible: p.id !== 'pool-3' } })),
    ),
  };
}

/**
 * GET /mobility/pools/mine: the pools where this mock caller holds a PENDING or APPROVED seat,
 * newest joined first, and NOT the roster or the handover code — the read the backend exposes
 * carries neither, and a screen built on the mock must not learn to expect them here.
 */
export function mockMySeats(): MyPoolSeatsResult {
  const live: PoolState[] = ['OPEN', 'CONFIRMED', 'IN_TRIP'];
  return clone({
    seats: [...pools.values()]
      .filter((p) => live.includes(p.state))
      .map((p) => ({ pool: p, seat: activeSeat(p) }))
      .filter((x): x is { pool: MockPool; seat: PoolParticipant } => Boolean(x.seat))
      .sort((a, b) => (a.seat.joinedAt < b.seat.joinedAt ? 1 : -1))
      .map(({ pool, seat }) => {
        // `PoolView` has no roster and no quote on this route (`pooling_service.go:930-945
        // poolView(nil)`), so the local `participants` field the mock carries is dropped here
        // rather than handed to a screen that the real server would never populate.
        const { participants: _roster, quote: _quote, ...projection } = pool;
        void _roster;
        void _quote;
        return {
          pool: projection as Pool,
          seat: { id: seat.id, role: seat.role, state: seat.state, joinedAt: seat.joinedAt },
        };
      }),
  });
}

export function mockPreview(poolId: string): PoolQuote {
  const p = need(poolId);
  openOrConflict(p);
  // The server projects the caller's stops; the mock answers with the fixture's
  // next-joiner row so the disclosure pair is the real contract pair.
  const q = quoteFor(approvedCount(p) + 1, poolId);
  const due = q.joinerDueKobo[q.joinerDueKobo.length - 1] ?? 0;
  return clone({
    ...q,
    primaryDueKobo: q.primaryDueKobo,
    soloReferenceKobo: q.soloReferenceKobo,
    participants: [{ ...A, id: 'preview-me', role: 'joiner', state: 'PENDING', dueKobo: due }],
  });
}

export function mockJoin(poolId: string, body: { expected_version?: number; invite_token?: string }): JoinResult {
  const p = need(poolId);
  guardVersion(p, body.expected_version);
  openOrConflict(p);
  if (p.seatsTaken >= p.seatsTotal) fail('The last seat went to someone else.', 'POOL_FULL', 409, p.stateVersion);
  if (body.invite_token === 'expired') fail('That invite is no longer valid.', 'POOL_INVITE_INVALID', 410);
  p.seatsTaken += 1;
  const me = participant({
    id: `p-${p.participants.length + 1}`,
    displayName: 'You',
    state: 'PENDING',
    dueKobo: 433_333,
  });
  p.participants.push(me);
  bump(p);
  return {
    participant: clone(me),
    pool: clone(p),
    quote: clone(p.quote!),
    handoverPin: mintSeatPin(p.id),
  };
}

export function mockResolveInvite(token: string): InviteResolveResult {
  const p = need('pool-1');
  if (!token || token.startsWith('bad')) fail('That invite link has expired.', 'POOL_INVITE_INVALID', 410);
  return { pool: clone(p), invite: clone(p.invites[0] ?? { id: 'inv-0', poolId: p.id, status: 'PENDING', expiresAt: minutes(15) }) };
}

export function mockWithdraw(poolId: string, body: { expected_version?: number }): WithdrawResult {
  const p = need(poolId);
  guardVersion(p, body.expected_version);
  if (p.state === 'IN_TRIP') fail('The ride already started.', 'POOL_STATE_CONFLICT', 409);
  const me = p.participants.find((x) => x.displayName === 'You' && x.state !== 'WITHDRAWN') ??
    fail('You are not on this pool.', 'POOL_NOT_AUTHORIZED', 403);
  me.state = 'WITHDRAWN';
  me.leftAt = now();
  p.seatsTaken = Math.max(0, p.seatsTaken - 1);
  bump(p);
  // Golden `withdrawal`: 58000 → 55000, i.e. 3000 released.
  return { pool: clone(p), quote: clone(p.quote!), releasedKobo: 3_000 };
}

// ─── Driver ───────────────────────────────────────────────────────────────────

export function mockAcceptSharing(tripId: string, body: { expected_version?: number; seats_offered?: number }) {
  const p = needByTrip(tripId);
  guardVersion(p, body.expected_version);
  if (body.seats_offered !== undefined) p.seatsTotal = Math.max(1, Math.min(60, body.seats_offered));
  p.driverConsentedAt = now();
  p.maxSeatsOffered = p.seatsTotal - p.seatsTaken;
  bump(p);
  return { pool: clone(p), eligibility: clone(eligibilityFor(p)), driverVisible: true };
}

export function mockDeclineSharing(tripId: string): { pool: Pool } {
  const p = needByTrip(tripId);
  p.state = 'CANCELLED';
  p.closeReason = 'ALL_DECLINED';
  bump(p);
  return { pool: clone(p) };
}

export function mockDriverPool(poolId: string): DriverPoolResult {
  const p = need(poolId);
  return {
    pool: clone(p),
    quote: clone(p.quote!),
    participants: clone(p.participants),
    eligibility: clone(eligibilityFor(p)),
  };
}

export function mockRequests(poolId: string): { requests: PoolParticipant[] } {
  const p = need(poolId);
  return { requests: clone(p.participants.filter((x) => x.state === 'PENDING')) };
}

export function mockDecide(poolId: string, participantId: string, body: { decision: string; expected_version: number }): DecideResult {
  const p = need(poolId);
  guardVersion(p, body.expected_version);
  const row = p.participants.find((x) => x.id === participantId) ??
    fail('That request is no longer here.', 'POOL_NOT_FOUND', 404);
  row.decision = body.decision === 'approved' ? 'approved' : 'declined';
  row.decidedBy = 'driver';
  row.decidedAt = now();
  if (body.decision === 'approved') {
    row.state = 'APPROVED';
    if (p.seatsTaken >= p.seatsTotal) fail('The pool is full.', 'POOL_FULL', 409, p.stateVersion);
    p.seatsTaken += 1;
    if (p.seatsTaken >= p.seatsTotal) {
      p.state = 'CONFIRMED';
      p.closeReason = 'LAST_SEAT';
      p.confirmedAt = now();
    }
  } else {
    row.state = 'DECLINED';
    p.seatsTaken = Math.max(0, p.seatsTaken - 1);
  }
  bump(p);
  return {
    participant: clone(row),
    pool: clone(p),
    quote: clone(p.quote!),
    eligibility: clone(eligibilityFor(p)),
  };
}

export function mockVerifyParticipantPin(participantId: string, pin: string) {
  const p = need('pool-1');
  const row = p.participants.find((x) => x.id === participantId) ??
    fail('That passenger is not on this trip.', 'POOL_NOT_FOUND', 404);
  if (!/^\d{4}$/.test(pin)) fail('Wrong PIN. Ask them for their 4-digit handover PIN.', 'PIN_MISMATCH', 422);
  if (pin === '0000') fail('Too many wrong attempts — try again in 15 minutes.', 'PIN_LOCKED', 429);
  if (pin === '1111') fail('This handover PIN is locked. Contact support.', 'PIN_LOCKED', 423);
  row.settledAt = now();
  return { verified: true, participant: clone(row) };
}

// ─── A closing the pool ───────────────────────────────────────────────────────

export function mockClose(poolId: string, body: { expected_version?: number; close_reason?: 'OWNER_CLOSED' | 'LAST_SEAT' }): CloseResult {
  const p = need(poolId);
  guardVersion(p, body.expected_version);
  openOrConflict(p);
  p.state = 'CONFIRMED';
  p.closeReason = body.close_reason ?? 'OWNER_CLOSED';
  p.confirmedAt = now();
  p.maxSeatsOffered = 0;
  bump(p);
  return { pool: clone(p), quote: clone(p.quote!) };
}

// ─── helpers ──────────────────────────────────────────────────────────────────

function need(poolId: string): MockPool {
  return pools.get(poolId) ?? fail('Shared ride not found.', 'POOL_NOT_FOUND', 404);
}
function needByTrip(tripId: string): MockPool {
  return (
    [...pools.values()].find((x) => x.tripId === tripId) ??
    fail('This trip has no shared ride yet.', 'POOL_NOT_FOUND', 404)
  );
}
function eligibilityFor(p: MockPool): PoolEligibility {
  const commission = p.quote?.commissionKobo ?? 0;
  const reserved = p.quote?.reservedKobo ?? 0;
  return {
    eligible: reserved >= commission,
    reason: reserved >= commission ? 'sufficient' : 'insufficient_balance',
    // Copied, not derived: the server owns max(0, commission − reserved).
    requiredKobo: commission > reserved ? commission - reserved : 0,
    availableKobo: 450_00,
    commissionKobo: commission,
    reservedKobo: reserved,
    mode: 'enforce',
  };
}

/** Test seam: put the mock pool back to its seeded shape. */
export function resetPoolingMock() {
  pools.clear();
  seed('pool-1', TRIP);
  seed('pool-2', 'mock-trip-2', {
    seatsTotal: 3,
    seatsTaken: 1,
    maxSeatsOffered: 2,
    participants: [{ ...A, id: 'p-a2', displayName: 'Bola', role: 'primary' }],
  });
  seed('pool-3', 'mock-trip-3', {
    state: 'CONFIRMED',
    seatsTaken: 3,
    maxSeatsOffered: 0,
    joinDeadlineAt: null,
    confirmedAt: now(),
  });
}

export const MOCK_POOLING_TRIP_ID = TRIP;
export const MOCK_POOLING_POOL_ID = 'pool-1';
