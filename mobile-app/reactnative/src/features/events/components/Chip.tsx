import React from 'react';
import { Pressable, Text, StyleSheet } from 'react-native';
import { Typography } from '@/constants/tokens';
import { EventsInk, EventRadius, EventSpacing } from '../design/tokens';

/**
 * The kit's `.chip`: a pill filter, 38px tall, accent-filled when active. Kept to
 * 44px of touch height (`EventSpacing.tap`) so the visual stays small but the tap
 * target does not — the kit enforces the same thing with `.tap{min-height:44px}`.
 */
interface Props {
  label: string;
  active?: boolean;
  onPress: () => void;
  accessibilityHint?: string;
}

export default function Chip({ label, active = false, onPress, accessibilityHint }: Props) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityHint={accessibilityHint}
      style={({ pressed }) => [styles.chip, active && styles.active, pressed && styles.pressed]}
    >
      <Text style={[styles.text, active && styles.textActive]} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    height: EventSpacing.tap,
    paddingHorizontal: 16,
    borderRadius: EventRadius.pill,
    backgroundColor: EventsInk.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  active: { backgroundColor: EventsInk.accent },
  pressed: { opacity: 0.85 },
  text: { ...Typography.labelMd, color: EventsInk.text, letterSpacing: -0.2 },
  textActive: { color: EventsInk.onAccent },
});
