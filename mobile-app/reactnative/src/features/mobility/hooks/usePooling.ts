// React Query hooks for shared rides. Mirrors useMobility.ts: declarative
// screens, invalidation on mutation, never `setQueryData` for money.
//
// Two rules the contract forces and this file owns:
//  1. Every pool-row mutation sends `expected_version` (the caller's observed
//     `pool.stateVersion`) plus a fresh Idempotency-Key header — minted per call
//     inside the api module, so a retry after a refusal is a new attempt.
//  2. POOL_STALE_VERSION / POOL_FULL / POOL_STATE_CONFLICT are NEVER blind
//     retries. The pool moved under us, so the cached copy is wrong: the query is
//     invalidated, the caller re-reads, re-renders the new numbers and decides
//     again. Design §6: "refetch and re-decide, do not retry the same body".
//
// D-18: phase 1 has no pooling websocket message type. Pool state arrives on the
// existing REST poll, at the same 5 s cadence the driver offer poll uses.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MOBILITY_KEY, POOLING_KEY, POOLING_ENABLED, POOLING_POLL_MS } from '../constants/mobility.constants';
import * as pool from '../api/pooling.api';
import { isPoolRefetchError } from '../utils/poolingWire';
import type {
  CloseBody,
  ConsentBody,
  CreateInviteBody,
  DecideBody,
  JoinBody,
  NearbyQuery,
  PreviewQuery,
} from '../types/pooling';

const K = (...parts: unknown[]) => [MOBILITY_KEY, POOLING_KEY, ...parts];

/** Nothing pooling-related renders when the flag is off (design §7). */
export function usePoolingEnabled(): boolean {
  return POOLING_ENABLED;
}

// ─── Reads ────────────────────────────────────────────────────────────────────

/** The trip's pool, or null while it is solo. Polls while the ride is live. */
export function usePool(tripId?: string, options?: { poll?: boolean; enabled?: boolean }) {
  return useQuery({
    queryKey: K('trip', tripId),
    queryFn: () => pool.getPoolForTrip(tripId as string),
    enabled: POOLING_ENABLED && Boolean(tripId) && (options?.enabled ?? true),
    refetchInterval: options?.poll ? POOLING_POLL_MS : false,
    staleTime: 2_000,
  });
}

/**
 * The seat read for a commuter: the pool AND their own handover PIN.
 *
 * Polling is the point, not a nicety. Between joining and standing at the kerb the organiser may
 * approve or decline the request, and the rider needs to see both the change and the code that
 * survives it on one screen. `staleTime` matches `usePool` so a back-navigating rider re-reads
 * rather than trusting a cached credential.
 */
export function usePoolSeat(tripId?: string, options?: { poll?: boolean; enabled?: boolean }) {
  return useQuery({
    queryKey: K('seat', tripId),
    queryFn: () => pool.getPoolSeat(tripId as string),
    enabled: POOLING_ENABLED && Boolean(tripId) && (options?.enabled ?? true),
    refetchInterval: options?.poll ? POOLING_POLL_MS : false,
    staleTime: 2_000,
  });
}

/** Discovery feed. Server-side filtered; the client hides nothing (§79). */
export function useNearbyPools(query?: NearbyQuery, options?: { poll?: boolean }) {
  return useQuery({
    queryKey: K('nearby', query?.lat, query?.lng, query?.radiusM, query?.limit),
    queryFn: () => pool.nearbyPools(query as NearbyQuery),
    enabled: POOLING_ENABLED && Boolean(query),
    refetchInterval: options?.poll ? POOLING_POLL_MS : false,
    staleTime: 5_000,
  });
}

/**
 * The rider's own live seats — what the feed shows as "Your shared rides".
 *
 * Polling is on by default here for a different reason than `usePoolSeat`: this read is the only
 * way back to a seat once it stops being discoverable, so it has to notice the host's decision
 * while the rider is looking at it. It is gated on POOLING_ENABLED alone, matching the server,
 * which mounts the route on the master flag and NOT on the discovery dial.
 */
export function useMyPoolSeats(options?: { poll?: boolean; enabled?: boolean }) {
  return useQuery({
    queryKey: K('seats'),
    queryFn: () => pool.myPoolSeats(),
    enabled: POOLING_ENABLED && (options?.enabled ?? true),
    refetchInterval: options?.poll === false ? false : POOLING_POLL_MS,
    staleTime: 2_000,
  });
}

/** No row is written and no hold is taken; re-runs when the stops change. */
export function usePoolPreview(poolId?: string, stops?: PreviewQuery) {
  return useQuery({
    queryKey: K('preview', poolId, stops),
    queryFn: () => pool.poolPreview(poolId as string, stops as PreviewQuery),
    enabled: POOLING_ENABLED && Boolean(poolId && stops),
    staleTime: 15_000,
  });
}

export function useInviteResolve(token?: string) {
  return useQuery({
    queryKey: K('invite', token),
    queryFn: () => pool.resolveInvite(token as string),
    enabled: POOLING_ENABLED && Boolean(token),
    staleTime: 30_000,
    retry: 1,
  });
}

/** Driver's admission queue — poll-refreshed, oldest first. */
export function usePoolRequests(poolId?: string, options?: { poll?: boolean }) {
  return useQuery({
    queryKey: K('requests', poolId),
    queryFn: () => pool.poolRequests(poolId as string),
    enabled: POOLING_ENABLED && Boolean(poolId),
    refetchInterval: options?.poll ? POOLING_POLL_MS : false,
    staleTime: 2_000,
  });
}

export function useDriverPool(poolId?: string, options?: { poll?: boolean }) {
  return useQuery({
    queryKey: K('driver', poolId),
    queryFn: () => pool.driverPool(poolId as string),
    enabled: POOLING_ENABLED && Boolean(poolId),
    refetchInterval: options?.poll ? POOLING_POLL_MS : false,
    staleTime: 2_000,
  });
}

// ─── Shared invalidation ──────────────────────────────────────────────────────

/**
 * Any money mutation touches the manifest, the roster, the caller's own seat
 * view and (for a driver) the queue, so all of them are dropped rather than patched.
 * A stale-version refusal
 * lands here too: the refresh IS the recovery.
 */
function usePoolInvalidation(poolId?: string, tripId?: string) {
  const qc = useQueryClient();
  return (refetchOnStale = true) => {
    qc.invalidateQueries({ queryKey: K('trip', tripId) });
    qc.invalidateQueries({ queryKey: K('seat', tripId) });
    qc.invalidateQueries({ queryKey: K('driver', poolId) });
    qc.invalidateQueries({ queryKey: K('requests', poolId) });
    qc.invalidateQueries({ queryKey: K('preview', poolId) });
    qc.invalidateQueries({ queryKey: K('nearby') });
    // Every mutation changes whether the rider still holds the seat, and the seat list is the
    // recovery path — a feed that still offers a ride they just left is worse than no feed.
    qc.invalidateQueries({ queryKey: K('seats') });
    if (refetchOnStale) void qc.refetchQueries({ queryKey: K('trip', tripId), type: 'all' });
  };
}

/**
 * Refusals that mean "our copy is wrong": drop the cached pool and let the read re-render.
 *
 * It deliberately does NOT throw. In @tanstack/query-core v5 an exception raised from `onError`
 * is caught, turned into `Promise.reject` on the mutation's own promise, and the caller's
 * `mutate(..., { onError })` still receives the ORIGINAL error (mutation.js:201-215) — so the
 * wrapped Error was never what a screen rendered, and every routine POOL_FULL or PIN_MISMATCH
 * also produced an unhandled rejection the app has no global handler for. Screens own their copy
 * through `poolErrorMessage`, which is what they already do at every pooling call site.
 */
function staleAwareErrorHandler(refresh: () => void) {
  return (e: unknown) => {
    if (isPoolRefetchError(e)) refresh();
  };
}

// ─── Rider A ──────────────────────────────────────────────────────────────────

/**
 * Consent opens the pool. A declined answer (`consented: false`) is recorded and
 * is never retried by the client, so the mutation surfaces it as success.
 */
export function useConsentToSharing(tripId?: string) {
  const refresh = usePoolInvalidation(undefined, tripId);
  return useMutation({
    mutationFn: (input: Omit<ConsentBody, 'consented'> & { consented: boolean }) =>
      pool.consentToSharing(tripId as string, input),
    onError: staleAwareErrorHandler(refresh),
    onSuccess: () => refresh(),
  });
}

export function usePoolShareSummary(tripId?: string) {
  return useMutation({
    mutationFn: () => pool.poolShareSummary(tripId as string),
  });
}

export function useCreateInvite(poolId?: string) {
  const refresh = usePoolInvalidation(poolId);
  return useMutation({
    mutationFn: (input: CreateInviteBody = {}) => pool.createInvite(poolId as string, input),
    onError: staleAwareErrorHandler(refresh),
  });
}

export function useRevokeInvite(poolId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (inviteId: string) => pool.revokeInvite(poolId as string, inviteId),
    onSuccess: () => qc.invalidateQueries({ queryKey: K('requests', poolId) }),
  });
}

/** A stops new joins early. Existing seats and holds are honoured. */
export function useClosePool(poolId?: string, tripId?: string) {
  const refresh = usePoolInvalidation(poolId, tripId);
  return useMutation({
    mutationFn: (input: CloseBody = {}) => pool.closePool(poolId as string, input),
    onError: staleAwareErrorHandler(refresh),
    onSuccess: () => refresh(),
  });
}

// ─── Commuter B ───────────────────────────────────────────────────────────────

export function useJoinPool(poolId?: string) {
  const refresh = usePoolInvalidation(poolId);
  return useMutation({
    mutationFn: (input: JoinBody) => pool.joinPool(poolId as string, input),
    // POOL_FULL / POOL_STALE_VERSION: the feed and the preview are both wrong
    // now, so they are re-read rather than re-posted.
    onError: staleAwareErrorHandler(() => {
      refresh(false);
    }),
    onSuccess: () => refresh(),
  });
}

export function useWithdrawPool(poolId?: string, tripId?: string) {
  const refresh = usePoolInvalidation(poolId, tripId);
  return useMutation({
    mutationFn: (input: { expected_version?: number; reason?: string } = {}) =>
      pool.withdrawFromPool(poolId as string, input),
    onError: staleAwareErrorHandler(refresh),
    onSuccess: () => refresh(),
  });
}

// ─── Driver ───────────────────────────────────────────────────────────────────

/** Accepting sharing and reserving the commission are one operation (§65). */
export function useAcceptSharing(tripId?: string, poolId?: string) {
  const refresh = usePoolInvalidation(poolId, tripId);
  return useMutation({
    mutationFn: (input: { expected_version?: number; seats_offered?: number; max_detour_m?: number; max_detour_s?: number } = {}) =>
      pool.acceptSharing(tripId as string, input),
    onError: staleAwareErrorHandler(refresh),
    onSuccess: () => refresh(),
  });
}

export function useDeclineSharing(tripId?: string, poolId?: string) {
  const refresh = usePoolInvalidation(poolId, tripId);
  return useMutation({
    mutationFn: (reason?: string) => pool.declineSharing(tripId as string, reason),
    onError: staleAwareErrorHandler(refresh),
    onSuccess: () => refresh(),
  });
}

export function useDecidePoolRequest(poolId?: string, tripId?: string) {
  const refresh = usePoolInvalidation(poolId, tripId);
  return useMutation({
    mutationFn: (input: { participantId: string; body: DecideBody }) =>
      pool.decidePoolRequest(poolId as string, input.participantId, input.body),
    // A lost race here means another decision landed first: re-read the queue and
    // let the driver decide against the current manifest.
    onError: staleAwareErrorHandler(refresh),
    onSuccess: () => refresh(),
  });
}

/**
 * Per-participant handover PIN (D-8). The PIN exists only inside this mutation's
 * variables: it is never cached, never written to a query key, never rendered.
 * 422 / 429 / 423 reuse the solo trip's existing PIN error copy.
 */
export function useVerifyParticipantPin(tripId?: string, poolId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { participantId: string; pin: string }) =>
      pool.verifyParticipantPin(tripId as string, input.participantId, input.pin),
    onSuccess: () => qc.invalidateQueries({ queryKey: K('driver', poolId) }),
    // PIN refusals carry throttle numbers the driver screen needs verbatim
    // (`poolThrottleCopy`); a throw here would only add an unhandled rejection.
  });
}
