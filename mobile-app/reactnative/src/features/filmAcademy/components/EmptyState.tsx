import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { base } from '../studio';

/** Nothing-to-show panel — the prototype's `empty` block: 36px vertical padding,
 * centred, 12px gaps, with the caller's recovery action underneath. The design
 * spells both of its empty states (`App.js:69` "Your story begins here",
 * `App.js:83` "All caught up") with a full `<Title>` over a centred `<Muted>`, so
 * the headline is the page-level 27/800 — a smaller one is a different voice from
 * the screen it sits on, and the empty state IS the screen in those cases. */
export function EmptyState({ title, body, icon, action }: {
  title: string; body: string; icon?: React.ReactNode; action?: React.ReactNode;
}) {
  return (
    <View style={base.empty}>
      {icon ?? null}
      <Text style={[base.title, styles.title]}>{title}</Text>
      <Text style={[base.muted, styles.body]}>{body}</Text>
      {action ? <View style={styles.action}>{action}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // Only the centring and the measure are ours; the type is `base.title` /
  // `base.muted` unchanged. `maxWidth` has no prototype counterpart — the demo is
  // a fixed phone width — but this app also renders in a wide web column, and an
  // uncapped centred sentence there reads as a line break in the wrong place.
  title: { textAlign: 'center' },
  body: { textAlign: 'center', maxWidth: 300 },
  action: { marginTop: 4, alignSelf: 'stretch' },
});
