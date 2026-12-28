import React, { useEffect, useState } from 'react';
import { iconByName } from '@/lib/icons/byName';
import type { LucideIcon } from 'lucide-react-native';
import AlertTriangle from 'lucide-react-native/icons/triangle-exclamation-point';
import Check from 'lucide-react-native/icons/check';
import CreditCard from 'lucide-react-native/icons/credit-card';
import Info from 'lucide-react-native/icons/info';
import X from 'lucide-react-native/icons/x';
import { ScrollView, View, Text, Pressable, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import PrimaryButton from '@/components/PrimaryButton';
import StateView from '@/components/StateView';
import { useCampaign, useInitiateContribution } from '@/features/crowdfunding/hooks/useCrowdfunding';
import { PAYMENT_METHODS } from '@/features/crowdfunding/constants/crowdfunding.constants';
import { computeFees, formatNaira } from '@/features/crowdfunding/utils/crowdfundingFormatters';
import { generateIdempotencyKey, newContributionIdempotencyKey } from '@/utils/idempotency';
import type { PaymentMethod, ContributionDraft, InitiateContributionResult } from '@/features/crowdfunding/types/crowdfunding.types';
import { usePurchasePayment, PaymentSheet, useGatewayCheckout } from '@/features/payments';
import { initiateContributionPaystack } from '@/features/crowdfunding/api/crowdfunding.api';
import { contributionCardDirectAvailable, contributionResolverRoute } from '@/features/crowdfunding/api/cardCheckout';

export default function ContributeSummaryScreen() {
  const params = useLocalSearchParams<{ id: string; amountKobo: string; anonymous?: string; message?: string; rewardTierId?: string }>();
  const { data: c, isLoading, isError, refetch } = useCampaign(params.id);
  const initiate = useInitiateContribution();
  const checkout = usePurchasePayment<InitiateContributionResult>();
  // CARD / BANK_TRANSFER / USSD are a genuinely separate, server-initiated Paystack
  // rail (backend/internal/crowdfunding/paystackcheckout) — NOT usePurchasePayment's
  // built-in card option, which tops the wallet up and then spends the credit. That
  // would move a donation through a wallet balance the donor never asked for, and
  // would re-impose the KYC-tier gate the card rail exists to avoid. See the
  // WALLETFREE RULE in src/features/crowdfunding/api/cardCheckout.ts.
  const paystackCheckout = useGatewayCheckout();
  const [cardError, setCardError] = useState<string | null>(null);
  // useGatewayCheckout reports its own failures (a refused initiate, a bad
  // authorization_url) while the sheet is already closed, so they need a home on
  // this screen or the donor taps "Pay" and sees nothing happen.
  useEffect(() => {
    if (paystackCheckout.error) setCardError(paystackCheckout.error);
  }, [paystackCheckout.error]);

  const amountKobo = Number(params.amountKobo ?? 0);
  const [method, setMethod] = useState<PaymentMethod>('WALLET');
  const [accepted, setAccepted] = useState(false);

  const fees = computeFees(amountKobo);
  const tier = c?.rewardTiers.find((t) => t.id === params.rewardTierId) ?? null;

  const pay = () => {
    setCardError(null);
    const draft: ContributionDraft = {
      campaignId: params.id,
      amountKobo,
      anonymous: params.anonymous === '1',
      message: params.message ?? null,
      rewardTierId: params.rewardTierId ?? null,
      shipping: null,
      paymentMethod: method,
      acceptedRefundPolicy: accepted,
    };
    // Card rails: the SERVER initializes the transaction (so the amount it freezes
    // is the amount verified before the contribution is written), the in-app SDK
    // resumes it, and the resolver screen owns confirmation.
    if (method !== 'WALLET') {
      if (!contributionCardDirectAvailable(params.id)) {
        setCardError('This campaign cannot take a card payment yet. Pay from your wallet instead.');
        return;
      }
      paystackCheckout.start({
        domain: 'crowdfunding',
        initialize: async ({ email }) => {
          const intent = await initiateContributionPaystack({
            campaignId: params.id,
            amountKobo: fees.totalKobo,
            // One key per attempt is safe here: the server derives the reference
            // from it, and a fresh checkout is a new intent.
            idempotencyKey: newContributionIdempotencyKey(),
            // Only set on the retry after the server answered email_required;
            // otherwise it uses the email the account registered with.
            email,
          });
          return { authorizationUrl: intent.authorizationUrl, reference: intent.reference };
        },
        onResolved: (res) => {
          router.replace(contributionResolverRoute(res.reference, params.id) as never);
        },
      });
      return;
    }
    checkout.start({
      amountKobo: fees.totalKobo,
      title: 'Contribute to campaign',
      // WALLET only: charge the balance directly, no method chooser (the redundant
      // second modal). The card rails never reach here — they took the server-
      // initiated checkout above.
      method: 'wallet',
      domain: 'crowdfunding',
      charge: () => initiate.mutateAsync({ draft, idempotencyKey: generateIdempotencyKey() }),
      onPaid: (res) => {
        // Hand the processing screen the contribution ID, not a reference: the
        // live charge returns no reference, and the confirmation read is keyed
        // on the id. `status` travels with it so processing knows whether the
        // charge already came back final (wallet/card) or is genuinely awaiting
        // an out-of-band payment (bank transfer / USSD).
        router.replace(
          `/crowdfunding/contribute/${params.id}/processing?contributionId=${encodeURIComponent(res.contributionId)}&status=${res.status}`,
        );
      },
    });
  };

  if (isLoading) return <SafeAreaView style={styles.safe} edges={['top']}><ScreenHeader title="Review" /><StateView kind="loading" /></SafeAreaView>;
  if (isError || !c) return <SafeAreaView style={styles.safe} edges={['top']}><ScreenHeader title="Review" /><StateView kind="error" title="Couldn't load" actionLabel="Retry" onAction={refetch} /></SafeAreaView>;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Review & pay" />
      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        {/* Campaign summary */}
        <View style={styles.campaignRow}>
          <Text style={styles.campaignTitle} numberOfLines={2}>{c.title}</Text>
          {tier ? <Text style={styles.tierLine}>Reward: {tier.title}</Text> : null}
        </View>

        {/* Payment method */}
        <Text style={styles.sectionTitle}>Payment method</Text>
        {PAYMENT_METHODS.map((pm) => {
          const Icon = iconByName(pm.icon) ?? CreditCard;
          const active = method === pm.value;
          return (
            <Pressable
              key={pm.value}
              style={[styles.method, active && styles.methodActive]}
              onPress={() => setMethod(pm.value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: active }}
            >
              <View style={[styles.methodIcon, active && styles.methodIconActive]}>
                <Icon size={18} color={active ? Colors.onPrimary : Colors.primary} strokeWidth={2.2} />
              </View>
              <View style={styles.methodBody}>
                <Text style={styles.methodLabel}>{pm.label}</Text>
                <Text style={styles.methodSub}>{pm.description}</Text>
              </View>
              {active && <Check size={18} color={Colors.primary} strokeWidth={2.6} />}
            </Pressable>
          );
        })}

        {/* Fee breakdown. The platform's cut comes OUT of what the campaign
            receives — it is not added to what the contributor pays, so the
            total below is the contribution itself. */}
        <Text style={styles.sectionTitle}>Summary</Text>
        <View style={styles.feeCard}>
          <FeeRow label="Your contribution" value={formatNaira(fees.contributionKobo)} />
          <FeeRow label="Platform fee (10%)" value={`− ${formatNaira(fees.platformFeeKobo)}`} />
          <FeeRow label="Campaign receives" value={formatNaira(fees.netToCampaignKobo)} />
          <View style={styles.feeDivider} />
          <FeeRow label="Total to pay" value={formatNaira(fees.totalKobo)} bold />
          <View style={styles.infoRow}>
            <Info size={13} color={Colors.onSurfaceVariant} strokeWidth={2} />
            <Text style={styles.infoText}>You pay {formatNaira(fees.totalKobo)}. The platform fee is deducted from the campaign's payout, so the campaign receives {formatNaira(fees.netToCampaignKobo)}.</Text>
          </View>
        </View>

        {/* Refund acceptance */}
        <Pressable style={styles.acceptRow} onPress={() => setAccepted((v) => !v)} accessibilityRole="checkbox" accessibilityState={{ checked: accepted }}>
          <View style={[styles.checkbox, accepted && styles.checkboxOn]}>
            {accepted && <Check size={14} color={Colors.onPrimary} strokeWidth={3} />}
          </View>
          <Text style={styles.acceptText}>
            I have read and accept the <Text style={styles.acceptLink} onPress={() => router.push(`/crowdfunding/campaign/${c.id}`)}>refund policy</Text> for this campaign.
          </Text>
        </Pressable>
      </ScrollView>

      {cardError && (
        <View style={styles.errRow} accessibilityLiveRegion="polite">
          <AlertTriangle size={16} color={Colors.error} strokeWidth={2} />
          <Text style={styles.errText}>{cardError}</Text>
          <Pressable onPress={() => setCardError(null)} hitSlop={10} accessibilityLabel="Dismiss">
            <X size={16} color={Colors.onSurfaceVariant} strokeWidth={2} />
          </Pressable>
        </View>
      )}
      <View style={styles.footer}>
        <PrimaryButton
          label={`Pay ${formatNaira(fees.totalKobo)}`}
          onPress={pay}
          loading={initiate.isPending || paystackCheckout.phase === 'initializing'}
          disabled={!accepted}
        />
      </View>
      <PaymentSheet controller={checkout} />
      {/* Hosts the in-app Paystack checkout for the card-direct rail. */}
      <paystackCheckout.Sheet />
    </SafeAreaView>
  );
}

function FeeRow({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <View style={styles.feeRow}>
      <Text style={[styles.feeLabel, bold && styles.feeLabelBold]}>{label}</Text>
      <Text style={[styles.feeValue, bold && styles.feeValueBold]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  body: { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.lg },
  campaignRow: { backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.md },
  campaignTitle: { ...Typography.labelLg, color: Colors.onSurface },
  tierLine: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: 2 },
  sectionTitle: { ...Typography.labelMd, color: Colors.onSurface, marginTop: Spacing.md, marginBottom: Spacing.sm },
  method: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1.5, borderColor: Colors.surfaceContainerHigh, padding: Spacing.md, marginBottom: Spacing.sm },
  methodActive: { borderColor: Colors.primary, backgroundColor: Colors.surfaceContainerLow },
  methodIcon: { width: 40, height: 40, borderRadius: Radius.md, backgroundColor: Colors.surfaceContainerLow, alignItems: 'center', justifyContent: 'center' },
  methodIconActive: { backgroundColor: Colors.primary },
  methodBody: { flex: 1 },
  methodLabel: { ...Typography.labelLg, color: Colors.onSurface },
  methodSub: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  feeCard: { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, padding: Spacing.md, gap: Spacing.sm },
  feeRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  feeLabel: { ...Typography.bodyMd, color: Colors.onSurfaceVariant },
  feeLabelBold: { ...Typography.labelLg, color: Colors.onSurface },
  feeValue: { ...Typography.bodyMd, color: Colors.onSurface },
  feeValueBold: { ...Typography.titleMd, color: Colors.primary },
  feeDivider: { height: 1, backgroundColor: Colors.surfaceContainerHigh },
  infoRow: { flexDirection: 'row', gap: 6, alignItems: 'flex-start', marginTop: 2 },
  infoText: { ...Typography.caption, color: Colors.onSurfaceVariant, flex: 1 },
  acceptRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, marginTop: Spacing.lg },
  checkbox: { width: 22, height: 22, borderRadius: Radius.sm, borderWidth: 1.5, borderColor: Colors.outline, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  checkboxOn: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  acceptText: { ...Typography.bodySm, color: Colors.onSurfaceVariant, flex: 1 },
  acceptLink: { color: Colors.secondary, fontWeight: '600' as const },
  footer: { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.md, paddingTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.surfaceContainerHigh },
  errRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.sm },
  errText: { ...Typography.labelSm, color: Colors.error, flex: 1 },
});
