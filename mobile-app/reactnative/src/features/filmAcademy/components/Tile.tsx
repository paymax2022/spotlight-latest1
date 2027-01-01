import React from 'react';
import { View, StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';

/**
 * Rounded lavender well that carries an icon — the small square next to a module
 * row, the banner glyph. The icon element keeps its own colour so one component
 * serves done / locked / active states without extra props.
 */
export function Tile({ icon, size = 44 }: { icon: React.ReactNode; size?: number }) {
  return (
    <View style={[styles.base, { width: size, height: size }]}>{icon}</View>
  );
}

const styles = StyleSheet.create({
  base: {
    borderRadius: 11,
    backgroundColor: AcademyColors.lavender,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
