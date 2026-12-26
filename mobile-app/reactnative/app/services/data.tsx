import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import CheckCircle2 from 'lucide-react-native/icons/circle-check';
import CircleHelp from 'lucide-react-native/icons/circle-question-mark';
import Clock from 'lucide-react-native/icons/clock';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import X from 'lucide-react-native/icons/x';
import React, { useMemo, useRef, useState } from 'react';
import PhoneNumberInput from '@/components/PhoneNumberInput';
import ContactPickerModal from '@/features/visitor/components/ContactPickerModal';
import { toE164, toNsn } from '@/lib/phone/phone';
import {
  View, Text, Image, ScrollView, StyleSheet, Pressable, Platform, Modal, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';

const DATA_BANNER_URL = 'https://res.cloudinary.com/paymax/image/upload/v1792924527/Purple_fintech_data_bundle_banner_pyoorm.png';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm, Controller } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import TextInputField from '@/components/TextInputField';
import SelectField from '@/components/SelectField';
import PrimaryButton from '@/components/PrimaryButton';
import BillReviewSecurityPanel, { calculateBillReview, formatNaira } from '@/components/BillReviewSecurityPanel';
import PaymentMethodSelector, { type PaymentMethod } from '@/components/PaymentMethodSelector';
import { Colors } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { shadow1, shadow2 } from '@/constants/tokens';
import { getDataNetworks, getDataPlans, initiateDataPaystack, purchaseData, getProviderLogos, resolveProviderImage } from '@/api/billing.api';
import { getWalletTransactions } from '@/api/wallet.api';
import { useGatewayCheckout } from '@/features/payments';
import { useBillKycPrompt } from '@/features/services/useBillKycPrompt';
import ProviderLogo from '@/components/ProviderLogo';
import { getWallet } from '@/api/wallet.api';
import { getErrorMessage } from '@/utils/errorMapper';
import { generateIdempotencyKey } from '@/utils/idempotency';
import { Network, DataPlan } from '@/types/billing';
import { HomeMenuButton } from '@/components/HomeMenu';

const schema = z.object({
  phoneNumber: z
    .string()
    .min(10, 'Enter a valid phone number')
    .regex(/^(\+234|0)[789][01]\d{8}$/, 'Enter a valid Nigerian phone number'),
});
type Form = z.infer<typeof schema>;

export default function DataScreen() {
  const qc = useQueryClient();
  const [selectedNetwork, setSelectedNetwork] = useState<Network | null>(null);
  const [selectedPlan, setSelectedPlan]       = useState<DataPlan | null>(null);
  const [showConfirm, setShowConfirm]         = useState(false);
  const [pendingPhone, setPendingPhone]       = useState('');
  const [transactionPin, setTransactionPin]   = useState('');
  const [pinError, setPinError]               = useState('');
  const [priceWarning, setPriceWarning]       = useState('');
  const [saveBeneficiary, setSaveBeneficiary] = useState(false);
  const [paymentMethod,   setPaymentMethod]   = useState<PaymentMethod>('WALLET');
  const [paystackLoading, setPaystackLoading] = useState(false);
  const [contactsOpen, setContactsOpen]       = useState(false);
  const [paystackError,   setPaystackError]   = useState('');
  const idemKeyRef = useRef('');
  const confirmInFlightRef = useRef(false);

  const { data: networks = [], isLoading: netsLoading } = useQuery({
    queryKey: ['data-networks'],
    queryFn:  getDataNetworks,
  });

  const { data: providerLogos = [] } = useQuery({
    queryKey: ['provider-logos', 'data'],
    queryFn:  () => getProviderLogos('data'),
    staleTime: 60 * 60 * 1000,
  });

  const { data: plans = [], isLoading: plansLoading, refetch: refetchPlans } = useQuery({
    queryKey: ['data-plans', selectedNetwork?.code],
    queryFn:  () => getDataPlans(selectedNetwork!.code),
    enabled:  !!selectedNetwork,
  });

  const { data: wallet } = useQuery({
    queryKey: ['wallet'],
    queryFn:  getWallet,
  });

  const { data: dataTxPage } = useQuery({
    queryKey: ['utility-transactions', 'recent', 5, 'DATA'],
    queryFn:  () => getWalletTransactions({ serviceType: 'DATA', page: 1, limit: 5 }),
    staleTime: 30_000,
  });

  const dataTransactions = dataTxPage?.items ?? [];

  // Build the dropdown options from the provider adapter's plans. SelectField
  // keys options by their label string, so labels must be unique — de-dupe by
  // suffixing a counter when a network exposes plans with identical labels.
  const planOptions = useMemo(() => {
    const seen = new Map<string, number>();
    return plans
      .filter((p) => p.isActive)
      .map((plan) => {
        const detail = [plan.allowance, plan.validity].filter(Boolean).join(' · ');
        let label = `${plan.name}${detail ? ` · ${detail}` : ''} — ₦${plan.sellingPrice.toLocaleString()}`;
        const n = seen.get(label) ?? 0;
        seen.set(label, n + 1);
        if (n > 0) label = `${label} (${n + 1})`;
        return { label, plan };
      });
  }, [plans]);

  const selectedPlanLabel = selectedPlan
    ? planOptions.find((o) => o.plan.id === selectedPlan.id)?.label ?? ''
    : '';

  const { control, handleSubmit, setValue, formState: { errors } } = useForm<Form>({ resolver: zodResolver(schema) });

  const promptKyc = useBillKycPrompt();
  const { mutate: purchase, isPending, error: purchaseError } = useMutation({
    mutationFn: purchaseData,
    onSuccess: (result) => {
      confirmInFlightRef.current = false;
      setShowConfirm(false);
      qc.invalidateQueries({ queryKey: ['wallet'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['wallet-transactions'] });
      const txId = String((result as Record<string, unknown>).transactionId ?? '');
      router.push(`/services/receipt/${txId}` as never);
    },
    onError: (err) => {
      confirmInFlightRef.current = false;
      void promptKyc(err);
    },
  });

  const onPressReview = handleSubmit((values) => {
    if (!selectedNetwork) { alert('Please select a network.'); return; }
    if (!selectedPlan)    { alert('Please select a data plan.'); return; }
    setPendingPhone(values.phoneNumber);
    setShowConfirm(true);
  });

  const onConfirmWallet = async () => {
    if (!selectedNetwork || !selectedPlan) return;
    if (confirmInFlightRef.current || isPending) return;
    const review = calculateBillReview(selectedPlan.sellingPrice, wallet?.balance);
    if (review.insufficient) {
      setPinError('Top up your wallet before confirming this payment.');
      return;
    }
    if (!/^\d{4}$/.test(transactionPin)) {
      setPinError('Enter your 4-digit transaction PIN.');
      return;
    }
    const latest = await refetchPlans();
    const freshPlan = latest.data?.find((plan) => plan.id === selectedPlan.id);
    if (!freshPlan || !freshPlan.isActive || freshPlan.sellingPrice !== selectedPlan.sellingPrice) {
      setPriceWarning('This data plan changed. Re-select the plan before paying.');
      return;
    }
    setPinError('');
    setPriceWarning('');
    confirmInFlightRef.current = true;
    idemKeyRef.current = generateIdempotencyKey();
    purchase({
      networkCode:    selectedNetwork.code,
      phoneNumber:    pendingPhone,
      planId:         selectedPlan.id,
      paymentMethod:  'WALLET',
      idempotencyKey: idemKeyRef.current,
      transactionPin,
    });
  };

  // In-app Paystack SDK checkout (flag-gated); falls back to the legacy redirect.
  const paystackCheckout = useGatewayCheckout();
  React.useEffect(() => {
    if (paystackCheckout.error) setPaystackError(paystackCheckout.error);
  }, [paystackCheckout.error]);

  const onConfirmPaystack = async () => {
    if (!selectedPlan) return;
    setPaystackLoading(true);
    setPaystackError('');
    try {
      if (!selectedNetwork || !pendingPhone) return;
      await paystackCheckout.start({
        domain: 'bills',
        initialize: async () => {
          const r = await initiateDataPaystack({
            networkCode: selectedNetwork.code,
            phoneNumber: pendingPhone,
            planId: selectedPlan.id,
            idempotencyKey: generateIdempotencyKey(),
          });
          if (!r.authorizationUrl) throw new Error('Paystack did not return a payment URL.');
          return { authorizationUrl: r.authorizationUrl, reference: r.paymentReference };
        },
        onResolved: (res) => { setShowConfirm(false); router.replace(`/services/paystack/${res.reference}` as never); },
      });
    } catch (err: unknown) {
      if (!(await promptKyc(err))) setPaystackError(getErrorMessage(err));
    } finally {
      setPaystackLoading(false);
    }
  };

  const onConfirm = () => {
    if (paymentMethod === 'PAYSTACK') return onConfirmPaystack();
    return onConfirmWallet();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.topBar}>
        <Pressable onPress={() => goBack('/services')} style={styles.iconBtn}>
          <ArrowLeft size={22} color={Colors.primary} strokeWidth={2.2} />
        </Pressable>
        <Text style={styles.topTitle}>Buy Data</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Pressable style={styles.iconBtn}>
            <CircleHelp size={21} color={Colors.primary} strokeWidth={2} />
          </Pressable>
          <HomeMenuButton />
        </View>
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        <Image
          source={{ uri: DATA_BANNER_URL }}
          accessibilityLabel="Buy data bundle"
          style={[styles.heroBanner, shadow2]}
          resizeMode="cover"
        />

        <View style={[styles.card, shadow1]}>
          <Text style={styles.sectionTitle}>Select Network</Text>
          {netsLoading ? (
            <ActivityIndicator size="small" color={Colors.primary} style={{ marginVertical: Spacing.md }} />
          ) : (
            // Logo only, same treatment as Buy Airtime: the networks are recognised
            // by their marks and the caption beneath was a brand name repeating the
            // logo. The name still reaches a screen reader through
            // accessibilityLabel and the chosen one through Payment Summary.
            <View style={styles.providerGrid}>
              {networks.filter((n) => n.isActive).map((net) => {
                const active = selectedNetwork?.id === net.id;
                return (
                  <Pressable
                    key={net.id}
                    onPress={() => { setSelectedNetwork(net); setSelectedPlan(null); }}
                    accessibilityRole="button"
                    accessibilityLabel={net.name}
                    accessibilityState={{ selected: active }}
                    style={[styles.providerCard, active && styles.providerCardActive]}
                  >
                    <ProviderLogo code={net.code} name={net.name} fill logoUri={resolveProviderImage(providerLogos, net.code, net.name)} />
                    {active && (
                      <View style={styles.providerCheck}>
                        <CheckCircle2 size={15} color={Colors.onPrimary} strokeWidth={2.6} />
                      </View>
                    )}
                  </Pressable>
                );
              })}
            </View>
          )}

          <Controller
            name="phoneNumber"
            control={control}
            render={({ field }) => (
              <PhoneNumberInput label="Phone / Router Number" value={field.value} onChange={({ e164, nsn }) => (field.onChange)(e164 || nsn)} onPickContact={() => setContactsOpen(true)} error={errors.phoneNumber?.message} />
            )}
          />

          <ContactPickerModal
            visible={contactsOpen}
            onClose={() => setContactsOpen(false)}
            onSelect={(contact) => {
              // Device numbers arrive as "+234 801…", "0801…" or "0801-…"; toNsn strips
              // the country code, trunk zero and separators before the form sees them.
              const nsn = toNsn(contact.phone);
              setValue('phoneNumber', toE164(nsn) || nsn, { shouldValidate: true });
            }}
          />
        </View>

        {selectedNetwork && (
          <View style={[styles.card, shadow1]}>
            <Text style={styles.sectionTitle}>Choose Plan</Text>
            {plansLoading ? (
              <ActivityIndicator size="small" color={Colors.primary} style={{ marginVertical: Spacing.md }} />
            ) : planOptions.length === 0 ? (
              <Text style={styles.emptyText}>No plans available for this network.</Text>
            ) : (
              <>
                <SelectField
                  placeholder="Select a data plan"
                  value={selectedPlanLabel}
                  options={planOptions.map((o) => o.label)}
                  onChange={(label) => {
                    const match = planOptions.find((o) => o.label === label);
                    if (match) setSelectedPlan(match.plan);
                  }}
                />
                {selectedPlan && (
                  <View style={styles.planSelected}>
                    <View>
                      <Text style={styles.planTitleActive}>{selectedPlan.name}</Text>
                      <Text style={styles.planMeta}>{[selectedPlan.allowance, selectedPlan.validity].filter(Boolean).join(' · ')}</Text>
                    </View>
                    <Text style={styles.planPriceActive}>₦{selectedPlan.sellingPrice.toLocaleString()}</Text>
                  </View>
                )}
              </>
            )}
          </View>
        )}

        <View style={[styles.summaryCard, shadow1]}>
          <View style={styles.summaryHeader}>
            <View>
              <Text style={styles.sectionTitle}>Payment Summary</Text>
              <Text style={styles.summaryHint}>Data activates on the selected line after payment.</Text>
            </View>
            <View style={styles.secureBadge}>
              <ShieldCheck size={14} color={Colors.teal} strokeWidth={2.2} />
              <Text style={styles.secureText}>Secure</Text>
            </View>
          </View>
          <View style={styles.summaryDivider} />
          <SummaryRow label="Network" value={selectedNetwork?.name ?? '—'} />
          <SummaryRow label="Plan"    value={selectedPlan?.name ?? '—'} />
          <SummaryRow label="Amount"  value={selectedPlan ? `₦${selectedPlan.sellingPrice.toLocaleString()}` : '—'} />
          <SummaryRow label="Fee"     value={formatNaira(0)} />
          <PaymentMethodSelector
            selected={paymentMethod}
            onSelect={setPaymentMethod}
            walletBalance={wallet?.balance}
            amount={selectedPlan?.sellingPrice}
          />
        </View>

        {purchaseError ? <Text style={styles.apiError}>{getErrorMessage(purchaseError)}</Text> : null}

        {dataTransactions.length > 0 && (
          <View style={[styles.card, shadow1]}>
            <Text style={styles.sectionTitle}>Recent Data Purchases</Text>
            {dataTransactions.map((tx) => (
              <View key={tx.id} style={styles.transactionRow}>
                <View style={styles.transactionIcon}>
                  <Clock size={16} color={Colors.primary} />
                </View>
                <View style={styles.transactionBody}>
                  <Text style={styles.transactionLabel} numberOfLines={1}>{tx.productName || tx.providerName || 'Data Purchase'}</Text>
                  <Text style={styles.transactionMeta}>{new Date(tx.createdAt || '').toLocaleDateString('en-NG')}</Text>
                </View>
                <Text style={styles.transactionAmount}>₦{Math.abs(tx.totalAmount).toLocaleString()}</Text>
              </View>
            ))}
          </View>
        )}

        <View style={styles.actionWrap}>
          <PrimaryButton label="Review Purchase" onPress={onPressReview} />
        </View>
      </ScrollView>

      <Modal visible={showConfirm} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHandle} />
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Confirm Purchase</Text>
              <Pressable onPress={() => setShowConfirm(false)}><X size={22} color={Colors.onSurface} /></Pressable>
            </View>
            <ScrollView
              style={styles.modalScroll}
              contentContainerStyle={styles.modalScrollContent}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              {selectedNetwork && (
                <View style={styles.confirmProvider}>
                  {/* Full-tile logo, matching the network grid: the mark fills
                      the chip's plate (ProviderLogo fill mode) instead of a
                      fixed square floating inside it. The wrapper gives the row
                      a definite square for fill mode to measure against. */}
                  <View style={styles.confirmLogoBox}>
                    <ProviderLogo
                      fill
                      code={selectedNetwork.code}
                      name={selectedNetwork.name}
                      logoUri={resolveProviderImage(providerLogos, selectedNetwork.code, selectedNetwork.name)}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.confirmProviderName} numberOfLines={1}>{selectedNetwork.name} Data</Text>
                    {pendingPhone ? (
                      <Text style={styles.confirmProviderSub}>{pendingPhone}</Text>
                    ) : null}
                  </View>
                  {selectedPlan?.sellingPrice ? (
                    <Text style={styles.confirmProviderAmount}>{formatNaira(selectedPlan.sellingPrice)}</Text>
                  ) : null}
                </View>
              )}
              <SummaryRow label="Service"  value="Data Bundle" />
              <SummaryRow label="Network"  value={selectedNetwork?.name ?? '—'} />
              <SummaryRow label="Plan"     value={selectedPlan?.name ?? '—'} />
              <SummaryRow label="Phone"    value={pendingPhone} />
              <SummaryRow label="Amount"   value={selectedPlan ? `₦${selectedPlan.sellingPrice.toLocaleString()}` : '—'} highlight />
              <SummaryRow label="Payment"  value={paymentMethod === 'WALLET' ? 'Wallet' : 'Paystack'} />
              {paymentMethod === 'WALLET' ? (
                <BillReviewSecurityPanel
                  amount={selectedPlan?.sellingPrice}
                  walletBalance={wallet?.balance}
                  pin={transactionPin}
                  onPinChange={(value) => { setTransactionPin(value); setPinError(''); }}
                  pinError={pinError}
                  priceWarning={priceWarning}
                  saveBeneficiary={saveBeneficiary}
                  onSaveBeneficiaryChange={setSaveBeneficiary}
                />
              ) : (
                <View style={styles.paystackInfoPanel}>
                  <Text style={styles.paystackInfoText}>
                    You'll be redirected to Paystack to complete this payment securely via card, bank transfer, or USSD.
                  </Text>
                  {paystackError ? <Text style={styles.apiError}>{paystackError}</Text> : null}
                </View>
              )}
              {purchaseError ? <Text style={styles.apiError}>{getErrorMessage(purchaseError)}</Text> : null}
            </ScrollView>
            <View style={styles.modalActions}>
              <PrimaryButton
                label={paymentMethod === 'WALLET' ? 'Confirm & Pay' : 'Pay with Paystack'}
                onPress={onConfirm}
                loading={isPending || paystackLoading}
                disabled={paymentMethod === 'WALLET' && calculateBillReview(selectedPlan?.sellingPrice, wallet?.balance).insufficient}
              />
              <PrimaryButton label="Cancel" variant="ghost" onPress={() => setShowConfirm(false)} disabled={isPending || paystackLoading} />
            </View>
          </View>
        </View>
      </Modal>

      {/* Hosts the in-app Paystack checkout WebView on native (nothing on web). */}
      <paystackCheckout.Sheet />
    </SafeAreaView>
  );
}

function SummaryRow({ label, value, highlight }: { label: string; value?: string; highlight?: boolean }) {
  return (
    <View style={styles.summaryRow}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <Text style={[styles.summaryValue, highlight && { color: Colors.primary, fontWeight: '700' }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: Colors.background },
  topBar:      { height: 64, paddingHorizontal: Spacing.containerMargin, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: 'rgba(248,249,255,0.92)', borderBottomWidth: 1, borderBottomColor: Colors.surfaceContainerHigh },
  iconBtn:     { width: 40, height: 40, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.surfaceContainerLow },
  topTitle:    { ...Typography.titleLg, color: Colors.primary },
  content:     { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.lg, paddingBottom: Platform.OS === 'ios' ? 120 : 96 },
  // Banner is 1774×887 — keep its ratio so the whole artwork shows, not a cropped band.
  heroBanner:  { width: '100%', aspectRatio: 1774 / 887, borderRadius: Radius.xl, marginBottom: Spacing.lg, overflow: 'hidden', backgroundColor: Colors.primaryContainer },
  card:        { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.xl, padding: Spacing.cardPadding, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginBottom: Spacing.lg },
  sectionTitle:{ ...Typography.titleMd, color: Colors.onSurface },
  providerGrid:{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.md, marginBottom: Spacing.lg },
  providerCard:{ flexGrow: 1, flexBasis: '21%', aspectRatio: 1, padding: Spacing.xs, borderRadius: Radius.lg, borderWidth: 1.5, borderColor: Colors.surfaceContainerHigh, backgroundColor: Colors.surfaceContainerLow, alignItems: 'center', justifyContent: 'center' },
  providerCardActive:{ borderColor: Colors.primary, backgroundColor: Colors.primaryFixed },
  providerCheck:{ position: 'absolute', top: 5, right: 5, backgroundColor: Colors.primary, borderRadius: Radius.full, padding: 1.5 },
  planSelected:{ minHeight: 60, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.primary, backgroundColor: Colors.primaryFixed, padding: Spacing.md, marginTop: Spacing.xs, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  planTitleActive:{ ...Typography.labelLg, color: Colors.onPrimaryFixed },
  planMeta:    { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: 2 },
  planPriceActive:{ ...Typography.labelLg, color: Colors.primary, fontWeight: '700' },
  emptyText:   { ...Typography.bodyMd, color: Colors.outline, textAlign: 'center', paddingVertical: Spacing.lg },
  apiError:    { ...Typography.labelSm, color: Colors.error, textAlign: 'center', marginBottom: Spacing.md },
  summaryCard: { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.xl, padding: Spacing.cardPadding, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginBottom: Spacing.lg },
  summaryHeader:{ flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.md },
  summaryHint: { ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: Spacing.xs },
  secureBadge: { height: 30, paddingHorizontal: Spacing.sm, borderRadius: Radius.full, backgroundColor: Colors.iconBgTeal, flexDirection: 'row', alignItems: 'center', gap: 4 },
  secureText:  { ...Typography.labelSm, color: Colors.teal },
  summaryDivider:{ height: 1, backgroundColor: Colors.surfaceContainerHigh, marginVertical: Spacing.md },
  summaryRow:  { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: Spacing.xs, gap: Spacing.md },
  summaryLabel:{ ...Typography.bodySm, color: Colors.onSurfaceVariant },
  summaryValue:{ ...Typography.labelMd, color: Colors.onSurface, flexShrink: 1, textAlign: 'right' },
  actionWrap:  { marginBottom: Spacing.lg },
  modalOverlay:{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  modalSheet:  { backgroundColor: Colors.surfaceContainerLowest, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl, padding: Spacing.cardPadding, paddingBottom: Platform.OS === 'ios' ? 40 : Spacing.xl, maxHeight: '90%' },
  modalHandle: { width: 40, height: 4, borderRadius: Radius.full, backgroundColor: Colors.outlineVariant, alignSelf: 'center', marginBottom: Spacing.md },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: Spacing.lg },
  modalTitle:  { ...Typography.titleLg, color: Colors.onSurface },
  modalScroll: { maxHeight: '68%' },
  modalScrollContent: { paddingBottom: Spacing.sm },
  confirmProvider:{ flexDirection: 'row', alignItems: 'center', gap: Spacing.md, padding: Spacing.md, backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.lg, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  confirmLogoBox:{ width: 52, height: 52 },
  confirmProviderName:{ ...Typography.titleMd, color: Colors.onSurface },
  confirmProviderSub:{ ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: 2 },
  confirmProviderAmount:{ ...Typography.titleMd, color: Colors.primary, fontWeight: '700' },
  modalActions:    { gap: Spacing.sm, marginTop: Spacing.lg },
  paystackInfoPanel: { backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.md, padding: Spacing.md, borderLeftWidth: 3, borderLeftColor: Colors.secondary, marginTop: Spacing.md },
  paystackInfoText:  { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 18 },
  transactionRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.md, borderBottomWidth: 1, borderBottomColor: Colors.surfaceContainerHigh },
  transactionIcon: { width: 40, height: 40, borderRadius: Radius.md, backgroundColor: Colors.iconBgBlue, alignItems: 'center', justifyContent: 'center' },
  transactionBody: { flex: 1 },
  transactionLabel: { ...Typography.labelMd, color: Colors.onSurface },
  transactionMeta: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: 2 },
  transactionAmount: { ...Typography.labelMd, color: Colors.onSurface, fontWeight: '600' },
});
