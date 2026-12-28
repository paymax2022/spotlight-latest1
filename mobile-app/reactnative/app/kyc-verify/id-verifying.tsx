import CheckCircle2 from 'lucide-react-native/icons/circle-check';
import XCircle from 'lucide-react-native/icons/circle-x';
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, Pressable, Linking } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import PrimaryButton from '@/components/PrimaryButton';
import { useIdNumberCheck } from '@/features/kycverify/hooks';
import { kycVerifyDraft, markPassed } from '@/features/kycverify/draft';
import { nextStepRoute } from '@/features/kycverify/flow';
import { classifyCheckError, KYC_SUPPORT_EMAIL } from '@/features/kycverify/checkError';
import type { VerificationCheck } from '@/features/kycverify/types';

/**
 * K6 — ID verifying. Runs POST /checks/id-number (with Idempotency-Key), shows a
 * progress spinner, then:
 *   PASSED → show the provider-returned name/DOB; Continue affirms them
 *   PENDING/REVIEW → K11 (pending review, polled)
 *   FAILED → K13 (failed, retry)
 *   request failed → a named failure with the one action that fits it (see checkError.ts)
 */
export default function KycIdVerifyingScreen() {
  const draft = kycVerifyDraft.current;
  const run = useIdNumberCheck();
  const fired = useRef(false);
  const [result, setResult] = useState<VerificationCheck | null>(null);

  // One call, two callers: the effect below and the "Try again" button. Retrying is
  // safe by construction rather than by hope — api.ts mints a fresh Idempotency-Key
  // per request, so the server inserts a NEW check row instead of replaying the
  // failed one; id_reuse.go only counts PASSED rows, so an outage never burns the ID
  // type; and Orchestrator.Recompute walks a TIER_FAILED session back through
  // TIER_PENDING to TIER_VERIFIED when a re-run passes.
  const fire = () => {
    const { sessionId, idType, idNumber } = draft;
    // No session yet (e.g. deep-linked here) → go establish one instead of firing a
    // check the server cannot attribute, or spinning forever.
    if (!sessionId) {
      router.replace('/kyc-verify/consent');
      return;
    }
    run.mutate(
      {
        sessionId,
        idType,
        idNumber,
      },
      {
        onSuccess: (check) => {
          setResult(check);
          if (check.status === 'PASSED') {
            markPassed('id-number');
          } else if (check.status === 'PENDING' || check.status === 'REVIEW') {
            router.replace('/kyc-verify/pending');
          } else if (check.status === 'FAILED') {
            router.replace({
              pathname: '/kyc-verify/failed',
              params: { reason: check.reason ?? '', check: 'id-number' },
            });
          }
        },
      },
    );
  };

  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    fire();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pending = run.isPending || (!result && !run.isError);
  const passed = result?.status === 'PASSED';
  const failure = run.isError
    ? classifyCheckError(run.error, { idType: draft.idType })
    : null;

  const proceed = () => router.replace(nextStepRoute(kycVerifyDraft.current));
  const contactSupport = () => {
    Linking.openURL(`mailto:${KYC_SUPPORT_EMAIL}?subject=KYC verification help`).catch(() => {});
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.center}>
        {pending ? (
          <>
            <View style={styles.ring}><ActivityIndicator size="large" color={Colors.primary} /></View>
            <Text style={styles.title}>Verifying your {draft.idType}…</Text>
            <Text style={styles.sub}>Matching your details against government records. This takes a few seconds.</Text>
          </>
        ) : failure ? (
          <>
            <View style={[styles.ring, styles.ringError]}><XCircle size={56} color={Colors.error} strokeWidth={1.8} /></View>
            <Text style={styles.title}>{failure.title}</Text>
            <Text style={styles.sub}>{failure.message}</Text>
          </>
        ) : passed ? (
          <>
            <View style={[styles.ring, styles.ringDone]}><CheckCircle2 size={56} color={Colors.tertiaryContainer} strokeWidth={1.8} /></View>
            <Text style={styles.title}>Identity matched 🎉</Text>
            <Text style={styles.sub}>We confirmed your details against the records below.</Text>
            <View style={styles.matchCard}>
              {result?.matchedName ? (
                <View style={styles.matchRow}><Text style={styles.matchKey}>Name</Text><Text style={styles.matchVal}>{result.matchedName}</Text></View>
              ) : null}
              {result?.matchedDob ? (
                <View style={styles.matchRow}><Text style={styles.matchKey}>Date of birth</Text><Text style={styles.matchVal}>{result.matchedDob}</Text></View>
              ) : null}
              {!result?.matchedName && !result?.matchedDob ? (
                <Text style={styles.matchVal}>Details confirmed.</Text>
              ) : null}
            </View>
          </>
        ) : null}
      </View>

      {!pending ? (
        <SafeAreaView edges={['bottom']} style={styles.footer}>
          {failure ? (
            <>
              {failure.action === 'retry' && (
                <PrimaryButton label="Try again" onPress={fire} />
              )}
              {failure.action === 'changeId' && (
                <PrimaryButton label="Choose a different ID" onPress={() => router.replace('/kyc-verify/id-type')} />
              )}
              {failure.action === 'consent' && (
                <PrimaryButton label="Read and accept the consent notice" onPress={() => router.replace('/kyc-verify/consent')} />
              )}
              {failure.action === 'back' && (
                <PrimaryButton label="Back" onPress={() => goBack('/kyc-verify')} />
              )}
              {failure.action !== 'back' && (
                <PrimaryButton label="Go back" variant="ghost" onPress={() => goBack('/kyc-verify')} />
              )}
              {/* The address is printed rather than only wrapped in a mailto, so the
                  member is not stranded on a device with no mail client. */}
              {failure.support && (
                <Pressable
                  onPress={contactSupport}
                  accessibilityRole="link"
                  accessibilityLabel={`Email ${KYC_SUPPORT_EMAIL} for help with verification`}
                  hitSlop={8}
                  style={styles.support}
                >
                  <Text style={styles.supportLabel}>Or email {KYC_SUPPORT_EMAIL}</Text>
                </Pressable>
              )}
            </>
          ) : passed ? (
            <PrimaryButton label="Continue" onPress={proceed} />
          ) : null}
        </SafeAreaView>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xl, gap: Spacing.md },
  ring: { width: 104, height: 104, borderRadius: Radius.full, backgroundColor: Colors.surfaceContainer, alignItems: 'center', justifyContent: 'center' },
  ringDone: { backgroundColor: Colors.iconBgTeal },
  ringError: { backgroundColor: Colors.errorContainer },
  title: { ...Typography.headlineMd, color: Colors.onSurface, textAlign: 'center', marginTop: Spacing.sm },
  sub: { ...Typography.bodyMd, color: Colors.onSurfaceVariant, textAlign: 'center' },
  matchCard: {
    alignSelf: 'stretch', backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.lg,
    padding: Spacing.md, gap: Spacing.sm, marginTop: Spacing.sm,
  },
  matchRow: { flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.md },
  matchKey: { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  matchVal: { ...Typography.labelMd, color: Colors.onSurface, fontWeight: '700' as const, flexShrink: 1, textAlign: 'right' },
  footer: { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.md, paddingTop: Spacing.sm, gap: Spacing.xs },
  support: { paddingVertical: Spacing.xs, alignItems: 'center' },
  supportLabel: { ...Typography.labelMd, color: Colors.primary, textAlign: 'center' },
});
