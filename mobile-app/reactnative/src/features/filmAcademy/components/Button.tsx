import React from 'react';
import { Pressable, Text, StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';

export function Button({ title, onPress, disabled, variant = 'primary', testID }: {
  title: string; onPress?: () => void; disabled?: boolean;
  variant?: 'primary' | 'ghost'; testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      onPress={onPress}
      disabled={disabled}
      testID={testID}
      style={({ pressed }) => [
        styles.base,
        variant === 'primary'
          ? [styles.primary, pressed && styles.primaryPressed]
          : styles.ghost,
        disabled && styles.disabled,
      ]}
    >
      <Text style={variant === 'primary' ? styles.primaryText : styles.ghostText}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { minHeight: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  primary: { backgroundColor: AcademyColors.primary },
  primaryPressed: { backgroundColor: AcademyColors.pressed },
  primaryText: { color: '#FFFFFF', fontWeight: '700', fontSize: 16 },
  ghost: { backgroundColor: AcademyColors.lavender },
  ghostText: { color: AcademyColors.primary, fontWeight: '700', fontSize: 16 },
  disabled: { opacity: 0.45 },
});
