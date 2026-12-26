import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import CheckCircle2 from 'lucide-react-native/icons/circle-check';
import CircleHelp from 'lucide-react-native/icons/circle-question-mark';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import X from 'lucide-react-native/icons/x';
import React, { useRef, useState } from 'react';
import PhoneNumberInput from '@/components/PhoneNumberInput';
import {
  View, Text, ScrollView, StyleSheet, Pressable, Platform, Modal,
  ActivityIndicator, TextInput, Image,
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
import BillReviewSecurityPanel, { calculateBillReview, formatNaira } from '@/components/BillReviewSecurityPanel';
import PaymentMethodSelector, { type PaymentMethod } from '@/components/PaymentMethodSelector';
import { Colors } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { shadow1, shadow2 } from '@/constants/tokens';
import { getAirtimeNetworks, initiateAirtimePaystack, purchaseAirtime, getProviderLogos, resolveProviderImage } from '@/api/billing.api';
import { useGatewayCheckout } from '@/features/payments';
import ProviderLogo from '@/components/ProviderLogo';
import { getWallet } from '@/api/wallet.api';
import { getErrorMessage } from '@/utils/errorMapper';
import { generateIdempotencyKey } from '@/utils/idempotency';
import { sanitizeMoneyInput } from '@/utils/money';
import { Network } from '@/types/billing';
import { HomeMenuButton } from '@/components/HomeMenu';
import ContactPickerModal from '@/features/visitor/components/ContactPickerModal';
import { toE164, toNsn } from '@/lib/phone/phone';

const AMOUNTS = [100, 200, 500, 1000, 2000, 5000];

// The screen's one hero. Same shape as the bills hub (app/services/bills.tsx): a
// versioned Cloudinary URL, so the CDN's immutable cache applies and a redesign
// ships as a NEW public ID rather than an overwrite that leaves every device on
// stale artwork. The asset is 1774×887, so the frame below is 2:1 and nothing in
// the composition gets cropped.
const HERO_BANNER_URL = 'https://res.cloudinary.com/paymax/image/upload/v1792924522/Premium_Purple_Airtime_Purchase_Banner_vcm6wh.png';

const schema = z.object({
  phoneNumber: z
    .string()
    .min(10, 'Enter a valid phone number')
    .regex(/^(\+234|0)[789][01]\d{8}$/, 'Enter a valid Nigerian phone number'),
  amount: z.number({ error: 'Enter an amount' }).min(50, 'Minimum ₦50').max(50000, 'Maximum ₦50,000'),
});
type Form = z.infer<typeof schema>;

export default function AirtimeScreen() {
  const qc = useQueryClient();

  const [selectedNetwork,   setSelectedNetwork]   = useState<Network | null>(null);
  const [customAmount,      setCustomAmount]       = useState('');
  const [quickAmount,       setQuickAmount]        = useState<number | null>(null);
  const [showConfirm,       setShowConfirm]        = useState(false);
  const [pendingPayload,    setPendingPayload]     = useState<Form | null>(null);
  const [transactionPin,    setTransactionPin]     = useState('');
  const [pinError,          setPinError]           = useState('');
  const [saveBeneficiary,   setSaveBeneficiary]    = useState(false);
  const [paymentMethod,     setPaymentMethod]      = useState<PaymentMethod>('WALLET');
  const [paystackLoading,   setPaystackLoading]    = useState(false);
  const [paystackError,     setPaystackError]      = useState('');
  const [contactsOpen,      setContactsOpen]       = useState(false);
  const [formError,         setFormError]          = useState('');

  const idemKeyRef         = useRef('');
  const confirmInFlightRef = useRef(false);

  const { data: networks = [], isLoading: netsLoading, isError: netsError, refetch: refetchNets } = useQuery({
    queryKey: ['airtime-networks'],
    queryFn:  getAirtimeNetworks,
  });

  const { data: providerLogos = [] } = useQuery({
    queryKey: ['provider-logos', 'airtime'],
    queryFn:  () => getProviderLogos('airtime'),
    staleTime: 60 * 60 * 1000,
  });

  const { data: wallet } = useQuery({
    queryKey: ['wallet'],
    queryFn:  getWallet,
  });

  const { control, handleSubmit, setValue, watch, formState: { errors } } = useForm<Form>({
    resolver: zodResolver(schema),
  });

  // Live form values so the Payment Summary hot-loads the moment a network is
  // selected or the phone/amount is entered — no need to tap "Review" first.
  const liveAmount = watch('amount');
  const livePhone = watch('phoneNumber');

  const { mutate: purchase, isPending, error: purchaseError } = useMutation({
    mutationFn: purchaseAirtime,
    onSuccess: (result) => {
      confirmInFlightRef.current = false;
      setShowConfirm(false);
      qc.invalidateQueries({ queryKey: ['wallet'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['wallet-transactions'] });
      const txId = String((result as Record<string, unknown>).transactionId ?? '');
      router.push(`/services/receipt/${txId}` as never);
    },
    onError: () => { confirmInFlightRef.current = false; },
  });

  const handleQuickAmount = (amt: number) => {
    setQuickAmount(amt);
    setCustomAmount(String(amt));
    setValue('amount', amt);
  };

  const handleCustomChange = (text: string) => {
    const clean = sanitizeMoneyInput(text);
    setCustomAmount(clean);
    setQuickAmount(null);
    const n = parseFloat(clean);
    setValue('amount', isNaN(n) ? 0 : n);
  };

  const onPressReview = handleSubmit((values) => {
    if (!selectedNetwork) {
      setFormError('Please select a network');
      return;
    }
    setFormError('');
    setPendingPayload(values);
    setTransactionPin('');
    setPinError('');
    setPaystackError('');
    setShowConfirm(true);
  });

  const onConfirmWallet = () => {
    if (!pendingPayload || !selectedNetwork) return;
    if (confirmInFlightRef.current || isPending) return;
    const review = calculateBillReview(pendingPayload.amount, wallet?.balance);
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
    purchase({
      networkCode:    selectedNetwork.code,
      phoneNumber:    pendingPayload.phoneNumber,
      amount:         pendingPayload.amount,
      paymentMethod:  'WALLET',
      idempotencyKey: idemKeyRef.current,
      transactionPin,
    });
  };

  // In-app Paystack SDK checkout (flag-gated). Resumes the server-initialized
  // to the legacy external redirect when the flag is off.
  const paystackCheckout = useGatewayCheckout();
  React.useEffect(() => {
    if (paystackCheckout.error) setPaystackError(paystackCheckout.error);
  }, [paystackCheckout.error]);

  const onConfirmPaystack = async () => {
    if (!pendingPayload || !selectedNetwork || paystackLoading) return;
    setPaystackError('');
    setPaystackLoading(true);
    try {
      await paystackCheckout.start({
        domain: 'bills',
        initialize: async () => {
          const r = await initiateAirtimePaystack({
            networkCode: selectedNetwork.code,
            phoneNumber: pendingPayload.phoneNumber,
            amount: pendingPayload.amount,
            idempotencyKey: generateIdempotencyKey(),
          });
          if (!r.authorizationUrl) throw new Error('Paystack did not return a payment URL.');
          return { authorizationUrl: r.authorizationUrl, reference: r.paymentReference };
        },
        onResolved: (res) => {
          setShowConfirm(false);
          router.replace(`/services/paystack/${res.reference}` as never);
        },
      });
    } catch (err) {
      setPaystackError(getErrorMessage(err));
    } finally {
      setPaystackLoading(false);
    }
  };

  const onConfirm = () => {
    if (paymentMethod === 'PAYSTACK') {
      void onConfirmPaystack();
    } else {
      onConfirmWallet();
    }
  };

  const networkError = !selectedNetwork ? 'Select a network' : undefined;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.topBar}>
        <Pressable onPress={() => goBack('/services')} style={styles.iconBtn}>
          <ArrowLeft size={22} color={Colors.primary} strokeWidth={2.2} />
        </Pressable>
        <Text style={styles.topTitle}>Buy Airtime</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Pressable style={styles.iconBtn}>
            <CircleHelp size={21} color={Colors.primary} strokeWidth={2} />
          </Pressable>
          <HomeMenuButton />
        </View>
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        {/* Hero. The artwork carries the message, so nothing is overlaid on it and
            the frame is the image's own 2:1 rather than a min-height that would
            crop the composition at some screen widths. */}
        <View style={[styles.heroBanner, shadow2]}>
          <Image
            source={{ uri: HERO_BANNER_URL }}
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
            accessibilityLabel="Buy airtime for any Nigerian network, delivered instantly."
          />
        </View>

        {/* Network + details card */}
        <View style={[styles.card, shadow1]}>
          <Text style={styles.sectionTitle}>Select Network</Text>
          {netsLoading ? (
            <ActivityIndicator size="small" color={Colors.primary} style={{ marginVertical: Spacing.md }} />
          ) : netsError ? (
            <Pressable onPress={() => refetchNets()}>
              <Text style={styles.apiError}>Could not load networks. Tap to retry.</Text>
            </Pressable>
          ) : (
            // Logo only: the four brands are recognised by their marks, and the
            // caption beneath each was a biller name ("MTN Airtime"), not a
            // service. The name still reaches a screen reader through
            // accessibilityLabel and the chosen one through Payment Summary.
            <View style={styles.providerGrid}>
              {networks.filter((n) => n.isActive).map((net) => {
                const active = selectedNetwork?.id === net.id;
                return (
                  <Pressable
                    key={net.id}
                    onPress={() => { setSelectedNetwork(net); setFormError(''); }}
                    accessibilityRole="button"
                    accessibilityLabel={net.name}
                    accessibilityState={{ selected: active }}
                    style={[styles.providerCard, active && styles.providerCardActive]}
                  >
                    {/* fill, not size={44}: the mark now scales to the tile instead
                        of to a fixed square inside it. Every brand art is a
                        different shape — 9mobile is tall and narrow (~0.6:1), Airtel
                        is wide (~3:1) — and contain-fit inside a hardcoded 44px plate
                        left most of the tile empty. The tile keeps a 4px gutter so
                        the selected state's tint and ring still read around it. */}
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
          {networkError && pendingPayload !== null && (
            <Text style={styles.fieldError}>{networkError}</Text>
          )}

          <Controller
            name="phoneNumber"
            control={control}
            render={({ field }) => (
              <PhoneNumberInput label="Phone Number" value={field.value} onChange={({ e164, nsn }) => (field.onChange)(e164 || nsn)} onPickContact={() => setContactsOpen(true)} error={errors.phoneNumber?.message} />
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

          <Text style={[styles.sectionTitle, { marginTop: Spacing.md }]}>Amount</Text>
          <View style={styles.amountGrid}>
            {AMOUNTS.map((amt) => (
              <Pressable
                key={amt}
                onPress={() => handleQuickAmount(amt)}
                style={[styles.amountPill, amt === quickAmount && styles.amountPillActive]}
              >
                <Text style={[styles.amountText, amt === quickAmount && styles.amountTextActive]}>
                  ₦{amt.toLocaleString()}
                </Text>
              </Pressable>
            ))}
          </View>
          <TextInput
            style={[styles.customInput, errors.amount && styles.customInputError]}
            placeholder="Or enter custom amount"
            placeholderTextColor={Colors.outline}
            keyboardType="decimal-pad"
            inputMode="decimal"
            maxLength={13}
            value={customAmount}
            onChangeText={handleCustomChange}
          />
          {errors.amount && <Text style={styles.fieldError}>{errors.amount.message}</Text>}
        </View>

        {/* Payment Summary + method selector */}
        <View style={[styles.summaryCard, shadow1]}>
          <View style={styles.summaryHeader}>
            <View>
              <Text style={styles.sectionTitle}>Payment Summary</Text>
              <Text style={styles.summaryHint}>Airtime is delivered immediately after confirmation.</Text>
            </View>
            <View style={styles.secureBadge}>
              <ShieldCheck size={14} color={Colors.teal} strokeWidth={2.2} />
              <Text style={styles.secureText}>Secure</Text>
            </View>
          </View>
          <View style={styles.summaryDivider} />
          <SummaryRow label="Network"  value={selectedNetwork?.name ?? '—'} />
          <SummaryRow label="Phone"    value={livePhone || '—'} />
          <SummaryRow label="Amount"   value={liveAmount ? `₦${liveAmount.toLocaleString()}` : '—'} />
          <SummaryRow label="Fee"      value={formatNaira(0)} />
          <SummaryRow label="Total"    value={liveAmount ? formatNaira(liveAmount) : '—'} highlight />
          <SummaryRow label="Delivery" value="Instant" />

          {/* Payment method selector */}
          <PaymentMethodSelector
            selected={paymentMethod}
            onSelect={setPaymentMethod}
            walletBalance={wallet?.balance}
            amount={liveAmount || undefined}
          />
        </View>

        {purchaseError && (
          <Text style={styles.apiError}>{getErrorMessage(purchaseError)}</Text>
        )}

        {formError && (
          <Text style={styles.apiError}>{formError}</Text>
        )}

        <View style={styles.actionWrap}>
          <PrimaryButton label="Review Purchase" onPress={onPressReview} />
        </View>
      </ScrollView>

      {/* ── Confirmation Bottom Sheet ─────────────────────────────── */}
      <Modal visible={showConfirm} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHandle} />
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Confirm Purchase</Text>
              <Pressable onPress={() => setShowConfirm(false)}>
                <X size={22} color={Colors.onSurface} />
              </Pressable>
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
                    <Text style={styles.confirmProviderName} numberOfLines={1}>{selectedNetwork.name}</Text>
                    {pendingPayload?.phoneNumber ? (
                      <Text style={styles.confirmProviderSub}>{pendingPayload.phoneNumber}</Text>
                    ) : null}
                  </View>
                  {pendingPayload?.amount ? (
                    <Text style={styles.confirmProviderAmount}>{formatNaira(pendingPayload.amount)}</Text>
                  ) : null}
                </View>
              )}
              <SummaryRow label="Service"  value="Airtime" />
              <SummaryRow label="Network"  value={selectedNetwork?.name ?? '—'} />
              <SummaryRow label="Phone"    value={pendingPayload?.phoneNumber ?? '—'} />
              <SummaryRow label="Amount"   value={pendingPayload?.amount ? `₦${pendingPayload.amount.toLocaleString()}` : '—'} />
              <SummaryRow label="Fee"      value={formatNaira(0)} />
              <SummaryRow label="Total"    value={pendingPayload?.amount ? formatNaira(pendingPayload.amount) : '—'} highlight />
              <SummaryRow label="Payment"  value={paymentMethod === 'WALLET' ? 'Wallet' : 'Paystack'} />

              {paymentMethod === 'WALLET' ? (
                <BillReviewSecurityPanel
                  amount={pendingPayload?.amount}
                  walletBalance={wallet?.balance}
                  pin={transactionPin}
                  onPinChange={(value) => { setTransactionPin(value); setPinError(''); }}
                  pinError={pinError}
                  saveBeneficiary={saveBeneficiary}
                  onSaveBeneficiaryChange={setSaveBeneficiary}
                />
              ) : (
                <View style={styles.paystackPanel}>
                  <Text style={styles.paystackInfo}>
                    You'll be taken to Paystack to complete this payment securely via card,
                    bank transfer, or USSD. Return to the app once payment is confirmed.
                  </Text>
                  {paystackError ? (
                    <Text style={styles.apiError}>{paystackError}</Text>
                  ) : null}
                </View>
              )}

              {purchaseError && paymentMethod === 'WALLET' ? (
                <Text style={styles.apiError}>{getErrorMessage(purchaseError)}</Text>
              ) : null}
            </ScrollView>

            <View style={styles.modalActions}>
              <PrimaryButton
                label={paymentMethod === 'PAYSTACK' ? 'Pay with Paystack' : 'Confirm & Pay'}
                onPress={onConfirm}
                loading={isPending || paystackLoading}
                disabled={
                  paymentMethod === 'WALLET'
                    ? calculateBillReview(pendingPayload?.amount, wallet?.balance).insufficient
                    : false
                }
              />
              <PrimaryButton
                label="Cancel"
                variant="ghost"
                onPress={() => setShowConfirm(false)}
                disabled={isPending || paystackLoading}
              />
            </View>
          </View>
        </View>
      </Modal>

      {/* Hosts the in-app Paystack checkout WebView on native (nothing on web). */}
      <paystackCheckout.Sheet />
    </SafeAreaView>
  );
}

function SummaryRow({
  label,
  value,
  highlight,
}: {
  label: string;
  value?: string;
  highlight?: boolean;
}) {
  return (
    <View style={styles.summaryRow}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <Text style={[styles.summaryValue, highlight && { color: Colors.primary, fontWeight: '700' }]}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe:       { flex: 1, backgroundColor: Colors.background },
  topBar:     { height: 64, paddingHorizontal: Spacing.containerMargin, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: 'rgba(248,249,255,0.92)', borderBottomWidth: 1, borderBottomColor: Colors.surfaceContainerHigh },
  iconBtn:    { width: 40, height: 40, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.surfaceContainerLow },
  topTitle:   { ...Typography.titleLg, color: Colors.primary },
  content:    { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.lg, paddingBottom: Platform.OS === 'ios' ? 120 : 96 },
  heroBanner: {
    // 2:1 because that is the artwork's own ratio (1774×887). A min-height instead
    // of an aspect ratio crops the composition on the screens where the row is
    // taller than the design, and the tint underneath is what shows while the
    // bytes are still in flight.
    alignSelf:    'stretch',
    aspectRatio:  2,
    borderRadius: Radius.xl,
    overflow:     'hidden',
    backgroundColor: Colors.surfaceContainerLow,
    marginBottom: Spacing.lg,
  },
  card:       { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.xl, padding: Spacing.cardPadding, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginBottom: Spacing.lg },
  sectionTitle:{ ...Typography.titleMd, color: Colors.onSurface },
  providerGrid:{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.md, marginBottom: Spacing.lg },
  providerCard:{ flexGrow: 1, flexBasis: '21%', aspectRatio: 1, padding: Spacing.xs, borderRadius: Radius.lg, borderWidth: 1.5, borderColor: Colors.surfaceContainerHigh, backgroundColor: Colors.surfaceContainerLow, alignItems: 'center', justifyContent: 'center' },
  providerCardActive:{ borderColor: Colors.primary, backgroundColor: Colors.primaryFixed },
  providerCheck:{ position: 'absolute', top: 5, right: 5, backgroundColor: Colors.primary, borderRadius: Radius.full, padding: 1.5 },
  amountGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginVertical: Spacing.md },
  amountPill: { minWidth: 88, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.md, borderRadius: Radius.full, alignItems: 'center', borderWidth: 1, borderColor: Colors.outlineVariant, backgroundColor: Colors.surfaceContainerLow },
  amountPillActive:{ backgroundColor: Colors.primaryContainer, borderColor: Colors.primaryContainer },
  amountText: { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  amountTextActive:{ color: Colors.onSecondaryContainer },
  customInput:{ height: 52, borderWidth: 1.5, borderColor: Colors.outlineVariant, borderRadius: Radius.md, paddingHorizontal: Spacing.md, ...Typography.bodyMd, color: Colors.onSurface, backgroundColor: Colors.surfaceContainerLow, marginTop: Spacing.sm },
  customInputError:{ borderColor: Colors.error },
  fieldError: { ...Typography.labelSm, color: Colors.error, marginTop: 4 },
  apiError:   { ...Typography.labelSm, color: Colors.error, textAlign: 'center', marginBottom: Spacing.md },
  summaryCard:{ backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.xl, padding: Spacing.cardPadding, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginBottom: Spacing.lg },
  summaryHeader:{ flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.md },
  summaryHint:{ ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: Spacing.xs },
  secureBadge:{ height: 30, paddingHorizontal: Spacing.sm, borderRadius: Radius.full, backgroundColor: Colors.iconBgTeal, flexDirection: 'row', alignItems: 'center', gap: 4 },
  secureText: { ...Typography.labelSm, color: Colors.teal },
  summaryDivider:{ height: 1, backgroundColor: Colors.surfaceContainerHigh, marginVertical: Spacing.md },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: Spacing.xs, gap: Spacing.md },
  summaryLabel:{ ...Typography.bodySm, color: Colors.onSurfaceVariant },
  summaryValue:{ ...Typography.labelMd, color: Colors.onSurface, flexShrink: 1, textAlign: 'right' },
  actionWrap: { marginBottom: Spacing.lg },
  modalOverlay:{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  modalSheet: { backgroundColor: Colors.surfaceContainerLowest, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl, padding: Spacing.cardPadding, paddingBottom: Platform.OS === 'ios' ? 40 : Spacing.xl, maxHeight: '90%' },
  modalHandle:{ width: 40, height: 4, borderRadius: Radius.full, backgroundColor: Colors.outlineVariant, alignSelf: 'center', marginBottom: Spacing.md },
  modalHeader:{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: Spacing.lg },
  modalTitle: { ...Typography.titleLg, color: Colors.onSurface },
  modalScroll:{ maxHeight: '68%' },
  modalScrollContent:{ paddingBottom: Spacing.sm },
  confirmProvider:{ flexDirection: 'row', alignItems: 'center', gap: Spacing.md, padding: Spacing.md, backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.lg, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  confirmLogoBox:{ width: 52, height: 52 },
  confirmProviderName:{ ...Typography.titleMd, color: Colors.onSurface },
  confirmProviderSub:{ ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: 2 },
  confirmProviderAmount:{ ...Typography.titleMd, color: Colors.primary, fontWeight: '700' },
  modalActions:{ gap: Spacing.sm, marginTop: Spacing.lg },
  paystackPanel:{ marginTop: Spacing.md, gap: Spacing.sm },
  paystackInfo:{ ...Typography.bodySm, color: Colors.onSurfaceVariant, lineHeight: 20, backgroundColor: Colors.surfaceContainerLow, padding: Spacing.md, borderRadius: Radius.md, borderLeftWidth: 3, borderLeftColor: Colors.secondary },
});
