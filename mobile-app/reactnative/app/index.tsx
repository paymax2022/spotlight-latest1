import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import KitGlow from '@/components/welcome/KitGlow';
import KitLogo from '@/components/welcome/KitLogo';
import { KitColor, KitMotion } from '@/constants/welcomeKit';
import { useReduceMotion } from '@/lib/kitMotion';
import { useWelcomeFonts } from '@/lib/welcomeFonts';

/**
 * The first frame of the app, built to the kit's `.splash` (styles.css:51-54): white artwork on
 * `radial-gradient(ellipse at 50% 15%,#925fff,transparent 70%)` over `#5323dd`, and nothing else —
 * the concept's splash is a single centred lockup, with the wordmark rising and scaling in over
 * 720ms (`reveal`). The tagline and footer line the previous splash carried are cut with it.
 *
 * The hold is a branded beat, not a budget. It was 2,600 ms, which the engineering brief's 1–2 s
 * cold-launch target cannot absorb: this route renders nothing the user acts on, and the app is
 * already gated on bundle readiness in app/_layout.tsx, so the sleep is pure added latency on every
 * cold open. 1,200 ms keeps the wordmark legible as an intentional moment — and covers most of the
 * Manrope download the screens after this one need.
 */

export default function SplashScreen() {
  const fontsReady = useWelcomeFonts();
  const reduced = useReduceMotion();
  const reveal = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const t = setTimeout(() => router.replace('/welcome'), 1200);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    // Two triggers on purpose: the animation is the kit's entrance, and it must not start before the
    // faces exist, or the wordmark reveals itself in the system font and then swaps.
    if (reduced || !fontsReady) {
      reveal.setValue(1);
      return;
    }
    Animated.timing(reveal, {
      toValue: 1,
      duration: KitMotion.reveal.duration,
      easing: Easing.out(Easing.cubic), // CSS `ease-out` on a `both`-filled keyframe
      useNativeDriver: true,
    }).start();
  }, [reduced, fontsReady, reveal]);

  return (
    <View style={styles.splash}>
      <KitGlow style={StyleSheet.absoluteFill} />
      <Animated.View
        style={[
          styles.lockup,
          {
            opacity: reveal.interpolate({ inputRange: [0, 1], outputRange: [KitMotion.reveal.fromOpacity, 1] }),
            transform: [
              { scale: reveal.interpolate({ inputRange: [0, 1], outputRange: [KitMotion.reveal.fromScale, 1] }) },
            ],
          },
        ]}
      >
        <KitLogo variant="splash" onDark />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  // `.splash{min-height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center}`
  splash: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: KitColor.splashBase,
  },
  lockup: { alignItems: 'center' },
});
