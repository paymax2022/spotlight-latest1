// A NATIVE screen. Tuition becomes payable only once the admin approves the
// plan there is nothing to pay and this screen says so rather than inventing a
// figure.
// Money note: academy amounts are NAIRA (these tables predate the kobo
// convention used across finance). Paystack takes kobo, hence the ×100 at the
// gateway boundary — and the server re-verifies both the reference AND the
// amount, so nothing computed here is trusted.
//
// Design: a fee ledger in the prototype's own vocabulary (App.js:84 receipts,
// App.js:70 classroom module list) — one headline, a hairline summary box of
// label→value rows over the progress bar, the instalment schedule as one
// bordered stack of 32px-tiled module rows with the next-due marker, settled
// lines as receipt rows, and the pay CTA in the sticky dock.

import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { T, base } from '@/features/filmAcademy/studio';
import {
  Button, Chip, EmptyState, ListRow, Notice, ProgressMeter, RowItem, Spacer,
  StickyBar, StudioHeader, Tile,
} from '@/features/filmAcademy/components';
import { usePaystackGateway, PAYSTACK_PUBLIC_KEY, PAYSTACK_ALL_CHANNELS } from '@/features/payments';
import {
  getApplicationStatus,
  payInstalment,
  FILM_ACADEMY_STATUS_KEY,
} from '@/features/filmAcademy/api';
import { getErrorMessage } from '@/utils/errorMapper';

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

/** The design's module-tile states (App.js:70): settled, waiting, current. */
const STEP = {
  done: { bg: T.enrolledBg, fg: T.green, icon: 'done' as const },
  waiting: { bg: T.locked, fg: T.muted, icon: 'clock' as const },
  current: { bg: T.lavender, fg: T.primary, icon: 'clock' as const },
};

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
  const receipts = payments.filter((p) => p.status === 'paid');
  const showPlan = !isLoading && approved && !!plan;

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      {/* A module-tab root: the brand lockup, no back chevron (brief chrome). */}
      <StudioHeader onBell={() => router.push('/notifications')} />

      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={base.body}>
          <Text accessibilityRole="header" style={base.title}>Tuition</Text>
          <Text style={base.muted}>Every amount here is in naira.</Text>
          <Spacer h={16} />

          {isLoading && (
            <View style={styles.state}>
              <ActivityIndicator color={T.primary} />
              <Text style={base.muted}>Loading…</Text>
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
              <View style={base.box}>
                <RowItem
                  label="Total tuition"
                  value={formatNaira(plan.discounted_amount_ngn ?? plan.total_amount_ngn)}
                  strong
                />
                <Text style={[base.muted, styles.option]}>
                  {paidCount} of {payments.length} instalment{payments.length === 1 ? '' : 's'} paid
                </Text>
                {payments.length > 0 && <ProgressMeter value={paidCount} max={payments.length} />}
                {/* The application fee is admin-configurable, so it is described
                    rather than quoted — a hardcoded figure here would go stale the
                    moment the admin changes it. */}
                <Text style={[base.muted, styles.refundNote]}>
                  Tuition is refundable under the programme refund policy. Your application
                  fee is separate and non-refundable.
                </Text>
              </View>

              <Spacer h={20} />
              <Text accessibilityRole="header" style={base.section}>Instalments</Text>
              <Spacer h={8} />
              <View style={base.moduleList}>
                {payments.map((p) => {
                  const isNext = nextDue?.id === p.id;
                  // 'waived' settles an instalment without money (the server counts
                  // it with 'paid' when it looks for the next one), so the row reads
                  // as settled and says so — never as a due date still open.
                  const settled = p.status === 'paid' || p.status === 'waived';
                  const step = settled ? STEP.done : isNext ? STEP.current : STEP.waiting;
                  return (
                    <View key={p.id} style={[styles.stepRow, isNext && styles.stepRowOn]}>
                      <Tile
                        name={step.icon}
                        size={32}
                        color={step.fg}
                        background={step.bg}
                      />
                      <View style={base.flex}>
                        <Text style={base.itemTitle}>Instalment {p.installment_number}</Text>
                        <Text style={base.muted}>
                          {p.status === 'waived'
                            ? 'Waived'
                            : p.status === 'paid'
                              ? `Paid ${formatDate(p.paid_at)}`
                              : `Due ${formatDate(p.due_date)}`}
                        </Text>
                        {isNext && <Chip label="Next due" icon="clock" />}
                      </View>
                      <Text style={styles.amount}>{formatNaira(p.amount_ngn)}</Text>
                    </View>
                  );
                })}
              </View>

              {receipts.length > 0 && (
                <>
                  <Spacer h={20} />
                  <Text accessibilityRole="header" style={base.section}>Receipts</Text>
                  <Spacer h={8} />
                  <View style={base.box}>
                    {receipts.map((p) => (
                      <ListRow
                        key={p.id}
                        icon="receipts"
                        title={`Instalment ${p.installment_number}`}
                        detail={`${formatNaira(p.amount_ngn)} · paid ${formatDate(p.paid_at)}`}
                      />
                    ))}
                  </View>
                </>
              )}

              {!!error && (
                <>
                  <Spacer h={16} />
                  <Notice tone="warn" text={error} />
                </>
              )}
              {!!notice && (
                <>
                  <Spacer h={16} />
                  <Notice tone="success" text={notice} />
                </>
              )}

              {/* Nothing is due any more, so the settled line takes the slot the
                  pay CTA held in the body — the CTA itself lives in the sticky. */}
              {allPaid && (
                <>
                  <Spacer h={16} />
                  <Notice tone="success" text="Tuition fully paid. Your place is secured." />
                </>
              )}

              {/* A recorded payment with no enrolment is not a silent
                  dead end, and it tells support exactly what to look for. */}
              {allPaid && !enrolled && (
                <>
                  <Spacer h={16} />
                  <Notice text="Your payment is recorded but your place is still being set up. Pull to refresh in a moment, or contact support if this persists." />
                </>
              )}

              {/* The way into the course, once the learner has actually earned a
                  place. Gated on `enrolled` rather than on allPaid: paying the
                  first instalment is what secures it, and gating on the flag also
                  means a payment that settled but failed to enrol never offers a
                  button that lands on a locked screen. `!!nextDue` keeps this the
                  companion to the dock rather than a rival: with an instalment
                  open the dock says "Pay instalment", so the body carries the
                  course link; with nothing left to pay the dock IS the course
                  link (`:315`) and this line stays out of the way. Inside this
                  body `showPlan` is true by construction — `:170` prints it — so
                  the shorter form reads the same and names the real condition. */}
              {enrolled && !!nextDue && (
                <>
                  <Spacer h={16} />
                  <Button
                    title="Continue to my course"
                    variant="ghost"
                    onPress={() => router.push('/film-academy/path' as never)}
                  />
                </>
              )}
            </>
          )}
        </View>
      </ScrollView>

      <gateway.Sheet />

      {/* The dock collects money only when an instalment is actually payable. A
          plan whose remaining rows are all waived has nothing to pay, so it gets
          the course CTA once enrolled and no dock at all otherwise — a disabled
          "Pay instalment · —" read as an unquantified liability. */}
      {showPlan && !!nextDue && (
        <StickyBar>
          <Button
            title={busyId ? 'Processing…' : `Pay instalment · ${formatNaira(nextDue.amount_ngn)}`}
            onPress={handlePay}
            disabled={busyId !== null}
          />
        </StickyBar>
      )}
      {showPlan && !nextDue && enrolled && (
        <StickyBar>
          <Button title="Go to my course" onPress={() => router.push('/film-academy/path' as never)} />
        </StickyBar>
      )}
    </SafeAreaView>
  );
}

// Signature Studio kit pass: the summary is a hairline box of RowItems over the
// kit ProgressMeter, the schedule is the prototype's own module list (one bordered
// stack, 32px tiles tinted by state, the next-due item carrying a Chip), settled
// lines are receipt rows, and errors/notices/completion are kit Notices (the strip
// carries the alert role the bare texts lacked). The pay CTA sits in the sticky
// dock and appears only when there is an instalment to settle.
const styles = StyleSheet.create({
  scroll:      { paddingBottom: 24 },
  state:       { alignItems: 'center', gap: 10, paddingVertical: 24 },

  option:      { marginTop: 4 },
  refundNote:  { marginTop: 10 },
  amount:      { ...base.cohortPrice },

  stepRow:     { ...base.module },
  stepRowOn:   { backgroundColor: T.moduleActiveBg },
});
