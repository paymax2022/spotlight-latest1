import React from 'react';
import { Animated, Pressable, StyleSheet, Text } from 'react-native';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import { KitColor, KitType } from '@/constants/welcomeKit';
import { useKitPress } from '@/lib/kitMotion';

/**
 * The kit's text link — `button.link` (styles.css:31) and the `.between`/`.example`/`.prompt`/
 * `.legal`/`.consent` variants that resize it.
 *
 * It is a button in the kit, not an anchor: `.link{color:var(--brand);font-size:.91rem}` sits on
 * the global `button{min-height:44px;font-weight:700}` rule, so every one of these is a full touch
 * target that scales to 0.97 when pressed. `size="inline"` is the exception the kit itself makes —
 * `.consent .link{display:inline;min-height:0;font-size:inherit;text-decoration:underline}` — and
 * it is what a link inside a sentence looks like there.
 *
 * `accessibilityRole` is "link" only when it navigates. A control that toggles something on the
 * screen (the kit's "Use a code" switch) should not announce as a link.
 */

interface Props {
  label: string;
  onPress?: () => void;
  /**
   * `default` = `.link` (15px bold brand)
   * `quiet`   = `.between .link`, `.example .link` (13px)
   * `legal`   = `.legal .link` (13px/400, inherits the row's --sub colour)
   * `inline`  = `.consent .link` (underlined, sits inside a paragraph)
   */
  size?: 'default' | 'quiet' | 'legal' | 'inline';
  testID?: string;
  /** Set when the link leaves the screen. Defaults to true for every size except `inline`. */
  navigates?: boolean;
  style?: StyleProp<ViewStyle>;
  textTestID?: string;
}

export default function KitLink({
  label,
  onPress,
  size = 'default',
  testID,
  navigates,
  style,
  textTestID,
}: Props) {
  const { scale, onPressIn, onPressOut } = useKitPress();
  const isLink = navigates ?? true;

  if (size === 'inline') {
    // A nested Text, so it flows with the sentence it belongs to instead of becoming its own row.
    return (
      <Text
        onPress={onPress}
        style={[styles.inline, style as StyleProp<TextStyle>]}
        testID={testID}
        suppressHighlighting
        {...(isLink ? { accessibilityRole: 'link' as const } : {})}
      >
        {label}
      </Text>
    );
  }

  return (
    <Animated.View style={[styles.wrap, { transform: [{ scale }] }, style]}>
      <Pressable
        onPress={onPress}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        hitSlop={4}
        accessibilityRole={isLink ? 'link' : 'button'}
        accessibilityLabel={label}
        testID={testID}
        style={styles.press}
      >
        <Text
          style={[
            styles.label,
            size === 'quiet' && styles.quiet,
            size === 'legal' && styles.legal,
          ]}
          testID={textTestID}
        >
          {label}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: 'stretch' },
  press: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: { ...KitType.link, color: KitColor.brand },
  quiet: { ...KitType.linkQuiet },
  // `.legal .link{color:inherit}` and `.legal{color:var(--sub)}` — React Native has no `inherit`,
  // so the inherited value is written out.
  legal: { ...KitType.legalLink, color: KitColor.sub },
  inline: { ...KitType.consent, color: KitColor.brand, textDecorationLine: 'underline' },
  // `.prompt` sets no colour, so it inherits `#phone{color:var(--ink)}`.
  prompt: { ...KitType.prompt, color: KitColor.ink },
  // `.prompt .link{margin-left:3px}` — the kit's sentence ends with a space *and* the link carries
  // 3px, and KitPrompt renders the space, so both are here.
  promptLink: { ...KitType.link, color: KitColor.brand, marginLeft: 3 },
});

/**
 * `.prompt` — the "Already have an account? Sign in" line under a form, and the same geometry for
 * `.help` ("Need help?") and `.resend` ("Resend code"): 0.91rem, centred, 9px below whatever came
 * before, with the action set in the button weight and colour the kit gives every `.link`.
 *
 * The link is a nested Text rather than a row so it wraps with the sentence the way the concept's
 * line does, and it stays 15px bold brand instead of the underlined consent flavour.
 */
export function KitPrompt({
  text,
  linkLabel,
  onPress,
  testID,
  linkTestID,
  style,
}: {
  text: string;
  linkLabel: string;
  onPress: () => void;
  testID?: string;
  linkTestID?: string;
  style?: StyleProp<TextStyle>;
}) {
  return (
    <Text style={[styles.prompt, style]} testID={testID}>
      {text}{' '}
      <Text onPress={onPress} accessibilityRole="link" testID={linkTestID} style={styles.promptLink}>
        {linkLabel}
      </Text>
    </Text>
  );
}
