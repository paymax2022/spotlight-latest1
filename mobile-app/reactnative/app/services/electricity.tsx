import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import CheckCircle from 'lucide-react-native/icons/circle-check-big';
import CheckCircle2 from 'lucide-react-native/icons/circle-check';
import CircleHelp from 'lucide-react-native/icons/circle-question-mark';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import X from 'lucide-react-native/icons/x';
import React, { useRef, useState } from 'react';
import PhoneNumberInput from '@/components/PhoneNumberInput';
import {
  View, Text, ScrollView, StyleSheet, Pressable, Platform, Modal, ActivityIndicator, Image,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm, Controller } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import TextInputField from '@/components/TextInputField';
import PrimaryButton from '@/components/PrimaryButton';
import BillReviewSecurityPanel, { calculateBillReview, formatNaira, CONVENIENCE_FEE_NAIRA } from '@/components/BillReviewSecurityPanel';
import PaymentMethodSelector, { type PaymentMethod } from '@/components/PaymentMethodSelector';
import { Colors } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { shadow1, shadow2 } from '@/constants/tokens';
import { getElectricityDiscos, initiateElectricityPaystack, validateMeter, payElectricity, getProviderLogos, resolveProviderImage } from '@/api/billing.api';
import { useGatewayCheckout } from '@/features/payments';
import { useBillKycPrompt } from '@/features/services/useBillKycPrompt';
import ProviderLogo from '@/components/ProviderLogo';
import { getWallet } from '@/api/wallet.api';
import { getTransactions } from '@/api/transactions.api';
import { getErrorMessage } from '@/utils/errorMapper';
import { generateIdempotencyKey } from '@/utils/idempotency';
import { Disco, MeterValidation, MeterType } from '@/types/billing';
import { HomeMenuButton } from '@/components/HomeMenu';

const AMOUNTS = [1000, 2000, 5000, 10000, 20000];

// VTPass sandbox test meters (https://vtpass.com/documentation/eko-electricity-ekedc-payment-api/).
// Prefilled in DEV builds only for ease of testing; production starts blank.
const TEST_METERS: Record<MeterType, string> = {
  PREPAID: '1111111111111',
  POSTPAID: '1010101010101',
};

const schema = z.object({
  meterNumber:   z.string().min(6, 'Enter a valid meter number'),
  customerPhone: z.string().min(10, 'Enter a valid phone number').regex(/^(\+234|0)[789][01]\d{8}$/, 'Enter a valid Nigerian number'),
  amount:        z.number({ error: 'Enter an amount' }).min(500, 'Minimum ₦500'),
});
type Form = z.infer<typeof schema>;

const METER_TYPES: { label: string; value: MeterType }[] = [
  { label: 'Prepaid',  value: 'PREPAID' },
  { label: 'Postpaid', value: 'POSTPAID' },
];

const DISCO_COLORS: Record<string, { accent: string; bg: string }> = {
  EKEDC: { accent: '#D97706', bg: 'rgba(234,179,8,0.12)' },
  IKEDC: { accent: Colors.secondary, bg: Colors.iconBgBlue },
  AEDC:  { accent: Colors.primary, bg: Colors.iconBgPurple },
  PHED:  { accent: Colors.teal, bg: Colors.iconBgTeal },
};

export default function ElectricityScreen() {
  const qc = useQueryClient();
  const [selectedDisco, setSelectedDisco]       = useState<Disco | null>(null);
  const [meterType, setMeterType]               = useState<MeterType>('PREPAID');
  const [quickAmount, setQuickAmount]           = useState<number | null>(null);
  const [validation, setValidation]             = useState<MeterValidation | null>(null);
  const [validateError, setValidateError]       = useState('');
  const [showConfirm, setShowConfirm]           = useState(false);
  const [pendingForm, setPendingForm]           = useState<Form | null>(null);
  const [transactionPin, setTransactionPin]      = useState('');
  const [pinError, setPinError]                  = useState('');
  const [saveBeneficiary, setSaveBeneficiary]    = useState(false);
  const [paymentMethod,   setPaymentMethod]      = useState<PaymentMethod>('WALLET');
  const [paystackLoading, setPaystackLoading]    = useState(false);
  const [paystackError,   setPaystackError]      = useState('');
  const idemKeyRef = useRef('');
  const confirmInFlightRef = useRef(false);

  const { data: discos = [], isLoading: discosLoading } = useQuery({
    queryKey: ['electricity-discos'],
    queryFn:  getElectricityDiscos,
  });

  const { data: providerLogos = [] } = useQuery({
    queryKey: ['provider-logos', 'electricity'],
    queryFn:  () => getProviderLogos('electricity'),
    staleTime: 60 * 60 * 1000,
  });

  const { data: wallet } = useQuery({
    queryKey: ['wallet'],
    queryFn:  getWallet,
  });

  const { data: transactionsData } = useQuery({
    queryKey: ['electricity-transactions'],
    queryFn:  () => getTransactions({ serviceType: 'ELECTRICITY', limit: 5 }),
  });

  const { control, handleSubmit, watch, setValue, formState: { errors } } = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: { meterNumber: __DEV__ ? TEST_METERS.PREPAID : '' },
  });

  const meterNumber = watch('meterNumber');
  const amountValue = watch('amount'); // live amount so the summary updates on select, like the DISCO

  const { mutate: doValidate, isPending: validating } = useMutation({
    mutationFn: validateMeter,
    onSuccess: (result) => {
      setValidation(result);
      setValidateError('');
    },
    onError: (err) => {
      setValidation(null);
      setValidateError('Unable to validate meter number. Please check the number and try again.');
      if (__DEV__) console.warn('Meter validation failed', err);
    },
  });

  const promptKyc = useBillKycPrompt();
  const { mutate: pay, isPending: paying, error: payError } = useMutation({
    mutationFn: payElectricity,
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

  const handleValidate = () => {
    if (!selectedDisco) { alert('Please select a DISCO.'); return; }
    if (!meterNumber || meterNumber.length < 6) { alert('Enter a valid meter number.'); return; }
    doValidate({ discoCode: selectedDisco.code, meterNumber, meterType });
  };

  const onPressReview = handleSubmit((values) => {
    if (!selectedDisco)  { alert('Please select a DISCO.'); return; }
    if (!validation)     { alert('Please validate your meter number first.'); return; }
    setPendingForm(values);
    setShowConfirm(true);
  });

  const onConfirmWallet = () => {
    if (!pendingForm || !selectedDisco || !validation) return;
    if (confirmInFlightRef.current || paying) return;
    const review = calculateBillReview(pendingForm.amount, wallet?.balance, CONVENIENCE_FEE_NAIRA);
    if (review.insufficient) {
      setPinError('Top up your wallet before confirming this payment.');
      return;
    }
    if (!/^\d{4}$/.test(transactionPin)) {
      setPinError('Enter your 4-digit transaction PIN.');
      return;
    }
    setPinError('');
    confirmInFlightRef.current = true;
    idemKeyRef.current = generateIdempotencyKey();
    pay({
      discoCode:      selectedDisco.code,
      meterNumber:    pendingForm.meterNumber,
      meterType,
      amount:         pendingForm.amount,
      customerPhone:  pendingForm.customerPhone,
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
    if (!pendingForm) return;
    setPaystackLoading(true);
    setPaystackError('');
    try {
      if (!selectedDisco) return;
      await paystackCheckout.start({
        domain: 'bills',
        initialize: async () => {
          const r = await initiateElectricityPaystack({
            discoCode: selectedDisco.code,
            meterNumber: pendingForm.meterNumber,
            meterType,
            amount: pendingForm.amount,
            customerPhone: pendingForm.customerPhone,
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

  const discoClr = selectedDisco
    ? (DISCO_COLORS[selectedDisco.code] ?? { accent: Colors.primary, bg: Colors.iconBgPurple })
    : null;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.topBar}>
        <Pressable onPress={() => goBack('/services')} style={styles.iconBtn}>
          <ArrowLeft size={22} color={Colors.primary} strokeWidth={2.2} />
        </Pressable>
        <Text style={styles.topTitle}>Electricity Payment</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Pressable style={styles.iconBtn}>
            <CircleHelp size={21} color={Colors.primary} strokeWidth={2} />
          </Pressable>
          <HomeMenuButton />
        </View>
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        <View style={styles.heroBanner}>
          <Image
            source={{ uri: 'https://res.cloudinary.com/paymax/image/upload/v1792924522/Purple_electricity_payment_hero_banner_amdysf.png' }}
            style={[StyleSheet.absoluteFill, { width: '100%', height: '100%' }]}
            resizeMode="cover"
            accessibilityLabel="Electricity Payment"
          />
        </View>

        <View style={[styles.card, shadow1]}>
          <Text style={styles.sectionTitle}>Select DISCO</Text>
          {discosLoading ? (
            <ActivityIndicator size="small" color={Colors.primary} style={{ marginVertical: Spacing.md }} />
          ) : (
            // Full-tile logo: the DISCO mark fills the whole square tile (ProviderLogo
            // fill mode, aspect preserved, thin plate inset) instead of a small mark
            // centred in it. The DISCO name still reaches a screen reader through
            // accessibilityLabel and the chosen one through the meter-number summary.
            <View style={styles.providerGrid}>
              {discos.filter((d) => d.isActive).map((disco) => {
                const active = selectedDisco?.id === disco.id;
                return (
                  <Pressable
                    key={disco.id}
                    onPress={() => { setSelectedDisco(disco); setValidation(null); }}
                    accessibilityRole="button"
                    accessibilityLabel={disco.name}
                    accessibilityState={{ selected: active }}
                    style={[styles.providerCard, active && styles.providerCardActive]}
                  >
                    <ProviderLogo code={disco.code} name={disco.name} fill logoUri={resolveProviderImage(providerLogos, disco.code, disco.name)} />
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

          {/* Meter Type */}
          <Text style={[styles.sectionTitle, { marginBottom: Spacing.sm }]}>Meter Type</Text>
          <View style={styles.typeRow}>
            {METER_TYPES.map((t) => (
              <Pressable key={t.value} onPress={() => { setMeterType(t.value); setValidation(null); if (__DEV__) setValue('meterNumber', TEST_METERS[t.value]); }} style={[styles.typePill, meterType === t.value && styles.typePillActive]}>
                <Text style={[styles.typeText, meterType === t.value && styles.typeTextActive]}>{t.label}</Text>
              </Pressable>
            ))}
          </View>

          <Controller
            name="meterNumber"
            control={control}
            render={({ field }) => (
              <TextInputField
                label="Meter Number"
                placeholder="1234 5678 9012"
                keyboardType="number-pad"
                error={errors.meterNumber?.message ?? validateError}
                value={field.value}
                onChangeText={(v) => { field.onChange(v); setValidation(null); setValidateError(''); }}
              />
            )}
          />

          {validation ? (
            <View style={styles.validatedBanner}>
              <CheckCircle size={18} color={Colors.teal} strokeWidth={2} />
              <View style={{ flex: 1 }}>
                <Text style={styles.validatedName}>{validation.customerName}</Text>
                {validation.customerAddress ? <Text style={styles.validatedAddr}>{validation.customerAddress}</Text> : null}
              </View>
            </View>
          ) : (
            <PrimaryButton
              label={validating ? 'Validating…' : 'Validate Meter'}
              onPress={handleValidate}
              loading={validating}
              variant="secondary"
              style={{ marginTop: Spacing.sm }}
            />
          )}
        </View>

        {validation && (
          <View style={[styles.card, shadow1]}>
            <Controller
              name="customerPhone"
              control={control}
              render={({ field }) => (
                <PhoneNumberInput label="Customer Phone Number" value={field.value} onChange={({ e164, nsn }) => (field.onChange)(e164 || nsn)} error={errors.customerPhone?.message} />
              )}
            />

            <Text style={[styles.sectionTitle, { marginTop: Spacing.md }]}>Amount</Text>
            <View style={styles.amountGrid}>
              {AMOUNTS.map((amt) => (
                <Pressable key={amt} onPress={() => { setQuickAmount(amt); setValue('amount', amt); }} style={[styles.amountPill, amt === quickAmount && styles.amountPillActive]}>
                  <Text style={[styles.amountText, amt === quickAmount && styles.amountTextActive]}>₦{amt.toLocaleString()}</Text>
                </Pressable>
              ))}
            </View>
            {errors.amount && <Text style={styles.fieldError}>{errors.amount.message}</Text>}
          </View>
        )}

        <View style={[styles.summaryCard, shadow1]}>
          <View style={styles.summaryHeader}>
            <View>
              <Text style={styles.sectionTitle}>Payment Summary</Text>
              <Text style={styles.summaryHint}>Meter details validated before payment.</Text>
            </View>
            <View style={styles.secureBadge}>
              <ShieldCheck size={14} color={Colors.teal} strokeWidth={2.2} />
              <Text style={styles.secureText}>Secure</Text>
            </View>
          </View>
          <View style={styles.summaryDivider} />
          <SummaryRow label="DISCO"      value={selectedDisco?.name ?? '—'} />
          <SummaryRow label="Meter Type" value={meterType} />
          <SummaryRow label="Customer"   value={validation?.customerName ?? '—'} />
          <SummaryRow label="Amount"     value={amountValue ? `₦${Number(amountValue).toLocaleString()}` : '—'} />
          <SummaryRow label="Convenience fee" value={formatNaira(CONVENIENCE_FEE_NAIRA)} />
          <SummaryRow label="Total"      value={amountValue ? formatNaira(Number(amountValue) + CONVENIENCE_FEE_NAIRA) : '—'} highlight />
          {meterType === 'PREPAID' && <SummaryRow label="Token"   value="Instant delivery" />}
          <PaymentMethodSelector
            selected={paymentMethod}
            onSelect={setPaymentMethod}
            walletBalance={wallet?.balance}
            amount={pendingForm?.amount}
          />
        </View>

        {payError ? <Text style={styles.apiError}>{getErrorMessage(payError)}</Text> : null}

        <View style={styles.actionWrap}>
          <PrimaryButton label="Review Payment" onPress={onPressReview} disabled={!validation} />
        </View>

        {/* Latest Transactions */}
        {transactionsData && transactionsData.items.length > 0 && (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Latest Transactions</Text>
            {transactionsData.items.map((tx) => (
              <View key={tx.id} style={styles.transactionRow}>
                <View style={styles.transactionInfo}>
                  <Text style={styles.transactionTitle}>{tx.productName || tx.providerName || 'Electricity Purchase'}</Text>
                  <Text style={styles.transactionDate}>{new Date(tx.createdAt || '').toLocaleDateString('en-NG')}</Text>
                </View>
                <View style={styles.transactionAmount}>
                  <Text style={[styles.transactionValue, { color: tx.status === 'SUCCESSFUL' ? '#16A34A' : Colors.onSurfaceVariant }]}>
                    ₦{Number(tx.amount).toLocaleString('en-NG')}
                  </Text>
                  <Text style={styles.transactionStatus}>{tx.status}</Text>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      <Modal visible={showConfirm} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHandle} />
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Confirm Payment</Text>
              <Pressable onPress={() => setShowConfirm(false)}><X size={22} color={Colors.onSurface} /></Pressable>
            </View>
            <ScrollView
              style={styles.modalScroll}
              contentContainerStyle={styles.modalScrollContent}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              {selectedDisco && (
                <View style={styles.confirmProvider}>
                  {/* Full-tile logo, matching the DISCO grid: the mark fills the
                      chip's plate (ProviderLogo fill mode) instead of a fixed
                      square floating inside it. The wrapper gives the row a
                      definite square for fill mode to measure against. */}
                  <View style={styles.confirmLogoBox}>
                    <ProviderLogo
                      fill
                      code={selectedDisco.code}
                      name={selectedDisco.name}
                      logoUri={resolveProviderImage(providerLogos, selectedDisco.code, selectedDisco.name)}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.confirmProviderName} numberOfLines={1}>{selectedDisco.name} Electricity</Text>
                    {pendingForm?.meterNumber ? (
                      <Text style={styles.confirmProviderSub}>{pendingForm.meterNumber}</Text>
                    ) : null}
                  </View>
                  {pendingForm?.amount ? (
                    <Text style={styles.confirmProviderAmount}>{formatNaira(pendingForm.amount)}</Text>
                  ) : null}
                </View>
              )}
              <SummaryRow label="Service"    value="Electricity" />
              <SummaryRow label="DISCO"      value={selectedDisco?.name ?? '—'} />
              <SummaryRow label="Meter"      value={pendingForm?.meterNumber} />
              <SummaryRow label="Type"       value={meterType} />
              <SummaryRow label="Customer"   value={validation?.customerName} />
              <SummaryRow label="Amount"     value={pendingForm?.amount ? formatNaira(pendingForm.amount) : '—'} />
              <SummaryRow label="Convenience fee" value={formatNaira(CONVENIENCE_FEE_NAIRA)} />
              <SummaryRow label="Total"      value={pendingForm?.amount ? formatNaira(pendingForm.amount + CONVENIENCE_FEE_NAIRA) : '—'} highlight />
              <SummaryRow label="Payment"    value={paymentMethod === 'WALLET' ? 'Wallet' : 'Paystack'} />
              {paymentMethod === 'WALLET' ? (
                <BillReviewSecurityPanel
                  amount={pendingForm?.amount}
                  fee={CONVENIENCE_FEE_NAIRA}
                  walletBalance={wallet?.balance}
                  pin={transactionPin}
                  onPinChange={(value) => { setTransactionPin(value); setPinError(''); }}
                  pinError={pinError}
                  providerRoute="Automatic provider failover with prepaid token requery enabled"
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
              {meterType === 'PREPAID' && paymentMethod === 'WALLET' && (
                <Text style={styles.processingText}>If token delivery is delayed after debit, this transaction will remain pending for automatic requery.</Text>
              )}
              {payError ? <Text style={styles.apiError}>{getErrorMessage(payError)}</Text> : null}
            </ScrollView>
            <View style={styles.modalActions}>
              <PrimaryButton
                label={paymentMethod === 'WALLET' ? 'Confirm & Pay' : 'Pay with Paystack'}
                onPress={onConfirm}
                loading={paying || paystackLoading}
                disabled={paymentMethod === 'WALLET' && calculateBillReview(pendingForm?.amount, wallet?.balance, CONVENIENCE_FEE_NAIRA).insufficient}
              />
              <PrimaryButton label="Cancel" variant="ghost" onPress={() => setShowConfirm(false)} disabled={paying || paystackLoading} />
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
  heroBanner:  { aspectRatio: 2, borderRadius: Radius.xl, overflow: 'hidden', marginBottom: Spacing.lg },
  card:        { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.xl, padding: Spacing.cardPadding, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginBottom: Spacing.lg },
  sectionTitle:{ ...Typography.titleMd, color: Colors.onSurface },
  providerGrid:{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.md, marginBottom: Spacing.lg },
  providerCard:{ flexGrow: 1, flexBasis: '21%', aspectRatio: 1, padding: Spacing.xs, borderRadius: Radius.lg, borderWidth: 1.5, borderColor: Colors.surfaceContainerHigh, backgroundColor: Colors.surfaceContainerLow, alignItems: 'center', justifyContent: 'center' },
  providerCardActive:{ borderColor: Colors.primary, backgroundColor: Colors.primaryFixed },
  providerCheck:{ position: 'absolute', top: 5, right: 5, backgroundColor: Colors.primary, borderRadius: Radius.full, padding: 1.5 },
  typeRow:     { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.md },
  typePill:    { flex: 1, paddingVertical: Spacing.sm, borderRadius: Radius.full, alignItems: 'center', borderWidth: 1.5, borderColor: Colors.outlineVariant, backgroundColor: Colors.surfaceContainerLow },
  typePillActive:{ backgroundColor: Colors.primaryContainer, borderColor: Colors.primary },
  typeText:    { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  typeTextActive:{ color: Colors.onPrimaryContainer },
  validatedBanner:{ flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, backgroundColor: Colors.iconBgTeal, borderRadius: Radius.md, padding: Spacing.md, marginTop: Spacing.sm },
  validatedName:  { ...Typography.labelMd, color: Colors.onSurface },
  validatedAddr:  { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  amountGrid:  { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginVertical: Spacing.md },
  amountPill:  { minWidth: 88, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.md, borderRadius: Radius.full, alignItems: 'center', borderWidth: 1, borderColor: Colors.outlineVariant, backgroundColor: Colors.surfaceContainerLow },
  amountPillActive:{ backgroundColor: Colors.primaryContainer, borderColor: Colors.primaryContainer },
  amountText:  { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  amountTextActive:{ color: Colors.onSecondaryContainer },
  fieldError:  { ...Typography.labelSm, color: Colors.error, marginTop: 4 },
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
  processingText:  { ...Typography.labelSm, color: Colors.secondary, lineHeight: 18, marginTop: Spacing.sm },
  paystackInfoPanel: { backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.md, padding: Spacing.md, borderLeftWidth: 3, borderLeftColor: Colors.secondary, marginTop: Spacing.md },
  paystackInfoText:  { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 18 },
  transactionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: Spacing.md, borderBottomWidth: 1, borderBottomColor: Colors.surfaceContainerHigh },
  transactionInfo: { flex: 1 },
  transactionTitle: { ...Typography.labelMd, color: Colors.onSurface },
  transactionDate: { ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: 4 },
  transactionAmount: { alignItems: 'flex-end' },
  transactionValue: { ...Typography.labelMd, color: Colors.onSurface },
  transactionStatus: { ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: 2, textTransform: 'capitalize' },
});
