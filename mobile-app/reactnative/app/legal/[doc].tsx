import Close from 'lucide-react-native/icons/x';
import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams } from 'expo-router';
import KitButton from '@/components/welcome/KitButton';
import LegalDocument from '@/components/LegalDocument';
import { goBack } from '@/lib/navigation';
import { legalDocFor } from '@/legal';
import { KitColor, KitShape, KitType, isCompactViewport, kitPad } from '@/constants/welcomeKit';
import { useWelcomeFonts } from '@/lib/welcomeFonts';

/**
 * The Terms and Privacy documents, in-app, as the kit's sheet — `pop()` from app.js:162-175 with
 * `.veil`/`.dialog`/`.dialogtop`/`.body` from styles.css:201-207.
 *
 * Registered with `presentation: 'modal'` in app/_layout.tsx so it arrives as a sheet over the screen
 * that linked to it, and listed as a public route in src/lib/authRoutes.ts — both because a person
 * reading the Terms here usually does not have an account yet. A route the auth gate does not know
 * about would be bounced to sign-in, which is how a "read our Terms" link ends up as a login wall.
 *
 * Two places the platform, not the stylesheet, does the work:
 *  • `.veil{background:#0c092456;backdrop-filter:blur(4px)}` dims the page behind the dialog. Here
 *    the dim is the modal presentation's own scrim; painting KitColor.veil over a route that already
 *    sits on a dimmed stack would darken it twice.
 *  • `.dialog{max-height:92%}` is a flex rule against the viewport, and this route is already given
 *    the sheet height by the navigator. The rounding (`26px 26px 0 0`) and the safe-area bottom are
 *    ours to draw, so they are.
 *
 * Deliberately absent: an accept button. The kit's preview ends its sheet with
 * `primary('accept','Agree and continue')`, and that is the one affordance this app must not copy —
 * acceptance is the tickbox on the sign-up screen, and it is that tick which gets recorded. Putting a
 * "I agree" control in here would create a second, weaker consent the backend knows nothing about,
 * and a signed-in reader who opens this sheet for reference would be re-accepting terms they accepted
 * years ago. The footer says so instead, which is the kit's own `small` treatment.
 */

export default function LegalDocScreen() {
  const { doc } = useLocalSearchParams<{ doc?: string }>();
  const legal = legalDocFor(doc);
  const { width, height } = useWindowDimensions();
  const compact = isCompactViewport(width, height);
  const insets = useSafeAreaInsets();
  const pad = kitPad(compact);

  // A dialog shell of its own (`.dialog`), so it requests Manrope rather than assuming the sheet that
  // linked to it already did — the route is public and can be opened cold.
  useWelcomeFonts();

  return (
    <View style={styles.screen}>
      {/* `.dialogtop{padding:12px 13px 6px var(--pad)}` — `<h2>` then `round('close','X','Close')`. */}
      <View style={[styles.top, { paddingTop: KitShape.dialogTopPadTop + insets.top, paddingHorizontal: KitShape.dialogTopPadH, paddingBottom: KitShape.dialogTopPadBottom, paddingLeft: pad }]}>
        <Text style={styles.title} numberOfLines={2}>
          {legal ? legal.title : 'Document'}
        </Text>
        <Pressable
          onPress={() => goBack('/(auth)/signup')}
          style={styles.close}
          accessibilityRole="button"
          accessibilityLabel="Close"
          hitSlop={6}
          testID="legal-close"
        >
          {/* `round(id,'X','Close')` → a 21px lucide X inside the global 44px button. */}
          <Close size={21} color={KitColor.ink} />
        </Pressable>
      </View>

      {legal ? (
        // `.body{padding:0 var(--pad) calc(20px + env(safe-area-inset-bottom));overflow:auto}`
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[styles.content, { paddingHorizontal: pad, paddingBottom: KitShape.dialogBodyPadBottom + insets.bottom }]}
          keyboardShouldPersistTaps="handled"
          testID="legal-body"
        >
          <LegalDocument doc={legal} />
          <Text style={styles.note}>
            Reading here does not record an acceptance — the tickbox on the sign-up screen does.
          </Text>
        </ScrollView>
      ) : (
        <View style={[styles.missing, { paddingHorizontal: pad }]}>
          <Text style={styles.missingTitle}>We couldn’t find that document</Text>
          <Text style={styles.missingBody}>
            The Terms & Conditions and the Privacy Policy are both linked from the sign-up screen.
            Close this and tap the one you wanted.
          </Text>
        </View>
      )}

      {/* The kit puts its closing control inside `.body`, after the document. */}
      <View style={[styles.footer, { paddingHorizontal: pad, paddingBottom: KitShape.dialogBodyPadBottom + insets.bottom }]}>
        <KitButton label="Return" variant="primary" onPress={() => goBack('/(auth)/signup')} testID="legal-return" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: KitColor.paper,
    // `.dialog{border-radius:26px 26px 0 0}` — the top corners are what reads as a sheet.
    borderTopLeftRadius: KitShape.dialogRadius[0],
    borderTopRightRadius: KitShape.dialogRadius[1],
    overflow: 'hidden',
  },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  // `.dialogtop h2` — the sheet's title is a document heading, not a nav bar label.
  title: { ...KitType.docH2, color: KitColor.ink, flex: 1, paddingRight: KitShape.dialogTopPadH },
  /** `.round{width:44px;height:44px;border-radius:50%}` — no fill in `.dialogtop`, only in `.topline`. */
  close: {
    width: KitShape.roundSize,
    height: KitShape.roundSize,
    borderRadius: KitShape.roundSize / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: { flex: 1 },
  content: { width: '100%' },
  // `small{font-size:.81rem;color:var(--sub)}` — the one line under the document that is not part of it.
  note: { ...KitType.utility, color: KitColor.sub, marginTop: KitShape.docBlockGap },
  missing: { flex: 1, justifyContent: 'center', gap: KitShape.docParaGap },
  missingTitle: { ...KitType.docH2, color: KitColor.ink },
  missingBody: { ...KitType.body, color: KitColor.sub },
  footer: { width: '100%', paddingTop: KitShape.docParaGap },
});
