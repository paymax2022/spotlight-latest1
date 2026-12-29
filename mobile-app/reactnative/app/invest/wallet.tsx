import ArrowDownToLine from 'lucide-react-native/icons/arrow-down-to-line';
import ArrowUpFromLine from 'lucide-react-native/icons/arrow-up-from-line';
import Lock from 'lucide-react-native/icons/lock';
import React, { useState } from 'react';
import { View, Text, TextInput, ScrollView, Pressable, StyleSheet, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { confirmAsync } from '@/lib/confirm';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import PrimaryButton from '@/components/PrimaryButton';
import { useInvestWallet, useDeposit, useWithdraw } from '@/features/invest/hooks/useInvest';
import { formatNaira, nairaToKobo } from '@/features/invest/utils/format';

type Mode = 'deposit' | 'withdraw';

export default function InvestWalletScreen() {
  const wallet = useInvestWallet();
  const deposit = useDeposit();
  const withdraw = useWithdraw();
  const [mode, setMode] = useState<Mode>('deposit');
  const [amount, setAmount] = useState('');
  const [pin, setPin] = useState('');

  const w = wallet.data;
  const amountKobo = nairaToKobo(amount);
  const busy = deposit.isPending || withdraw.isPending;
  const max = mode === 'withdraw' ? (w?.withdrawable_cash_kobo ?? 0) : Number.MAX_SAFE_INTEGER;
  const pinValid = /^\d{4,6}$/.test(pin);
  const invalid = amountKobo <= 0 || amountKobo > max || (mode === 'withdraw' && !pinValid);

  async function submit() {
    try {
      if (mode === 'deposit') await deposit.mutateAsync(amountKobo);
      else await withdraw.mutateAsync({ amountKobo, pin });
      setAmount('');
      setPin('');
      Alert.alert('Success', mode === 'deposit' ? 'Funds added to your invest wallet.' : 'Withdrawal to your Spotlight wallet is on its way.');
    } catch (e: any) {
      if (e?.response?.data?.code === 'pin_not_set') {
        const ok = await confirmAsync({ title: 'Set a transaction PIN', message: 'You need a transaction PIN before you can withdraw.', confirmLabel: 'Set PIN' });
        if (ok) router.push('/invest/security/pin');
        return;
      }
      Alert.alert('Could not complete', e?.response?.data?.error ?? 'Please try again.');
    }
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Invest wallet" />
      {wallet.isLoading ? (
        <StateView kind="loading" />
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: Spacing.xxl }} keyboardShouldPersistTaps="handled">
          <View style={[styles.balanceCard, shadow1]}>
            <Text style={styles.balanceLabel}>Available cash</Text>
            <Text style={styles.balanceValue}>{formatNaira(w?.available_cash_kobo ?? 0)}</Text>
            <View style={styles.metaRow}>
              <Meta label="Locked" value={formatNaira(w?.locked_cash_kobo ?? 0)} />
              <Meta label="Pending settlement" value={formatNaira(w?.pending_settlement_kobo ?? 0)} />
            </View>
          </View>

          <View style={styles.toggle}>
            <Pressable style={[styles.toggleBtn, mode === 'deposit' && styles.toggleActive]} onPress={() => setMode('deposit')}>
              <ArrowDownToLine size={16} color={mode === 'deposit' ? Colors.onPrimary : Colors.onSurfaceVariant} />
              <Text style={[styles.toggleText, mode === 'deposit' && styles.toggleTextActive]}>Add funds</Text>
            </Pressable>
            <Pressable style={[styles.toggleBtn, mode === 'withdraw' && styles.toggleActive]} onPress={() => setMode('withdraw')}>
              <ArrowUpFromLine size={16} color={mode === 'withdraw' ? Colors.onPrimary : Colors.onSurfaceVariant} />
              <Text style={[styles.toggleText, mode === 'withdraw' && styles.toggleTextActive]}>Withdraw</Text>
            </Pressable>
          </View>

          <View style={styles.amountBlock}>
            <Text style={styles.amountLabel}>
              {mode === 'deposit' ? 'Amount to add from Spotlight wallet' : 'Amount to withdraw to Spotlight wallet'}
            </Text>
            <View style={styles.amountInputRow}>
              <Text style={styles.currency}>₦</Text>
              <TextInput
                value={amount}
                onChangeText={setAmount}
                placeholder="0"
                placeholderTextColor={Colors.outline}
                keyboardType="decimal-pad"
                style={styles.amountInput}
              />
            </View>
            {mode === 'withdraw' && (
              <Text style={styles.hint}>Withdrawable: {formatNaira(w?.withdrawable_cash_kobo ?? 0)}</Text>
            )}
            {amountKobo > max && mode === 'withdraw' && (
              <Text style={styles.err}>Amount exceeds your withdrawable balance.</Text>
            )}
          </View>

          {mode === 'withdraw' && (
            <View style={styles.pinBlock}>
              <View style={styles.pinHeader}>
                <Lock size={16} color={Colors.onSurfaceVariant} />
                <Text style={styles.pinLabel}>Enter your PIN to confirm</Text>
              </View>
              <TextInput
                value={pin}
                onChangeText={(t) => setPin(t.replace(/[^0-9]/g, '').slice(0, 6))}
                placeholder="••••"
                placeholderTextColor={Colors.outline}
                keyboardType="number-pad"
                secureTextEntry
                style={styles.pinInput}
                maxLength={6}
              />
            </View>
          )}

          <View style={{ paddingHorizontal: Spacing.containerMargin, marginTop: Spacing.lg }}>
            <PrimaryButton
              label={mode === 'deposit' ? 'Add funds' : 'Withdraw'}
              onPress={submit}
              loading={busy}
              disabled={invalid || busy}
            />
          </View>

          <Text style={styles.note}>
            Your investment cash is held separately from your main Spotlight wallet. Every movement is
            recorded as a double-entry ledger transaction.
          </Text>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={styles.metaLabel}>{label}</Text>
      <Text style={styles.metaValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  balanceCard: {
    marginHorizontal: Spacing.containerMargin, marginTop: Spacing.sm,
    backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.xl, padding: Spacing.cardPadding,
    borderWidth: 1, borderColor: Colors.outlineVariant,
  },
  balanceLabel: { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  balanceValue: { ...Typography.headlineLg, color: Colors.onSurface, marginTop: 2 },
  metaRow: { flexDirection: 'row', marginTop: Spacing.md, gap: Spacing.md },
  metaLabel: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  metaValue: { ...Typography.labelLg, color: Colors.onSurface },
  toggle: {
    flexDirection: 'row', marginHorizontal: Spacing.containerMargin, marginTop: Spacing.lg,
    backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.lg, padding: 4, gap: 4,
  },
  toggleBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: 12, borderRadius: Radius.md,
  },
  toggleActive: { backgroundColor: Colors.primary },
  pinBlock: { paddingHorizontal: Spacing.containerMargin, marginTop: Spacing.lg },
  pinHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: Spacing.sm },
  pinLabel: { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  pinInput: {
    backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.lg, height: 56,
    ...Typography.titleLg, color: Colors.onSurface, textAlign: 'center', letterSpacing: 8,
  },
  toggleText: { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  toggleTextActive: { color: Colors.onPrimary },
  amountBlock: { paddingHorizontal: Spacing.containerMargin, marginTop: Spacing.lg, alignItems: 'center' },
  amountLabel: { ...Typography.labelMd, color: Colors.onSurfaceVariant, textAlign: 'center' },
  amountInputRow: { flexDirection: 'row', alignItems: 'center', marginTop: Spacing.sm },
  currency: { ...Typography.headlineLg, color: Colors.onSurface },
  amountInput: { ...Typography.displayLg, fontSize: 44, letterSpacing: -0.88, color: Colors.onSurface, minWidth: 120, textAlign: 'center', padding: 0 },
  hint: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.xs },
  err: { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.xs },
  note: { ...Typography.labelSm, color: Colors.onSurfaceVariant, paddingHorizontal: Spacing.containerMargin, marginTop: Spacing.lg },
});
