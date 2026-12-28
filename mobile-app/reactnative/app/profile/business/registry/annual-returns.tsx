import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Platform, KeyboardAvoidingView, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import CalendarClock from 'lucide-react-native/icons/calendar-clock';
import CheckCircle2 from 'lucide-react-native/icons/circle-check';
import Paperclip from 'lucide-react-native/icons/paperclip';
import ShieldAlert from 'lucide-react-native/icons/shield-exclamation-point';
import X from 'lucide-react-native/icons/x';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import TextInputField from '@/components/TextInputField';
import PrimaryButton from '@/components/PrimaryButton';
import SegmentedControl from '@/components/SegmentedControl';
import { FeeBreakdown } from '@/features/business/FeeBreakdown';
import { RegistryDocumentCard } from '@/features/business/RegistryDocumentCard';
import { registryStatusChip } from '@/features/business/registryDisplay';
import { toneColors } from '@/features/business/statusDisplay';
import {
  pickRegistryAttachment,
  attachmentSizeLabel,
  AttachmentRejected,
  type RegistryAttachment,
} from '@/features/business/registryAttachment';
import { outstandingReturns, annualReturnsQuote, purchase } from '@/api/registry.api';
import { getWallet } from '@/api/wallet.api';
import { nairaToKobo, sanitizeMoneyInput } from '@/utils/money';
import { getErrorMessage } from '@/utils/errorMapper';
import type {
  RegistryAnnualQuote,
  RegistryOutstandingReturns,
  RegistryPurchaseReceipt,
} from '@/types/registry';

/**
 * Annual-returns filing history and the paid filing rail.
 *
 * The three figures on this screen are deliberately not reconciled against each other:
 *   · quote.costKobo  — CAC's own charge for the listed years (nothing to do with what we bill)
 *   · quote.priceKobo — the admin-editable merchant price (a flat row, not cost + margin)
 *   · receipt split   — task.priceKobo / task.platformFeeKobo, the only place the two ledger legs
 *                       exist, so the "includes platform fee" line appears AFTER the purchase.
 * Deriving a split from the first two would print a number the ledger does not hold.
 *
 * Two hard gates, both learned from the provider contract rather than invented:
 *   · Filing is a Business Name service. Reads work for any type; a company filing is refused by
 *     CAC — and it would be refused after the debit, so the button is disabled instead.
 *   · Every filed year needs its supporting document and its two figures. A blank net asset would
 *     reach CAC as 0, which misstates the return more usefully than refusing to send it.
 */
const YEAR_FIELDS: { key: 'netAsset' | 'turnOver'; label: string; hint: string }[] = [
  { key: 'netAsset', label: 'Net asset for the year (₦)', hint: 'As the accounts state it.' },
  { key: 'turnOver', label: 'Turnover for the year (₦)',   hint: 'As the accounts state it.' },
];

const READ_TYPES = [
  { value: 'business_name', label: 'Business name' },
  { value: 'company', label: 'Company' },
];

type Figures = { netAsset: string; turnOver: string };

export default function RegistryAnnualReturnsScreen() {
  const params = useLocalSearchParams<{ rc?: string; type?: string }>();
  const [rc, setRc] = useState((params.rc ?? '').trim().toUpperCase());
  const [type, setType] = useState<string>(params.type || 'business_name');
  const [history, setHistory] = useState<RegistryOutstandingReturns | null>(null);
  const [quote, setQuote] = useState<RegistryAnnualQuote | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [files, setFiles] = useState<Record<string, RegistryAttachment>>({});
  const [figures, setFigures] = useState<Record<string, Figures>>({});
  const [attachError, setAttachError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<RegistryPurchaseReceipt | null>(null);

  const { data: wallet } = useQuery({ queryKey: ['wallet', 'balance'], queryFn: getWallet, staleTime: 0 });
  // Unknown balance hides the affordability line instead of claiming ₦0 — the server still refuses
  // a debit it cannot cover, so nothing is being bypassed by omitting the figure.
  const walletKobo = wallet && !wallet.balanceUnavailable ? nairaToKobo(wallet.balance) : undefined;

  const read = useMutation({
    mutationFn: async () => {
      const [outstanding, quoteRes] = await Promise.allSettled([
        outstandingReturns(rc, type),
        annualReturnsQuote(rc, type),
      ]);
      return {
        outstanding: outstanding.status === 'fulfilled' ? outstanding.value : null,
        outstandingError: outstanding.status === 'rejected' ? getErrorMessage(outstanding.reason) : null,
        quote: quoteRes.status === 'fulfilled' ? quoteRes.value : null,
        quoteError: quoteRes.status === 'rejected' ? getErrorMessage(quoteRes.reason) : null,
      };
    },
    onSuccess: ({ outstanding, outstandingError, quote: q, quoteError }) => {
      setHistory(outstanding);
      setQuote(q);
      setReadError(outstandingError && quoteError ? outstandingError : quoteError);
      const years = q?.years?.length ? q.years : (outstanding?.toBeFiled ?? []).map(String);
      setSelected(years);
      setFiles({});
      setFigures({});
      setReceipt(null);
      setAttachError(null);
    },
  });

  const file = useMutation({
    mutationFn: () =>
      purchase({
        serviceKey: 'annual_returns_filing',
        rcNumber: rc,
        entityType: type,
        filings: selected.map((y) => ({
          financialYear: y,
          netAsset: Number(figures[y]?.netAsset ?? 0) || 0,
          turnOver: Number(figures[y]?.turnOver ?? 0) || 0,
          file: files[y]?.base64 ?? '',
        })),
      }),
    onSuccess: setReceipt,
  });

  const toggleYear = (y: string) =>
    setSelected((prev) => (prev.includes(y) ? prev.filter((v) => v !== y) : [...prev, y]));

  const attach = async (y: string) => {
    setAttachError(null);
    try {
      const picked = await pickRegistryAttachment();
      if (picked) setFiles((prev) => ({ ...prev, [y]: picked }));
    } catch (err) {
      setAttachError(err instanceof AttachmentRejected ? err.message : getErrorMessage(err));
    }
  };

  const years = quote?.years?.length ? quote.years : (history?.toBeFiled ?? []).map(String);
  const complete = selected.length > 0 && selected.every((y) => files[y] && figures[y]?.netAsset && figures[y]?.turnOver);
  const insufficient = walletKobo != null && quote != null && walletKobo < quote.priceKobo;
  const canFile = Boolean(rc.trim()) && quote != null && quote.canProceed && type === 'business_name' && complete && !insufficient;

  const fileNote = useMemo(() => {
    if (!quote) return 'Read the filing history first — the price comes from the live quote, not a constant.';
    if (type !== 'business_name') return 'CAC files annual returns for business names only, so this rail is closed for the selected type. The history read above still applies.';
    if (!quote.canProceed) return 'CAC will not accept a filing while this entity is blocked. Settle the outstanding items, or ask CAC through support, before paying.';
    if (!selected.length) return 'Select at least one financial year to file.';
    if (!complete) return 'Each selected year needs its supporting document plus the net asset and turnover figures — a filing reaches CAC without them and is refused after the debit.';
    if (insufficient) return 'Top up the wallet to file these returns.';
    return undefined;
  }, [quote, type, selected.length, complete, insufficient]);

  const chip = receipt ? registryStatusChip(receipt.task.status) : null;
  const chipColors = chip ? toneColors(chip.tone) : null;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Annual returns" subtitle="Filing history, then the paid filing" />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={[styles.intro, shadow1]}>
            <CalendarClock size={20} color="#A15C00" strokeWidth={2} />
            <Text style={styles.introText}>
              The history reads are free. Filing is the paid rail: the wallet is debited at
              submission, once per attempt, and the charge is the published rate for the rail.
            </Text>
          </View>

          <Text style={styles.fieldLabel}>Entity type</Text>
          <SegmentedControl
            options={READ_TYPES}
            value={type}
            onChange={(v) => { setType(v); setQuote(null); setHistory(null); setReceipt(null); }}
          />

          <TextInputField
            label="BN / RC number"
            placeholder="e.g. BN1234567"
            autoCapitalize="characters"
            autoCorrect={false}
            value={rc}
            onChangeText={(v) => { setRc(v.toUpperCase()); setQuote(null); setHistory(null); setReceipt(null); }}
          />

          {readError ? <Text style={styles.apiError}>{readError}</Text> : null}

          <PrimaryButton
            label={read.isPending ? 'Reading CAC…' : 'Check filing history'}
            onPress={() => read.mutate()}
            loading={read.isPending}
            disabled={rc.trim().length < 4}
            style={styles.searchBtn}
          />

          {history ? (
            <View style={[styles.card, shadow1]}>
              <Text style={styles.cardTitle}>Filing history</Text>
              <YearRow label="To be filed" years={history.toBeFiled} tone="pending" />
              <YearRow label="Filed" years={history.filledYears} tone="success" />
              <YearRow label="Filed, awaiting processing" years={history.pendingYears} tone="pending" />
              <View style={[styles.gate, history.canProceed ? styles.gateOk : styles.gateBad]}>
                {history.canProceed
                  ? <CheckCircle2 size={18} color="#15803D" strokeWidth={2} />
                  : <ShieldAlert size={18} color={Colors.error} strokeWidth={2} />}
                <Text style={history.canProceed ? styles.gateTextOk : styles.gateTextBad}>
                  {history.canProceed
                    ? 'CAC accepts a filing for this entity.'
                    : 'CAC is blocking this entity until the outstanding returns are settled.'}
                </Text>
              </View>
            </View>
          ) : null}

          {quote ? (
            <>
              <View style={styles.moneyBlock}>
                <FeeBreakdown
                  priceKobo={quote.priceKobo}
                  cacStatedKobo={quote.costKobo}
                  walletKobo={walletKobo}
                  label="Annual returns filing"
                  note="The amount above is our published rate for the rail; it is not CAC's fee plus a mark-up."
                />
              </View>

              <Text style={styles.fieldLabel}>Years to file</Text>
              {years.length ? (
                <View style={styles.chips}>
                  {years.map((y) => {
                    const on = selected.includes(y);
                    return (
                      <Pressable
                        key={y}
                        onPress={() => toggleYear(y)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: on }}
                        style={[styles.yearChip, on && styles.yearChipOn]}
                      >
                        <Text style={[styles.yearChipText, on && styles.yearChipTextOn]}>{y}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : (
                <Text style={styles.muted}>CAC reports no outstanding financial year for this entity.</Text>
              )}

              {attachError ? <Text style={styles.apiError}>{attachError}</Text> : null}

              {selected.map((y) => (
                <View key={y} style={[styles.card, shadow1]}>
                  <Text style={styles.yearTitle}>{y} return</Text>
                  {YEAR_FIELDS.map((f) => (
                    <TextInputField
                      key={f.key}
                      label={f.label}
                      placeholder="0"
                      keyboardType="numeric"
                      value={figures[y]?.[f.key] ?? ''}
                      onChangeText={(v) =>
                        setFigures((prev) => {
                          const cur = prev[y] ?? { netAsset: '', turnOver: '' };
                          return { ...prev, [y]: { ...cur, [f.key]: sanitizeMoneyInput(v) } };
                        })
                      }
                    />
                  ))}
                  {files[y] ? (
                    <View style={styles.fileRow}>
                      <Paperclip size={15} color={Colors.onSurfaceVariant} strokeWidth={2} />
                      <Text style={styles.fileName} numberOfLines={1}>{files[y].name}</Text>
                      <Text style={styles.fileSize}>{attachmentSizeLabel(files[y].bytes)}</Text>
                      <Pressable
                        onPress={() => setFiles((prev) => { const n = { ...prev }; delete n[y]; return n; })}
                        hitSlop={12}
                        accessibilityRole="button"
                        accessibilityLabel={`Remove the ${y} document`}
                      >
                        <X size={16} color={Colors.onSurfaceVariant} strokeWidth={2} />
                      </Pressable>
                    </View>
                  ) : (
                    <Pressable
                      onPress={() => attach(y)}
                      style={({ pressed }) => [styles.attachBtn, pressed && { opacity: 0.9 }]}
                      accessibilityRole="button"
                    >
                      <Paperclip size={15} color={Colors.primary} strokeWidth={2} />
                      <Text style={styles.attachText}>Attach the {y} supporting document</Text>
                    </Pressable>
                  )}
                </View>
              ))}

              <PrimaryButton
                label={file.isPending ? 'Filing with CAC…' : `Pay ${`₦${(quote.priceKobo / 100).toLocaleString('en-NG', { maximumFractionDigits: 0 })}`} and file ${selected.length || ''} return${selected.length === 1 ? '' : 's'}`.trim()}
                onPress={() => file.mutate()}
                loading={file.isPending}
                disabled={!canFile}
                style={styles.payBtn}
              />
              {fileNote ? <Text style={styles.note}>{fileNote}</Text> : null}
              {file.isError ? <Text style={styles.apiError}>{getErrorMessage(file.error)}</Text> : null}
              {file.isError ? (
                <Text style={styles.note}>
                  The debit may already be posted. Retry with the same rail rather than starting a new
                  one — the task list shows what was charged.
                </Text>
              ) : null}
            </>
          ) : null}

          {receipt ? (
            <View style={[styles.card, shadow1]}>
              <View style={styles.cardHead}>
                <Text style={styles.cardTitle}>Filing receipt</Text>
                {chip && chipColors ? (
                  <Text style={[styles.chip, { backgroundColor: chipColors.bg, color: chipColors.fg }]}>{chip.label}</Text>
                ) : null}
              </View>
              {receipt.replayed ? <Text style={styles.note}>Replayed: this attempt was already charged, so no second debit was made.</Text> : null}
              <FeeBreakdown
                priceKobo={receipt.task.priceKobo}
                platformFeeKobo={receipt.task.platformFeeKobo}
                walletKobo={walletKobo}
                label="Charged to your wallet"
              />
              <AckRows receipt={receipt} />
              <RegistryDocumentCard document={receipt.document} caption="Acknowledgement" />
              <Pressable
                onPress={() => router.push(`/profile/business/registry/task?id=${encodeURIComponent(receipt.task.id)}` as never)}
                style={({ pressed }) => [styles.linkBtn, pressed && { opacity: 0.9 }]}
                accessibilityRole="button"
              >
                <Text style={styles.linkText}>Open this task in your registry activity</Text>
              </Pressable>
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function YearRow({ label, years, tone }: { label: string; years: number[]; tone: 'pending' | 'success' }) {
  const colors = toneColors(tone);
  if (!years.length) return null;
  return (
    <View style={styles.row}>
      <Text style={styles.rowKey}>{label}</Text>
      <Text style={[styles.rowVal, { color: colors.fg }]}>{years.join(' · ')}</Text>
    </View>
  );
}

/** CAC's acknowledgement: the per-year references, plus the aggregate status when it reports one. */
function AckRows({ receipt }: { receipt: RegistryPurchaseReceipt }) {
  const ack = (receipt.data ?? {}) as { references?: Record<string, string>; transactionRef?: string; status?: string; filedYears?: string[] };
  const refs = Object.entries(ack.references ?? {});
  if (!refs.length && !ack.transactionRef && !ack.status && !ack.filedYears?.length) return null;
  return (
    <View style={styles.rows}>
      {ack.status ? <Row k="CAC status" v={ack.status} /> : null}
      {ack.filedYears?.length ? <Row k="Years accepted" v={ack.filedYears.join(' · ')} /> : null}
      {refs.map(([year, ref]) => <Row key={year} k={`Reference ${year}`} v={ref} />)}
      {!refs.length && ack.transactionRef ? <Row k="Reference" v={ack.transactionRef} /> : null}
    </View>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowKey}>{k}</Text>
      <Text style={styles.rowVal}>{v}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe:         { flex: 1, backgroundColor: Colors.background },
  flex:         { flex: 1 },
  content:      { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.xxl, paddingTop: Spacing.sm },
  intro:        { flexDirection: 'row', gap: Spacing.sm, alignItems: 'flex-start', backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginBottom: Spacing.lg },
  introText:    { ...Typography.bodySm, color: Colors.onSurfaceVariant, flex: 1, lineHeight: 18 },
  fieldLabel:   { ...Typography.labelMd, color: Colors.onSurface, marginTop: Spacing.lg, marginBottom: Spacing.sm },
  searchBtn:    { marginTop: Spacing.lg },
  payBtn:       { marginTop: Spacing.lg },
  apiError:     { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.md, lineHeight: 18 },
  note:         { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.sm, lineHeight: 18 },
  muted:        { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  card:         { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginTop: Spacing.lg },
  cardHead:     { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.xs },
  cardTitle:    { ...Typography.titleMd, color: Colors.onSurface, flex: 1 },
  yearTitle:    { ...Typography.labelLg, color: Colors.onSurface, marginBottom: Spacing.xs },
  moneyBlock:   { marginTop: Spacing.lg },
  rows:         { gap: Spacing.xs, marginTop: Spacing.sm },
  row:          { flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.md, paddingVertical: Spacing.xs },
  rowKey:       { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  rowVal:       { ...Typography.labelMd, color: Colors.onSurface, flexShrink: 1, textAlign: 'right' },
  chips:        { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  yearChip:     { paddingHorizontal: Spacing.md, paddingVertical: Spacing.xs, borderRadius: Radius.full, backgroundColor: Colors.surfaceContainerHigh, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  yearChipOn:   { backgroundColor: Colors.primaryContainer, borderColor: Colors.primary },
  yearChipText: { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  yearChipTextOn:{ color: Colors.onPrimaryContainer },
  gate:         { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.xs, marginTop: Spacing.md, paddingTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.surfaceContainerHigh },
  gateOk:       { borderTopColor: '#15803D' },
  gateBad:      { borderTopColor: Colors.error },
  gateTextOk:   { ...Typography.labelSm, color: '#15803D', flex: 1, lineHeight: 17 },
  gateTextBad:  { ...Typography.labelSm, color: Colors.error, flex: 1, lineHeight: 17 },
  attachBtn:    { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginTop: Spacing.sm, paddingVertical: Spacing.sm },
  attachText:   { ...Typography.labelMd, color: Colors.primary },
  fileRow:      { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginTop: Spacing.sm, paddingTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.surfaceContainerHigh },
  fileName:     { ...Typography.labelSm, color: Colors.onSurface, flex: 1 },
  fileSize:     { ...Typography.caption, color: Colors.onSurfaceVariant },
  chip:         { ...Typography.labelSm, paddingHorizontal: Spacing.sm, paddingVertical: 4, borderRadius: Radius.full, overflow: 'hidden', fontWeight: '700' },
  linkBtn:      { marginTop: Spacing.md },
  linkText:     { ...Typography.labelMd, color: Colors.primary },
});
