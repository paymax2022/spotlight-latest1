import ArrowDownToLine from 'lucide-react-native/icons/arrow-down-to-line';
import ArrowUpFromLine from 'lucide-react-native/icons/arrow-up-from-line';
import HandCoins from 'lucide-react-native/icons/hand-coins';
import Receipt from 'lucide-react-native/icons/receipt';
import Split from 'lucide-react-native/icons/split';
import Users from 'lucide-react-native/icons/users';
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { SocialColors, formatNaira } from '../constants/social.constants';
import type { ActivityItem, ActivityKind } from '../types';

const KIND_META: Record<ActivityKind, { Icon: typeof HandCoins; verb: string; sign: '+' | '-' | '' }> = {
  received: { Icon: ArrowDownToLine,  verb: 'From',     sign: '+' },
  sent:     { Icon: ArrowUpFromLine,  verb: 'To',       sign: '-' },
  request:  { Icon: HandCoins,        verb: 'Requested',sign: '' },
  split:    { Icon: Split,            verb: 'Split',    sign: '' },
  pool:     { Icon: Users,            verb: 'Pool',     sign: '' },
  // A kind this build doesn't know yet (the backend grows the feed first).
  // Renders the amount honestly with no verb rather than blanking the row or
  // crashing on an undefined lookup.
  other:    { Icon: Receipt,          verb: 'Activity', sign: '' },
};

export default function ActivityRow({ item, onPress }: { item: ActivityItem; onPress?: () => void }) {
  // Belt and braces for a value that bypassed the API-layer vocabulary map.
  const meta = KIND_META[item.kind] ?? KIND_META.other;
  const declined = item.status === 'declined';
  const pending = item.status === 'pending';
  const amountColor = item.kind === 'received' ? SocialColors.ok : SocialColors.text;

  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}>
      <View style={[styles.iconBox, { backgroundColor: item.avatarColor + '22' }]}>
        <meta.Icon size={18} color={item.avatarColor} strokeWidth={2} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.title} numberOfLines={1}>{meta.verb} {item.counterparty}</Text>
        <Text style={styles.sub} numberOfLines={1}>
          {item.note ? `${item.note} · ` : ''}{new Date(item.createdAtISO).toLocaleDateString()}
        </Text>
      </View>
      <View style={{ alignItems: 'flex-end', gap: 2 }}>
        <Text style={[styles.amount, { color: declined ? SocialColors.muted : amountColor }, declined && styles.struck]}>
          {meta.sign}{formatNaira(item.amountKobo)}
        </Text>
        {pending ? <Text style={styles.pending}>Pending</Text> : declined ? <Text style={styles.declined}>Declined</Text> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.sm },
  iconBox: { width: 42, height: 42, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center' },
  title: { ...Typography.labelLg, color: SocialColors.text },
  sub: { ...Typography.bodySm, color: SocialColors.muted },
  amount: { ...Typography.labelLg },
  struck: { textDecorationLine: 'line-through' },
  pending: { ...Typography.caption, color: SocialColors.warnText },
  declined: { ...Typography.caption, color: SocialColors.danger },
});
