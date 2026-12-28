import ArrowUpFromLine from 'lucide-react-native/icons/arrow-up-from-line';
import Fingerprint from 'lucide-react-native/icons/fingerprint-pattern';
import Info from 'lucide-react-native/icons/info';
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import PrimaryButton from '@/components/PrimaryButton';
import StateView from '@/components/StateView';
import TextInputField from '@/components/TextInputField';
import { AssetIcon } from '@/features/crypto/components';
import { VolatilityWarning } from '@/features/crypto/components';
import { useAddresses, useAssets, useQuoteWithdrawal } from '@/features/crypto/hooks/useCrypto';
import { authorizePin } from '@/features/security/authorizePin';
import { formatCrypto, formatFiatObj } from '@/features/crypto/utils/cryptoFormatters';
import { WITHDRAWAL_DISCLOSURE, MANUAL_REVIEW_NOTE } from '@/features/crypto/constants/crypto.constants';

function maskAddress(value: string): string {
  const v = value.replace(/\s/g, '');
  return v.length <= 16 ? v : `${v.slice(0, 10)}…${v.slice(-6)}`;
}

export default function WithdrawReviewScreen() {
  const p = useLocalSearchParams<{ assetId: string; symbol: string; networkId: string; addressId: string; amount: string }>();
  const assets = useAssets();
  const addresses = useAddresses(p.symbol);
  const quoteM = useQuoteWithdrawal();
  const fired = useRef(false);

  const asset = assets.data?.find((a) => a.id === p.assetId);
  const address = (addresses.data ?? []).find((a) => a.id === p.addressId);

  useEffect(() => {
    if (fired.current || !asset) return;
    fired.current = true;
    quoteM.mutate({ assetId: p.assetId, symbol: p.symbol, networkId: p.networkId, addressId: p.addressId, amount: Number(p.amount) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset]);

  const quote = quoteM.data;
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState<string | undefined>();
  const [authorizing, setAuthorizing] = useState(false);

  // Every read gets its own branch before the spinner: a failed request never
  // resolves to data, so checking only `isLoading` left the screen spinning for ever.
  if (assets.isError || addresses.isError) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Review withdrawal" />
        <StateView
          kind="error"
          title="Couldn't load this withdrawal"
          message={(assets.error as Error)?.message ?? (addresses.error as Error)?.message ?? 'Please try again.'}
          actionLabel="Back"
          onAction={() => goBack('/crypto/withdraw')}
        />
      </SafeAreaView>
    );
  }
  if (quoteM.isError) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Review withdrawal" />
        <StateView
          kind="error"
          title="Couldn't price this withdrawal"
          message={(quoteM.error as Error)?.message ?? 'The network fee could not be calculated. Your balance is unchanged.'}
          actionLabel="Back"
          onAction={() => goBack('/crypto/withdraw')}
        />
      </SafeAreaView>
    );
  }
  if (assets.isLoading || addresses.isLoading) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Review withdrawal" />
        <StateView kind="loading" message="Loading…" />
      </SafeAreaView>
    );
  }
  // The screen was opened against a reference the server no longer returns — a
  // deleted address or an asset taken off trade. No quote is ever requested for a
  // missing asset, so this has to be an answer, not the fee spinner for ever.
  if (!asset || !address) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Review withdrawal" />
        <StateView
          kind="error"
          title="This withdrawal can't be prepared"
          message="The asset or destination address is no longer available on your account."
          actionLabel="Back"
          onAction={() => goBack('/crypto/withdraw')}
        />
      </SafeAreaView>
    );
  }
  if (quoteM.isPending || !quote) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Review withdrawal" />
        <StateView kind="loading" message="Estimating network fee…" />
      </SafeAreaView>
    );
  }

  const decimals = asset.decimals;

  const confirm = async () => {
    if (pin.length < 4) { setPinError('Enter your 4-digit transaction PIN.'); return; }
    setAuthorizing(true);
    setPinError(undefined);
    // /crypto/withdrawals takes no credential in the body, so the step-up is checked
    // centrally here rather than trusted to a field that only counted digits.
    const failure = await authorizePin(pin);
    setAuthorizing(false);
    if (failure) {
      setPin('');
      setPinError(failure);
      return;
    }
    router.push({
      pathname: '/crypto/withdraw/processing',
      params: { assetId: p.assetId, symbol: p.symbol, networkId: p.networkId, addressId: p.addressId, amount: p.amount },
    });
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Review withdrawal" subtitle={`Send ${asset.symbol}`} />

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        {/* Hero */}
        <View style={styles.hero}>
          <View style={styles.heroIcon}>
            <AssetIcon symbol={asset.symbol} color={asset.iconColor} size={48} />
          </View>
          <Text style={styles.heroLabel}>You're withdrawing</Text>
          <Text style={styles.heroAmount}>{formatCrypto(quote.amount.amount, asset.symbol, decimals)}</Text>
          <Text style={styles.heroFiat}>≈ {formatFiatObj(quote.fiatValue)}</Text>
        </View>

        {/* Destination */}
        <View style={styles.card}>
          <Row label="To" value={address?.label ?? 'Address'} />
          <Row label="Address" value={maskAddress(address?.address ?? '')} mono />
          <Row label="Network" value={quote.networkName} />
        </View>

        {/* Fee breakdown */}
        <View style={styles.card}>
          <Row label="Amount" value={formatCrypto(quote.amount.amount, asset.symbol, decimals)} />
          <Row label="Network fee" value={formatCrypto(quote.networkFee.amount, asset.symbol, decimals)} muted />
          <Row label="Processing fee" value={formatFiatObj(quote.paymaxFee)} muted />
          <View style={styles.divider} />
          <Row label="Recipient gets" value={formatCrypto(quote.receiveAmount.amount, asset.symbol, decimals)} emphasis />
        </View>

        {/* Irreversibility warning */}
        <VolatilityWarning message={WITHDRAWAL_DISCLOSURE} />

        {/* Manual-review note: the server states whether this withdrawal is parked
            for compliance, so the promise is made only when it is true. */}
        {quote.requiresManualReview ? (
          <View style={styles.note}>
            <Info size={14} color={Colors.onPrimaryFixedVariant} strokeWidth={2} />
            <Text style={styles.noteText}>{MANUAL_REVIEW_NOTE}</Text>
          </View>
        ) : null}

        {/* Step-up authorisation, verified centrally before the withdrawal is opened. */}
        <View style={styles.pinCard}>
          <View style={styles.pinHead}>
            <Fingerprint size={18} color={Colors.primary} strokeWidth={2} />
            <Text style={styles.pinTitle}>Authorize with your PIN</Text>
          </View>
          <Text style={styles.pinHint}>Confirm this withdrawal with your 4-digit transaction PIN.</Text>
          <TextInputField
            label="Transaction PIN"
            placeholder="Enter 4-digit PIN"
            keyboardType="number-pad"
            maxLength={4}
            secure
            value={pin}
            onChangeText={(t) => { setPin(t.replace(/\D/g, '').slice(0, 4)); if (pinError) setPinError(undefined); }}
            error={pinError}
          />
        </View>
      </ScrollView>

      <SafeAreaView edges={['bottom']} style={styles.footer}>
        <PrimaryButton label="Confirm withdrawal" onPress={() => { void confirm(); }} loading={authorizing} />
      </SafeAreaView>
    </SafeAreaView>
  );
}

function Row({ label, value, emphasis, muted, mono }: { label: string; value: string; emphasis?: boolean; muted?: boolean; mono?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={[styles.rowLabel, muted && styles.rowMuted]}>{label}</Text>
      <Text style={[styles.rowValue, emphasis && styles.rowEmphasis, muted && styles.rowMutedValue, mono && styles.mono]} numberOfLines={1}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  scroll: { padding: Spacing.containerMargin, gap: Spacing.md },
  hero: {
    alignItems: 'center', backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.xl,
    borderWidth: 1, borderColor: Colors.surfaceContainerHigh, paddingVertical: Spacing.lg, gap: 4,
  },
  heroIcon: { marginBottom: Spacing.xs },
  heroLabel: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  heroAmount: { ...Typography.headlineMd, color: Colors.onSurface },
  heroFiat: { ...Typography.bodyMd, color: Colors.onSurfaceVariant },
  card: { backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.lg, padding: Spacing.md, gap: Spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.md },
  rowLabel: { ...Typography.bodyMd, color: Colors.onSurface, flexShrink: 0 },
  rowValue: { ...Typography.labelLg, color: Colors.onSurface, textAlign: 'right', flexShrink: 1 },
  rowEmphasis: { color: Colors.primary },
  rowMuted: { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  rowMutedValue: { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  mono: { ...Typography.labelMd },
  divider: { height: 1, backgroundColor: Colors.surfaceContainerHigh, marginVertical: 2 },
  note: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, backgroundColor: Colors.iconBgPurple, borderRadius: Radius.lg, padding: Spacing.md },
  noteText: { ...Typography.labelSm, color: Colors.onSurface, flex: 1, lineHeight: 18 },
  pinCard: { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, padding: Spacing.md },
  pinHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.xs },
  pinTitle: { ...Typography.titleMd, color: Colors.onSurface },
  pinHint: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginBottom: Spacing.md, lineHeight: 18 },
  footer: { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.md, paddingTop: Spacing.sm },
});
