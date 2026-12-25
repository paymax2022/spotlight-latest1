import React, { useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import PrimaryButton from '@/components/PrimaryButton';
import MobilityEdgeState from '@/features/mobility/components/MobilityEdgeState';
import TripPinDisplay from '@/features/mobility/components/TripPinDisplay';
import { errKind } from '@/features/mobility/utils/errKind';
import { POOLING_ENABLED } from '@/features/mobility/constants/mobility.constants';
import { poolErrorMessage, toPoolError } from '@/features/mobility/api/pooling.api';
import { myPoolRow, poolReaderHosts, poolStateLabel } from '@/features/mobility/utils/poolingWire';
import { formatNaira } from '@/features/mobility/utils/mobilityFormatters';
import { useMyPoolSeats, usePoolSeat, useWithdrawPool } from '@/features/mobility/hooks/usePooling';
import type { PoolState } from '@/features/mobility/types/pooling';

/**
 * A commuter's own seat (side B, after joining).
 *
 * This screen exists because of one measured break: the join handler used to `router.replace`
 * onto `/mobility/trip/[id]`, which is the ORGANISER's trip screen — `GetTrip` answers 403 to
 * anyone who is neither the rider on `trips.rider_id` nor the assigned driver
 * (`mobility_service.go:530-540`), and `replace` removed the offer screen behind it. A commuter
 * who joined successfully therefore landed on a dead end with no way back and, worse, with the
 * one thing they needed for the kerb — the handover PIN — never shown at all.
 *
 * What it shows now comes from `GET /mobility/rides/{id}/pooling`, the read a joiner IS
 * authorised for: the pool's state, and `handoverPin`, which the server scopes to the seat's
 * owner only. Nothing here derives a figure: no arithmetic on money, no invented ETA, and the
 * roster is not repeated (the offer screen already showed who was aboard).
 *
 * The same URL also answers for the organiser, because the read is authorised for the rider on the
 * trip — so the screen branches (see `HOST_COPY` and the `hosts` guard below) instead of showing a
 * host a passenger's handover code, a passenger's "waiting for the host" sentence, and a leave action
 * the server refuses her in every state.
 */
const STATE_COPY: Record<PoolState, { title: string; hint: string }> = {
  OPEN: {
    title: 'Waiting for the host to admit you',
    hint: 'Keep this PIN ready. The driver asks for it when you get in.',
  },
  CONFIRMED: {
    title: 'Your seat is confirmed',
    hint: 'Read this PIN to the driver when you get in.',
  },
  IN_TRIP: {
    // A pool reaches IN_TRIP on the FIRST verified handover, and a run boards commuters one at a
    // time, so this screen cannot know whether the reader is already aboard — trip_pool_participants
    // has decided_at, joined_at, left_at and paid_at, but no boarding column. The words therefore
    // describe the ride, and the PIN sentence is conditional instead of a claim about the seat.
    title: 'This ride is on the road',
    hint: 'Still at the kerb? Read this PIN to the driver when they reach your pickup.',
  },
  SETTLED: {
    title: 'This ride has finished',
    hint: 'Your share was settled with the ride.',
  },
  CANCELLED: {
    title: 'This shared ride was cancelled',
    hint: 'Nothing was charged for your seat.',
  },
};

/**
 * The states a seat may still be given up from, and what to say where it cannot.
 *
 * This mirrors the server's mandate rather than restyling it: `WithdrawFromPool` refuses anything
 * outside OPEN and CONFIRMED ("a ride already on the road cannot be unpooled",
 * pooling_service.go:3454), and the local mock this app's tests rehearse against answers the same
 * 409 (pooling.mock.ts:399). Before rank 13 wrote IN_TRIP, the riding case could not arrive, so
 * the screen could get away with a button that was merely disabled after the fact — settled or
 * cancelled. Now a commuter in a moving car met a live "Leave this ride" that spent two taps and
 * returned a refusal. An action the rail cannot honour is not offered, and the reason is said: a
 * greyed button with no sentence is how a rider discovers a rule while standing at a pickup.
 */
const LEAVE_STATES: PoolState[] = ['OPEN', 'CONFIRMED'];

const NO_LEAVE_COPY: Partial<Record<PoolState, string>> = {
  IN_TRIP: "This ride is on the road, so the seat can't be given up from here any more. Tell the driver at the kerb, or contact support.",
  SETTLED: "This ride has finished and the seat was settled with it, so there is nothing left to leave.",
  CANCELLED: 'This shared ride was cancelled, so the seat is already released.',
};

/**
 * What the same read says when the reader is the person who OPENED the ride.
 *
 * One string per state, not a `{title, hint}` pair: `poolingStateLabel.test.ts` locates the commuter
 * map by the text `IN_TRIP: {`, and a second nested map placed in front of it would move that anchor
 * while looking like an innocent copy change. Plain values cannot match the anchor, so both maps can
 * live in this file.
 *
 * The sentences exist because the commuter copy is not merely wrong for a host, it is wrong in the
 * direction that strands her: "Waiting for the host to admit you" describes a decision she is on the
 * other side of, and the PIN block below tells her to wait for a code the server will never mint.
 */
const HOST_COPY: Record<PoolState, string> = {
  OPEN: 'You opened this ride, so the next move is yours. Requests are waiting on your answer, not the other way round.',
  CONFIRMED: 'Everyone with a seat has been admitted and the driver said yes. Nothing is needed from you until the ride starts.',
  IN_TRIP: 'This ride is on the road. Each passenger gives the driver their own seat code; you give the trip PIN.',
  SETTLED: 'This ride has finished, and every seat settled with it.',
  CANCELLED: 'This shared ride was called off. Nobody was charged for a seat.',
};

export default function RideShareSeatScreen() {
  const params = useLocalSearchParams<{ tripId?: string; seatId?: string }>();
  const tripId = params.tripId;
  const seat = usePoolSeat(tripId, { poll: true });
  // `poll: false`, because this screen's own read is the one that has to stay fresh. It is the second
  // way to learn that the reader opened this ride — the only projection keyed by the CALLER rather
  // than by the pool — and it shares the feed's cached query, so arriving from the feed costs no
  // request at all.
  const mySeats = useMyPoolSeats({ poll: false });
  const pool = seat.data?.pooling ?? null;
  const handoverPin = seat.data?.handoverPin ?? '';
  const withdraw = useWithdrawPool(pool?.id, tripId);
  const [leaveArmed, setLeaveArmed] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);

  // `replace`, not `back`, on purpose. A commuter can arrive here from an invite link
  // (ride-share/invite/[token] → offer → this screen), and going back through that history re-runs the
  // invite resolve on a token the join has already consumed, which answers 410. Replacing lands every
  // route on the same sane screen. The feed re-reads `pools/mine` on mount, so the list is current.
  const toFeed = () => router.replace('/mobility/ride-share');

  if (!POOLING_ENABLED) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Your seat" onBack={toFeed} />
        <StateView
          kind="empty"
          title="Shared rides aren't available yet"
          message="Solo rides work exactly as before."
          actionLabel="Back"
          onAction={toFeed}
        />
      </SafeAreaView>
    );
  }

  if (seat.isError) {
    // POOL_NOT_AUTHORIZED is not a fault to report — it is the honest answer to "your seat is
    // gone" (declined, withdrawn, or the pool was voided), and it needs a way forward, not an error.
    const refused = toPoolError(seat.error).code === 'POOL_NOT_AUTHORIZED';
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Your seat" onBack={toFeed} />
        {refused ? (
          <StateView
            kind="empty"
            title="You no longer hold a seat"
            message="The host declined the request, or the ride stopped taking passengers. You were not charged."
            actionLabel="Find another shared ride"
            onAction={toFeed}
          />
        ) : (
          <MobilityEdgeState
            kind={errKind(seat.error)}
            actionLabel="Retry"
            onAction={() => seat.refetch()}
          />
        )}
      </SafeAreaView>
    );
  }

  if (!pool) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Your seat" onBack={toFeed} />
        {seat.isLoading ? (
          <StateView kind="loading" message="Loading your seat…" />
        ) : (
          <StateView
            kind="empty"
            title="No shared ride on this trip"
            message="This booking is a solo ride, so there is no seat to show."
            actionLabel="Browse shared rides"
            onAction={toFeed}
          />
        )}
      </SafeAreaView>
    );
  }

  const copy = STATE_COPY[pool.state] ?? STATE_COPY.OPEN;

  // The caller's own row, found by the participant id the server handed THEM (at join time, or on
  // `pools/mine`). Their `paymentMethod` is the whole pool's rail and their `dueKobo` is the live
  // manifest figure — so this is the one place the seat screen may show a number.
  const mine = myPoolRow(pool, params.seatId);

  // A rider who OPENED this ride can still land here: a stale feed card, a notification, a link. She is
  // then not a commuter whose code is late — she is a host with no code to wait for. `poolReaderHosts`
  // is the only honest way to tell, because no fact about the pool separates the two: every roster has
  // exactly one `primary` row, so the question has to be asked about this caller's own seat.
  const hosts = poolReaderHosts({ mineRole: mine?.role, seats: mySeats.data?.seats, tripId });

  if (hosts) {
    const hostDeadline = pool.joinDeadlineAt
      ? new Date(pool.joinDeadlineAt).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })
      : null;
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Your shared ride" onBack={toFeed} />
        <ScrollView contentContainerStyle={styles.body}>
          <View style={styles.statusCard} testID="seat-host-status">
            <Text style={styles.statusTitle}>You are hosting this ride</Text>
            <Text style={styles.statusBody}>{HOST_COPY[pool.state] ?? HOST_COPY.OPEN}</Text>
          </View>

          {/* The commuter's block below promises a code "as soon as the server records your seat". For
              a host that is a promise the server keeps by never answering it: her participant row is
              written without a PIN, because her handover IS the trip PIN. So this says which code she
              uses and where it lives, and links to the screen that shows it. */}
          <View style={styles.statusCard} testID="seat-host-pin">
            <Text style={styles.statusTitle}>Your handover code is your trip PIN</Text>
            <Text style={styles.statusBody}>
              Passengers each get a seat code of their own. You do not need one — the driver checks you
              with the same code you use to start this ride.
            </Text>
          </View>

          <View style={styles.card}>
            <Row label="Ride" value={`${pool.seatsTaken} of ${pool.seatsTotal} seats taken`} />
            {hostDeadline && pool.state === 'OPEN' ? <Row label="Joins close" value={hostDeadline} /> : null}
            <Row label="Pool reference" value={pool.id} mono />
          </View>

          <Text style={styles.fine}>
            There is no seat for you to give up on a ride you opened, so this screen has no leave
            button. Closing the ride releases every passenger and is on the next screen.
          </Text>

          {tripId ? (
            <PrimaryButton
              label="Manage who's riding"
              onPress={() => router.push({ pathname: '/mobility/trip/[id]/share', params: { id: tripId } })}
            />
          ) : null}
          {tripId ? (
            <PrimaryButton
              label="Show my trip PIN"
              variant="ghost"
              onPress={() => router.push({ pathname: '/mobility/trip/[id]/pin', params: { id: tripId } })}
            />
          ) : null}
          <PrimaryButton label="Done" onPress={toFeed} />
        </ScrollView>
      </SafeAreaView>
    );
  }

  const paysCash = String(mine?.paymentMethod ?? '') === 'cash';

  const deadline = pool.joinDeadlineAt
    ? new Date(pool.joinDeadlineAt).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })
    : null;

  const onLeave = () => {
    if (!leaveArmed) {
      setLeaveArmed(true);
      setLeaveError(null);
      return;
    }
    setLeaveError(null);
    withdraw.mutate(
      { expected_version: pool.stateVersion, reason: 'Rider left from the seat screen' },
      { onSuccess: toFeed, onError: (e) => setLeaveError(poolErrorMessage(e)) },
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Your seat" onBack={toFeed} />
      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.statusCard} testID="seat-status">
          <Text style={styles.statusTitle}>{copy.title}</Text>
          <Text style={styles.statusBody}>
            {pool.state === 'OPEN'
              // "Held, not charged" is only true on the wallet rail. A cash pool takes nothing from a
              // passenger at all — the platform's cut on a cash ride is reserved against the DRIVER
              // (`reserveCommission` → AccountCommissionHold → captureCommission, D-16), so telling a
              // cash rider their share was "held" promised a hold on money they had not committed.
              ? paysCash
                ? 'The host sees your request and can admit or decline it. You pay your share to the driver at the end of the ride — nothing is taken now.'
                : 'The host sees your request and can admit or decline it. Your share is set aside for this seat, and only taken when the ride finishes.'
              : `This ride is ${poolStateLabel(pool.state).toLowerCase()}.`}
          </Text>
        </View>

        {handoverPin ? (
          <TripPinDisplay pin={handoverPin} label="Your handover PIN" hint={copy.hint} />
        ) : (
          <StateView
            kind="empty"
            compact
            title="Your handover PIN isn't available yet"
            message="It appears as soon as the server records your seat. Pull to refresh, or go back to the ride list."
            actionLabel="Refresh"
            onAction={() => seat.refetch()}
          />
        )}

        <View style={styles.card}>
          {/* Only ever the server's own figure for this rider's row — `poolingNoClientMath` forbids
              deriving one, and without a `seatId` (a deep link straight to this screen) the row simply
              is not claimed and no amount is shown. */}
          {mine ? <Row label="Your share" value={formatNaira(mine.dueKobo)} emphasis /> : null}
          <Row label="Ride" value={`${pool.seatsTaken} of ${pool.seatsTotal} seats taken`} />
          {deadline && pool.state === 'OPEN' ? <Row label="Joins close" value={deadline} /> : null}
          <Row label="Pool reference" value={pool.id} mono />
        </View>

        <Text style={styles.fine}>
          Show this screen to nothing and no one but your driver. The PIN is yours alone — other
          passengers never see it, and it cannot be read off the ride's passenger list.
        </Text>

        {leaveError ? <Text style={styles.error}>{leaveError}</Text> : null}

        {LEAVE_STATES.includes(pool.state) ? (
          <PrimaryButton
            label={leaveArmed ? 'Tap again to confirm you are leaving' : 'Leave this ride'}
            onPress={onLeave}
            variant={leaveArmed ? 'danger' : 'ghost'}
            loading={withdraw.isPending}
          />
        ) : (
          <Text style={styles.fine} testID="seat-leave-note">
            {NO_LEAVE_COPY[pool.state] ?? 'This seat can no longer be changed from here.'}
          </Text>
        )}
        <PrimaryButton label="Done" onPress={toFeed} />
      </ScrollView>
    </SafeAreaView>
  );
}

function Row({ label, value, mono, emphasis }: { label: string; value: string; mono?: boolean; emphasis?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text
        style={[styles.rowValue, mono ? styles.mono : null, emphasis ? styles.rowValueStrong : null]}
        numberOfLines={1}
      >
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  body: { padding: Spacing.containerMargin, gap: Spacing.md, paddingBottom: Spacing.xl },
  statusCard: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceContainerLowest,
    padding: Spacing.md,
    gap: 4,
  },
  statusTitle: { ...Typography.labelLg, color: Colors.onSurface },
  statusBody: { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 19 },
  card: {
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceContainerLow,
    padding: Spacing.md,
    gap: Spacing.xs,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.md },
  rowLabel: { ...Typography.labelSm, color: Colors.onSurfaceVariant, flexShrink: 0 },
  rowValue: { ...Typography.labelSm, color: Colors.onSurface, flex: 1, textAlign: 'right' },
  rowValueStrong: { ...Typography.labelMd, color: Colors.primary },
  mono: { fontVariant: ['tabular-nums'] },
  fine: { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 17 },
  error: { ...Typography.labelSm, color: Colors.error },
});
