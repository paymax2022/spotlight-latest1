import React from 'react';
import { View, StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';

/**
 * Bottom action dock for the academy screens: the CTA stays on screen while the
 * body scrolls. Not itself touchable, so the role is explicitly `none` and the
 * children (Buttons) carry their own roles.
 */
export function StickyBar({ children }: { children: React.ReactNode }) {
  return <View accessibilityRole="none" style={styles.bar}>{children}</View>;
}

const styles = StyleSheet.create({
  bar: {
    backgroundColor: AcademyColors.cloud,
    borderTopWidth: 1,
    borderTopColor: AcademyColors.lavender,
    padding: 16,
    paddingBottom: 24,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
});
