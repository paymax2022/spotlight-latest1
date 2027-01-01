import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';

// Functional tints (not brand decoration): the ring says what happened before any
// word is read. Screens pair the glyph with it — CheckCircle2 in #1E7A34, Clock in
// AcademyColors.primary, XCircle in #B42318.
const TONE_BG = {
  success: '#EAF6EC',
  pending: AcademyColors.lavender,
  fail: '#FDECEC',
} as const;

/** Full-panel outcome for payment / verification screens, with its actions below. */
export function ResultState({ icon, tone, title, body, children }: {
  icon: React.ReactNode; tone: 'success' | 'pending' | 'fail';
  title: string; body: string; children?: React.ReactNode;
}) {
  return (
    <View style={styles.wrap}>
      <View style={[styles.circle, { backgroundColor: TONE_BG[tone] }]}>{icon}</View>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.body}>{body}</Text>
      {children ? <View style={styles.actions}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', paddingVertical: 32, paddingHorizontal: 20, gap: 10 },
  circle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { color: AcademyColors.ink, fontSize: 20, fontWeight: '700', textAlign: 'center' },
  body: { color: AcademyColors.muted, fontSize: 14, lineHeight: 21, textAlign: 'center' },
  actions: { marginTop: 24, alignSelf: 'stretch', gap: 12 },
});
