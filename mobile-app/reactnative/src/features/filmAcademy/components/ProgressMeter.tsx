import React from 'react';
import { View } from 'react-native';
import { base } from '../studio';

/**
 * Completion bar — 7px track on `T.track` with a violet fill, per the prototype.
 * Out-of-range values clamp rather than overflow, and a cohort with no
 * measurable total (max <= 0) renders an empty track instead of NaN%.
 */
export function ProgressMeter({ value, max }: { value: number; max: number }) {
  const raw = Math.max(0, Math.min(value, max));
  const clamped = Number.isFinite(raw) ? raw : 0;
  const pct = max > 0 ? Math.round((clamped / max) * 100) : 0;
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ now: clamped, min: 0, max }}
      style={base.progress}
    >
      <View style={[base.progressFill, { width: `${pct}%` }]} />
    </View>
  );
}
