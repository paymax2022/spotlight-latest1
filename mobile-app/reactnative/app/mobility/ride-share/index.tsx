import React from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Users, Clock } from 'lucide-react-native';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import MobilityEdgeState from '@/features/mobility/components/MobilityEdgeState';
import TopUpWalletButton from '@/components/TopUpWalletButton';
import { formatNaira } from '@/features/mobility/utils/mobilityFormatters';
import { errKind } from '@/features/mobility/utils/errKind';
import { POOLING_ENABLED } from '@/features/mobility/constants/mobility.constants';
import { mapQuote } from '@/features/mobility/api/pooling.api';
import { useNearbyPools } from '@/features/mobility/hooks/usePooling';
import type { NearbyPool } from '@/features/mobility/types/pooling';

// Same standing fallback the ride flow uses when a fresh fix is unavailable.
const FALLBACK = { lat: 6.4459, lng: 3.473 };

/**
 * The joinable-pools feed for a commuter (side B).
 *
 * What a row may show is the whole privacy design: the server's approximate area
 * label, the host's first name, seats left and the deadline. There is no exact
 * address, no contact detail and no other rider's identity on this screen,
 * because the projection never sends them (brief §79).
 *
 * Rows are not filtered away on the client. Eligibility is computed server-side
 * and arrives as `me.eligible`; a row that is out of reach stays visible with the
 * top-up path, the way PaymentMethodSelector does it.
 */
export default function RideShareScreen() {
  const params = useLocalSearchParams<{ lat?: string; lng?: string }>();
  const near = {
    lat: params.lat ? Number(params.lat) : FALLBACK.lat,
    lng: params.lng ? Number(params.lng) : FALLBACK.lng,
  };
  const nearby = useNearbyPools(POOLING_ENABLED ? { ...near, radiusM: 5_000, limit: 20 } : undefined, {
    poll: true,
  });

  if (!POOLING_ENABLED) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Shared rides" onBack={() => router.back()} />
        <StateView
          kind="empty"
          title="Shared rides aren't available yet"
          message="Solo rides work exactly as before. We'll show shared rides here when they open in your area."
        />
      </SafeAreaView>
    );
  }

  const pools = nearby.data?.pools ?? [];

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Shared rides" onBack={() => router.back()} />
      {nearby.isLoading ? (
        <StateView kind="loading" message="Looking for shared rides nearby…" />
      ) : nearby.isError ? (
        <MobilityEdgeState kind={errKind(nearby.error)} actionLabel="Retry" onAction={() => nearby.refetch()} />
      ) : pools.length === 0 ? (
        <StateView
          kind="empty"
          title="No shared rides nearby"
          message="Nobody heading your way has opened their ride. Ask a host by name, or book a solo ride."
        />
      ) : (
        <ScrollView contentContainerStyle={styles.body}>
          <Text style={styles.intro}>
            These rides are already booked by someone else and open to sharing. You see the area and
            the seats — never an exact address.
          </Text>
          {pools.map((p) => (
            <PoolCard
              key={p.id}
              pool={p}
              onPress={() => router.push({ pathname: '/mobility/ride-share/[offerId]', params: { offerId: p.id } })}
            />
          ))}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function PoolCard({ pool, onPress }: { pool: NearbyPool; onPress: () => void }) {
  const q = pool.quote ? mapQuote(pool.quote) : null;
  // The preview's own due is authoritative; the feed carries the host's manifest,
  // so a commuter's figure is only ever the server's next-joiner amount.
  const shownKobo = q?.joinerDueKobo[q.joinerDueKobo.length - 1] ?? q?.soloReferenceKobo ?? 0;
  const eligible = pool.me?.eligible !== false;
  const seatsLeft = pool.maxSeatsOffered;
  const host = q?.participants.find((p) => p.role === 'primary');
  const area = host?.pickupArea || 'Nearby area';

  return (
    <Pressable
      style={styles.card}
      onPress={eligible ? onPress : undefined}
      accessibilityRole="button"
      accessibilityLabel={`Shared ride to ${host?.dropoffArea || area}, ${seatsLeft} seats left`}
      testID={`pool-card-${pool.id}`}
    >
      <View style={styles.cardHead}>
        <Text style={styles.title} numberOfLines={1}>
          {area} → {host?.dropoffArea || 'same route'}
        </Text>
        <Text style={styles.state}>{pool.state}</Text>
      </View>

      <Text style={styles.host}>Hosted by {host?.displayName || 'a Paymax rider'}</Text>

      <View style={styles.metaRow}>
        <View style={styles.meta}>
          <Users size={14} color={Colors.onSurfaceVariant} />
          <Text style={styles.metaText}>
            {seatsLeft} of {pool.seatsTotal} seats left
          </Text>
        </View>
        {pool.joinDeadlineAt ? (
          <View style={styles.meta}>
            <Clock size={14} color={Colors.onSurfaceVariant} />
            <Text style={styles.metaText}>
              joins close {new Date(pool.joinDeadlineAt).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })}
            </Text>
          </View>
        ) : null}
      </View>

      {shownKobo > 0 ? (
        <View style={styles.priceRow}>
          <Text style={styles.price}>{formatNaira(shownKobo)}</Text>
          <Text style={styles.priceNote}>your share, from the ride's manifest</Text>
        </View>
      ) : (
        <Text style={styles.priceNote}>Preview shows your exact share and the solo price</Text>
      )}

      {!eligible ? (
        <View style={styles.topUp}>
          <Text style={styles.topUpText}>Not covered by your balance right now.</Text>
          <TopUpWalletButton label="Top up wallet" />
        </View>
      ) : null}

      {pool.state !== 'OPEN' || seatsLeft <= 0 ? (
        <Text style={styles.closedNote}>This ride has stopped taking passengers.</Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  body: { padding: Spacing.containerMargin, gap: Spacing.md },
  intro: { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 19 },
  card: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceContainerLowest,
    padding: Spacing.md,
    gap: Spacing.xs,
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm },
  title: { ...Typography.labelLg, color: Colors.onSurface, flex: 1 },
  state: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  host: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  metaRow: { flexDirection: 'row', gap: Spacing.md, marginTop: Spacing.xs, flexWrap: 'wrap' },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  metaText: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  priceRow: { marginTop: Spacing.xs },
  price: { ...Typography.headlineMd, color: Colors.onSurface },
  priceNote: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  topUp: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: Spacing.xs, gap: Spacing.sm },
  topUpText: { ...Typography.labelSm, color: Colors.onWarning, flex: 1 },
  closedNote: { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.xs },
  error: { ...Typography.labelSm, color: Colors.error },
});
