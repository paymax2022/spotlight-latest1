import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import { KitColor } from '@/constants/welcomeKit';

/**
 * A radial wash, for the one place the kit uses one: `.splash{background:radial-gradient(ellipse
 * at 50% 15%,#925fff,transparent 70%),#5323dd}`.
 *
 * It is react-native-svg rather than a gradient module because the installed
 * expo-linear-gradient@15.0.8 exports only `LinearGradient` — no `RadialGradient` — and its
 * LinearGradient ignores start/end on web anyway (it can only change the CSS angle). react-native-svg
 * 15.16.2 is already a direct dependency of eight feature modules, and its gradient element maps onto
 * the CSS one-to-one: `gradientUnits` defaults to objectBoundingBox, so `cx`/`cy`/`r` are fractions of
 * the box and a non-square box stretches the circle into an ellipse exactly as CSS's `ellipse` does.
 *
 * The transparent stop keeps `stopColor` at the glow hue instead of using black: SVG interpolates
 * colour and alpha separately, so a black transparent stop would grey the edge of the halo.
 */

interface Props {
  /** Centre of the wash, as fractions of the box. Defaults to the kit's 50% 15%. */
  center?: { x: number; y: number };
  /** Radius, as a fraction of the box. Defaults to the kit's 70%. */
  radius?: number;
  color?: string;
  /** Painted behind the wash — CSS's second background layer, e.g. the splash's #5323dd. */
  baseColor?: string;
  style?: StyleProp<ViewStyle>;
}

export default function KitGlow({
  center = { x: 0.5, y: 0.15 },
  radius = 0.7,
  color = KitColor.splashGlow,
  baseColor = KitColor.splashBase,
  style,
}: Props) {
  return (
    <View style={[styles.fill, { backgroundColor: baseColor }, style]} pointerEvents="none">
      <Svg style={StyleSheet.absoluteFill} accessible={false}>
        <Defs>
          <RadialGradient
            id="kit-glow"
            cx={`${center.x * 100}%`}
            cy={`${center.y * 100}%`}
            r={`${radius * 100}%`}
          >
            <Stop offset="0" stopColor={color} stopOpacity="1" />
            <Stop offset="1" stopColor={color} stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#kit-glow)" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { ...StyleSheet.absoluteFillObject },
});
