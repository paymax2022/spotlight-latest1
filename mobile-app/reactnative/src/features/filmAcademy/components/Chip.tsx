import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';

/**
 * Static pill for metadata (seats left, format, duration). `default` sits on the
 * lavender field, `solid` on the deep violet one — never a touch target, so the
 * 28px height is deliberate and stays below the 44px bar.
 */
export function Chip({ label, icon, tone = 'default' }: {
  label: string; icon?: React.ReactNode; tone?: 'default' | 'solid';
}) {
  const solid = tone === 'solid';
  return (
    <View style={[styles.base, solid ? styles.solid : styles.default]}>
      {icon ?? null}
      <Text style={solid ? styles.solidText : styles.defaultText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
    borderRadius: 999,
    paddingHorizontal: 10,
    minHeight: 28,
    gap: 6,
  },
  default: { backgroundColor: AcademyColors.lavender },
  solid: { backgroundColor: AcademyColors.deep },
  defaultText: { color: AcademyColors.primary, fontSize: 12, fontWeight: '700' },
  solidText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
});
