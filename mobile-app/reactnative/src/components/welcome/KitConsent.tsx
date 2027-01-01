import Check from 'lucide-react-native/icons/check';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import { KitColor, KitShape, KitType } from '@/constants/welcomeKit';

/**
 * The kit's consent row — `.consent` from styles.css:157-161 and 245-248.
 *
 * It is a sibling of ConsentToggle rather than a restyle of it, for the same reason KitButton and
 * KitField are: src/components/ConsentToggle.tsx also serves app/health/consent and
 * ConsentToggleRow, and the pre-auth redesign has no business moving a clinical consent checkbox to
 * a different purple.
 *
 * Structure follows the kit exactly — a 22px box, then the sentence with the document links
 * *inside* it, underlined, at the sentence's own size — with one deliberate difference in how the
 * tap targets are cut. In the kit the row is a `<label>`, so clicking the Terms link also ticks the
 * box. Reading a document must never be able to accept it, so here the box and each sentence
 * fragment carry their own handler and the links carry theirs, and no ancestor of a link toggles
 * anything. tests/e2e/auth/signup.spec.ts "reading the Terms from the form does not tick the box"
 * is the proof.
 */

interface Props {
  checked: boolean;
  onToggle: (next: boolean) => void;
  /** The visible sentence, which may contain nested link Text. */
  label: React.ReactNode;
  /**
   * The full sentence as a string. Only needed when `label` is JSX: a checkbox announced as
   * "checkbox, not checked" with no name tells a screen-reader user nothing about what they are
   * declining. Defaults to `label` when that is already a string.
   */
  accessibilityLabel?: string;
  /** Renders the box in the error colour and shows this line under the row. */
  error?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export default function KitConsent({
  checked,
  onToggle,
  label,
  accessibilityLabel,
  error,
  testID,
  style,
}: Props) {
  const toggle = () => onToggle(!checked);
  const name = accessibilityLabel ?? (typeof label === 'string' ? label : undefined);

  return (
    <View style={[styles.wrap, style]}>
      <View style={styles.row}>
        <Pressable
          onPress={toggle}
          accessibilityRole="checkbox"
          accessibilityState={{ checked }}
          accessibilityLabel={name}
          testID={testID}
          // `.consent input:after{inset:-10px}` — the kit pads a 22px box out to a 42px target.
          hitSlop={KitShape.consentHitSlop}
          style={styles.press}
        >
          <View style={[styles.box, checked && styles.boxChecked, !checked && Boolean(error) && styles.boxError]}>
            {/* `input:checked:before` is a 5×11 box drawn with a 2px border; at 15px lucide with
                strokeWidth 3.2 the rendered stroke is 2px, which is the same mark. */}
            {checked ? <Check size={15} color={KitColor.onBrand} strokeWidth={3.2} /> : null}
          </View>
        </Pressable>
        <Text style={[styles.label, error ? styles.labelError : null]}>{label}</Text>
      </View>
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
  // `.consent>div,.consent>label{display:flex;align-items:flex-start;min-height:44px}` — the margins
  // that rule declares (`9px 0`) are *not* written here: they collapse against each other and
  // against `.consent`'s own `8px 0 14px`, and React Native adds margins instead. KitConsentBlock
  // below carries the collapsed result (9 above, 9 between, 14 below) so a row is rhythm-neutral
  // and can be placed by any container.
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    minHeight: KitShape.consentRowHeight,
  },
  // `.consent input{flex:none}` — RN's flexGrow/flexShrink already default to 0 and the box below has a
  // fixed width, so the label's `flex: 1` is the only side that can stretch. Nothing to restate here.
  press: { marginTop: 1 },
  box: {
    width: KitShape.boxSize,
    height: KitShape.boxSize,
    borderRadius: KitShape.boxRadius,
    borderWidth: KitShape.boxBorder,
    borderColor: KitColor.boxLine,
    backgroundColor: KitColor.paper,
    alignItems: 'center',
    justifyContent: 'center',
    // `.consent input{margin:1px 12px 0 0}` — 1px optical nudge, 12px to the sentence.
    marginRight: KitShape.boxGap,
  },
  boxChecked: { backgroundColor: KitColor.brand, borderColor: KitColor.brand },
  boxError: { borderColor: KitColor.error },
  // `.consent>div{font-size:.875rem;line-height:1.55}` in --sub, the sentence colour.
  label: { ...KitType.consent, color: KitColor.sub, flex: 1 },
  labelError: { color: KitColor.error },
  // `.consent .link{color:var(--brand);text-decoration:underline;text-underline-offset:2px}`
  link: { color: KitColor.brand, textDecorationLine: 'underline' } as TextStyle,
  error: { ...KitType.error, color: KitColor.error, marginTop: 12 },
});

/** A document link inside a consent sentence. Nest it in the `label` Text. */
export function ConsentLink({
  label,
  onPress,
  testID,
}: {
  label: string;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <Text onPress={onPress} style={styles.link} testID={testID} accessibilityRole="link" suppressHighlighting>
      {label}
    </Text>
  );
}

/** Tappable sentence text inside a consent label. Keeps the row usable as a `<label>`. */
export function ConsentWords({ label, onToggle }: { label: string; onToggle: () => void }) {
  return (
    <Text onPress={onToggle} suppressHighlighting>
      {label}
    </Text>
  );
}

/**
 * `.consent` — the container the kit puts both permission rows in. It owns the vertical rhythm the
 * rows no longer carry: 9px above (the collapse of `.consent{margin-top:8px}` with the first row's
 * 9px), 9px between rows, 14px below.
 */
export function KitConsentBlock({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      style={[
        {
          width: '100%',
          marginTop: KitShape.consentBlockTop,
          marginBottom: KitShape.consentBlockBottom,
          gap: KitShape.consentRowGap,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}
