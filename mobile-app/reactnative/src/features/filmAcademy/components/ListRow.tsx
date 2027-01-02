import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { Glyph, type GlyphName } from '../icons';
import { T, base } from '../studio';
import { Tile } from './Tile';

/**
 * Icon-led navigation line — the prototype's `RowItem` on the cohort detail and
 * resource screens: a lavender tile, a 14/700 title, a muted caption, and a
 * chevron only when the row actually goes somewhere.
 */
export function ListRow({ icon, title, detail, onPress }: {
  icon: GlyphName; title: string; detail?: string; onPress?: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      disabled={!onPress}
      onPress={onPress}
      hitSlop={onPress ? { top: 4, bottom: 4 } : undefined}
      style={({ pressed }) => [base.item, pressed && styles.pressed]}
    >
      <Tile icon={<Glyph name={icon} size={20} />} size={40} />
      <View style={base.flex}>
        <Text style={base.itemTitle}>{title}</Text>
        {detail ? <Text style={base.muted}>{detail}</Text> : null}
      </View>
      {onPress ? <Glyph name="next" size={19} color={T.muted} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.78 },
});
