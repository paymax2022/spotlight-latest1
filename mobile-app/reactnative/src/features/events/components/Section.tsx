import ChevronRight from 'lucide-react-native/icons/chevron-right';
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Typography, Spacing } from '@/constants/tokens';
import { EventsInk } from '../design/tokens';

/**
 * The kit's `.title` row — a section heading with an optional right-hand action
 * that says what it does ("See all", "Clear all"), never a bare chevron.
 */
interface Props {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Keeps the rail's own top rhythm (the kit uses margin-top:18px). */
  style?: object;
}

export default function Section({ title, actionLabel, onAction, style }: Props) {
  return (
    <View style={[styles.row, style]}>
      <Text style={styles.title} numberOfLines={1}>{title}</Text>
      {actionLabel && onAction ? (
        <Pressable onPress={onAction} hitSlop={8} accessibilityRole="button" accessibilityLabel={`${actionLabel}: ${title}`} style={styles.action}>
          <Text style={styles.actionText}>{actionLabel}</Text>
          <ChevronRight size={15} color={EventsInk.accent} strokeWidth={2.2} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', marginTop: Spacing.md, marginBottom: Spacing.sm, minHeight: 42 },
  title: { ...Typography.titleLg, color: EventsInk.text, flexShrink: 1 },
  action: { flexDirection: 'row', alignItems: 'center', marginLeft: Spacing.sm, paddingVertical: Spacing.xs },
  actionText: { ...Typography.labelMd, color: EventsInk.accent },
});
