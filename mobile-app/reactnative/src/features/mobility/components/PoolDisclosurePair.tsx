import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { formatNaira } from '../utils/mobilityFormatters';
import type { PoolDisclosure } from '../types/pooling';

interface Props {
  disclosure: PoolDisclosure;
  /** Label for the left figure; "You pay" on a join preview, "Your share" elsewhere. */
  dueLabel?: string;
  testID?: string;
}

/**
 * The §11 item 3 disclosure pair. Design calls this a disclosure rule, not a
 * nicety: a commuter must see what joining costs *next to* what the same route
 * costs solo, or "shared" reads as "cheaper" with nothing behind it.
 *
 * Both figures are server integers rendered with the one kobo formatter the
 * feature uses. Nothing here adds, divides or rounds them.
 */
export default function PoolDisclosurePair({ disclosure, dueLabel = 'You pay', testID = 'pool-disclosure' }: Props) {
  const missingSolo = !disclosure.hasSoloReference;
  return (
    <View style={styles.wrap} testID={testID}>
      <View style={styles.row}>
        <View style={styles.cell}>
          <Text style={styles.label}>{dueLabel}</Text>
          <Text style={styles.due} accessibilityRole="text">
            {formatNaira(disclosure.dueKobo)}
          </Text>
          {disclosure.bonusKobo > 0 ? (
            <Text style={styles.sub}>includes {formatNaira(disclosure.bonusKobo)} rider bonus</Text>
          ) : null}
        </View>

        <View style={styles.divider} />

        <View style={styles.cell}>
          <Text style={styles.label}>
            {disclosure.soloScope === 'organiser' ? 'Organiser’s solo fare' : 'Same route, solo'}
          </Text>
          <Text style={styles.solo}>
            {missingSolo ? 'Not available' : formatNaira(disclosure.soloReferenceKobo)}
          </Text>
          <Text style={styles.sub}>
            {disclosure.soloScope === 'own_leg'
              ? 'Your leg priced on its own, before the rider bonus'
              : 'Shown before you commit — joining moves no money'}
          </Text>
        </View>
      </View>

      {/* The quote-level reference is the server's own number and stays visible when
          it is a different rider's fare, so nobody reads it as their own price. */}
      {disclosure.poolSoloReferenceKobo !== undefined &&
      disclosure.poolSoloReferenceKobo !== disclosure.soloReferenceKobo ? (
        <Text style={styles.poolLine} testID={`${testID}-pool-reference`}>
          Pool reference — the organiser’s whole trip solo: {formatNaira(disclosure.poolSoloReferenceKobo)}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceContainerLowest,
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.md,
  },
  row: { flexDirection: 'row', alignItems: 'stretch' },
  cell: { flex: 1 },
  divider: { width: 1, backgroundColor: Colors.outlineVariant, marginHorizontal: Spacing.md },
  label: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  due: { ...Typography.headlineMd, color: Colors.onSurface, marginTop: 2 },
  solo: { ...Typography.headlineMd, color: Colors.onSurfaceVariant, marginTop: 2 },
  sub: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: 2 },
  poolLine: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.sm },
});
