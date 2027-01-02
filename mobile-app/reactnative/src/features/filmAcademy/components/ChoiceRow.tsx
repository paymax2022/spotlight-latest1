import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';
import { T, base } from '../studio';
import { Glyph, type GlyphName } from '../icons';

/**
 * The design's single-select row (`s.choice` / `s.choiceOn`): 12 padding, radius
 * 12, `T.border` hairline, 10 gap, 9 bottom margin, 48 min height; the selected
 * row lifts to `T.choiceOnBg` with a primary border and a filled radio at the
 * trailing edge — exactly the payment-method and outcome rows on the prototype's
 * Pay-tuition screen. `icon` adds the leading glyph the method rows carry.
 */
export function ChoiceRow({ label, sub, selected, onPress, icon }: {
  label: string; sub?: string; selected: boolean; onPress: () => void; icon?: GlyphName;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={({ pressed }) => [base.choice, pressed && styles.pressed, selected && base.choiceOn]}
    >
      {icon ? <Glyph name={icon} size={19} color={selected ? T.pressed : T.muted} /> : null}
      <View style={styles.copy}>
        <Text style={base.label}>{label}</Text>
        {sub ? <Text style={[styles.sub, selected && styles.subOn]}>{sub}</Text> : null}
      </View>
      <Glyph name={selected ? 'radio' : 'radioOff'} size={19} color={T.primary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.85 },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  sub: { color: T.muted, fontSize: 12, lineHeight: 17 },
  // IM-4 (WCAG 1.4.3): the sub line is small normal text, and `T.muted` over the
  // selected surface measures under the 4.5:1 floor, so a selected row paints it
  // with the brand token instead. The design's selected fill (T.choiceOnBg,
  // #FAF8FF) is lighter than the lavender this was first pinned against, so the
  // pair clears the floor with more room than before; the guard in
  // tests/unit/filmAcademy/choice-row-contrast.spec.ts still holds.
  subOn: { color: AcademyColors.primary },
});
