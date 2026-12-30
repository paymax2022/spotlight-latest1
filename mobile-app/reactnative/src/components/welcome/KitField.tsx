import Eye from 'lucide-react-native/icons/eye';
import EyeOff from 'lucide-react-native/icons/eye-off';
import React, { useId, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { TextInputProps } from 'react-native';
import { KitColor, KitShape, KitType } from '@/constants/welcomeKit';

/**
 * The kit's text field — `.field`, `.field input` and `.entry` from styles.css:145-151.
 *
 * The API mirrors src/components/TextInputField (it extends TextInputProps and adds
 * label/error/secure) so a screen can move to the kit by changing an import, but the rendering
 * follows the kit and not the app: a tinted `--muted` fill with a hairline border instead of the
 * design system's surface colour, a 3px `--soft` ring drawn *outside* the box on focus, and
 * leading/trailing slots only where the kit has them (`.entry` with `.dial` or `.round`) rather
 * than a general `leftIcon`.
 *
 * Vertical rhythm is written as top margins only. CSS collapses adjacent margins, so
 * `.field{margin:15px 0 6px}` followed by `.field{margin:15px…}` renders as one 15px gap; React
 * Native does not collapse, so the 6px bottom is left out and each block carries its own top
 * gap. The result matches the kit rather than the stylesheet line by line.
 */

interface Props extends TextInputProps {
  label?: string;
  error?: string;
  /**
   * `small#strength` — the one line the kit puts between the box and the next block, at 7px below.
   * It is a hint about what the value must be ("Use at least 8 characters"), not a validation message,
   * which is why it stays visible while the field is empty and never turns red.
   */
  hint?: string;
  /** Password field: adds the kit's 44px round reveal button inside the entry. */
  secure?: boolean;
  /** Something that belongs inside the box, left of the text — the phone dial. */
  leading?: React.ReactNode;
  testID?: string;
  errorTestID?: string;
}

export default function KitField({
  label,
  error,
  hint,
  secure,
  leading,
  style,
  testID,
  errorTestID,
  accessibilityLabel,
  editable = true,
  multiline,
  onFocus,
  onBlur,
  ...inputProps
}: Props) {
  const inputRef = useRef<TextInput>(null);
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const errored = Boolean(error);
  // The kit's field is `<label class="field">Label<input></label>`, so the text is the input's
  // accessible name by markup alone. React Native has no such element, so the association is
  // written out: the Text gets an id and the TextInput points at it. useId's token is colon-
  // delimited — fine for getElementById, not for a CSS selector — so it is sanitised here.
  const uid = `kit-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const labelId = uid;
  const hintId = `${uid}-hint`;
  // The kit leaves `#strength` unassociated with its input, so a screen reader never hears the
  // policy. Describing the field with it costs nothing visually and fixes that, so this port does.
  const labelledBy = accessibilityLabel || (!label && !hint)
    ? undefined
    : [label ? labelId : null, hint ? hintId : null].filter(Boolean) as string[];

  // `.entry` (a box with something beside the input) versus a bare `.field input`. The reveal
  // button makes a password an entry even when there is no leading control.
  const isEntry = Boolean(leading) || Boolean(secure);

  return (
    <View style={styles.wrapper}>
      {label ? (
        <Text style={styles.label} nativeID={labelId}>
          {label}
        </Text>
      ) : null}

      <View style={styles.boxOuter}>
        <Pressable
          // The kit makes the whole box the tap target (`label.field` wraps the input); an empty
          // area that does not focus the keyboard reads as a dead control.
          onPress={() => inputRef.current?.focus()}
          disabled={!editable}
          style={[
            styles.box,
            multiline && styles.boxMultiline,
            focused && styles.boxFocused,
            errored && styles.boxErrored,
          ]}
          accessibilityLabel={label}
          // The box is a tap target for focus, not an element with its own meaning — the TextInput
          // inside it carries the label. Announcing both would read the field twice.
          accessible={false}
        >
          {leading}
          <TextInput
            ref={inputRef}
            {...inputProps}
            testID={testID}
            accessibilityLabel={accessibilityLabel}
            accessibilityLabelledBy={labelledBy}
            multiline={multiline}
            editable={editable}
            secureTextEntry={secure && !revealed}
            onFocus={(event) => {
              setFocused(true);
              onFocus?.(event);
            }}
            onBlur={(event) => {
              setFocused(false);
              onBlur?.(event);
            }}
            style={[styles.input, isEntry && styles.inputEntry, multiline && styles.inputMultiline, style]}
            placeholderTextColor={KitColor.sub}
            // No accessibilityRole: ViewAccessibility.d.ts has no "textbox", and "text" would announce an
            // editable field as static text on TalkBack. The kit relies on the browser's native input
            // role, and RN's TextInput supplies the platform equivalent itself.
            accessibilityState={editable ? undefined : { disabled: true }}
          />
          {secure ? (
            <Pressable
              onPress={() => setRevealed((value) => !value)}
              style={styles.round}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel={revealed ? 'Hide password' : 'Show password'}
              testID={testID ? `${testID}-reveal` : undefined}
            >
              {/* `round('reveal','Eye',…)` → a 21px lucide Eye in a 44px circle, in --ink. */}
              {revealed ? <EyeOff size={21} color={KitColor.ink} /> : <Eye size={21} color={KitColor.ink} />}
            </Pressable>
          ) : null}
        </Pressable>

        {focused ? (
          // `box-shadow:0 0 0 3px var(--soft)` — a ring outside the border, so it must not take
          // layout space the way a border would.
          <View pointerEvents="none" style={styles.ring} />
        ) : null}
      </View>

      {hint ? (
        <Text style={styles.hint} nativeID={hintId} testID={testID ? `${testID}-hint` : undefined}>
          {hint}
        </Text>
      ) : null}

      {error ? (
        <Text style={styles.error} testID={errorTestID ?? (testID ? `${testID}-error` : undefined)}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { width: '100%' },
  label: { ...KitType.fieldLabel, color: KitColor.ink, marginTop: KitShape.fieldTopGap, marginBottom: KitShape.labelGap },
  boxOuter: { position: 'relative' },
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: KitShape.inputHeight,
    borderRadius: KitShape.inputRadius,
    borderWidth: KitShape.inputBorder,
    borderColor: KitColor.line,
    backgroundColor: KitColor.muted,
    paddingHorizontal: KitShape.inputPadH,
  },
  boxMultiline: { alignItems: 'stretch', paddingVertical: 12 },
  boxFocused: { borderColor: KitColor.brand },
  boxErrored: { borderColor: KitColor.error },
  ring: {
    position: 'absolute',
    top: -KitShape.focusRing,
    left: -KitShape.focusRing,
    right: -KitShape.focusRing,
    bottom: -KitShape.focusRing,
    borderRadius: KitShape.inputRadius + KitShape.focusRing,
    borderWidth: KitShape.focusRing,
    borderColor: KitColor.soft,
  },
  input: {
    flex: 1,
    ...KitType.body,
    color: KitColor.ink,
    padding: 0,
    minHeight: KitShape.inputHeight,
  },
  // `.entry input{flex:1;padding:0;min-height:49px;background:none;border:0}`
  inputEntry: { minHeight: KitShape.entryInputHeight },
  inputMultiline: { minHeight: 96, textAlignVertical: 'top' },
  // `.round{width:44px;height:44px;border-radius:50%}`
  round: {
    width: KitShape.roundSize,
    height: KitShape.roundSize,
    borderRadius: KitShape.roundSize / 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 4,
  },
  error: { ...KitType.error, color: KitColor.error, marginTop: 12 },
  // `#strength{display:block;margin-top:7px}` on `small{font-size:.81rem;color:var(--sub)}`.
  hint: { ...KitType.utility, color: KitColor.sub, marginTop: KitShape.hintGap },
});
