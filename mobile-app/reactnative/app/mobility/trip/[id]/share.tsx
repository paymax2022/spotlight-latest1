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
import {
  POOLING_ENABLED,
} from '@/features/mobility/constants/mobility.constants';
import {
  toPoolShareRows,
  toMoneySummary,
  poolErrorMessage,
} from '@/features/mobility/api/pooling.api';
import {
  usePool,
  useConsentToSharing,
  usePoolShareSummary,
  useCreateInvite,
  useRevokeInvite,
  useWithdrawPool,
  useClosePool,
} from '@/features/mobility/hooks/usePooling';
import type { PoolInvite } from '@/features/mobility/types/pooling';

/**
 * Rider A's shared-ride screen for an existing solo trip.
 *
 * Flow: consent → (pool exists) → invite / share link → roster → leave or close.
 * Consent is the gate on everything else: a trip A has not opted in shows no
 * roster and gets no link (the share endpoint answers POOL_CONSENT_REQUIRED).
 *
 * Money: every naira figure on this screen is read straight off the pool quote.
 * There is no per-seat division anywhere in this file.
 */
export default function TripShareScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const pool = usePool(id, { poll: true });
  const consent = useConsentToSharing(id);
  const summary = usePoolShareSummary(id);
  const invite = useCreateInvite(pool.data?.id);
  const revoke = useRevokeInvite(pool.data?.id);
  const withdraw = useWithdrawPool(pool.data?.id, id);
  const close = useClosePool(pool.data?.id, id);

  // The contract has no "list my invites" read for a rider — only PoolAdminDetail
  // carries invites (see /tmp/ride/requests/wpE-invites-and-solo-reference.md), so
  // the links A minted in this session are held here. A refresh does not invent rows.
  const [invites, setInvites] = useState<PoolInvite[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const p = pool.data;
  const rows = useMemo(() => toPoolShareRows(p?.quote), [p?.quote]);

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

  const onWithdraw = () => {
    if (!p) return;
    setError(null);
    // The version we are holding goes with the mutation; a refusal refreshes.
    withdraw.mutate(
      { expected_version: p.stateVersion, reason: 'Plans changed' },
      { onError: (e) => setError(poolErrorMessage(e)) },
    );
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
              <Text style={styles.p}>
                Other passengers heading the same way can join and pay their own share. Your fare is
                recalculated by Paymax when someone joins — you approve the number before it is
                charged. Declining keeps your trip exactly as booked.
              </Text>
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <PrimaryButton label="Allow riders to join" onPress={onConsent} loading={consent.isPending} />
            </View>
          ) : (
            <>
              <View style={styles.statRow}>
                <Stat label="State" value={p.state} />
                <Stat label="Seats filled" value={`${p.seatsTaken} of ${p.seatsTotal}`} />
                <Stat label="Seats you offered" value={`${p.maxSeatsOffered}`} />
              </View>

              {p.state === 'OPEN' ? (
                <View style={styles.card}>
                  <Text style={styles.h}>Invite companions</Text>
                  <Text style={styles.p}>
                    An invite link lets one person you name request a seat. Invites expire and can be
                    revoked; a request still needs the driver's approval.
                  </Text>
                  <PrimaryButton label="Create invite link" onPress={onInvite} loading={invite.isPending} />

                  {invites.length ? (
                    <View style={styles.invites}>
                      {invites.map((i) => (
                        <View key={i.id} style={styles.inviteRow} testID={`invite-${i.id}`}>
                          <View style={styles.inviteText}>
                            <Text style={styles.inviteStatus}>{i.status}</Text>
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
                      : `This shared ride is ${p.state.toLowerCase()}.`}
                </Text>
              )}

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
                <PrimaryButton
                  label="Leave this shared ride"
                  variant="ghost"
                  onPress={onWithdraw}
                  loading={withdraw.isPending}
                />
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
  actions: { gap: Spacing.sm },
  error: { ...Typography.labelSm, color: Colors.error },
});
