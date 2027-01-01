// A NATIVE screen. Tuition becomes payable only once the admin approves the
// plan there is nothing to pay and this screen says so rather than inventing a
// figure.
// Money note: academy amounts are NAIRA (these tables predate the kobo
// convention used across finance). Paystack takes kobo, hence the ×100 at the
// gateway boundary — and the server re-verifies both the reference AND the
// amount, so nothing computed here is trusted.

import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import Clock from 'lucide-react-native/icons/clock';
import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AcademyColors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { usePaystackGateway, PAYSTACK_PUBLIC_KEY, PAYSTACK_ALL_CHANNELS } from '@/features/payments';
import {
  getApplicationStatus,
  payInstalment,
  FILM_ACADEMY_STATUS_KEY,
} from '@/features/filmAcademy/api';
import { Button, Chip, EmptyState, Notice, ProgressMeter, RowItem, Tile } from '@/features/filmAcademy/components';
import { getErrorMessage } from '@/utils/errorMapper';
import { HomeMenuButton } from '@/components/HomeMenu';

function formatNaira(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return `₦${Number(n).toLocaleString('en-NG')}`;
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function FilmAcademyTuitionScreen() {
  const queryClient = useQueryClient();
  const gateway = usePaystackGateway();
  const payReady = Boolean(PAYSTACK_PUBLIC_KEY);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const { data, isLoading, refetch } = useQuery({
    queryKey: FILM_ACADEMY_STATUS_KEY,
    queryFn: getApplicationStatus,
  });

  const application = data?.application ?? null;
  const plan = data?.plan ?? null;
  const payments = data?.payments ?? [];
  const approved = application?.status === 'approved';
  // Enrolment — not full settlement — is what opens the course. The server grants
  // it on the first settled instalment, so someone paying monthly starts now
  // rather than after the last payment.
  const enrolled = data?.enrolled ?? false;

  // Instalments are settled in order. Letting someone pay #3 while #1 is
  // outstanding would leave the plan in a state the reminder logic cannot read.
  const nextDue = payments.find((p) => p.status !== 'paid' && p.status !== 'waived') ?? null;

  const handlePay = () => {
    if (!plan || !nextDue || !application) return;
    setError(null);
    setNotice(null);

    if (!payReady) {
      setError('The payment gateway is unavailable right now. Please try again later.');
      return;
    }

    const email = application.email ?? '';
    if (!email) {
      setError('No email on your application — contact support to pay.');
      return;
    }

    setBusyId(nextDue.id);
    gateway.open({
      email,
      amountKobo: Math.round(Number(nextDue.amount_ngn) * 100),
      domain: 'academy_tuition',
      // Same rule as the application fee: an instalment is payable by any method
      // Paystack offers, not only a card.
      channels: PAYSTACK_ALL_CHANNELS,
      metadataFields: [
        { display_name: 'Purpose', variable_name: 'purpose', value: 'Film Academy tuition' },
        { display_name: 'Instalment', variable_name: 'installment_number', value: String(nextDue.installment_number) },
      ],
      onSuccess: (reference) => {
        void (async () => {
          try {
            await payInstalment({ planId: plan.id, paymentId: nextDue.id, reference });
            setNotice('Payment confirmed.');
            await queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_STATUS_KEY });
          } catch (e) {
            // The money left the card but the server would not record it. Say so
            // plainly with the reference — telling them to "try again" here would
            // charge them twice.
            setError(
              `${getErrorMessage(e)} Your payment reference is ${reference} — quote it to support rather than paying again.`,
            );
          } finally {
            setBusyId(null);
          }
        })();
      },
      onCancel: () => { setBusyId(null); setError('Payment cancelled.'); },
      onError: (m) => { setBusyId(null); setError(m || 'Payment failed. Please try again.'); },
    });
  };

  const paidCount = payments.filter((p) => p.status === 'paid').length;
  const allPaid = payments.length > 0 && paidCount === payments.length;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack('/film-academy')} hitSlop={12} style={styles.back}>
          <ChevronLeft size={24} color={AcademyColors.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>Tuition</Text>
        <HomeMenuButton />
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        {isLoading && (
          <View style={styles.state}>
            <ActivityIndicator color={AcademyColors.primary} />
            <Text style={styles.stateText}>Loading…</Text>
          </View>
        )}

        {!isLoading && !approved && (
          <EmptyState
            title="Not payable yet"
            body="Tuition becomes payable once your application is approved. You have paid your application fee — nothing else is due yet."
            action={<Button title="View my application" variant="ghost" onPress={() => router.replace('/film-academy/status')} />}
          />
        )}

        {!isLoading && approved && !plan && (
          <EmptyState
            title="Plan being prepared"
            body="Your tuition plan is being prepared. Check back shortly."
            action={<Button title="Refresh" variant="ghost" onPress={() => refetch()} />}
          />
        )}

        {!isLoading && approved && !!plan && (
          <>
            <View style={styles.card}>
              <RowItem
                label="Total tuition"
                value={formatNaira(plan.discounted_amount_ngn ?? plan.total_amount_ngn)}
                strong
              />
              <Text style={styles.cardMeta}>
                {paidCount} of {payments.length} instalment{payments.length === 1 ? '' : 's'} paid
              </Text>
              {payments.length > 0 && <ProgressMeter value={paidCount} max={payments.length} />}
              {/* The application fee is admin-configurable, so it is described
                  rather than quoted — a hardcoded figure here would go stale the
                  moment the admin changes it. */}
              <Text style={styles.refundNote}>
                Tuition is refundable under the programme refund policy. Your application
                fee is separate and non-refundable.
              </Text>
            </View>

            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Instalments</Text>
              {payments.map((p) => {
                const isNext = nextDue?.id === p.id;
                return (
                  <View key={p.id} style={[styles.row, isNext && styles.rowNext]}>
                    <Tile
                      icon={p.status === 'paid'
                        ? <CircleCheck size={16} color={AcademyColors.primary} />
                        : <Clock size={16} color={AcademyColors.muted} />}
                      size={30}
                    />
                    <View style={styles.rowBody}>
                      <Text style={styles.rowLabel}>Instalment {p.installment_number}</Text>
                      <Text style={styles.rowMeta}>
                        {p.status === 'paid' ? `Paid ${formatDate(p.paid_at)}` : `Due ${formatDate(p.due_date)}`}
                      </Text>
                      {isNext && <Chip label="Next due" />}
                    </View>
                    <Text style={styles.rowAmount}>{formatNaira(p.amount_ngn)}</Text>
                  </View>
                );
              })}
            </View>

            {!!error && <Notice tone="warn" text={error} />}
            {!!notice && <Notice tone="success" text={notice} />}

            {allPaid ? (
              <Notice tone="success" text="Tuition fully paid. Your place is secured." />
            ) : (
              <Button
                title={busyId ? 'Processing…' : `Pay ${formatNaira(nextDue?.amount_ngn)}`}
                onPress={handlePay}
                disabled={!nextDue || busyId !== null}
              />
            )}

            {/* The way into the course, once the learner has actually earned a
                place. Gated on `enrolled` rather than on allPaid: paying the
                first instalment is what secures it, and gating on the flag also
                means a payment that settled but failed to enrol never offers a
                button that lands on a locked screen. */}
            {enrolled && (
              <Button
                title={allPaid ? 'Go to my course' : 'Continue to my course'}
                variant={allPaid ? 'primary' : 'ghost'}
                onPress={() => router.push('/film-academy/path' as never)}
              />
            )}

            {allPaid && !enrolled && (
              // dead end, and it tells support exactly what to look for.
              <Text style={styles.cardMeta}>
                Your payment is recorded but your place is still being set up. Pull to
                refresh in a moment, or contact support if this persists.
              </Text>
            )}
          </>
        )}
      </ScrollView>

      <gateway.Sheet />
    </SafeAreaView>
  );
}

// Signature Studio kit pass: white cards on cloud, the total is a kit RowItem,
// instalment icons sit in Tile wells, errors/notices/completion are kit Notices
// (the Notice strip carries the alert role the bare texts lacked), and both
// CTAs are the shared 44px Button. The next-due emphasis moved from a gold
// border to the kit's selected look: lavender field, violet rule, a solid Chip.
const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: AcademyColors.cloud },
  header:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                 paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.sm },
  back:        { width: 32, height: 32, justifyContent: 'center' },
  headerTitle: { ...Typography.headlineMd, color: AcademyColors.ink },
  scroll:      { padding: Spacing.containerMargin, paddingBottom: Spacing.xl * 2, gap: Spacing.md },

  state:       { alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xl },
  stateText:   { ...Typography.bodyMd, color: AcademyColors.muted, textAlign: 'center' },

  // '#FFFFFF' card surface on cloud — the kit's own card colour (CohortCard).
  card:        { backgroundColor: '#FFFFFF', borderRadius: Radius.lg, padding: Spacing.lg, gap: Spacing.xs },
  cardMeta:    { ...Typography.bodySm, color: AcademyColors.muted },
  refundNote:  { ...Typography.bodySm, color: AcademyColors.muted, marginTop: Spacing.xs },

  section:     { gap: Spacing.sm },
  sectionTitle:{ ...Typography.labelMd, color: AcademyColors.muted },

  row:         { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, minHeight: 44,
                 backgroundColor: '#FFFFFF', borderRadius: Radius.lg, padding: Spacing.md },
  rowNext:     { borderWidth: 1, borderColor: AcademyColors.primary, backgroundColor: AcademyColors.lavender },
  rowBody:     { flex: 1, gap: 2 },
  rowLabel:    { ...Typography.labelLg, color: AcademyColors.ink },
  rowMeta:     { ...Typography.bodySm, color: AcademyColors.muted },
  rowAmount:   { ...Typography.titleMd, color: AcademyColors.ink },
});
