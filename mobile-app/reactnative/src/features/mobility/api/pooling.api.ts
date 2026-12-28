// Typed data layer for shared rides (pooling). Mirrors mobility.api.ts: the same
// BASE, `unwrap`, `idemHeader` and mock-flag shape, so a screen reads both files
// the same way.
//
// IRON RULES honoured here:
//  • every kobo figure is SERVER-issued. This module copies values; it never
//    divides, multiplies, reduces or rounds one (guarded by
//    utils/__tests__/poolingNoClientMath.test.ts, design §8 "Mobile" row).
//  • writes carry a fresh Idempotency-Key header, and every mutation of the pool
//    row carries `expected_version` (contract header note, design §4).
//  • requests are snake_case, responses are camelCase. The mappers below are the
//    only place that assumption is encoded.
//  • no participant's exact address, phone or PIN survives mapping (§79), even
//    if a future server build sends more than the contract says it may.
//  • the caller's OWN handover code is the one value the contract does send, and it
//    arrives as a top-level `handoverPin` beside the pool — never inside a participant object,
//    which is what stripRaw (utils/poolingWire.ts) keeps true even if a build regresses.

import { mockAllowed } from '@/config/mockPolicy';
import { api } from '@/api/client';
import { POOLING_USE_MOCK } from '../constants/mobility.constants';
import { newIdempotencyKey } from '../utils/mobilityFormatters';
import {
  mapNearby,
  mapParticipant,
  mapPool,
  mapQuote,
} from '../utils/poolingWire';
import * as mock from '../mocks/pooling.mock';
import type {
  AcceptSharingResult,
  CloseBody,
  CloseResult,
  ConsentBody,
  ConsentResult,
  CreateInviteBody,
  DecideBody,
  DecideResult,
  DriverPoolResult,
  InviteListResult,
  InviteResolveResult,
  JoinBody,
  JoinResult,
  MyPoolSeatsResult,
  NearbyQuery,
  NearbyResult,
  Pool,
  PoolInvite,
  PoolParticipant,
  PoolQuote,
  PoolRead,
  PoolSeatEntry,
  PoolShareSummary,
  PreviewQuery,
  VerifyParticipantPinResult,
  WithdrawBody,
  WithdrawResult,
} from '../types/pooling';

// Same inert-in-staging rule as every mobility module (04-mobile §4.1).
const USE_MOCK = mockAllowed(process.env.EXPO_PUBLIC_POOLING_USE_MOCK, POOLING_USE_MOCK);

const BASE = '/api/v1';
const delay = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const unwrap = <T,>(res: { data: { data?: T } & T }): T => (res.data?.data ?? res.data) as T;
// Money mutations: the key is a HEADER, never a body field, and it is minted per
// call so a retry after a refusal is a new attempt rather than a replay.
const idemHeader = (key: string) => ({ headers: { 'Idempotency-Key': key } });

const poolPath = (poolId: string) => `${BASE}/mobility/pools/${poolId}`;
const ridePath = (tripId: string) => `${BASE}/mobility/rides/${tripId}`;

// ─── Pure wire logic lives in utils/poolingWire.ts ───────────────────────────
// It is re-exported here so a screen has one import path for the feature, and so
// `npm run test:mobility` (which has no Metro alias resolver) can exercise the
// mappers and refusal codes directly — the same split parcelWire.ts uses.

export {
  toPoolError,
  isPoolStaleError,
  isPoolFullError,
  isPoolRefetchError,
  poolErrorMessage,
  poolDecideErrorMessage,
  poolThrottleCopy,
  poolClockLabel,
  poolEligibilityCopy,
  poolMoneyLabel,
  poolParticipantName,
  poolStopOrder,
  poolStopLabel,
  poolStateLabel,
  poolInviteLabel,
  poolJoinBlocker,
  poolRideMovedWords,
  poolSeatNote,
  mapParticipant,
  mapQuote,
  mapPool,
  mapNearby,
  toPoolShareRows,
  toDisclosure,
  toMoneySummary,
  isPoolJoinable,
} from '../utils/poolingWire';

// ─── Rider A: consent, invites, roster, withdraw ──────────────────────────────

/**
 * Additive read: `pooling` is null for a solo trip (older clients ignore it). The organiser's
 * view — it deliberately drops the caller's seat credential that `getPoolSeat` keeps, because a
 * screen showing a roster has no business rendering a handover code.
 */
export async function getPoolForTrip(tripId: string): Promise<Pool | null> {
  const { pooling } = await getPoolSeat(tripId);
  return pooling;
}

/**
 * The same route, read as a commuter who holds a seat: the pool plus THEIR handover PIN.
 *
 * The code is copied off the envelope and nothing else — the pool underneath goes through the
 * same PIN-stripping mapper, so one commuter can never be handed another's code from here.
 */
export async function getPoolSeat(tripId: string): Promise<PoolRead> {
  if (USE_MOCK) {
    await delay();
    const res = mock.mockGetPoolSeat(tripId);
    return {
      pooling: mapPool(res.pooling),
      ...(res.handoverPin ? { handoverPin: res.handoverPin } : {}),
    };
  }
  const body = unwrap<PoolRead>(await api.get(`${ridePath(tripId)}/pooling`));
  const pin = typeof body?.handoverPin === 'string' ? body.handoverPin.trim() : '';
  return {
    pooling: mapPool(body?.pooling ?? null),
    ...(pin ? { handoverPin: pin } : {}),
  };
}

/**
 * A opts an existing solo trip into sharing. `consented: false` is a legitimate
 * answer that must not be retried, so the caller is told so by the response.
 */
export async function consentToSharing(tripId: string, input: Omit<ConsentBody, 'consented'> & { consented: boolean }): Promise<ConsentResult> {
  const body: ConsentBody = {
    consented: input.consented,
    ...(input.quote_checksum ? { quote_checksum: input.quote_checksum } : {}),
    ...(input.expected_version !== undefined ? { expected_version: input.expected_version } : {}),
  };
  if (USE_MOCK) {
    await delay();
    const res = mock.mockConsent(tripId, body);
    return { pool: mapPool(res.pool)!, quote: mapQuote(res.quote) };
  }
  const res = unwrap<ConsentResult>(
    await api.post(`${ridePath(tripId)}/pooling/consent`, body, idemHeader(newIdempotencyKey('pool-consent'))),
  );
  return { pool: mapPool(res.pool)!, quote: mapQuote(res.quote) };
}

/** Privacy-safe summary for a share link — the server owns the projection. */
export async function poolShareSummary(tripId: string): Promise<PoolShareSummary> {
  if (USE_MOCK) {
    await delay();
    return mock.mockShareSummary(tripId);
  }
  return unwrap<PoolShareSummary>(
    await api.post(`${ridePath(tripId)}/pooling/share`, {}, idemHeader(newIdempotencyKey('pool-share'))),
  );
}

export async function createInvite(poolId: string, input: CreateInviteBody = {}): Promise<PoolInvite> {
  if (USE_MOCK) {
    await delay();
    return mock.mockCreateInvite(poolId, input);
  }
  return unwrap<PoolInvite>(
    await api.post(`${poolPath(poolId)}/invites`, input, idemHeader(newIdempotencyKey('pool-invite'))),
  );
}

export async function revokeInvite(poolId: string, inviteId: string): Promise<PoolInvite> {
  if (USE_MOCK) {
    await delay();
    return mock.mockRevokeInvite(poolId, inviteId).invite;
  }
  const res = unwrap<{ invite: PoolInvite }>(await api.delete(`${poolPath(poolId)}/invites/${inviteId}`));
  return res.invite;
}

// ─── Commuter B: discovery, preview, join, withdraw ───────────────────────────

/** Nearby OPEN pools. Approximate areas only — never an exact address (§79). */
export async function nearbyPools(query: NearbyQuery): Promise<NearbyResult> {
  if (USE_MOCK) {
    await delay();
    return { pools: mock.mockNearby().pools.map(mapNearby) };
  }
  const res = unwrap<NearbyResult>(
    await api.get(`${BASE}/mobility/pools/nearby`, {
      params: { lat: query.lat, lng: query.lng, radiusM: query.radiusM, limit: query.limit },
    }),
  );
  return { pools: (res?.pools ?? []).map(mapNearby) };
}

/**
 * The caller's live seats — the recovery read.
 *
 * `nearbyPools` cannot serve this: it only lists OPEN pools with a free seat, so a commuter loses
 * their way back to their own handover code the moment the host admits them or closes the join
 * window. Each entry is the same PIN-stripped `Pool` projection the feed renders, plus exactly the
 * four seat fields the type declares; a seat the server no longer lists is not shown at all.
 */
export async function myPoolSeats(limit = 10): Promise<MyPoolSeatsResult> {
  if (USE_MOCK) {
    await delay();
    return { seats: mock.mockMySeats().seats.map((s) => ({ pool: mapPool(s.pool) as Pool, seat: s.seat })) };
  }
  const res = unwrap<MyPoolSeatsResult>(
    await api.get(`${BASE}/mobility/pools/mine`, { params: { limit } }),
  );
  const seats: PoolSeatEntry[] = [];
  for (const raw of res?.seats ?? []) {
    const pool = mapPool(raw?.pool);
    const seat = raw?.seat;
    if (!pool || !seat || !seat.id) continue;
    seats.push({
      pool,
      seat: {
        id: String(seat.id),
        role: seat.role === 'primary' ? 'primary' : 'joiner',
        state: seat.state === 'APPROVED' ? 'APPROVED' : 'PENDING',
        joinedAt: String(seat.joinedAt ?? ''),
      },
    });
  }
  return { seats };
}

/** What joining would cost *you*, before any commitment. Writes no row. */
export async function poolPreview(poolId: string, query: PreviewQuery): Promise<PoolQuote> {
  if (USE_MOCK) {
    await delay();
    return mapQuote(mock.mockPreview(poolId));
  }
  const res = unwrap<PoolQuote>(await api.get(`${poolPath(poolId)}/preview`, { params: query }));
  return mapQuote(res);
}

/** Request a seat. Atomic admission, then the commission reservation (D-16). */
export async function joinPool(poolId: string, input: JoinBody): Promise<JoinResult> {
  const body: JoinBody = {
    pickup: { lat: input.pickup.lat, lng: input.pickup.lng },
    dest: { lat: input.dest.lat, lng: input.dest.lng },
    // Rebuilt rather than copied so an absent version is a MISSING KEY, never `expected_version:
    // null`: the handler binds *int64, and while a null parses, an explicit null in a replayed
    // idempotent body is a different request from an omitted one to anything that hashes the body.
    ...(typeof input.expected_version === 'number' ? { expected_version: input.expected_version } : {}),
    ...(input.invite_token ? { invite_token: input.invite_token } : {}),
  };
  if (USE_MOCK) {
    await delay();
    const res = mock.mockJoin(poolId, body);
    return {
      participant: mapParticipant(res.participant),
      pool: mapPool(res.pool)!,
      quote: mapQuote(res.quote),
      ...(res.handoverPin ? { handoverPin: res.handoverPin } : {}),
    };
  }
  const res = unwrap<JoinResult>(
    await api.post(`${poolPath(poolId)}/join`, body, idemHeader(newIdempotencyKey('pool-join'))),
  );
  // `res.handoverPin` is read off the envelope, not off `res.participant`: the server sends it
  // as a sibling for exactly this reason, and mapParticipant would (correctly) strip a PIN.
  const pin = typeof res?.handoverPin === 'string' ? res.handoverPin.trim() : '';
  return {
    participant: mapParticipant(res.participant),
    pool: mapPool(res.pool)!,
    quote: mapQuote(res.quote),
    ...(pin ? { handoverPin: pin } : {}),
  };
}

export async function resolveInvite(token: string): Promise<InviteResolveResult> {
  if (USE_MOCK) {
    await delay();
    return mock.mockResolveInvite(token);
  }
  return unwrap<InviteResolveResult>(await api.get(`${BASE}/mobility/pool-invites/${encodeURIComponent(token)}`));
}

/** Leaving releases excess commission (golden: 58000 → 55000). */
export async function withdrawFromPool(poolId: string, input: WithdrawBody = {}): Promise<WithdrawResult> {
  const body: WithdrawBody = {
    ...(input.expected_version !== undefined ? { expected_version: input.expected_version } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
  };
  if (USE_MOCK) {
    await delay();
    return mock.mockWithdraw(poolId, body);
  }
  const res = unwrap<WithdrawResult>(
    await api.post(`${poolPath(poolId)}/withdraw`, body, idemHeader(newIdempotencyKey('pool-withdraw'))),
  );
  return { pool: mapPool(res.pool)!, quote: mapQuote(res.quote), releasedKobo: res.releasedKobo };
}

/** A stops new joins early; existing seats and holds are honoured (D-7/§117). */
export async function closePool(poolId: string, input: CloseBody = {}): Promise<CloseResult> {
  const body: CloseBody = {
    ...(input.expected_version !== undefined ? { expected_version: input.expected_version } : {}),
    ...(input.close_reason ? { close_reason: input.close_reason } : {}),
  };
  if (USE_MOCK) {
    await delay();
    return mock.mockClose(poolId, body);
  }
  const res = unwrap<CloseResult>(
    await api.post(`${poolPath(poolId)}/close`, body, idemHeader(newIdempotencyKey('pool-close'))),
  );
  return { pool: mapPool(res.pool)!, quote: mapQuote(res.quote) };
}

// ─── Driver ───────────────────────────────────────────────────────────────────

/** Accepting sharing reserves the commission in the same operation (§65). */
export async function acceptSharing(tripId: string, input: { expected_version?: number; seats_offered?: number; max_detour_m?: number; max_detour_s?: number } = {}): Promise<AcceptSharingResult> {
  if (USE_MOCK) {
    await delay();
    return mock.mockAcceptSharing(tripId, input);
  }
  const res = unwrap<AcceptSharingResult>(
    await api.post(`${BASE}/driver/trips/${tripId}/accept-sharing`, input, idemHeader(newIdempotencyKey('pool-accept'))),
  );
  return { pool: mapPool(res.pool)!, eligibility: res.eligibility, driverVisible: true };
}

/** Refusal leaves the solo trip and its assignment intact. */
export async function declineSharing(tripId: string, reason?: string): Promise<Pool | null> {
  if (USE_MOCK) {
    await delay();
    return mapPool(mock.mockDeclineSharing(tripId).pool);
  }
  const res = unwrap<{ pool: Pool }>(
    await api.post(
      `${BASE}/driver/trips/${tripId}/decline-sharing`,
      reason ? { reason } : {},
      idemHeader(newIdempotencyKey('pool-decline')),
    ),
  );
  return mapPool(res?.pool ?? null);
}

/** Full manifest for the driver: every stop, share and hold. */
export async function driverPool(poolId: string): Promise<DriverPoolResult> {
  if (USE_MOCK) {
    await delay();
    return mock.mockDriverPool(poolId);
  }
  const res = unwrap<DriverPoolResult>(await api.get(`${BASE}/driver/pools/${poolId}`));
  return {
    pool: mapPool(res.pool)!,
    quote: mapQuote(res.quote),
    participants: (res.participants ?? res.quote?.participants ?? []).map(mapParticipant),
    eligibility: res.eligibility,
  };
}

/** The PENDING admission queue — poll-refreshed, oldest first. */
export async function poolRequests(poolId: string): Promise<InviteListResult> {
  if (USE_MOCK) {
    await delay();
    return { requests: mock.mockRequests(poolId).requests.map(mapParticipant) };
  }
  const res = unwrap<InviteListResult>(await api.get(`${poolPath(poolId)}/requests`));
  return { requests: (res?.requests ?? []).map(mapParticipant) };
}

export async function decidePoolRequest(poolId: string, participantId: string, input: DecideBody): Promise<DecideResult> {
  const body: DecideBody = {
    decision: input.decision,
    expected_version: input.expected_version,
    ...(input.reason ? { reason: input.reason } : {}),
  };
  if (USE_MOCK) {
    await delay();
    const res = mock.mockDecide(poolId, participantId, body);
    return {
      participant: mapParticipant(res.participant),
      pool: mapPool(res.pool)!,
      quote: mapQuote(res.quote),
      eligibility: res.eligibility,
    };
  }
  const res = unwrap<DecideResult>(
    await api.post(
      `${poolPath(poolId)}/requests/${participantId}/decide`,
      body,
      idemHeader(newIdempotencyKey('pool-decide')),
    ),
  );
  return {
    participant: mapParticipant(res.participant),
    pool: mapPool(res.pool)!,
    quote: mapQuote(res.quote),
    eligibility: res.eligibility,
  };
}

/**
 * Per-participant handover PIN (D-8). The PIN is sent and forgotten: it is never
 * stored, rendered, logged or echoed, and refusals reuse the live solo
 * PIN_MISMATCH / PIN_LOCKED shape (422 / 429 / 423).
 */
export async function verifyParticipantPin(tripId: string, participantId: string, pin: string): Promise<VerifyParticipantPinResult> {
  if (USE_MOCK) {
    await delay();
    return mock.mockVerifyParticipantPin(participantId, pin);
  }
  return unwrap<VerifyParticipantPinResult>(
    await api.post(`${BASE}/driver/trips/${tripId}/pooling/participants/${participantId}/verify-pin`, { pin }),
  );
}
