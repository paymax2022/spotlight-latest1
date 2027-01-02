import React from 'react';
import { View, Text } from 'react-native';
import { Glyph, type GlyphName } from '../icons';
import { T, base } from '../studio';

/**
 * Static metadata tag (seats left, format, duration, terms version). The design
 * chip is a soft lavender square — radius 9, 8 padding, 11px text in `T.purple`,
 * leading glyph 15px in `T.primary` (App.js:26) — not a pill. `solid` is the
 * deep-violet field used for verdict states (Sold out, price) so they never read
 * as a discount badge. Never a touch target.
 *
 * `accent` / `fill` exist so a screen that has to say something the brand chip
 * cannot ("the clock has run out") re-colours THIS chip instead of copying its
 * metrics into a screen style — which is how the countdown well on the attempt
 * screen ended up with its own padding and a 12px label. The two default colours
 * are deliberately different because the design's are (mark `T.primary`, words
 * `T.purple`); `accent` moves both, because a chip whose icon and label disagree
 * reads as two unrelated tags. Like `StatePill`, `accent` must be a 6-digit
 * `#RRGGBB` if a `fill` is derived from it.
 */
export function Chip({ label, icon, tone = 'default', accent, fill }: {
  label: string; icon?: GlyphName; tone?: 'default' | 'solid';
  /** Marks. Omitted: `T.primary`/`T.purple`, or white on `solid`. */
  accent?: string;
  /** Ground. Omitted: the design's lavender, or `T.purple` on `solid`. */
  fill?: string;
}) {
  const solid = tone === 'solid';
  // An accent brings its own ground, exactly as `StatePill` does: the tint is the
  // accent at 12.5% alpha over white, which is the one derivation measured against
  // every accent the module uses.
  const box = fill ?? (solid ? T.purple : accent ? `${accent}20` : undefined);
  return (
    <View style={[base.chip, box && { backgroundColor: box }]}>
      {icon
        ? <Glyph name={icon} size={15} color={accent ?? (solid ? T.white : T.primary)} />
        : null}
      <Text style={[base.chipText, { color: accent ?? (solid ? T.white : T.purple) }]}>
        {label}
      </Text>
    </View>
  );
}
