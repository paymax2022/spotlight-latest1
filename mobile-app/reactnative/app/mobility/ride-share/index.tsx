import React, { useEffect, useRef } from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import Clock from 'lucide-react-native/icons/clock';
import MapPin from 'lucide-react-native/icons/map-pin';
import Users from 'lucide-react-native/icons/users';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import MobilityEdgeState from '@/features/mobility/components/MobilityEdgeState';
import TopUpWalletButton from '@/components/TopUpWalletButton';
import { formatNaira } from '@/features/mobility/utils/mobilityFormatters';
import { POOLING_ENABLED } from '@/features/mobility/constants/mobility.constants';
import {
  mapQuote,
  poolErrorMessage,
  toPoolError,
  poolStateLabel,
  poolSeatNote,
} from '@/features/mobility/api/pooling.api';
import { useMyPoolSeats, useNearbyPools } from '@/features/mobility/hooks/usePooling';
import { useDeviceCoords } from '@/features/location/useDeviceCoords';
import type { NearbyPool, Pool } from '@/features/mobility/types/pooling';

// Where a fix is unavailable, and before the rider has agreed to share their position. It is a
// real place (Ikeja), so the copy names it instead of implying the list is around the user.
const FALLBACK = { lat: 6.4459, lng: 3.473, label: 'Ikeja' };

// No local state vocabulary: the feature already has one (`poolStateLabel`), and this file used to
// carry a second that called the same pool "Seats confirmed" here while the host's own screen and
// the driver's card called it "Ready to start". One rider's two screens therefore disagreed about
// whether their ride was confirmed or ready. The shared function keeps the never-print-the-token
// rule — an unlisted state reads as "Shared ride".

/**
 * The joinable-pools feed for a commuter (side B), plus their own live seats.
 *
 * What a row may show is the whole privacy design: the server's approximate area
 * label, the host's first name, seats left and the deadline. There is no exact
 * address, no contact detail and no other rider's identity on this screen,
 * because the projection never sends them (brief §79).
 *
 * Rows are not filtered away on the client. Eligibility is computed server-side
 * and arrives as `me.eligible`; a row that is out of reach stays visible with the
 * top-up path, the way PaymentMethodSelector does it.
 *
 * The "Your shared rides" block is the reason `GET /mobility/pools/mine` exists. The discovery
 * list below only contains OPEN pools with a free seat, so the instant a host approves a request
 * that commuter's ride disappears from the only screen that had it — along with their way back to
 * the handover code. Seats come from the server's own read, and each one routes by `role`: a host
 * manages a queue, a passenger needs a PIN.
 */
export default function RideShareScreen() {
  const params = useLocalSearchParams<{ lat?: string, lng?: string }>();
  const device = useDeviceCoords();
  const askedForLocation = useRef(false);

  const deepLinked = Boolean(params.lat && params.lng);
  // A paramless entry into a "nearby" list is the moment to ask; a link that already names a
  // place must not be overridden by the device fix.
  useEffect(() => {
    if (!POOLING_ENABLED || deepLinked || askedForLocation.current) return;
    if (!device.available || device.coords) return;
    askedForLocation.current = true;
    void device.request();
  }, [deepLinked, device]);

  const near = params.lat && params.lng
    ? { lat: Number(params.lat), lng: Number(params.lng), label: null as string | null }
    : device.coords
      ? { ...device.coords, label: null }
      : FALLBACK;

  const nearby = useNearbyPools(POOLING_ENABLED ? { lat: near.lat, lng: near.lng, radiusM: 5_000, limit: 20 } : undefined, {
    poll: true,
  });
  const seats = useMyPoolSeats();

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
  const mySeats = seats.data?.seats ?? [];

  // A refusal on a discovery read is meaningful in two different ways, and both need their own
  // exit. POOL_NOT_AUTHORIZED here means discovery is switched off in this deployment — retrying
  // changes nothing, and the rider's own seats are still worth showing. Anything else is the
  // generic edge state. `errKind` collapsed both into "Something went wrong".
  const discoveryRefused = nearby.isError && toPoolError(nearby.error).code === 'POOL_NOT_AUTHORIZED';

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Shared rides" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={styles.body}>
        {mySeats.length > 0 ? (
          <View>
            <Text style={styles.section}>Your shared rides</Text>
            {mySeats.map((entry) => (
              <SeatCard
                key={entry.seat.id}
                pool={entry.pool}
                role={entry.seat.role}
                state={entry.seat.state}
                seatId={entry.seat.id}
              />
            ))}
          </View>
        ) : null}

        {nearby.isLoading && mySeats.length === 0 ? (
          <StateView kind="loading" message="Looking for shared rides nearby…" />
        ) : discoveryRefused ? (
          <StateView
            kind="empty"
            title="Shared-ride search is off right now"
            message="Your area isn't showing other riders' open rides yet. A ride you already hold, or an invite link someone sent you, still works."
            actionLabel="Try again"
            onAction={() => nearby.refetch()}
          />
        ) : nearby.isError ? (
          <MobilityEdgeState
            kind="genericError"
            message={poolErrorMessage(nearby.error)}
            actionLabel="Retry"
            onAction={() => nearby.refetch()}
          />
        ) : (
          <View>
            <Text style={styles.section}>Open rides near {near.label ?? 'you'}</Text>
            {/* Before the rider has shared a position, the centre of the search is a standing
                fallback, not their location. Saying so is the difference between a nearby feed
                and a confusing one. */}
            {near.label ? (
              <Pressable
                onPress={() => void device.request()}
                accessibilityRole="button"
                accessibilityLabel="Use my current location"
                style={styles.locRow}
              >
                <MapPin size={14} color={Colors.primary} />
                <Text style={styles.locText}>
                  {device.loading
                    ? 'Finding your location…'
                    : device.error
                      ? `${device.error} Showing rides near ${near.label}.`
                      : `Showing rides near ${near.label}. Tap to use your location.`}
                </Text>
              </Pressable>
            ) : null}
            <Text style={styles.intro}>
              These rides are already booked by someone else and open to sharing. You see the area and
              the seats — never an exact address.
            </Text>
            {pools.length === 0 ? (
              <StateView
                kind="empty"
                compact
                title="No shared rides nearby"
                message="Nobody heading your way has opened their ride. Ask a host by name, or book a solo ride."
              />
            ) : (
              pools.map((p) => (
                <PoolCard
                  key={p.id}
                  pool={p}
                  seatId={mySeats.find((x) => x.pool.tripId === p.tripId)?.seat.id}
                />
              ))
            )}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * The rider's own seat. No PIN is shown here — this read never carries one, and the destination
 * screen is the place the server authorises the code.
 */
function SeatCard({
  pool,
  role,
  state,
  seatId,
}: {
  pool: Pool;
  role: 'primary' | 'joiner';
  state: string;
  seatId: string;
}) {
  // `pools/mine` deliberately carries no quote and no roster, so a hosted seat has no host row to
  // name here; the copy says who the rider is instead of inventing one.
  const open = () =>
    role === 'primary'
      ? router.push({ pathname: '/mobility/trip/[id]/share', params: { id: pool.tripId } })
      : router.push({ pathname: '/mobility/ride-share/seat/[tripId]', params: { tripId: pool.tripId, seatId } });

  return (
    <Pressable
      style={styles.card}
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={
        role === 'primary' ? 'Your shared ride, as the host' : 'Your seat on a shared ride'
      }
      testID={`seat-card-${pool.id}`}
    >
      <View style={styles.cardHead}>
        <Text style={styles.title} numberOfLines={1}>
          {pool.originArea || 'Your shared ride'}
        </Text>
        <Text style={styles.state}>{poolStateLabel(pool.state)}</Text>
      </View>
      <Text style={styles.host}>
        {role === 'primary' ? 'You are hosting this ride' : 'You hold a seat on this ride'}
      </Text>
      {/* poolSeatNote takes the STATE, not the label. The old branch compared
          `stateLabel(pool.state) === 'Open to joins'`, so anyone rewording the chip — a purely
          cosmetic change — silently changed which sentence the card told a commuter about their own
          seat. And it said "Your seat is confirmed" on a CANCELLED ride, which is the one thing a
          commuter must not read after their ride was called off. */}
      <Text style={styles.metaText}>{poolSeatNote(pool.state, state)}</Text>
      {role === 'joiner' ? (
        <Text style={styles.cta}>Tap to see your handover PIN and your share</Text>
      ) : (
        <Text style={styles.cta}>Tap to manage requests</Text>
      )}
    </Pressable>
  );
}

function PoolCard({ pool, seatId }: { pool: NearbyPool; seatId?: string }) {
  const q = pool.quote ? mapQuote(pool.quote) : null;
  // The preview's own due is authoritative; the feed carries the host's manifest,
  // so a commuter's figure is only ever the server's next-joiner amount.
  const nextJoiner = q?.joinerDueKobo[q.joinerDueKobo.length - 1];
  const shownKobo = nextJoiner ?? q?.soloReferenceKobo ?? 0;
  // The two figures are different things. When the manifest has no next-joiner price, the only
  // number available is the host's solo reference — labelling that "your share" would quote the
  // rider a price the server never issued for them.
  const isReferenceOnly = nextJoiner == null;
  const joined = Boolean(pool.me?.joined);
  const eligible = pool.me?.eligible !== false;
  const seatsLeft = pool.maxSeatsOffered;
  const host = q?.participants.find((p) => p.role === 'primary');
  const area = host?.pickupArea || 'Nearby area';

  // Someone who already holds a seat goes to their seat, not back to the offer: joining again is
  // a 409, and the handover code is what they need.
  //
  // `v` rides along because the join is a compare-and-set against `pool.stateVersion`, and the
  // offer screen has no single-pool read to get it from: without it the join used to depend on a
  // second feed query — at a fixed Lagos coordinate — finding this very pool inside 5 km, and when
  // it did not, "Request a seat" stayed dead with no explanation.
  const onPress = joined
    ? () =>
        router.push({
          pathname: '/mobility/ride-share/seat/[tripId]',
          params: { tripId: pool.tripId, ...(seatId ? { seatId } : {}) },
        })
    : () =>
        router.push({
          pathname: '/mobility/ride-share/[offerId]',
          params: { offerId: pool.id, v: String(pool.stateVersion) },
        });

  return (
    <Pressable
      style={styles.card}
      onPress={joined || eligible ? onPress : undefined}
      accessibilityRole={joined || eligible ? 'button' : undefined}
      accessibilityState={{ disabled: !joined && !eligible }}
      accessibilityLabel={`Shared ride to ${host?.dropoffArea || area}, ${seatsLeft} seats left`}
      testID={`pool-card-${pool.id}`}
    >
      <View style={styles.cardHead}>
        <Text style={styles.title} numberOfLines={1}>
          {area} → {host?.dropoffArea || 'same route'}
        </Text>
        <Text style={styles.state}>{poolStateLabel(pool.state)}</Text>
      </View>

      <Text style={styles.host}>Hosted by {host?.displayName || 'a Spotlight rider'}</Text>

      <View style={styles.metaRow}>
        <View style={styles.meta}>
          <Users size={14} color={Colors.onSurfaceVariant} />
          <Text style={styles.metaText}>
            {seatsLeft} of {pool.seatsTotal} seats left
          </Text>
        </View>
        {pool.joinDeadlineAt ? <JoinClock iso={pool.joinDeadlineAt} /> : null}
      </View>

      {shownKobo > 0 ? (
        <View style={styles.priceRow}>
          <Text style={styles.price}>{formatNaira(shownKobo)}</Text>
          <Text style={styles.priceNote}>
            {isReferenceOnly
              ? 'the host’s solo fare — preview shows your exact share'
              : 'your share, from the ride’s manifest'}
          </Text>
        </View>
      ) : (
        <Text style={styles.priceNote}>Preview shows your exact share and the solo price</Text>
      )}

      {joined ? <Text style={styles.joinedNote}>You already have a seat on this ride.</Text> : null}

      {!eligible && !joined ? (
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

/**
 * A join deadline that can be tomorrow. Time alone read as "joins close 09:12" on a ride booked in
 * the evening says the window is closing now, and an invalid stamp used to print "Invalid Date".
 */
function JoinClock({ iso }: { iso: string }) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const sameDay = at.toDateString() === new Date().toDateString();
  const time = at.toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' });
  return (
    <View style={styles.meta}>
      <Clock size={14} color={Colors.onSurfaceVariant} />
      <Text style={styles.metaText}>
        joins close {sameDay ? time : `${at.toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric' })}, ${time}`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  body: { padding: Spacing.containerMargin, gap: Spacing.lg },
  section: { ...Typography.labelMd, color: Colors.onSurface, marginBottom: Spacing.xs },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: Spacing.xs },
  locText: { ...Typography.labelSm, color: Colors.primary, flex: 1 },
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
  joinedNote: { ...Typography.labelSm, color: Colors.primary, marginTop: Spacing.xs },
  cta: { ...Typography.labelSm, color: Colors.primary, marginTop: 2 },
  closedNote: { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.xs },
  error: { ...Typography.labelSm, color: Colors.error },
});
