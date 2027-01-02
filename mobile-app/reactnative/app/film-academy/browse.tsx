// Film Academy browse — the design's "Explore cohorts" screen (spec §6 rollout;
// the storefront had no catalogue list page, so "See all" and the craft tiles
// had nowhere to land). Structure, in the prototype's order: page title, one
// muted line, search field, horizontal craft filters, then cohort cards.
//
// Data is the same overview call the home screen caches, so opening browse is
// instant and never disagrees with the home preview.

import React, { useMemo, useState } from 'react';
import { ScrollView, View, Text, TextInput, Pressable, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { goBack } from '@/lib/navigation';
import { getOverview } from '@/features/filmAcademy/api';
import { formatNgn } from '@/features/filmAcademy/direct';
import { T, base } from '@/features/filmAcademy/studio';
import { CohortCard, Notice, Spacer, StudioHeader } from '@/features/filmAcademy/components';
import { Glyph } from '@/features/filmAcademy/icons';
import { FILM_ACADEMY_KEY } from './index';

function formatDate(iso: string | null | undefined): string {
  if (!iso) return 'Date to be announced';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Date to be announced';
  return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' });
}

export default function FilmAcademyBrowseScreen() {
  const params = useLocalSearchParams<{ craft?: string }>();
  const [query, setQuery] = useState('');
  const [craft, setCraft] = useState<string>(params.craft ?? 'All');

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: FILM_ACADEMY_KEY,
    queryFn: getOverview,
  });

  const batches = data?.batches ?? [];
  const catalogue = data?.interestAreas ?? [];
  const directOffers = data?.directOffers ?? [];
  const applied = new Set(data?.appliedBatchIds ?? []);

  // A batch "is" a craft when it links that area (or when the server predates
  // the link table and the batch therefore offers the whole catalogue).
  const offersCraft = (batchId: string, slug: string) => {
    const linked = data?.batchAreas?.[batchId];
    if (linked === undefined) return catalogue.some((a) => a.slug === slug);
    return linked.includes(slug);
  };

  const rows = useMemo(() => batches.filter((b) => {
    if (craft !== 'All' && !offersCraft(b.id, craft)) return false;
    if (!query.trim()) return true;
    const needle = query.trim().toLowerCase();
    const areaLabels = (data?.batchAreas?.[b.id] ?? catalogue.map((a) => a.slug))
      .map((slug) => catalogue.find((a) => a.slug === slug)?.label ?? slug)
      .join(' ');
    return (`${b.batch_name} ${areaLabels}`).toLowerCase().includes(needle);
  }), [batches, craft, query, data, catalogue]);

  const filters = ['All', ...catalogue.map((a) => a.slug)];
  const labelFor = (slug: string) => catalogue.find((a) => a.slug === slug)?.label ?? slug;

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title="Explore cohorts"
        onBack={() => goBack('/film-academy')}
        onBell={() => router.push('/notifications')}
      />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={base.body}>
          <Text accessibilityRole="header" style={base.title}>Find your next cohort</Text>
          <Text style={base.muted}>Learn by doing, with a scheduled class.</Text>
          <Spacer h={16} />

          <View style={base.search}>
            <Glyph name="search" size={19} color={T.muted} />
            <TextInput
              accessibilityLabel="Search cohorts"
              value={query}
              onChangeText={setQuery}
              placeholder="Search programmes"
              placeholderTextColor={T.muted}
              style={base.inputFlex}
            />
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
            {filters.map((slug) => {
              const on = craft === slug;
              return (
                <Pressable
                  key={slug}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  onPress={() => setCraft(slug)}
                  style={[base.filter, on && base.filterOn]}
                >
                  <Text style={[styles.filterText, on && styles.filterTextOn]}>{labelFor(slug)}</Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {isLoading && <Notice text="Loading cohorts…" />}
          {!!error && !isLoading && (
            <>
              <Notice tone="warn" text="Could not load cohorts." />
              <Spacer h={12} />
              <Pressable accessibilityRole="button" onPress={() => refetch()} hitSlop={10}>
                <Text style={base.link}>Try again</Text>
              </Pressable>
            </>
          )}

          {!isLoading && !error && rows.length === 0 && (
            <Notice text={batches.length === 0
              ? 'No cohorts are open right now. Check back soon.'
              : 'No matching cohorts. Try another search.'} />
          )}

          {rows.map((b) => {
            const batchOffer = directOffers.find((o) => o.batchId === b.id);
            const isApplied = applied.has(b.id);
            const meta = [`Starts ${formatDate(b.start_date)}`];
            if (b.duration_weeks) {
              meta.push(`${b.duration_weeks} weeks${b.training_schedule ? ` · ${b.training_schedule}` : ''}`);
            }
            return (
              <View key={b.id} style={styles.cohort}>
                <CohortCard
                  title={b.batch_name}
                  meta={meta}
                  priceNgn={batchOffer?.fullPayPriceNgn ?? b.training_fee_ngn}
                  seatsLeft={batchOffer?.seatsLeft}
                  slot={batchOffer?.areaSlug ?? b.id}
                  actionLabel={batchOffer ? 'View offer' : isApplied ? 'Open course' : 'View cohort'}
                  onPress={() => (batchOffer
                    ? router.push({ pathname: '/film-academy/offer/[batchId]/[areaSlug]', params: { batchId: batchOffer.batchId, areaSlug: batchOffer.areaSlug } })
                    : isApplied
                      ? router.push('/film-academy/learn')
                      : router.push({ pathname: '/film-academy/apply', params: { batchId: b.id } }))}
                />
              </View>
            );
          })}

          <Spacer h={8} />
          {!!data && directOffers.length > 0 && (
            <Notice text={`Prices shown are naira. ${directOffers.length} cohort${directOffers.length === 1 ? '' : 's'} currently open for direct enrolment — the cheapest listed starts at ₦${formatNgn(Math.min(...directOffers.map((o) => o.fullPayPriceNgn)))}.`} />
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingBottom: 24 },
  filterRow: { gap: 7, paddingVertical: 14 },
  filterText: { color: T.muted, fontSize: 12, fontWeight: '600' },
  filterTextOn: { color: T.pressed },
  cohort: { marginBottom: 12 },
});
