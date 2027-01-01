import CalendarDays from 'lucide-react-native/icons/calendar-days';
import Heart from 'lucide-react-native/icons/heart';
import MapPin from 'lucide-react-native/icons/map-pin';
import Sparkles from 'lucide-react-native/icons/sparkles';
import Ticket from 'lucide-react-native/icons/ticket';
import React from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, Dimensions, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Typography, Spacing, Colors, Radius, brandFont } from '@/constants/tokens';
import { EventsInk, EventRadius, EventType } from '../design/tokens';
import { formatNaira, EVENT_STATE_BADGE } from '../constants/events.constants';
import { dateParts } from '../design/discovery';
import EventArt from './EventArt';
import type { EventSummary } from '../types';

/**
 * The kit's `hero()` + `.dots` — a full-bleed, swipeable feature above the fold,
 * which is the single biggest thing the design changes about this screen: the feed
 * used to open with a static Cloudinary banner that described nothing.
 *
 * Two of the kit's hero elements are deliberately absent:
 *
 * - "Spotlight Exclusive" is replaced by the event's real state ("On sale", "Live
 *   now", "Sold out"). The app has no exclusivity or curation field, and a badge
 *   that claims one would be a promise the data cannot keep.
 * - The verified-organiser tick is dropped outright. `docs/qa/events-uat-299`
 *   records it as unbuilt (EVTA-D009: no organiser profile/compliance entity), and
 *   no `verified` field exists on `Event`, the contract or the admin types.
 *
 * The heart only renders when the caller says like state is available: liking is
 * behind `FEATURE_EVENTS_SOCIAL`, `EventSummary` carries no `liked`/`like_count`,
 * and `useLikeEvent` reads them off the detail query — so a heart on a row would be
 * a button with no state to show.
 */
interface LikeState {
  available: boolean;
  liked: boolean;
  count: number;
  pending: boolean;
  onToggle: () => void;
}

interface Props {
  events: EventSummary[];
  index: number;
  onIndex: (i: number) => void;
  onOpen: (id: string) => void;
  like?: LikeState;
}

const PAGE_GAP = Spacing.containerMargin;

function heroHeight(): number {
  const vh = Dimensions.get('window').height;
  return Math.round(Math.min(365, Math.max(290, vh * 0.37)));
}

export default function EventHero({ events, index, onIndex, onOpen, like }: Props) {
  const { width } = useWindowDimensions();
  const pageWidth = Math.max(1, width - PAGE_GAP * 2);
  const height = heroHeight();
  if (!events.length) return null;

  return (
    <View style={styles.wrap}>
      <ScrollView
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.pages}
        onMomentumScrollEnd={(e) => {
          const i = Math.round(e.nativeEvent.contentOffset.x / (pageWidth + 10));
          if (i !== index && i >= 0 && i < events.length) onIndex(i);
        }}
        scrollEventThrottle={16}
      >
        {events.map((e, i) => (
          <Page key={e.id} event={e} width={pageWidth} height={height} onOpen={onOpen} like={like && i === index ? like : undefined} showArt={Math.abs(i - index) <= 1} />
        ))}
      </ScrollView>

      {events.length > 1 ? (
        <View style={styles.dots} accessibilityRole="tablist">
          {events.map((e, i) => (
            <Pressable
              key={e.id}
              onPress={() => onIndex(i)}
              hitSlop={10}
              accessibilityRole="tab"
              accessibilityState={{ selected: i === index }}
              accessibilityLabel={`Show ${e.title}`}
              style={[styles.dot, i === index && styles.dotOn]}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Page({ event, width, height, onOpen, like, showArt }: { event: EventSummary; width: number; height: number; onOpen: (id: string) => void; like?: LikeState; showArt: boolean }) {
  const parts = dateParts(event.starts_at);
  const badge = EVENT_STATE_BADGE[event.state] ?? EVENT_STATE_BADGE.APPROVED;
  const price = event.min_price_kobo ?? 0;
  const soldOut = event.sold_out;

  return (
    <View style={[styles.page, { width, height }]}>
      {showArt ? (
        <EventArt eventId={event.id} category={event.category} style={StyleSheet.absoluteFill} minSide={height} />
      ) : null}
      <LinearGradient colors={[Colors.scrimTop, Colors.transparent, Colors.scrimBottom]} locations={[0, 0.34, 1]} style={StyleSheet.absoluteFill} />

      <View style={styles.topRow}>
        <View style={styles.badge}>
          <Sparkles size={15} color={Colors.onPrimary} strokeWidth={1.9} />
          <Text style={styles.badgeText} numberOfLines={1}>{soldOut ? 'Sold out' : badge.label}</Text>
        </View>
        {like?.available ? (
          <Pressable
            onPress={like.onToggle}
            disabled={like.pending}
            hitSlop={6}
            style={[styles.fav, like.pending && styles.favPending]}
            accessibilityRole="button"
            accessibilityState={{ selected: like.liked, disabled: like.pending }}
            accessibilityLabel={like.liked ? `Remove ${event.title} from your likes` : `Like ${event.title}`}
          >
            <Heart size={20} color={like.liked ? Colors.onPrimaryContainer : Colors.onPrimary} fill={like.liked ? Colors.onPrimaryContainer : 'transparent'} strokeWidth={1.9} />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.body}>
        <Pressable onPress={() => onOpen(event.id)} style={styles.headlineBtn} accessibilityRole="button" accessibilityLabel={`Open ${event.title}`}>
          <Text style={styles.headline} numberOfLines={3}>{event.title}</Text>
        </Pressable>
        <View style={styles.metaRow}>
          <CalendarDays size={16} color={Colors.inverseOnSurface} strokeWidth={1.85} />
          <Text style={styles.meta}>{parts.valid ? `${parts.weekday} ${parts.day} ${parts.month} · ${parts.time} WAT` : 'Date to be confirmed'}</Text>
        </View>
        <View style={styles.metaRow}>
          <MapPin size={16} color={Colors.inverseOnSurface} strokeWidth={1.85} />
          <Text style={styles.meta} numberOfLines={1}>{[event.venue, event.city].filter(Boolean).join(', ') || 'Venue to be confirmed'}</Text>
        </View>
        <View style={styles.buyRow}>
          <Text style={styles.price}>{price === 0 ? 'Free entry' : `From ${formatNaira(price)}`}</Text>
          <Pressable
            onPress={() => onOpen(event.id)}
            disabled={soldOut}
            style={({ pressed }) => [styles.cta, soldOut && styles.ctaDisabled, pressed && !soldOut && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={`Get tickets for ${event.title}`}
          >
            <Ticket size={18} color={EventsInk.onAccent} strokeWidth={1.9} />
            <Text style={styles.ctaText}>{soldOut ? 'Sold out' : 'Get tickets'}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: PAGE_GAP },
  pages: { gap: 10 },
  page: { borderRadius: EventRadius.hero, overflow: 'hidden', backgroundColor: EventsInk.scrim, justifyContent: 'space-between' },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 10, paddingHorizontal: 12 },
  badge: {
    flexDirection: 'row', alignItems: 'center', gap: 4, maxHeight: 30,
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: Radius.full,
    backgroundColor: Colors.scrimMid,
  },
  badgeText: { ...Typography.labelSm, color: Colors.onPrimary, letterSpacing: 0.05 },
  fav: { width: 38, height: 38, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.scrimMid },
  favPending: { opacity: 0.6 },
  body: { padding: 18, paddingTop: 0 },
  headlineBtn: { alignSelf: 'flex-start' },
  headline: { ...EventType.heroTitle, color: Colors.onPrimary, marginBottom: 10 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 5 },
  meta: { ...Typography.bodySm, color: Colors.inverseOnSurface, flexShrink: 1 },
  buyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14, gap: Spacing.md },
  price: { fontFamily: brandFont('700'), fontSize: 16, color: Colors.onPrimary, flexShrink: 1 },
  cta: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 46, paddingHorizontal: 17, borderRadius: Radius.md, backgroundColor: EventsInk.accent },
  ctaDisabled: { backgroundColor: Colors.gradientMuted[0] },
  ctaText: { fontFamily: brandFont('700'), fontSize: 15, letterSpacing: -0.15, color: EventsInk.onAccent },
  pressed: { opacity: 0.88 },
  dots: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', height: 31, gap: 5 },
  dot: { width: 6, height: 6, borderRadius: 6, backgroundColor: Colors.outlineVariant },
  dotOn: { width: 21, backgroundColor: EventsInk.accent },
});
