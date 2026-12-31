import React from 'react';
import { View, StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';

/**
 * Completion bar. Out-of-range values clamp rather than overflow, and a cohort
 * with no measurable total (max <= 0) renders an empty track instead of NaN%.
 */
export function ProgressMeter({ value, max }: { value: number; max: number }) {
  const raw = Math.max(0, Math.min(value, max));
  const clamped = Number.isFinite(raw) ? raw : 0;
  const pct = max > 0 ? Math.round((clamped / max) * 100) : 0;
  return (
    <View
      style={styles.track}
      accessibilityRole="progressbar"
      accessibilityValue={{ now: clamped, min: 0, max }}
    >
      <View style={[styles.fill, { width: `${pct}%` }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    height: 8,
    borderRadius: 999,
    overflow: 'hidden',
    backgroundColor: AcademyColors.lavender,
  },
  fill: { height: '100%', borderRadius: 999, backgroundColor: AcademyColors.primary },
});
