import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import CreditCard from 'lucide-react-native/icons/credit-card';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import Wallet from 'lucide-react-native/icons/wallet';
import React, { useEffect, useState } from 'react';
import {
  View, Text, ScrollView, StyleSheet, Pressable, Platform,
} from 'react-native';
import { alertAsync } from '@/lib/confirm';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import PrimaryButton from '@/components/PrimaryButton';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import { useDraft, useInitiateRegistrationPayment } from '@/features/registration/hooks/useRegistration';
import { useGatewayCheckout } from '@/features/payments';
import { normalizeApiError } from '@/utils/errorMapper';
import { newRegistrationIdempotencyKey } from '@/features/registration/api/registration.client';
import { useAuthStore } from '@/store/authStore';
import type { RegistrationPaymentMethod } from '@/features/registration/types/registration.types';

// WALLET is disabled: registration fees don't yet have a real wallet-debit
// path (that needs an escrow hold + ledger release, same iron rules as every
// other money mutation) — showing it as pickable would either fake success or
// surface a confusing error. PAYSTACK goes through the real gateway
// (test mode) via app/api/registration/applications/[id]/payment/*.
const METHODS: { id: RegistrationPaymentMethod; label: string; desc: string; Icon: typeof Wallet; disabled?: boolean }[] = [
  { id: 'WALLET',   label: 'Spotlight Wallet', desc: 'Coming soon',   Icon: Wallet, disabled: true },
  { id: 'PAYSTACK', label: 'Card / Bank / USSD', desc: 'Pay securely inside the app',  Icon: CreditCard },
];

function fmt(ngn: number) {
  return `₦${ngn.toLocaleString('en-NG')}`;
}

export default function RegistrationPaymentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const appId = id ?? '';

  const draftQuery = useDraft(appId);
  const initiate   = useInitiateRegistrationPayment(appId);
  const user       = useAuthStore((s) => s.user);

  const [selected, setSelected] = useState<RegistrationPaymentMethod>('PAYSTACK');
  // One key per screen visit (not per tap) — a double-tap or a network-level
  // retry of the same "Pay" attempt reuses it, so the initiate route can't be
  // tricked into opening two Paystack transactions for one fee.
  const idempotencyKeyRef = React.useRef(newRegistrationIdempotencyKey());

  const checkout = useGatewayCheckout();
  const busy = checkout.phase === 'initializing' || checkout.phase === 'awaiting';

  useEffect(() => {
    if (checkout.error) alertAsync({ title: 'Payment failed', message: checkout.error });
  }, [checkout.error]);

  const draft = draftQuery.data?.draft;
  const feeNgn = Number(draft?.formData['payment.feeAmount'] ?? 0);
  const feeKobo = feeNgn * 100;

  if (draftQuery.isLoading) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Registration Payment" />
        <StateView kind="loading" message="Loading payment details…" />
      </SafeAreaView>
    );
  }

  if (draftQuery.isError || !draft) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Registration Payment" />
        <StateView kind="error" title="Couldn't load application" actionLabel="Retry" onAction={() => draftQuery.refetch()} />
      </SafeAreaView>
    );
  }

  const goToProcessing = (paid: { transactionId: string; reference: string }) => {
    // The SDK callback is not proof of payment — this screen verifies against the
    // server before the application counts as paid.
    const params = `transactionId=${encodeURIComponent(paid.transactionId)}&reference=${encodeURIComponent(paid.reference)}`;
    router.push(`/registration/${appId}/payment-processing?${params}` as never);
  };

  const payByCard = async () => {
    let result;
    try {
      result = await initiate.mutateAsync({
        amountKobo: feeKobo,
        method: selected,
        email: user?.email ?? '',
        name:  user?.fullName ?? '',
        idempotencyKey: idempotencyKeyRef.current,
      });
    } catch (error) {
      // This route answers with customer-facing reasons (rate limit, nothing owed).
      const { message } = normalizeApiError(error);
      await alertAsync({ title: 'Payment failed', message });
      return;
    }

    // Mock mode mints no Paystack transaction at all, so there is nothing for the
    // SDK to resume and no page to open — the server-side verify on the
    // processing screen settles it. Never fabricate a checkout URL here: the one
    // this route used to build pointed at a real Paystack domain with a reference
    // Paystack never issued, so it always landed on their error page.
    if (!result.authorizationUrl) {
      goToProcessing(result);
      return;
    }

    // The card rail pays inside the app: the server mints the Paystack
    // transaction and the SDK resumes it. Opening the returned authorization_url
    // in the browser instead left the payer on Paystack's own page — the step the
    // web wizard never makes.
    const paid = { transactionId: result.transactionId, reference: result.reference };
    void checkout.start({
      domain: 'registration_payment',
      initialize: async () => ({ ...paid, authorizationUrl: result.authorizationUrl as string }),
      onResolved: () => goToProcessing(paid),
    });
  };

  const handlePay = () => {
    if (selected === 'WALLET') {
      // Wallet: instant settlement — go straight to submit review.
      router.replace(`/registration/${appId}/submit` as never);
      return;
    }
    void payByCard();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack('/registration')} style={styles.backBtn}>
          <ArrowLeft size={22} color={Colors.onSurface} strokeWidth={2} />
        </Pressable>
        <Text style={styles.title}>Registration Payment</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        {/* Fee summary */}
        <View style={[styles.summaryCard, shadow1]}>
          <Text style={styles.summaryLabel}>Registration fee</Text>
          <Text style={styles.summaryAmount}>{fmt(feeNgn)}</Text>
          <Text style={styles.summaryRef}>Ref: {draft.reference}</Text>
        </View>

        <Text style={styles.sectionLabel}>Select Payment Method</Text>

        <View style={styles.methodsList}>
          {METHODS.map(({ id: mId, label, desc, Icon, disabled }) => {
            const active = selected === mId;
            return (
              <Pressable
                key={mId}
                onPress={() => !disabled && setSelected(mId)}
                disabled={disabled}
                style={[styles.methodCard, active && styles.methodCardActive, disabled && styles.methodCardDisabled, shadow1]}
              >
                <View style={[styles.methodIcon, { backgroundColor: active ? Colors.iconBgPurple : Colors.surfaceContainerHigh }]}>
                  <Icon size={20} color={disabled ? Colors.outline : active ? Colors.primary : Colors.onSurfaceVariant} strokeWidth={1.8} />
                </View>
                <View style={styles.methodInfo}>
                  <Text style={[styles.methodLabel, active && { color: Colors.primary }, disabled && { color: Colors.outline }]}>{label}</Text>
                  <Text style={styles.methodDesc}>{desc}</Text>
                </View>
                {!disabled && (
                  <View style={[styles.radio, active && styles.radioActive]}>
                    {active && <View style={styles.radioDot} />}
                  </View>
                )}
              </Pressable>
            );
          })}
        </View>

        <View style={styles.secureRow}>
          <ShieldCheck size={14} color={Colors.teal} strokeWidth={2} />
          <Text style={styles.secureText}>Your payment is secured and processed by Paystack</Text>
        </View>
      </ScrollView>

      <View style={styles.footer}>
        <PrimaryButton
          label={`Pay ${fmt(feeNgn)}`}
          onPress={handlePay}
          loading={initiate.isPending || busy}
        />
      </View>

      <checkout.Sheet />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:    { flex: 1, backgroundColor: Colors.background },
  header:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.md },
  backBtn: { width: 40, height: 40, borderRadius: Radius.full, backgroundColor: Colors.surfaceContainerLow, alignItems: 'center', justifyContent: 'center' },
  title:   { ...Typography.titleLg, color: Colors.onSurface },
  content: { padding: Spacing.containerMargin, gap: Spacing.md, paddingBottom: 120 },

  summaryCard:   { backgroundColor: Colors.primaryContainer, borderRadius: Radius.xl, padding: Spacing.lg, alignItems: 'center', gap: 4 },
  summaryLabel:  { ...Typography.labelMd, color: Colors.onPrimaryContainer, opacity: 0.8 },
  summaryAmount: { ...Typography.headlineLg, color: Colors.onPrimaryContainer, fontWeight: '700' as const },
  summaryRef:    { ...Typography.labelSm, color: Colors.onPrimaryContainer, opacity: 0.6, marginTop: 2 },

  sectionLabel: { ...Typography.labelMd, color: Colors.onSurface },
  methodsList:  { gap: Spacing.sm },
  methodCard:   {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.xl,
    padding: Spacing.md, borderWidth: 1.5, borderColor: Colors.surfaceContainerHigh,
  },
  methodCardActive: { borderColor: Colors.primary },
  methodCardDisabled: { opacity: 0.5 },
  methodIcon:  { width: 44, height: 44, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
  methodInfo:  { flex: 1, gap: 2 },
  methodLabel: { ...Typography.labelMd, color: Colors.onSurface },
  methodDesc:  { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  radio:       { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: Colors.outlineVariant, alignItems: 'center', justifyContent: 'center' },
  radioActive: { borderColor: Colors.primary },
  radioDot:    { width: 10, height: 10, borderRadius: 5, backgroundColor: Colors.primary },

  secureRow:  { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
  secureText: { ...Typography.labelSm, color: Colors.onSurfaceVariant, flex: 1 },

  footer: {
    position: 'absolute', bottom: 0, left: 0, right: 0,
    padding: Spacing.containerMargin,
    paddingBottom: Platform.OS === 'ios' ? 34 : Spacing.lg,
    backgroundColor: Colors.background,
    borderTopWidth: 1, borderTopColor: Colors.surfaceContainerHigh,
  },
});
