import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';

/**
 * Label/value line for the summary and schedule blocks. `strong` is the total row:
 * the value takes the brand violet and the weight, so a sum reads at a glance.
 */
export function RowItem({ label, value, strong }: {
  label: string; value: string; strong?: boolean;
}) {
  return (
    <View style={styles.row}>
      <Text style={[styles.label, strong && styles.labelStrong]}>{label}</Text>
      <Text style={[styles.value, strong && styles.valueStrong]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 12,
    minHeight: 44,
  },
  label: { flex: 1, color: AcademyColors.ink, fontSize: 15 },
  labelStrong: { fontWeight: '700' },
  value: { color: AcademyColors.muted, fontSize: 15, textAlign: 'right' },
  valueStrong: { color: AcademyColors.primary, fontSize: 17, fontWeight: '800' },
});
