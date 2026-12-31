import React from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { KitColor, KitShape, isCompactViewport } from '@/constants/welcomeKit';

/**
 * The hero pager — `.dots` from styles.css:77-81, plus the late override at :257
 * (`.dots button{min-height:44px;width:35px}`, back to 30px under 360px).
 *
 * Each dot is a button whose only content is a 7px bar at 53% opacity; the active one grows to 23px
 * and goes solid. The kit gives them `aria-label="Show slide N"`, which is the right announcement
 * for a control that changes a picture and no text, so that is what `labels` carries.
 */

interface Props {
  count: number;
  index: number;
  onSelect: (index: number) => void;
  /** `aria-label` per dot. Defaults to "Show slide N". */
  labels?: string[];
  /** `.photoActions .dots{color:#fff}` — the bar uses `currentColor`. */
  color?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export default function KitDots({ count, index, onSelect, labels, color = KitColor.paper, testID, style }: Props) {
  const { width, height } = useWindowDimensions();
  const compact = isCompactViewport(width, height) || width <= 360;
  const tapWidth = compact ? KitShape.dotTapWidthCompact : KitShape.dotTapWidth;

  return (
    <View style={[styles.row, style]} testID={testID}>
      {Array.from({ length: count }, (_, i) => {
        const active = i === index;
        return (
          <Pressable
            key={i}
            onPress={() => onSelect(i)}
            accessibilityRole="button"
            accessibilityLabel={labels?.[i] ?? `Show slide ${i + 1}`}
            accessibilityState={{ selected: active }}
            testID={testID ? `${testID}-${i}` : undefined}
            style={[styles.dot, { width: tapWidth, height: KitShape.dotHeight }]}
          >
            <View
              style={[
                styles.bar,
                { width: active ? KitShape.dotActiveWidth : KitShape.dotSize, opacity: active ? 1 : KitShape.dotIdleOpacity },
                { backgroundColor: color },
              ]}
            />
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  dot: { alignItems: 'center', justifyContent: 'center' },
  // `border-radius:10px` on a 7px bar — a pill at both sizes.
  bar: { height: KitShape.dotSize, borderRadius: 10 },
});
