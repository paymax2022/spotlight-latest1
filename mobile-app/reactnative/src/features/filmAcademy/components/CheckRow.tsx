import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import Check from 'lucide-react-native/icons/check';
import { AcademyColors } from '@/constants/tokens';

/** Binary agreement / opt-in row; the whole row is the touch target. */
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
      <View style={[styles.box, checked && styles.boxOn]}>
        {checked ? <Check size={15} color="#FFFFFF" /> : null}
      </View>
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    minHeight: 44,
    paddingVertical: 10,
  },
  pressed: { backgroundColor: AcademyColors.cloud },
  box: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: AcademyColors.muted,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  boxOn: { backgroundColor: AcademyColors.primary, borderColor: AcademyColors.primary },
  label: { flex: 1, color: AcademyColors.ink, fontSize: 15, lineHeight: 21 },
});
