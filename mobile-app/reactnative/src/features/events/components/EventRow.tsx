import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Typography, Spacing } from '@/constants/tokens';
import { EventsInk, EventRadius, EventShadow } from '../design/tokens';
import { formatNaira } from '../constants/events.constants';
import { shortDate, dateParts } from '../design/discovery';
import EventArt from './EventArt';
import type { EventSummary } from '../types';

/**
 * The kit's `.item`: 82×88 thumb, three short lines, price. Used wherever the
 * feed is a vertical list (search results, day list, following, my tickets) as
 * opposed to the horizontal `.card` rail, because a rail is for browsing and a
 * list is for deciding.
 *
 * No `bannerUrl` is passed: `EventSummary` carries no image column at all (only
 * `Event` gained `banner_url`, behind the social migration), so every list row
 * shows the placeholder sheet by construction. Detail and pass screens, which read
 * `Event`, do pass it.
 */
interface Props {
  event: EventSummary;
  onPress: () => void;
  /** "600m away · 8:30pm"-style lead line; when absent the date leads. */
  lead?: string;
}

export default function EventRow({ event, onPress, lead }: Props) {
  const price = event.min_price_kobo ?? 0;
  const parts = dateParts(event.starts_at);
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.pressed]} accessibilityRole="button" accessibilityLabel={`${event.title}, ${shortDate(event.starts_at)}, ${price === 0 ? 'free' : formatNaira(price)}`}>
      <EventArt
        eventId={event.id}
        category={event.category}
        style={styles.thumb}
        overscan={1.11}
      />
      <View style={styles.info}>
        <Text style={styles.lead} numberOfLines={1}>{lead || `${parts.weekday} ${parts.day} ${parts.month} · ${parts.time}`}</Text>
        <Text style={styles.title} numberOfLines={2}>{event.title}</Text>
        <Text style={styles.venue} numberOfLines={1}>{event.venue || event.city || 'Venue TBC'}</Text>
        <Text style={styles.price}>{price === 0 ? 'Free' : formatNaira(price)}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 106, backgroundColor: EventsInk.paper, borderRadius: EventRadius.cover, padding: Spacing.sm, ...EventShadow.card },
  pressed: { opacity: 0.9 },
  thumb: { width: 82, height: 88, borderRadius: EventRadius.thumb, backgroundColor: EventsInk.surfaceRaised, marginRight: Spacing.md },
  info: { flex: 1, minWidth: 0, gap: 2 },
  lead: { ...Typography.labelSm, color: EventsInk.muted, letterSpacing: 0 },
  title: { ...Typography.titleMd, color: EventsInk.text },
  venue: { ...Typography.bodySm, color: EventsInk.muted },
  price: { ...Typography.labelLg, color: EventsInk.accent, marginTop: 2 },
});
