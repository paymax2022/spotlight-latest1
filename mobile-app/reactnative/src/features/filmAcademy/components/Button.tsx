import React from 'react';
import { Pressable, Text, StyleSheet } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { Glyph, type GlyphName } from '../icons';
import { T, base } from '../studio';

/**
 * The one button. `primary` is the violet action, `secondary` the lavender
 * in-card action ("View cohort", "Change plan"); `ghost` is kept as the name the
 * existing screens already use and renders identically to `secondary`.
 *
 * Metrics are the prototype's (47px tall, radius 12, 13/11 padding). Spec §6
 * asks for 44px targets, so a button drawn shorter than that — the 37px cohort
 * CTA — gets `hitSlop` rather than extra height: the touch area grows, the
 * design's layout does not.
 */
export function Button({ title, onPress, disabled, variant = 'primary', icon, style, testID }: {
  title: string;
  onPress?: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'secondary' | 'ghost';
  icon?: GlyphName;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const light = variant !== 'primary';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      onPress={onPress}
      disabled={disabled}
      testID={testID}
      hitSlop={styles.hitSlop}
      style={({ pressed }) => [
        base.button,
        light && base.secondary,
        style,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      <Text style={[base.buttonText, light && styles.lightText]} numberOfLines={2}>{title}</Text>
      {icon ? <Glyph name={icon} size={19} color={light ? T.pressed : T.white} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hitSlop: { top: 6, bottom: 6, left: 6, right: 6 },
  lightText: { color: T.pressed },
  pressed: { opacity: 0.78 },
  disabled: { opacity: 0.45 },
});
