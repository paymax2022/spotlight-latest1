import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { T, base } from '../studio';

/**
 * Label/value line for a summary or schedule block — the prototype's
 * `summaryRow`, typed exactly as the checkout draws it: the caption is the
 * muted 12px line and the answer carries the 14/700 ink weight, so a value
 * reads stronger than its own label. `strong` is the total line, where the
 * value takes the 21px deep-violet `total` treatment.
 */
export function RowItem({ label, value, strong }: {
  label: string; value: string; strong?: boolean;
}) {
  return (
    <View style={base.summaryRow}>
      <Text style={strong ? base.label : base.muted}>{label}</Text>
      <Text style={strong ? styles.total : base.label} numberOfLines={2}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  total: { fontSize: 21, fontWeight: '800', lineHeight: 26, color: T.purple },
});
