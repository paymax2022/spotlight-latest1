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
import { isPoolRefetchError, poolErrorMessage } from '../utils/poolingWire';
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
 * Any money mutation touches the manifest, the roster and (for a driver) the
 * queue, so all three are dropped rather than patched. A stale-version refusal
 * lands here too: the refresh IS the recovery.
 */
function usePoolInvalidation(poolId?: string, tripId?: string) {
  const qc = useQueryClient();
  return (refetchOnStale = true) => {
    qc.invalidateQueries({ queryKey: K('trip', tripId) });
    qc.invalidateQueries({ queryKey: K('driver', poolId) });
    qc.invalidateQueries({ queryKey: K('requests', poolId) });
    qc.invalidateQueries({ queryKey: K('preview', poolId) });
    qc.invalidateQueries({ queryKey: K('nearby') });
    if (refetchOnStale) void qc.refetchQueries({ queryKey: K('trip', tripId), type: 'all' });
  };
}

/** Refusals that mean "our copy is wrong": drop it and let the read re-render. */
function staleAwareErrorHandler(refresh: () => void) {
  return (e: unknown) => {
    if (isPoolRefetchError(e)) refresh();
    throw new Error(poolErrorMessage(e));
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
    onError: (e) => {
      throw new Error(poolErrorMessage(e));
    },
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
    onError: (e) => {
      throw new Error(poolErrorMessage(e));
    },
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
    onError: (e) => {
      throw new Error(poolErrorMessage(e));
    },
  });
}
