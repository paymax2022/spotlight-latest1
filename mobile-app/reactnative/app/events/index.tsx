import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import Bell from 'lucide-react-native/icons/bell';
import Inbox from 'lucide-react-native/icons/inbox';
import LifeBuoy from 'lucide-react-native/icons/life-buoy';
import ReceiptText from 'lucide-react-native/icons/receipt-text';
import Search from 'lucide-react-native/icons/search';
import TicketIcon from 'lucide-react-native/icons/ticket';
import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { Colors, Radius, Spacing, Typography } from '@/constants/tokens';
import SearchBar from '@/components/SearchBar';
import StateView from '@/components/StateView';
import TextInputField from '@/components/TextInputField';
import { HomeMenuButton } from '@/components/HomeMenu';
import CategoryRail from '@/features/events/components/CategoryRail';
import DateStrip from '@/features/events/components/DateStrip';
import DiscoverySkeleton from '@/features/events/components/Skeleton';
import EventCard from '@/features/events/components/EventCard';
import EventHero from '@/features/events/components/EventHero';
import EventRow from '@/features/events/components/EventRow';
import EventsTabBar from '@/features/events/components/EventsTabBar';
import OrganiserCta from '@/features/events/components/OrganiserCta';
import QuickChipRail from '@/features/events/components/QuickChipRail';
import Section from '@/features/events/components/Section';
import { useEvents } from '@/features/events/hooks';
import { API_BASE, EVENTS_COMMERCE_ENABLED, EventColors } from '@/features/events/constants/events.constants';
import { EventsInk } from '@/features/events/design/tokens';
import { QUICK_FILTERS, stripSelectedKey, stripWindow, type QuickFilterId, type StripDay } from '@/features/events/design/discovery';
import type { EventQuery, EventSort } from '@/features/events/types';

/**
 * Events discovery, composed in the design kit's Signature layout (concept 04):
 * header → search → swipeable hero → quick-filter chips → category rail →
 * a horizontal card rail → a day strip → the result list → organiser CTA.
 *
 * The order is the kit's `home()` (app.js:144-151), and each block is a real
 * query control rather than decoration. Three kit affordances are deliberately
 * not here, because `GET /api/finance/events` cannot serve them:
 *
 * - "Nearby" / distance sort: `EventSummary` carries no coordinates.
 * - "Trending": there is no trend signal, so the rail is titled by the ordering
 *   actually applied (`SORTS` below) instead of promising popularity.
 * - "Free", "Campus", "Online": no price predicate and no such category server-side.
 *
 * The static Cloudinary banner this screen used to open with is gone: the hero now
 * shows the soonest actual events, and the artwork is the placeholder sprite
 * (see `assets/events/README.md`) until organiser banners exist on list rows.
 */

// Feature-sized tiles first, then a rail, then the remainder as rows. Splitting
// the same page three ways means no event is rendered twice on one screen.
const HERO_COUNT = 3;
const RAIL_COUNT = 4;

// Heading per server sort. The chip rail sets `sort`; this names the result rail
// after it, so a heading never claims a ranking the query did not ask for.
const RAIL_TITLE: Record<EventSort, string> = {
  date_asc:   'Coming up next',
  date_desc:  'Recently added',
  price_asc:  'Cheapest first',
  price_desc: 'Premium picks',
};

export default function EventsDiscovery() {
  const [text, setText] = useState('');
  const [debounced, setDebounced] = useState('');
  const [category, setCategory] = useState<string>('all');
  const [city, setCity] = useState('');
  // `sort`, `from` and `to` live together: a chip owns one of them and the day
  // strip owns the window, so both mutate the same object instead of racing.
  const [scope, setScope] = useState<EventQuery>({ sort: 'date_asc' });
  const [heroIndex, setHeroIndex] = useState(0);

  // One request per pause in typing, not per keystroke: the search is server-side
  // over title + venue, so a request per character would queue a query each one.
  useEffect(() => {
    const t = setTimeout(() => setDebounced(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);

  const params = useMemo<EventQuery>(() => {
    const p: EventQuery = { ...scope };
    if (category !== 'all') p.category = category;
    if (debounced) p.q = debounced;
    // events.city exists only behind the commerce migration; sending the filter
    // any other way would look like a working chip that does nothing.
    if (EVENTS_COMMERCE_ENABLED && city.trim()) p.city = city.trim();
    return p;
  }, [scope, category, debounced, city]);

  const { data, isLoading, isError, refetch } = useEvents(params);
  const list = Array.isArray(data) ? data : [];

  const hero = list.slice(0, HERO_COUNT);
  const rail = list.slice(hero.length, hero.length + RAIL_COUNT);
  const rows = list.slice(hero.length + rail.length);
  const sort = scope.sort ?? 'date_asc';
  const filtering = !!(debounced || scope.from || scope.to || (EVENTS_COMMERCE_ENABLED && city.trim()) || category !== 'all');

  // Which days in the strip hold events is read off the rows the server returned,
  // never inferred — an unserved date would light a dot on a day with nothing.
  const busyKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const e of list) {
      const d = new Date(e.starts_at);
      if (!Number.isNaN(d.getTime())) keys.add(stripSelectedKey(d));
    }
    return Array.from(keys);
  }, [list]);

  const focus = scope.from ? new Date(scope.from) : new Date();
  const selectedKey = stripSelectedKey(Number.isNaN(focus.getTime()) ? new Date() : focus);

  const applyQuick = (id: QuickFilterId) => {
    const filter = QUICK_FILTERS.find((f) => f.id === id);
    if (filter) setScope((prev) => filter.apply(prev));
  };

  const pickDay = (day: StripDay) => setScope((prev) => ({ ...prev, ...stripWindow(day) }));

  const clearFilters = () => {
    setText(''); setDebounced(''); setCity(''); setCategory('all');
    setScope({ sort: 'date_asc' }); setHeroIndex(0);
  };

  const open = (id: string) => router.push(`/events/${id}`);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack('/')} hitSlop={10} style={styles.iconBtn} accessibilityLabel="Go back">
          <ArrowLeft size={22} color={Colors.onSurface} strokeWidth={2} />
        </Pressable>
        <View style={styles.headerTitleWrap}>
          <Text style={styles.eyebrow}>Spotlight</Text>
          <Text style={styles.headerTitle}>Events</Text>
        </View>
        <View style={styles.headerActions}>
          {EVENTS_COMMERCE_ENABLED ? (
            <Pressable onPress={() => router.push('/events/notifications')} hitSlop={10} style={styles.iconBtn} accessibilityLabel="Event inbox">
              <Bell size={22} color={Colors.onSurface} strokeWidth={2} />
            </Pressable>
          ) : null}
          <Pressable onPress={() => router.push('/events/my-tickets')} hitSlop={10} style={styles.iconBtn} accessibilityLabel="My tickets">
            <TicketIcon size={22} color={Colors.onSurface} strokeWidth={2} />
          </Pressable>
          <HomeMenuButton />
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <SearchBar placeholder="Search events, venues…" value={text} onChangeText={setText} />

        {EVENTS_COMMERCE_ENABLED ? (
          <View style={styles.cityWrap}>
            <TextInputField
              label="City"
              placeholder="Lagos, Abuja, Port Harcourt…"
              value={city}
              onChangeText={setCity}
              autoCapitalize="words"
              leftIcon={<Search size={16} color={EventColors.muted} />}
              returnKeyType="search"
            />
          </View>
        ) : null}

        {isLoading ? (
          <DiscoverySkeleton />
        ) : isError ? (
          <StateView kind="error" title="Couldn't load events" message="Please check your connection and try again." actionLabel="Retry" onAction={() => refetch()} />
        ) : list.length === 0 ? (
          <StateView
            kind="empty"
            title="No events found"
            message={filtering ? 'Nothing matches these filters. Try widening the date or clearing the city.' : 'Try a different category or search term.'}
            icon="Ticket"
            actionLabel={filtering ? 'Clear filters' : 'Browse all events'}
            onAction={clearFilters}
          />
        ) : (
          <>
            <View style={styles.bleed}>
              <EventHero events={hero} index={Math.min(heroIndex, hero.length - 1)} onIndex={setHeroIndex} onOpen={open} />
            </View>

            <View style={[styles.bleed, styles.railStack]}>
              <QuickChipRail query={scope} onApply={applyQuick} />
              <CategoryRail value={category} onSelect={setCategory} />
            </View>

            {rail.length ? (
              <>
                <Section title={RAIL_TITLE[sort]} />
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardRail} style={styles.bleed}>
                  {rail.map((e) => (
                    <View key={e.id} style={styles.cardSlot}>
                      <EventCard event={e} onPress={() => open(e.id)} />
                    </View>
                  ))}
                </ScrollView>
              </>
            ) : null}

            <Section title="Pick a day" actionLabel={scope.from ? 'Any date' : undefined} onAction={scope.from ? () => applyQuick('any') : undefined} />
            <View style={styles.bleed}>
              <DateStrip focus={Number.isNaN(focus.getTime()) ? new Date() : focus} onSelect={pickDay} busyKeys={busyKeys} />
            </View>

            {rows.length ? (
              <>
                <Section title="More events" />
                <View style={styles.rows}>
                  {rows.map((e) => <EventRow key={e.id} event={e} onPress={() => open(e.id)} />)}
                </View>
              </>
            ) : null}

            {EVENTS_COMMERCE_ENABLED ? (
              <View style={styles.ledgerRow}>
                <LedgerLink Icon={ReceiptText} label="My orders" href="/events/orders" />
                <LedgerLink Icon={Inbox} label="My refunds" href="/events/refunds" />
                <LedgerLink Icon={LifeBuoy} label="Support" href="/events/support" />
              </View>
            ) : null}

            <OrganiserCta />
          </>
        )}
        <View style={styles.tail} />
      </ScrollView>
      <EventsTabBar />
    </SafeAreaView>
  );
}

function LedgerLink({ Icon, label, href }: { Icon: typeof ReceiptText; label: string; href: typeof API_BASE extends string ? string : never }) {
  return (
    <Pressable onPress={() => router.push(href as never)} style={styles.ledgerBtn} accessibilityRole="link" accessibilityLabel={label}>
      <Icon size={16} color={EventColors.brand} strokeWidth={1.9} />
      <Text style={styles.ledgerText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: EventsInk.paper },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.sm, gap: Spacing.sm },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  iconBtn: { width: 40, height: 40, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.surfaceContainerLow },
  headerTitleWrap: { flex: 1 },
  // The kit's `.eyebrow` above a tight display title, and the app's own label scale
  // for it — this is the line that read "Paymax" until the brand consolidation.
  eyebrow: { ...Typography.labelSm, color: EventsInk.muted, textTransform: 'uppercase', letterSpacing: 1.6, fontWeight: '700' as const },
  headerTitle: { ...Typography.headlineMd, color: EventsInk.text },
  body: { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.sm },
  cityWrap: { marginTop: Spacing.sm },
  // The rails paint their own gutters, so they break out of the body padding and
  // back to the screen edge — that is what makes them read as full-bleed.
  bleed: { marginHorizontal: -Spacing.containerMargin },
  railStack: { marginTop: Spacing.md },
  cardSlot: { width: '65%', maxWidth: 290, marginRight: Spacing.md },
  cardRail: { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.xs },
  rows: { gap: Spacing.sm },
  ledgerRow: { flexDirection: 'row', gap: Spacing.md, marginTop: Spacing.xl },
  ledgerBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, paddingVertical: Spacing.sm, borderRadius: Radius.md, backgroundColor: Colors.surfaceContainerLow },
  ledgerText: { ...Typography.labelMd, color: EventColors.brand },
  tail: { height: Spacing.xxl },
});
