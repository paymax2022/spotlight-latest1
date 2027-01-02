// Film Academy storefront home — Signature Studio design (spec §6).
//
// Money note, unchanged: academy amounts are NAIRA, not kobo — these tables
// predate the kobo convention used across finance. The per-training formats
// (academy_area_pricing_options: weekend / weekdays, each with and without
// boarding, plus a 30-day full-time boarding format) describe HOW you train.
// The programme tuition is flat — see ACADEMY_PAYMENTS — and registration is
// free. Direct enrolment ships: where an offer is listed, the price on the
// cohort card is what is payable in-app, and venue / bank-transfer settlement
// remains the offline route.
//
// Design fidelity: every metric here comes from `studio.ts`, the transcription
// of the approved stylesheet. The hero carries the design's headline block and
// CTA over the film still, cohorts sit under their own section row with a
// "See all" into the browse screen, and the crafts are image tiles with the
// scrim label — not icon cells. Two deliberate additions over the prototype,
// because this app has real accounts and real money where the design had a
// demo: the featured-offer banner (spec §6) and one "My application" row for
// learners who have applied.

import React from 'react';
import { ScrollView, View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { getOverview } from '@/features/filmAcademy/api';
import { formatNgn, seatsLabel } from '@/features/filmAcademy/direct';
import { T, base } from '@/features/filmAcademy/studio';
import {
  Button, CohortCard, CraftTile, ListRow, Notice, OfferBanner, SectionRow, Spacer, StudioHeader, Photo,
} from '@/features/filmAcademy/components';
import type { FilmAcademyInterestArea } from '@/features/filmAcademy/types';

export const FILM_ACADEMY_KEY = ['film-academy', 'overview'];

/** Cohorts shown before "See all" takes over. The design previews one; two keeps
 *  a real catalogue visible without turning the home screen into the list. */
const HOME_COHORTS = 2;

function formatDate(iso: string | null): string {
  if (!iso) return 'Date to be announced';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Date to be announced';
  return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' });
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

  const openBrowse = () => router.push('/film-academy/browse');
  const openOffer = (batchId: string, areaSlug: string) =>
    router.push({ pathname: '/film-academy/offer/[batchId]/[areaSlug]', params: { batchId, areaSlug } });

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader onBell={() => router.push('/notifications')} />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Photo slot={0} style={base.hero}>
          <View style={base.heroCopy}>
            <Text style={base.heroTitle}>Make your{'\n'}first film</Text>
            <Text style={base.heroSub}>Hands-on training. Industry insight. Real production experience.</Text>
            <Button title="Explore cohorts" icon="arrow" onPress={openBrowse} style={styles.heroCta} />
          </View>
        </Photo>

        <View style={base.body}>
          {offersDegraded && (
            <>
              <Notice tone="warn" text="Live offer data is temporarily unavailable — enrolment is paused." />
              <Spacer h={16} />
            </>
          )}

          {featuredOffer && (
            <>
              <OfferBanner
                title={featuredOffer.areaLabel}
                body={`Enrol now · ₦${formatNgn(featuredOffer.fullPayPriceNgn)} · ${seatsLabel(featuredOffer.seatsLeft)}`}
                actionLabel="Enrol"
                onAction={() => openOffer(featuredOffer.batchId, featuredOffer.areaSlug)}
              />
              <Spacer h={20} />
            </>
          )}

          <SectionRow title="Upcoming cohorts" actionLabel="See all" onAction={openBrowse} />
          <Spacer h={12} />

          {isLoading && (
            <View style={styles.state}>
              <ActivityIndicator color={T.primary} />
              <Text style={base.muted}>Loading cohorts…</Text>
            </View>
          )}

          {!!error && !isLoading && (
            <View style={styles.state}>
              <Text style={styles.stateText}>Could not load cohorts.</Text>
              <Button title="Try again" variant="secondary" onPress={() => refetch()} style={styles.retry} />
            </View>
          )}

          {!isLoading && !error && batches.length === 0 && (
            <Notice text="No cohorts are open right now. Check back soon." />
          )}

          {batches.slice(0, HOME_COHORTS).map((b) => {
            // Built on the batch row's own copy. Seats appear ONLY when the server
            // lists a direct offer for the batch — application-mode cohorts have no
            // seat count to promise. The card lands on the cohort detail (which owns
            // the enrol/apply/classroom decision) when an offer exists, on the
            // learner's classroom when they already applied, on the apply form
            // otherwise.
            const bAreas = areasFor(b.id);
            const batchOffer = directOffers.find((o) => o.batchId === b.id);
            const isApplied = applied.has(b.id);
            const meta: string[] = [`Starts ${formatDate(b.start_date)}`];
            if (b.duration_weeks) {
              meta.push(`${b.duration_weeks} weeks${b.training_schedule ? ` · ${b.training_schedule}` : ''}`);
            }
            if (bAreas.length === 0) {
              meta.push('Trainings are being set for this cohort — applications open once the academy team has configured them.');
            }
            if (isApplied) meta.push('Applied');
            return (
              <View key={b.id} style={styles.cohort}>
                <CohortCard
                  title={b.batch_name}
                  meta={meta}
                  priceNgn={b.training_fee_ngn}
                  seatsLeft={batchOffer?.seatsLeft}
                  slot={batchOffer?.areaSlug ?? b.id}
                  actionLabel={batchOffer ? 'View offer' : 'View cohort'}
                  testID="film-academy-cohort"
                  onPress={() => {
                    if (batchOffer) openOffer(batchOffer.batchId, batchOffer.areaSlug);
                    else if (isApplied) router.push('/film-academy/learn');
                    else router.push({ pathname: '/film-academy/apply', params: { batchId: b.id } });
                  }}
                />
              </View>
            );
          })}

          <Spacer h={20} />
          <Text accessibilityRole="header" style={base.section}>Explore film crafts</Text>
          <Spacer h={12} />
          {catalogue.length > 0 ? (
            <View style={base.craftGrid}>
              {catalogue.map((area) => {
                // A tile deep-links into that area's open direct offer when the
                // server lists one; with no offer it goes to browse filtered to
                // the craft, never to a dead end.
                const areaOffer = directOffers.find((o) => o.areaSlug === area.slug);
                return (
                  <CraftTile
                    key={area.slug}
                    label={area.label}
                    slot={area.slug}
                    testID="film-academy-craft"
                    onPress={() => (areaOffer
                      ? openOffer(areaOffer.batchId, areaOffer.areaSlug)
                      : router.push({ pathname: '/film-academy/browse', params: { craft: area.slug } }))}
                  />
                );
              })}
            </View>
          ) : (
            <Notice text="The academy has not published its training list yet." />
          )}

          {/* Applicants land here from the service tile, so the way back into their
              own application belongs on this screen — and it is the one destination
              the module tab bar does not already carry. */}
          {applied.size > 0 && (
            <>
              <Spacer h={8} />
              <ListRow
                icon="certificate"
                title="My application"
                detail="Track status, next steps and tuition"
                onPress={() => router.push('/film-academy/status')}
              />
            </>
          )}

          <Spacer h={16} />
          <Notice text="Registration is free — you apply without paying. Where a cohort lists an enrol-now offer, the price on its card is what you pay in-app; weekly venue payments and bank transfer stay available offline." />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

/** Screen-only shapes. Anything the design has a value for lives in `base`. */
const styles = StyleSheet.create({
  scroll: { paddingBottom: 24 },
  heroCta: { alignSelf: 'flex-start' },
  cohort: { marginBottom: 12 },
  state: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 6 },
  stateText: { ...base.muted },
  retry: { alignSelf: 'flex-start' },
});
