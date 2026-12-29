import Check from 'lucide-react-native/icons/check';
import Minus from 'lucide-react-native/icons/minus';
import Plus from 'lucide-react-native/icons/plus';
import React, { useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import PrimaryButton from '@/components/PrimaryButton';
import { useEvent } from '@/features/events/hooks';
import { EventColors, formatNaira } from '@/features/events/constants/events.constants';
import { EventsInk, EventRadius } from '@/features/events/design/tokens';
import { dateParts, shortDate } from '@/features/events/design/discovery';

export default function CheckoutTiers() {
  const { eventId } = useLocalSearchParams<{ eventId: string }>();
  const { data: e, isLoading, isError, refetch } = useEvent(eventId ?? '');
  const [tierId, setTierId] = useState<string | null>(null);
  const [qty, setQty] = useState(1);

  if (isLoading) return <Shell><StateView kind="loading" message="Loading tickets…" /></Shell>;
  if (isError || !e) return <Shell><StateView kind="error" title="Couldn't load tickets" message="Please try again." actionLabel="Retry" onAction={() => refetch()} /></Shell>;

  const selected = e.tiers.find((t) => t.id === tierId);
  const remaining = selected ? selected.capacity - selected.sold : 0;
  const maxQty = Math.min(10, selected ? Math.max(0, remaining) : 10);
  const totalKobo = (selected?.price_kobo ?? 0) * qty;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Select tickets" subtitle={e.title} />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Text style={styles.hint}>{shortDate(e.starts_at)} · {dateParts(e.starts_at).time} WAT</Text>

        {e.tiers.filter((t) => t.active).map((t) => {
          const active = t.id === tierId;
          const left = t.capacity - t.sold;
          const soldOut = left <= 0;
          return (
            <Pressable
              key={t.id}
              disabled={soldOut}
              onPress={() => { setTierId(t.id); setQty(1); }}
              accessibilityRole="radio"
              accessibilityState={{ selected: active, disabled: soldOut }}
              accessibilityLabel={`${t.name}, ${t.price_kobo === 0 ? 'free' : formatNaira(t.price_kobo)}${soldOut ? ', sold out' : `, ${left} left`}`}
              style={[styles.tier, active && styles.tierActive, soldOut && styles.tierDim]}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.tierName}>{t.name}</Text>
                {left <= 30 && left > 0 ? (
                  <Text style={styles.lowStock}>Only {left} left</Text>
                ) : soldOut ? <Text style={styles.soldOut}>Sold out</Text> : null}
              </View>
              <View style={styles.tierRight}>
                <Text style={styles.tierPrice}>{t.price_kobo === 0 ? 'Free' : formatNaira(t.price_kobo)}</Text>
                {active ? <View style={styles.check}><Check size={14} color={Colors.onPrimary} strokeWidth={3} /></View> : null}
              </View>
            </Pressable>
          );
        })}

        {selected ? (
          <View style={styles.qtyCard}>
            <Text style={styles.qtyLabel}>Quantity</Text>
            <View style={styles.qtyRow}>
              <Pressable
                onPress={() => setQty((q) => Math.max(1, q - 1))}
                disabled={qty <= 1}
                style={[styles.qtyBtn, qty <= 1 && styles.qtyBtnOff]}
                accessibilityRole="button"
                accessibilityLabel="Remove one ticket"
                accessibilityState={{ disabled: qty <= 1 }}
              >
                <Minus size={18} color={Colors.onSurface} />
              </Pressable>
              <Text style={styles.qtyValue} accessibilityLabel={`${qty} tickets`}>{qty}</Text>
              <Pressable
                onPress={() => setQty((q) => Math.min(maxQty, q + 1))}
                disabled={qty >= maxQty}
                style={[styles.qtyBtn, qty >= maxQty && styles.qtyBtnOff]}
                accessibilityRole="button"
                accessibilityLabel="Add one ticket"
                accessibilityState={{ disabled: qty >= maxQty }}
              >
                <Plus size={18} color={Colors.onSurface} />
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* The kit's `.sum`: the order read back before you commit to it. Every line
            is a number this screen already holds — no fee or discount is implied. */}
        {selected ? (
          <View style={styles.sum}>
            <View style={styles.sumRow}>
              <Text style={styles.sumKey}>{selected.name}</Text>
              <Text style={styles.sumVal}>{formatNaira(selected.price_kobo)}</Text>
            </View>
            <View style={styles.sumRow}>
              <Text style={styles.sumKey}>Quantity</Text>
              <Text style={styles.sumVal}>× {qty}</Text>
            </View>
            <View style={[styles.sumRow, styles.sumTotal]}>
              <Text style={styles.sumKey}>Total</Text>
              <Text style={styles.sumTotalValue}>{formatNaira(totalKobo)}</Text>
            </View>
          </View>
        ) : null}

        <View style={{ height: 120 }} />
      </ScrollView>

      <View style={styles.footer}>
        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>Total</Text>
          <Text style={styles.totalValue}>{formatNaira(totalKobo)}</Text>
        </View>
        <PrimaryButton
          label="Review order"
          disabled={!selected}
          onPress={() => router.push({ pathname: '/events/checkout/review', params: { eventId: e.id, tierId: selected!.id, qty: String(qty) } })}
        />
      </View>
    </SafeAreaView>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <SafeAreaView style={styles.safe} edges={['top']}><ScreenHeader title="Select tickets" />{children}</SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  scroll: { paddingHorizontal: Spacing.containerMargin, gap: Spacing.md, paddingTop: Spacing.sm },
  tier: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, backgroundColor: EventColors.surface, borderRadius: Radius.lg, padding: Spacing.cardPadding, borderWidth: 1.5, borderColor: Colors.transparent, ...shadow1 },
  tierActive: { borderColor: EventColors.brand, backgroundColor: Colors.surfaceContainerLowest },
  tierDim: { opacity: 0.5 },
  tierName: { ...Typography.titleMd, color: Colors.onSurface },
  tierDesc: { ...Typography.bodySm, color: EventColors.muted, marginTop: 2 },
  perks: { ...Typography.caption, color: EventColors.accent, marginTop: 4 },
  lowStock: { ...Typography.caption, color: EventColors.warnText, marginTop: 4 },
  soldOut: { ...Typography.caption, color: EventColors.danger, marginTop: 4 },
  tierRight: { alignItems: 'flex-end', gap: Spacing.sm },
  tierPrice: { ...Typography.labelLg, color: EventColors.brand },
  check: { width: 22, height: 22, borderRadius: 11, backgroundColor: EventColors.brand, alignItems: 'center', justifyContent: 'center' },
  qtyCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: EventColors.surface, borderRadius: Radius.lg, padding: Spacing.cardPadding, ...shadow1 },
  qtyLabel: { ...Typography.titleMd, color: Colors.onSurface },
  qtyRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.lg },
  qtyBtn: { width: 44, height: 44, borderRadius: Radius.full, backgroundColor: Colors.surfaceContainerHigh, alignItems: 'center', justifyContent: 'center' },
  qtyValue: { ...Typography.titleLg, color: Colors.onSurface, minWidth: 24, textAlign: 'center' },
  hint: { ...Typography.bodySm, color: EventsInk.muted, marginTop: Spacing.xs },
  sum: { backgroundColor: EventsInk.surface, borderRadius: EventRadius.cover, padding: Spacing.md, gap: 2 },
  sumRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6 },
  sumKey: { ...Typography.bodyMd, color: EventsInk.muted, flex: 1, minWidth: 0 },
  sumVal: { ...Typography.bodyMd, color: EventsInk.text },
  sumTotal: { borderTopWidth: 1, borderTopColor: EventsInk.edge, marginTop: Spacing.xs, paddingTop: Spacing.md },
  sumTotalValue: { ...Typography.labelLg, color: EventsInk.accent },
  qtyBtnOff: { opacity: 0.4 },
  footer: { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.sm, paddingBottom: Spacing.lg, borderTopWidth: 1, borderTopColor: Colors.outlineVariant, gap: Spacing.sm },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  totalLabel: { ...Typography.bodyMd, color: EventColors.muted },
  totalValue: { ...Typography.headlineMd, color: EventColors.brand },
});
