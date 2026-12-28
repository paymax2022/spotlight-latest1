import Clock from 'lucide-react-native/icons/clock';
import RefreshCw from 'lucide-react-native/icons/refresh-cw';
import ServerCrash from 'lucide-react-native/icons/server-crash';
import React, { useEffect } from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';

import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import PrimaryButton from '@/components/PrimaryButton';
import { useKycSession } from '@/features/kycverify/hooks';
import { isSessionSettled } from '@/features/kycverify/statusRules';
import { kycVerifyDraft } from '@/features/kycverify/draft';

/**
 * K11 — Automated verification in flight. Reached when a check came back
 * PENDING/REVIEW (the provider had not answered inside the request). Polls
 * GET /session/{id}; the session resolves to K12 (verified) or K13 (failed) as
 * soon as it settles.
 *
 * Three things this screen must never do, because verification is fully
 * automated (ADR-PR808) and there is no human queue behind it any more:
 *  - spin without polling. `kycVerifyDraft` is module memory, so a reload or a
 *    deep link lands here with sessionId=null and the query is disabled — the
 *    old behaviour was an eternal "Checking for updates…" that sent no request.
 *    Same guard id-verifying.tsx uses: send the member back to K1.
 *  - hide a failed poll. A 401/501 from the gateway used to leave the spinner
 *    running with no explanation.
 *  - promise a review that cannot happen. The copy says what the automation
 *    actually does.
 */
export default function KycPendingScreen() {
  const sessionId = kycVerifyDraft.current.sessionId;
  const { data, isError, refetch, isFetching } = useKycSession(sessionId, 5_000);
  const status = data?.status;

  useEffect(() => {
    if (!sessionId) router.replace('/kyc-verify');
  }, [sessionId]);

  useEffect(() => {
    if (!status) return;
    if (status === 'TIER_VERIFIED' || status === 'APPROVED') {
      router.replace('/kyc-verify/success');
    } else if (status === 'TIER_FAILED' || status === 'REJECTED') {
      router.replace({ pathname: '/kyc-verify/failed', params: { reason: '' } });
    }
  }, [status]);

  const settled = isSessionSettled(status);

  if (isError) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={styles.center}>
          <View style={[styles.ring, styles.ringError]}>
            <ServerCrash size={56} color={Colors.error} strokeWidth={1.8} />
          </View>
          <Text style={styles.title}>Couldn't check your status</Text>
          <Text style={styles.sub}>
            We couldn't reach the verification service to read your result. Your details are safe
            and nothing was lost — try again, or pick up later.
          </Text>
          <View style={styles.pollRow}>
            <ActivityIndicator color={Colors.primary} size="small" />
            <Text style={styles.pollText}>{isFetching ? 'Retrying…' : 'Waiting to retry…'}</Text>
          </View>
        </View>
        <SafeAreaView edges={['bottom']} style={styles.footer}>
          <PrimaryButton label="Try again" onPress={() => refetch()} />
          <View style={{ height: Spacing.sm }} />
          <PrimaryButton label="Done for now" variant="ghost" onPress={() => router.replace('/kyc-verify')} />
        </SafeAreaView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.center}>
        <View style={styles.ring}>
          {settled ? <RefreshCw size={56} color={Colors.secondary} strokeWidth={1.8} /> : <Clock size={56} color={Colors.onPrimaryFixedVariant} strokeWidth={1.8} />}
        </View>
        <Text style={styles.title}>We're verifying your identity</Text>
        <Text style={styles.sub}>
          Your details are being checked against the issuing records automatically. This usually
          finishes within a few seconds. You don't need to stay here — we'll let you know the moment
          it's done.
        </Text>

        <View style={styles.pollRow}>
          <ActivityIndicator color={Colors.primary} size="small" />
          <Text style={styles.pollText}>Checking for updates…</Text>
        </View>
      </View>

      <SafeAreaView edges={['bottom']} style={styles.footer}>
        <PrimaryButton label="Check now" variant="secondary" onPress={() => refetch()} />
        <View style={{ height: Spacing.sm }} />
        <PrimaryButton label="Done for now" variant="ghost" onPress={() => router.replace('/kyc-verify')} />
      </SafeAreaView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xl, gap: Spacing.md },
  ring: { width: 104, height: 104, borderRadius: Radius.full, backgroundColor: Colors.iconBgPurple, alignItems: 'center', justifyContent: 'center' },
  ringError: { backgroundColor: Colors.errorContainer },
  title: { ...Typography.headlineMd, color: Colors.onSurface, textAlign: 'center', marginTop: Spacing.sm },
  sub: { ...Typography.bodyMd, color: Colors.onSurfaceVariant, textAlign: 'center' },
  pollRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.sm },
  pollText: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  footer: { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.md, paddingTop: Spacing.sm },
});
