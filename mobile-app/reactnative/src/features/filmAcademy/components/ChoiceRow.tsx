import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { T, base } from '../studio';
import { Glyph, type GlyphName } from '../icons';

/**
 * The design's single-select row (`s.choice` / `s.choiceOn`): 12 padding, radius
 * 12, `T.border` hairline, 10 gap, 9 bottom margin, 48 min height; the selected
 * row lifts to `T.choiceOnBg` with a primary border and a filled radio at the
 * trailing edge — exactly the payment-method and outcome rows on the prototype's
 * Pay-tuition screen. `icon` adds the leading glyph the method rows carry.
 *
 * `disabled` is the frozen-paper state (an exam attempt past its close, a method
 * the server will not accept). It is real disabled state, not a dimmed face: the
 * Pressable takes `disabled`, so no press reaches `onPress`, and
 * `accessibilityState` carries `disabled` so a screen reader says "dimmed" rather
 * than offering a control that does nothing. The radio keeps its silhouette —
 * selected rows stay filled, so a graded paper still reads as what was chosen.
 */
export function ChoiceRow({ label, sub, selected, onPress, icon, disabled = false }: {
  label: string; sub?: string; selected: boolean; onPress: () => void; icon?: GlyphName;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [base.choice, pressed && !disabled && styles.pressed, selected && base.choiceOn, disabled && styles.disabled]}
    >
      {/* Both marks are the design's own 21px `Icon` (App.js:10 is the default the
          payment rows at App.js:64 draw with, and neither passes a size). The
          leading glyph takes the default colour too — `T.purple`, the deep indigo
          the prototype uses — because selection is already carried by the row fill,
          the primary border and the radio; tinting the glyph as well is a fourth
          signal the design does not have. */}
      {icon ? <Glyph name={icon} /> : null}
      <View style={styles.copy}>
        <Text style={base.label}>{label}</Text>
        {sub ? <Text style={[styles.sub, selected && styles.subOn]}>{sub}</Text> : null}
      </View>
      <Glyph name={selected ? 'radio' : 'radioOff'} color={T.primary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pressed: base.pressed,
  // The prototype has no disabled row, so the veil is the design's own disabled
  // button veil (App.js:15) rather than a grey the design never picks — the same
  // value `Button` uses, so one dim level means one thing across the module.
  disabled: base.disabledVeil,
  copy: { flex: 1, minWidth: 0, gap: 2 },
  sub: { color: T.muted, fontSize: 12, lineHeight: 17 },
  // IM-4 (WCAG 1.4.3): the sub line is small normal text, and `T.muted` over the
  // selected surface measures under the 4.5:1 floor, so a selected row paints it
  // with the brand token instead. The design's selected fill (T.choiceOnBg,
  // #FAF8FF) is lighter than the lavender this was first pinned against, so the
  // pair clears the floor with more room than before; the guard in
  // tests/unit/filmAcademy/choice-row-contrast.spec.ts still holds.
  // `T.primary`, not `AcademyColors.primary`: same hex, and the studio barrel is
  // the only colour import a kit component is allowed (spec §6).
  subOn: { color: T.primary },
});
