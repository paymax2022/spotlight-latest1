import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { T, base } from '../studio';

/**
 * Inline explanation box — the prototype's `Info`. Text-only by design: the
 * tint carries the meaning, an icon would compete with the copy. `warn` is the
 * tone the prototype never needed (every demo state was reachable); it borrows
 * the box shape, stays in the same 12/19 type, and takes a kit token
 * (`T.warn*`) so a screen never brings its own amber.
 *
 * There is deliberately no `fail` tone. A terminal failure is not a box — it is
 * the screen's outcome, and `ResultState` owns it (with `T.fail*`); Notice says
 * "this needs your attention", ResultState says "this ended".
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
  warn: { backgroundColor: T.warnBg, borderColor: T.warnBorder },
  warnText: { color: T.warnText },
});
