import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { T, base } from '../studio';

/** Nothing-to-show panel — the prototype's `empty` block: 36px vertical padding,
 * centred, 12px gaps, with the caller's recovery action underneath. */
export function EmptyState({ title, body, icon, action }: {
  title: string; body: string; icon?: React.ReactNode; action?: React.ReactNode;
}) {
  return (
    <View style={base.empty}>
      {icon ?? null}
      <Text style={styles.title}>{title}</Text>
      <Text style={[base.muted, styles.body]}>{body}</Text>
      {action ? <View style={styles.action}>{action}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  title: { color: T.ink, fontSize: 16, fontWeight: '800', letterSpacing: -0.2, textAlign: 'center' },
  body: { fontSize: 13, textAlign: 'center', maxWidth: 300 },
  action: { marginTop: 4, alignSelf: 'stretch' },
});
