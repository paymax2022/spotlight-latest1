import Check from 'lucide-react-native/icons/check';
import Copy from 'lucide-react-native/icons/copy';
import Link2 from 'lucide-react-native/icons/link-2';
import Clock from 'lucide-react-native/icons/clock';
import XCircle from 'lucide-react-native/icons/x-circle';
import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable, Share } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Colors } from '@/constants/tokens';
import { showToast } from '@/store/toastStore';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import TextInputField from '@/components/TextInputField';
import PrimaryButton from '@/components/PrimaryButton';
import { DisclosureCard } from '@/features/referral/components';
import { useAliasRequest, useRequestAlias } from '@/features/referral/invite/hooks';
import type { AliasPlatform, AliasPlatformChoice } from '@/features/referral/invite/types';
import {
  normalizeAliasChoice,
  validateAliasChoices,
  ALIAS_CHOICE_ERRORS,
} from '@/features/referral/invite/aliasRules';

// M-INV-05 → INVITE-001 — a member REQUESTS a custom /j/<alias> door that
// redirects to their own referral code. It is a request, not a link: nothing is
// live until an admin approves it, so this screen shows a STATE (pending /
// approved / rejected / revoked) and the form is only reachable when there is
// nothing open. The reviewer needs to see who is asking, so at least one
// social platform with the handle the member actually posts under is required;
// follower counts are optional context and never unlock anything.
async function copyText(value: string): Promise<boolean> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Clipboard = require('expo-clipboard');
    if (Clipboard?.setStringAsync) { await Clipboard.setStringAsync(value); return true; }
  } catch { /* fall through */ }
  try { await Share.share({ message: value }); return true; } catch { return false; }
}

const PLATFORMS: { key: AliasPlatform; label: string }[] = [
  { key: 'instagram', label: 'Instagram' },
  { key: 'facebook', label: 'Facebook' },
  { key: 'x', label: 'X' },
  { key: 'youtube', label: 'YouTube' },
  { key: 'snapchat', label: 'Snapchat' },
];

type ChoiceDraft = { handle: string; followers: string; on: boolean };

export default function CustomLinkScreen() {
  const { data, isLoading, isError, refetch } = useAliasRequest();
  const request = useRequestAlias();
  const [aliasInput, setAliasInput] = useState('');
  const [note, setNote] = useState('');
  const [drafts, setDrafts] = useState<Record<AliasPlatform, ChoiceDraft>>(() =>
    Object.fromEntries(PLATFORMS.map((p) => [p.key, { handle: '', followers: '', on: false }])) as Record<AliasPlatform, ChoiceDraft>,
  );
  const [copied, setCopied] = useState(false);

  const alias = useMemo(() => normalizeAliasChoice(aliasInput), [aliasInput]);
  const aliasBad = aliasInput.trim().length > 0 && alias === '';

  const picked = PLATFORMS.filter((p) => drafts[p.key].on);
  const choices = (): AliasPlatformChoice[] =>
    picked.map((p) => {
      const d = drafts[p.key];
      const followers = d.followers.trim() === '' ? undefined : Number(d.followers);
      return {
        platform: p.key,
        handle: d.handle.trim(),
        ...(followers !== undefined && Number.isFinite(followers) ? { followers } : {}),
      };
    });

  const status = data?.status ?? 'none';

  const onSubmit = () => {
    if (!alias || aliasBad) {
      showToast({ variant: 'error', title: 'That link name won\u2019t work', message: ALIAS_CHOICE_ERRORS.alias_invalid });
      return;
    }
    const rule = validateAliasChoices(choices());
    if (rule) {
      showToast({ variant: 'error', title: 'One thing is missing', message: ALIAS_CHOICE_ERRORS[rule] ?? rule });
      return;
    }
    request.mutate(
      {
        alias,
        platforms: choices(),
        ...(note.trim() ? { note: note.trim() } : {}),
      },
      {
        onSuccess: () => {
          setAliasInput(''); setNote('');
          setDrafts(Object.fromEntries(PLATFORMS.map((p) => [p.key, { handle: '', followers: '', on: false }])) as Record<AliasPlatform, ChoiceDraft>);
          showToast({ variant: 'success', title: 'Request sent', message: 'Our team will review it before your link goes live.' });
        },
        onError: (err: unknown) => {
          const raw = String(err);
          if (raw.includes('alias_taken')) {
            showToast({ variant: 'error', title: 'That link is taken', message: 'Someone already uses that name. Try another.' });
          } else if (raw.includes('request_open')) {
            showToast({ variant: 'error', title: 'You already have a request', message: 'Wait for the review before sending another.' });
          } else {
            showToast({ variant: 'error', title: 'Could not send the request', message: 'Check your details and try again.' });
          }
        },
      },
    );
  };

  const onCopy = async (url: string) => {
    const ok = await copyText(url);
    if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1800); }
  };

  const canSubmit = !aliasBad && alias.length > 0 && picked.length > 0 && picked.every((p) => drafts[p.key].handle.trim().length > 0);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Custom link" />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <DisclosureCard tone="info" body="Request a personalised invite link. Our team reviews every request before it goes live — the link points to your own referral code, so anyone who joins through it counts for you." />

        {isLoading ? (
          <StateView kind="loading" compact message="Checking your link…" />
        ) : isError ? (
          <StateView kind="error" compact message="Couldn't load your link status." actionLabel="Retry" onAction={refetch} />
        ) : status === 'approved' ? (
          <View style={styles.statusCard}>
            <View style={styles.linkHead}>
              <Text style={styles.linkUrl} numberOfLines={1}>{data?.url}</Text>
              <Pressable onPress={() => data?.url && onCopy(data.url)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Copy link">
                {copied ? <Check size={18} color={Colors.tertiaryContainer} strokeWidth={2.4} /> : <Copy size={18} color={Colors.primary} strokeWidth={2} />}
              </Pressable>
            </View>
            <View style={styles.statRow}>
              <Link2 size={14} color={Colors.onSurfaceVariant} strokeWidth={2} />
              <Text style={styles.statText}>{data?.clicks ?? 0} people opened your link</Text>
            </View>
          </View>
        ) : status === 'pending' ? (
          <View style={styles.statusCard}>
            <View style={styles.statusHead}>
              <Clock size={18} color={Colors.primary} strokeWidth={2} />
              <Text style={styles.statusTitle}>Request sent — waiting for review</Text>
            </View>
            <Text style={styles.statusText}>Your link <Text style={styles.mono}>/{data?.alias}</Text> is queued. We’ll notify you once it’s approved.</Text>
          </View>
        ) : status === 'rejected' || status === 'revoked' ? (
          <View style={styles.statusCard}>
            <View style={styles.statusHead}>
              <XCircle size={18} color={Colors.error} strokeWidth={2} />
              <Text style={styles.statusTitle}>{status === 'rejected' ? 'Request not approved' : 'Link turned off'}</Text>
            </View>
            {data?.reason_code ? <Text style={styles.statusText}>Reason: {data.reason_code}</Text> : null}
            <Text style={styles.statusText}>You can send a new request below.</Text>
          </View>
        ) : null}

        {/* The form is reachable when there is nothing open: none, rejected, revoked.
            A pending request has no form — one open request per member. */}
        {status !== 'pending' && (
          <View style={styles.form}>
            <TextInputField
              label="Your link name"
              placeholder="e.g. chidi-lagos"
              value={aliasInput}
              onChangeText={setAliasInput}
              autoCapitalize="none"
              error={aliasBad ? ALIAS_CHOICE_ERRORS.alias_invalid : undefined}
              leftIcon={<Link2 size={16} color={Colors.onSurfaceVariant} strokeWidth={2} />}
            />
            {alias.length > 0 && !aliasBad && (
              <Text style={styles.preview}>spotlightng.com/j/{alias}</Text>
            )}

            <Text style={styles.groupLabel}>Where do you post? (pick at least one)</Text>
            <View style={styles.chipRow}>
              {PLATFORMS.map((p) => {
                const on = drafts[p.key].on;
                return (
                  <Pressable
                    key={p.key}
                    onPress={() => setDrafts((d) => ({ ...d, [p.key]: { ...d[p.key], on: !on } }))}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    style={[styles.chip, on && styles.chipOn]}
                  >
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>{p.label}</Text>
                  </Pressable>
                );
              })}
            </View>

            {picked.map((p) => (
              <View key={p.key} style={styles.handleBlock}>
                <TextInputField
                  label={`${p.label} handle`}
                  placeholder="e.g. @chidi.eats"
                  value={drafts[p.key].handle}
                  onChangeText={(v) => setDrafts((d) => ({ ...d, [p.key]: { ...d[p.key], handle: v } }))}
                  autoCapitalize="none"
                />
                <TextInputField
                  label={`${p.label} followers (optional)`}
                  placeholder="e.g. 1500"
                  value={drafts[p.key].followers}
                  onChangeText={(v) => setDrafts((d) => ({ ...d, [p.key]: { ...d[p.key], followers: v.replace(/[^0-9]/g, '') } }))}
                  keyboardType="number-pad"
                />
              </View>
            ))}

            <TextInputField
              label="Note to the reviewer (optional)"
              placeholder="e.g. I run a food page in Lagos"
              value={note}
              onChangeText={setNote}
              multiline
            />

            <PrimaryButton
              label={status === 'none' ? 'Send request' : 'Send a new request'}
              onPress={onSubmit}
              disabled={!canSubmit}
              loading={request.isPending}
            />
            <Text style={styles.fine}>Reviews take a short while. Your normal invite code keeps working in the meantime.</Text>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  scroll: { paddingHorizontal: Spacing.containerMargin, paddingBottom: 80, gap: Spacing.md },
  form: { gap: Spacing.sm },
  statusCard: { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, padding: Spacing.md, gap: 8 },
  statusHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  statusTitle: { ...Typography.titleMd, color: Colors.onSurface, flex: 1 },
  statusText: { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  mono: { fontFamily: 'monospace' },
  linkHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  linkUrl: { ...Typography.bodyMd, color: Colors.onSurface, flex: 1 },
  statRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  statText: { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  groupLabel: { ...Typography.labelLg, color: Colors.onSurface, marginTop: Spacing.xs },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderRadius: Radius.full, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, backgroundColor: Colors.surfaceContainerLow, paddingHorizontal: Spacing.md, paddingVertical: 6 },
  chipOn: { borderColor: Colors.primary, backgroundColor: Colors.primaryContainer },
  chipText: { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  chipTextOn: { color: Colors.onPrimaryContainer, fontWeight: '600' },
  handleBlock: { gap: Spacing.sm, marginTop: Spacing.xs },
  preview: { ...Typography.bodySm, color: Colors.primary, fontFamily: 'monospace' },
  fine: { ...Typography.caption, color: Colors.onSurfaceVariant },
});
