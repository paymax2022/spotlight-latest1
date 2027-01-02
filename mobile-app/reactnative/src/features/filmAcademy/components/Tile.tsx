import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Glyph, type GlyphName } from '../icons';
import { T, base } from '../studio';

/**
 * The prototype's `Tile` (`Tile`, App.js:17): a rounded well that carries a glyph.
 * Default fill is the lavender `T.lavender`; the classroom module list paints it per
 * state (done green-tint, locked grey-tint) through `background`.
 *
 * Give it a `name` and it draws the glyph the design's own `Tile` draws: the
 * prototype's `Tile` (App.js:17) defaults `color=T.primary`, `background=T.lavender`
 * and a 40px well, and hard-codes its inner `Icon` at 20. So `size` here is the
 * WELL (default 40) and the mark stays 20 whatever the well is — which is how the
 * design gets the same silhouette at 32, 40 and 64. That default is the point of the prop: `icon` takes a finished element, so
 * a caller that hand-builds a `Glyph` inherits *that* component's default instead —
 * `T.purple`, which is the design's deep indigo `#251450` (App.js:8) and reads as
 * near-black on a light well where the prototype paints violet. Keep using `icon`
 * where the glyph's colour or size is genuinely the row's own business (a locked
 * row's grey padlock, a state-tinted check) — the two props exist so neither case
 * has to fake the other.
 */
export function Tile({ icon, name, color, size = 40, background }: {
  icon?: React.ReactNode;
  /** Draws the glyph at the design's own tile defaults. See the note above. */
  name?: GlyphName;
  color?: string;
  size?: number;
  background?: string;
}) {
  return (
    <View style={[styles.base, { width: size, height: size }, background && { backgroundColor: background }]}>
      {name ? <Glyph name={name} size={20} color={color ?? T.primary} /> : icon}
    </View>
  );
}

const styles = StyleSheet.create({
  base: { ...base.tile, backgroundColor: T.lavender },
});
