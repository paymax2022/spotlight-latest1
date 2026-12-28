import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, FlatList, StyleSheet, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { iconByName } from '@/lib/icons/byName';
import type { LucideIcon } from 'lucide-react-native';
import Receipt from 'lucide-react-native/icons/receipt';
import React, { useMemo } from 'react';
import { View, Text, FlatList, StyleSheet, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import { generateIdempotencyKey } from '@/utils/idempotency';
import { useInvoices, usePayInvoice } from '@/features/dues/hooks';
import { CATEGORY_META, STATUS_META, initiateDuesPaystack } from '@/features/dues/api';
import { duesCardDirectAvailable, estateDuesResolverRoute } from '@/features/dues/cardDirect';
import { formatNairaFromKobo } from '@/features/visitor/utils/visitorFormatters';
import type { DuesInvoice, DuesCategory } from '@/features/dues/api';
import { usePurchasePayment, PaymentSheet, useGatewayCheckout } from '@/features/payments';

export default function DuesScreen() {
  const { data, isLoading, isError, refetch, isRefetching } = useInvoices();
  const pay = usePayInvoice();
  const checkout = usePurchasePayment();
  // Card is a genuinely separate, server-initiated Paystack rail
  // (backend/internal/estate/paystackcheckout) — NOT usePurchasePayment's
  // built-in top-up-then-spend card option, which would move this money through
  // the wallet. See the WALLETFREE RULE in src/features/dues/cardDirect.ts.
  const paystackCheckout = useGatewayCheckout();
  const [cardError, setCardError] = useState<string | null>(null);
  // useGatewayCheckout reports its own failures (bad authorization_url, a refused
  // initiate) while the payment sheet is already closed, so they need a home in
  // this screen or the customer taps "Pay" and sees nothing happen.
  useEffect(() => {
    if (paystackCheckout.error) setCardError(paystackCheckout.error);
  }, [paystackCheckout.error]);

  const outstanding = useMemo(() => (data ?? []).filter((i) => i.status === 'pending' || i.status === 'overdue').reduce((s, i) => s + i.amountKobo, 0), [data]);

  const onPay = (inv: DuesInvoice) => {
    setCardError(null);
    return checkout.start({
      amountKobo: inv.amountKobo,
      title: `${CATEGORY_META[inv.category as DuesCategory]?.label ?? 'Dues'}`,
      domain: 'estate_dues',
      charge: () => pay.mutateAsync(inv.id),
      onPaid: () => {},
      // Card → the server-initialized Paystack checkout for THIS invoice. No
      // wallet top-up, no wallet debit, and the amount is never sent: Go quotes
      // and freezes it, then verifies the charge before writing the payment.
      onCard: async () => {
        if (!duesCardDirectAvailable(inv)) {
          throw new Error('This invoice cannot be paid by card yet: its estate is unknown. Pay from your wallet instead.');
        }
        await paystackCheckout.start({
          domain: 'estate_dues',
          initialize: async ({ email }) => {
            const intent = await initiateDuesPaystack({
              estateId: inv.estateId,
              invoiceId: inv.id,
              // One key per attempt is safe here: the server derives the
              // reference from it, and a fresh checkout is a new intent.
              idempotencyKey: generateIdempotencyKey(),
              // Only set on the retry after the server answered email_required;
              // otherwise it uses the email the account registered with.
              email,
            });
            return { authorizationUrl: intent.authorizationUrl, reference: intent.reference };
          },
          onResolved: (res) => {
            router.replace(estateDuesResolverRoute(inv.estateId, res.reference) as never);
          },
        });
      },
    });
  };

  const renderItem = ({ item }: { item: DuesInvoice }) => {
    const cat = CATEGORY_META[item.category as DuesCategory] ?? CATEGORY_META.other;
    const st = STATUS_META[item.status];
    const Icon = iconByName(cat.icon) ?? Receipt;
    const payable = item.status === 'pending' || item.status === 'overdue';
    const isPaying = pay.isPending && pay.variables === item.id || (checkout.visible && checkout.request?.amountKobo === item.amountKobo);
    return (
      <View style={styles.card}>
        <View style={styles.iconBox}><Icon size={20} color={Colors.primary} strokeWidth={1.8} /></View>
        <View style={styles.body}>
          <View style={styles.topRow}>
            <Text style={styles.title} numberOfLines={1}>{cat.label}</Text>
            <View style={[styles.chip, { backgroundColor: st.bg }]}><Text style={[styles.chipText, { color: st.color }]}>{st.label}</Text></View>
          </View>
          <Text style={styles.amount}>{formatNairaFromKobo(item.amountKobo)}</Text>
          <Text style={styles.meta}>Due {new Date(item.dueDate).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' })}</Text>
        </View>
        {payable ? (
          <Pressable onPress={() => onPay(item)} accessibilityRole="button" disabled={isPaying} style={({ pressed }) => [styles.payBtn, pressed && { opacity: 0.85 }, isPaying && styles.payBtnDisabled]}>
            <Text style={styles.payText}>{isPaying ? '…' : 'Pay'}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Dues & Rent" />
      <View style={styles.summary}>
        <Text style={styles.summaryLabel}>Outstanding balance</Text>
        <Text style={styles.summaryValue}>{formatNairaFromKobo(outstanding)}</Text>
      </View>
      {cardError && (
        <View style={styles.errRow} accessibilityLiveRegion="polite">
          <Icons.AlertTriangle size={16} color={Colors.error} strokeWidth={2} />
          <Text style={styles.errText}>{cardError}</Text>
          <Pressable onPress={() => setCardError(null)} hitSlop={10} accessibilityLabel="Dismiss">
            <Icons.X size={16} color={Colors.onSurfaceVariant} strokeWidth={2} />
          </Pressable>
        </View>
      )}
      {isLoading ? <StateView kind="loading" message="Loading invoices…" />
        : isError ? <StateView kind="error" title="Couldn't load" message="Please try again." actionLabel="Retry" onAction={() => refetch()} />
        : (
          <FlatList data={data ?? []} keyExtractor={(i) => i.id} renderItem={renderItem} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false} refreshing={isRefetching} onRefresh={refetch} ItemSeparatorComponent={() => <View style={{ height: Spacing.sm }} />}
            ListEmptyComponent={<StateView kind="empty" icon="ReceiptText" title="No dues" message="You're all settled up." />} />
        )}
      <PaymentSheet controller={checkout} />
      {/* Hosts the in-app Paystack checkout for the card-direct rail. */}
      <paystackCheckout.Sheet />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  summary: { backgroundColor: Colors.primary, borderRadius: Radius.lg, padding: Spacing.lg, marginHorizontal: Spacing.containerMargin, marginBottom: Spacing.md, ...shadow1 },
  summaryLabel: { ...Typography.labelMd, color: Colors.onPrimary, opacity: 0.85 },
  summaryValue: { ...Typography.displayLg, color: Colors.onPrimary, marginTop: 4 },
  list: { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.xxl, flexGrow: 1 },
  card: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.surfaceContainerLow, padding: Spacing.md, ...shadow1 },
  iconBox: { width: 44, height: 44, borderRadius: Radius.md, backgroundColor: Colors.iconBgPurple, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, gap: 2 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm },
  title: { ...Typography.labelLg, color: Colors.onSurface, flex: 1 },
  amount: { ...Typography.titleMd, color: Colors.onSurface },
  meta: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  chip: { borderRadius: Radius.full, paddingHorizontal: 8, paddingVertical: 3 },
  chipText: { ...Typography.labelSm, fontWeight: '700' },
  payBtn: { paddingHorizontal: Spacing.lg, height: 40, borderRadius: Radius.md, backgroundColor: Colors.primary, alignItems: 'center', justifyContent: 'center' },
  payBtnDisabled: { opacity: 0.6 },
  payText: { ...Typography.labelMd, color: Colors.onPrimary, fontWeight: '700' },
  errRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.containerMargin, marginBottom: Spacing.md },
  errText: { ...Typography.labelSm, color: Colors.error, flex: 1 },
});
