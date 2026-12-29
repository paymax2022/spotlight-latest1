import Close from 'lucide-react-native/icons/x';
import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams } from 'expo-router';
import LegalDocument from '@/components/LegalDocument';
import PrimaryButton from '@/components/PrimaryButton';
import { goBack } from '@/lib/navigation';
import { legalDocFor } from '@/legal';
import { Colors, Spacing, Typography } from '@/constants/tokens';

/**
 * The Terms and Privacy documents, in-app, as a modal sheet.
 *
 * Registered with `presentation: 'modal'` in app/_layout.tsx so it arrives as a sheet over
 * the screen that linked to it, and listed as a public route in src/lib/authRoutes.ts —
 * both because a person reading the Terms here usually does not have an account yet. A
 * route the auth gate does not know about would be bounced to sign-in, which is how a
 * "read our Terms" link ends up as a login wall.
 *
 * Deliberately absent: an accept button. Acceptance is the tickbox on the sign-up screen,
 * and it is that tick which gets recorded. Putting a "I agree" affordance in here would
 * create a second, weaker consent the backend knows nothing about — and a signed-in reader
 * who opens this sheet for reference would be re-accepting terms they accepted years ago.
 */

export default function LegalDocScreen() {
  const { doc } = useLocalSearchParams<{ doc?: string }>();
  const legal = legalDocFor(doc);

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{legal ? legal.title : 'Document'}</Text>
        <Pressable
          onPress={() => goBack('/(auth)/signup')}
          style={styles.close}
          accessibilityRole="button"
          accessibilityLabel="Close"
          hitSlop={8}
          testID="legal-close"
        >
          <Close size={20} color={Colors.onSurface} />
        </Pressable>
      </View>

      {legal ? (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          testID="legal-body"
        >
          <LegalDocument doc={legal} />
        </ScrollView>
      ) : (
        <View style={styles.missing}>
          <Text style={styles.missingTitle}>We couldn’t find that document</Text>
          <Text style={styles.missingBody}>
            The Terms & Conditions and the Privacy Policy are both linked from the sign-up
            screen. Close this and tap the one you wanted.
          </Text>
        </View>
      )}

      <View style={styles.footer}>
        <PrimaryButton label="Back" onPress={() => goBack('/(auth)/signup')} />
        <Text style={styles.footerNote}>
          Reading here does not record an acceptance — the tickbox on the sign-up screen does.
        </Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.surfaceContainerLowest },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.containerMargin,
    paddingTop: Spacing.sm,
    paddingBottom: Spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Colors.outlineVariant,
  },
  headerTitle: { ...Typography.titleLg, color: Colors.onSurface },
  close: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.surfaceContainerLow,
  },
  scroll: { flex: 1 },
  content: { padding: Spacing.containerMargin, paddingBottom: Spacing.xxl },
  missing: { flex: 1, justifyContent: 'center', padding: Spacing.xl, gap: Spacing.sm },
  missingTitle: { ...Typography.titleLg, color: Colors.onSurface },
  missingBody: { ...Typography.bodySm, color: Colors.onSurfaceVariant, lineHeight: 22 },
  footer: {
    padding: Spacing.containerMargin,
    paddingTop: Spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceContainerLowest,
    gap: Spacing.xs,
  },
  footerNote: { ...Typography.caption, color: Colors.outline, textAlign: 'center' },
});
