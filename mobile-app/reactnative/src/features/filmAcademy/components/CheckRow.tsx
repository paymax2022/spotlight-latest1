import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { T, base } from '../studio';
import { Glyph } from '../icons';

/**
 * The design's agreement row (checkout, "I have reviewed the … conditions"):
 * the 22px radius-6 `s.check` box, filled violet with a 17px white check when
 * ticked, and the `T.muted` 12/18 copy beside it. The whole row is the target.
 */
export function CheckRow({ checked, onPress, label }: {
  checked: boolean; onPress: () => void; label: string;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={[base.check, checked && styles.boxOn]}>
        {checked ? <Glyph name="check" size={17} color={T.white} /> : null}
      </View>
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, minHeight: 44, paddingVertical: 8 },
  pressed: { opacity: 0.78 },
  boxOn: { backgroundColor: T.primary, borderColor: T.primary },
  label: { flex: 1, color: T.muted, fontSize: 12, lineHeight: 18 },
});
