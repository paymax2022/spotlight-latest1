import ShieldCheck from 'lucide-react-native/icons/shield-check';
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';

interface Props {
  pin: string;
  hint?: string;
  /**
   * Optional because the solo trip PIN is the original and only caller. A pooled commuter's code is
   * NOT the trip PIN — the driver checks it per passenger (`verify-pin` is scoped to one participant
   * row), so labelling it "Your trip PIN" on the seat screen would tell a rider to read out a code
   * that belongs to someone else's ride.
   */
  label?: string;
}

/** Big rider-facing trip PIN. Rider reads this to the driver who verifies it. */
export default function TripPinDisplay({
  pin,
  hint = 'Share this PIN with your driver to start the trip',
  label = 'Your trip PIN',
}: Props) {
  const digits = pin.split('');
  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <ShieldCheck size={16} color={Colors.primary} strokeWidth={2.2} />
        <Text style={styles.label}>{label}</Text>
      </View>
      <View style={styles.pinRow}>
        {digits.map((d, i) => (
          <View key={i} style={styles.pinBox}>
            <Text style={styles.pinDigit}>{d}</Text>
          </View>
        ))}
      </View>
      <Text style={styles.hint}>{hint}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: Colors.primaryFixed, borderRadius: Radius.lg, padding: Spacing.lg, alignItems: 'center' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: Spacing.md },
  label: { ...Typography.labelMd, color: Colors.onPrimaryFixed },
  pinRow: { flexDirection: 'row', gap: Spacing.sm },
  pinBox: { width: 54, height: 64, borderRadius: Radius.md, backgroundColor: Colors.surfaceContainerLowest, alignItems: 'center', justifyContent: 'center' },
  pinDigit: { ...Typography.headlineMd, color: Colors.primary, fontWeight: '800' as const },
  hint: { ...Typography.labelSm, color: Colors.onPrimaryFixedVariant, marginTop: Spacing.md, textAlign: 'center' },
});
