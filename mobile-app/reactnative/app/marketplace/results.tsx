// Scan + filter a candidate set fast. List/grid toggle, inline facet bar (price,
// condition, verified-only, escrow-only), "Trusted first" default sort, map
// suggests loosening the tightest filter rather than dead-ending.
import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import Bell from 'lucide-react-native/icons/bell';
import Check from 'lucide-react-native/icons/check';
import LayoutGrid from 'lucide-react-native/icons/layout-grid';
import ListIcon from 'lucide-react-native/icons/list';
import MapIcon from 'lucide-react-native/icons/map';
import SlidersHorizontal from 'lucide-react-native/icons/sliders-horizontal';
import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable, FlatList, ScrollView } from 'react-native';
import { alertAsync } from '@/lib/confirm';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import StateView from '@/components/StateView';
import { useDeviceCoords } from '@/features/location/useDeviceCoords';
import { MarketColors, formatNaira, conditionLabel } from '@/features/marketplace';
import { formatDistanceKm } from '@/features/marketplace/proximity';
import type { ListingSummary, SearchParams, SearchSort } from '@/features/marketplace';
import { useSearch, useCreateSavedSearch } from '@/features/marketplace/hooks';
import ListingCard from '@/features/marketplace/components/ListingCard';
import ProximityBar from '@/features/marketplace/components/ProximityBar';
import { GridSkeleton } from '@/features/marketplace/components/Skeletons';
import { HomeMenuButton } from '@/components/HomeMenu';

const SORTS: { value: SearchSort; label: string }[] = [
  { value: 'trusted_first', label: 'Trusted first' },
  // Distance is only a sort once there is a position to measure from, so the
  // chip appears with the fix rather than promising an order it cannot give.
  { value: 'nearby', label: 'Nearest first' },
  { value: 'newest', label: 'Newest' },
  { value: 'price_asc', label: 'Price ↑' },
  { value: 'price_desc', label: 'Price ↓' },
];

type FacetToggle = 'escrowEligibleOnly' | 'verifiedSellerOnly' | 'deliveryAvailable';

/** `Used · 3.6 km away · Lekki`. The distance piece only exists when there is a
 *  measured one, so locationless rows keep their old shape. */
function rowMeta(item: ListingSummary): string {
  const distance = formatDistanceKm(item.distanceKm);
  return [conditionLabel(item.condition), distance && `${distance} away`, item.state]
    .filter(Boolean)
    .join(' · ');
}

export default function MarketplaceResults() {
  const raw = useLocalSearchParams<{ q?: string; categoryId?: string; sort?: string }>();
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [sort, setSort] = useState<SearchSort>((raw.sort as SearchSort) || 'trusted_first');
  const [facets, setFacets] = useState<Record<FacetToggle, boolean>>({
    escrowEligibleOnly: false,
    verifiedSellerOnly: false,
    deliveryAvailable: false,
  });
  const loc = useDeviceCoords();
  // null until the buyer picks a chip. Turning location on is a request to see
  // distances, not to hide everything beyond 25 km — a search that empties itself
  // on opt-in reads as broken, so the radius stays opt-in on this screen.
  const [radiusKm, setRadiusKm] = useState<number | null>(null);

  // Leaving 'nearby' selected with no fix would keep sending a sort the backend
  // has nothing to apply, and the list would look sorted by nothing.
  useEffect(() => {
    if (!loc.coords && sort === 'nearby') setSort('trusted_first');
  }, [loc.coords, sort]);

  const params: SearchParams = useMemo(
    () => ({
      q: raw.q || undefined,
      categoryId: raw.categoryId || undefined,
      sort,
      lat: loc.coords?.lat,
      lng: loc.coords?.lng,
      radiusKm: loc.coords ? radiusKm ?? undefined : undefined,
      escrowEligibleOnly: facets.escrowEligibleOnly || undefined,
      verifiedSellerOnly: facets.verifiedSellerOnly || undefined,
      deliveryAvailable: facets.deliveryAvailable || undefined,
      limit: 30,
    }),
    [raw.q, raw.categoryId, sort, facets, loc.coords, radiusKm],
  );

  const search = useSearch(params);
  const saveSearch = useCreateSavedSearch();
  const results = search.data?.results ?? [];

  const toggle = (key: FacetToggle) => setFacets((f) => ({ ...f, [key]: !f[key] }));
  const anyFacetOn = Object.values(facets).some(Boolean);

  // A radius is a filter the buyer chose, so an empty page below it says which
  // lever to move — "try another search" is useless when the range was the whole
  // reason nothing came back. Without a chosen radius nothing was filtered away.
  const emptyMessage = loc.coords && radiusKm !== null
    ? `Nothing within ${radiusKm} km of you${anyFacetOn ? ' with these filters on' : ''}. Try a wider radius above.`
    : anyFacetOn
      ? 'Try removing a filter to widen your search.'
      : 'Try a different search or category.';

  const onSaveSearch = () => {
    if (saveSearch.isPending || saveSearch.isSuccess) return;
    saveSearch.mutate(
      { query: raw.q, filters: params as Record<string, unknown> },
      {
        onSuccess: () => alertAsync({ title: 'Search saved', message: "We'll alert you when new matches are listed. Manage alerts under Saved searches." }),
        onError: () => alertAsync({ title: "Couldn't save search", message: 'Check your connection and try again.' }),
      },
    );
  };

  const openMap = () => {
    const p = new URLSearchParams();
    if (raw.q) p.set('q', raw.q);
    if (raw.categoryId) p.set('categoryId', raw.categoryId);
    router.push(`/marketplace/map?${p.toString()}` as never);
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.topRow}>
        <Pressable onPress={() => goBack('/marketplace')} hitSlop={10} accessibilityLabel="Back"><ArrowLeft size={22} color={Colors.onSurface} /></Pressable>
        <Text style={styles.title} numberOfLines={1}>{raw.q ? `“${raw.q}”` : 'Results'}</Text>
        <View style={styles.topActions}>
          <Pressable onPress={onSaveSearch} hitSlop={8} accessibilityLabel="Save this search"><Bell size={20} color={saveSearch.isSuccess ? MarketColors.brand : Colors.onSurface} /></Pressable>
          <Pressable onPress={openMap} hitSlop={8} accessibilityLabel="Map view"><MapIcon size={20} color={Colors.onSurface} /></Pressable>
          <Pressable onPress={() => setView((v) => (v === 'grid' ? 'list' : 'grid'))} hitSlop={8} accessibilityLabel="Toggle list or grid">
            {view === 'grid' ? <ListIcon size={20} color={Colors.onSurface} /> : <LayoutGrid size={20} color={Colors.onSurface} />}
          </Pressable>
          <HomeMenuButton />
        </View>
      </View>

      <ProximityBar
        surface="results"
        coords={loc.coords}
        loading={loc.loading}
        error={loc.error}
        available={loc.available}
        onAsk={() => void loc.request().then((fix) => {
          // Asking for location on a results screen means "show me what's closest",
          // so the ordering follows the fix. Turning it off reverts (effect above).
          if (fix) setSort('nearby');
        })}
        onClear={loc.clear}
        radiusKm={radiusKm}
        onRadius={setRadiusKm}
        sortByDistance={sort === 'nearby'}
      />

      {/* Facet bar (inline, no full-screen modal for common facets) */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.facetBar}>
        <View style={styles.facetSortWrap}>
          <SlidersHorizontal size={14} color={MarketColors.muted} />
        </View>
        {(loc.coords ? SORTS : SORTS.filter((s) => s.value !== 'nearby')).map((s) => (
          <Pressable key={s.value} style={[styles.facet, sort === s.value && styles.facetActive]} onPress={() => setSort(s.value)}>
            <Text style={[styles.facetText, sort === s.value && styles.facetTextActive]}>{s.label}</Text>
          </Pressable>
        ))}
        <View style={styles.divider} />
        {([['escrowEligibleOnly', 'Escrow only'], ['verifiedSellerOnly', 'Verified'], ['deliveryAvailable', 'Delivery']] as [FacetToggle, string][]).map(([k, label]) => (
          <Pressable key={k} style={[styles.facet, facets[k] && styles.facetActive]} onPress={() => toggle(k)}>
            {facets[k] ? <Check size={12} color="#FFFFFF" /> : null}
            <Text style={[styles.facetText, facets[k] && styles.facetTextActive]}>{label}</Text>
          </Pressable>
        ))}
      </ScrollView>

      {search.isLoading && !search.data ? (
        <GridSkeleton />
      ) : search.isError ? (
        <StateView kind="error" title="Couldn't load results" message="Check your connection and try again." actionLabel="Retry" onAction={() => search.refetch()} />
      ) : results.length === 0 ? (
        <StateView
          kind="empty"
          icon="SearchX"
          title="No matches"
          message={emptyMessage}
          actionLabel={anyFacetOn ? 'Clear filters' : undefined}
          onAction={anyFacetOn ? () => setFacets({ escrowEligibleOnly: false, verifiedSellerOnly: false, deliveryAvailable: false }) : undefined}
        />
      ) : view === 'grid' ? (
        <FlatList
          key="grid"
          data={results}
          keyExtractor={(l) => l.id}
          numColumns={2}
          columnWrapperStyle={styles.col}
          contentContainerStyle={styles.grid}
          renderItem={({ item }) => <ListingCard item={item} onPress={(id) => router.push(`/marketplace/listing/${id}?source=results` as never)} />}
        />
      ) : (
        <FlatList
          key="list"
          data={results}
          keyExtractor={(l) => l.id}
          contentContainerStyle={styles.list}
          renderItem={({ item }) => (
            <Pressable style={styles.listRow} onPress={() => router.push(`/marketplace/listing/${item.id}?source=results` as never)}>
              <View style={styles.listThumb} />
              <View style={styles.listBody}>
                <Text style={styles.listTitle} numberOfLines={2}>{item.title}</Text>
                <Text style={styles.listPrice}>{formatNaira(item.priceKobo)}</Text>
                <Text style={styles.listMeta}>{rowMeta(item)}</Text>
              </View>
            </Pressable>
          )}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.sm },
  title: { ...Typography.titleLg, color: Colors.onSurface, flex: 1 },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  facetBar: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.sm },
  facetSortWrap: { paddingRight: 2 },
  facet: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 7, borderRadius: Radius.full, backgroundColor: MarketColors.surfaceAlt },
  facetActive: { backgroundColor: MarketColors.brand },
  facetText: { ...Typography.labelSm, color: MarketColors.muted },
  facetTextActive: { color: '#FFFFFF', fontWeight: '700' },
  divider: { width: 1, height: 20, backgroundColor: MarketColors.border, marginHorizontal: 4 },
  grid: { paddingHorizontal: Spacing.containerMargin, gap: Spacing.sm, paddingBottom: Spacing.xxl },
  col: { gap: Spacing.sm },
  list: { paddingHorizontal: Spacing.containerMargin, gap: Spacing.sm, paddingBottom: Spacing.xxl },
  listRow: { flexDirection: 'row', gap: Spacing.sm, backgroundColor: MarketColors.surface, borderRadius: Radius.lg, padding: Spacing.sm },
  listThumb: { width: 84, height: 84, borderRadius: Radius.md, backgroundColor: MarketColors.surfaceAlt },
  listBody: { flex: 1, justifyContent: 'center' },
  listTitle: { ...Typography.labelLg, color: MarketColors.text },
  listPrice: { ...Typography.titleMd, color: MarketColors.brand, marginTop: 2 },
  listMeta: { ...Typography.labelSm, color: MarketColors.muted, marginTop: 2 },
});
