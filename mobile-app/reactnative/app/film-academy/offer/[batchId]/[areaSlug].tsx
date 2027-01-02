// Signature Studio cohort detail: one training in one cohort, its public offer,
// and the single action that is true for this learner right now (spec §6).
//
// DESIGN: the prototype's `detail` page (App.js:56) — a full-bleed film still with
// the bottom corners cut at 15, then the 27/800 title, the chip row (duration ·
// mode / start date / price, price on the solid field), the overview prose, the
// four-tab bar with its violet underline, and a closing notice. Every metric comes
// from `studio.ts`; the tab panels are `ListRow` lists.
//
// DATA: exactly one catalogue read — `getOverview()` under the hub's cache key, so
// arriving from `film-academy/index` reuses the payload instead of asking again.
// The offer, its batch and its area are all derived from that one payload; a
// cohort page never fetches its own catalogue view. The learner's OWN application
// is a separate per-user read (not a catalogue read) on the key the status and
// tuition screens already share, and it only fires when signed in. While that read is
// still in flight or has failed, its answer is unknown — and an unknown entitlement never
// gets to render a button that charges money.
//
// MONEY: every figure here is the server's own naira number, formatted for
// grouping only (`formatNgn`). Nothing is multiplied, divided or summed: the
// per-offer price is `fullPayPriceNgn` as served, and an instalment row states
// the server's count and frequency without deriving an amount per payment.

import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { goBack } from '@/lib/navigation';
import { getApplicationStatus, getOverview, FILM_ACADEMY_STATUS_KEY } from '@/features/filmAcademy/api';
import { FILM_ACADEMY_KEY } from '../../index';
import { ctaMode, findOffer, formatNgn, seatsLabel } from '@/features/filmAcademy/direct';
import type { PublicDirectOffer } from '@/features/filmAcademy/direct';
import type { FilmAcademyBatch, FilmAcademyInterestArea } from '@/features/filmAcademy/types';
import { T, base } from '@/features/filmAcademy/studio';
import {
  Button, Chip, EmptyState, ListRow, Notice, Photo, Spacer, StickyBar, StudioHeader,
} from '@/features/filmAcademy/components';
import { useAuthStore } from '@/store/authStore';

// The design's four detail tabs. This screen has no module list (the classroom
// does), so the fourth panel carries the faculty line the prototype draws and the
// enrolment window the server actually serves.
const TABS = ['Overview', 'Curriculum', 'Schedule', 'Instructor'] as const;
type Tab = typeof TABS[number];

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Dates only — the client never judges whether a window is open (the server
 *  omits closed offers from the list, so a listed offer needs no local clock). */
function windowLabel(offer: PublicDirectOffer): string {
  const from = formatDate(offer.enrolOpensAt);
  const until = formatDate(offer.enrolClosesAt);
  if (from && until) return `${from} – ${until}`;
  if (until) return `Until ${until}`;
  if (from) return `From ${from}`;
  return 'No dates set';
}

/** Duration + mode as one caption, the way the design's first chip states it. */
function cohortMeta(batch: FilmAcademyBatch | undefined): string {
  const parts = [
    batch?.duration_weeks ? `${batch.duration_weeks} weeks` : '',
    batch?.training_schedule ?? '',
  ].filter(Boolean);
  return parts.join(' · ');
}

function TabBody({ tab, batch, area, offer, onTab }: {
  tab: Tab;
  batch: FilmAcademyBatch | undefined;
  area: FilmAcademyInterestArea | undefined;
  offer: PublicDirectOffer | undefined;
  onTab: (next: Tab) => void;
}) {
  const formats = area?.pricing_options ?? [];

  if (tab === 'Curriculum') {
    if (!formats.length) {
      return <Text style={base.muted}>Training formats are set by the academy.</Text>;
    }
    return (
      <View>
        {formats.map((option) => (
          <ListRow
            key={option.key}
            icon="lessons"
            title={option.label}
            detail={option.note || 'Available'}
          />
        ))}
      </View>
    );
  }

  if (tab === 'Schedule') {
    return (
      <View>
        <ListRow
          icon="calendar"
          title="Training schedule"
          detail={batch?.training_schedule || 'Set by the academy'}
        />
        {!!batch?.duration_weeks && (
          <ListRow icon="clock" title="Duration" detail={`${batch.duration_weeks} weeks`} />
        )}
        {offer && <ListRow icon="calendar" title="Enrolment window" detail={windowLabel(offer)} />}
      </View>
    );
  }

  if (tab === 'Instructor') {
    return (
      <ListRow icon="profile" title="Faculty" detail="Faculty details are supplied by the academy." />
    );
  }

  // The design's default panel: the cohort's own facts, then three rows that jump
  // to the other tabs — the prototype's Overview behaves exactly like this.
  return (
    <View>
      {!!batch?.description && <Text style={base.para}>{batch.description}</Text>}
      <ListRow
        icon="calendar"
        title="Starts"
        detail={formatDate(batch?.start_date) || 'Date to be announced'}
      />
      {offer?.instalments && (
        <ListRow
          icon="tuition"
          title="Instalments"
          detail={`${offer.instalments.count} ${offer.instalments.frequency} payments`}
        />
      )}
      <ListRow
        icon="clock"
        title="Schedule"
        detail={batch?.training_schedule || 'Set by the academy'}
        onPress={() => onTab('Schedule')}
      />
      <ListRow
        icon="lessons"
        title="Curriculum"
        detail={formats.length ? `${formats.length} training formats` : 'Set by the academy'}
        onPress={() => onTab('Curriculum')}
      />
      <ListRow
        icon="profile"
        title="Instructor"
        detail="Faculty details are supplied by the academy."
        onPress={() => onTab('Instructor')}
      />
    </View>
  );
}

export default function FilmAcademyOfferDetailScreen() {
  const { batchId, areaSlug } = useLocalSearchParams<{ batchId: string; areaSlug: string }>();
  const account = useAuthStore((s) => s.user);
  const [tab, setTab] = useState<Tab>('Overview');

  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: FILM_ACADEMY_KEY,
    queryFn: getOverview,
  });
  const {
    data: applicationData,
    // Named apart from the catalogue query's flags: two reads on one screen, and the
    // page-level loading branch below belongs to the catalogue alone.
    isPending: isStatusPending,
    isError: isStatusError,
    refetch: refetchStatus,
  } = useQuery({
    queryKey: FILM_ACADEMY_STATUS_KEY,
    queryFn: getApplicationStatus,
    // Signed out there is no application to read; a doomed 401 would only make
    // the page look broken. `entitled` stays false until the server says otherwise.
    enabled: !!account,
  });

  // One pull revalidates BOTH reads: a learner shown a held CTA needs the gesture that
  // can settle it. Guarded exactly like the query's `enabled`, so an anonymous pull still
  // refreshes the catalogue and nothing else.
  const refreshAll = () => {
    refetch();
    if (account) refetchStatus();
  };

  const offer = findOffer(data?.directOffers ?? [], batchId, areaSlug);
  const batch = data?.batches.find((b) => b.id === batchId);
  const area = data?.interestAreas.find((a) => a.slug === areaSlug);
  // A batch offers EXACTLY its linked trainings (the hub's rule): an area outside
  // that list is a stale deep link, not a page to render. Only an absent map (an
  // older server) falls back to the full catalogue.
  const offeredSlugs = data?.batchAreas?.[batchId];
  const areaInBatch = offeredSlugs === undefined ? true : offeredSlugs.includes(areaSlug);
  const listed = Boolean(batch && area && areaInBatch);
  const degraded = data?.directOffersDegraded === true;
  const applied = (data?.appliedBatchIds ?? []).includes(batchId);
  const application = applicationData?.application ?? null;
  const entitled = Boolean(
    application
    && (application.batch_id == null || application.batch_id === batchId)
    && (application.status === 'approved' || application.status === 'enrolled'),
  );

  const title = offer?.areaLabel ?? area?.label ?? 'This cohort';

  const shell = (children: React.ReactNode) => (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title="Cohort details"
        onBack={() => goBack('/film-academy/browse')}
        onBell={() => router.push('/notifications')}
      />
      {children}
    </SafeAreaView>
  );

  if (error && !data) {
    return shell(
      <View style={base.body}>
        <View style={base.empty}>
          <Text style={styles.stateText}>Could not load this cohort.</Text>
          <Pressable accessibilityRole="button" onPress={() => refetch()} hitSlop={styles.linkSlop}>
            <Text style={base.link}>Try again</Text>
          </Pressable>
        </View>
      </View>,
    );
  }

  if (!data || isLoading) {
    return shell(
      <View style={base.body}>
        <View style={base.empty}>
          <ActivityIndicator color={T.primary} />
          <Text style={styles.stateText}>Loading cohort…</Text>
        </View>
      </View>,
    );
  }

  // Nothing this page can honestly describe: the area is gone, the batch was
  // retired, or the link points at an offer that closed. Say so and give the way
  // back — never an empty shell with an inert button.
  if (!listed && !offer) {
    return shell(
      <View style={base.body}>
        <EmptyState
          title="Offer unavailable"
          body="This cohort is not open for direct enrolment right now."
          action={<Button title="Back to academy" variant="ghost" onPress={() => goBack('/film-academy')} />}
        />
      </View>,
    );
  }

  const mode = ctaMode({ offer, applied, entitled });
  // `entitled` above is only a DEFAULT while that per-user read has not answered (cold
  // cache) or has failed (401/500/offline after a warm catalogue). Treating it as an
  // answer would offer "Enrol & pay" to someone the server would refuse 409
  // `already_enrolled`, and a screen must not lie about money: while the read is
  // unresolved, the enrol-path CTA waits instead.
  const entitlementUnknown = !!account && (isStatusPending || isStatusError);
  // The two modes that would charge money, and therefore the only two this hold can
  // touch. `apply` and `classroom` are untouched (neither pays), and a paused OFFER
  // read already holds the button for its own honest reason, so `degraded` wins there.
  const holdEnrolCta = !degraded && (mode === 'enrol' || mode === 'enrol_full') && entitlementUnknown;

  // The design's chip row: how long and how it runs, when it starts, what it costs.
  // The server's figure or no price chip at all: a price is never guessed client-side.
  const meta = cohortMeta(batch);
  const start = formatDate(batch?.start_date);

  return shell(
    <>
      <ScrollView
        style={base.flex}
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refreshAll} tintColor={T.primary} />}
      >
        {/* Full-bleed still, cut at the bottom corners like the prototype's hero.
            Slot is keyed on the area so this page and the cards that link here
            show the same photograph. */}
        <View accessible accessibilityLabel={title}>
          <Photo slot={areaSlug ?? batchId} style={styles.hero} />
        </View>

        <View style={base.body}>
          <Text accessibilityRole="header" style={base.title}>{title}</Text>
          {!!batch?.batch_name && <Text style={base.muted}>{batch.batch_name}</Text>}

          {(!!meta || !!start || !!offer) && (
            <View style={base.chips}>
              {!!meta && <Chip icon="calendar" label={meta} />}
              {!!start && <Chip icon="clock" label={`Starts ${start}`} />}
              {offer && <Chip icon="tuition" tone="solid" label={`₦${formatNgn(offer.fullPayPriceNgn)}`} />}
              {offer && <Chip label={seatsLabel(offer.seatsLeft)} />}
            </View>
          )}

          {!!area?.description && <Text style={base.para}>{area.description}</Text>}

          {degraded && (
            <Notice tone="warn" text="Live offer data is temporarily unavailable — enrolment is paused." />
          )}

          {/* Only when the CTA below really is "Apply": the notice and the button must
              never tell the learner two different things about their own state. */}
          {!degraded && mode === 'apply' && (
            <Notice tone="info" text="Direct enrolment is not open for this training — you can still apply." />
          )}

          {/* Same pairing rule as the notice above, and placed like the degraded one: this
              strip only ever accompanies the held `Checking your status…` button, and only
              when the read FAILED — a merely in-flight read gets the button alone. */}
          {holdEnrolCta && isStatusError && (
            <Notice tone="info" text="We can't confirm your enrolment status right now — pull to refresh or try again shortly." />
          )}

          <View style={base.tabs} accessibilityRole="tabbar">
            {TABS.map((name) => (
              <Pressable
                key={name}
                onPress={() => setTab(name)}
                accessibilityRole="tab"
                accessibilityState={{ selected: tab === name }}
                // The design's tab is ~38px tall; slop carries it past 44 without
                // moving the underline (same treatment the kit's Button uses).
                hitSlop={{ top: 4, bottom: 4 }}
                style={[base.tab, tab === name && styles.tabOn]}
              >
                <Text style={[base.tabText, tab === name && styles.tabTextOn]}>{name}</Text>
              </Pressable>
            ))}
          </View>

          <TabBody tab={tab} batch={batch} area={area} offer={offer} onTab={setTab} />

          <Spacer h={16} />

          {/* What the enrolment binds: the offer's own seat verdict, never a cached
              count from the browse screen the learner arrived from. */}
          {offer && (
            <Notice
              text={`Seats left are checked again when you pay. Tuition is ₦${formatNgn(offer.fullPayPriceNgn)}${offer.instalments ? `, or in ${offer.instalments.count} ${offer.instalments.frequency} payments.` : '.'}`}
            />
          )}
        </View>
      </ScrollView>

      <StickyBar>
        {/* The enrol-path pair is exhaustive: either the settled verdict (live enrol or
            the sold-out statement) or the hold, and `holdEnrolCta` cannot be true for
            both buttons at once — one button leaves this bar, never zero or two. */}
        {!holdEnrolCta && !degraded && mode === 'enrol' && (
          <Button
            title={`Enrol & pay · ₦${formatNgn(offer!.fullPayPriceNgn)}`}
            onPress={() => router.push({ pathname: '/film-academy/enrol', params: { offerId: offer!.offerId } })}
          />
        )}
        {!holdEnrolCta && !degraded && mode === 'enrol_full' && <Button title="Sold out" disabled />}
        {holdEnrolCta && <Button title="Checking your status…" disabled />}
        {!degraded && mode === 'apply' && (
          <Button
            title="Apply"
            variant="ghost"
            onPress={() => router.push({ pathname: '/film-academy/apply', params: { batchId } })}
          />
        )}
        {/* Classroom stays reachable even with the offer read paused: entitlement
            comes from the learner's own application, a different read, and hiding it
            would strand someone who is already enrolled. */}
        {mode === 'classroom' && (
          <Button title="Go to classroom" onPress={() => router.push('/film-academy/learn')} />
        )}
        {/* Paused reads show a paused button, never a live one and never a hole —
            an enrol CTA on missing offer data could only be answered 410/409. */}
        {degraded && mode !== 'classroom' && <Button title="Enrolment paused" disabled />}
      </StickyBar>
    </>,
  );
}

/** Screen-only shapes. Anything the design has a value for lives in `base`. */
const styles = StyleSheet.create({
  scroll:      { paddingBottom: 24 },
  // App.js:58 — the detail hero is 205 tall with the bottom corners at 15.
  hero:        { height: 205, borderBottomLeftRadius: 15, borderBottomRightRadius: 15 },
  tabOn:       { borderBottomColor: T.primary },
  tabTextOn:   { color: T.pressed },
  stateText:   { ...base.muted, textAlign: 'center' },
  // 44px rule: base.link is a 13px line (~18px tall), so the slop carries the target.
  linkSlop:    { top: 14, bottom: 14, left: 8, right: 8 },
});
