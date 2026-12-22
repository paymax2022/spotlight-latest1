import React from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { formatNaira } from '../utils/mobilityFormatters';
import type { PoolShareRow, ParticipantState } from '../types/pooling';

interface Props {
  row: PoolShareRow;
  /** Optional driver/A action; the roster itself is read-only. */
  onPress?: () => void;
  actionLabel?: string;
}

const STATE_LABEL: Record<ParticipantState, string> = {
  PENDING: 'Awaiting decision',
  APPROVED: 'Confirmed',
  DECLINED: 'Declined',
  WITHDRAWN: 'Left the pool',
  VOIDED: 'Voided',
};

const STATE_TONE: Record<ParticipantState, string> = {
  PENDING: Colors.onWarning,
  APPROVED: Colors.tertiaryContainer,
  DECLINED: Colors.error,
  WITHDRAWN: Colors.onSurfaceVariant,
  VOIDED: Colors.error,
};

const STATE_BG: Record<ParticipantState, string> = {
  PENDING: Colors.iconBgGold,
  APPROVED: Colors.iconBgTeal,
  DECLINED: Colors.errorContainer,
  WITHDRAWN: Colors.surfaceContainerHigh,
  VOIDED: Colors.errorContainer,
};

/**
 * One commuter in the roster.
 *
 * Privacy shape (brief §79): the row renders the server's projection only —
 * a display name, initials, an approximate area and that person's own kobo
 * figures. `riderId`, phone numbers and exact addresses are dropped in
 * `pooling.api.ts` before a row is built, so they cannot reach this component
 * even if a future response includes them.
 */
export default function PoolingParticipantRow({ row, onPress, actionLabel }: Props) {
  const Body = onPress ? Pressable : View;
  return (
    <Body
      style={styles.row}
      {...(onPress ? { onPress, accessibilityRole: 'button' as const } : {})}
      testID={`pool-participant-${row.id}`}
    >
      <View style={styles.avatar}>
        <Text style={styles.avatarText}>{row.initials || '•'}</Text>
      </View>

      <View style={styles.identity}>
        <Text style={styles.name} numberOfLines={1}>
          {row.name}
          {row.isMe ? ' (you)' : ''}
          {row.role === 'primary' ? ' · host' : ''}
        </Text>
        {/* Approximate area only. There is no address field on a row by design. */}
        <Text style={styles.meta} numberOfLines={1}>
          {row.area || 'Area not shared'} · {STATE_LABEL[row.state]}
        </Text>
        {row.state === 'APPROVED' && row.paymentMethod === 'cash' ? (
          <Text style={styles.cash}>Pay in cash at handover</Text>
        ) : null}
      </View>

      <View style={styles.money}>
        <Text style={styles.due}>{formatNaira(row.dueKobo)}</Text>
        <Text style={styles.share}>
          {row.role === 'primary'
            ? `share ${formatNaira(row.shareKobo)}`
            : `+ ${formatNaira(row.bonusKobo)} bonus`}
        </Text>
        <View style={[styles.badge, { backgroundColor: STATE_BG[row.state] }]}>
          <Text style={[styles.badgeText, { color: STATE_TONE[row.state] }]}>{STATE_LABEL[row.state]}</Text>
        </View>
        {actionLabel ? <Text style={styles.action}>{actionLabel}</Text> : null}
      </View>
    </Body>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceContainerLowest,
    gap: Spacing.sm,
  },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: Radius.full,
    backgroundColor: Colors.surfaceContainerHigh,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { ...Typography.labelMd, color: Colors.onSurface },
  identity: { flex: 1 },
  name: { ...Typography.labelLg, color: Colors.onSurface },
  meta: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: 2 },
  cash: { ...Typography.labelSm, color: Colors.onWarning, marginTop: 2 },
  money: { alignItems: 'flex-end', gap: 2 },
  due: { ...Typography.labelLg, color: Colors.onSurface },
  share: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  badge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: Radius.full, marginTop: 2 },
  badgeText: { ...Typography.labelSm },
  action: { ...Typography.labelSm, color: Colors.secondary, marginTop: 2 },
});
