import React from 'react';
import { View, StyleSheet } from 'react-native';
import { T, base } from '../studio';

/**
 * The prototype's `Tile`: a rounded well that carries a glyph. Default fill is
 * the lavender `T.lavender`; the classroom module list paints it per state
 * (done green-tint, locked grey-tint) through `background`, and the icon element
 * keeps its own colour so one component serves done / locked / active without
 * more props.
 */
export function Tile({ icon, size = 40, background }: {
  icon: React.ReactNode;
  size?: number;
  background?: string;
}) {
  return (
    <View style={[styles.base, { width: size, height: size }, background && { backgroundColor: background }]}>
      {icon}
    </View>
  );
}

const styles = StyleSheet.create({
  base: { ...base.tile, backgroundColor: T.lavender },
});
