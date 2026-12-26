// Shared rides (pooling) payloads. Hand-written mirror of
// contracts/transport.openapi.yaml `mobility-pooling` schemas — NOT generated.
// IRON RULES (same header as mobility.types.ts):
//  • all money is integer kobo, never a float, and always SERVER-issued.
//  • the client renders primary / base / bonus / due / gross / fee / net /
//    soloReferenceKobo exactly as received. No arithmetic over a *Kobo value
//    lives in this feature outside pooling.mock.ts (guarded by
//    utils/__tests__/poolingNoClientMath.test.ts, design §8 "Mobile" row).
//  • requests are snake_case (`expected_version`, `idempotency_key`), responses
//    are camelCase (`stateVersion`, `dueKobo`) — the wire convention that bites
//    people, pinned here so a screen never has to guess.

import type { Kobo, LatLng } from './mobility.types';

export type { Kobo };

// ─── Enums (contract PoolState / ParticipantState / error codes) ──────────────

export type PoolState = 'OPEN' | 'CONFIRMED' | 'IN_TRIP' | 'SETTLED' | 'CANCELLED';

export type PoolCloseReason =
  | 'LAST_SEAT'
  | 'OWNER_CLOSED'
  | 'ALL_DECLINED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'DRIVER_REPLACED';

/** Only APPROVED rows contribute to the split; PENDING/DECLINED contribute zero. */
export type ParticipantState = 'PENDING' | 'APPROVED' | 'DECLINED' | 'WITHDRAWN' | 'VOIDED';

export type ParticipantRole = 'primary' | 'joiner';

export type PoolPaymentMethod = 'wallet' | 'cash' | 'external';

export type InviteStatus = 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';

export type PoolErrorCode =
  | 'POOL_NOT_FOUND'
  | 'POOL_NOT_AUTHORIZED'
  | 'POOL_FULL'
  | 'POOL_STALE_VERSION'
  | 'POOL_STATE_CONFLICT'
  | 'POOL_EXPIRED'
  | 'POOL_ROUTE_INFEASIBLE'
  | 'POOL_PAYMENT_METHOD_UNSUPPORTED'
  | 'POOL_CONSENT_REQUIRED'
  // The wire name for the reference model's INSUFFICIENT_COMMISSION (contract
  // :363-367): a KNOWN shortfall, driver-side, retryable after a top-up. Not to be
  // confused with POOL_ELIGIBILITY_UNKNOWN below, which means the balance could not
  // be READ and never means "too small".
  | 'POOL_COMMISSION_UNFUNDED'
  | 'POOL_ELIGIBILITY_UNKNOWN'
  | 'POOL_INVITE_INVALID'
  // Handover PIN refusals deliberately reuse the live solo shape (contract
  // PoolErrorCode description): no pool-specific code exists for them. These two are
  // ALL the verify-pin endpoint can answer — `transport.CodePinMismatch`
  // (backend/internal/transport/model.go:72) for 422, `transport.CodePinLocked`
  // (pin_attempts.go:29) for 429 cooldown and 423 hard lock.
  // 'INVALID_PIN' is NOT one of them and used to be listed here: it is a mock-only
  // code of the pre-existing solo surface (types/mobility.types.ts `MobilityErrorCode`,
  // thrown by the USE_MOCK branches of api/mobility.api.ts and api/parcel.api.ts), never
  // sent by any handler, so no pooling screen can receive it.
  | 'PIN_MISMATCH'
  | 'PIN_LOCKED';

/** A pooling refusal that the UI can explain without inventing a reason. */
export interface PoolError extends Error {
  code?: PoolErrorCode;
  status?: number;
  /** Sent with POOL_STALE_VERSION / POOL_FULL so the caller refetches. */
  currentVersion?: number;
  /**
   * 429 PIN_LOCKED only: seconds until the cooldown releases the field
   * (`pin_attempts.go:66,116` puts `retry_after_s` in the body, and `model.go:96-105`
   * merges `Details` into it, so it is on the wire — the client just never read it).
   * `undefined` means the server did not say, which renders as "until the cooldown
   * ends", never as a made-up countdown.
   */
  retryAfterS?: number;
  /**
   * 422 PIN_MISMATCH only: `attempts_before_cooldown` (`pin_attempts.go:116`).
   * Counts attempts, never digits.
   */
  attemptsBeforeCooldown?: number;
}

// ─── Response shapes (camelCase, exactly as the backend serialises) ───────────

/** Request body coordinate. Mirrors model.go `Place`: address is a label the
 *  server never echoes back, so nothing may render it from a pool payload. */
export interface PoolPlace {
  lat: number;
  lng: number;
  address?: string;
}

export interface PoolParticipant {
  id: string;
  /** Omitted from other members' views; never render it. */
  riderId?: string;
  displayName: string;
  initials: string;
  role: ParticipantRole;
  state: ParticipantState;
  decision?: 'approved' | 'declined' | null;
  decidedBy?: 'driver' | 'system' | 'rider' | null;
  decidedAt?: string | null;
  /**
   * Metres along the route this commuter joins and leaves — the same numbers the detour
   * check runs on (`pooling_service.go:342-347`), and the only honest source of stop
   * order, because the manifest itself arrives in decision order (`participantOrder`,
   * `pooling_service.go:329`). Nullable like the server's `*int64` with `omitempty` (`pooling_service.go:839-841`): a joiner
   * whose stops were never projected reports nothing, and the UI must not invent a leg.
   */
  pickupM: number | null;
  dropoffM: number | null;
  travelledM: number | null;
  /** Approximate area name — the only location the server lets us show. */
  pickupArea: string;
  dropoffArea: string;
  initialKobo: Kobo;
  /**
   * NOT in contracts/transport.openapi.yaml today. The contract carries the solo
   * reference once, on the quote, while design §11 item 3 asks for the *joiner's*
   * same-route price — two different numbers as soon as d ≠ D (see
   * /tmp/ride/requests/wpE-invites-and-solo-reference.md). If a backend ever sends it
   * per participant, `toDisclosure` prefers it. Absent is normal, never an error.
   */
  soloReferenceKobo?: Kobo;
  shareKobo: Kobo;
  bonusKobo: Kobo;
  dueKobo: Kobo;
  authorisedMaxKobo: Kobo;
  paymentMethod: PoolPaymentMethod;
  settledAt?: string | null;
  receiptRef?: string | null;
  joinedAt: string;
  leftAt?: string | null;
}

export interface PoolQuote {
  baseFareKobo: Kobo;
  routeLengthM: number;
  grossKobo: Kobo;
  commissionBps: number;
  /** Rate card the fee was quoted from. `omitempty` on the server, so absent is legal. */
  commissionTier?: string;
  commissionKobo: Kobo;
  reservedKobo: Kobo;
  netKobo: Kobo;
  primaryDueKobo: Kobo;
  joinerDueKobo: Kobo[];
  /**
   * §11 item 3. Sent once per quote. WP-A implements it as A's solo fare (the pool
   * engine cannot price a joiner's leg), so for a joiner it is a reference, not
   * their own price — `toDisclosure` pairs `dueKobo` with this rider's own figure
   * when one exists and keeps this one visible as the pool reference.
   */
  soloReferenceKobo: Kobo;
  checksum: string;
  /** Server-issued counts: how many seats these totals price, and how many they do not. */
  contributing?: number;
  excluded?: number;
  participants: PoolParticipant[];
}

export interface Pool {
  id: string;
  tripId: string;
  state: PoolState;
  closeReason?: PoolCloseReason | null;
  seatsTotal: number;
  seatsTaken: number;
  /**
   * The seat count the vehicle class was resolved to. Nullable because the server
   * sends `*int` (`pooling_service.go:884`, `PoolView.CapacityRaw`) and it is null for
   * a trip whose vehicle has no capacity row — staging's QA driver included. Typed
   * non-null before, so `Number(pool.capacityRaw)` / any slider bound built on it
   * produced `NaN` silently. `maxSeatsOffered` is the server-computed ceiling
   * (`seatsTotal − seatsTaken`, `pooling_service.go:931-939`) and is what the UI drives off.
   */
  capacityRaw: number | null;
  capacityIncludesDriver: boolean;
  maxSeatsOffered: number;
  bonusBps: number;
  joinDeadlineAt?: string | null;
  maxDetourM: number;
  maxDetourS: number;
  /** Coarse pickup label ("Yaba") for the driver's member view; never a coordinate. */
  originArea?: string;
  consentedAt?: string | null;
  driverConsentedAt?: string | null;
  confirmedAt?: string | null;
  /** Optimistic concurrency token — send back as `expected_version`. */
  stateVersion: number;
  quote?: PoolQuote;
}

/**
 * Mirror of `transport.EligibilityReason` (`pool_eligibility.go:59-69`). A value the
 * client has never seen must still render as prose, never as the raw token, so
 * `poolEligibilityCopy` has an explicit unknown branch instead of a `Record` that
 * TypeScript would happily let us index with a runtime surprise.
 */
export type PoolEligibilityReason =
  | 'sufficient'
  | 'insufficient_balance'
  | 'unknown_balance'
  | 'tier_gate'
  | 'feature_off';

/**
 * `transport.EligibilityCheck` as serialised at `pool_eligibility.go:118-138`, and it is
 * **optional** on every read: `poolEligibilityView` (`pooling_service.go:2863-2883`) returns a nil check
 * when the caller is not the pool's driver or the gate never ran, and `pool_handler.go:457`
 * serialises that as an absent `eligibility`. Absent is a third state, not "eligible"
 * and not "broke" — see `poolEligibilityCopy`.
 */
export interface PoolEligibility {
  eligible: boolean;
  reason?: PoolEligibilityReason | null;
  requiredKobo: Kobo;
  /** `*int64` on the server: null when the balance could not be read. */
  availableKobo?: Kobo | null;
  commissionKobo: Kobo;
  reservedKobo: Kobo;
  /** False means accepting reserves nothing — "no hold needed", not "zero held". */
  holdRequired?: boolean;
  /** Rate-card tier the hold was quoted from (`json:"commissionTier,omitempty"`). */
  commissionTier?: string;
  mode: 'enforce' | 'shadow';
}

export interface PoolInvite {
  id: string;
  poolId: string;
  createdBy?: string;
  status: InviteStatus;
  expiresAt: string;
  acceptedAt?: string | null;
  /** Cleartext, returned ONCE at creation. Do not persist or log it. */
  url?: string;
}

/** /mobility/pools/nearby entry: a Pool projection plus the caller's own state. */
export interface NearbyPool extends Pool {
  me?: { joined: boolean; eligible: boolean };
}

// ─── Response envelopes ───────────────────────────────────────────────────────

export interface PoolRead {
  pooling: Pool | null;
  /**
   * The CALLER's own handover PIN, and never anybody else's. `GET /mobility/rides/{id}/pooling`
   * sends it as a sibling of `pooling` for a caller holding an active seat
   * (backend `pool_handler.go:keyHandoverPin`); no participant object in `quote.participants`
   * carries one, which `poolingWire.ts` also enforces by stripping any `pin`-shaped key.
   * Absent for the host (her handover is the trip PIN), for the driver, and for a seat that has
   * been declined, withdrawn or voided.
   */
  handoverPin?: string;
}
export interface ConsentResult {
  pool: Pool;
  quote: PoolQuote;
}
export interface JoinResult {
  participant: PoolParticipant;
  pool: Pool;
  quote: PoolQuote;
  /**
   * The code this seat must read out to the driver, minted by the join INSERT. Sibling of
   * `participant` rather than a field on it — see PoolRead.handoverPin for the rule and
   * ride-share/seat/[tripId].tsx for where the rider app shows it.
   */
  handoverPin?: string;
}
export interface DecideResult {
  participant: PoolParticipant;
  pool: Pool;
  quote: PoolQuote;
  eligibility?: PoolEligibility;
}
export interface WithdrawResult {
  pool: Pool;
  quote: PoolQuote;
  releasedKobo: Kobo;
}
export interface CloseResult {
  pool: Pool;
  quote: PoolQuote;
}
export interface NearbyResult {
  pools: NearbyPool[];
}

/**
 * The caller's own seat row, as `GET /mobility/pools/mine` projects it.
 *
 * Deliberately four fields. `role` is what routes the rider: `primary` means they host the pool
 * (so the request queue is their screen), `joiner` means they hold a passenger seat (so the
 * handover code is). `state` can only ever be PENDING or APPROVED — the server excludes a
 * declined, withdrawn or voided seat from this read instead of showing a rider a seat they do not
 * hold. There is no money and no PIN here: the code comes from `getPoolSeat`, which scopes it to
 * its owner.
 */
export interface PoolSeat {
  id: string;
  role: ParticipantRole;
  state: ParticipantState;
  joinedAt: string;
}

export interface PoolSeatEntry {
  pool: Pool;
  seat: PoolSeat;
}

export interface MyPoolSeatsResult {
  seats: PoolSeatEntry[];
}
export interface InviteListResult {
  requests: PoolParticipant[];
}
export interface DriverPoolResult {
  pool: Pool;
  quote: PoolQuote;
  participants: PoolParticipant[];
  eligibility?: PoolEligibility;
}
export interface AcceptSharingResult {
  pool: Pool;
  eligibility?: PoolEligibility;
  driverVisible?: boolean;
}
export interface VerifyParticipantPinResult {
  verified: boolean;
  participant: PoolParticipant;
}
/** /mobility/rides/{id}/pooling/share — the server owns the projection (§79). */
export interface PoolShareSummary {
  text: string;
  areas: string[];
  headcount: number;
  etaDeltaS: number;
}
/** /mobility/pool-invites/{token} */
export interface InviteResolveResult {
  pool: Pool;
  invite: PoolInvite;
}

// ─── Request bodies (snake_case — the wire convention for writes) ─────────────

export interface ConsentBody {
  consented: boolean;
  /** The `checksum` the rider was shown; a mismatch refuses rather than charges. */
  quote_checksum?: string;
  expected_version?: number;
}

export interface JoinBody {
  pickup: PoolPlace;
  dest: PoolPlace;
  /**
   * Optional because the server makes it optional (`poolJoinBody.ExpectedVersion *int64`) and its seat
   * CAS tolerates a null (`AND ($2::bigint IS NULL OR state_version = $2)`, pooling_service.go:2605).
   * A missing version cannot over-fill a pool — `state='OPEN' AND seats_taken < seats_total` is inside
   * the same UPDATE — it only gives up the client-side "re-decide against the new numbers" hint.
   * Contract `required` was relaxed to `[pickup, dest]` to match; the offer screen has cases where no
   * version can be known (a link with no `v`, pool absent from the discovery window).
   */
  expected_version?: number;
  invite_token?: string;
}

export interface DecideBody {
  decision: 'approved' | 'declined';
  expected_version: number;
  reason?: string;
}

export interface WithdrawBody {
  expected_version?: number;
  reason?: string;
}

export interface CloseBody {
  expected_version?: number;
  close_reason?: 'OWNER_CLOSED' | 'LAST_SEAT';
}

export interface CreateInviteBody {
  note?: string;
  ttl_seconds?: number;
}

export interface AcceptSharingBody {
  expected_version?: number;
  seats_offered?: number;
  max_detour_m?: number;
  max_detour_s?: number;
}

export interface DeclineSharingBody {
  reason?: string;
}

/** Join preview query — coordinates only, never an address string. */
export interface PreviewQuery {
  pickupLat: number;
  pickupLng: number;
  dropoffLat: number;
  dropoffLng: number;
}

export interface NearbyQuery {
  lat: number;
  lng: number;
  radiusM?: number;
  limit?: number;
}

// ─── View models (what the screens render) ────────────────────────────────────

/** One row of the participant roster. Money fields are copies, never products. */
export interface PoolShareRow {
  id: string;
  name: string;
  initials: string;
  role: ParticipantRole;
  state: ParticipantState;
  isMe: boolean;
  /** Server's own label for the pickup, already approximated. */
  area: string;
  /** Metres along the route — see `PoolParticipant.pickupM`; null means unprojected. */
  pickupM?: number | null;
  dueKobo: Kobo;
  shareKobo: Kobo;
  bonusKobo: Kobo;
  initialKobo: Kobo;
  authorisedMaxKobo: Kobo;
  paymentMethod: PoolPaymentMethod;
  receiptRef?: string | null;
}

/** Whose solo price a disclosure figure actually is. See wpE-invites-and-solo-reference.md. */
export type PoolReferenceScope = 'participant' | 'own_leg' | 'organiser';

/** The disclosure pair from §11 item 3: what you pay vs what solo would cost. */
export interface PoolDisclosure {
  dueKobo: Kobo;
  /** The number rendered as "Same route, solo" — this rider's own leg where possible. */
  soloReferenceKobo: Kobo;
  /** Which of the two solo prices `soloReferenceKobo` is. */
  soloScope: PoolReferenceScope;
  /** The quote-level reference, verbatim from the server, shown as the pool line. */
  poolSoloReferenceKobo?: Kobo;
  bonusKobo: Kobo;
  /** True when any solo figure exists to render; false shows "Not available". */
  hasSoloReference: boolean;
}

export interface PoolMoneySummary {
  grossKobo: Kobo;
  feeKobo: Kobo;
  netKobo: Kobo;
  primaryKobo: Kobo;
  reservedKobo: Kobo;
  checksum: string;
}

export type LatLngInput = LatLng;
