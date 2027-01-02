import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { T, base } from '../studio';

/**
 * Inline explanation box — the prototype's `Info`. Text-only by design: the
 * tint carries the meaning, an icon would compete with the copy. `warn` is the
 * one tone the prototype never needed (it had no failure states); it borrows
 * the box shape and stays in the same 12/19 type.
 */
export function Notice({ tone = 'info', text }: {
  tone?: 'info' | 'success' | 'warn'; text: string;
}) {
  return (
    <View
      accessibilityRole="alert"
      style={[base.notice, tone === 'success' && styles.success, tone === 'warn' && styles.warn]}
    >
      <Text style={[base.noticeText, tone === 'success' && styles.successText, tone === 'warn' && styles.warnText]}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  success: { backgroundColor: T.successBg, borderColor: T.successBorder },
  successText: { color: T.green },
  warn: { backgroundColor: '#FDF3E7', borderColor: '#F1DCC2' },
  warnText: { color: '#8A4B10' },
});
