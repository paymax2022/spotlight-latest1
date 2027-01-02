import React from 'react';
import { View, Text } from 'react-native';
import { base } from '../studio';

/**
 * Completion bar — 7px track on `T.track` with a violet fill, per the prototype.
 * Out-of-range values clamp rather than overflow, and a cohort with no
 * measurable total (max <= 0) renders an empty track instead of NaN%.
 *
 * With `caption` it becomes the whole block the prototype draws at `App.js:28`:
 * the label in `Muted` on the left, the derived percentage in violet on the
 * right, the track under it. That pair was being rewritten per screen (learn
 * called it `Meter`, path re-derived the same two `Text`s), which is how a
 * design value ends up with three spellings — the row belongs to the meter.
 * The percentage always echoes the same `pct` the fill uses, so caption and bar
 * can never disagree. Without `caption` the bare track is returned unchanged and
 * the `progressbar` role stays on the track element, not on a wrapper.
 */
export function ProgressMeter({ value, max, caption }: { value: number; max: number; caption?: string }) {
  const raw = Math.max(0, Math.min(value, max));
  const clamped = Number.isFinite(raw) ? raw : 0;
  const pct = max > 0 ? Math.round((clamped / max) * 100) : 0;
  const track = (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ now: clamped, min: 0, max }}
      style={base.progress}
    >
      <View style={[base.progressFill, { width: `${pct}%` }]} />
    </View>
  );
  if (caption === undefined) return track;
  return (
    <View>
      <View style={base.between}>
        <Text style={base.muted}>{caption}</Text>
        <Text style={base.meterPct}>{pct}%</Text>
      </View>
      {track}
    </View>
  );
}
