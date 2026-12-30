import Check from 'lucide-react-native/icons/check';
import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { LinearGradient } from 'expo-linear-gradient';
import KitButton from './KitButton';
import { KitColor, KitMotion, KitShape, KitType, isCompactViewport, kitPad } from '@/constants/welcomeKit';
import { useReduceMotion } from '@/lib/kitMotion';
import { useWelcomeFonts } from '@/lib/welcomeFonts';

/**
 * `.done` — the kit's success panel (styles.css:51, 192-197 with `.celebrate` at 193-195, and
 * `success()` from app.js:129-133). Full height, centred, on a `--soft` → paper gradient, with the
 * brand disc, a 2.1rem heading, one `p`, and the next action.
 *
 * It is NOT the sheet shell the form screens use: the concept drops the header photo and the raised
 * panel here and centres the whole viewport instead. There is no back button either — the task this
 * screen closes is finished, so the only way forward is the one the button names.
 *
 * Two kit values that cannot be copied straight across:
 *  • `box-shadow:0 0 0 16px var(--soft)` is a spread shadow with no offset or blur. Native shadow
 *    properties are always blurred offsets, so the halo is drawn as a real 132px circle behind the
 *    100px disc. Same pixels, no platform-specific hack.
 *  • the two `star` SVGs sit OUTSIDE the disc (`left:-44px` / `right:-40px`), which is why the
 *    container does not clip. They are the concept's own sparkle paths, reused verbatim in a
 *    react-native-svg so the shape matches instead of approximating it with an icon.
 */

/** app.js:36 — one 40-unit viewBox holding a four-point sparkle and a small companion. */
function Star({ size, style }: { size: number; style?: StyleProp<ViewStyle> }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 40 40" style={style} accessible={false}>
      <Path d="M20 0C23 14 26 17 40 20C26 23 23 26 20 40C17 26 14 23 0 20C14 17 17 14 20 0Z" fill={KitColor.brand} />
      <Path d="M33 0L34.8 5.2 40 7 34.8 8.8 33 14 31.2 8.8 26 7 31.2 5.2Z" fill={KitColor.brand} />
    </Svg>
  );
}

interface Props {
  title: string;
  body: string;
  actionLabel: string;
  onAction: () => void;
  testID?: string;
}

export default function KitDone({ title, body, actionLabel, onAction, testID }: Props) {
  const reduced = useReduceMotion();
  // The `.done` panel replaces the sheet entirely, so it asks for Manrope itself rather than relying
  // on the form screen before it having started the download.
  useWelcomeFonts();
  const { width, height } = useWindowDimensions();
  const pad = kitPad(isCompactViewport(width, height));
  const reveal = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (reduced) {
      reveal.setValue(1);
      return;
    }
    Animated.timing(reveal, {
      toValue: 1,
      duration: KitMotion.revealDone.duration,
      easing: Easing.out(Easing.cubic), // CSS `ease-out`
      useNativeDriver: true,
    }).start();
  }, [reduced, reveal]);

  return (
    // `.done{background:linear-gradient(var(--soft),var(--paper))}` — an unangled CSS gradient runs
    // top-to-bottom, which expo-linear-gradient's default (left-to-right) does not, so the endpoints
    // are written. The gradient is the container rather than an absolutely-positioned child because
    // Yoga places absolute children against the padding box, which would leave the --paper edge
    // showing outside the 24px inset.
    <LinearGradient
      colors={[KitColor.soft, KitColor.paper]}
      start={{ x: 0, y: 0 }}
      end={{ x: 0, y: 1 }}
      style={[styles.done, { padding: pad }]}
    >
      <View style={styles.stack}>
        <Animated.View
          style={[
            styles.celebrate,
            {
              opacity: reveal.interpolate({ inputRange: [0, 1], outputRange: [KitMotion.revealDone.fromOpacity, 1] }),
              transform: [{ scale: reveal.interpolate({ inputRange: [0, 1], outputRange: [KitMotion.revealDone.fromScale, 1] }) }],
            },
          ]}
        >
          <View style={styles.halo} />
          <View style={styles.disc}>
            {/* `${star}${icon('Check',52)}${star}` — the lucide Check at the kit's own 52px. */}
            <Check size={KitShape.celebrateIcon} color={KitColor.onBrand} />
          </View>
          <Star size={KitShape.starSize} style={styles.starLeft} />
          <Star size={KitShape.starSizeLarge} style={styles.starRight} />
        </Animated.View>

        <Text style={styles.title} testID={testID ? `${testID}-title` : undefined}>
          {title}
        </Text>
        <Text style={styles.body}>{body}</Text>
        <KitButton label={actionLabel} onPress={onAction} testID={testID} />
      </View>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  // `.done{min-height:100%;display:flex;flex-direction:column;align-items:center;
  // justify-content:center;text-align:center}` — padding comes from the screen, where `--pad` is
  // resolved against the viewport.
  done: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stack: { alignItems: 'center', width: '100%' },
  // `.celebrate{width:100px;height:100px;position:relative;margin-bottom:45px}` — the halo and the
  // stars live outside this box, so it must not clip.
  celebrate: {
    width: KitShape.celebrateSize,
    height: KitShape.celebrateSize,
    marginBottom: KitShape.celebrateBottomGap,
  },
  halo: {
    position: 'absolute',
    top: -KitShape.celebrateHalo,
    left: -KitShape.celebrateHalo,
    right: -KitShape.celebrateHalo,
    bottom: -KitShape.celebrateHalo,
    borderRadius: (KitShape.celebrateSize + KitShape.celebrateHalo * 2) / 2,
    backgroundColor: KitColor.soft,
  },
  disc: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: KitShape.celebrateSize / 2,
    backgroundColor: KitColor.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // `.celebrate svg:first-child{position:absolute;left:-44px;bottom:10%}` in --brand.
  starLeft: { position: 'absolute', left: -44, bottom: '10%' },
  // `.celebrate svg:last-child{left:auto;right:-40px;top:-5px;width:45px;height:45px}`
  starRight: { position: 'absolute', right: -40, top: -5 },
  // `.done h1` — 2.1rem / 1.08 / -1.94px, in --ink.
  title: { ...KitType.doneTitle, color: KitColor.ink, textAlign: 'center' },
  // `.done p{margin:16px 0 30px}` on the base `p` (1rem / 1.5 / -0.16, --sub). The h1 above has no
  // bottom margin, so the 16 renders whole; the 30 is the gap to the button, which has none.
  body: {
    ...KitType.body,
    color: KitColor.sub,
    textAlign: 'center',
    marginTop: KitShape.doneParaTop,
    marginBottom: KitShape.doneParaBottom,
  },
});
