import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import PrimaryButton from '@/components/PrimaryButton';
import MobilityEdgeState from '@/features/mobility/components/MobilityEdgeState';
import AddressField from '@/features/mobility/components/AddressField';
import PoolDisclosurePair from '@/features/mobility/components/PoolDisclosurePair';
import PoolingParticipantRow from '@/features/mobility/components/PoolingParticipantRow';
import PoolingMoneyCard from '@/features/mobility/components/PoolingMoneyCard';
import TopUpWalletButton from '@/components/TopUpWalletButton';
import { errKind } from '@/features/mobility/utils/errKind';
import { POOLING_ENABLED } from '@/features/mobility/constants/mobility.constants';
import {
  toDisclosure,
  toMoneySummary,
  toPoolShareRows,
  poolErrorMessage,
  toPoolError,
} from '@/features/mobility/api/pooling.api';
import { usePoolPreview, useNearbyPools, useJoinPool } from '@/features/mobility/hooks/usePooling';
import { useDeviceCoords } from '@/features/location/useDeviceCoords';
import type { PoolErrorCode } from '@/features/mobility/types/pooling';
import type { SelectedAddress } from '@/components/AddressAutocompleteInput';

const FALLBACK = { lat: 6.4459, lng: 3.473 };

/**
 * One shared ride, before committing (commuter B side).
 *
 * The disclosure pair is the point of this screen: `dueKobo` and
 * `soloReferenceKobo` side by side, both straight from the preview response
 * (design §11 item 3). Previewing writes no row and takes no hold, so the numbers
 * are a quote, not a charge, and the copy says so.
 *
 * Joining is the only mutation here. It carries the pool version this screen is
 * holding; if the last seat went to someone else the server answers POOL_FULL and
 * the feed + preview are re-read rather than re-posted.
 */
export default function RideShareOfferScreen() {
  const params = useLocalSearchParams<{
    offerId?: string;
    v?: string;
    token?: string;
    pickupLat?: string;
    pickupLng?: string;
    dropoffLat?: string;
    dropoffLng?: string;
  }>();
  const poolId = params.offerId;

  const [pickup, setPickup] = useState<SelectedAddress | null>(
    params.pickupLat && params.pickupLng
      ? { label: 'Pickup', lat: Number(params.pickupLat), lng: Number(params.pickupLng) }
      : null,
  );
  const [dropoff, setDropoff] = useState<SelectedAddress | null>(
    params.dropoffLat && params.dropoffLng
      ? { label: 'Drop-off', lat: Number(params.dropoffLat), lng: Number(params.dropoffLng) }
      : null,
  );
  const [error, setError] = useState<string | null>(null);
  // The code, not just the copy: POOL_ELIGIBILITY_UNKNOWN is the one refusal whose
  // fix is on the wallet screen, and the client must not guess that from prose.
  const [previewFailCode, setPreviewFailCode] = useState<PoolErrorCode | undefined>(undefined);

  // The version we may join against comes from the feed row; if it did not travel
  // with the link, re-read the feed instead of guessing a version — at the rider's own position,
  // because a pool 300 km from a fixed fallback coordinate is simply not in that window, and the
  // join used to stay disabled forever with an explanation that could not render.
  const device = useDeviceCoords();
  const search = device.coords ?? FALLBACK;
  const feed = useNearbyPools(POOLING_ENABLED && !params.v ? { lat: search.lat, lng: search.lng, radiusM: 20_000, limit: 50 } : undefined);
  const version = params.v
    ? Number(params.v)
    : feed.data?.pools.find((p) => p.id === poolId)?.stateVersion;

  const stops = useMemo(
    () =>
      pickup && dropoff
        ? { pickupLat: pickup.lat, pickupLng: pickup.lng, dropoffLat: dropoff.lat, dropoffLng: dropoff.lng }
        : undefined,
    [pickup, dropoff],
  );

  const preview = usePoolPreview(poolId, stops);
  const join = useJoinPool(poolId);
  const quote = preview.data;
  const rows = useMemo(() => toPoolShareRows(quote), [quote]);

  if (!POOLING_ENABLED) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Shared ride" onBack={() => router.back()} />
        <StateView kind="empty" title="Nothing to join" message="This ride is a solo booking." />
      </SafeAreaView>
    );
  }

  const onJoin = () => {
    if (!pickup || !dropoff) return;
    setError(null);
    join.mutate(
      {
        pickup: { lat: pickup.lat, lng: pickup.lng },
        dest: { lat: dropoff.lat, lng: dropoff.lng },
        // Omitted rather than guessed when no version reached this screen. The seat itself is
        // still guarded server-side by one UPDATE whose WHERE repeats `state='OPEN' AND
        // seats_taken < seats_total` (pooling_service.go join CAS), so a missing `expected_version`
        // cannot over-fill a pool — it only drops the client-side "my quote moved" hint.
        ...(typeof version === 'number' ? { expected_version: version } : {}),
        ...(params.token ? { invite_token: params.token } : {}),
      },
      {
        // The seat screen, NOT /mobility/trip/[id]: that route is the organiser's trip view and
        // GetTrip answers 403 to anyone who is not `trips.rider_id` or the assigned driver
        // (mobility_service.go:530-540). Reaching it with `replace` left a rider who had just
        // joined successfully on a dead end, holding no way to the kerb code they needed.
        // `handoverPin` is deliberately not threaded through the URL — the seat screen re-reads it
        // from GET /mobility/rides/{id}/pooling, which scopes the code to its owner.
        onSuccess: (res) =>
          router.replace({
            pathname: '/mobility/ride-share/seat/[tripId]',
            // `seatId` is the participant row the INSERT minted for THIS rider. It is not a secret and
            // not a credential — it is how the seat screen finds the rider's own row inside the roster
            // to show their live share (`myPoolRow`), and its absence only costs that one line.
            params: { tripId: res.pool.tripId, seatId: res.participant.id },
          }),
        // POOL_FULL / POOL_STALE_VERSION land here after the hook has already
        // invalidated the feed and this preview: explain, then let the fresh
        // numbers arrive. Never re-send the same body.
        onError: (e) => {
          setError(poolErrorMessage(e));
          setPreviewFailCode(toPoolError(e).code);
        },
      },
    );
  };

  const eligibilityBlocked = previewFailCode === 'POOL_ELIGIBILITY_UNKNOWN';

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Join this ride" onBack={() => router.back()} />
      {/* A refused preview has four distinct causes and only two of them are fixed by waiting.
          POOL_ROUTE_INFEASIBLE means these stops cannot be served by this route — the rider needs
          different stops, and `errKind` turned that into a generic "Something went wrong / Retry". */}
      {preview.isError ? (
        <MobilityEdgeState
          kind="genericError"
          message={poolErrorMessage(preview.error)}
          actionLabel={
            toPoolError(preview.error).code === 'POOL_ROUTE_INFEASIBLE' ? 'Choose other stops' : 'Retry'
          }
          onAction={() => preview.refetch()}
        />
      ) : (
        <ScrollView contentContainerStyle={styles.body}>
          <Text style={styles.intro}>
            Pick where you would get in and out. Spotlight checks the detour and prices your share of
            this exact route — nothing is charged until you join, and the driver still has to admit you.
          </Text>

          <View style={styles.card}>
            <Text style={styles.h}>Your pickup</Text>
            <AddressField
              initial=""
              near={FALLBACK}
              placeholder="Where do you get in?"
              onSelect={setPickup}
              minHeight={180}
            />
            <Text style={styles.h}>Your drop-off</Text>
            <AddressField
              initial=""
              near={FALLBACK}
              placeholder="Where do you get out?"
              onSelect={setDropoff}
              minHeight={180}
            />
          </View>

          {!stops ? (
            <StateView kind="empty" compact message="Choose both stops to see your share." />
          ) : preview.isLoading ? (
            <StateView kind="loading" compact message="Pricing your share…" />
          ) : quote ? (
            <>
              {/* §11 item 3 — the pair, never the due figure alone. */}
              <PoolDisclosurePair disclosure={toDisclosure(quote)} dueLabel="You would pay" />

              {rows.length ? (
                <View style={styles.card}>
                  <Text style={styles.h}>Who is on it</Text>
                  <View style={styles.roster}>
                    {rows
                      .filter((r) => r.id)
                      .map((r) => (
                        <PoolingParticipantRow key={r.id} row={r} />
                      ))}
                  </View>
                  {/* The preview appends the CALLER as an unsaved PENDING row so the quote can price
                      the detour (pooling_service.go:1088-1096), and it has no id and no name. Left in
                      the list it read as another stranger already aboard. */}
                  {rows.some((r) => !r.id) ? (
                    <Text style={styles.fine}>
                      This count includes you, as an estimate — your request is not sent until you tap
                      below, and the host still has to admit you.
                    </Text>
                  ) : null}
                </View>
              ) : null}

              <PoolingMoneyCard summary={toMoneySummary(quote)} />

              <Text style={styles.fine}>
                Your share includes the fixed rider bonus the host earns for the detour. The platform
                fee is taken from the pool once, not from each share.
              </Text>
            </>
          ) : null}

          {error ? (
            <View style={styles.errorCard}>
              <Text style={styles.error}>{error}</Text>
            </View>
          ) : null}
          {typeof version !== 'number' ? (
            <Text style={styles.fine}>
              This ride may have filled since you opened it. If the number below has moved, we will
              ask you to confirm the new one.
            </Text>
          ) : null}

          {eligibilityBlocked ? (
            <View style={styles.blocked}>
              <Text style={styles.fine}>This join needs a hold your balance does not cover yet.</Text>
              <TopUpWalletButton label="Top up wallet" />
            </View>
          ) : null}

          <PrimaryButton
            label="Request a seat"
            onPress={onJoin}
            loading={join.isPending}
            disabled={!stops || preview.isLoading}
          />
          <PrimaryButton label="Not now" variant="ghost" onPress={() => router.back()} />
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  body: { padding: Spacing.containerMargin, gap: Spacing.md, paddingBottom: Spacing.xl },
  intro: { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 20 },
  card: { gap: Spacing.sm },
  h: { ...Typography.labelMd, color: Colors.onSurface },
  roster: { gap: Spacing.sm },
  fine: { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 17 },
  errorCard: { gap: 4 },
  error: { ...Typography.labelSm, color: Colors.error },
  blocked: { gap: Spacing.xs },
});
