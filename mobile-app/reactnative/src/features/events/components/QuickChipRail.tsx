import React from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { Spacing } from '@/constants/tokens';
import { QUICK_FILTERS, quickFilterActive, type QuickFilterId } from '../design/discovery';
import type { EventQuery } from '../types';
import Chip from './Chip';

/**
 * The kit's `chips()` rail, carrying the filters `EventQuery` honours instead of
 * the eight it advertises. See `design/discovery.ts` for which of the kit's chips
 * had no server predicate and why they were dropped rather than stubbed.
 */
interface Props {
  query: EventQuery;
  onApply: (id: QuickFilterId) => void;
}

export default function QuickChipRail({ query, onApply }: Props) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.rail}
      style={styles.wrap}
      accessibilityRole="tablist"
    >
      {QUICK_FILTERS.map((f) => (
        <Chip
          key={f.id}
          label={f.label}
          active={quickFilterActive(f.id, query)}
          onPress={() => onApply(f.id)}
          accessibilityHint={f.group === 'when' ? 'Narrows the list to this date range' : 'Reorders the list'}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { flexGrow: 0 },
  rail: { gap: 9, paddingHorizontal: Spacing.containerMargin, paddingVertical: 2 },
});
