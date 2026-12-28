import React from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import Info from 'lucide-react-native/icons/info';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { formatNaira } from '../utils/mobilityFormatters';
import type { Kobo } from '../types/mobility.types';

interface Props {
  /** The share the rider last saw, from the previous poll's payload. */
  previousDueKobo?: Kobo | null;
  /** The share the current payload carries. Both are server values. */
  currentDueKobo: Kobo;
  reason?: string;
  onDismiss?: () => void;
}

/**
 * "A passenger joined — your share is now ₦X."
 *
 * Inline card, never a modal, so it cannot cover the SOS row (04-mobile §10.7).
 * The "was ₦Y" figure is the previous server value held as text; the client does
 * not derive a delta, because a subtraction here would be a second, unaudited
 * ledger of the same money.
 */
export default function PoolingNoticeBanner({ previousDueKobo, currentDueKobo, reason, onDismiss }: Props) {
  const hasPrevious = typeof previousDueKobo === 'number';
  return (
    <View style={styles.card} testID="pooling-notice">
      <Info size={18} color={Colors.secondary} style={styles.icon} />
      <View style={styles.body}>
        <Text style={styles.title}>Your shared fare changed</Text>
        <Text style={styles.text}>
          {hasPrevious ? `Was ${formatNaira(previousDueKobo as Kobo)} · ` : ''}
          now {formatNaira(currentDueKobo)}
          {reason ? ` — ${reason}` : ''}
        </Text>
      </View>
      {onDismiss ? (
        <Pressable onPress={onDismiss} hitSlop={8} accessibilityRole="button" accessibilityLabel="Dismiss">
          <Text style={styles.dismiss}>Done</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.secondaryContainer,
    backgroundColor: Colors.surfaceContainerLow,
    padding: Spacing.md,
  },
  icon: { marginTop: 2 },
  body: { flex: 1 },
  title: { ...Typography.labelMd, color: Colors.onSurface },
  text: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: 2, lineHeight: 19 },
  dismiss: { ...Typography.labelSm, color: Colors.secondary, paddingTop: 2 },
});
