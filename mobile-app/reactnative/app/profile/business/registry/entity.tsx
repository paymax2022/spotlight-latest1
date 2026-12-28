import React from 'react';
import { View, Text, ScrollView, StyleSheet, Platform, KeyboardAvoidingView, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import CalendarClock from 'lucide-react-native/icons/calendar-clock';
import CheckCircle2 from 'lucide-react-native/icons/circle-check';
import FileText from 'lucide-react-native/icons/file-text';
import ScanSearch from 'lucide-react-native/icons/scan-search';
import XCircle from 'lucide-react-native/icons/circle-x';
import { useMutation } from '@tanstack/react-query';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import TextInputField from '@/components/TextInputField';
import PrimaryButton from '@/components/PrimaryButton';
import SegmentedControl from '@/components/SegmentedControl';
import { lookupEntity, lookupEntityByTin, lineOfBusiness } from '@/api/registry.api';
import { entityStatusTone } from '@/features/business/registryDisplay';
import { toneColors } from '@/features/business/statusDisplay';
import { getErrorMessage } from '@/utils/errorMapper';
import type { RegistryEntityLookup, RegistryEntityType } from '@/types/registry';

/** "28 Jun 2026", or the raw string when CAC's date does not parse — never a blank or an epoch date. */
function displayDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}

type Mode = 'rc' | 'tin';

// `lp` and `llp` are readable here and nowhere else: the documented API exposes the partnership
// types only as lookup entity types, which is exactly why this screen offers them and the
// registration flow refuses them.
const TYPE_OPTIONS: { value: RegistryEntityType; label: string }[] = [
  { value: 'company',       label: 'Company' },
  { value: 'business_name', label: 'Business name' },
  { value: 'lp',            label: 'LP' },
  { value: 'llp',           label: 'LLP' },
];

const TYPE_LABEL: Record<string, string> = {
  company:              'Limited company',
  business_name:        'Business name',
  incorporated_trustee: 'Incorporated trustee',
  lp:                   'Limited partnership',
  llp:                  'Limited liability partnership',
};

export default function RegistryEntityScreen() {
  const params = useLocalSearchParams<{ rc?: string; type?: string }>();
  const [mode, setMode] = React.useState<Mode>('rc');
  const [rc, setRc] = React.useState((params.rc ?? '').trim().toUpperCase());
  const [tin, setTin] = React.useState('');
  const [type, setType] = React.useState<RegistryEntityType>((params.type as RegistryEntityType) || 'company');
  const [result, setResult] = React.useState<RegistryEntityLookup | null>(null);
  const [lob, setLob] = React.useState<string[] | null>(null);

  const lookup = useMutation({
    mutationFn: () => (mode === 'rc' ? lookupEntity({ rc, type }) : lookupEntityByTin(tin)),
    onSuccess: (out) => { setResult(out); setLob(null); },
  });

  const lobQuery = useMutation({
    mutationFn: () => lineOfBusiness(result?.rcNumber || rc, mode === 'rc' ? type : undefined),
    onSuccess: setLob,
  });

  const canSearch = mode === 'rc' ? rc.trim().length >= 4 : tin.trim().length >= 5;
  const tone = entityStatusTone(result?.record.entity_status);
  const tc = toneColors(tone);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Company record" subtitle="Read the registered particulars" />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={[styles.intro, shadow1]}>
            <ScanSearch size={20} color={Colors.secondary} strokeWidth={2} />
            <Text style={styles.introText}>
              A number CAC does not know is reported as not found, not as a network failure — so an
              empty answer here really means the registry has no such record.
            </Text>
          </View>

          <SegmentedControl
            options={[{ value: 'rc', label: 'By RC / BN' }, { value: 'tin', label: 'By TIN' }]}
            value={mode}
            onChange={(v) => { setMode(v); setResult(null); lookup.reset(); }}
          />

          {mode === 'rc' ? (
            <>
              <Text style={styles.fieldLabel}>Entity type</Text>
              <SegmentedControl options={TYPE_OPTIONS} value={type} onChange={setType} scrollable />
              <View style={styles.field}>
                <TextInputField
                  label="RC / BN number"
                  placeholder="e.g. RC1234567 or BN1234567"
                  autoCapitalize="characters"
                  autoCorrect={false}
                  value={rc}
                  onChangeText={(v) => { setRc(v.toUpperCase()); setResult(null); }}
                />
              </View>
            </>
          ) : (
            <View style={styles.field}>
              <TextInputField
                label="Tax identification number"
                placeholder="e.g. 12345678-0001"
                autoCapitalize="characters"
                autoCorrect={false}
                value={tin}
                onChangeText={(v) => { setTin(v); setResult(null); }}
              />
            </View>
          )}

          {lookup.isError ? <Text style={styles.apiError}>{getErrorMessage(lookup.error)}</Text> : null}

          <PrimaryButton
            label={lookup.isPending ? 'Searching…' : 'Search CAC'}
            onPress={() => lookup.mutate()}
            loading={lookup.isPending}
            disabled={!canSearch}
            style={styles.searchBtn}
          />

          {result ? (
            <View style={[styles.card, shadow1]}>
              <View style={styles.cardHead}>
                {tone === 'danger'
                  ? <XCircle size={22} color={Colors.error} strokeWidth={2} />
                  : <CheckCircle2 size={22} color="#15803D" strokeWidth={2} />}
                <Text style={styles.cardTitle} numberOfLines={2}>
                  {result.record.entity_name || result.rcNumber}
                </Text>
                <Text style={[styles.chip, { backgroundColor: tc.bg, color: tc.fg }]}>
                  {result.record.entity_status || (result.active ? 'Active' : 'Unknown')}
                </Text>
              </View>

              <Row k="RC / BN" v={result.record.rc_number || result.rcNumber} />
              <Row k="Entity type" v={TYPE_LABEL[result.entityType] || result.entityType || '—'} />
              <Row k="Active with CAC" v={result.active ? 'Yes' : 'No'} />
              {result.record.tin ? <Row k="TIN" v={result.record.tin} /> : null}
              {result.record.registration_date ? <Row k="Registered" v={displayDate(result.record.registration_date)} /> : null}
              {result.record.address ? <Row k="Address" v={result.record.address} /> : null}
              {result.record.line_of_business?.length ? <Row k="Line of business" v={result.record.line_of_business.join(', ')} /> : null}

              {!result.record.line_of_business?.length && mode === 'rc' ? (
                <Pressable
                  onPress={() => lobQuery.mutate()}
                  disabled={lobQuery.isPending}
                  style={({ pressed }) => [styles.linkBtn, pressed && { opacity: 0.9 }]}
                  accessibilityRole="button"
                >
                  <Text style={styles.linkText}>
                    {lobQuery.isPending ? 'Loading lines of business…' : 'Load registered lines of business'}
                  </Text>
                </Pressable>
              ) : null}
              {lob && lob.length ? <View style={styles.chips}>{lob.map((s) => <Text key={s} style={styles.lobChip}>{s}</Text>)}</View> : null}
              {lob && !lob.length ? <Text style={styles.muted}>CAC returned no registered lines of business.</Text> : null}
              {lobQuery.isError ? <Text style={styles.apiError}>{getErrorMessage(lobQuery.error)}</Text> : null}

              {result.record.objectives?.length ? (
                <View style={styles.objectives}>
                  <Text style={styles.objectivesTitle}>Memorandum objectives</Text>
                  {result.record.objectives.map((o, i) => (
                    <Text key={`${i}-${o.slice(0, 12)}`} style={styles.objective}>{o}</Text>
                  ))}
                </View>
              ) : null}
            </View>
          ) : null}

          {result ? (
            <View style={styles.actions}>
              <Pressable
                onPress={() => router.push(`/profile/business/registry/annual-returns?rc=${encodeURIComponent(result.rcNumber || rc)}&type=${encodeURIComponent(result.entityType || type)}` as never)}
                style={({ pressed }) => [styles.action, shadow1, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <CalendarClock size={20} color="#A15C00" strokeWidth={2} />
                <Text style={styles.actionText}>Annual returns</Text>
              </Pressable>
              <Pressable
                onPress={() => router.push(`/profile/business/registry/documents?rc=${encodeURIComponent(result.rcNumber || rc)}` as never)}
                style={({ pressed }) => [styles.action, shadow1, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <FileText size={20} color={Colors.secondary} strokeWidth={2} />
                <Text style={styles.actionText}>Reports & VRC</Text>
              </Pressable>
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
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
  safe:        { flex: 1, backgroundColor: Colors.background },
  flex:        { flex: 1 },
  content:     { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.xxl, paddingTop: Spacing.sm },
  intro:       { flexDirection: 'row', gap: Spacing.sm, alignItems: 'flex-start', backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginBottom: Spacing.lg },
  introText:   { ...Typography.bodySm, color: Colors.onSurfaceVariant, flex: 1, lineHeight: 18 },
  fieldLabel:  { ...Typography.labelMd, color: Colors.onSurface, marginTop: Spacing.lg, marginBottom: Spacing.sm },
  field:       { marginTop: Spacing.lg },
  searchBtn:   { marginTop: Spacing.lg },
  apiError:    { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.md, lineHeight: 18 },
  card:        { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginTop: Spacing.lg },
  cardHead:    { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.md },
  cardTitle:   { ...Typography.titleMd, color: Colors.onSurface, flex: 1 },
  chip:        { ...Typography.labelSm, paddingHorizontal: Spacing.sm, paddingVertical: 4, borderRadius: Radius.full, overflow: 'hidden', fontWeight: '700' },
  row:         { flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.md, paddingVertical: Spacing.xs },
  rowKey:      { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  rowVal:      { ...Typography.labelMd, color: Colors.onSurface, flexShrink: 1, textAlign: 'right' },
  muted:       { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.sm },
  linkBtn:     { marginTop: Spacing.md },
  linkText:    { ...Typography.labelMd, color: Colors.primary },
  chips:       { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginTop: Spacing.sm },
  lobChip:     { ...Typography.labelSm, color: Colors.onSurfaceVariant, backgroundColor: Colors.surfaceContainerHigh, paddingHorizontal: Spacing.sm, paddingVertical: 4, borderRadius: Radius.full, overflow: 'hidden' },
  objectives:  { marginTop: Spacing.md, paddingTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.surfaceContainerHigh, gap: Spacing.xs },
  objectivesTitle:{ ...Typography.labelMd, color: Colors.onSurface, marginBottom: Spacing.xs },
  objective:   { ...Typography.bodySm, color: Colors.onSurfaceVariant, lineHeight: 18 },
  actions:     { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.lg },
  action:      { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  actionText:  { ...Typography.labelMd, color: Colors.onSurface },
  pressed:     { opacity: 0.9 },
});
