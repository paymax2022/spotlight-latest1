import ArrowDown from 'lucide-react-native/icons/arrow-down';
import ArrowDownLeft from 'lucide-react-native/icons/arrow-down-left';
import ArrowUpRight from 'lucide-react-native/icons/arrow-up-right';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Plus from 'lucide-react-native/icons/plus';
import RefreshCw from 'lucide-react-native/icons/refresh-cw';
import Send from 'lucide-react-native/icons/send';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Platform, Pressable, ActivityIndicator, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import BalanceCard from '@/components/BalanceCard';
import RecentActivityCard, { Activity } from '@/components/RecentActivityCard';
import SectionHeader from '@/components/SectionHeader';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import { getWallet } from '@/api/wallet.api';
import KycRequiredBanner from '@/components/KycRequiredBanner';
import { getWalletLedger, getWalletFlowSummary, type WalletLedgerEntry } from '@/api/walletLedger.api';
// Shared formatter — this screen's own copy used minimumFractionDigits:0, so a
// total ending in a round ten of kobo lost its last digit (₦13,645.20 read as
// src/utils/money.ts is that place.
import { formatNaira } from '@/utils/money';

const TABS = ['All', 'Credit', 'Debit'];

// WAL-014: at narrow widths (360px) a wide stat amount ("₦200,000.00") wrapped
// mid-digit across two lines. `adjustsFontSizeToFit` is the standard RN fix for
// "must render on one line, shrink don't wrap/clip" — but react-native-web does
// not implement it (confirmed against a live Expo-web render: the DOM node's
// silently clipped with an ellipsis, which is worse than the original wrap for
// a money amount). Native (iOS/Android) gets the real prop below and shrinks
// (its own font, not an approximation) and shrinks the font size itself so the
// full amount stays on one line and fully legible there too.
const STAT_AMOUNT_BASE_SIZE = 18; // Typography.titleMd.fontSize

function useWebFitFontSize(text: string, minScale = 0.6) {
  const ref = useRef<any>(null);
  const [fontSize, setFontSize] = useState(STAT_AMOUNT_BASE_SIZE);

  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = ref.current as HTMLElement | null;
    if (!node || typeof node.scrollWidth !== 'number') return;
    // Measure at the base size so repeated renders (a new amount after a
    // refetch) always start from the same reference point.
    const prevInlineFontSize = node.style.fontSize;
    node.style.fontSize = `${STAT_AMOUNT_BASE_SIZE}px`;
    const available = node.clientWidth;
    const needed = node.scrollWidth;
    node.style.fontSize = prevInlineFontSize;
    if (available > 0 && needed > available) {
      const scale = Math.max(minScale, available / needed);
      setFontSize(Math.floor(STAT_AMOUNT_BASE_SIZE * scale));
    } else {
      setFontSize(STAT_AMOUNT_BASE_SIZE);
    }
  }, [text]);

  return { fontSize, ref };
}

// title prefers the ledger description, falling back to the reference/type.
function entryToActivity(e: WalletLedgerEntry): Activity {
  const isCredit = e.direction === 'credit';
  const meta = e.metadata ?? {};
  const label =
    e.description?.trim() ||
    (typeof meta.title === 'string' ? meta.title : '') ||
    (typeof meta.category === 'string' ? meta.category : '') ||
    (isCredit ? 'Money in' : 'Money out');
  const when = e.createdAt ? new Date(e.createdAt) : null;
  return {
    id:        e.id,
    title:     label,
    subtitle:  e.reference || (e.type.startsWith('REVERSAL') ? 'Reversal' : isCredit ? 'Credit' : 'Debit'),
    amount:    e.amountKobo / 100,
    type:      isCredit ? 'credit' : 'debit',
    icon:      isCredit ? 'ArrowDownLeft' : 'ArrowUpRight',
    iconColor: isCredit ? Colors.teal : Colors.primary,
    bgColor:   isCredit ? Colors.iconBgTeal : Colors.iconBgPurple,
    date:      when && !isNaN(when.getTime()) ? when.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' }) : '',
  };
}

export default function WalletScreen() {
  const [tab, setTab] = useState('All');

  const { data: wallet, isRefetching: wRefetch, refetch: refetchWallet } = useQuery({
    queryKey: ['wallet'],
    queryFn:  getWallet,
  });

  const { data: entries, isLoading: txLoading, isRefetching: txRefetch, refetch: refetchTx } = useQuery({
    queryKey: ['wallet-ledger'],
    queryFn:  () => getWalletLedger({ limit: 50 }),
  });

  // Income / Expenses are computed over the ENTIRE ledger, not just the page
  // shown below — so the totals are complete and reconcile with the balance.
  const { data: summary, isRefetching: sumRefetch, refetch: refetchSummary } = useQuery({
    queryKey: ['wallet-flow-summary'],
    queryFn:  getWalletFlowSummary,
  });

  const activities = (entries ?? []).map(entryToActivity);
  const filtered   = tab === 'All' ? activities : activities.filter((a) => (tab === 'Credit' ? a.type === 'credit' : a.type === 'debit'));
  const totalInKobo  = summary?.incomeKobo ?? 0;
  const totalOutKobo = summary?.expensesKobo ?? 0;

  const handleRefresh = () => { refetchWallet(); refetchTx(); refetchSummary(); };

  const incomeAmountText   = formatNaira(totalInKobo);
  const expensesAmountText = formatNaira(totalOutKobo);
  const incomeFit   = useWebFitFontSize(incomeAmountText);
  const expensesFit = useWebFitFontSize(expensesAmountText);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: Platform.OS === 'ios' ? 100 : 80 }}
        refreshControl={<RefreshControl refreshing={wRefetch || txRefetch || sumRefetch} onRefresh={handleRefresh} tintColor={Colors.primary} />}
      >
        <View style={styles.header}>
          <Text style={styles.title}>My Wallet</Text>
        </View>

        <BalanceCard
          balance={wallet?.balance ?? 0}
          currency={wallet?.currency ?? 'NGN'}
          balanceUnavailable={wallet?.balanceUnavailable}
          unavailableHint="Couldn’t load your balance — pull down to refresh"
          quickActions={[
            { id: 'add',      label: 'Add Money', icon: <Plus      size={20} color={Colors.onPrimary} strokeWidth={2} />, onPress: () => router.push('/wallet/add' as never) },
            { id: 'send',     label: 'Send',      icon: <Send      size={20} color={Colors.onPrimary} strokeWidth={2} />, onPress: () => router.push('/wallet/send' as never) },
            { id: 'withdraw', label: 'Withdraw',  icon: <ArrowDown size={20} color={Colors.onPrimary} strokeWidth={2} />, onPress: () => router.push('/wallet/withdraw' as never) },
            { id: 'exchange', label: 'Exchange',  icon: <RefreshCw size={20} color={Colors.onPrimary} strokeWidth={2} />, onPress: () => router.push('/services/fx' as never) },
          ]}
        />

        {wallet?.kycTierRequired ? <KycRequiredBanner requiredTier={wallet.kycTierRequired} /> : null}

        <Pressable
          style={({ pressed }) => [styles.tierBanner, shadow1, pressed && { opacity: 0.85 }]}
          onPress={() => router.push('/connect/wallet/tier/status' as never)}
        >
          <View style={styles.tierBannerIcon}>
            <ShieldCheck size={18} color={Colors.primary} strokeWidth={2} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.tierBannerTitle}>Account tier & limits</Text>
            <Text style={styles.tierBannerSubtitle}>View your verification tier and transaction limits</Text>
          </View>
          <ChevronRight size={18} color={Colors.onSurfaceVariant} strokeWidth={2} />
        </Pressable>

        <View style={styles.statsRow}>
          <LinearGradient colors={[Colors.iconBgTeal, 'rgba(72,184,172,0.04)']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[styles.statCard, shadow1]}>
            <View style={[styles.statIcon, { backgroundColor: Colors.iconBgTeal }]}>
              <ArrowDownLeft size={18} color={Colors.teal} strokeWidth={2} />
            </View>
            <Text style={styles.statLabel}>Income</Text>
            <Text
              ref={incomeFit.ref}
              style={[styles.statAmount, { color: Colors.teal, fontSize: incomeFit.fontSize }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.6}
            >
              {incomeAmountText}
            </Text>
          </LinearGradient>
          <LinearGradient colors={['rgba(220,38,38,0.06)', 'rgba(220,38,38,0.02)']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[styles.statCard, shadow1]}>
            <View style={[styles.statIcon, { backgroundColor: 'rgba(220,38,38,0.08)' }]}>
              <ArrowUpRight size={18} color={Colors.error} strokeWidth={2} />
            </View>
            <Text style={styles.statLabel}>Expenses</Text>
            <Text
              ref={expensesFit.ref}
              style={[styles.statAmount, { color: Colors.error, fontSize: expensesFit.fontSize }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.6}
            >
              {expensesAmountText}
            </Text>
          </LinearGradient>
        </View>

        <SectionHeader title="Transactions" />

        <View style={styles.tabRow}>
          {TABS.map((t) => (
            <Pressable key={t} onPress={() => setTab(t)} style={[styles.tabBtn, t === tab && styles.tabBtnActive]}>
              <Text style={[styles.tabLabel, t === tab && styles.tabLabelActive]}>{t}</Text>
            </Pressable>
          ))}
        </View>

        {txLoading ? (
          <ActivityIndicator size="small" color={Colors.primary} style={{ marginTop: Spacing.lg }} />
        ) : filtered.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>{activities.length === 0 ? 'No transactions yet.' : `No ${tab.toLowerCase()} transactions.`}</Text>
          </View>
        ) : (
          <View style={[styles.list, shadow1]}>
            {filtered.map((a, i) => (
              <Pressable key={a.id} onPress={() => router.push(`/wallet/transaction/${a.id}` as never)}>
                <RecentActivityCard activity={a} />
                {i < filtered.length - 1 && <View style={styles.divider} />}
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:     { flex: 1, backgroundColor: Colors.background },
  header:   { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.md, paddingBottom: Spacing.sm },
  title:    { ...Typography.headlineMd, color: Colors.onSurface },
  tierBanner: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginHorizontal: Spacing.containerMargin, marginBottom: Spacing.lg, padding: Spacing.md, borderRadius: Radius.lg, backgroundColor: Colors.surfaceContainerLowest, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  tierBannerIcon: { width: 36, height: 36, borderRadius: Radius.sm + 4, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.iconBgPurple },
  tierBannerTitle: { ...Typography.labelMd, color: Colors.onSurface, fontWeight: '600' },
  tierBannerSubtitle: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: 2 },
  statsRow: { flexDirection: 'row', gap: Spacing.md, paddingHorizontal: Spacing.containerMargin, marginBottom: Spacing.lg },
  statCard: { flex: 1, borderRadius: Radius.lg, padding: Spacing.md, gap: Spacing.xs, backgroundColor: Colors.surfaceContainerLowest, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  statIcon: { width: 36, height: 36, borderRadius: Radius.sm + 4, alignItems: 'center', justifyContent: 'center' },
  statLabel:{ ...Typography.labelSm, color: Colors.onSurfaceVariant },
  statAmount:{ ...Typography.titleMd, fontWeight: '700' },
  tabRow:   { flexDirection: 'row', gap: Spacing.sm, paddingHorizontal: Spacing.containerMargin, marginBottom: Spacing.md },
  tabBtn:   { paddingHorizontal: Spacing.md, paddingVertical: Spacing.xs, borderRadius: Radius.full, backgroundColor: Colors.surfaceContainerLow },
  tabBtnActive:   { backgroundColor: Colors.primaryContainer },
  tabLabel:       { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  tabLabelActive: { color: Colors.onPrimaryContainer },
  empty:    { alignItems: 'center', paddingVertical: Spacing.xl },
  emptyText:{ ...Typography.bodyMd, color: Colors.outline },
  list:     { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.xl, marginHorizontal: Spacing.containerMargin, paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  divider:  { height: 1, backgroundColor: Colors.surfaceContainerHigh },
});
