import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import ArrowRight from 'lucide-react-native/icons/arrow-right';
import Bike from 'lucide-react-native/icons/bike';
import ChefHat from 'lucide-react-native/icons/chef-hat';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Clock from 'lucide-react-native/icons/clock';
import Heart from 'lucide-react-native/icons/heart';
import ReceiptText from 'lucide-react-native/icons/receipt-text';
import ShoppingCart from 'lucide-react-native/icons/shopping-cart';
import Star from 'lucide-react-native/icons/star';
import Store from 'lucide-react-native/icons/store';
import Wallet from 'lucide-react-native/icons/wallet';
import X from 'lucide-react-native/icons/x';
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable, Platform, StyleProp, ViewStyle, Image } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { LinearGradient } from 'expo-linear-gradient';
import SearchBar from '@/components/SearchBar';
import StateView from '@/components/StateView';
import { Colors } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { shadow1, shadow2, shadow3 } from '@/constants/tokens';
import {
  useRestaurantSearch,
  useFeaturedRestaurants,
  useNearbyRestaurants,
  useToggleRestaurantLike,
  useTaxonomy,
} from '@/features/food/hooks';
import { useDebouncedValue } from '@/features/food/useDebouncedValue';
import { useDeviceCoords } from '@/features/food/useDeviceCoords';
import { useCartStore, cartItemCount } from '@/features/food/cartStore';
import { formatNairaWhole } from '@/features/food/utils';
import { effectiveTaxonomyIds, showLegacyCuisineRow } from '@/features/food/taxonomyIds';
import { DynamicIcon, TaxonomyFilters } from '@/features/food/components';
import type { Restaurant } from '@/features/food/types';
import { HomeMenuButton } from '@/components/HomeMenu';
import { RemoteBanner } from '@/features/media/banners';
import { useProviderCapabilities } from '@/features/providerPortal/useProviderCapabilities';
import { portalRoute } from '@/features/providerPortal/portals';

/** Price-range filter chips (server-side `min_order_kobo` bound). */
const PRICE_FILTERS = [
  { key: 'any', label: 'Any price', min: undefined, max: undefined },
  { key: 'low', label: 'Under ₦2,000', min: undefined, max: 200000 },
  { key: 'mid', label: '₦2,000 – ₦4,000', min: 200000, max: 400000 },
  { key: 'high', label: 'Over ₦4,000', min: 400000, max: undefined },
] as const;
type PriceFilterKey = (typeof PRICE_FILTERS)[number]['key'];

const CUISINE_FILTERS = [
  { key: 'all', label: 'All', icon: 'LayoutGrid' },
  { key: 'local', label: 'Local', icon: 'Soup' },
  { key: 'fast', label: 'Fast Food', icon: 'Zap' },
  { key: 'chinese', label: 'Chinese', icon: 'UtensilsCrossed' },
  { key: 'grills', label: 'Grills', icon: 'Flame' },
  { key: 'healthy', label: 'Healthy', icon: 'Leaf' },
] as const;
type Cuisine = (typeof CUISINE_FILTERS)[number]['key'];

/**
 * Only some outlets have an uploaded storefront banner (merchant set-up is
 * optional), and the ones that do send a signed banner_url — that image wins and
 * the card shows the restaurant as it actually looks. This palette is the
 * fallback for an outlet with no banner or logo: each gets a deterministic
 * gradient (same card always gets the same one, no flicker on reload) so the
 * list still has the visual variety a photo grid would. A stable string hash,
 * not Math.random — id order must not affect the pick.
 */
const COVER_GRADIENTS: [string, string][] = [
  ['#F97316', '#C2410C'], // tomato
  ['#DB2777', '#831843'], // wine
  ['#65A30D', '#14532D'], // herb
  ['#FBBF24', '#B45309'], // golden
  ['#14B8A6', '#134E4A'], // ocean
  ['#EF4444', '#7F1D1D'], // deep red
];
function coverGradient(id: string): [string, string] {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return COVER_GRADIENTS[h % COVER_GRADIENTS.length];
}

/**
 * Browse views reachable from the "Browse" tiles on /services/food, passed in as
 * ?view=. Each one re-orders or narrows the same restaurant list — they are not
 * separate screens, so the cuisine chips and search keep working on top of them.
 *
 * Each view is expressed as SERVER query params. They used to be applied to an
 * in-memory copy of the whole list, which stopped being possible once the list
 * was paged: sorting or filtering only the rows already downloaded would have
 * shown a "Popular" tab of whichever 20 restaurants happened to load first.
 */
const BROWSE_VIEWS = {
  nearby:  { label: 'Nearby',  icon: 'MapPin', params: { sort: 'eta' } },
  popular: { label: 'Popular', icon: 'Flame',  params: { sort: 'rating' } },
  offers:  { label: 'Offers',  icon: 'Tag',    params: { promo: true } },
  liked:   { label: 'Most Liked', icon: 'Heart', params: { sort: 'likes' } },
} as const;
type BrowseView = keyof typeof BROWSE_VIEWS;

function asBrowseView(v: unknown): BrowseView | null {
  return typeof v === 'string' && v in BROWSE_VIEWS ? (v as BrowseView) : null;
}

function RestaurantCard({
  item,
  onPress,
  onToggleLike,
  style,
}: {
  item: Restaurant;
  onPress: () => void;
  /** Omitted → no heart button (kept optional so other callers of this card are unaffected). */
  onToggleLike?: (item: Restaurant) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const [coverStart, coverEnd] = coverGradient(item.id);
  // The owner's own storefront picture wins over the derived cuisine gradient.
  // Wide cover → prefer the banner; fall back to the square logo, then the icon.
  const coverUrl = item.bannerUrl || item.logoUrl || null;
  return (
    <Pressable
      onPress={onPress}
      disabled={!item.isOpen}
      style={({ pressed }) => [rc.card, shadow2, pressed && { opacity: 0.9, transform: [{ scale: 0.99 }] }, !item.isOpen && { opacity: 0.7 }, style]}
      accessibilityRole="button"
    >
      <View style={rc.cover}>
        <LinearGradient colors={[coverStart, coverEnd]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
        {coverUrl ? (
          <Image
            source={{ uri: coverUrl }}
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
            accessibilityIgnoresInvertColors
          />
        ) : (
          <View style={rc.coverIconRing}>
            <DynamicIcon name={item.icon} color={Colors.white} size={30} strokeWidth={1.6} />
          </View>
        )}

        <View style={rc.ratingBadge}>
          <Star size={11} color={Colors.gold} fill={Colors.gold} strokeWidth={0} />
          <Text style={rc.ratingText}>{item.rating.toFixed(1)}</Text>
        </View>

        {item.promo ? (
          <View style={rc.promoRibbon}>
            <Text style={rc.promoText} numberOfLines={1}>{item.promo}</Text>
          </View>
        ) : null}

        {onToggleLike ? (
          // already renders as a real HTML <button> on web (its own
          // <button> — that combination is what OpportunityCard.tsx's
          // heartBtn also avoids, for the same reason.
          <Pressable
            hitSlop={8}
            onPress={(e) => { e.stopPropagation?.(); onToggleLike(item); }}
            style={rc.likeButton}
            accessibilityLabel={item.liked ? `Unlike ${item.name}` : `Like ${item.name}`}
          >
            <Heart
              size={16}
              color={item.liked ? '#EF4444' : Colors.white}
              fill={item.liked ? '#EF4444' : 'transparent'}
              strokeWidth={2}
            />
          </Pressable>
        ) : null}

        {!item.isOpen ? (
          <View style={rc.closedScrim}>
            <Text style={rc.closedLabel}>Closed</Text>
          </View>
        ) : null}
      </View>

      <View style={rc.body}>
        <View style={rc.nameRow}>
          <Text style={rc.name} numberOfLines={1}>{item.name}</Text>
          <ChevronRight size={16} color={Colors.outline} strokeWidth={2.2} />
        </View>

        <View style={rc.tagRow}>
          {item.tags.slice(0, 3).map((t) => (
            <View key={t} style={rc.tagChip}>
              <Text style={rc.tagText}>{t}</Text>
            </View>
          ))}
        </View>

        <View style={rc.metaRow}>
          <View style={rc.metaItem}>
            <Clock size={13} color={Colors.onSurfaceVariant} strokeWidth={2} />
            <Text style={rc.metaText}>{item.etaLabel}</Text>
          </View>
          <View style={rc.metaDivider} />
          <View style={rc.metaItem}>
            <Wallet size={13} color={Colors.onSurfaceVariant} strokeWidth={2} />
            <Text style={rc.metaText}>Min {formatNairaWhole(item.minOrderKobo)}</Text>
          </View>
          <View style={rc.metaDivider} />
          <View style={rc.metaItem}>
            <Heart
              size={13}
              color={item.liked ? '#EF4444' : Colors.onSurfaceVariant}
              fill={item.liked ? '#EF4444' : 'transparent'}
              strokeWidth={2}
            />
            <Text style={rc.metaText}>{item.likeCount.toLocaleString('en-NG')}</Text>
          </View>
        </View>
      </View>
    </Pressable>
  );
}

const CARD_RADIUS = Radius.xl;
const rc = StyleSheet.create({
  card: {
    backgroundColor: Colors.surfaceContainerLowest,
    borderRadius: CARD_RADIUS,
    overflow: 'hidden',
    marginBottom: Spacing.lg,
  },
  cover: { height: 108, justifyContent: 'center', alignItems: 'center' },
  coverIconRing: {
    width: 60, height: 60, borderRadius: Radius.full,
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.35)',
    alignItems: 'center', justifyContent: 'center',
  },
  ratingBadge: {
    position: 'absolute', top: Spacing.sm, right: Spacing.sm,
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: 'rgba(255,255,255,0.95)',
    borderRadius: Radius.full, paddingHorizontal: Spacing.sm, paddingVertical: 4,
  },
  ratingText: { ...Typography.labelSm, color: Colors.onSurface },
  promoRibbon: {
    position: 'absolute', top: Spacing.sm, left: Spacing.sm, maxWidth: '60%',
    backgroundColor: Colors.onSurface, borderRadius: Radius.full,
    paddingHorizontal: Spacing.sm, paddingVertical: 4,
  },
  promoText: { ...Typography.labelSm, color: Colors.white },
  likeButton: {
    position: 'absolute', bottom: Spacing.sm, right: Spacing.sm,
    width: 32, height: 32, borderRadius: 16,
    backgroundColor: 'rgba(11,28,48,0.5)',
    alignItems: 'center', justifyContent: 'center',
  },
  closedScrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(11,28,48,0.55)',
    alignItems: 'center', justifyContent: 'center',
  },
  closedLabel: { ...Typography.labelLg, color: Colors.white },
  body: { padding: Spacing.md, gap: Spacing.xs },
  nameRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm },
  name: { ...Typography.titleMd, color: Colors.onSurface, flex: 1 },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tagChip: { backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.full, paddingHorizontal: Spacing.sm, paddingVertical: 3 },
  tagText: { ...Typography.caption, color: Colors.onSurfaceVariant },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: 2 },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  metaDivider: { width: 1, height: 12, backgroundColor: Colors.outlineVariant },
  metaText: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
});

/** Curated horizontal row (Featured / Near By) — reuses RestaurantCard at a fixed width. */
function RestaurantRow({
  title,
  icon,
  items,
  isLoading,
  onToggleLike,
}: {
  title: string;
  icon: string;
  items: Restaurant[];
  isLoading: boolean;
  onToggleLike: (item: Restaurant) => void;
}) {
  if (!isLoading && items.length === 0) return null;
  return (
    <View style={s.rowSection}>
      <View style={s.rowHeader}>
        <DynamicIcon name={icon} color="#EF4444" size={16} strokeWidth={2.2} />
        <Text style={s.rowTitle}>{title}</Text>
      </View>
      {isLoading ? (
        <View style={s.rowLoading}>
          <StateView kind="loading" message={`Loading ${title.toLowerCase()}…`} />
        </View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rowContent}>
          {items.map((item) => (
            <RestaurantCard
              key={item.id}
              item={item}
              onPress={() => router.push(`/food/restaurant/${item.id}`)}
              onToggleLike={onToggleLike}
              style={rowCardStyle}
            />
          ))}
        </ScrollView>
      )}
    </View>
  );
}
const rowCardStyle: StyleProp<ViewStyle> = { width: 250, marginRight: Spacing.md, marginBottom: 0 };

export default function FoodDiscoveryScreen() {
  const params = useLocalSearchParams<{ view?: string }>();
  const [cuisine, setCuisine] = useState<Cuisine>('all');
  const [search, setSearch] = useState('');
  const [view, setView] = useState<BrowseView | null>(() => asBrowseView(params.view));
  const [priceFilter, setPriceFilter] = useState<PriceFilterKey>('any');
  // Taxonomy is optional: null (flag off / call failed) hides the rows and
  // leaves the discovery query untouched.
  const taxonomy = useTaxonomy();
  // Both seller doors below route by account state, not by a fixed path: an
  // approved owner opens the console, everyone else opens the create-store
  // funnel (/food/restaurant/manage). Pushing the console for a stranger used
  // to render the guard's "approved providers" screen — the funnel trap
  // 1f36fd1f7 removed for the manage link itself. The caps query is the same
  // one ProviderRouteGuard already keeps warm, so this adds no request.
  const { data: providerCaps } = useProviderCapabilities();
  const sellHref = portalRoute('restaurant', !!providerCaps?.some((c) => c.type === 'restaurant' && c.approved));
  const [cuisineIds, setCuisineIds] = useState<string[]>([]);
  const [categoryIds, setCategoryIds] = useState<string[]>([]);
  const taxonomyData = taxonomy.data ?? null;
  // Only ids the visible taxonomy offers reach the query; a vanished taxonomy
  // or stale id means "All". When taxonomy is present its cuisine row replaces
  // the legacy free-text one, so the legacy selection is ignored while hidden.
  const effCuisineIds = effectiveTaxonomyIds(cuisineIds, taxonomyData, 'cuisines');
  const effCategoryIds = effectiveTaxonomyIds(categoryIds, taxonomyData, 'categories');
  const legacyRowVisible = showLegacyCuisineRow(taxonomyData);
  const legacyCuisine: Cuisine = legacyRowVisible ? cuisine : 'all';
  const cartPackages = useCartStore((s) => s.packages);
  const cartCount = cartItemCount(cartPackages);

  const toggleLike = useToggleRestaurantLike();
  const handleToggleLike = useCallback(
    (item: Restaurant) => toggleLike.mutate({ id: item.id, liked: !item.liked }),
    [toggleLike],
  );

  // Expo Router can hand this screen a new ?view= without remounting it (e.g.
  // navigating Browse → Nearby, back, then Browse → Offers), so mirror the param
  // instead of only seeding state on mount.
  useEffect(() => {
    setView(asBrowseView(params.view));
  }, [params.view]);

  const viewMeta = view ? BROWSE_VIEWS[view] : null;
  const debouncedSearch = useDebouncedValue(search);

  // "Nearby" wants a real proximity sort, which needs the device's own
  // coordinates. Request them the moment the view is entered rather than
  // eagerly on every screen load — most visits never touch this tile, and
  // asking only when it's actually wanted keeps the permission prompt tied to
  // something the user just did. Until coords resolve (or if the device/user
  // declines), the query below falls back to the same kitchen-speed proxy
  // "Nearby" already used — never a broken or empty view.
  const deviceCoords = useDeviceCoords();
  useEffect(() => {
    if (view === 'nearby' && !deviceCoords.coords && deviceCoords.available) {
      void deviceCoords.request();
    }
    // retrigger this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const nearbyParams =
    view === 'nearby' && deviceCoords.coords
      ? { sort: 'distance' as const, nearLat: deviceCoords.coords.lat, nearLng: deviceCoords.coords.lng }
      : viewMeta?.params;

  const priceRange = PRICE_FILTERS.find((f) => f.key === priceFilter) ?? PRICE_FILTERS[0];

  // Every filter is a SERVER param. `restaurants` below is the pages loaded so
  // "20 open" while 2,016 match would be worse than saying nothing.
  const {
    items: restaurants,
    total,
    isLoading,
    isError,
    error,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useRestaurantSearch({
    q: debouncedSearch,
    cuisine: legacyCuisine === 'all' ? '' : legacyCuisine,
    minPriceKobo: priceRange.min,
    maxPriceKobo: priceRange.max,
    cuisineIds: effCuisineIds,
    categoryIds: effCategoryIds,
    ...(nearbyParams ?? {}),
  });

  // Featured/Near By are curated rows shown only on the plain browse screen —
  // once the caller is searching or has picked a Browse-view tab, the filtered
  // list below already answers "what am I looking for", and stacking two more
  // rows above it would just be noise repeating the same restaurants.
  const showCuratedRows = !debouncedSearch && !viewMeta;
  const featured = useFeaturedRestaurants();
  const nearby = useNearbyRestaurants(deviceCoords.coords);

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      <View style={s.topBar}>
        <Pressable onPress={() => goBack('/')} style={s.iconButton} accessibilityRole="button" accessibilityLabel="Go back">
          <ArrowLeft size={22} color={Colors.primary} strokeWidth={2.2} />
        </Pressable>
        <Text style={s.topTitle}>Food & Delivery</Text>
        <View style={s.topActions}>
          {/* The owner console lives at /food/restaurant/*; sellHref opens it for
              an approved owner and the create-store funnel for everyone else. */}
          <Pressable
            style={s.iconButton}
            onPress={() => router.push(sellHref)}
            accessibilityRole="button"
            accessibilityLabel="Restaurant owner dashboard"
          >
            <Store size={21} color={Colors.primary} strokeWidth={2} />
          </Pressable>
          <Pressable
            style={s.iconButton}
            onPress={() => router.push('/food/orders')}
            accessibilityRole="button"
            accessibilityLabel="My orders"
          >
            <ReceiptText size={21} color={Colors.primary} strokeWidth={2} />
          </Pressable>
          <HomeMenuButton />
        </View>
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.content}>
        <RemoteBanner slug="food-hero" priority style={s.heroBanner} />

        <View style={s.searchFloat}>
          <SearchBar value={search} onChangeText={setSearch} placeholder="Search restaurant or dish…" />
        </View>

        {/* Becoming a seller had exactly one door: the unlabelled store glyph in
            the top bar, which nobody looking to sell food would think to press.
            What was missing was a way to find out it exists — say it in words,
            above the fold. It opens sellHref, not the console root: a stranger
            with no restaurant record must reach the create-store funnel, which
            is how they earn the capability in the first place.
            Below the search rather than above it: the search floats UP over the
            hero (searchFloat's negative margin), so anything between the two
            breaks that overlap. */}
        <Pressable
          onPress={() => router.push(sellHref)}
          style={({ pressed }) => [s.sellRow, pressed && { opacity: 0.9 }]}
          accessibilityRole="button"
          accessibilityLabel="Sell food on Spotlight — set up your restaurant"
        >
          <View style={s.sellIcon}>
            <ChefHat size={20} color={Colors.primary} strokeWidth={2} />
          </View>
          <View style={s.sellText}>
            <Text style={s.sellTitle}>Sell food on Spotlight</Text>
            <Text style={s.sellSub}>Set up your restaurant, add your menu, start taking orders.</Text>
          </View>
          <ChevronRight size={18} color={Colors.onSurfaceVariant} strokeWidth={2} />
        </Pressable>

        {/* FOOD-UAT-A-012: riders are onboarded in Mobility; give Food users a door. */}
        <Pressable
          onPress={() => router.push('/mobility/driver/onboarding')}
          style={({ pressed }) => [s.sellRow, pressed && { opacity: 0.9 }]}
          accessibilityRole="button"
          accessibilityLabel="Deliver food — apply to ride"
        >
          <View style={s.sellIcon}>
            <Bike size={20} color={Colors.primary} strokeWidth={2} />
          </View>
          <View style={s.sellText}>
            <Text style={s.sellTitle}>Deliver food — apply to ride</Text>
            <Text style={s.sellSub}>Become a Spotlight rider and earn on every delivery.</Text>
          </View>
          <ChevronRight size={18} color={Colors.onSurfaceVariant} strokeWidth={2} />
        </Pressable>

        {showCuratedRows ? (
          <>
            <RestaurantRow
              title="Featured restaurants"
              icon="Sparkles"
              items={featured.items}
              isLoading={featured.isLoading}
              onToggleLike={handleToggleLike}
            />
            <RestaurantRow
              title="Near By"
              icon="MapPin"
              items={nearby.items}
              isLoading={nearby.isLoading}
              onToggleLike={handleToggleLike}
            />
          </>
        ) : null}

        {/* Active browse view (arrived via ?view=), clearable back to the full list */}
        {viewMeta ? (
          <View style={s.viewPillRow}>
            <Pressable
              onPress={() => setView(null)}
              style={({ pressed }) => [s.viewPill, pressed && { opacity: 0.85 }]}
              accessibilityRole="button"
              accessibilityLabel={`Clear ${viewMeta.label} filter`}
            >
              <DynamicIcon name={viewMeta.icon} color={Colors.white} size={14} />
              <Text style={s.viewPillLabel}>{viewMeta.label}</Text>
              <X size={14} color={Colors.white} strokeWidth={2.4} />
            </Pressable>
          </View>
        ) : null}

        <TaxonomyFilters
          taxonomy={taxonomyData}
          cuisineIds={effCuisineIds}
          categoryIds={effCategoryIds}
          onChange={(n) => {
            setCuisineIds(n.cuisineIds);
            setCategoryIds(n.categoryIds);
          }}
        />

        {legacyRowVisible ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.chips} contentContainerStyle={s.chipsContent}>
          {CUISINE_FILTERS.map((f) => {
            const active = cuisine === f.key;
            return (
              <Pressable
                key={f.key}
                onPress={() => setCuisine(f.key)}
                style={({ pressed }) => [s.chip, active && s.chipActive, active && shadow1, pressed && { opacity: 0.9 }]}
              >
                <DynamicIcon name={f.icon} color={active ? Colors.white : Colors.onSurfaceVariant} size={15} strokeWidth={2} />
                <Text style={[s.chipLabel, active && s.chipLabelActive]}>{f.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
        ) : null}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.chips} contentContainerStyle={s.chipsContent}>
          {PRICE_FILTERS.map((f) => {
            const active = priceFilter === f.key;
            return (
              <Pressable
                key={f.key}
                onPress={() => setPriceFilter(f.key)}
                style={({ pressed }) => [s.chip, active && s.chipActive, active && shadow1, pressed && { opacity: 0.9 }]}
                accessibilityRole="button"
                accessibilityLabel={`Filter by price: ${f.label}`}
              >
                <Wallet size={13} color={active ? Colors.white : Colors.onSurfaceVariant} strokeWidth={2} />
                <Text style={[s.chipLabel, active && s.chipLabelActive]}>{f.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <View style={s.sectionHeader}>
          <Text style={s.sectionTitle}>
            {viewMeta
              ? viewMeta.label
              : legacyCuisine === 'all'
                ? 'All Restaurants'
                : CUISINE_FILTERS.find((f) => f.key === legacyCuisine)?.label}
          </Text>
          {!isLoading && !isError ? (
            <View style={s.sectionMetaBadge}>
              <Text style={s.sectionMeta}>
                {restaurants.length < total ? `${restaurants.length} of ${total.toLocaleString('en-NG')}` : `${total.toLocaleString('en-NG')} open`}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={s.list}>
          {isLoading ? (
            <StateView kind="loading" message="Finding restaurants near you…" />
          ) : isError ? (
            <StateView
              kind="error"
              title="Couldn't load restaurants"
              message={
                ((error as { status?: number; response?: { status?: number } } | null)?.response?.status ??
                  (error as { status?: number } | null)?.status ??
                  0) >= 500
                  ? "Food & Delivery is temporarily unavailable on our side. Please try again in a moment."
                  : 'Check your connection and try again.'
              }
              actionLabel="Retry"
              onAction={() => refetch()}
            />
          ) : restaurants.length === 0 ? (
            <StateView
              kind="empty"
              icon="SearchX"
              title="No restaurants found"
              message={
                debouncedSearch
                  ? `Nothing matches "${debouncedSearch}".`
                  : view === 'offers'
                    ? 'No restaurants are running offers right now.'
                    : 'Try a different cuisine filter.'
              }
              actionLabel={viewMeta ? `Show all restaurants` : undefined}
              onAction={viewMeta ? () => setView(null) : undefined}
            />
          ) : (
            <>
              {restaurants.map((item) => (
                <RestaurantCard
                  key={item.id}
                  item={item}
                  onPress={() => router.push(`/food/restaurant/${item.id}`)}
                  onToggleLike={handleToggleLike}
                />
              ))}
              {hasNextPage ? (
                <Pressable
                  onPress={() => fetchNextPage()}
                  disabled={isFetchingNextPage}
                  style={({ pressed }) => [s.loadMore, pressed && { opacity: 0.85 }, isFetchingNextPage && { opacity: 0.6 }]}
                  accessibilityRole="button"
                  accessibilityLabel="Load more restaurants"
                >
                  <Text style={s.loadMoreLabel}>
                    {isFetchingNextPage ? 'Loading…' : `Load more (${(total - restaurants.length).toLocaleString('en-NG')} left)`}
                  </Text>
                  {!isFetchingNextPage && <ChevronDown size={16} color={Colors.white} strokeWidth={2.4} />}
                </Pressable>
              ) : (
                <Text style={s.listEnd}>That's all {total.toLocaleString('en-NG')} of them.</Text>
              )}
            </>
          )}
        </View>
      </ScrollView>

      {/* Cart bar */}
      {cartCount > 0 ? (
        <Pressable onPress={() => router.push('/food/checkout')} accessibilityRole="button">
          <LinearGradient colors={['#FB923C', '#EF4444']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={[s.cartBar, shadow3]}>
            <View style={s.cartIconBadge}>
              <ShoppingCart size={16} color={Colors.white} strokeWidth={2.2} />
            </View>
            <Text style={s.cartText}>{cartCount} item{cartCount > 1 ? 's' : ''} in cart</Text>
            <View style={s.cartCtaPill}>
              <Text style={s.cartCta}>Checkout</Text>
              <ArrowRight size={14} color="#EF4444" strokeWidth={2.4} />
            </View>
          </LinearGradient>
        </Pressable>
      ) : null}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  topBar: {
    height: 64,
    paddingHorizontal: Spacing.containerMargin,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(248,249,255,0.92)',
    borderBottomWidth: 1,
    borderBottomColor: Colors.surfaceContainerHigh,
  },
  iconButton: { width: 40, height: 40, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.surfaceContainerLow },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  topTitle: { ...Typography.titleLg, color: Colors.primary },
  content: { paddingTop: 0, paddingBottom: Platform.OS === 'ios' ? 140 : 120 },
  hero: {
    minHeight: 200,
    borderBottomLeftRadius: Radius.xxl,
    borderBottomRightRadius: Radius.xxl,
    padding: Spacing.cardPadding,
    paddingTop: Spacing.lg,
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  heroWatermark: { position: 'absolute', right: -24, top: -20 },
  heroEyebrow: {
    flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,255,255,0.18)', borderRadius: Radius.full,
    paddingHorizontal: Spacing.sm, paddingVertical: 4,
  },
  heroEyebrowText: { ...Typography.labelSm, color: Colors.white },
  heroTitle: { ...Typography.headlineLg, color: Colors.white, marginTop: Spacing.sm },
  heroSubtitle: { ...Typography.bodySm, color: 'rgba(255,255,255,0.88)', marginTop: Spacing.sm, marginBottom: Spacing.lg, maxWidth: '85%' },
  heroBanner: { marginHorizontal: Spacing.containerMargin, marginTop: Spacing.sm },
  searchFloat: { marginTop: Spacing.md, marginBottom: Spacing.xs, zIndex: 2 },
  sellRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    marginHorizontal: Spacing.containerMargin,
    marginTop: Spacing.sm,
    marginBottom: Spacing.xs,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: Colors.surfaceContainerHigh,
  },
  sellIcon: { width: 40, height: 40, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.surfaceContainerLow },
  sellText: { flex: 1, gap: 2 },
  sellTitle: { ...Typography.labelLg, color: Colors.onSurface },
  sellSub: { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  rowSection: { marginTop: Spacing.lg },
  rowHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: Spacing.containerMargin, marginBottom: Spacing.sm },
  rowTitle: { ...Typography.titleMd, color: Colors.onSurface },
  rowLoading: { paddingHorizontal: Spacing.containerMargin },
  rowContent: { paddingHorizontal: Spacing.containerMargin },
  viewPillRow: { flexDirection: 'row', paddingHorizontal: Spacing.containerMargin, marginTop: Spacing.sm },
  viewPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#EF4444',
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.xs,
  },
  viewPillLabel: { ...Typography.labelMd, color: Colors.white },
  chips: { flexGrow: 0, marginTop: Spacing.md },
  chipsContent: { paddingHorizontal: Spacing.containerMargin, gap: Spacing.sm },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm,
    borderRadius: Radius.full, backgroundColor: Colors.surfaceContainerLow,
    borderWidth: 1, borderColor: Colors.outlineVariant,
  },
  chipActive: { backgroundColor: '#EF4444', borderColor: '#EF4444' },
  chipLabel: { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  chipLabelActive: { color: Colors.white },
  sectionHeader: { paddingHorizontal: Spacing.containerMargin, marginTop: Spacing.lg, marginBottom: Spacing.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionTitle: { ...Typography.titleLg, color: Colors.onSurface },
  sectionMetaBadge: { backgroundColor: Colors.iconBgOrange, borderRadius: Radius.full, paddingHorizontal: Spacing.sm, paddingVertical: 4 },
  sectionMeta: { ...Typography.labelSm, color: '#C2410C' },
  list: { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.sm, minHeight: 200 },
  loadMore: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: '#EF4444',
    marginBottom: Spacing.md,
  },
  loadMoreLabel: { ...Typography.labelMd, color: Colors.white },
  listEnd: { ...Typography.labelSm, color: Colors.onSurfaceVariant, textAlign: 'center', paddingVertical: Spacing.md },
  cartBar: {
    position: 'absolute',
    left: Spacing.containerMargin,
    right: Spacing.containerMargin,
    bottom: Platform.OS === 'ios' ? 32 : 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.sm,
  },
  cartIconBadge: {
    width: 32, height: 32, borderRadius: Radius.full,
    backgroundColor: 'rgba(255,255,255,0.22)', alignItems: 'center', justifyContent: 'center',
  },
  cartText: { ...Typography.labelMd, color: Colors.white, flex: 1 },
  cartCtaPill: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: Colors.white, borderRadius: Radius.full,
    paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm,
  },
  cartCta: { ...Typography.labelMd, color: '#EF4444' },
});
