import { Image as ExpoImage } from 'expo-image';
import React, { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import type { LayoutChangeEvent, StyleProp, ViewStyle } from 'react-native';
import { KitColor, KitMotion, KitSheet, sheetCell } from '@/constants/welcomeKit';
import { useReduceMotion } from '@/lib/kitMotion';

/**
 * One cell of the kit's photographic contact sheet, drawn the way `.photo:before` draws it.
 *
 * The kit does not ship individual pictures: `life.webp` is a 2×2 grid and `events.webp` a 3×3
 * grid, and CSS shows one cell by painting the whole sheet at `background-size:200% 200%` (or
 * 300% 300%) inside a square window and sliding it by `background-position`. This component
 * reproduces that arithmetic with an absolutely positioned image inside an `overflow:hidden`
 * box, which is the same picture for any window shape — no pre-cropped assets to keep in sync
 * with the source sheet, and no second copy of the photography in the bundle.
 *
 * The window follows the kit's final rules (styles.css:236-241, which override the earlier ones):
 * a square whose side is the larger of the box's width and height, centred on `centerY` and drawn
 * at 1.018 scale so no seam appears at a rounded or fractional edge.
 *
 * `accessibilityElementsHidden` mirrors the kit's `aria-hidden="true"` on `.photo`: the collage is
 * decorative, and the copy beside it is the message.
 */

interface Props {
  sheet: 'life' | 'events';
  /** Cell index in that sheet: 0-3 for life, 0-8 for events (the kit's own numbering). */
  cell: number;
  /** Where the cell is centred vertically, as a fraction of the window. Defaults to the kit's 50%. */
  centerY?: number;
  /** Fades on every cell change, the way the kit re-creates `.art`. */
  animateCellChange?: boolean;
  style?: StyleProp<ViewStyle>;
}

export default function KitPhoto({ sheet, cell, centerY = KitSheet.centerY, animateCellChange = false, style }: Props) {
  const config = sheet === 'life' ? KitSheet.life : KitSheet.events;
  const cells = config.cells;
  const scale = KitSheet.scale;

  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setBox((prev) => (prev && prev.w === width && prev.h === height ? prev : { w: width, h: height }));
  };

  const reduced = useReduceMotion();
  const opacity = useRef(new Animated.Value(1));

  useEffect(() => {
    if (!animateCellChange || reduced || !box) return;
    opacity.current.setValue(KitMotion.fade.fromOpacity);
    Animated.timing(opacity.current, {
      toValue: 1,
      duration: KitMotion.fade.duration,
      easing: undefined, // CSS `ease` ≈ the RN default easing curve.
      useNativeDriver: true,
    }).start();
  }, [cell, animateCellChange, reduced, box]);

  let photo: React.ReactNode = null;
  if (box && box.w > 0 && box.h > 0) {
    const side = Math.max(box.w, box.h) * scale;
    const { x, y } = sheetCell(cell, cells);
    photo = (
      <View style={[StyleSheet.absoluteFill, { overflow: 'hidden' }]} pointerEvents="none">
        <Animated.View style={[styles.sheet, { opacity: opacity.current }]}>
          <ExpoImage
            source={config.source}
            style={{
              width: side * cells,
              height: side * cells,
              position: 'absolute',
              left: box.w / 2 - side / 2 - x * side,
              top: box.h * centerY - side / 2 - y * side,
            }}
            resizeMode="stretch"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          />
        </Animated.View>
      </View>
    );
  }

  return (
    <View style={[styles.root, style]} onLayout={onLayout} pointerEvents="none">
      {photo}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { overflow: 'hidden', backgroundColor: KitColor.photoFallback },
  sheet: { ...StyleSheet.absoluteFillObject },
});
