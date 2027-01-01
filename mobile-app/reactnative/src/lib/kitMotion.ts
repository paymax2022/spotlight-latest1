import { AccessibilityInfo, Animated } from 'react-native';
import { useEffect, useRef, useState } from 'react';
import { KitMotion } from '@/constants/welcomeKit';

/**
 * The kit's `@media(prefers-reduced-motion:reduce){animation:none;transition:none}`.
 *
 * React Native has no stylesheet media query, so the same switch is read from the platform:
 * AccessibilityInfo.isReduceMotionEnabled() resolves to the OS "reduce motion" setting
 * (iOS Reduce Motion, Android Animator duration scale 0) and 'reduceMotionChanged' fires when the
 * user flips it. Kit components treat a `true` here as "skip the entrance animation and the
 * press scale, keep the end state" — never as "hide the element", so the layout is identical
 * either way.
 *
 * Defaults to false on the first frame: the alternative is to hold every kit screen blank until a
 * promise resolves, which is a worse experience for the far more common case.
 */
export function useReduceMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (alive) setReduced(value);
      })
      .catch(() => {
        // Unreadable setting → animate. Matches the CSS default, where the query simply does
        // not match and the animations run.
      });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
      if (alive) setReduced(value);
    });
    return () => {
      alive = false;
      subscription?.remove();
    };
  }, []);

  return reduced;
}

/**
 * `button:active{transform:scale(.97)}` with `transition:transform .14s`.
 *
 * Returns the animated value plus the two Pressable handlers that drive it, so every kit control
 * presses the same way and the reduced-motion branch lives in one place. `enabled` lets a disabled
 * control skip the animation entirely — a greyed-out button should not move when tapped.
 */
export function useKitPress(enabled = true) {
  const reduced = useReduceMotion();
  const scale = useRef(new Animated.Value(1)).current;

  const animate = (to: number) => {
    if (reduced || !enabled) return;
    Animated.timing(scale, {
      toValue: to,
      duration: KitMotion.pressDuration,
      useNativeDriver: true,
    }).start();
  };

  return {
    scale,
    onPressIn: () => animate(KitMotion.pressScale),
    onPressOut: () => animate(1),
  };
}
