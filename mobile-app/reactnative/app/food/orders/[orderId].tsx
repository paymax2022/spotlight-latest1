import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import Bike from 'lucide-react-native/icons/bike';
import KeyRound from 'lucide-react-native/icons/key-round';
import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable, Platform } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { confirmAsync } from '@/lib/confirm';
import StateView from '@/components/StateView';
import PrimaryButton from '@/components/PrimaryButton';
import CallButton from '@/features/calls/CallButton';
import MobilityMap from '@/features/mobility/components/MobilityMap';
import { Colors } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import { useOrder, useCancelOrder } from '@/features/food/hooks';
import { useOrderRealtime } from '@/features/food/useOrderRealtime';
import { OrderTimeline, OrderChatThread, FoodStatusBadge, RiderInfoCard } from '@/features/food/components';
import { formatNaira, STATUS_LABEL, isLiveTrackable, isTerminalStatus, normalizeStatus } from '@/features/food/utils';
import { HomeMenuButton } from '@/components/HomeMenu';

type Tab = 'tracking' | 'chat';

/** "Rider location updated 12s ago" — flags a stale fix after 60s. */
function locationAgeLabel(at: number): string {
  const secs = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (secs < 60) return `Rider location updated ${secs}s ago`;
  return `Rider location may be out of date (last update ${Math.round(secs / 60)} min ago)`;
}

export default function OrderTrackingScreen() {
  const { orderId } = useLocalSearchParams<{ orderId: string }>();
  const [tab, setTab] = useState<Tab>('tracking');

  const { data: order, isLoading, isError, refetch } = useOrder(orderId, { poll: true });
  const realtime = useOrderRealtime(orderId, { status: order?.status });
  const cancelOrder = useCancelOrder();
  // Re-render every 10s so the staleness label stays honest between frames.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 10000);
    return () => clearInterval(t);
  }, []);

  // Prefer the live socket frame for status/location; fall back to the polled order.
  const status = realtime.status ?? order?.status;
  const riderLocation = realtime.riderLocation ?? order?.rider?.location ?? null;
  const dispatchStatus = order?.dispatchStatus;
  const deliveryCode = order?.deliveryCode ?? null;
  // Show the handoff code while the order is ready / in transit and a code exists.
  const showHandoffCode = useMemo(() => {
    if (!status || !deliveryCode) return false;
    const s = normalizeStatus(status);
    return s === 'ready' || s === 'assigned' || s === 'picked_up';
  }, [status, deliveryCode]);

  const canCancel = useMemo(() => {
    if (!status) return false;
    const s = normalizeStatus(status);
    return s === 'placed' || s === 'accepted';
  }, [status]);

  const onCancel = async () => {
    if (!order) return;
    const ok = await confirmAsync({ title: 'Cancel order?', message: 'This will cancel your order. You will be refunded if already charged.', confirmLabel: 'Cancel order', cancelLabel: 'Keep order', destructive: true });
    if (ok) cancelOrder.mutate({ restaurantId: order.restaurantId, orderId: order.id });
  };

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      <View style={s.topBar}>
        <Pressable onPress={() => goBack('/food/orders')} style={s.iconButton} accessibilityLabel="Go back">
          <ArrowLeft size={22} color={Colors.primary} strokeWidth={2.2} />
        </Pressable>
        <Text style={s.topTitle}>Your order</Text>
        <View style={s.iconButton}>
          {realtime.live ? <View style={s.liveDot} /> : null}
          <HomeMenuButton />
        </View>
      </View>

      {isLoading ? (
        <StateView kind="loading" message="Loading your order…" />
      ) : isError || !order || !status ? (
        <StateView kind="error" title="Couldn't load this order" actionLabel="Retry" onAction={() => refetch()} />
      ) : (
        <>
          {/* Tabs */}
          <View style={s.tabs}>
            {(['tracking', 'chat'] as Tab[]).map((t) => (
              <Pressable key={t} onPress={() => setTab(t)} style={[s.tab, tab === t && s.tabActive]}>
                <Text style={[s.tabLabel, tab === t && s.tabLabelActive]}>{t === 'tracking' ? 'Tracking' : 'Chat'}</Text>
              </Pressable>
            ))}
          </View>

          {tab === 'chat' ? (
            <OrderChatThread orderId={order.id} myRole="customer" orderStatus={status} />
          ) : (
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.content}>
              {/* Status banner */}
              <View style={[s.statusCard, shadow1]}>
                <FoodStatusBadge status={status} />
                <Text style={s.statusHeadline}>{STATUS_LABEL[status]}</Text>
                <Text style={s.statusSub}>{order.restaurantName}</Text>
              </View>

              {/* Edge states */}
              {status === 'no_rider' ? (
                <View style={[s.edgeCard, shadow1]}>
                  <Text style={s.edgeTitle}>No rider available yet</Text>
                  <Text style={s.edgeMsg}>We're still looking for a rider. Your food is safe — we'll assign one shortly.</Text>
                </View>
              ) : null}
              {status === 'cancelled' ? (
                <View style={[s.edgeCard, shadow1]}>
                  <Text style={s.edgeTitle}>Order cancelled</Text>
                  <Text style={s.edgeMsg}>This order was cancelled. Any charge will be refunded.</Text>
                </View>
              ) : null}

              {/* Finding-a-rider banner (server is auto-dispatching) */}
              {normalizeStatus(status) === 'ready' && dispatchStatus === 'searching' ? (
                <View style={[s.dispatchCard, shadow1]}>
                  <Bike size={18} color={Colors.secondary} strokeWidth={2} />
                  <Text style={s.dispatchText}>Finding a rider for your order…</Text>
                </View>
              ) : null}

              {/* Handoff code — give this to the rider at the door */}
              {showHandoffCode && deliveryCode ? (
                <View style={[s.codeCard, shadow1]}>
                  <View style={s.codeHead}>
                    <KeyRound size={18} color={Colors.tertiaryContainer} strokeWidth={2} />
                    <Text style={s.codeTitle}>Your delivery code</Text>
                  </View>
                  <Text style={s.codeValue}>{deliveryCode}</Text>
                  <Text style={s.codeHint}>Give this code to your rider at the door: {deliveryCode}</Text>
                </View>
              ) : null}

              {/* Live map while a rider is en route */}
              {isLiveTrackable(status) ? (
                <View style={s.mapWrap}>
                  <MobilityMap
                    pickup={order.restaurantLocation}
                    dropoff={order.deliveryLocation}
                    driver={riderLocation}
                    height={220}
                    caption="Live rider tracking"
                  />
                </View>
              ) : null}

              {/* Staleness of the rider's last GPS fix (server-stamped). */}
              {isLiveTrackable(status) && realtime.riderLocationAt ? (
                <Text style={s.staleNote} accessibilityLiveRegion="polite">
                  {locationAgeLabel(realtime.riderLocationAt)}
                </Text>
              ) : null}

              {/* Server-computed ETA to drop-off (FOOD-UAT-E-014) */}
              {isLiveTrackable(status) && realtime.etaMinutes ? (
                <Text style={s.staleNote} accessibilityLiveRegion="polite">
                  Arriving in about {realtime.etaMinutes} min
                </Text>
              ) : null}

              {/* Rider card */}
              {order.rider && !isTerminalStatus(status) ? (
                <View style={s.block}>
                  <RiderInfoCard rider={{ ...order.rider, location: riderLocation }} />
                </View>
              ) : null}

              {/* Timeline */}
              {!isTerminalStatus(status) || status === 'delivered' ? (
                <View style={[s.block, s.card, shadow1]}>
                  <Text style={s.cardTitle}>Order status</Text>
                  <OrderTimeline status={status} dispatchStatus={dispatchStatus} />
                </View>
              ) : null}

              {/* Items + total */}
              <View style={[s.block, s.card, shadow1]}>
                <Text style={s.cardTitle}>Order summary</Text>
                {order.items.map((it) => (
                  <View key={it.itemId} style={s.itemRow}>
                    <Text style={s.itemQty}>{it.qty}×</Text>
                    <Text style={s.itemName} numberOfLines={1}>
                      {it.name}
                    </Text>
                    <Text style={s.itemPrice}>{formatNaira(it.priceKobo * it.qty)}</Text>
                  </View>
                ))}
                <View style={s.divider} />
                <View style={s.totalRow}>
                  <Text style={s.totalLabel}>Total</Text>
                  <Text style={s.totalValue}>{formatNaira(order.totalKobo)}</Text>
                </View>
                <Text style={s.addr}>Delivering to: {order.deliveryAddress}</Text>
              </View>

              {/* Actions */}
              <View style={s.actions}>
                {status === 'delivered' && !order.rated ? (
                  <PrimaryButton label="Rate your order" onPress={() => router.push(`/food/orders/${order.id}/rate`)} />
                ) : null}
                {status === 'delivered' ? (
                  <PrimaryButton label="Report a problem" variant="secondary" onPress={() => router.push(`/food/orders/${order.id}/dispute`)} />
                ) : null}
                {canCancel ? (
                  <PrimaryButton label="Cancel order" variant="danger" loading={cancelOrder.isPending} onPress={onCancel} />
                ) : null}
                <CallButton kind="food" id={order?.id ?? orderId} peerName={order?.restaurantName} />
                <PrimaryButton label="Message restaurant & rider" variant="secondary" onPress={() => setTab('chat')} />
              </View>
            </ScrollView>
          )}
        </>
      )}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  staleNote: { ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: Spacing.xs, textAlign: 'center' },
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
  liveDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: Colors.tertiaryContainer },
  topTitle: { ...Typography.titleLg, color: Colors.primary },
  tabs: { flexDirection: 'row', gap: Spacing.sm, paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.sm },
  tab: { flex: 1, alignItems: 'center', paddingVertical: Spacing.sm, borderRadius: Radius.full, backgroundColor: Colors.surfaceContainerLow },
  tabActive: { backgroundColor: Colors.primary },
  tabLabel: { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  tabLabelActive: { color: Colors.white },
  content: { padding: Spacing.containerMargin, paddingBottom: Spacing.xxl },
  statusCard: { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, padding: Spacing.md, gap: 6 },
  statusHeadline: { ...Typography.titleMd, color: Colors.onSurface },
  statusSub: { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  edgeCard: { backgroundColor: Colors.errorContainer, borderRadius: Radius.lg, padding: Spacing.md, marginTop: Spacing.md, gap: 4 },
  edgeTitle: { ...Typography.labelLg, color: Colors.error },
  edgeMsg: { ...Typography.bodySm, color: Colors.onSurface },
  dispatchCard: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, backgroundColor: Colors.iconBgBlue, borderRadius: Radius.lg, padding: Spacing.md, marginTop: Spacing.md },
  dispatchText: { ...Typography.labelMd, color: Colors.secondary, flex: 1 },
  codeCard: { backgroundColor: Colors.iconBgTeal, borderRadius: Radius.lg, padding: Spacing.md, marginTop: Spacing.md, alignItems: 'center', gap: 4 },
  codeHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  codeTitle: { ...Typography.labelLg, color: Colors.tertiaryContainer },
  codeValue: { ...Typography.headlineMd, color: Colors.tertiaryContainer, fontWeight: '800', letterSpacing: 6, marginVertical: 4 },
  codeHint: { ...Typography.bodySm, color: Colors.onSurface, textAlign: 'center' },
  mapWrap: { marginTop: Spacing.md },
  block: { marginTop: Spacing.md },
  card: { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, padding: Spacing.md },
  cardTitle: { ...Typography.titleMd, color: Colors.onSurface, marginBottom: Spacing.sm },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: 4 },
  itemQty: { ...Typography.labelMd, color: Colors.secondary, minWidth: 28 },
  itemName: { ...Typography.bodyMd, color: Colors.onSurface, flex: 1 },
  itemPrice: { ...Typography.labelMd, color: Colors.onSurface },
  divider: { height: 1, backgroundColor: Colors.surfaceContainerHigh, marginVertical: Spacing.sm },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  totalLabel: { ...Typography.labelLg, color: Colors.onSurface },
  totalValue: { ...Typography.titleMd, color: Colors.primary },
  addr: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.sm },
  actions: { marginTop: Spacing.lg, gap: Spacing.sm },
});
