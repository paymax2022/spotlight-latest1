import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { T, base } from '../studio';

// The prototype paints the 85px circle with two fills only: the success tint
// (#E6F7EE — the palette's successBg) and lavender for everything else, with the
// glyph in green or violet. Screens pair the glyph with the tone, so the ring
// says what happened before any word is read.
const TONE_BG = {
  success: T.successBg,
  pending: T.lavender,
  fail: T.lavender,
} as const;

/** Full-panel outcome for the payment / verification screens, actions below. */
export function ResultState({ icon, tone, title, body, children }: {
  icon: React.ReactNode; tone: 'success' | 'pending' | 'fail';
  title: string; body: string; children?: React.ReactNode;
}) {
  return (
    <View style={styles.wrap}>
      <View style={[base.resultCircle, { backgroundColor: TONE_BG[tone] }]}>{icon}</View>
      <Text accessibilityRole="header" style={base.title}>{title}</Text>
      <Text style={[base.muted, styles.body]}>{body}</Text>
      {children ? <View style={styles.actions}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', paddingVertical: 24, gap: 12 },
  body: { textAlign: 'center', alignSelf: 'stretch' },
  actions: { marginTop: 12, alignSelf: 'stretch', gap: 10 },
});
