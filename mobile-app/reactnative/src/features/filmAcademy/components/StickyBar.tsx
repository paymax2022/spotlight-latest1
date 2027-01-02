import React from 'react';
import { View } from 'react-native';
import { base } from '../studio';

/**
 * Bottom action dock — the prototype's `sticky`: a white bar with a hairline
 * top border, 15px padding, holding one full-width CTA. The bar itself is not
 * touchable; the Button inside carries the role.
 */
export function StickyBar({ children }: { children: React.ReactNode }) {
  return (
    <View accessibilityRole="none" style={[base.sticky, styles.gap]}>
      {children}
    </View>
  );
}

const styles = {
  gap: { gap: 10 },
} as const;
