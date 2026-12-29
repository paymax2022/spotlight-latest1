import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Share } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import PrimaryButton from '@/components/PrimaryButton';
import MobilityEdgeState from '@/features/mobility/components/MobilityEdgeState';
import PoolingParticipantRow from '@/features/mobility/components/PoolingParticipantRow';
import PoolingMoneyCard from '@/features/mobility/components/PoolingMoneyCard';
import PoolingNoticeBanner from '@/features/mobility/components/PoolingNoticeBanner';
import { errKind } from '@/features/mobility/utils/errKind';
import { formatNaira } from '@/features/mobility/utils/mobilityFormatters';
import {
  POOLING_ENABLED,
} from '@/features/mobility/constants/mobility.constants';
import {
  toPoolShareRows,
  toMoneySummary,
  poolErrorMessage,
  poolDecideErrorMessage,
  poolParticipantName,
  poolStateLabel,
  poolInviteLabel,
} from '@/features/mobility/api/pooling.api';
import {
  usePool,
  useConsentToSharing,
  usePoolShareSummary,
  useCreateInvite,
  useRevokeInvite,
  usePoolRequests,
  useDecidePoolRequest,
  useClosePool,
} from '@/features/mobility/hooks/usePooling';
import type { PoolInvite, PoolShareRow } from '@/features/mobility/types/pooling';

/**
 * Rider A's shared-ride screen for an existing solo trip.
 *
 * Flow: consent → (pool exists) → invite / share link → request queue → roster →
 * leave or close.
 * Consent is the gate on everything else: a trip A has not opted in shows no
 * roster and gets no link (the share endpoint answers POOL_CONSENT_REQUIRED).
 *
 * Money: every naira figure on this screen is read straight off the pool quote.
 * There is no per-seat division anywhere in this file. A request the quote does not
 * carry a row for yet falls back to the figures on the request itself, the same
 * fallback the driver screen uses (`app/mobility/driver/pool/[id].tsx:151-168`).
 */
export default function TripShareScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const pool = usePool(id, { poll: true });
  const consent = useConsentToSharing(id);
  const summary = usePoolShareSummary(id);
  const invite = useCreateInvite(pool.data?.id);
  const revoke = useRevokeInvite(pool.data?.id);
  const close = useClosePool(pool.data?.id, id);
  // The organiser is a decider, not an onlooker. `DecidePoolRequest` accepts the pool's
  // driver OR its organiser and records which one answered
  // (`backend/internal/transport/pooling_service.go:3182-3187`), and the rider rail mounts both
  // reads (`backend/internal/app/ride_pooling_routes.go:117-118`) — before this the queue was
  // reachable by API and invisible on the only screen A is ever on.
  const queue = usePoolRequests(pool.data?.id, { poll: pool.data?.state === 'OPEN' });
  const decide = useDecidePoolRequest(pool.data?.id, id);

  // The contract has no "list my invites" read for a rider — only PoolAdminDetail
  // carries invites (see /tmp/ride/requests/wpE-invites-and-solo-reference.md), so
  // the links A minted in this session are held here. A refresh does not invent rows.
  const [invites, setInvites] = useState<PoolInvite[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const p = pool.data;
  const rows = useMemo(() => toPoolShareRows(p?.quote), [p?.quote]);

  // The queue read drops the organiser's own row for a non-admin caller
  // (`pooling_service.go:3112-3114`), so everything listed here is somebody else asking.
  const requests = queue.data?.requests ?? [];
  const waiting = requests.filter((r) => r.state === 'PENDING');
  const answered = requests.filter((r) => r.state !== 'PENDING');
  // Deciding is refused once the pool leaves OPEN — 409 "its requests are already closed"
  // (`pooling_service.go:3189-3191`) — so the buttons only exist while they can work, and a
  // CONFIRMED pool still shows who asked.
  const canDecide = p?.state === 'OPEN';

  const rowFor = (r: (typeof requests)[number]): PoolShareRow =>
    rows.find((x) => x.id === r.id) ?? {
      id: r.id,
      name: poolParticipantName(r.displayName),
      initials: r.initials,
      role: r.role,
      state: r.state,
      isMe: false,
      area: r.pickupArea,
      pickupM: r.pickupM ?? null,
      dueKobo: r.dueKobo,
      shareKobo: r.shareKobo,
      bonusKobo: r.bonusKobo,
      initialKobo: r.initialKobo,
      authorisedMaxKobo: r.authorisedMaxKobo,
      paymentMethod: r.paymentMethod,
      receiptRef: r.receiptRef ?? null,
    };

  // "Your share changed" comes off the poll, not a push (D-18): remember the
  // number we last showed and compare it with the number we are shown next.
  const lastShown = useRef<number | null>(null);
  const [previous, setPrevious] = useState<number | null>(null);
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  useEffect(() => {
    const next = p?.quote?.primaryDueKobo;
    if (typeof next !== 'number') return;
    if (lastShown.current !== null && lastShown.current !== next) setPrevious(lastShown.current);
    lastShown.current = next;
  }, [p?.quote?.primaryDueKobo]);

  if (!POOLING_ENABLED) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Trip" />
        <StateView kind="empty" title="Nothing to see here" message="This trip is a solo ride." />
      </SafeAreaView>
    );
  }

  const onConsent = () => {
    setError(null);
    consent.mutate(
      { consented: true },
      {
        onSuccess: () => pool.refetch(),
        onError: (e) => setError(poolErrorMessage(e)),
      },
    );
  };

  const onInvite = () => {
    if (!p) return;
    setError(null);
    invite.mutate(
      { note: 'Join my shared ride', ttl_seconds: 900 },
      {
        onSuccess: (created) => setInvites((prev) => [created, ...prev]),
        onError: (e) => setError(poolErrorMessage(e)),
      },
    );
  };

  const onDecide = (participantId: string, decision: 'approved' | 'declined') => {
    if (!p) return;
    setError(null);
    // The version we hold goes with the mutation (`DecideBody.expected_version`); if the
    // driver answered first the server answers POOL_STALE_VERSION or POOL_STATE_CONFLICT
    // ("that request was already answered", `pooling_service.go:3283-3285`) and the queue is
    // re-read, so A decides against the manifest that is actually current.
    decide.mutate(
      { participantId, body: { decision, expected_version: p.stateVersion } },
      {
        onError: (e) => {
          // Decide-context copy: three of these refusals are about the joiner's ceiling or the
          // driver's wallet, and A owns neither.
          setError(poolDecideErrorMessage(e));
          queue.refetch();
        },
      },
    );
  };

  const onRevoke = (inviteId: string) => {
    setError(null);
    revoke.mutate(inviteId, {
      onSuccess: (updated) => setInvites((prev) => prev.map((i) => (i.id === updated.id ? updated : i))),
      onError: (e) => setError(poolErrorMessage(e)),
    });
  };

  const onShareText = async () => {
    setBusy('share');
    setError(null);
    try {
      const s = await summary.mutateAsync();
      await Share.share({ message: s.text });
    } catch (e) {
      setError(poolErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const onClose = () => {
    if (!p) return;
    setError(null);
    close.mutate(
      { expected_version: p.stateVersion, close_reason: 'OWNER_CLOSED' },
      { onError: (e) => setError(poolErrorMessage(e)) },
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Shared ride" />
      {pool.isLoading ? (
        <StateView kind="loading" message="Loading your shared ride…" />
      ) : pool.isError ? (
        <MobilityEdgeState kind={errKind(pool.error)} actionLabel="Retry" onAction={() => pool.refetch()} />
      ) : (
        <ScrollView contentContainerStyle={styles.body}>
          {!p ? (
            <View style={styles.card}>
              <Text style={styles.h}>Share this ride</Text>
              {/* The sentence here used to promise "you approve the number before it is
                  charged". Nothing can deliver that from this screen: a trip that has not
                  consented has no pool and no quote at all
                  (`backend/internal/transport/pooling_service.go:1153-1155`), and the consent
                  checksum gate only runs when the client sends a checksum it could not have
                  obtained (`pooling_service.go:1861-1872`). Saying the number is shown is true;
                  saying A approves it before charge is not. */}
              <Text style={styles.p}>
                Other passengers heading the same way can join and pay their own share. When someone
                joins, Spotlight recalculates your share and this screen shows you the new number.
                Declining keeps your trip exactly as booked.
              </Text>
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <PrimaryButton label="Allow riders to join" onPress={onConsent} loading={consent.isPending} />
            </View>
          ) : (
            <>
              <View style={styles.statRow}>
                {/* Rank 13's rule, still live on this screen: `maxSeatsOffered` is the server's own
                    `seats_total − seats_taken` (`pooling_service.go:931-939`), so it counts what is
                    still on offer, never what the organiser asked for. Naming it "Seats you offered"
                    made a filled ride look like a mis-set limit. */}
                <Stat label="Status" value={poolStateLabel(p.state)} />
                <Stat label="Seats filled" value={`${p.seatsTaken} of ${p.seatsTotal}`} />
                <Stat label="Seats still open" value={`${p.maxSeatsOffered}`} />
              </View>

              {p.state === 'OPEN' ? (
                <View style={styles.card}>
                  <Text style={styles.h}>Invite companions</Text>
                  {/* The old copy said a request "still needs the driver's approval". The server
                      answers that question the other way: the organiser or the driver may decide,
                      and `decided_by` records which one
                      (`backend/internal/transport/pooling_service.go:3182-3187`). */}
                  <Text style={styles.p}>
                    An invite link lets one person you name request a seat. Invites expire and can be
                    revoked. You and the driver can each answer a request — whoever answers first
                    decides it.
                  </Text>
                  <PrimaryButton label="Create invite link" onPress={onInvite} loading={invite.isPending} />

                  {invites.length ? (
                    <View style={styles.invites}>
                      {invites.map((i) => (
                        <View key={i.id} style={styles.inviteRow} testID={`invite-${i.id}`}>
                          <View style={styles.inviteText}>
                            <Text style={styles.inviteStatus}>{poolInviteLabel(i.status)}</Text>
                            <Text style={styles.inviteUrl} numberOfLines={1}>{i.url ?? 'Link shown once at creation'}</Text>
                          </View>
                          {i.status === 'PENDING' && i.url ? (
                            <View style={styles.inviteActions}>
                              <Text style={styles.linkish} onPress={() => i.url && void Share.share({ message: i.url })}>
                                Send
                              </Text>
                              <Text style={styles.linkishDanger} onPress={() => onRevoke(i.id)}>
                                {revoke.isPending ? 'Revoking…' : 'Revoke'}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>
              ) : (
                <Text style={styles.closed}>
                  {p.closeReason === 'OWNER_CLOSED'
                    ? 'You closed this shared ride. Existing passengers keep their seats.'
                    : p.state === 'CONFIRMED'
                      ? 'All seats are confirmed — no new passengers can join.'
                      : `This shared ride is ${poolStateLabel(p.state).toLowerCase()}.`}
                </Text>
              )}

              {/* The organiser's own admission queue (see the hook above for the authority). It
                  renders after the pool leaves OPEN too — an answered list is the honest answer to
                  "what happened to the people who asked" — but the buttons do not, because the
                  server refuses a decide on a non-OPEN pool with 409. */}
              {requests.length > 0 || canDecide ? (
                <View style={styles.card}>
                  <Text style={styles.h}>Requests</Text>
                  {waiting.length === 0 ? (
                    <Text style={styles.p}>
                      {requests.length === 0
                        ? 'No one has asked to join yet. New requests appear here.'
                        : 'No one is waiting on a decision.'}
                    </Text>
                  ) : (
                    <View style={styles.roster}>
                      {!canDecide ? (
                        <Text style={styles.warn}>
                          This shared ride is {poolStateLabel(p.state).toLowerCase()}, so these requests can no
                          longer be answered here.
                        </Text>
                      ) : null}
                      {waiting.map((r) => (
                        <View key={r.id} style={styles.request} testID={`request-${r.id}`}>
                          <PoolingParticipantRow row={rowFor(r)} />
                          <Text style={styles.p}>
                            Gets in near {r.pickupArea || 'an unnamed area'}, out near{' '}
                            {r.dropoffArea || 'an unnamed area'} · pays {formatNaira(r.dueKobo)}
                          </Text>
                          {canDecide ? (
                            <View style={styles.rowActions}>
                              <PrimaryButton
                                label="Approve"
                                variant="primary"
                                fullWidth={false}
                                onPress={() => onDecide(r.id, 'approved')}
                                // Per-row, not per-mutation: one tap must not make every card
                                // spin, that reads as "all of them are being answered".
                                loading={decide.isPending && decide.variables?.participantId === r.id}
                                disabled={decide.isPending && decide.variables?.participantId !== r.id}
                              />
                              <PrimaryButton
                                label="Decline"
                                variant="secondary"
                                fullWidth={false}
                                onPress={() => onDecide(r.id, 'declined')}
                                loading={decide.isPending && decide.variables?.participantId === r.id}
                                disabled={decide.isPending && decide.variables?.participantId !== r.id}
                              />
                            </View>
                          ) : null}
                        </View>
                      ))}
                    </View>
                  )}
                  {answered.length > 0 ? (
                    <View style={styles.roster}>
                      <Text style={styles.fine}>
                        Already answered — whoever answered first decided these
                      </Text>
                      {answered.map((r) => (
                        <PoolingParticipantRow key={r.id} row={rowFor(r)} />
                      ))}
                    </View>
                  ) : null}
                </View>
              ) : null}

              {!noticeDismissed && previous !== null ? (
                <PoolingNoticeBanner
                  previousDueKobo={previous}
                  currentDueKobo={p.quote?.primaryDueKobo ?? 0}
                  reason="another passenger joined"
                  onDismiss={() => setNoticeDismissed(true)}
                />
              ) : null}

              {rows.length ? (
                <View style={styles.card}>
                  <Text style={styles.h}>On this ride</Text>
                  <View style={styles.roster}>
                    {rows.map((row) => (
                      <PoolingParticipantRow key={row.id} row={row} />
                    ))}
                  </View>
                </View>
              ) : null}

              <PoolingMoneyCard summary={toMoneySummary(p.quote)} />

              {error ? <Text style={styles.error}>{error}</Text> : null}

              <View style={styles.actions}>
                <PrimaryButton
                  label="Share ride details"
                  variant="secondary"
                  onPress={onShareText}
                  loading={busy === 'share'}
                />
                {/* No withdrawal here, and not because the screen forgot one. This route is the
                    organiser's share screen — every other affordance on it is organiser-only — and
                    the server refuses a primary's withdrawal in EVERY state:
                    `you opened this pool — close it instead of withdrawing` (pooling_service.go
                    :3423, after :3418's state guard). The button was therefore a guaranteed 409 with
                    a confirmation sheet in front of it, which is the class of bug e3e633c33 removed
                    from the seat screen. A commuter's exit is /mobility/ride-share/seat/[tripId];
                    the organiser's is "Stop new joins" below, and once the pool has left OPEN the
                    honest answer is that nothing on this screen can undo it — which the state line
                    above now says in words instead of as an enum. */}
                {p.state === 'OPEN' ? (
                  <PrimaryButton
                    label="Stop new joins"
                    variant="danger"
                    onPress={onClose}
                    loading={close.isPending}
                  />
                ) : null}
                <PrimaryButton label="Back to trip" variant="ghost" onPress={() => router.back()} />
              </View>
            </>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  body: { padding: Spacing.containerMargin, gap: Spacing.lg },
  card: { gap: Spacing.sm },
  h: { ...Typography.labelLg, color: Colors.onSurface },
  p: { ...Typography.bodyMd, color: Colors.onSurfaceVariant, lineHeight: 21 },
  statRow: { flexDirection: 'row', gap: Spacing.sm },
  stat: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceContainerLowest,
    padding: Spacing.sm,
  },
  statLabel: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  statValue: { ...Typography.labelMd, color: Colors.onSurface, marginTop: 2 },
  roster: { gap: Spacing.sm },
  invites: { gap: Spacing.sm, marginTop: Spacing.xs },
  inviteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    padding: Spacing.sm,
  },
  inviteText: { flex: 1 },
  inviteStatus: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  inviteUrl: { ...Typography.labelSm, color: Colors.onSurface },
  inviteActions: { alignItems: 'flex-end', gap: 4 },
  linkish: { ...Typography.labelSm, color: Colors.secondary },
  linkishDanger: { ...Typography.labelSm, color: Colors.error },
  closed: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  request: { gap: Spacing.xs },
  rowActions: { flexDirection: 'row', gap: Spacing.sm },
  warn: { ...Typography.labelSm, color: Colors.onWarning, lineHeight: 19 },
  fine: { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 19 },
  actions: { gap: Spacing.sm },
  error: { ...Typography.labelSm, color: Colors.error },
});
