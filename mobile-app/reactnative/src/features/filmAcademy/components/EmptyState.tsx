import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';

/** Nothing-to-show panel; the caller supplies the recovery action, if any. */
export function EmptyState({ title, body, action }: {
  title: string; body: string; action?: React.ReactNode;
}) {
  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.body}>{body}</Text>
      {action ? <View style={styles.action}>{action}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', paddingVertical: 36, paddingHorizontal: 20, gap: 8 },
  title: { color: AcademyColors.ink, fontSize: 16, fontWeight: '600', textAlign: 'center' },
  body: { color: AcademyColors.muted, fontSize: 14, lineHeight: 21, textAlign: 'center' },
  action: { marginTop: 16, alignSelf: 'stretch' },
});
