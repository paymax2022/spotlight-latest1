import { Image as RNImage } from 'react-native';
import React, { useState } from 'react';
import { View, StyleSheet } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { artTile } from '../design/art';

/**
 * The sprite sheet. Metro sees this `require()` only here, which is why
 * `design/art.ts` keeps its tile maths free of any binary import — the maths has
 * to stay loadable by the node test runner, which cannot load one.
 *
 * 1254×1254 → nine 418×418 tiles, the same contact sheet the design kit ships and
 * positions with `background-size:300% 300%`. React Native has no
 * background-position, so the crop is done structurally: one oversized image
 * shifted by whole tiles inside a clipped box, square-cropped and centred the way
 * the kit's `.art:before` is (`padding-top:100%`, centred, `scale(1.015)` to hide
 * the sub-pixel seam between tiles).
 *
 * PROVENANCE: prototype artwork. It stands in for `banner_url`, which discovery
 * rows do not carry, and must not ship as production imagery — see
 * `assets/events/README.md`.
 */
const SPRITE = require('../../../../assets/events/kit-sprite.webp');

/** The kit's scale(1.015): a hair of overscan so adjacent tiles cannot bleed a seam. */
const OVERSCAN = 1.015;

interface Props {
  eventId: string;
  category?: string | null;
  /** Real organiser art. When present it always wins over the placeholder sheet. */
  bannerUrl?: string | null;
  /** Outer box. Any aspect ratio; the sprite square-crops and centres like the kit. */
  style?: StyleProp<ViewStyle>;
  /**
   * Force the crop square to at least this many pixels tall, so a box that is
   * taller than it is wide still shows a full tile instead of a letterbox. The
   * kit does this on the hero with `width:max(100%,min(37vh,365px))`; pass the
   * hero height.
   */
  minSide?: number;
  /**
   * Extra zoom past the seam-hiding 1.5%. The kit uses 1.015 generally and 1.11
   * inside `.item .thumb`, where a tight crop of a face reads better than the
   * whole tile.
   */
  overscan?: number;
  /** Badges and buttons that sit on top of the art. */
  children?: React.ReactNode;
  accessibilityLabel?: string;
}

export default function EventArt({ eventId, category, bannerUrl, style, minSide, overscan = OVERSCAN, children, accessibilityLabel }: Props) {
  // Null until the box has been measured; nothing paints over the parent's own
  // background until then, so the container always carries a ground colour.
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  // Keyed by the url, so a new banner gets a fresh chance instead of inheriting the
  // previous one's decode failure.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const banner = bannerUrl && bannerUrl !== failedUrl ? bannerUrl : null;
  const tile = artTile(eventId, category);
  const col = tile % 3;
  const row = Math.floor(tile / 3);

  return (
    <View
      style={[styles.clip, style]}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        if (!box || box.w !== width || box.h !== height) setBox({ w: width, h: height });
      }}
      accessible={!!accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
    >
      {banner ? (
        <RNImage source={{ uri: banner }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors onError={() => setFailedUrl(banner)} />
      ) : null}

      {!banner && box && box.w > 0 ? (() => {
        // Square side: the box width, grown to `minSide` for tall boxes, then the
        // kit's zoom. Offsets centre that square in the box and shift it by whole
        // tiles — the structural equivalent of background-position.
        const side = Math.max(box.w, minSide ?? 0) * overscan;
        return (
          <RNImage
            source={SPRITE}
            accessibilityIgnoresInvertColors
            resizeMode="stretch"
            style={{
              position: 'absolute',
              width: side,
              height: side,
              left: (box.w - side) / 2 - col * side,
              top: (box.h - side) / 2 - row * side,
            }}
          />
        );
      })() : null}

      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
});
