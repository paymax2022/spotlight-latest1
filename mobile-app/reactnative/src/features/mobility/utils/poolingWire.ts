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
  NearbyPool,
  Pool,
  PoolDisclosure,
  PoolError,
  PoolErrorCode,
  PoolMoneySummary,
  PoolParticipant,
  PoolQuote,
  PoolShareRow,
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
      data?: { error?: string; code?: PoolErrorCode; currentVersion?: number };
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
  out.code = isPoolErrorCode(e?.response?.data?.code) ? e.response!.data!.code : e?.code;
  out.status = e?.response?.status ?? e?.status;
  out.currentVersion = e?.response?.data?.currentVersion ?? e?.currentVersion;
  return out;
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
 * Roster rows for a participant list. Money values are the server's integers,
 * passed through untouched, so poolingShare.test.ts can assert equality with the
 * golden fixture.
 */
export function toPoolShareRows(quote?: PoolQuote | null, meId?: string): PoolShareRow[] {
  if (!quote) return [];
  return mapQuote(quote).participants.map((p) => ({
    id: p.id,
    name: p.displayName,
    initials: p.initials,
    role: p.role,
    state: p.state,
    isMe: Boolean(meId) && p.id === meId,
    // Only the approximation exists on a row; there is no address field to leak.
    area: p.pickupArea,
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
export function isPoolJoinable(pool?: Pool | null): boolean {
  return Boolean(pool && pool.state === 'OPEN' && pool.maxSeatsOffered > 0);
}
