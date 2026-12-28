import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import MapPin from 'lucide-react-native/icons/map-pin';
import Navigation from 'lucide-react-native/icons/navigation';
import UtensilsCrossed from 'lucide-react-native/icons/utensils-crossed';
import React from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable, Alert, Switch } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import StateView from '@/components/StateView';
import PrimaryButton from '@/components/PrimaryButton';
import { Colors } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import { useRiderOffers, useRiderActive, useAcceptOffer, useDeclineOffer } from '@/features/food/hooks';
import { formatNaira, formatDistance, toFoodError } from '@/features/food/utils';
import { confirmAsync } from '@/lib/confirm';
import type { RiderOffer } from '@/features/food/types';
import { HomeMenuButton } from '@/components/HomeMenu';
import { useDriverHome } from '@/features/mobility/hooks/useMobility';

function OfferCard({
  offer,
  onAccept,
  onDecline,
  accepting,
  declining,
}: {
  offer: RiderOffer;
  onAccept: () => void;
  onDecline: () => void;
  accepting: boolean;
  declining: boolean;
}) {
  return (
    <View style={[c.card, shadow1]}>
      <View style={c.head}>
        <View style={c.iconBox}>
          <UtensilsCrossed size={20} color={Colors.secondary} strokeWidth={1.8} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={c.name} numberOfLines={1}>
            {offer.restaurantName}
          </Text>
          <Text style={c.meta}>
            {offer.itemCount} item{offer.itemCount > 1 ? 's' : ''} · {formatDistance(offer.distanceMeters)}
          </Text>
        </View>
        <Text style={c.payout}>{formatNaira(offer.payoutKobo)}</Text>
      </View>
      <View style={c.routeRow}>
        <MapPin size={14} color={Colors.onSurfaceVariant} strokeWidth={2} />
        <Text style={c.route} numberOfLines={1}>
          To: {offer.deliveryAddress}
        </Text>
      </View>
      <View style={c.actions}>
        <PrimaryButton
          label="Accept delivery"
          onPress={onAccept}
          loading={accepting}
          disabled={declining}
          fullWidth={false}
          style={{ flex: 1 }}
        />
        <PrimaryButton
          label="Decline"
          variant="secondary"
          onPress={onDecline}
          loading={declining}
          disabled={accepting}
          fullWidth={false}
          style={{ flex: 1 }}
        />
      </View>
    </View>
  );
}
const c = StyleSheet.create({
  card: { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, padding: Spacing.md, gap: Spacing.sm, marginBottom: Spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  iconBox: { width: 44, height: 44, borderRadius: Radius.md, backgroundColor: Colors.iconBgBlue, alignItems: 'center', justifyContent: 'center' },
  name: { ...Typography.labelLg, color: Colors.onSurface },
  meta: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: 2 },
  payout: { ...Typography.titleMd, color: Colors.tertiaryContainer },
  routeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  route: { ...Typography.bodySm, color: Colors.onSurfaceVariant, flex: 1 },
  actions: { flexDirection: 'row', gap: Spacing.sm },
});

export default function RiderOffersScreen() {
  const { data: offers, isLoading, isError, refetch } = useRiderOffers({ poll: true });
  const { data: active } = useRiderActive({ poll: true });
  const accept = useAcceptOffer();
  const decline = useDeclineOffer();
  // FOOD-UAT-E-005: on-shift toggle. Offers are only dispatched to riders whose driver
  // status is `online` (the same flag the mobility driver home flips), so the control
  // lives here where a food rider actually works.
  const { me: driver, setStatus } = useDriverHome();
  const onShift = !!driver.data?.online;
  const toggleShift = (next: boolean) => {
    setStatus.mutate(
      { status: next ? 'online' : 'offline' },
      { onError: (e) => Alert.alert(next ? 'Could not go on shift' : 'Could not go off shift', toFoodError(e).message) },
    );
  };

  const onAccept = (orderId: string) => {
    accept.mutate(orderId, {
      onSuccess: (order) => router.push(`/food/rider/${order.id}`),
      onError: (e) => Alert.alert('Could not accept', toFoodError(e).message),
    });
  };

  const onDecline = async (orderId: string) => {
    const ok = await confirmAsync({
      title: 'Decline this delivery?',
      message: "It will be offered to the next nearest rider. You won't see it again.",
      confirmLabel: 'Decline',
      cancelLabel: 'Keep looking',
      destructive: true,
    });
    if (!ok) return;
    decline.mutate(orderId, {
      onError: (e) => Alert.alert('Could not decline', toFoodError(e).message),
    });
  };

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      <View style={s.topBar}>
        <Pressable onPress={() => goBack('/food')} style={s.iconButton} accessibilityLabel="Go back">
          <ArrowLeft size={22} color={Colors.primary} strokeWidth={2.2} />
        </Pressable>
        <Text style={s.topTitle}>Rider · Offers</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <View style={s.iconButton} />
          <HomeMenuButton />
        </View>
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.content}>
        {active ? (
          <Pressable style={[s.activeBanner, shadow1]} onPress={() => router.push(`/food/rider/${active.id}`)} accessibilityRole="button">
            <Navigation size={18} color={Colors.white} strokeWidth={2} />
            <Text style={s.activeText}>You have an active delivery — tap to continue</Text>
            <ChevronRight size={18} color={Colors.white} strokeWidth={2} />
          </Pressable>
        ) : null}

        <View style={[s.shiftRow, shadow1]}>
          <View style={{ flex: 1 }}>
            <Text style={s.shiftTitle}>{onShift ? 'On shift' : 'Off shift'}</Text>
            <Text style={s.shiftSub}>
              {onShift ? 'You can receive delivery offers.' : 'Go on shift to start receiving delivery offers.'}
            </Text>
          </View>
          <Switch
            value={onShift}
            onValueChange={toggleShift}
            disabled={setStatus.isPending || driver.isLoading}
            accessibilityLabel="Toggle on-shift status"
          />
        </View>

        <Text style={s.sectionTitle}>Available offers</Text>

        {isLoading ? (
          <StateView kind="loading" message="Looking for delivery offers…" />
        ) : isError ? (
          <StateView kind="error" title="Couldn't load offers" actionLabel="Retry" onAction={() => refetch()} />
        ) : !offers || offers.length === 0 ? (
          <StateView kind="empty" icon="Bike" title="No offers right now" message="New delivery offers will appear here automatically." />
        ) : (
          offers.map((offer) => (
            <OfferCard
              key={offer.orderId}
              offer={offer}
              onAccept={() => onAccept(offer.orderId)}
              onDecline={() => onDecline(offer.orderId)}
              accepting={accept.isPending}
              declining={decline.isPending}
            />
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  topBar: {
    height: 64,
    paddingHorizontal: Spacing.containerMargin,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderBottomColor: Colors.surfaceContainerHigh,
    backgroundColor: 'rgba(248,249,255,0.92)',
  },
  iconButton: { width: 40, height: 40, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.surfaceContainerLow },
  topTitle: { ...Typography.titleLg, color: Colors.primary },
  content: { padding: Spacing.containerMargin },
  activeBanner: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, backgroundColor: Colors.secondary, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.lg },
  activeText: { ...Typography.labelMd, color: Colors.white, flex: 1 },
  sectionTitle: { ...Typography.titleMd, color: Colors.onSurface, marginBottom: Spacing.md },
  shiftRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, padding: Spacing.md, marginBottom: Spacing.lg },
  shiftTitle: { ...Typography.labelLg, color: Colors.onSurface },
  shiftSub: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: 2 },
});
