// A NATIVE screen showing the signed-in applicant their own application: where
// it stands, what happened so far, and what they must do next.
// The "what next" list is NOT derived here. The server returns it, so the app
// and the web console can never disagree about whether tuition is payable.
// Money note: every academy amount is in NAIRA, not kobo — these tables predate
// the kobo convention used across finance. Do not multiply by 100.
//
// Design: the prototype's `result` page (App.js:65) for the outcome — the 85px
// ring, one headline, one muted line, then hairline boxes of label→value rows —
// and its `classroom` module list (App.js:70) for the tracker: 32px state-tinted
// tiles inside one bordered, rounded stack.

import React from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useQuery } from '@tanstack/react-query';
import { T, base } from '@/features/filmAcademy/studio';
import { Glyph, type GlyphName } from '@/features/filmAcademy/icons';
import {
  Button, EmptyState, ProgressMeter, ResultState, RowItem, Spacer, StatePill, StudioHeader, Tile,
} from '@/features/filmAcademy/components';
import { getApplicationStatus, FILM_ACADEMY_STATUS_KEY } from '@/features/filmAcademy/api';
import type { FilmAcademyAction, FilmAcademyTimelineEntry } from '@/features/filmAcademy/types';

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

/**
 * The design's three module-tile states (App.js:70): done, waiting, current, plus
 * the refusal pair the prototype never needed. All four are kit tokens —
 * `T.locked` is the waiting fill, `T.fail*` the alert hues `Notice` paints with —
 * so the screen carries no hex of its own.
 */
const STEP: Record<'done' | 'waiting' | 'current' | 'fail', { bg: string; fg: string; icon: GlyphName }> = {
  done: { bg: T.enrolledBg, fg: T.green, icon: 'done' },
  waiting: { bg: T.locked, fg: T.muted, icon: 'clock' },
  current: { bg: T.lavender, fg: T.primary, icon: 'clock' },
  fail: { bg: T.failBg, fg: T.failText, icon: 'failed' },
};

/**
 * Status strings come from the database verbatim; this only affects presentation.
 * The pill keeps its own semantic tints: the kit Chip is deliberately decorative
 * (lavender/deep only), and an application verdict must not wear brand styling —
 * "Not successful" may never read like a promo pill. `approved` moved from teal
 * text to the dark-green token so the 14px label clears D4 on its tint.
 * `tone`/`icon`/`iconColor` are the same reading, handed to the outcome ring.
 */
function statusPresentation(status: string | null): {
  label: string; color: string; bg: string;
  tone: 'success' | 'pending' | 'fail'; icon: GlyphName; iconColor: string;
} {
  switch (status) {
    case 'approved':
      return { label: 'Approved', color: T.green, bg: T.successBg, tone: 'success', icon: 'done', iconColor: T.green };
    case 'rejected':
      return {
        label: 'Not successful', color: T.failText, bg: T.failBg,
        tone: 'fail', icon: 'failed', iconColor: T.failText,
      };
    case 'under_review':
      return {
        label: 'Under review', color: T.warnText, bg: T.warnBg,
        tone: 'pending', icon: 'clock', iconColor: T.primary,
      };
    case 'waitlisted':
      return {
        label: 'Waitlisted', color: T.warnText, bg: T.warnBg,
        tone: 'pending', icon: 'clock', iconColor: T.primary,
      };
    default:
      return { label: 'Submitted', color: T.ink, bg: T.lavender, tone: 'pending', icon: 'clock', iconColor: T.primary };
  }
}

/**
 * Where each server-declared action leads in THIS app. A key with no entry
 * renders as information only — better than a tap that dead-ends on a route
 * that has not been built yet.
 */
const ACTION_ROUTES: Record<string, string> = {
  pay_application_fee: '/film-academy',
  pay_tuition: '/film-academy/tuition',
  // An overdue notice that cannot be acted on is just an accusation — it goes to
  // the same screen as a normal instalment payment.
  tuition_overdue: '/film-academy/tuition',
  start_learning: '/film-academy/path',
};

function ActionCard({ action }: { action: FilmAcademyAction }) {
  // Only actions that actually lead somewhere are tappable. An informational
  // entry ("awaiting review") must not look like a button that does nothing.
  // The server returns no route — it serves both this app and the web console,
  // which route differently — so the destination is resolved here by key.
  const target = ACTION_ROUTES[action.key] ?? null;
  const isPayment =
    action.key === 'pay_tuition' ||
    action.key === 'pay_application_fee' ||
    action.key === 'tuition_overdue';
  const step = isPayment ? STEP.current : STEP.waiting;

  const body = (
    <>
      <Tile
        name={isPayment ? 'tuition' : step.icon}
        size={32}
        color={step.fg}
        background={step.bg}
      />
      <View style={base.flex}>
        <Text style={base.itemTitle}>{action.label}</Text>
        <Text style={base.muted}>{action.detail}</Text>
        {action.amountNgn !== undefined && (
          <Text style={styles.amount}>
            {formatNaira(action.amountNgn)}
            {action.dueDate ? `  ·  due ${formatDate(action.dueDate)}` : ''}
          </Text>
        )}
      </View>
      {target && <Glyph name="next" size={19} color={T.muted} />}
    </>
  );

  if (!target) return <View style={styles.stepRow}>{body}</View>;
  return (
    <Pressable
      onPress={() => router.push(target as never)}
      accessibilityRole="button"
      style={({ pressed }) => [styles.stepRow, styles.tappable, pressed && styles.pressed]}
    >
      {body}
    </Pressable>
  );
}

function TimelineRow({ entry, isLast }: { entry: FilmAcademyTimelineEntry; isLast: boolean }) {
  const { label, tone } = statusPresentation(entry.new_status);
  const step = tone === 'success' ? STEP.done : tone === 'fail' ? STEP.fail : isLast ? STEP.current : STEP.waiting;
  return (
    <View style={styles.stepRow}>
      <Tile name={step.icon} size={32} color={step.fg} background={step.bg} />
      <View style={base.flex}>
        <Text style={base.itemTitle}>{label}</Text>
        {!!entry.change_reason && <Text style={base.muted}>{entry.change_reason}</Text>}
      </View>
      <Text style={base.muted}>{formatDate(entry.created_at)}</Text>
    </View>
  );
}

export default function FilmAcademyStatusScreen() {
  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: FILM_ACADEMY_STATUS_KEY,
    queryFn: getApplicationStatus,
  });

  const application = data?.application ?? null;
  const payments = data?.payments ?? [];
  const paidCount = payments.filter((p) => p.status === 'paid').length;
  const presentation = statusPresentation(application?.status ?? null);

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title="Enrolment status"
        onBack={() => goBack('/film-academy')}
        onBell={() => router.push('/notifications')}
      />

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={T.primary} />}
      >
        <View style={base.body}>
          {isLoading && (
            <View style={styles.state}>
              <ActivityIndicator color={T.primary} />
              <Text style={base.muted}>Loading your application…</Text>
            </View>
          )}

          {!!error && !isLoading && (
            <View style={styles.state}>
              <Text style={styles.stateText}>Could not load your application.</Text>
              <Button title="Try again" variant="ghost" onPress={() => refetch()} />
            </View>
          )}

          {!isLoading && !error && !application && (
            <EmptyState
              title="No application yet"
              body="You have not applied to a cohort yet."
              action={<Button title="Browse cohorts" variant="ghost" onPress={() => router.replace('/film-academy')} />}
            />
          )}

          {!!application && (
            <>
              <ResultState
                icon={<Glyph name={presentation.icon} size={40} color={presentation.iconColor} />}
                tone={presentation.tone}
                title={presentation.label}
                body={application.academy_batches?.batch_name ?? 'Film Academy'}
              />

              <View style={base.box}>
                <View style={base.summaryRow}>
                  <Text style={base.muted}>Status</Text>
                  <StatePill
                    label={presentation.label}
                    accent={presentation.color}
                    fill={presentation.bg}
                  />
                </View>
                <RowItem label="Applied" value={formatDate(application.created_at)} />
                {!!application.academy_batches?.start_date && (
                  <RowItem
                    label="Cohort starts"
                    value={formatDate(application.academy_batches.start_date)}
                  />
                )}
              </View>

              {/* The interest areas the applicant chose and are paying for, each with
                  the priced option they picked. Hidden on an older server that does
                  not return them. */}
              {(data?.areas?.length ?? 0) > 0 && (
                <>
                  <Spacer h={20} />
                  <Text accessibilityRole="header" style={base.section}>Your areas of interest</Text>
                  <Spacer h={8} />
                  <View style={base.box}>
                    {data!.areas.map((a) => (
                      <View key={a.slug}>
                        <RowItem label={a.label} value={formatNaira(a.priceNgn)} />
                        {!!a.optionLabel && <Text style={[base.muted, styles.option]}>{a.optionLabel}</Text>}
                      </View>
                    ))}
                    <RowItem label="Total tuition" value={formatNaira(data!.tuitionTotalNgn)} strong />
                    <Text style={[base.muted, styles.option]}>
                      {data!.plan
                        ? `${paidCount} of ${payments.length} instalment${payments.length === 1 ? '' : 's'} paid`
                        : Number(application.application_fee_paid ?? 0) > 0 || application.payment_status === 'paid'
                          ? 'Application fee paid — tuition payable once approved'
                          : 'Application fee not yet confirmed'}
                    </Text>
                  </View>
                </>
              )}

              {(data?.actions.length ?? 0) > 0 && (
                <>
                  <Spacer h={20} />
                  <Text accessibilityRole="header" style={base.section}>What happens next</Text>
                  <Spacer h={8} />
                  <View style={base.moduleList}>
                    {data!.actions.map((a) => <ActionCard key={a.key} action={a} />)}
                  </View>
                </>
              )}

              {/* Tuition is shown once a plan exists — i.e. only after approval.
                  Before that the applicant has paid the application fee only, and
                  showing a payable-looking tuition figure would misrepresent it. */}
              {!!data?.plan && (
                <>
                  <Spacer h={20} />
                  <Text accessibilityRole="header" style={base.section}>Tuition</Text>
                  <Spacer h={8} />
                  <View style={base.box}>
                    <RowItem
                      label="Total tuition"
                      value={formatNaira(data.plan.discounted_amount_ngn ?? data.plan.total_amount_ngn)}
                      strong
                    />
                    <Text style={[base.muted, styles.option]}>
                      {paidCount} of {payments.length} instalment{payments.length === 1 ? '' : 's'} paid
                    </Text>
                    {payments.length > 0 && <ProgressMeter value={paidCount} max={payments.length} />}
                  </View>
                  <Spacer h={12} />
                  <View style={base.moduleList}>
                    {payments.map((p) => {
                      // A waiver settles an instalment without money — an admin
                      // decision, not a debt — so it wears the settled tile, never
                      // a due date. Same served status field the plan is built on.
                      const settled = p.status === 'paid' || p.status === 'waived';
                      const step = settled ? STEP.done : STEP.waiting;
                      return (
                        <View key={p.id} style={styles.stepRow}>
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
                          </View>
                          <Text style={styles.amountValue}>{formatNaira(p.amount_ngn)}</Text>
                        </View>
                      );
                    })}
                  </View>
                </>
              )}

              {(data?.timeline.length ?? 0) > 0 && (
                <>
                  <Spacer h={20} />
                  <Text accessibilityRole="header" style={base.section}>Progress</Text>
                  <Spacer h={8} />
                  <View style={base.moduleList}>
                    {data!.timeline.map((entry, i) => (
                      <TimelineRow
                        key={entry.id}
                        entry={entry}
                        isLast={i === data!.timeline.length - 1}
                      />
                    ))}
                  </View>
                </>
              )}
            </>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

// Signature Studio kit pass: the verdict leads with the design's 85px outcome ring
// over one headline, then hairline `box` tables of label→value RowItems; the next
// steps and the instalment plan are the prototype's own module list — one bordered
// stack of rows with 32px state-tinted tiles (settled green, waiting grey, current
// lavender). Verdict pills keep their semantic tints (see statusPresentation); money
// emphasis is the kit's own strong-value violet. No floating cards, no gradients.
const styles = StyleSheet.create({
  scroll:      { paddingBottom: 24 },
  state:       { alignItems: 'center', gap: 10, paddingVertical: 24 },
  stateText:   { ...base.muted, textAlign: 'center' },

  option:      { marginTop: 4 },
  amount:      { ...base.cohortPrice, marginTop: 2 },
  amountValue: { ...base.cohortPrice },

  // One row of the prototype's module list; the last keeps its hairline, as the
  // design's own list does.
  stepRow:     { ...base.module },
  tappable:    { minHeight: 44 },
  pressed:     base.pressed,
});
