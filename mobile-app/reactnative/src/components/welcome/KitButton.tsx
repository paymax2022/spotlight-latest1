import React, { useState } from 'react';
import { ActivityIndicator, Animated, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { KitColor, KitShape, KitShadow, KitType, isCompactViewport } from '@/constants/welcomeKit';
import { useKitPress } from '@/lib/kitMotion';

/**
 * The kit's button — `.primary` / `.secondary` (styles.css:28) and `.outline` (styles.css:168).
 *
 * This is deliberately a second button rather than a `variant` on src/components/PrimaryButton:
 * that component is imported by 931 files, and the kit's geometry (min-height 54, radius 17,
 * Manrope 700 at -0.23px tracking, a 3px focus outline, a 0.97 press scale) is a different
 * decision from the shipping design system's 56px/Radius.lg control. Screens that follow the kit
 * import this one; the rest of the app is untouched.
 *
 * `minHeight`, not a fixed height, for two reasons the kit itself gives: CSS uses `min-height`, and
 * OS text scaling must be able to grow the label without clipping it.
 */

interface Props {
  label: string;
  onPress?: () => void;
  variant?: 'primary' | 'secondary' | 'outline';
  disabled?: boolean;
  /** Keeps the label's space and shows a spinner. The kit has no loading state; the app does. */
  loading?: boolean;
  /**
   * Set on the welcome panel's buttons only: `@media(max-width:365px),(max-height:730px)
   * .intro .primary,.intro .secondary{min-height:49px}` shrinks those and nothing else — the
   * sign-up and sign-in buttons stay 54px even on a small screen.
   */
  hero?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export default function KitButton({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  loading = false,
  hero = false,
  testID,
  style,
}: Props) {
  const { width, height } = useWindowDimensions();
  const compact = hero && isCompactViewport(width, height);
  const [focused, setFocused] = useState(false);

  const inactive = disabled || loading;
  const { scale, onPressIn, onPressOut } = useKitPress(!inactive);

  const ringRadius = variant === 'outline' ? KitShape.inputRadius : KitShape.buttonRadius;

  return (
    <Animated.View style={[{ transform: [{ scale: inactive ? 1 : scale }] }, style]}>
      <Pressable
        onPress={inactive ? undefined : onPress}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        disabled={inactive}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: inactive, busy: loading }}
        testID={testID}
        style={[
          styles.base,
          compact && styles.baseCompact,
          variant === 'primary' && styles.primary,
          variant === 'secondary' && styles.secondary,
          variant === 'outline' && styles.outline,
          inactive && styles.disabled,
        ]}
      >
        {loading ? (
          <ActivityIndicator
            size="small"
            color={variant === 'primary' ? KitColor.onBrand : KitColor.brand}
            testID={testID ? `${testID}-loading` : undefined}
          />
        ) : (
          <Text
            style={[
              styles.label,
              variant === 'primary' && styles.labelPrimary,
              variant === 'secondary' && styles.labelAccent,
              variant === 'outline' && styles.labelOutline,
            ]}
            numberOfLines={2}
          >
            {label}
          </Text>
        )}
        {focused && !inactive ? (
          // `outline:3px solid var(--focus);outline-offset:-3px` — drawn inside the edge, so it
          // never moves the label, which a border would do.
          <View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, styles.ring, { borderRadius: ringRadius }]}
          />
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: KitShape.buttonHeight,
    borderRadius: KitShape.buttonRadius,
    paddingHorizontal: KitShape.buttonPadH,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    overflow: 'visible',
  },
  baseCompact: { minHeight: KitShape.buttonHeightCompact },
  primary: { backgroundColor: KitColor.brand, ...KitShadow.primary },
  secondary: { backgroundColor: KitColor.soft },
  outline: {
    minHeight: 50,
    borderRadius: KitShape.inputRadius,
    backgroundColor: KitColor.paper,
    borderWidth: 1,
    borderColor: KitColor.line,
  },
  /** `button:disabled{opacity:.65}` */
  disabled: { opacity: 0.65 },
  label: { ...KitType.button, textAlign: 'center' },
  labelPrimary: { color: KitColor.onBrand },
  labelAccent: { color: KitColor.brand },
  labelOutline: { ...KitType.buttonOutline, color: KitColor.ink },
  ring: { borderWidth: KitShape.focusRing, borderColor: KitColor.focus },
});
