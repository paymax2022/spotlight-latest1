import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { formatNaira } from '../utils/mobilityFormatters';
import { poolMoneyLabel } from '../utils/poolingWire';
import type { Kobo, PoolMoneySummary } from '../types/pooling';

interface Props {
  summary: PoolMoneySummary | null | undefined;
  /** The previous gross, when the pool changed under the rider (notice copy). */
  changed?: boolean;
  /**
   * DRV-03: the server's `quote.soloReferenceKobo`, shown next to the pool net as the
   * comparison figure it is. There is no driver-uplift field on the wire, so the two
   * numbers are printed side by side and never subtracted here — the client does not
   * derive money (design §8, `poolingNoClientMath.test.ts`).
   */
  soloReferenceKobo?: Kobo | null;
  /** Whose figures these are: the driver's net counts approved riders only. */
  note?: string;
}

/**
 * The money block for a pool: gross, the one platform fee, the driver's net, and
 * what is currently reserved on the hold.
 *
 * Every figure is a server integer rendered verbatim. In particular the fee is
 * NOT `gross × commissionBps` here — the contract applies commission once to
 * gross on the server, and a client-side re-derivation would disagree with it on
 * the largest-remainder rounding (design §5, golden `quotes[].fee`).
 */
export default function PoolingMoneyCard({ summary, changed, soloReferenceKobo, note }: Props) {
  if (!summary) return null;
  return (
    <View style={styles.card} testID="pool-money-card">
      <View style={styles.head}>
        <Text style={styles.headTitle}>Pool totals</Text>
        {changed ? <Text style={styles.changed}>Updated</Text> : null}
      </View>

      <Line label="Total collected" value={formatNaira(summary.grossKobo)} strong />
      <Line label="Platform fee" value={formatNaira(summary.feeKobo)} />
      <Line label="Driver net" value={formatNaira(summary.netKobo)} />
      <Line label="Host share" value={formatNaira(summary.primaryKobo)} />
      <Line label="Commission held" value={formatNaira(summary.reservedKobo)} />
      {soloReferenceKobo !== undefined ? (
        <Line label="Same trip, priced solo" value={poolMoneyLabel(soloReferenceKobo, formatNaira)} />
      ) : null}

      {note ? <Text style={styles.note}>{note}</Text> : null}

      <Text style={styles.proof} numberOfLines={1}>
        Manifest {summary.checksum ? summary.checksum.slice(0, 12) : '—'}
      </Text>
    </View>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.line}>
      <Text style={styles.label}>{label}</Text>
      <Text style={[styles.value, strong && styles.valueStrong]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceContainerLowest,
    padding: Spacing.md,
    gap: Spacing.xs,
  },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: Spacing.xs },
  headTitle: { ...Typography.labelLg, color: Colors.onSurface },
  changed: { ...Typography.labelSm, color: Colors.secondary },
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  label: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  value: { ...Typography.labelMd, color: Colors.onSurface },
  valueStrong: { ...Typography.labelLg, color: Colors.onSurface },
  note: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.xs, lineHeight: 18 },
  proof: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.xs },
});
