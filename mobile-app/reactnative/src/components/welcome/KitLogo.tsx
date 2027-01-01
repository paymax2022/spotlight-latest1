import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import SpotlightLogo from '@/components/SpotlightLogo';
import { KitColor, KitType } from '@/constants/welcomeKit';

/**
 * The kit's brand lockup: `.logo{letter-spacing:-1.3px;font-size:1.38rem;font-weight:700}` with
 * the mark at 30px and `margin-right:4px`, or `.splash .logo` at 2.65rem with a 57px mark.
 *
 * Two substitutions, both deliberate and recorded here:
 *  • the mark is the shipping app icon, not the kit's four-point star. The kit's own README calls
 *    that mark pre-final ("The four-point mark follows that prototype. Replace it with final
 *    approved brand artwork before launch"), and SpotlightLogo's testID="spotlight-logo" is the
 *    hook tests/e2e/auth/signup.spec.ts and tests/unit/auth/authScreens.spec.ts both assert on.
 *  • the word is set lowercase, as the kit sets it. That is a typography decision rather than a
 *    brand rename — body copy everywhere else still writes "Spotlight".
 */

interface Props {
  variant?: 'topline' | 'splash';
  /** `.topline{color:white}` on the hero and header; --ink on a paper background. */
  onDark?: boolean;
  style?: StyleProp<ViewStyle>;
}

export default function KitLogo({ variant = 'topline', onDark = false, style }: Props) {
  const splash = variant === 'splash';
  return (
    <View style={[styles.row, style]} accessibilityRole="image" accessibilityLabel="Spotlight">
      <SpotlightLogo size={splash ? 57 : 30} />
      <Text style={[splash ? styles.wordSplash : styles.word, onDark ? styles.onDark : styles.onLight]}>
        spotlight
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // `.logo svg{margin-right:4px}`
  row: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  word: { ...KitType.logo },
  wordSplash: { ...KitType.splashLogo },
  onDark: { color: KitColor.paper },
  onLight: { color: KitColor.ink },
});
