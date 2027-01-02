import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Glyph, type GlyphName } from '../icons';
import { T, base } from '../studio';

/**
 * Static metadata tag (seats left, format, duration, terms version). The design
 * chip is a soft lavender square — radius 9, 11px text in `T.purple` — not a
 * pill. `solid` is the deep-violet field used for verdict states (Sold out,
 * price) so they never read as a discount badge. Never a touch target.
 */
export function Chip({ label, icon, tone = 'default' }: {
  label: string; icon?: GlyphName; tone?: 'default' | 'solid';
}) {
  const solid = tone === 'solid';
  return (
    <View style={[base.chip, solid && styles.solid]}>
      {icon ? <Glyph name={icon} size={15} color={solid ? T.white : T.primary} /> : null}
      <Text style={[base.chipText, solid && styles.solidText]}>{label}</Text>
    </View>
  );
}

// Anything outside the prototype's own chip values lives here, so `base.chip`
// stays a verbatim copy of the design.
const styles = StyleSheet.create({
  solid: { backgroundColor: T.purple },
  solidText: { color: T.white },
});
