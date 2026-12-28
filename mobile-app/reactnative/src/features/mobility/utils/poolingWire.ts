// Pure pooling wire logic: normalises the Go payload, projects it for the
// screens, and explains a refusal. No React, no network import — this is the
// half that `npm run test:mobility` can actually load (same split as
// parcelWire.ts / parcelWire.test.ts).
//
// IRON RULE: nothing here adds, divides, reduces or rounds a *Kobo value. The
// server owns the split (design §5); this module only copies integers into the
// shape a component wants. `poolingNoClientMath.test.ts` fails the build if that
// ever stops being true.

import type {
  Kobo,
  NearbyPool,
  Pool,
  PoolDisclosure,
  PoolEligibility,
  PoolError,
  PoolErrorCode,
  PoolMoneySummary,
  PoolParticipant,
  PoolQuote,
  PoolSeatEntry,
  PoolShareRow,
  PoolState,
  ParticipantRole,
} from '../types/pooling';

/**
 * The codes this wire can actually carry, spelled out instead of pattern-matched.
 * The old guard was `/^POOL_|^PIN_|^INVALID_PIN$/`, which named a code no Go handler
 * emits — verify-pin answers `PIN_MISMATCH` (transport/model.go:72) at 422 and
 * `PIN_LOCKED` (transport/pin_attempts.go:29) at 429/423, and the pooling endpoints
 * answer the contract enum only — while a prefix match quietly discards any future
 * code outside `POOL_`/`PIN_` and admits any inside it unseen.
 *
 * A `Record` over `PoolErrorCode` is the strict form of the same idea: every member of
 * the union has to be listed, so a new code cannot be added to the type without the
 * client saying what it does with it. The set is pinned against
 * `components.schemas.PoolErrorCode.enum` in contracts/transport.openapi.yaml by
 * utils/__tests__/poolingWireCodes.test.ts.
 *
 * Dropping an unlisted code costs nothing on screen: `poolErrorMessage` shows the
 * server's own `error` text for anything it does not name (asserted in
 * poolingWireCodes.test.ts).
 */
export const POOL_WIRE_ERROR_CODES: Record<PoolErrorCode, true> = {
  POOL_NOT_FOUND: true,
  POOL_NOT_AUTHORIZED: true,
  POOL_FULL: true,
  POOL_STALE_VERSION: true,
  POOL_STATE_CONFLICT: true,
  POOL_EXPIRED: true,
  POOL_ROUTE_INFEASIBLE: true,
  POOL_PAYMENT_METHOD_UNSUPPORTED: true,
  POOL_CONSENT_REQUIRED: true,
  POOL_COMMISSION_UNFUNDED: true,
  POOL_ELIGIBILITY_UNKNOWN: true,
  POOL_INVITE_INVALID: true,
  PIN_MISMATCH: true,
  PIN_LOCKED: true,
};

const isPoolErrorCode = (v: unknown): v is PoolErrorCode =>
  typeof v === 'string' && Object.prototype.hasOwnProperty.call(POOL_WIRE_ERROR_CODES, v);

/** Normalise an axios/mock rejection into a typed PoolError. */
export function toPoolError(err: unknown): PoolError {
  const e = err as {
    response?: {
      status?: number;
      data?: {
        error?: string;
        code?: PoolErrorCode;
        currentVersion?: number;
        retry_after_s?: number;
        attempts_before_cooldown?: number;
      };
    };
    message?: string;
    code?: PoolErrorCode;
    status?: number;
    currentVersion?: number;
  };
  const wire = e?.response?.data?.error ?? e?.message;
  // A 200-with-empty-string or a bare axios rejection must not render as a blank
  // banner, so a whitespace-only message falls through to the generic copy.
  const out = new Error(
    wire && wire.trim() ? wire : 'Something went wrong with this shared ride.',
  ) as PoolError;
  const data = e?.response?.data;
  out.code = isPoolErrorCode(data?.code) ? data!.code : e?.code;
  out.status = e?.response?.status ?? e?.status;
  out.currentVersion = data?.currentVersion ?? e?.currentVersion;
  // DRV-08: the handover rails deliberately share these two numbers and the handler merges
  // `CodedError.Details` into the body verbatim (`transport/model.go:96-105`), so they are
  // already on the wire in snake_case — `retry_after_s` on 429/423
  // (`pin_attempts.go:66,112`) and `attempts_before_cooldown` on 422 (`:116`). Reading them
  // is the whole fix; a missing value stays `undefined` and renders as "until the cooldown
  // ends" rather than as an invented countdown.
  out.retryAfterS = finiteNumber(data?.retry_after_s);
  out.attemptsBeforeCooldown = finiteNumber(data?.attempts_before_cooldown);
  return out;
}

/** A number the UI may print: finite and non-negative, else nothing. */
function finiteNumber(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return undefined;
  return Math.floor(v);
}

/**
 * "Try again in 0:47" / "2 wrong tries left". Copy built from server numbers only:
 * when the server did not say, the sentence says so instead of counting down from a guess.
 */
export function poolThrottleCopy(err: unknown): string | null {
  const e = toPoolError(err);
  if (e.code === 'PIN_LOCKED') {
    // 423 is a support lock, not a countdown: a number there would promise a release that
    // only an operator can give. The screen says who to contact instead.
    if (e.status === 423) return null;
    return typeof e.retryAfterS === 'number'
      ? `Wrong attempts are being counted down — you can try again in ${poolClockLabel(e.retryAfterS)}.`
      : 'Wrong attempts are being counted down — you can try again when the cooldown ends.';
  }
  if (e.code === 'PIN_MISMATCH') {
    return typeof e.attemptsBeforeCooldown === 'number'
      ? `${e.attemptsBeforeCooldown} more wrong ${e.attemptsBeforeCooldown === 1 ? 'try' : 'tries'} before the PIN is locked for a while.`
      : null;
  }
  return null;
}

/** Seconds → `m:ss`, clamped at zero. Used for the PIN cooldown, never for money. */
export function poolClockLabel(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * POOL_STALE_VERSION means our `expected_version` lost a race. The contract is
 * explicit: refetch and re-decide, never replay the same body.
 */
export function isPoolStaleError(err: unknown): boolean {
  return toPoolError(err).code === 'POOL_STALE_VERSION';
}

/** POOL_FULL is retryable *after* a refresh — the last seat went to someone else. */
export function isPoolFullError(err: unknown): boolean {
  return toPoolError(err).code === 'POOL_FULL';
}

/** Any refusal that means "throw your copy of the pool away and read it again". */
export function isPoolRefetchError(err: unknown): boolean {
  const code = toPoolError(err).code;
  return code === 'POOL_STALE_VERSION' || code === 'POOL_FULL' || code === 'POOL_STATE_CONFLICT';
}

/** Human copy for a refusal. Never invented: an unknown code shows its message. */
export function poolErrorMessage(err: unknown): string {
  const e = toPoolError(err);
  switch (e.code) {
    case 'POOL_FULL':
      return 'That shared ride just filled up. Another one may open shortly.';
    case 'POOL_STALE_VERSION':
      return 'The shared ride changed while you were deciding — the latest has been loaded.';
    case 'POOL_STATE_CONFLICT':
      return 'This shared ride has already moved on from that step.';
    case 'POOL_EXPIRED':
      return 'The join window for this shared ride has closed.';
    case 'POOL_ROUTE_INFEASIBLE':
      return 'Those stops do not fit this shared ride without an unacceptable detour.';
    case 'POOL_PAYMENT_METHOD_UNSUPPORTED':
      return 'This shared ride cannot be paid for with that method.';
    case 'POOL_COMMISSION_UNFUNDED':
      return 'Accepting shares the platform fee from your wallet, and your balance does not cover it yet. Top up, then accept — nothing was reserved.';
    case 'POOL_ELIGIBILITY_UNKNOWN':
      return 'We could not read your balance, so nothing was charged. Try again.';
    case 'POOL_CONSENT_REQUIRED':
      return 'Your new share is above the amount you agreed to. Approving it needs fresh consent.';
    case 'POOL_NOT_AUTHORIZED':
      return 'You are not a passenger on this shared ride.';
    case 'POOL_NOT_FOUND':
      return 'This shared ride is no longer available.';
    case 'POOL_INVITE_INVALID':
      return 'That invite link is expired, revoked, or was already used.';
    case 'PIN_MISMATCH':
      return 'Wrong PIN. Ask this passenger for their handover PIN.';
    case 'PIN_LOCKED':
      return e.status === 423
        ? 'This handover PIN is locked. Contact support to clear it.'
        : 'Too many wrong PIN attempts. Wait for the cooldown, then try again.';
    default:
      return e.message;
  }
}

/**
 * Copy for a refused admission decision, said to the person who tapped Approve or Decline.
 *
 * `poolErrorMessage` speaks in the caller's own money voice, which is right on the join path
 * — the caller is the commuter whose ceiling and balance are in question. On the decide path it
 * is not: the caller is answering for somebody else. Three refusals land there.
 *
 *   POOL_CONSENT_REQUIRED — the ceiling that was exceeded belongs to the joiner, written at
 *   join from the preview they were shown (`pooling_service.go:3230-3234`).
 *   POOL_COMMISSION_UNFUNDED / POOL_ELIGIBILITY_UNKNOWN — the hold moves against the DRIVER's
 *   wallet (`pooling_service.go:2781-2785`), so an organiser who is told "top up, then accept"
 *   is being sent to a balance they do not own. It also must not name the driver's balance:
 *   a rider has no business learning it, so the copy says the fee is not covered and stops.
 *   POOL_NOT_AUTHORIZED — "you are not a passenger" is wrong for a driver, and for an organiser
 *   who is the organiser.
 *
 * Everything else keeps the shared wording; an unknown code still shows the server's message.
 */
export function poolDecideErrorMessage(err: unknown): string {
  const code = toPoolError(err).code;
  switch (code) {
    case 'POOL_CONSENT_REQUIRED':
      return 'Their new share is above the amount they agreed to. They have to consent again before that seat can be approved.';
    case 'POOL_COMMISSION_UNFUNDED':
      return 'That seat could not be approved because the shared-ride fee is not covered. Nothing was reserved.';
    case 'POOL_ELIGIBILITY_UNKNOWN':
      return 'The fee for that seat could not be checked, so nothing was reserved. Try again.';
    case 'POOL_NOT_AUTHORIZED':
      return 'You cannot answer requests on this shared ride.';
    default:
      return poolErrorMessage(err);
  }
}

// ─── Mappers: copy, never compute; drop fields that must not render ───────────

/**
 * Fields a pool payload must never carry (brief §79 and the contract's own
 * projection note: "Payload never contains exact addresses, contact details, or
 * another rider's identity"). They are removed here as well, because a screen that
 * renders `row.address` would otherwise still compile if the backend ever widened
 * a response — the privacy rule has to survive a server change.
 *
 * Matched by name shape, not an exact list, so `handoverPin` and `pickupLat` are
 * gone too: a leak does not announce itself with the field name you expected.
 */
export const FORBIDDEN_KEYS = [
  'pin',
  'phone',
  'email',
  'riderId',
  'address',
  'pickupAddress',
  'dropoffAddress',
  'destAddress',
];

const PRIVATE_START = /^(pin|otp|phone|msisdn|email|address|lat|lng|lon|latitude|longitude|geohash|riderid|userid|customerid)/i;
const PRIVATE_END = /(Pin|OTP|Phone|Mobile|Msisdn|Email|Address|GeoHash|RiderId|UserId|CustomerId|Lat|Lng|Lon|Latitude|Longitude)$/;

export function isPrivateField(key: string): boolean {
  return PRIVATE_START.test(key.replace(/^_+/, '')) || PRIVATE_END.test(key);
}

function stripRaw<T>(row: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row as unknown as Record<string, unknown>)) {
    if (isPrivateField(key)) continue;
    out[key] = value;
  }
  return out as unknown as T;
}

export function mapParticipant(raw: PoolParticipant): PoolParticipant {
  const p = stripRaw(raw);
  return {
    ...p,
    // Areas are the server's approximation; fall back to empty rather than to an
    // address, which is the whole point of the projection.
    pickupArea: p.pickupArea ?? '',
    dropoffArea: p.dropoffArea ?? '',
  };
}

export function mapQuote(raw: PoolQuote): PoolQuote {
  const q = stripRaw(raw);
  return {
    ...q,
    joinerDueKobo: Array.isArray(q.joinerDueKobo) ? [...q.joinerDueKobo] : [],
    participants: (q.participants ?? []).map(mapParticipant),
  };
}

export function mapPool(raw?: Pool | null): Pool | null {
  if (!raw) return null;
  const p = stripRaw(raw);
  return { ...p, quote: p.quote ? mapQuote(p.quote) : undefined };
}

/** A feed entry keeps its own `me` flags; nothing else about the caller. */
export function mapNearby(raw: NearbyPool): NearbyPool {
  return { ...(mapPool(raw) as Pool), me: raw.me };
}

/**
 * The caller's own roster row, located by the participant id the SERVER gave them.
 *
 * This is the only way a commuter's screen can point at "my" seat inside a pool read. Matching on
 * `riderId` is impossible by design — `stripRaw` deletes the key before it reaches state
 * (`FORBIDDEN_KEYS` above), and matching by position in `joinerDueKobo` breaks the moment two
 * commuters join in a different order than they were approved. The ids come from `POST …/join`
 * (`participant.id`) and `GET /mobility/pools/mine` (`seat.id`), so a screen holds one only because
 * the server addressed it to this rider.
 *
 * The row's money is authoritative, not stored: `participantRow.view` overwrites a contributing row's
 * initial/share/bonus/due with the recomputed manifest (`pooling_service.go:992-998`), so the figure
 * reflects every decision made since the join.
 */
export function myPoolRow(pool: Pool | null | undefined, seatId?: string): PoolParticipant | null {
  if (!pool || !seatId) return null;
  return (pool.quote?.participants ?? []).find((r) => r.id === seatId) ?? null;
}

/**
 * Whether the reader is the person who OPENED this pool, from the wire facts that can say so.
 *
 * The seat screen needs this because it is the commuter's screen: its whole purpose is a handover
 * code the organiser is never issued (`ShareRide` writes her roster row without a `pin`; her handover
 * is the trip PIN — design D-8), and its "Leave this ride" answers the refusal `WithdrawFromPool`
 * reserves for the organiser. Showing either to a host is not a cosmetic slip; it is a screen that
 * promises a code that will never arrive and an exit the server always refuses.
 *
 * It asks about the CALLER's row rather than about the roster on purpose. `quote.participants` carries
 * a `primary` row for whoever is hosting, which is true of every caller who can see the manifest, so
 * "is anyone hosting" is the wrong question and always answers yes.
 *
 * Two sources, because the screen can be addressed two ways. `mineRole` is the role of the caller's
 * own row on THIS read, available when the join or the feed handed us the participant id the server
 * gave them. `seats` is `GET /mobility/pools/mine` — the one projection keyed by the caller instead of
 * by the pool — so it still answers for a deep link that carries no `seatId`. With neither, this says
 * false: no evidence of hosting, and the seat screen stays the seat screen.
 */
export function poolReaderHosts(input: {
  mineRole?: ParticipantRole | null;
  seats?: readonly PoolSeatEntry[] | null;
  tripId?: string | null;
}): boolean {
  if (input.mineRole === 'primary') return true;
  const { seats, tripId } = input;
  if (!tripId || !seats) return false;
  return seats.some((entry) => entry?.pool?.tripId === tripId && entry?.seat?.role === 'primary');
}

/**
 * Roster rows for a participant list. Money values are the server's integers,
 * passed through untouched, so poolingShare.test.ts can assert equality with the
 * golden fixture.
 */
export function toPoolShareRows(quote?: PoolQuote | null, meId?: string): PoolShareRow[] {
  if (!quote) return [];
  return mapQuote(quote).participants.map((p) => ({
    id: p.id,
    // DRV-09: the payload carries a full name; the row does not.
    name: poolParticipantName(p.displayName),
    initials: p.initials,
    role: p.role,
    state: p.state,
    isMe: Boolean(meId) && p.id === meId,
    // Only the approximation exists on a row; there is no address field to leak.
    area: p.pickupArea,
    // Route position, kept for the handover sequence (`poolStopOrder`).
    pickupM: p.pickupM ?? null,
    dueKobo: p.dueKobo,
    shareKobo: p.shareKobo,
    bonusKobo: p.bonusKobo,
    initialKobo: p.initialKobo,
    authorisedMaxKobo: p.authorisedMaxKobo,
    paymentMethod: p.paymentMethod,
    receiptRef: p.receiptRef ?? null,
  }));
}

/**
 * §11 item 3 is a disclosure rule: the join preview shows what you pay next to
 * what the same route costs solo.
 *
 * Which "solo" though? The contract sends `soloReferenceKobo` once per quote and
 * WP-A fills it with A's fare, because the pooling engine cannot price a joiner's
 * leg. Rendering that beside a commuter's `dueKobo` would compare them against the
 * *organiser's* whole-trip fare, which is the mismatch WP-A warned about. So the
 * pair is resolved in this order, and the quote-level figure stays on screen as an
 * explicitly labelled pool reference:
 *   1. `participant.soloReferenceKobo`, if a backend ever sends it per rider;
 *   2. that rider's own `initialKobo` — contract: "F*d/D … the reference for the
 *      bonus", i.e. the same leg priced alone;
 *   3. the quote-level `soloReferenceKobo`.
 */
export function toDisclosure(quote: PoolQuote, meId?: string): PoolDisclosure {
  const q = mapQuote(quote);
  const joiners = q.participants.filter((p) => p.role === 'joiner');
  // Without a caller identity this is a *preview*: the row that describes the
  // caller is the PENDING one the preview endpoint projects for them, and the
  // newest joiner is the next-best reading of "what would this cost me".
  const me = meId
    ? q.participants.find((p) => p.id === meId)
    : joiners.find((p) => p.state === 'PENDING') ?? joiners[joiners.length - 1];
  const lastJoinerDue = q.joinerDueKobo[q.joinerDueKobo.length - 1];
  const perRider = me?.soloReferenceKobo;
  const ownLeg = me?.initialKobo;
  const solo = perRider ?? ownLeg ?? q.soloReferenceKobo;
  return {
    dueKobo: me?.dueKobo ?? lastJoinerDue ?? 0,
    soloReferenceKobo: solo,
    soloScope: perRider !== undefined ? 'participant' : ownLeg !== undefined ? 'own_leg' : 'organiser',
    poolSoloReferenceKobo: q.soloReferenceKobo,
    bonusKobo: me?.bonusKobo ?? 0,
    hasSoloReference: typeof solo === 'number',
  };
}

export function toMoneySummary(quote?: PoolQuote | null): PoolMoneySummary | null {
  if (!quote) return null;
  const q = mapQuote(quote);
  return {
    grossKobo: q.grossKobo,
    feeKobo: q.commissionKobo,
    netKobo: q.netKobo,
    primaryKobo: q.primaryDueKobo,
    reservedKobo: q.reservedKobo,
    checksum: q.checksum,
  };
}

/** A pool is only joinable while OPEN and while the server still offers seats. */
/**
 * A pool state in words a person already has — for headers, lists and any place the raw enum
 * would otherwise reach the screen. Rank 13 (2026-12-25) is why this exists: the driver pool
 * header printed `pool.state.toLowerCase()`, so a riding run read "in_trip" to the person
 * holding it, and the backend writing IN_TRIP for the first time made that visible.
 *
 * The wording is deliberately ride-shaped, never reader-shaped. `trip_pools.state` moves to
 * IN_TRIP on the FIRST verified handover, while a run boards commuters one at a time, and
 * `trip_pool_participants` has no boarding column (decided_at, joined_at, left_at, paid_at only),
 * so no client here can honestly say "you are aboard". Until a per-seat marker exists, nothing
 * keyed on this function may claim the reader's status.
 *
 * An unrecognised value returns a plain phrase rather than the token: a new server state should
 * read as a shared ride, not as a constant from the wire.
 */
export function poolStateLabel(state?: string | null): string {
  switch (state) {
    case 'OPEN':
      return 'Open to joins';
    case 'CONFIRMED':
      return 'Ready to start';
    case 'IN_TRIP':
      return 'On the road';
    case 'SETTLED':
      return 'Completed';
    case 'CANCELLED':
      return 'Cancelled';
    default:
      return 'Shared ride';
  }
}

/**
 * Whether a seat can still be taken here, as close to the server's own `joinable`
 * (`pooling_service.go:263-276`) as a client can be. It used to check two of the four things the
 * rail checks, so an invitation could arm a "Continue to this ride" that the join then refused:
 * `driver has not agreed to share this ride yet` and `this pool's join window closed at …` are both
 * 409/410 answers a reader has no way to produce themselves.
 *
 * A missing `driverConsentedAt` is NOT treated as a refusal. `PoolView` serialises the field without
 * `omitempty` (`pooling_service.go:900`), so a real payload says `null` when the driver has not
 * agreed; a projection that does not carry the key at all (the feed's narrower row, the mock's
 * fixtures) must not lose its call to action to a field it was never given. Unknown stays joinable;
 * known-and-absent does not.
 */
export type PoolJoinBlocker = 'moved' | 'full' | 'driver' | 'window';

/**
 * WHICH of the rail's four reasons applies, in the order the server tests them, or null when a seat
 * can be taken. The invitation screen needs the reason and not just the verdict: it used to answer a
 * closed join window with "the organiser has moved this ride past the point where seats can be
 * added", which sends a commuter to ask their friend for a new link when the link is fine and the
 * ride simply left without them. One function returns both answers, so the sentence cannot drift
 * from the gate.
 */
export function poolJoinBlocker(pool?: Pool | null, now: number = Date.now()): PoolJoinBlocker | null {
  if (!pool || pool.state !== 'OPEN') return 'moved';
  if (!(pool.maxSeatsOffered > 0)) return 'full';
  if (pool.driverConsentedAt === null) return 'driver';
  if (pool.joinDeadlineAt) {
    const closes = new Date(pool.joinDeadlineAt).getTime();
    if (!Number.isNaN(closes) && now >= closes) return 'window';
  }
  return null;
}

export function isPoolJoinable(pool?: Pool | null, now: number = Date.now()): boolean {
  return poolJoinBlocker(pool, now) === null;
}

/**
 * A pool invitation, in the words the organiser has already used. `trip_pool_invites.status` is
 * 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED' (migration 20273000000000:189), and the share
 * screen printed it raw beside a link — so "PENDING" and "EXPIRED" looked like two spellings of the
 * same thing to the person who has to decide whether to send another.
 */
export function poolInviteLabel(status?: string | null): string {
  switch (status) {
    case 'PENDING':
      return 'Waiting for them to answer';
    case 'ACCEPTED':
      return 'Used — they took the seat';
    case 'REVOKED':
      return 'You withdrew it';
    case 'EXPIRED':
      return 'Expired';
    default:
      return 'No longer active';
  }
}

/**
 * Where a ride got to, phrased for the person standing outside it. The invitation screens used to
 * keep their own private copies of this map — one per file, three in the feature — and the web
 * landing page has a fourth (`RIDE_STATE_WORDS`), so the same pool could read as "under way" on one
 * surface and "confirmed" on another. Same rule as rank 13: an unlisted state says the general
 * sentence rather than echoing the token.
 */
export function poolRideMovedWords(state?: string | null): string {
  switch (state) {
    case 'CONFIRMED':
      return 'the organiser has confirmed the ride';
    case 'IN_TRIP':
      return 'the ride is already under way';
    case 'SETTLED':
      return 'the ride has finished';
    case 'CANCELLED':
      return 'the ride was cancelled';
    default:
      return 'the organiser has moved this ride past the point where seats can be added';
  }
}

/**
 * What the reader's own seat means, given where the ride got to. The card used to branch on the
 * translated label (`stateLabel(pool.state) === 'Open to joins'`), which makes rewording a screen a
 * behaviour change, and it said "Your seat is confirmed" for a CANCELLED ride — the one sentence a
 * commuter must not be given after their ride was called off.
 */
export function poolSeatNote(poolState?: PoolState | string | null, seatState?: string | null): string {
  if (seatState === 'PENDING') return 'Waiting for the host to approve your request';
  switch (poolState) {
    case 'OPEN':
      return 'Your seat is confirmed while others can still join';
    case 'CONFIRMED':
      return 'Your seat is confirmed and the ride is ready to start';
    case 'IN_TRIP':
      return 'The ride is on the road';
    case 'SETTLED':
      return 'The ride has finished';
    case 'CANCELLED':
      return 'This ride was cancelled';
    default:
      return 'Your seat is on this ride';
  }
}

// ─── Honest labels: an unreadable server figure never renders as zero ──────────
//
// `poolingWire.ts` deliberately imports nothing at runtime: `npm run test:mobility` runs
// these files under `node --experimental-strip-types --test` with no extension resolver
// (see `src/features/mobility/api/pooling.api.ts:69`), so money formatting arrives as a
// parameter and the screens pass the app's own `formatNaira`. Duplicating a kobo→naira
// conversion here would be the one way to get the 100× wrong.

/** Whatever the app uses to print kobo (`formatNaira` / `formatNairaWhole`). */
export type PoolMoneyFormatter = (kobo: Kobo) => string;

/**
 * DRV-05's display half. `formatNaira(undefined)` and `formatNaira(null)` both render
 * `₦NaN`, and a nil `*int64` (`availableKobo` when the balance could not be read) is a
 * normal payload, not an error. "unknown" is the only honest rendering: printing `₦0.00`
 * would tell a driver nothing is held when the server simply did not say.
 */
export function poolMoneyLabel(kobo: Kobo | null | undefined, naira: PoolMoneyFormatter): string {
  return typeof kobo === 'number' && Number.isFinite(kobo) ? naira(kobo) : 'unknown';
}

/**
 * DRV-09 (privacy rule: first name / initials only). The boundary now lives on the server:
 * `participantRow.view` runs the roster's legal name — selected as
 * `COALESCE(NULLIF(up.full_name,''), up.display_name)` (`pooling_service.go:314-317`) —
 * through `poolPublicName` for every viewer but the ops planes
 * (`pooling_service.go:976-986`), so a proxy log or a modified client cannot read a
 * stranger's surname. This clamp stays as the second rail for what predates that change or
 * bypasses it: an older backend, a mock roster, a screen-reader cache. Because its input is
 * the server's output, the two rules must agree on every non-empty name — `poolPublicName`
 * is written as a fixed point of this function, so a re-render cannot degrade
 * "Chinedu W." into "Chinedu.". The empty case is where they deliberately differ: the wire
 * returns nothing, and only the label is invented here, as the role word — the same rule as
 * `mobilityFormatters.maskName` ("Chinedu O."), reimplemented rather than imported because
 * of the runtime-import note above; an absent name renders as that word, never as a surname.
 */
export function poolParticipantName(raw?: string | null): string {
  const parts = (raw ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Passenger';
  if (parts.length === 1) return parts[0]!;
  return `${parts[0]} ${parts[parts.length - 1]![0]}.`;
}

/**
 * DRV-07: the handover sequence. The manifest is NOT in route order — `poolParticipants`
 * sorts by `participantOrder` (`pooling_service.go:329`: undecided first, then decided_at,
 * joined_at, id), so a row's index proves nothing about the order you visit them. What does
 * is each row's own `pickupM`, the metres along the route the detour check was computed from
 * (`pooling_service.go:342-347`). When every row in the list reports one, the sequence is the server's; when
 * any row is missing it, this returns null and the screen says nothing about stops rather
 * than guessing an order the backend never promised.
 */
export function poolStopOrder(
  rows: readonly Pick<PoolShareRow, 'id' | 'pickupM'>[],
): Map<string, { index: number; total: number }> | null {
  if (rows.length === 0) return null;
  const known = rows.filter((r) => typeof r.pickupM === 'number' && Number.isFinite(r.pickupM));
  if (known.length !== rows.length) return null;
  const ordered = [...known].sort((a, b) => (a.pickupM as number) - (b.pickupM as number));
  return new Map(ordered.map((r, i) => [r.id, { index: i, total: ordered.length }]));
}

/**
 * "Stop 2 of 4", or null for an unknown position. The panel says *which passenger* even
 * when the sequence is unknown — that half of DRV-07 needs no server field.
 */
export function poolStopLabel(order: { index: number; total: number } | undefined): string | null {
  if (!order) return null;
  return `Stop ${order.index + 1} of ${order.total}`;
}

/** What the money gate on the driver screen says, and what it offers beside it. */
export interface PoolEligibilityCopy {
  tone: 'ok' | 'warn' | 'error';
  head: string;
  detail: string;
  /** True only when topping up is what the server's own reason points at. */
  needsTopUp: boolean;
}

/**
 * DRV-10 / DRV-11 / DRV-18. `eligibility` has three states and the driver must be able to
 * tell them apart: absent (the gate was never evaluated — `pooling_service.go:2879-2881`,
 * serialised away at `pool_handler.go:457`), readable and blocking, readable and clear.
 * The raw enum never reaches the screen; an unlisted reason gets prose and the server's
 * numbers, not the token.
 */
export function poolEligibilityCopy(
  el: PoolEligibility | null | undefined,
  naira: PoolMoneyFormatter,
): PoolEligibilityCopy {
  if (!el) {
    return {
      tone: 'error',
      head: 'Wallet check unavailable',
      detail:
        'We could not ask the wallet whether you can cover this shared ride, so nothing has been held yet. Retry the check — accepting may still be refused until it answers.',
      needsTopUp: false,
    };
  }
  const shadow = el.mode === 'shadow' ? ' This check is not enforced yet.' : '';
  const money = (v: Kobo | null | undefined) => poolMoneyLabel(v, naira);
  const required = money(el.requiredKobo);
  if (el.eligible) {
    if (el.holdRequired === false) {
      return {
        tone: 'ok',
        head: 'No hold needed',
        detail: `Accepting this shared ride reserves nothing from your wallet.${shadow}`,
        needsTopUp: false,
      };
    }
    return {
      tone: 'ok',
      head: `Wallet covers the ${required} hold`,
      detail: `The ${money(el.commissionKobo)} platform fee is reserved from your wallet when you accept.${shadow}`,
      needsTopUp: false,
    };
  }
  switch (el.reason) {
    case 'insufficient_balance': {
      const known = typeof el.availableKobo === 'number' && Number.isFinite(el.availableKobo);
      return {
        tone: 'warn',
        head: `Top up to accept — you need ${required}`,
        detail: known
          ? `Your balance reads ${money(el.availableKobo)}. Nothing is charged unless you accept, and a declined share releases the hold.${shadow}`
          : `We could not read the balance to compare, only that it is short of ${required}. Nothing is charged unless you accept.${shadow}`,
        needsTopUp: true,
      };
    }
    case 'unknown_balance':
      return {
        tone: 'error',
        head: 'Balance unreadable',
        detail: `The hold for this shared ride is ${required}, but we could not read your balance to check it. Retry the check — a top-up would not tell us anything.`,
        needsTopUp: false,
      };
    case 'tier_gate':
      return {
        tone: 'error',
        head: 'Your shared-ride rate is not set',
        detail: el.commissionTier
          ? `The platform could not quote its commission for tier “${el.commissionTier}”, so there is no hold figure to meet. Support has to set your rate card — topping up will not help.`
          : 'The platform could not quote its commission for your tier, so there is no hold figure to meet. Support has to set your rate card — topping up will not help.',
        needsTopUp: false,
      };
    case 'feature_off':
      return {
        tone: 'warn',
        head: 'Shared-ride payments are off here',
        detail: 'This environment has the pooling payment channel disabled, so the money gate cannot be answered.',
        needsTopUp: false,
      };
    case 'sufficient':
    default:
      // `eligible:false` with a reason the client has never seen, or with none at all:
      // prose plus the server's own numbers, never the enum and never an invented cause.
      return {
        tone: 'warn',
        head: 'Not eligible for this shared ride yet',
        detail: `The wallet check says no. It asks for ${required} and reports ${money(el.availableKobo)} available.${shadow || ' No reason was given.'}`,
        needsTopUp: false,
      };
  }
}
