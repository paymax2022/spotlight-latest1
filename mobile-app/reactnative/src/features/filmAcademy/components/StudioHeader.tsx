import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { Glyph } from '../icons';
import { T, base } from '../studio';

/**
 * The academy wordmark lockup — "spotlight" at 25/900 with a tracking of -1.4,
 * the violet parallelogram riding its baseline, and "Film Academy" beneath it.
 * The design shows this only on the entry screens; a titled screen gets a
 * centred heading instead (see StudioHeader).
 */
export function BrandLockup() {
  return (
    <View>
      <View style={base.row}>
        <Text style={base.wordmark}>spotlight</Text>
        <View style={base.brandMark} />
      </View>
      <Text style={base.subbrand}>Film Academy</Text>
    </View>
  );
}

/**
 * Screen chrome, exactly as the prototype composes it: a back chevron whenever
 * the screen has a parent, the brand lockup on the un-titled screens, a centred
 * 16/800 heading elsewhere, and the notification bell pinned right on every
 * screen. Both buttons are the 42px lavender wells.
 */
export function StudioHeader({ title, onBack, onBell }: {
  title?: string;
  onBack?: () => void;
  onBell?: () => void;
}) {
  return (
    <View style={base.header}>
      {onBack ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back"
          onPress={onBack}
          hitSlop={6}
          style={({ pressed }) => [base.iconButton, pressed && styles.pressed]}
        >
          <Glyph name="back" />
        </Pressable>
      ) : null}
      {title ? <Text style={base.heading}>{title}</Text> : <BrandLockup />}
      {onBell ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Notifications"
          onPress={onBell}
          hitSlop={6}
          style={({ pressed }) => [base.iconButton, pressed && styles.pressed]}
        >
          <Glyph name="bell" />
        </Pressable>
      ) : (
        <View style={styles.spacer} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.78 },
  // Keeps the lockup balanced when a screen has no bell to sit against.
  spacer: { width: 42 },
});
