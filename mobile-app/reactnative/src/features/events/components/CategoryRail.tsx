import LayoutGrid from 'lucide-react-native/icons/layout-grid';
import Music from 'lucide-react-native/icons/music';
import Code2 from 'lucide-react-native/icons/code-2';
import Trophy from 'lucide-react-native/icons/trophy';
import Mic from 'lucide-react-native/icons/mic';
import Church from 'lucide-react-native/icons/church';
import React from 'react';
import { ScrollView, View, Text, Pressable, StyleSheet } from 'react-native';
import { Typography, Spacing } from '@/constants/tokens';
import { EventsInk, EventRadius, categoryTone } from '../design/tokens';
import { EVENT_CATEGORIES } from '../constants/events.constants';

// The kit gives every category a tinted tile and a glyph. Glyphs here are the
// five categories the server actually serves (`EventCategory`), not the kit's
// fifteen — an unbacked tile is a dead end, so it does not get one.
const GLYPHS: Record<string, typeof Music> = {
  music: Music, tech: Code2, sports: Trophy, comedy: Mic, faith: Church, all: LayoutGrid,
};

/** `categories()` — a horizontal rail of genre shortcuts, `all` first as the reset. */
export default function CategoryRail({ value, onSelect }: { value: string; onSelect: (category: string) => void }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rail} style={styles.wrap}>
      {EVENT_CATEGORIES.map((c) => {
        const Icon = GLYPHS[c.value] ?? LayoutGrid;
        const tone = categoryTone(c.value);
        const active = value === c.value;
        return (
          <Pressable
            key={c.value}
            onPress={() => onSelect(c.value)}
            style={styles.item}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`${c.label} events`}
          >
            <View style={[styles.tile, { backgroundColor: tone.bg }, active && styles.tileActive]}>
              <Icon size={23} color={tone.text} strokeWidth={1.85} />
            </View>
            <Text style={[styles.label, active && styles.labelActive]} numberOfLines={1}>{c.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { flexGrow: 0 },
  rail: { gap: 14, paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.md, paddingBottom: 2 },
  item: { minWidth: 60, alignItems: 'center' },
  tile: { width: 50, height: 50, borderRadius: EventRadius.cover, alignItems: 'center', justifyContent: 'center', marginBottom: 7 },
  tileActive: { borderWidth: 1.5, borderColor: EventsInk.accent },
  label: { ...Typography.labelSm, color: EventsInk.muted, letterSpacing: -0.18 },
  labelActive: { color: EventsInk.text },
});
