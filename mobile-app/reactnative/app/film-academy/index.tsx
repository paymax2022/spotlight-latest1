// tile must never hand the user to a browser. This calls the same
// /api/academy/* endpoints the web console uses — sharing an API is fine.
// Money note: academy amounts are NAIRA, not kobo — these tables predate the
// kobo convention used across finance. The per-training formats
// (academy_area_pricing_options: weekend / weekdays, each with and without
// boarding, plus a 30-day full-time boarding format) describe HOW you train.
// The programme tuition is flat — see ACADEMY_PAYMENTS — and registration is
// free. Direct enrolment now ships: where an offer is listed, the OFFER price on
// the page is what is payable in-app, and venue / bank-transfer settlement
// remains the offline route.

import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Clapperboard from 'lucide-react-native/icons/clapperboard';
import ClipboardList from 'lucide-react-native/icons/clipboard-list';
import FileText from 'lucide-react-native/icons/file-text';
import GraduationCap from 'lucide-react-native/icons/graduation-cap';
import React from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, Image } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useQuery } from '@tanstack/react-query';
import { AcademyColors, Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { getOverview } from '@/features/filmAcademy/api';
import { ACADEMY_PAYMENTS } from '@/features/filmAcademy/payments';
import { formatNgn, seatsLabel } from '@/features/filmAcademy/direct';
import { CohortCard, Notice, OfferBanner, Tile } from '@/features/filmAcademy/components';
import type { FilmAcademyInterestArea, FilmAcademyOverview } from '@/features/filmAcademy/types';
import { HomeMenuButton } from '@/components/HomeMenu';

export const FILM_ACADEMY_KEY = ['film-academy', 'overview'];

function formatDate(iso: string | null): string {
  if (!iso) return 'Date to be announced';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Date to be announced';
  return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' });
}

function TuitionStructureCard({ data }: { data: FilmAcademyOverview }) {
  const structure = data.pricingStructure;
  if (structure.length === 0) return null;
  // Deliberately no area list here: the craft grid below carries the labels,
  // and each cohort's trainings/formats are opened on the screen the card
  // lands on. A standalone catalogue outside the batches went stale whenever
  // a batch stopped offering one of these trainings.
  return (
    <View style={styles.card}>
      {data.deliverables.length > 0 && (
        <>
          <Text style={styles.trainingsTitle}>Your tuition includes</Text>
          {data.deliverables.map((d) => (
            <Text key={d} style={styles.trainingMeta}>• {d}</Text>
          ))}
        </>
      )}
      {data.feeExclusions.length > 0 && (
        <>
          <Text style={styles.trainingsTitle}>Fees exclude</Text>
          {data.feeExclusions.map((d) => (
            <Text key={d} style={styles.trainingMeta}>• {d}</Text>
          ))}
        </>
      )}
      <Text style={styles.feeNote}>
        Registration is free — you apply without paying. The standard programme tuition is ₦
        {ACADEMY_PAYMENTS.tuitionNgn.toLocaleString('en-NG')}, payable in instalments of ₦
        {ACADEMY_PAYMENTS.weeklyNgn.toLocaleString('en-NG')} weekly. Where a cohort below lists an
        enrol-now offer, the offer price shown there is what you pay in-app: open the offer, accept
        the terms, pick a payment plan and pay. You can still settle offline instead — weekly at the
        Film Academy venue, or by bank transfer to {ACADEMY_PAYMENTS.bankName} ({ACADEMY_PAYMENTS.accountNumber}).
      </Text>
    </View>
  );
}

export default function FilmAcademyScreen() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: FILM_ACADEMY_KEY,
    queryFn: getOverview,
  });

  const batches = data?.batches ?? [];
  const applied = new Set(data?.appliedBatchIds ?? []);
  const catalogue = data?.interestAreas ?? [];

  // A batch offers EXACTLY its linked trainings — an empty entry means it has
  // none set yet. Only a batchAreas map without this batch's key at all (an
  // older server) falls back to the full catalogue.
  const areasFor = (batchId: string): FilmAcademyInterestArea[] => {
    const offered = data?.batchAreas?.[batchId];
    return offered === undefined
      ? catalogue
      : catalogue.filter((area) => offered.includes(area.slug));
  };

  // Same overview payload feeds the storefront: getOverview normalises
  // `directOffers` to `[]`, so the list branches on the array, never on
  // `undefined`. `degraded` is only ever true when the server could not read
  // the offers at all — an empty list with the flag false means "nothing is
  // purchasable", which shows no strip rather than a paused one.
  const directOffers = data?.directOffers ?? [];
  const offersDegraded = data?.directOffersDegraded === true;
  const featuredOffer = directOffers[0] ?? null;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack('/')} hitSlop={12} style={styles.back}>
          <ChevronLeft size={24} color={Colors.onSurface} />
        </Pressable>
        <Text style={styles.headerTitle}>Film Academy</Text>
        <HomeMenuButton />
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.heroBanner}>
          <Image
            source={{ uri: 'https://res.cloudinary.com/paymax/image/upload/v1792924527/Royal_Purple_Film_Academy_Hero_Banner_eahntm.png' }}
            style={[StyleSheet.absoluteFill, { width: '100%', height: '100%' }]}
            resizeMode="cover"
            accessibilityLabel="Film Academy"
          />
        </View>

        {offersDegraded && (
          <Notice tone="warn" text="Live offer data is temporarily unavailable — enrolment is paused." />
        )}
        {featuredOffer && (
          <OfferBanner
            title={featuredOffer.areaLabel}
            body={`Enrol now · ₦${formatNgn(featuredOffer.fullPayPriceNgn)} · ${seatsLabel(featuredOffer.seatsLeft)}`}
            actionLabel="Enrol"
            onAction={() => router.push({ pathname: '/film-academy/offer/[batchId]/[areaSlug]', params: { batchId: featuredOffer.batchId, areaSlug: featuredOffer.areaSlug } })}
          />
        )}

        {isLoading && (
          <View style={styles.state}>
            <ActivityIndicator color={Colors.primary} />
            <Text style={styles.stateText}>Loading cohorts…</Text>
          </View>
        )}

        {!!error && !isLoading && (
          <View style={styles.state}>
            <Text style={styles.stateText}>Could not load cohorts.</Text>
            <Pressable onPress={() => refetch()} style={styles.retry}>
              <Text style={styles.retryText}>Try again</Text>
            </Pressable>
          </View>
        )}

        {!isLoading && !error && batches.length === 0 && (
          <View style={styles.state}>
            <Text style={styles.stateText}>
              No cohorts are open right now. Check back soon.
            </Text>
          </View>
        )}

        {/* Applicants land back here from the service tile, so the way into their
            own application has to be on this screen. Shown only once they have
            actually applied — an empty tracker is worse than no tracker. */}
        {applied.size > 0 && (
          <Pressable onPress={() => router.push('/film-academy/status')} style={styles.trackRow}>
            <View style={styles.trackIcon}>
              <FileText size={18} color={Colors.gold} />
            </View>
            <View style={styles.trackBody}>
              <Text style={styles.trackLabel}>My application</Text>
              <Text style={styles.trackMeta}>Track status, next steps and tuition</Text>
            </View>
            <ChevronRight size={18} color={Colors.onSurfaceVariant} />
          </Pressable>
        )}

        {/* Both open for anyone who has applied. Each screen resolves its own
            locked state from the server and explains what is still outstanding,
            which beats hiding the tile and leaving the learner guessing. */}
        {applied.size > 0 && (
          <>
            <Pressable onPress={() => router.push('/film-academy/learn')} style={styles.trackRow}>
              <View style={styles.trackIcon}>
                <GraduationCap size={18} color={Colors.gold} />
              </View>
              <View style={styles.trackBody}>
                <Text style={styles.trackLabel}>My course</Text>
                <Text style={styles.trackMeta}>Lessons, modules and your progress</Text>
              </View>
              <ChevronRight size={18} color={Colors.onSurfaceVariant} />
            </Pressable>

            <Pressable onPress={() => router.push('/film-academy/assignments')} style={styles.trackRow}>
              <View style={styles.trackIcon}>
                <ClipboardList size={18} color={Colors.gold} />
              </View>
              <View style={styles.trackBody}>
                <Text style={styles.trackLabel}>Assignments</Text>
                <Text style={styles.trackMeta}>Submit your work and see your grades</Text>
              </View>
              <ChevronRight size={18} color={Colors.onSurfaceVariant} />
            </Pressable>
          </>
        )}

        {/* The same formats describe every training — shown once, here, so the
            cohort cards below stay a short list, not a form. */}
        {!!data && !isLoading && !error && data.interestAreas.length > 0 && (
          <TuitionStructureCard data={data} />
        )}

        {batches.map((b) => {
          // One card per cohort, built on the batch row's own copy. Seats are
          // shown ONLY when the server lists a direct offer for the batch —
          // application-mode cohorts have no seat count to promise, so the
          // prop is omitted rather than guessed. The card lands on the cohort
          // detail (which owns the enrol/apply/classroom decision) when an
          // offer exists, on the learner's classroom when they already
          // applied, and on the apply form otherwise.
          const bAreas = areasFor(b.id);
          const batchOffer = directOffers.find((o) => o.batchId === b.id);
          const isApplied = applied.has(b.id);
          const meta: string[] = [`Starts ${formatDate(b.start_date)}`];
          if (b.duration_weeks) {
            meta.push(`${b.duration_weeks} weeks${b.training_schedule ? ` · ${b.training_schedule}` : ''}`);
          }
          if (bAreas.length === 0) {
            meta.push('This cohort has no trainings configured yet — applications are closed until the academy team sets them. Check back soon.');
          }
          if (isApplied) meta.push('Applied');
          return (
            <CohortCard
              key={b.id}
              title={b.batch_name}
              meta={meta}
              priceNgn={b.training_fee_ngn}
              seatsLeft={batchOffer?.seatsLeft}
              onPress={() => {
                if (batchOffer) {
                  router.push({ pathname: '/film-academy/offer/[batchId]/[areaSlug]', params: { batchId: batchOffer.batchId, areaSlug: batchOffer.areaSlug } });
                } else if (isApplied) {
                  router.push('/film-academy/learn');
                } else {
                  router.push({ pathname: '/film-academy/apply', params: { batchId: b.id } });
                }
              }}
            />
          );
        })}

        {/* Craft grid: the admin-owned areas with their existing labels. A tile
            deep-links into that area's open direct offer when the server lists
            one; with no offer it stays a label, never a dead button. */}
        {catalogue.length > 0 && (
          <View style={styles.craftGrid}>
            {catalogue.map((area) => {
              const areaOffer = directOffers.find((o) => o.areaSlug === area.slug);
              const well = (
                <>
                  <Tile icon={<Clapperboard size={20} color={AcademyColors.primary} />} />
                  <Text style={styles.craftLabel} numberOfLines={2}>{area.label}</Text>
                </>
              );
              return areaOffer ? (
                <Pressable
                  key={area.slug}
                  accessibilityRole="button"
                  onPress={() => router.push({ pathname: '/film-academy/offer/[batchId]/[areaSlug]', params: { batchId: areaOffer.batchId, areaSlug: areaOffer.areaSlug } })}
                  style={styles.craftCell}
                >
                  {well}
                </Pressable>
              ) : (
                <View key={area.slug} style={styles.craftCell}>{well}</View>
              );
            })}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: Colors.background },
  header:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                 paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.sm },
  back:        { width: 32, height: 32, justifyContent: 'center' },
  headerTitle: { ...Typography.headlineMd, color: Colors.onSurface },
  scroll:      { padding: Spacing.containerMargin, paddingBottom: Spacing.xl * 2, gap: Spacing.md },
  // D4: the hero sits on the solid deep-violet panel (gradient-free) while the
  // academy photo loads over it — the panel itself is the brand surface.
  heroBanner:  { aspectRatio: 2, borderRadius: Radius.lg, overflow: 'hidden', marginBottom: Spacing.md,
                 backgroundColor: AcademyColors.deep },
  trackRow:    { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
                 backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.lg },
  trackIcon:   { width: 32, height: 32, borderRadius: Radius.sm, alignItems: 'center',
                 justifyContent: 'center', backgroundColor: Colors.iconBgGold },
  trackBody:   { flex: 1, gap: 2 },
  trackLabel:  { ...Typography.labelLg, color: Colors.onSurface },
  trackMeta:   { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  card:        { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.lg, gap: Spacing.xs },
  // Craft grid — the prototype's two-up tiles: a Tile well carrying the icon,
  // the area's own label beside it.
  craftGrid:   { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  craftCell:   { width: '48%', flexDirection: 'row', alignItems: 'center', gap: 10,
                 backgroundColor: '#FFFFFF', borderRadius: Radius.md, padding: Spacing.sm },
  craftLabel:  { ...Typography.labelMd, color: AcademyColors.ink, flexShrink: 1 },
  trainingsTitle: { ...Typography.labelMd, color: Colors.onSurfaceVariant, marginTop: Spacing.sm },
  trainingMeta: { ...Typography.caption, color: Colors.onSurfaceVariant },
  feeNote:     { ...Typography.caption, color: Colors.onSurfaceVariant },
  state:       { alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xl },
  stateText:   { ...Typography.bodyMd, color: Colors.onSurfaceVariant, textAlign: 'center' },
  retry:       { paddingHorizontal: Spacing.lg, paddingVertical: 8, borderRadius: Radius.md,
                 backgroundColor: Colors.surfaceContainerHigh },
  retryText:   { ...Typography.labelLg, color: Colors.onSurface },
});
