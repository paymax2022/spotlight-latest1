import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { KitColor, KitShape, KitType } from '@/constants/welcomeKit';
import { distributeOtpInput, nextOtpFocus } from '@/features/auth/otp';

/**
 * `.codewrap` — the kit's verification-code grid (styles.css:178-182).
 *
 * Six cells, `repeat(6,1fr)` with a 7px gap, each 60 tall, 14 rounded, 1px `--line` on `--muted`,
 * holding Manrope 700 at 1.5rem. Two accents: `.current` puts the brand border on the cell waiting for
 * the next digit, and `:focus-within` draws one 2px brand ring at 4px offset around the *whole* grid,
 * because the kit treats the code as a single field — its markup is one invisible `<input>` laid over
 * six display-only `<span>`s (app.js:119).
 *
 * This port keeps that single-field feel and takes the app's own distribution rules from
 * src/features/auth/otp: one `TextInput` per cell, because paste and iOS autofill deliver the whole
 * code into whichever cell has focus and `distributeOtpInput` is what spreads it onward (and what the
 * unit tests in tests/unit/features/auth cover). The cell count comes from `length`, so a project that
 * issues eight-digit code gets eight cells; the kit's fixed six-column grid is the same shape at any
 * count once the cells are `flex: 1`.
 *
 * No business logic lives here: the parent owns the array and decides what a complete code means.
 */

export interface KitCodeHandle {
  /** Put the caret in one cell — after a rejected code, back to the start. */
  focus: (index?: number) => void;
}

interface Props {
  length: number;
  value: string[];
  /** Called with the whole next array, plus the cell the edit started in. */
  onChange: (next: string[], index: number) => void;
  testID?: string;
}

const KitCode = forwardRef<KitCodeHandle, Props>(function KitCode(
  { length, value, onChange, testID },
  ref,
) {
  const inputs = useRef<(TextInput | null)[]>([]);
  const [focusedAt, setFocusedAt] = useState(-1);

  useImperativeHandle(ref, () => ({ focus: (index = 0) => inputs.current[index]?.focus() }), []);

  // `.codewrap .current` is `i===t.value.length` in app.js:315 — the first empty cell, which stops
  // existing once the code is whole.
  const cursor = value.findIndex((digit) => !digit);

  return (
    <View style={styles.wrap} testID={testID}>
      {value.slice(0, length).map((digit, i) => (
        <TextInput
          key={i}
          ref={(r) => { inputs.current[i] = r; }}
          style={[styles.cell, cursor === i && styles.cellCurrent]}
          value={digit}
          onChangeText={(text) => {
            const next = distributeOtpInput(value, i, text);
            onChange(next, i);
            if (text) inputs.current[nextOtpFocus(next, i)]?.focus();
          }}
          onKeyPress={({ nativeEvent }) => {
            // Backspace on an empty cell walks back one, which is how a person fixes a mistyped digit
            // they have already scrolled past.
            if (nativeEvent.key === 'Backspace' && !digit && i > 0) inputs.current[i - 1]?.focus();
          }}
          onFocus={() => setFocusedAt(i)}
          onBlur={() => setFocusedAt(-1)}
          keyboardType="number-pad"
          maxLength={length}
          selectTextOnFocus
          accessibilityLabel={`Digit ${i + 1} of ${length}`}
          testID={testID ? `${testID}-cell-${i}` : undefined}
        />
      ))}
      {focusedAt >= 0 ? <View pointerEvents="none" style={styles.ring} /> : null}
    </View>
  );
});

const styles = StyleSheet.create({
  // `.codewrap{margin:29px 0 12px}` — the 29 is the gap under the sheet's lead paragraph.
  wrap: {
    flexDirection: 'row',
    gap: KitShape.codeGap,
    marginTop: KitShape.codeTopGap,
    marginBottom: KitShape.codeBottomGap,
  },
  cell: {
    flex: 1,
    height: KitShape.codeCellHeight,
    borderRadius: KitShape.codeCellRadius,
    borderWidth: KitShape.codeCellBorder,
    borderColor: KitColor.line,
    backgroundColor: KitColor.muted,
    ...KitType.codeCell,
    color: KitColor.ink,
    textAlign: 'center',
    textAlignVertical: 'center',
    padding: 0,
  },
  cellCurrent: { borderColor: KitColor.brand },
  // An outset CSS outline draws its radius at border-radius + offset.
  ring: {
    position: 'absolute',
    top: -KitShape.codeRingOffset,
    left: -KitShape.codeRingOffset,
    right: -KitShape.codeRingOffset,
    bottom: -KitShape.codeRingOffset,
    borderRadius: KitShape.codeCellRadius + KitShape.codeRingOffset,
    borderWidth: KitShape.codeRingWidth,
    borderColor: KitColor.brand,
  },
});

export default KitCode;
