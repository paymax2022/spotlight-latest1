// Signature Studio cohort detail: one training in one cohort, its public offer,
// and the single action that is true for this learner right now (spec §6).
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

import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, Image, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { AcademyColors, Colors, Radius, Spacing, Typography } from '@/constants/tokens';
import { goBack } from '@/lib/navigation';
import { getApplicationStatus, getOverview, FILM_ACADEMY_STATUS_KEY } from '@/features/filmAcademy/api';
import { FILM_ACADEMY_KEY } from '../../index';
import { ctaMode, findOffer, formatNgn, seatsLabel } from '@/features/filmAcademy/direct';
import type { PublicDirectOffer } from '@/features/filmAcademy/direct';
import type { FilmAcademyBatch, FilmAcademyInterestArea } from '@/features/filmAcademy/types';
import { Button, Chip, EmptyState, Notice, RowItem, StickyBar } from '@/features/filmAcademy/components';
import { useAuthStore } from '@/store/authStore';
import { HomeMenuButton } from '@/components/HomeMenu';

// The hub's academy photo. Reused rather than added per area: the storefront ships
// no new assets (per-area imagery comes from the admin read when it exists).
const HERO_URI = 'https://res.cloudinary.com/paymax/image/upload/v1792924527/Royal_Purple_Film_Academy_Hero_Banner_eahntm.png';

const TABS = ['Overview', 'Curriculum', 'Instructor'] as const;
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

function TabBody({ tab, batch, area, offer }: {
  tab: Tab;
  batch: FilmAcademyBatch | undefined;
  area: FilmAcademyInterestArea | undefined;
  offer: PublicDirectOffer | undefined;
}) {
  if (tab === 'Curriculum') {
    const formats = area?.pricing_options ?? [];
    return (
      <View style={styles.tabBody}>
        <Text style={styles.section}>Schedule</Text>
        <RowItem label="Training schedule" value={batch?.training_schedule || 'Set by the academy'} />
        {!!batch?.duration_weeks && (
          <RowItem label="Duration" value={`${batch.duration_weeks} weeks`} />
        )}
        {offer && <RowItem label="Enrolment window" value={windowLabel(offer)} />}
        {formats.length > 0 && (
          <>
            <Text style={styles.section}>Training formats</Text>
            {formats.map((option) => (
              <RowItem key={option.key} label={option.label} value={option.note || 'Available'} />
            ))}
          </>
        )}
      </View>
    );
  }

  if (tab === 'Instructor') {
    const line = batch?.description || area?.description;
    return (
      <View style={styles.tabBody}>
        {line
          ? <Text style={styles.para}>{line}</Text>
          : <Text style={styles.muted}>Faculty details are supplied by the academy.</Text>}
      </View>
    );
  }

  return (
    <View style={styles.tabBody}>
      {!!area?.description && <Text style={styles.para}>{area.description}</Text>}
      {!!batch && (
        <>
          <Text style={styles.section}>This cohort</Text>
          <RowItem
            label="Starts"
            value={formatDate(batch.start_date) || 'Date to be announced'}
          />
          {!!batch.training_schedule && (
            <RowItem label="Mode" value={batch.training_schedule} />
          )}
          {offer?.instalments && (
            <RowItem
              label="Instalments"
              value={`${offer.instalments.count} ${offer.instalments.frequency} payments`}
            />
          )}
        </>
      )}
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
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack('/film-academy')} hitSlop={12} style={styles.back} accessibilityRole="button" accessibilityLabel="Back to academy">
          <ChevronLeft size={24} color={Colors.onSurface} />
        </Pressable>
        <Text style={styles.headerTitle} numberOfLines={1}>{title}</Text>
        <HomeMenuButton />
      </View>
      {children}
    </SafeAreaView>
  );

  if (error && !data) {
    return shell(
      <View style={styles.state}>
        <Text style={styles.stateText}>Could not load this cohort.</Text>
        <Pressable onPress={() => refetch()} style={styles.retry} accessibilityRole="button">
          <Text style={styles.retryText}>Try again</Text>
        </Pressable>
      </View>,
    );
  }

  if (!data || isLoading) {
    return shell(
      <View style={styles.state}>
        <ActivityIndicator color={AcademyColors.primary} />
        <Text style={styles.stateText}>Loading cohort…</Text>
      </View>,
    );
  }

  // Nothing this page can honestly describe: the area is gone, the batch was
  // retired, or the link points at an offer that closed. Say so and give the way
  // back — never an empty shell with an inert button.
  if (!listed && !offer) {
    return shell(
      <View style={styles.emptyWrap}>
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
  const chips: Array<{ key: string; label: string }> = [];
  const start = formatDate(batch?.start_date);
  if (start) chips.push({ key: 'dates', label: `Starts ${start}` });
  if (batch?.training_schedule) chips.push({ key: 'mode', label: batch.training_schedule });
  // The server's figure or no chip at all: a price is never guessed client-side.
  if (offer) chips.push({ key: 'price', label: `₦${formatNgn(offer.fullPayPriceNgn)}` });
  if (offer) chips.push({ key: 'seats', label: seatsLabel(offer.seatsLeft) });

  return shell(
    <>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollBody}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refreshAll} tintColor={AcademyColors.primary} />}
      >
        <View style={styles.hero}>
          <Image source={{ uri: HERO_URI }} style={styles.heroImage} resizeMode="cover" accessibilityLabel={title} />
        </View>

        <View style={styles.headBlock}>
          <Text style={styles.title}>{title}</Text>
          {!!batch?.batch_name && <Text style={styles.subtitle}>{batch.batch_name}</Text>}
        </View>

        {chips.length > 0 && (
          <View style={styles.chips}>
            {chips.map((chip) => (
              <Chip key={chip.key} label={chip.label} tone={chip.key === 'price' ? 'solid' : 'default'} />
            ))}
          </View>
        )}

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

        <View style={styles.card}>
          <View style={styles.tabBar} accessibilityRole="tabbar">
            {TABS.map((name) => (
              <Pressable
                key={name}
                onPress={() => setTab(name)}
                accessibilityRole="tab"
                accessibilityState={{ selected: tab === name }}
                style={[styles.tab, tab === name && styles.tabOn]}
              >
                <Text style={[styles.tabText, tab === name && styles.tabTextOn]}>{name}</Text>
              </Pressable>
            ))}
          </View>
          <TabBody tab={tab} batch={batch} area={area} offer={offer} />
        </View>

        {/* What the enrolment binds: the offer's own seat verdict, never a cached
            count from the browse screen the learner arrived from. */}
        {offer && (
          <Text style={styles.finePrint}>
            Seats left are checked again when you pay. Tuition is ₦{formatNgn(offer.fullPayPriceNgn)}
            {offer.instalments ? `, or in ${offer.instalments.count} ${offer.instalments.frequency} payments.` : '.'}
          </Text>
        )}
      </ScrollView>

      <StickyBar>
        {/* The enrol-path pair is exhaustive: either the settled verdict (live enrol or
            the sold-out statement) or the hold, and `holdEnrolCta` cannot be true for
            both buttons at once — one button leaves this bar, never zero or two. */}
        {!holdEnrolCta && !degraded && mode === 'enrol' && (
          <Button
            title="Enrol & pay"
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

const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: AcademyColors.cloud },
  header:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                 gap: Spacing.sm, paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.sm },
  back:        { width: 32, height: 32, justifyContent: 'center' },
  headerTitle: { ...Typography.headlineMd, color: AcademyColors.ink, fontSize: 18, lineHeight: 26,
                 letterSpacing: 18 * -0.02, flexShrink: 1 },
  scroll:      { flex: 1 },
  scrollBody:  { padding: Spacing.containerMargin, gap: Spacing.md, paddingBottom: Spacing.xl },
  hero:        { height: 170, borderRadius: Radius.xl, overflow: 'hidden', backgroundColor: AcademyColors.lavender },
  heroImage:   { width: '100%', height: '100%' },
  headBlock:   { gap: 4 },
  title:       { ...Typography.headlineMd, color: AcademyColors.ink },
  subtitle:    { ...Typography.bodyMd, color: AcademyColors.muted },
  chips:       { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  card:        { backgroundColor: '#FFFFFF', borderRadius: Radius.lg, paddingHorizontal: Spacing.md },
  tabBar:      { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: AcademyColors.lavender },
  tab:         { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center',
                 paddingVertical: Spacing.sm, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  tabOn:       { borderBottomColor: AcademyColors.primary },
  tabText:     { ...Typography.labelMd, color: AcademyColors.muted },
  tabTextOn:   { color: AcademyColors.primary },
  tabBody:     { paddingVertical: Spacing.md, gap: 2 },
  section:     { ...Typography.labelMd, color: AcademyColors.ink, marginTop: Spacing.sm },
  para:        { ...Typography.bodyMd, color: AcademyColors.ink },
  muted:       { ...Typography.bodyMd, color: AcademyColors.muted },
  finePrint:   { ...Typography.caption, color: AcademyColors.muted },
  emptyWrap:   { flex: 1, justifyContent: 'center', paddingHorizontal: Spacing.lg },
  state:       { alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xxl },
  stateText:   { ...Typography.bodyMd, color: AcademyColors.muted, textAlign: 'center' },
  retry:       { paddingHorizontal: Spacing.lg, paddingVertical: 8, borderRadius: Radius.md,
                 backgroundColor: AcademyColors.lavender },
  retryText:   { ...Typography.labelLg, color: AcademyColors.primary },
});
