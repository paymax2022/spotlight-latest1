import Check from 'lucide-react-native/icons/check';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import Smartphone from 'lucide-react-native/icons/smartphone';
import X from 'lucide-react-native/icons/x';
import React, { useMemo, useRef, useState } from 'react';
import {
  View, TextInput, Text, Pressable, Modal, FlatList, StyleSheet, useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { KitColor, KitShape, KitType, isCompactViewport, kitPad } from '@/constants/welcomeKit';
import {
  COUNTRIES, DEFAULT_COUNTRY, countryByIso2, formatNsn, isValid,
  placeholderFor, toE164, toNsn, type Country,
} from '@/lib/phone/phone';

export interface PhoneNumberInputProps {
  label?: string;
  /** National number, in any shape the user or an API produced. */
  value: string;
  /**
   * Fires with the SANITISED value on every keystroke:
   *   nsn   — bare national number, digits only ("8012345678")
   *   e164  — "+2348012345678", or "" while incomplete
   *   valid — whether the number is complete for the selected country
   * Store `e164` and you never send a formatted string to an API again.
   */
  onChange: (next: { nsn: string; e164: string; valid: boolean; country: Country }) => void;
  error?: string;
  editable?: boolean;
  /** When set, the trailing phone icon opens the device phonebook. */
  onPickContact?: () => void;
  defaultIso2?: string;
  /**
   * Restrict to countries usable as a SIGN-IN identifier. The backend reduces
   * every identifier to a 10-digit Nigerian national number, so a number from
   * anywhere else cannot be resolved at sign-in and would collide with the
   * Nigerian subscriber holding the same digits. Default true — opt OUT only for
   * contact fields (next of kin, a delivery contact) that are never an identity.
   */
  identityOnly?: boolean;
  testID?: string;
  /**
   * `'welcome'` draws the field with the Spotlight_Welcome_Kit's own geometry — a muted `--line`
   * hairline box, the country selector as a `.dial` with a 1×24 rule beside it, the kit's type scale
   * in the app's own face, and a kit sheet for the country list — for the pre-auth screens that are
   * built to that spec. The default
   * `'app'` leaves the design-system look every other screen uses untouched; this component has 32
   * importers and a redesign of the sign-up form is not a licence to move 31 other forms.
   */
  tone?: 'app' | 'welcome';
}

export default function PhoneNumberInput({
  label, value, onChange, error, editable = true, onPickContact,
  defaultIso2 = DEFAULT_COUNTRY.iso2, identityOnly = true, testID, tone = 'app',
}: PhoneNumberInputProps) {
  const kit = tone === 'welcome';
  const { width, height } = useWindowDimensions();
  const compact = isCompactViewport(width, height);
  const insets = useSafeAreaInsets();
  const options = useMemo(
    () => (identityOnly ? COUNTRIES.filter((c) => c.identity) : COUNTRIES),
    [identityOnly],
  );
  const [country, setCountry] = useState<Country>(() => {
    const wanted = countryByIso2(defaultIso2);
    return options.some((c) => c.iso2 === wanted.iso2) ? wanted : options[0];
  });
  const [focused, setFocused] = useState(false);
  const [picking, setPicking] = useState(false);
  const inputRef = useRef<TextInput>(null);

  const nsn = toNsn(value, country);
  const display = formatNsn(nsn, country);

  const emit = (raw: string, c: Country) => {
    const cleanNsn = toNsn(raw, c);
    onChange({
      nsn: cleanNsn,
      e164: toE164(cleanNsn, c),
      valid: isValid(cleanNsn, c),
      country: c,
    });
  };

  const pick = (c: Country) => {
    setCountry(c);
    setPicking(false);
    emit(nsn, c); // re-validate against the new country's length
  };

  // The kit's `.dial` is a button whose label is "flag + code + chevron", with a 1×24 hairline
  // drawn by :after at its right edge; React Native has no pseudo-elements, so the rule is a child.
  const kitDial = (
    <Pressable
      onPress={() => options.length > 1 && setPicking(true)}
      disabled={!editable || options.length < 2}
      accessibilityRole="button"
      accessibilityLabel={`${country.name} calling code ${country.dial}`}
      testID={testID ? `${testID}-country` : undefined}
      style={[kitStyles.dial, { marginRight: compact ? KitShape.dialGapCompact : KitShape.dialGap }]}
    >
      <Text style={kitStyles.dialText}>{country.flag} {country.dial}</Text>
      {options.length > 1 ? (
        <ChevronDown size={15} color={KitColor.ink} style={{ marginLeft: KitShape.dialIconGap }} />
      ) : null}
      <View pointerEvents="none" style={kitStyles.dialRule} />
    </Pressable>
  );

  if (kit) {
    return (
      <View style={kitStyles.wrapper}>
        {label ? <Text style={kitStyles.label}>{label}</Text> : null}

        <View style={kitStyles.boxOuter}>
          <Pressable
            style={[
              kitStyles.box,
              { paddingLeft: compact ? KitShape.entryPadLeftCompact : KitShape.inputPadH },
              focused && kitStyles.boxFocused,
              !!error && kitStyles.boxErrored,
              !editable && kitStyles.disabled,
            ]}
            onPress={() => inputRef.current?.focus()}
            disabled={!editable}
            accessibilityLabel={label}
          >
            {kitDial}
            <TextInput
              ref={inputRef}
              value={display}
              onChangeText={(t) => emit(t, country)}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              editable={editable}
              keyboardType="phone-pad"
              inputMode="tel"
              textContentType="telephoneNumber"
              autoComplete="tel"
              maxLength={country.nsnLen + 3}
              placeholder={placeholderFor(country)}
              placeholderTextColor={KitColor.sub}
              style={kitStyles.input}
              testID={testID}
            />
          </Pressable>
          {focused ? <View pointerEvents="none" style={kitStyles.ring} /> : null}
        </View>

        {error ? <Text style={kitStyles.error}>{error}</Text> : null}

        <Modal visible={picking} transparent animationType="fade" onRequestClose={() => setPicking(false)}>
          <Pressable style={kitStyles.veil} onPress={() => setPicking(false)}>
            {/* `.dialog` stops the tap so closing comes from the veil, the X, or picking a row. */}
            <View style={kitStyles.dialog} onStartShouldSetResponder={() => true}>
              <View style={[kitStyles.dialogTop, { paddingHorizontal: kitPad(compact) }]}>
                <Text style={kitStyles.dialogTitle}>Select country</Text>
                <Pressable
                  onPress={() => setPicking(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Close"
                  hitSlop={4}
                  style={kitStyles.round}
                  testID={testID ? `${testID}-country-close` : undefined}
                >
                  <X size={21} color={KitColor.ink} />
                </Pressable>
              </View>
              <FlatList
                data={options}
                keyExtractor={(c) => c.iso2}
                contentContainerStyle={{ paddingHorizontal: kitPad(compact), paddingBottom: 20 + insets.bottom }}
                showsVerticalScrollIndicator={false}
                renderItem={({ item, index }) => (
                  <Pressable
                    style={[kitStyles.region, index < options.length - 1 && kitStyles.regionRule]}
                    onPress={() => pick(item)}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.name} ${item.dial}`}
                  >
                    <Text style={kitStyles.regionName}>{item.flag} {item.name}</Text>
                    <Text style={kitStyles.regionDial}>{item.dial}</Text>
                    {item.iso2 === country.iso2 ? <Check size={16} color={KitColor.brand} /> : null}
                  </Pressable>
                )}
              />
            </View>
          </Pressable>
        </Modal>
      </View>
    );
  }

  return (
    <View style={styles.wrapper}>
      {label ? <Text style={styles.label}>{label}</Text> : null}

      <Pressable
        style={[styles.container, focused && styles.focused, !!error && styles.errored,
                !editable && styles.disabled]}
        onPress={() => inputRef.current?.focus()}
        disabled={!editable}
      >
        <Pressable
          style={styles.country}
          onPress={() => options.length > 1 && setPicking(true)}
          disabled={!editable || options.length < 2}
          accessibilityRole="button"
          accessibilityLabel={`Country code ${country.dial}`}
          testID={testID ? `${testID}-country` : undefined}
        >
          <Text style={styles.flag}>{country.flag}</Text>
          {options.length > 1 ? <ChevronDown size={16} color={Colors.outline} /> : null}
        </Pressable>

        <Text style={styles.dial}>{country.dial}</Text>

        <TextInput
          ref={inputRef}
          value={display}
          onChangeText={(t) => emit(t, country)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          editable={editable}
          keyboardType="phone-pad"
          inputMode="tel"
          textContentType="telephoneNumber"
          autoComplete="tel"
          // Grouping adds two spaces; the cap is enforced in toNsn regardless.
          maxLength={country.nsnLen + 3}
          placeholder={placeholderFor(country)}
          placeholderTextColor={Colors.outline}
          style={styles.input}
          testID={testID}
        />

        {onPickContact ? (
          <Pressable
            onPress={onPickContact}
            disabled={!editable}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Choose phone number from contacts"
            testID={testID ? `${testID}-contacts` : undefined}
          >
            <Smartphone size={18} color={Colors.primary} strokeWidth={1.8} />
          </Pressable>
        ) : (
          <Smartphone size={18} color={Colors.outline} strokeWidth={1.8} />
        )}
      </Pressable>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <Modal visible={picking} transparent animationType="fade"
             onRequestClose={() => setPicking(false)}>
        <Pressable style={styles.backdrop} onPress={() => setPicking(false)}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>Select country</Text>
            <FlatList
              data={options}
              keyExtractor={(c) => c.iso2}
              renderItem={({ item }) => (
                <Pressable style={styles.row} onPress={() => pick(item)}>
                  <Text style={styles.flag}>{item.flag}</Text>
                  <Text style={styles.rowName}>{item.name}</Text>
                  <Text style={styles.rowDial}>{item.dial}</Text>
                  {item.iso2 === country.iso2
                    ? <Check size={16} color={Colors.primary} />
                    : null}
                </Pressable>
              )}
            />
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper:   { marginBottom: Spacing.md },
  label:     { ...Typography.labelMd, color: Colors.onSurface, marginBottom: Spacing.xs },
  // Mirrors TextInputField exactly (height 56, 1.5 border, same containers) so a
  // phone field sits flush with every other field on the same form.
  container: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.xs,
    backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.lg,
    borderWidth: 1.5, borderColor: Colors.transparent,
    height: 56, paddingHorizontal: Spacing.md,
  },
  focused:   { borderColor: Colors.secondary, backgroundColor: Colors.surfaceContainerLowest },
  errored:   { borderColor: Colors.error },
  disabled:  { opacity: 0.6 },
  country:   { flexDirection: 'row', alignItems: 'center', gap: 2 },
  flag:      { fontSize: 20 },
  dial:      { ...Typography.bodyMd, color: Colors.onSurface },
  input:     { ...Typography.bodyMd, color: Colors.onSurface, flex: 1, padding: 0 },
  error:     { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.xs },
  backdrop:  { flex: 1, backgroundColor: '#0006', justifyContent: 'flex-end' },
  sheet:     {
    backgroundColor: Colors.surface, borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl, padding: Spacing.lg, maxHeight: '60%',
  },
  sheetTitle:{ ...Typography.titleMd, color: Colors.onSurface, marginBottom: Spacing.md },
  row:       {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    paddingVertical: Spacing.md,
  },
  rowName:   { ...Typography.bodyMd, color: Colors.onSurface, flex: 1 },
  rowDial:   { ...Typography.bodyMd, color: Colors.outline },
});

/**
 * `tone="welcome"` — the kit's `.field` + `.entry` + `.dial` (styles.css:145-154) and its
 * `.dialog` + `.region` country list (201-209, 190). Values come from welcomeKit so there is one
 * place where a CSS rule number lives.
 */
const kitStyles = StyleSheet.create({
  // Rhythm is top-margin only; React Native does not collapse, so the row's bottom gap is left to
  // the next block's `.field{margin-top:15px}`. See KitField's header note.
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
    // `.entry{padding:0 6px 0 14px}` — the dial supplies the inner gap.
    paddingRight: KitShape.entryPadRight,
  },
  boxFocused: { borderColor: KitColor.brand },
  boxErrored: { borderColor: KitColor.error },
  disabled: { opacity: 0.65 },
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
  dial: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: KitShape.roundSize,
    paddingRight: KitShape.dialPadRight,
    position: 'relative',
  },
  dialText: { ...KitType.dial, color: KitColor.ink },
  dialRule: {
    position: 'absolute',
    right: 0,
    width: KitShape.dialRuleWidth,
    height: KitShape.dialRuleHeight,
    backgroundColor: KitColor.line,
  },
  input: { flex: 1, ...KitType.body, color: KitColor.ink, padding: 0, minHeight: KitShape.entryInputHeight },
  error: { ...KitType.error, color: KitColor.error, marginTop: 12 },

  // Country picker.
  veil: { flex: 1, backgroundColor: KitColor.veil, justifyContent: 'flex-end' },
  dialog: {
    backgroundColor: KitColor.paper,
    borderTopLeftRadius: KitShape.dialogRadius[0],
    borderTopRightRadius: KitShape.dialogRadius[1],
    maxHeight: `${KitShape.dialogMaxHeight * 100}%`,
  },
  dialogTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: KitShape.dialogTopPadTop,
    paddingRight: KitShape.dialogTopPadH,
    paddingBottom: KitShape.dialogTopPadBottom,
  },
  dialogTitle: { ...KitType.docH2, color: KitColor.ink },
  round: {
    width: KitShape.roundSize,
    height: KitShape.roundSize,
    borderRadius: KitShape.roundSize / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  region: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: KitShape.regionMinHeight,
    paddingVertical: KitShape.regionPadV,
  },
  regionRule: { borderBottomWidth: 1, borderBottomColor: KitColor.line },
  regionName: { ...KitType.region, color: KitColor.ink, flex: 1 },
  // `.region span{color:var(--sub)}`
  regionDial: { ...KitType.region, color: KitColor.sub, marginRight: Spacing.sm },
});
