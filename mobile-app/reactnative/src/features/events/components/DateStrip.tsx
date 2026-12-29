import React from 'react';
import { ScrollView, Text, Pressable, StyleSheet, View } from 'react-native';
import { Typography, Spacing } from '@/constants/tokens';
import { EventsInk, EventRadius, EventSpacing } from '../design/tokens';
import { dateStrip, stripSelectedKey, type StripDay } from '../design/discovery';

/**
 * The kit's `dates()`: the current week, Monday first, one tap to scope the feed
 * to a single day. `focus` is the date whose week is shown and which reads as
 * selected, so pressing a day moves the strip rather than snapping it back.
 */
interface Props {
  focus: Date;
  onSelect: (day: StripDay) => void;
  /** Days with something on them. Only ever supplied by the caller from rows it
   *  actually received — never inferred here, or the dot would be a lie. */
  busyKeys?: string[];
}

export default function DateStrip({ focus, onSelect, busyKeys = [] }: Props) {
  const days = dateStrip(focus);
  const selected = stripSelectedKey(focus);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rail} style={styles.wrap}>
      {days.map((d) => {
        const active = d.key === selected;
        return (
          <Pressable
            key={d.key}
            onPress={() => onSelect(d)}
            style={[styles.cell, active && styles.cellActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`${d.weekday} ${d.day}`}
          >
            <Text style={[styles.weekday, active && styles.textActive]}>{d.weekday}</Text>
            <Text style={[styles.day, active && styles.textActive]}>{d.day}</Text>
            <View style={[styles.dot, !busyKeys.includes(d.key) && styles.dotHidden, active && styles.dotActive]} />
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { flexGrow: 0 },
  rail: { gap: 6, paddingHorizontal: EventSpacing.gutter, paddingVertical: Spacing.xs },
  cell: { width: 48, height: 66, borderRadius: EventRadius.cover, backgroundColor: EventsInk.surface, alignItems: 'center', justifyContent: 'center', gap: 2 },
  cellActive: { backgroundColor: EventsInk.accent },
  weekday: { ...Typography.labelSm, color: EventsInk.muted, textTransform: 'uppercase' },
  day: { ...Typography.titleLg, color: EventsInk.text },
  textActive: { color: EventsInk.onAccent },
  dot: { width: 4, height: 4, borderRadius: 2, backgroundColor: EventsInk.accent },
  dotHidden: { opacity: 0 },
  dotActive: { backgroundColor: EventsInk.onAccent },
});
