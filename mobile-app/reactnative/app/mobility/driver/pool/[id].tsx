import React, { useEffect, useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import PrimaryButton from '@/components/PrimaryButton';
import TopUpWalletButton from '@/components/TopUpWalletButton';
import MobilityEdgeState from '@/features/mobility/components/MobilityEdgeState';
import TripPinInput from '@/features/mobility/components/TripPinInput';
import PoolingParticipantRow from '@/features/mobility/components/PoolingParticipantRow';
import PoolingMoneyCard from '@/features/mobility/components/PoolingMoneyCard';
import { errKind } from '@/features/mobility/utils/errKind';
import { formatNaira } from '@/features/mobility/utils/mobilityFormatters';
import { POOLING_ENABLED } from '@/features/mobility/constants/mobility.constants';
import {
  toPoolShareRows,
  toMoneySummary,
  poolErrorMessage,
  poolThrottleCopy,
  poolClockLabel,
  poolEligibilityCopy,
  poolParticipantName,
  poolStopOrder,
  poolStopLabel,
  poolStateLabel,
  toPoolError,
} from '@/features/mobility/api/pooling.api';
import {
  useDriverPool,
  usePoolRequests,
  useDecidePoolRequest,
  useAcceptSharing,
  useDeclineSharing,
  useVerifyParticipantPin,
} from '@/features/mobility/hooks/usePooling';
import type { PoolCloseReason, PoolErrorCode, PoolShareRow } from '@/features/mobility/types/pooling';

/**
 * Driver's shared-ride screen: the admission decision and the handover.
 *
 * Three things this screen must not fake:
 *  • Accepting sharing also reserves the commission (D-16, brief §65) — it is one
 *    server operation, so there is no "accept now, hold later" button here.
 *  • The queue is polled, not pushed: phase 1 carries no pooling websocket message
 *    (D-18), so a request appears the same way an offer does, at 5 s.
 *  • A PIN is typed and sent, never shown or stored. The server answers 422 (mismatch),
 *    429 (cooldown, with `retry_after_s`) and 423 (support lock) and this rail is the
 *    stricter of the two handover screens — the solo driver trip has no lock state at all.
 */

/** `PoolCloseReason` in words, so a closed pool explains itself instead of going blank. */
const CLOSE_LABEL: Record<PoolCloseReason, string> = {
  LAST_SEAT: 'every offered seat is filled',
  OWNER_CLOSED: 'the organiser closed the shared ride',
  ALL_DECLINED: 'you declined the waiting requests',
  EXPIRED: 'the join window closed',
  CANCELLED: 'the trip was cancelled',
  DRIVER_REPLACED: 'another driver took this trip',
};

/** Seconds remaining, or null when the clock cannot be trusted yet. */
function secondsLeft(iso: string, now: number): number | null {
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.round((at - now) / 1000));
}

export default function DriverPoolScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const detail = useDriverPool(id, { poll: true });
  const queue = usePoolRequests(id, { poll: true });
  const decide = useDecidePoolRequest(id, detail.data?.pool.tripId);
  const accept = useAcceptSharing(detail.data?.pool.tripId, id);
  const decline = useDeclineSharing(detail.data?.pool.tripId, id);

  const [error, setError] = useState<string | null>(null);
  // The code, not the prose: POOL_COMMISSION_UNFUNDED (402) is a known shortfall the
  // driver can fix on the wallet screen, POOL_ELIGIBILITY_UNKNOWN (422) is a failed
  // read that must be retried, not topped up (contract :361-363).
  const [acceptCode, setAcceptCode] = useState<PoolErrorCode | undefined>(undefined);
  const [pinFor, setPinFor] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  // DRV-08: 429 (a cooldown with a length the server names) and 423 (a lock only support
  // can clear) are different states with different exits, so they are not one boolean.
  const [pinLock, setPinLock] = useState<{ kind: 'cooldown' | 'locked'; until: number | null } | null>(null);
  const [pinHint, setPinHint] = useState<string | null>(null);
  // DRV-14: a verified handover confirms itself on the row at once, rather than waiting for the
  // next 5 s poll (D-18). What the answer carries is the participant's own view — `receiptRef` in
  // it is still null mid-ride, because the settlement reference (`pool:<poolId>:p:<participantId>`,
  // D-13) is written by the completion sweep, so the row reads "Handed over ✓" now and gains the
  // receipt line only once the ride has actually settled.
  const [handedOver, setHandedOver] = useState<Record<string, string | null>>({});
  const verifyPin = useVerifyParticipantPin(detail.data?.pool.tripId, id);

  // Two clocks need a second hand: the join window (DRV-15) and the PIN cooldown (DRV-08).
  const [now, setNow] = useState(() => Date.now());
  const deadlineAt = detail.data?.pool?.joinDeadlineAt ?? null;
  const ticking =
    Boolean(deadlineAt) || (pinLock?.kind === 'cooldown' && typeof pinLock.until === 'number');
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      // DRV-08: the cooldown releases the field by itself. Recovery used to be an
      // undiscoverable re-tap of the participant row; now it is a clock that runs out.
      if (pinLock?.kind === 'cooldown' && typeof pinLock.until === 'number' && pinLock.until <= at) {
        setPinLock(null);
        setPinHint(null);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [ticking, pinLock]);

  if (!POOLING_ENABLED) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Shared ride" onBack={() => router.back()} />
        <StateView kind="empty" title="Nothing to see here" message="This trip is a solo ride." />
      </SafeAreaView>
    );
  }

  const pool = detail.data?.pool;
  const rows = toPoolShareRows(pool?.quote);
  const requests = queue.data?.requests ?? [];
  const tripId = pool?.tripId;
  // Seats the vehicle could still take, as the server computed it (`seatsTotal -
  // seatsTaken` is the contract's own definition, so the field is read, not
  // derived — and `capacityRaw` stays uninterpreted here, per D-9).
  const seatsOffered = pool?.maxSeatsOffered ?? 0;

  // DRV-06: `contracts/transport.openapi.yaml:3235` promises PENDING rows, oldest first;
  // `pooling_service.go:3074-3079` answers everyone but the primary. Only an unanswered
  // request has a decision to make, so the card is filtered and the rest is listed apart.
  const waiting = requests.filter((r) => r.state === 'PENDING');
  const answered = requests.filter((r) => r.state !== 'PENDING');

  // Riders aboard the shared ride: the manifest minus the organiser's own row. A count, not a
  // subtraction of seats_taken, so it cannot disagree with what the driver can see below it.
  const aboard = rows.filter((r) => r.role !== 'primary' && r.state === 'APPROVED').length;
  // DRV-21: decide is refused unless the pool is OPEN (`pooling_service.go:3152-3154` answers 409
  // "its requests are already closed"). A CONFIRMED pool still lists who asked; what it must not do
  // is offer two buttons per row whose only possible answer is an error.
  const canDecide = pool?.state === 'OPEN';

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

  // DRV-11 / DRV-10 / DRV-18: absent, blocked and clear are three answers, and all three
  // are rendered. `poolEligibilityCopy` never leaks the raw enum and never turns a nil
  // figure into ₦0.
  const eligibilityCopy = poolEligibilityCopy(detail.data?.eligibility, formatNaira);

  const explain = (e: unknown) => {
    const err = toPoolError(e);
    setError(poolErrorMessage(e));
    setAcceptCode(err.code);
  };

  const onAccept = () => {
    if (!pool) return;
    setError(null);
    setAcceptCode(undefined);
    accept.mutate(
      { expected_version: pool.stateVersion, seats_offered: pool.seatsTotal },
      { onError: explain },
    );
  };

  const onDecline = () => {
    setError(null);
    setAcceptCode(undefined);
    decline.mutate('Not taking passengers on this run', { onError: explain });
  };

  const onDecide = (participantId: string, decision: 'approved' | 'declined') => {
    if (!pool) return;
    setError(null);
    decide.mutate(
      { participantId, body: { decision, expected_version: pool.stateVersion } },
      {
        onError: (e) => {
          // A lost race refreshes the queue; the driver then decides against the
          // manifest that is actually current, on a fresh idempotency key.
          explain(e);
          queue.refetch();
        },
      },
    );
  };

  const closePin = () => {
    setPinFor(null);
    setPin('');
    setPinError(null);
    setPinHint(null);
    setPinLock(null);
  };

  const openPin = (participantId: string) => {
    if (pinFor === participantId) {
      closePin();
      return;
    }
    setPinFor(participantId);
    setPin('');
    setPinError(null);
    setPinHint(null);
    setPinLock(null);
  };

  const onVerify = (participantId: string) => {
    if (!tripId) return;
    setPinError(null);
    setPinHint(null);
    verifyPin.mutate(
      { participantId, pin },
      {
        onSuccess: (res) => {
          setHandedOver((prev) => ({ ...prev, [participantId]: res?.participant?.receiptRef ?? null }));
          closePin();
        },
        onError: (e) => {
          const err = toPoolError(e);
          setPinError(poolErrorMessage(e));
          // DRV-08: the throttle numbers the backend shares (`retry_after_s` on 429,
          // `attempts_before_cooldown` on 422) say how the driver gets back to the field.
          setPinHint(poolThrottleCopy(e));
          // DRV-13: a refused PIN is cleared. Leaving four filled boxes in place lets the
          // same wrong digits be replayed straight into the 5-attempt cooldown.
          if (err.code === 'PIN_MISMATCH') setPin('');
          if (err.status === 423) {
            setPinLock({ kind: 'locked', until: null });
          } else if (err.status === 429) {
            setPinLock({
              kind: 'cooldown',
              until:
                typeof err.retryAfterS === 'number' ? Date.now() + Math.round(err.retryAfterS * 1000) : null,
            });
          }
        },
      },
    );
  };

  const cooldownLeft =
    pinLock?.kind === 'cooldown' && typeof pinLock.until === 'number'
      ? Math.max(0, Math.round((pinLock.until - now) / 1000))
      : null;
  const pinRefused = pinLock !== null && cooldownLeft !== 0;

  const joinLeft = deadlineAt ? secondsLeft(deadlineAt, now) : null;
  const pinRow = rows.find((r) => r.id === pinFor);
  // DRV-07: only approved seats are handovers, and their order comes from the server's
  // own route positions (`pickupM`), never from the row order the API happens to return.
  const stops = poolStopOrder(rows.filter((r) => r.state === 'APPROVED'));
  const pinStop = poolStopLabel(pinFor ? stops?.get(pinFor) : undefined);

  const isHandedOver = (row: PoolShareRow) =>
    row.state === 'APPROVED' && (Boolean(row.receiptRef) || row.id in handedOver);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Shared ride" onBack={() => router.back()} />
      {detail.isLoading ? (
        <StateView kind="loading" message="Loading the shared ride…" />
      ) : detail.isError || !pool ? (
        <MobilityEdgeState
          kind={errKind(detail.error)}
          actionLabel="Retry"
          onAction={() => detail.refetch()}
          message={detail.error ? poolErrorMessage(detail.error) : undefined}
        />
      ) : (
        <ScrollView contentContainerStyle={styles.body}>
          <View style={styles.head}>
            <Text style={styles.h}>{poolStateLabel(pool.state)}</Text>
            {/* `maxSeatsOffered` is the server's arithmetic on seats, not a promise that anybody can
                take one: it is `seats_total − seats_taken` (`pooling_service.go:931-939`), and the join
                rail additionally refuses anything that is not `OPEN` (`:263-266`). Under a header that
                already read "Cancelled" or "On the road", "· 2 still offered" told a driver to expect
                requests that the rail will never deliver, so the count is stated only while the pool
                can actually grow. */}
            <Text style={styles.p}>
              {pool.seatsTaken} of {pool.seatsTotal} seats taken
              {pool.state === 'OPEN' ? ` · ${seatsOffered} still offered` : ''}
            </Text>
            {pool.state === 'CONFIRMED' ? (
              <Text style={styles.p}>No more riders can join this one.</Text>
            ) : null}
            {/* DRV-15: the deadline is a countdown while it runs, and its absence is the
                normal pre-accept state, so it is explained rather than dropped. It speaks about
                NEW requests, so it belongs to an open pool only — a completed run with a live
                countdown under it reads as a clock that can still be waited out. */}
            {deadlineAt && pool.state === 'OPEN' ? (
              <Text style={styles.p}>
                Join window closes{' '}
                {new Date(deadlineAt).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })}
                {joinLeft === null
                  ? ''
                  : joinLeft > 0
                    ? ` · in ${poolClockLabel(joinLeft)}`
                    // An expired window is not the end of the road, and saying only "closed" made
                    // the Accept button below look pointless. Accepting re-arms it
                    // (`join_deadline_at = COALESCE($5, …)`), because the ride only becomes
                    // approachable when the driver says yes.
                    : !pool.driverConsentedAt
                      ? ' — it ran out while you were deciding. Accepting starts a fresh window.'
                      : ' — the window has closed, so no new rider can ask to join.'}
              </Text>
            ) : (
              <Text style={styles.p}>
                The join window opens when you accept sharing. Until then no one can add themselves to
                this trip.
              </Text>
            )}
            {!pool.driverConsentedAt ? (
              <Text style={styles.warn}>
                You have not accepted sharing yet, so no commission is reserved. Accepting reserves it in
                the same step; declining leaves the solo trip and its assignment untouched.
              </Text>
            ) : null}
          </View>

          {/* DRV-12: accepting needs an OPEN pool (`pool_driver_service.go:193-195` answers
              409 otherwise), so the buttons appear only when they can work. */}
          {!pool.driverConsentedAt && pool.state === 'OPEN' ? (
            <View style={styles.actions}>
              <PrimaryButton label="Accept sharing" onPress={onAccept} loading={accept.isPending} />
              <PrimaryButton
                label="Decline — keep it solo"
                variant="ghost"
                onPress={onDecline}
                loading={decline.isPending}
              />
            </View>
          ) : !pool.driverConsentedAt ? (
            <Text style={styles.warn}>
              This shared ride is {poolStateLabel(pool.state).toLowerCase()}
              {pool.closeReason ? ` — ${CLOSE_LABEL[pool.closeReason]}` : ', and the server gave no reason'}
              , so there is nothing left to accept or decline.
            </Text>
          ) : null}

          {/* DRV-20: saying yes used to be the last decision this screen offered. Declining is not
              only a pre-accept answer — `pool_driver_service.go:398-400` takes it while the pool is
              OPEN **or CONFIRMED** — so a driver who accepted and then found they could not carry
              passengers (or whose wallet could not fund the next hold) had no exit here at all and
              had to cancel the whole trip to stop sharing. This is the reversal, priced honestly:
              it cancels the POOL, voids every seat and releases the hold, and leaves the solo trip,
              its assignment and its booking escrow exactly as they were. */}
          {pool.driverConsentedAt && (pool.state === 'OPEN' || pool.state === 'CONFIRMED') ? (
            <View style={styles.gate} testID="pool-stop-sharing">
              <Text style={styles.p}>
                {aboard + waiting.length === 0
                  ? 'You accepted sharing, and nobody is on the shared ride yet — stopping it releases '
                    + 'whatever is held for you and leaves your trip exactly as it was.'
                  : `You accepted sharing, and ${aboard} ${aboard === 1 ? 'rider is' : 'riders are'} aboard `
                    + `${waiting.length > 0 ? `with ${waiting.length} waiting on a decision` : 'so far'}. `
                    + 'Stopping the shared ride now tells everyone on it that the ride is cancelled and '
                    + 'releases the commission held for them. Your own trip goes ahead as a solo ride.'}
              </Text>
              <PrimaryButton
                label="Stop sharing this ride"
                variant="danger"
                onPress={onDecline}
                loading={decline.isPending}
              />
            </View>
          ) : null}

          {/* DRV-10 / DRV-11: the money gate is always stated, in prose, with the action
              the reason actually points at. */}
          <View style={styles.gate}>
            <Text
              style={
                eligibilityCopy.tone === 'ok'
                  ? styles.p
                  : eligibilityCopy.tone === 'warn'
                    ? styles.warn
                    : styles.error
              }
            >
              <Text style={styles.gateHead}>{eligibilityCopy.head}</Text>
              {'\n'}
              {eligibilityCopy.detail}
            </Text>
            {detail.data?.eligibility ? (
              <Text style={styles.fine}>
                Held {formatNaira(detail.data.eligibility.reservedKobo)} of{' '}
                {formatNaira(detail.data.eligibility.commissionKobo)} commission
                {detail.data.eligibility.commissionTier ? ` · tier ${detail.data.eligibility.commissionTier}` : ''}
              </Text>
            ) : null}
            {eligibilityCopy.needsTopUp ? <TopUpWalletButton label="Top up wallet" /> : null}
            {eligibilityCopy.tone === 'error' ? (
              <PrimaryButton
                label="Retry the wallet check"
                variant="ghost"
                onPress={() => detail.refetch()}
                loading={detail.isFetching}
              />
            ) : null}
          </View>

          <View style={styles.card}>
            <Text style={styles.h}>Requests</Text>
            {waiting.length === 0 ? (
              <Text style={styles.p}>No one is waiting on a decision. New requests appear here.</Text>
            ) : (
              <View style={styles.roster}>
                {/* DRV-21: an expired join window or a full pool can still have a waiting row — the
                    rider asked in time, so answering is legitimate and the server allows it while
                    the pool is OPEN. What is NOT legitimate is offering the buttons once the pool
                    has moved past OPEN. */}
                {!canDecide ? (
                  <Text style={styles.warn}>
                    This shared ride is {poolStateLabel(pool.state).toLowerCase()}, so these requests can no longer be
                    answered here — everyone asked is already on the manifest below.
                  </Text>
                ) : null}
                {waiting.map((r) => (
                  <View key={r.id} style={styles.request}>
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
                          // Per-row, not per-mutation: `decide.isPending` alone made every waiting
                          // card spin for one tap, which reads as "all of them are being answered".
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
                <Text style={styles.fine}>Already answered — nothing more to do on these</Text>
                {answered.map((r) => (
                  <PoolingParticipantRow key={r.id} row={rowFor(r)} />
                ))}
              </View>
            ) : null}
          </View>

          <View style={styles.card}>
            <Text style={styles.h}>Manifest</Text>
            <View style={styles.roster}>
              {rows.map((row) => {
                const handed = isHandedOver(row);
                const ref = row.receiptRef ?? handedOver[row.id] ?? null;
                const isHost = row.role === 'primary';
                return (
                  <PoolingParticipantRow
                    key={row.id}
                    row={row}
                    actionLabel={
                      row.state !== 'APPROVED'
                        ? undefined
                        : isHost
                          ? 'Organiser — uses the trip PIN'
                          : handed
                            ? `Handed over ✓${ref ? ` · receipt ${ref}` : ''}`
                            : 'Needs handover PIN'
                    }
                    // DRV-22: the organiser's row is created WITHOUT a handover PIN
                    // (`pooling_service.go:1885-1895` — A's handover is `trips.trip_pin`, which the
                    // solo trip screen already checks), and no read ever sends a code for her seat.
                    // Opening the field here invited the driver to type the trip PIN into a rail that
                    // could never accept it, where every attempt counted: 5 wrong ones put that seat
                    // into a 15-minute cooldown and 15 locked it until support cleared it. The route
                    // now refuses a PIN-less row before counting, and the affordance is gone too.
                    onPress={
                      !isHost && row.state === 'APPROVED' && !handed ? () => openPin(row.id) : undefined
                    }
                  />
                );
              })}
            </View>
          </View>

          {pinFor ? (
            <View style={styles.card} testID="participant-pin-panel">
              {/* DRV-07: say whose seat this is before asking for four digits. */}
              <Text style={styles.h}>Handover PIN{pinRow ? ` — ${pinRow.name}` : ''}</Text>
              <Text style={styles.p}>
                {pinRow
                  ? `${pinStop ? `${pinStop}. ` : ''}Gets in near ${pinRow.area || 'an unnamed area'}. Ask ${
                      pinRow.name
                    } for the 4-digit PIN they set, in the car.`
                  : 'Ask this passenger for the 4-digit PIN they set, in the car.'}{' '}
                It is checked against the server — nothing is filled in for you, and a stored PIN is never
                shown or saved here.
              </Text>
              {pinHint ? <Text style={styles.fine}>{pinHint}</Text> : null}
              {pinRefused ? (
                <Text style={styles.warn}>
                  {pinLock?.kind === 'locked'
                    ? 'This handover PIN is locked. Support has to clear it — the ride itself is unaffected.'
                    : `Too many wrong attempts.${
                        typeof cooldownLeft === 'number' && cooldownLeft > 0
                          ? ` You can try again in ${poolClockLabel(cooldownLeft)}.`
                          : ' You can try again when the cooldown ends.'
                      }`}
                </Text>
              ) : (
                // DRV-19: `verify` mode has no reveal button — a commuter's digits must not
                // be readable over the driver's shoulder, and the field is not saved anywhere.
                <TripPinInput value={pin} onChange={setPin} mode="verify" error={pinError ?? undefined} />
              )}
              <View style={styles.pinActions}>
                <PrimaryButton
                  label="Verify PIN"
                  onPress={() => onVerify(pinFor)}
                  loading={verifyPin.isPending}
                  disabled={pin.length !== 4 || pinRefused}
                />
                {/* DRV-08: recovery from a lock is a visible step, not a secret re-tap. */}
                <PrimaryButton label="Choose another passenger" variant="ghost" onPress={closePin} />
              </View>
            </View>
          ) : null}

          <PoolingMoneyCard
            summary={toMoneySummary(pool.quote)}
            // DRV-03: the two server figures a driver needs to judge the decision, side by
            // side. A single "extra you earn" number is not on the wire (see the report).
            soloReferenceKobo={pool.quote?.soloReferenceKobo ?? null}
            note="Your net covers the riders already approved; each new approval is re-priced by the server. The solo line is this same trip with nobody sharing it."
          />

          {acceptCode === 'POOL_COMMISSION_UNFUNDED' || acceptCode === 'POOL_ELIGIBILITY_UNKNOWN' ? (
            <View style={styles.blocked} testID="pool-accept-blocked">
              <Text style={styles.fine}>
                {acceptCode === 'POOL_COMMISSION_UNFUNDED'
                  ? 'Nothing was reserved and the solo trip is unchanged. Top up, then accept again.'
                  : 'Your balance could not be read, so nothing was reserved. This is not a shortfall — try again.'}
              </Text>
              {acceptCode === 'POOL_COMMISSION_UNFUNDED' ? (
                <TopUpWalletButton label="Top up wallet" />
              ) : (
                <PrimaryButton label="Try again" variant="ghost" onPress={onAccept} loading={accept.isPending} />
              )}
            </View>
          ) : null}

          {error ? <Text style={styles.error}>{error}</Text> : null}

          <PrimaryButton label="Back to requests" variant="ghost" onPress={() => router.replace('/mobility/driver/requests')} />
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  body: { padding: Spacing.containerMargin, gap: Spacing.md, paddingBottom: Spacing.xl },
  head: { gap: 4 },
  card: { gap: Spacing.sm },
  gate: { gap: Spacing.xs },
  gateHead: { ...Typography.labelMd, color: Colors.onSurface },
  h: { ...Typography.labelLg, color: Colors.onSurface },
  p: { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 19 },
  warn: { ...Typography.labelSm, color: Colors.onWarning, lineHeight: 19 },
  error: { ...Typography.labelSm, color: Colors.error, lineHeight: 19 },
  fine: { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 19 },
  blocked: { gap: Spacing.xs },
  actions: { gap: Spacing.sm },
  pinActions: { gap: Spacing.sm },
  roster: { gap: Spacing.sm },
  request: { gap: Spacing.xs },
  rowActions: { flexDirection: 'row', gap: Spacing.sm },
});
