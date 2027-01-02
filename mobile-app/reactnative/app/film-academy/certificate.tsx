// A NATIVE screen: the TMFA programme credential.
//
// Nothing here decides eligibility. The screen renders the server's readiness
// (every topic published, MASTERED at the exact 85% gate, no open holds) and the
// issue button simply asks the server to re-check all of it. While the bundled
// curriculum is still draft, the honest answer is "not eligible yet" — the
// screen says so with the counts rather than promising a certificate.
// DESIGN: the receipts page's frame (App.js:85) — a bordered `box` panel holding
// `summaryRow` facts, a chip/pill for status and `muted` for the verifiable line.
// The credential number is the one fact stacked label-over-value so it can never be
// clipped: an id that loses its tail verifies nothing.
// The credential's gold seal treatment becomes the design's own vocabulary: the
// lavender banner with its tile well, and the green `enrolled` pill for an issued
// credential. Status copy stays in `Notice` boxes.

import Copy from 'lucide-react-native/icons/copy';
import React, { useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, RefreshControl,
  Alert, Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import QRCode from 'react-native-qrcode-svg';
import {
  certificateVerificationUrl,
  downloadCertificatePdf,
  getCertificate,
  requestCertificate,
  FILM_ACADEMY_CERTIFICATE_KEY,
} from '@/features/filmAcademy/api';
import { useMasteryEvents } from '@/features/filmAcademy/useMasteryEvents';
import { getErrorMessage } from '@/utils/errorMapper';
import { T, base } from '@/features/filmAcademy/studio';
import {
  Button, Chip, Notice, ProgressMeter, RowItem, Spacer, StatePill, StickyBar, StudioHeader, Tile,
} from '@/features/filmAcademy/components';
import { Glyph } from '@/features/filmAcademy/icons';
import type { FilmCertificate, FilmCertificateReadiness } from '@/features/filmAcademy/types';

/** QR modules must stay black-on-white to scan; this is a payload constraint, not a
 *  design token, so it is stated here rather than pulled from a palette. */
const QR_INK = '#000000';

function formatDate(value: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString();
}

function ReadinessCard({ readiness }: { readiness: FilmCertificateReadiness }) {
  return (
    <View>
      <View style={base.between}>
        <Text accessibilityRole="header" style={base.section}>What the credential requires</Text>
        {readiness.eligible
          ? <StatePill label="Eligible" accent={T.green} fill={T.enrolledBg} />
          : <Chip label="Not yet" />}
      </View>
      <Spacer h={12} />

      <View style={base.box}>
        <View style={styles.meterWrap}>
          <ProgressMeter value={readiness.topicsMastered} max={readiness.topicsRequired} />
          <Text style={base.muted}>
            {readiness.topicsMastered} of {readiness.topicsRequired} topics mastered
          </Text>
        </View>
        <RowItem label="Topics published" value={`${readiness.topicsPublished}/${readiness.topicsRequired}`} />
        <RowItem label="Open holds" value={String(readiness.openHolds)} />
      </View>

      {readiness.blockers.length > 0 && (
        <>
          <Spacer h={12} />
          <View style={base.box}>
            {readiness.blockers.map((b) => (
              <View key={b.code} style={styles.blockerRow}>
                <Glyph name="locked" size={16} color={T.muted} />
                <Text style={styles.blockerText}>{b.message}</Text>
              </View>
            ))}
          </View>
        </>
      )}
    </View>
  );
}

function IssuedCard({ certificate }: { certificate: FilmCertificate }) {
  const revoked = !!certificate.revokedAt || certificate.status === 'revoked';
  const [downloading, setDownloading] = useState(false);
  const verifyUrl = certificate.verificationCode
    ? certificateVerificationUrl(certificate.verificationCode)
    : '';

  const copyCode = async () => {
    try {
      await Clipboard.setStringAsync(certificate.verificationCode);
      Alert.alert('Copied', 'Verification code copied to your clipboard.');
    } catch {
      Alert.alert('Could not copy', 'Long-press the code to copy it manually.');
    }
  };

  const download = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const { uri } = await downloadCertificatePdf(certificate.certificateNumber);
      if (Platform.OS === 'web') return; // the browser download has already started
      if (!uri) throw new Error('The PDF could not be saved. Please try again.');
      // Lazily required so the web bundle never pulls in the native module.
      const Sharing = require('expo-sharing') as typeof import('expo-sharing');
      if (!(await Sharing.isAvailableAsync())) {
        Alert.alert('Certificate saved', 'The PDF was saved to the app cache on this device.');
        return;
      }
      await Sharing.shareAsync(uri, {
        mimeType: 'application/pdf',
        UTI: 'com.adobe.pdf',
        dialogTitle: 'Save or share your certificate',
      });
    } catch (e) {
      Alert.alert('Download failed', getErrorMessage(e));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <View style={base.box}>
      {/* The design's enrolled-banner shape: a lavender well, a deeper tile inside
          it, and the status pill at the trailing edge. */}
      <View style={base.classBanner}>
        <Tile
          name="certificate"
          color={revoked ? T.muted : T.primary}
          background={revoked ? T.locked : T.tileDeep}
        />
        <View style={base.flex}>
          <Text style={base.itemTitle}>
            {revoked ? 'Credential revoked' : 'Verified credential'}
          </Text>
          <Text style={base.muted}>{certificate.programName}</Text>
        </View>
        {revoked ? <Chip label="Revoked" /> : <StatePill label="Issued" accent={T.green} fill={T.enrolledBg} />}
      </View>

      {revoked && !!certificate.revocationReason && (
        <>
          <Spacer h={10} />
          <Notice tone="warn" text={`Reason: ${certificate.revocationReason}`} />
        </>
      )}

      <View style={styles.facts}>
        <RowItem label="Holder" value={certificate.studentName} />
        {/* The credential number is an identifier a learner quotes to an employer, a
            festival or the registry, so it takes the row's full width: a summary value
            is clipped to two lines, which can cut an id in half and make it useless. */}
        <View style={styles.certNo}>
          <Text style={base.muted}>Certificate no.</Text>
          <Text style={base.label} selectable>{certificate.certificateNumber}</Text>
        </View>
        <RowItem label="Completed" value={formatDate(certificate.completionDate)} />
        <RowItem
          label="Topics certified"
          value={`${certificate.topicsMastered ?? '—'} of ${certificate.topicsRequired ?? '—'}`}
        />
      </View>

      {!revoked && !!verifyUrl && (
        <>
          <Spacer h={12} />
          <View style={styles.qrPanel}>
            <View style={styles.qrBox}>
              <QRCode value={verifyUrl} size={124} color={QR_INK} backgroundColor={T.white} />
            </View>
            <View style={styles.qrCopy}>
              <Text style={base.label}>Scan to verify</Text>
              <Text style={base.muted}>
                Any camera opens the public registry — no account needed. The same QR is
                printed on your PDF.
              </Text>
              <Text style={[base.link, styles.qrLink]} numberOfLines={2}>
                {verifyUrl.replace(/^https?:\/\//, '')}
              </Text>
            </View>
          </View>
        </>
      )}

      {!revoked && !!certificate.verificationCode && (
        <Pressable
          onPress={() => { void copyCode(); }}
          style={({ pressed }) => [styles.verifyBox, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Copy verification code"
          hitSlop={6}
        >
          <View style={base.flex}>
            <Text style={base.muted}>Public verification code</Text>
            <Text style={[base.label, styles.verifyCode]}>{certificate.verificationCode}</Text>
          </View>
          <Copy size={16} color={T.muted} />
        </Pressable>
      )}

      {!revoked && !!certificate.verificationCode && (
        <Pressable
          onPress={() => { void download(); }}
          disabled={downloading}
          accessibilityRole="button"
          accessibilityLabel="Download certificate as PDF"
          accessibilityState={{ disabled: downloading, busy: downloading }}
          style={({ pressed }) => [
            base.button, base.secondary, styles.downloadBtn,
            downloading && styles.downloadBusy, pressed && styles.pressed,
          ]}
        >
          {downloading
            ? <ActivityIndicator color={T.primary} size="small" />
            : <Glyph name="upload" size={19} color={T.pressed} />}
          <Text style={[base.buttonText, styles.downloadText]}>
            {downloading ? 'Preparing your PDF…' : 'Download certificate (PDF)'}
          </Text>
        </Pressable>
      )}

      <Text style={styles.certFoot}>
        {revoked
          ? 'A revoked credential stays verifiable so an employer sees the revocation rather than a missing record.'
          : 'Share this code with an employer or festival. Verification returns your name, programme, completion date and status — never your email or phone.'}
      </Text>
    </View>
  );
}

export default function FilmAcademyCertificateScreen() {
  const queryClient = useQueryClient();
  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: FILM_ACADEMY_CERTIFICATE_KEY,
    queryFn: getCertificate,
  });

  useMasteryEvents(!!data);

  const issue = useMutation({
    mutationFn: requestCertificate,
    onSuccess: (result) => {
      queryClient.setQueryData(FILM_ACADEMY_CERTIFICATE_KEY, {
        readiness: result.readiness,
        certificate: result.certificate,
      });
      void queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_CERTIFICATE_KEY });
      Alert.alert(
        result.created ? 'Credential issued' : 'Already issued',
        result.certificate
          ? `Certificate ${result.certificate.certificateNumber} is now in your academy record.`
          : 'Your credential is already on file.',
      );
    },
    onError: (e) => Alert.alert('Certificate not issued', getErrorMessage(e)),
  });

  const certificate = data?.certificate ?? null;
  const readiness = data?.readiness;
  const active = !!certificate && certificate.status === 'issued' && !certificate.revokedAt;
  const revoked = !!certificate && (!!certificate.revokedAt || certificate.status === 'revoked');
  // A revoked credential is replaced by an academy administrator only. The
  // server refuses a learner self-issue with 409, so the button must not fire.
  const canRequestIssue = !!readiness?.eligible && !active && !revoked;

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title="Certificate"
        onBack={() => goBack('/film-academy')}
        onBell={() => router.push('/notifications')}
      />

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={T.primary} />}
      >
        <View style={base.body}>
          <Text accessibilityRole="header" style={base.title}>Your credential</Text>
          <Text style={base.muted}>Issued by your academy, verifiable by anyone.</Text>
          <Spacer />

          {isLoading && (
            <View style={base.empty}>
              <ActivityIndicator color={T.primary} />
              <Text style={styles.stateText}>Checking your credential…</Text>
            </View>
          )}

          {!!error && !isLoading && (
            <View style={base.empty}>
              <Text style={styles.stateText}>Could not load your certificate.</Text>
              <Pressable onPress={() => refetch()} hitSlop={10} accessibilityRole="button" style={styles.linkTap}>
                <Text style={base.link}>Try again</Text>
              </Pressable>
            </View>
          )}

          {!isLoading && !error && (
            <>
              {certificate ? <IssuedCard certificate={certificate} /> : null}
              {certificate && readiness ? <Spacer /> : null}
              {readiness ? <ReadinessCard readiness={readiness} /> : null}

              {revoked && (
                <>
                  <Spacer h={12} />
                  <Notice
                    tone="warn"
                    text="This credential was revoked. Only an academy administrator can issue a replacement, so contact your academy — this page cannot reissue it."
                  />
                </>
              )}

              {!revoked && !canRequestIssue && !active && (
                <>
                  <Spacer h={12} />
                  <Notice
                    tone="info"
                    text="The issue button unlocks only when the server reports every topic published and mastered at 85% or higher, with no open hold. Until then this page shows exactly what remains."
                  />
                </>
              )}

              <Pressable
                onPress={() => router.push('/film-academy/path' as never)}
                accessibilityRole="button"
                hitSlop={8}
                style={styles.pathLink}
              >
                <Text style={base.link}>Open your topic path</Text>
                <Glyph name="next" size={16} color={T.pressed} />
              </Pressable>
            </>
          )}
        </View>
      </ScrollView>

      {!isLoading && !error && (
        <StickyBar>
          <Button
            title={issue.isPending
              ? 'Checking…'
              : (active
                ? 'Credential already issued'
                : revoked ? 'Ask your academy to reissue' : 'Issue my certificate')}
            icon="certificate"
            onPress={() => issue.mutate()}
            disabled={!canRequestIssue || issue.isPending}
            testID="film-academy-certificate-issue"
          />
        </StickyBar>
      )}
    </SafeAreaView>
  );
}

// Screen-local only for what the prototype has no rule for: the fact stack's spacing
// under the banner, the QR pairing, and the read-only blocker line (the design's
// `item` row is reserved for things you can tap).
const styles = StyleSheet.create({
  scroll:      { paddingBottom: 24 },
  stateText:   { ...base.muted, textAlign: 'center' },
  linkTap:     { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  meterWrap:   { paddingBottom: 12 },
  facts:       { marginTop: 12 },
  // Same hairline rhythm as `summaryRow`, but label over value so an id keeps its
  // full width instead of the value column's two-line clip.
  certNo:      {
    paddingVertical: 12, gap: 4, borderBottomWidth: 1, borderColor: T.border,
  },
  blockerRow:  {
    flexDirection: 'row', gap: 10, alignItems: 'flex-start',
    paddingVertical: 12, borderBottomWidth: 1, borderColor: T.border,
  },
  blockerText: { ...base.muted, flex: 1, lineHeight: 20 },
  qrPanel:     { flexDirection: 'row', alignItems: 'center', gap: 14 },
  qrBox:       { backgroundColor: T.white, borderRadius: 12, borderWidth: 1, borderColor: T.border, padding: 10 },
  qrCopy:      { flex: 1, gap: 4, minWidth: 0 },
  qrLink:      { fontSize: 12, lineHeight: 18 },
  verifyBox:   {
    flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44,
    marginTop: 12, paddingVertical: 12, borderTopWidth: 1, borderColor: T.border,
  },
  verifyCode:  { letterSpacing: 1.5, marginTop: 2 },
  downloadBtn: { marginTop: 12 },
  downloadBusy:  base.disabledVeil,
  downloadText:{ color: T.pressed },
  pressed:     base.pressed,
  certFoot:    { ...base.muted, marginTop: 12 },
  pathLink:    {
    flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center',
    minHeight: 44, marginTop: 16,
  },
});
