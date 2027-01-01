import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Typography, Spacing, Colors, Radius, shadow1, brandFont } from '@/constants/tokens';
import { EventsInk, EventRadius } from '../design/tokens';
import { formatNaira, EVENT_STATE_BADGE } from '../constants/events.constants';
import { dateParts, shortDate } from '../design/discovery';
import EventArt from './EventArt';
import type { EventSummary } from '../types';

/**
 * The kit's `card()`: a 148px photo cover with a white date box in the top-left
 * corner, then title / date-line / venue / price stacked under it. It is the
 * horizontal-rail card — wide, snap-aligned, made for swiping past — as opposed to
 * `EventRow`, which is the vertical list.
 *
 * The corner opposite the date box carries the event's real state badge (live,
 * cancelled, sold out) rather than the kit's like-heart: `EventSummary` carries
 * `state` and `sold_out` but no like state, and a row that reads as cancelled has
 * to say so.
 *
 * `datebox` shows the month and day the server sorted on, so the two never
 * disagree about which date the card is standing for.
 */
interface Props {
  event: EventSummary;
  onPress: () => void;
  /** Real organiser art. Discovery rows have none, so the sprite stands in. */
  bannerUrl?: string | null;
}

const COVER_HEIGHT = 148;

export default function EventCard({ event, onPress, bannerUrl }: Props) {
  const meta = EVENT_STATE_BADGE[event.state] ?? EVENT_STATE_BADGE.APPROVED;
  const parts = dateParts(event.starts_at);
  const price = event.min_price_kobo ?? 0;
  const label = `${event.title}, ${shortDate(event.starts_at)}, ${event.venue || 'venue to be confirmed'}, ${price === 0 ? 'free entry' : `from ${formatNaira(price)}`}${event.sold_out ? ', sold out' : ''}`;

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <EventArt
        eventId={event.id}
        category={event.category}
        bannerUrl={bannerUrl}
        style={styles.cover}
        minSide={COVER_HEIGHT}
        accessibilityLabel={event.title}
      >
        {parts.valid ? (
          <View style={styles.datebox}>
            <Text style={styles.dateboxMonth}>{parts.month}</Text>
            <Text style={styles.dateboxDay}>{parts.day}</Text>
          </View>
        ) : null}
        <View style={[styles.badge, { backgroundColor: meta.bg }]}>
          <Text style={[styles.badgeText, { color: meta.color }]} numberOfLines={1}>
            {event.sold_out ? 'Sold out' : meta.label}
          </Text>
        </View>
      </EventArt>

      <View style={styles.body}>
        <Text style={styles.title} numberOfLines={2}>{event.title}</Text>
        <Text style={styles.line} numberOfLines={1}>{parts.valid ? `${parts.weekday} ${parts.day} ${parts.month} · ${parts.time}` : 'Date to be confirmed'}</Text>
        <Text style={styles.venue} numberOfLines={1}>{event.venue || event.city || 'Venue to be confirmed'}</Text>
        <Text style={styles.price}>{price === 0 ? 'Free entry' : `From ${formatNaira(price)}`}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: EventsInk.paper, borderRadius: EventRadius.cover, ...shadow1 },
  pressed: { opacity: 0.92 },
  cover: { height: COVER_HEIGHT, borderTopLeftRadius: EventRadius.cover, borderTopRightRadius: EventRadius.cover, backgroundColor: EventsInk.surfaceRaised },
  // The kit's `.datebox`: a white chip punched over the art, month in the accent,
  // day in ink at display weight.
  datebox: {
    position: 'absolute', top: 11, left: 11, width: 43, minHeight: 48,
    borderRadius: Radius.md, backgroundColor: Colors.surfaceContainerLowest,
    alignItems: 'center', justifyContent: 'center', paddingVertical: 3,
  },
  dateboxMonth: { fontFamily: brandFont('700'), fontSize: 10, letterSpacing: 0.4, textTransform: 'uppercase', color: EventsInk.accent },
  dateboxDay: { fontFamily: brandFont('700'), fontSize: 18, lineHeight: 22, color: EventsInk.text },
  badge: {
    position: 'absolute', top: 11, right: 11, maxWidth: '46%',
    paddingHorizontal: 9, paddingVertical: 5, borderRadius: Radius.full,
  },
  badgeText: { ...Typography.labelSm, fontWeight: '700' as const },
  body: { padding: Spacing.md, paddingTop: 10, gap: 2 },
  title: { ...Typography.titleMd, color: EventsInk.text },
  line: { ...Typography.bodySm, color: EventsInk.muted },
  venue: { ...Typography.bodySm, color: EventsInk.muted },
  price: { ...Typography.labelLg, color: EventsInk.accent, marginTop: 4 },
});
