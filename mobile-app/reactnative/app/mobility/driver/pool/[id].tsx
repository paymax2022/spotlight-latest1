import React, { useState } from 'react';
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
import type { PoolErrorCode, PoolParticipant } from '@/features/mobility/types/pooling';

/**
 * Driver's shared-ride screen: the admission decision and the handover.
 *
 * Three things this screen must not fake:
 *  • Accepting sharing also reserves the commission (D-16, brief §65) — it is one
 *    server operation, so there is no "accept now, hold later" button here.
 *  • The queue is polled, not pushed: phase 1 carries no pooling websocket message
 *    (D-18), so a request appears the same way an offer does, at 5 s.
 *  • A PIN is typed and sent, never shown or stored. Mismatch / cooldown / lock
 *    reuse the solo trip's existing handling (422 / 429 / 423).
 */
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
  const [pinLocked, setPinLocked] = useState(false);
  const verifyPin = useVerifyParticipantPin(detail.data?.pool.tripId, id);

  if (!POOLING_ENABLED) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Shared ride" onBack={() => router.back()} />
        <StateView kind="empty" title="Nothing to see here" message="This trip is a solo ride." />
      </SafeAreaView>
    );
  }

  const pool = detail.data?.pool;
  const participants = detail.data?.participants ?? pool?.quote?.participants ?? [];
  const rows = toPoolShareRows(pool?.quote);
  const pending = queue.data?.requests ?? [];
  const tripId = pool?.tripId;
  // Seats the vehicle could still take, as the server computed it (`seatsTotal -
  // seatsTaken` is the contract's own definition, so the field is read, not
  // derived — and `capacityRaw` stays uninterpreted here, per D-9).
  const seatsOffered = pool?.maxSeatsOffered ?? 0;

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

  const onVerify = (participantId: string) => {
    if (!tripId) return;
    setPinError(null);
    verifyPin.mutate(
      { participantId, pin },
      {
        onSuccess: () => {
          setPin('');
          setPinFor(null);
          setPinLocked(false);
        },
        onError: (e) => {
          const err = toPoolError(e);
          setPinError(poolErrorMessage(e));
          // 429 = cooldown, 423 = locked: stop offering the field, same as the
          // solo driver screen does.
          setPinLocked(err.status === 423 || err.status === 429);
        },
      },
    );
  };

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
            <Text style={styles.h}>{pool.state === 'OPEN' ? 'Open to joins' : pool.state.toLowerCase()}</Text>
            <Text style={styles.p}>
              {pool.seatsTaken} of {pool.seatsTotal} seats taken · {seatsOffered} still offered
            </Text>
            {pool.joinDeadlineAt ? (
              <Text style={styles.p}>
                Join window closes{' '}
                {new Date(pool.joinDeadlineAt).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })}
              </Text>
            ) : null}
            {!pool.driverConsentedAt ? (
              <Text style={styles.warn}>
                You have not accepted sharing yet, so no commission is reserved. Accepting reserves it in
                the same step; declining leaves the solo trip and its assignment untouched.
              </Text>
            ) : null}
          </View>

          {!pool.driverConsentedAt ? (
            <View style={styles.actions}>
              <PrimaryButton label="Accept sharing" onPress={onAccept} loading={accept.isPending} />
              <PrimaryButton
                label="Decline — keep it solo"
                variant="ghost"
                onPress={onDecline}
                loading={decline.isPending}
              />
            </View>
          ) : null}

          {detail.data?.eligibility ? (
            <Text style={styles.p}>
              Commission held {formatNaira(detail.data.eligibility.reservedKobo)} of{' '}
              {formatNaira(detail.data.eligibility.commissionKobo)}
              {detail.data.eligibility.eligible ? '' : ` — ${detail.data.eligibility.reason ?? 'top up needed'}`}
            </Text>
          ) : null}

          <View style={styles.card}>
            <Text style={styles.h}>Requests</Text>
            {pending.length === 0 ? (
              <Text style={styles.p}>No one is waiting on a decision. New requests appear here.</Text>
            ) : (
              <View style={styles.roster}>
                {pending.map((r: PoolParticipant) => (
                  <View key={r.id} style={styles.request}>
                    <PoolingParticipantRow
                      row={rows.find((x) => x.id === r.id) ?? {
                        id: r.id,
                        name: r.displayName,
                        initials: r.initials,
                        role: r.role,
                        state: r.state,
                        isMe: false,
                        area: r.pickupArea,
                        dueKobo: r.dueKobo,
                        shareKobo: r.shareKobo,
                        bonusKobo: r.bonusKobo,
                        initialKobo: r.initialKobo,
                        authorisedMaxKobo: r.authorisedMaxKobo,
                        paymentMethod: r.paymentMethod,
                        receiptRef: null,
                      }}
                    />
                    <Text style={styles.p}>
                      Gets in near {r.pickupArea || 'an unnamed area'}, out near{' '}
                      {r.dropoffArea || 'an unnamed area'} · pays {formatNaira(r.dueKobo)}
                    </Text>
                    <View style={styles.rowActions}>
                      <PrimaryButton
                        label="Approve"
                        variant="primary"
                        fullWidth={false}
                        onPress={() => onDecide(r.id, 'approved')}
                        loading={decide.isPending}
                      />
                      <PrimaryButton
                        label="Decline"
                        variant="secondary"
                        fullWidth={false}
                        onPress={() => onDecide(r.id, 'declined')}
                      />
                    </View>
                  </View>
                ))}
              </View>
            )}
          </View>

          <View style={styles.card}>
            <Text style={styles.h}>Manifest</Text>
            <View style={styles.roster}>
              {rows.map((row) => (
                <PoolingParticipantRow
                  key={row.id}
                  row={row}
                  actionLabel={row.state === 'APPROVED' && !row.receiptRef ? 'Needs handover PIN' : undefined}
                  onPress={
                    row.state === 'APPROVED' && !row.receiptRef && row.role !== 'primary'
                      ? () => {
                          setPinFor(pinFor === row.id ? null : row.id);
                          setPin('');
                          setPinError(null);
                          setPinLocked(false);
                        }
                      : undefined
                  }
                />
              ))}
            </View>
          </View>

          {pinFor ? (
            <View style={styles.card} testID="participant-pin-panel">
              <Text style={styles.h}>Handover PIN</Text>
              <Text style={styles.p}>
                Ask this passenger for their 4-digit PIN in the car. It is verified against the server —
                it is never shown here and never saved.
              </Text>
              {pinLocked ? (
                <Text style={styles.warn}>
                  Too many wrong attempts. The PIN is refused until the cooldown or support clears it.
                </Text>
              ) : (
                <TripPinInput value={pin} onChange={setPin} error={pinError ?? undefined} />
              )}
              <PrimaryButton
                label="Verify PIN"
                onPress={() => onVerify(pinFor)}
                loading={verifyPin.isPending}
                disabled={pin.length !== 4 || pinLocked}
              />
            </View>
          ) : null}

          <PoolingMoneyCard summary={toMoneySummary(pool.quote)} />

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
  h: { ...Typography.labelLg, color: Colors.onSurface },
  p: { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 19 },
  warn: { ...Typography.labelSm, color: Colors.onWarning, lineHeight: 19 },
  error: { ...Typography.labelSm, color: Colors.error },
  fine: { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 19 },
  blocked: { gap: Spacing.xs },
  actions: { gap: Spacing.sm },
  roster: { gap: Spacing.sm },
  request: { gap: Spacing.xs },
  rowActions: { flexDirection: 'row', gap: Spacing.sm },
});
