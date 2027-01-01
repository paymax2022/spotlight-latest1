import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { Colors, Spacing, Typography } from '@/constants/tokens';

/**
 * The Spotlight mark, and optionally the word next to it.
 *
 * It renders the shipping brand asset — assets/images/adaptive-icon.png, the transparent
 * "S" with the play triangle that went out with the app icon in #214/#215 — rather than a
 * redrawn approximation. Two screens (AuthScreenWrapper, the splash) used to draw a
 * coloured square with a smaller square inside it and label it a logo; that reads as a
 * placeholder because it is one, and on the first screen a person sees it is the screen
 * where they decide whether this app is real.
 *
 * The source is 1024px. expo-image downsamples it on native; on web the browser scales it
 * visually but still fetches the file once and caches it, which is why this is a single
 * shared component — if the mark needs a purpose-cut size, it is derived here.
 */

const MARK = require('../../assets/images/adaptive-icon.png');

interface Props {
  /** Rendered height of the mark, in px. Width follows (the asset is square). */
  size?: number;
  /** Show "Spotlight" beside the mark. Off by default: the auth shell sets its own title. */
  wordmark?: boolean;
  /** For dark backgrounds (the splash, the welcome hero). */
  onDark?: boolean;
  style?: StyleProp<ViewStyle>;
}

export default function SpotlightLogo({ size = 56, wordmark = false, onDark = false, style }: Props) {
  const mark = (
    <Image
      source={MARK}
      // testID survives renames of the styling and is what the e2e suite checks the mark
      // against: react-native-web renders it as data-testid, native harnesses see it
      // directly. A CSS-class or alt-text selector would break on the next design pass.
      testID="spotlight-logo"
      style={{ width: size, height: size }}
      contentFit="contain"
      // Announced as the brand, not as decoration: on the welcome screen this image IS
      // the heading's subject. alt maps from this on web.
      accessibilityLabel="Spotlight"
      importantForAccessibility="yes"
    />
  );

  if (!wordmark) return <View style={style}>{mark}</View>;

  return (
    <View style={[styles.row, style]}>
      {mark}
      <Text style={[styles.word, onDark ? styles.wordOnDark : styles.wordOnLight]}>Spotlight</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  word: { ...Typography.headlineMd, letterSpacing: -0.4 },
  wordOnLight: { color: Colors.onSurface },
  wordOnDark: { color: Colors.white },
});
