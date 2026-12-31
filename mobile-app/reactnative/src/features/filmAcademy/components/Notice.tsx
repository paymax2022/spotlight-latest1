import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Info from 'lucide-react-native/icons/info';
import CheckCircle2 from 'lucide-react-native/icons/circle-check';
import TriangleAlert from 'lucide-react-native/icons/triangle-exclamation-point';
import { AcademyColors } from '@/constants/tokens';

// The three functional tints are outside the D4 brand palette on purpose: they
// carry meaning (fine / watch this / blocked), not decoration.
const TONES = {
  info: { bg: AcademyColors.lavender, fg: AcademyColors.primary },
  success: { bg: '#EAF6EC', fg: '#1E7A34' },
  warn: { bg: '#FDF3E7', fg: '#9A5B12' },
} as const;

/** Inline status strip; announced as an alert so a state change reads aloud. */
export function Notice({ tone, text }: { tone: 'info' | 'success' | 'warn'; text: string }) {
  const tint = TONES[tone];
  return (
    <View style={[styles.base, { backgroundColor: tint.bg }]} accessibilityRole="alert">
      {tone === 'info' ? <Info size={18} color={tint.fg} /> : null}
      {tone === 'success' ? <CheckCircle2 size={18} color={tint.fg} /> : null}
      {tone === 'warn' ? <TriangleAlert size={18} color={tint.fg} /> : null}
      <Text style={[styles.text, { color: tint.fg }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    minHeight: 44,
  },
  text: { flex: 1, fontSize: 13, fontWeight: '600', lineHeight: 19 },
});
