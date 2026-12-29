import Check from 'lucide-react-native/icons/check';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { Colors, Radius, Spacing, Typography } from '@/constants/tokens';

/**
 * A consent tickbox, shared by the two choices on the sign-up screen.
 *
 * Why a component and not two inline Pressables: the two boxes mean different things —
 * one is a condition of using the app, the other is permission to message — and the only
 * thing that must never differ is how they behave. Same hit target, same announced state,
 * same way of saying "this one is required and you have not ticked it". A hand-rolled copy
 * drifts: the second box usually loses its error slot first.
 *
 * `accessibilityRole="checkbox"` is load-bearing twice over. Screen readers announce
 * "checkbox, not checked", which is the whole point of a consent control; and on web
 * react-native-web maps it to role="checkbox", which is what lets
 * tests/e2e/auth/signup.spec.ts address the box by role instead of by a testID that a
 * future refactor can rename freely.
 */

interface Props {
  checked: boolean;
  onToggle: (next: boolean) => void;
  /** The sentence next to the box. A ReactNode so it can carry its own links. */
  label: React.ReactNode;
  /** Renders the box in the error colour and shows this line under the label. */
  error?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export default function ConsentToggle({ checked, onToggle, label, error, testID, style }: Props) {
  return (
    <View style={[styles.wrap, style]}>
      <Pressable
        onPress={() => onToggle(!checked)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked }}
        accessibilityLabel={typeof label === 'string' ? label : undefined}
        testID={testID}
        hitSlop={8}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <View style={[styles.box, checked && styles.boxChecked, !checked && Boolean(error) && styles.boxError]}>
          {checked ? <Check size={15} color={Colors.onPrimary} strokeWidth={3.2} /> : null}
        </View>
        <Text style={[styles.label, error ? styles.labelError : styles.labelQuiet]}>{label}</Text>
      </Pressable>
      {error ? (
        <Text style={styles.error} testID={testID ? `${testID}-error` : undefined}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%' },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, paddingVertical: 6 },
  pressed: { opacity: 0.75 },
  box: {
    width: 22,
    height: 22,
    borderRadius: Radius.sm + 2,
    borderWidth: 1.5,
    borderColor: Colors.outline,
    backgroundColor: Colors.surfaceContainerLowest,
    alignItems: 'center',
    justifyContent: 'center',
    // The box and the first line of copy sit on the same optical centre, not the same
    // top edge: labelSm has 16px of line height over 12px of glyph.
    marginTop: 1,
  },
  boxChecked: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  boxError: { borderColor: Colors.error },
  label: { ...Typography.labelSm, flex: 1 },
  labelQuiet: { color: Colors.onSurfaceVariant },
  labelError: { color: Colors.error },
  // Indented to the text, not to the box: the error explains the sentence, not the square.
  error: { ...Typography.caption, color: Colors.error, marginLeft: 22 + Spacing.sm, marginTop: -2 },
});
