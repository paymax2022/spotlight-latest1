import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import Check from 'lucide-react-native/icons/check';
import { AcademyColors } from '@/constants/tokens';

/** Single-select option (plan / payment method / format). */
export function ChoiceRow({ label, sub, selected, onPress }: {
  label: string; sub?: string; selected: boolean; onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed, selected && styles.selected]}
    >
      <View style={[styles.circle, selected && styles.circleOn]}>
        {selected ? <Check size={14} color="#FFFFFF" /> : null}
      </View>
      <View style={styles.copy}>
        <Text style={styles.label}>{label}</Text>
        {sub ? <Text style={[styles.sub, selected && styles.subOn]}>{sub}</Text> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 44,
    borderRadius: 12,
    padding: 12,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: AcademyColors.lavender,
  },
  selected: { borderColor: AcademyColors.primary, backgroundColor: AcademyColors.lavender },
  pressed: { backgroundColor: AcademyColors.cloud },
  circle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: AcademyColors.muted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  circleOn: { borderColor: AcademyColors.primary, backgroundColor: AcademyColors.primary },
  copy: { flex: 1, minWidth: 0 },
  label: { color: AcademyColors.ink, fontSize: 15, fontWeight: '600' },
  sub: { color: AcademyColors.muted, fontSize: 13, marginTop: 2 },
  // IM-4 (WCAG 1.4.3): the sub line is 13px normal text, and over the selected
  // surface `lavender` the muted token measures 4.272:1 — below the 4.5:1 floor.
  // Selected rows paint it primary instead (4.864:1 on lavender). Unselected rows
  // keep muted on the white card, which measures above the floor. Pinned by
  // tests/unit/filmAcademy/choice-row-contrast.spec.ts.
  subOn: { color: AcademyColors.primary },
});
