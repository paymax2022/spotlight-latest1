import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { base } from '../studio';
import { stillFor } from '../stills';

/**
 * Image slot. The prototype clipped a cell out of `film-stills.png` here; the
 * spec ships real photography instead (spec §3), so this paints the same box —
 * cover-cropped, `overflow: hidden` on the deep-violet field so a slow load
 * reads as brand colour rather than a blank grey. `children` sit over it, which
 * is how the hero copy and the craft-label scrim work in the design.
 */
export function Photo({ slot = 0, uri, style, children, borderRadius }: {
  slot?: number | string;
  uri?: string | null;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
  borderRadius?: number;
}) {
  return (
    <View style={[base.still, borderRadius != null ? { borderRadius } : null, style]}>
      <Image
        source={{ uri: uri ?? stillFor(slot) }}
        style={[StyleSheet.absoluteFill, { width: '100%', height: '100%' }]}
        resizeMode="cover"
        accessibilityIgnoresInvertColors
        fadeDuration={140}
      />
      {children}
    </View>
  );
}
