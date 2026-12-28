import React, { useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Platform, KeyboardAvoidingView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import Building2 from 'lucide-react-native/icons/building-complex';
import Info from 'lucide-react-native/icons/info';
import Store from 'lucide-react-native/icons/store';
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
import { createTask } from '@/api/registry.api';
import { getPricing } from '@/api/business.api';
import { getWallet } from '@/api/wallet.api';
import { formatNaira, nairaToKobo } from '@/utils/money';
import { getErrorMessage } from '@/utils/errorMapper';

/**
 * Opens a registration draft.
 *
 * Creating a task costs nothing — the fee is collected at the final submission on the task screen,
 * which is the point the brief fixes (₦20,000 for a business name, ₦100,000 for an LLC, both
 * admin-editable). So this form only has to be good enough to start: the two fields CAC refuses
 * without for a business name, and the name plus company type for an LLC. Everything else is
 * completed step by step, because the steps are what CAC validates.
 *
 * LP and LLP are absent on purpose. The documented API exposes partnership types for lookup only;
 * the server refuses a partnership application rather than taking money for an unfilable job.
 */
type ApplyEngine = 'bn' | 'llc';

const ENGINE_OPTIONS: { value: ApplyEngine; label: string }[] = [
  { value: 'bn', label: 'Business name' },
  { value: 'llc', label: 'Limited company' },
];

const COMPANY_TYPE_OPTIONS = [
  { value: 'PRIVATE_COMPANY_LIMITED_BY_SHARES', label: 'Private, by shares' },
  { value: 'PRIVATE_UNLIMITED_COMPANY', label: 'Private, unlimited' },
  { value: 'PUBLIC_COMPANY_LIMITED_BY_SHARES', label: 'Public, by shares' },
  { value: 'PUBLIC_UNLIMITED_COMPANY', label: 'Public, unlimited' },
];

export default function RegistryApplyScreen() {
  const [engine, setEngine] = useState<ApplyEngine>('bn');
  const [draft, setDraft] = useState<Record<string, string>>({
    proposedName: '',
    lineOfBusiness: '',
    businessCommencementDate: '',
    'proprietor.firstname': '',
    'proprietor.surname': '',
    'proprietor.otherName': '',
    'proprietor.email': '',
    'proprietor.phone': '',
    'proprietor.state': '',
    'proprietor.lga': '',
    companyType: 'PRIVATE_COMPANY_LIMITED_BY_SHARES',
    natureOfBusinessCategory: '',
    natureOfBusiness: '',
    companyEmail: '',
    phoneNumber: '',
  });

  const pricing = useQuery({ queryKey: ['registry', 'pricing'], queryFn: getPricing, staleTime: 0 });
  const priceRow = pricing.data?.find((p) => p.serviceKey === (engine === 'llc' ? 'llc_registration' : 'bn_registration'));

  const { data: wallet } = useQuery({ queryKey: ['wallet', 'balance'], queryFn: getWallet, staleTime: 0 });
  const walletKobo = wallet && !wallet.balanceUnavailable ? nairaToKobo(wallet.balance) : undefined;

  const create = useMutation({
    mutationFn: () => createTask(engine, buildApplication(engine, draft)),
    onSuccess: (task) => router.replace(`/profile/business/registry/task?id=${encodeURIComponent(task.id)}` as never),
  });

  const set = (path: string) => (v: string) => setDraft((d) => ({ ...d, [path]: v }));
  const nameReady = draft.proposedName.trim().length >= 3;
  const bnReady = engine === 'bn' ? nameReady && draft.lineOfBusiness.trim().length >= 3 : nameReady;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Register a business" subtitle="Start the application, pay when you file" />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <SegmentedControl
            options={ENGINE_OPTIONS}
            value={engine}
            onChange={(v) => { setEngine(v); create.reset(); }}
          />

          <View style={[styles.intro, shadow1]}>
            {engine === 'bn'
              ? <Store size={20} color={Colors.secondary} strokeWidth={2} />
              : <Building2 size={20} color={Colors.secondary} strokeWidth={2} />}
            <Text style={styles.introText}>
              {engine === 'bn'
                ? 'A business name is the sole-proprietorship record: one proprietor, one trade description. CAC will not accept the application without both.'
                : 'A limited company is built in stages — reserve the name, draft the objects, register the company, allot shares, attach directors and persons of significant control. Each stage is free; only the submission is charged.'}
            </Text>
          </View>

          <Text style={styles.sectionTitle}>The essentials</Text>
          <TextInputField
            label="Proposed name"
            placeholder={engine === 'bn' ? 'e.g. AMARA FOODS' : 'e.g. AMARA FOODS LIMITED'}
            autoCapitalize="characters"
            value={draft.proposedName}
            onChangeText={set('proposedName')}
          />

          {engine === 'bn' ? (
            <>
              <TextInputField
                label="Line of business"
                placeholder="What the business actually does, e.g. “Retail sale of groceries”"
                value={draft.lineOfBusiness}
                onChangeText={set('lineOfBusiness')}
              />
              <Text style={styles.hint}>
                CAC’s own note on this field: it is the trade description, not the business name.
                A name repeated here is what makes a validation query come back.
              </Text>
              <TextInputField
                label="Commencement date (optional)"
                placeholder="YYYY-MM-DD"
                value={draft.businessCommencementDate}
                onChangeText={set('businessCommencementDate')}
              />
            </>
          ) : (
            <>
              <Text style={styles.fieldLabel}>Company type</Text>
              <SegmentedControl
                options={COMPANY_TYPE_OPTIONS}
                value={draft.companyType}
                onChange={set('companyType')}
                scrollable
              />
              <TextInputField
                label="Nature of business category (optional)"
                placeholder="From the categories step, e.g. MANUFACTURE"
                value={draft.natureOfBusinessCategory}
                onChangeText={set('natureOfBusinessCategory')}
              />
              <TextInputField
                label="Nature of business (optional)"
                placeholder="Used to draft the objects of memorandum"
                value={draft.natureOfBusiness}
                onChangeText={set('natureOfBusiness')}
              />
            </>
          )}

          {engine === 'bn' ? (
            <>
              <Text style={styles.sectionTitle}>Proprietor</Text>
              <View style={styles.pair}>
                <TextInputField label="First name" value={draft['proprietor.firstname']} onChangeText={set('proprietor.firstname')} style={styles.pairItem} />
                <TextInputField label="Surname" value={draft['proprietor.surname']} onChangeText={set('proprietor.surname')} style={styles.pairItem} />
              </View>
              <View style={styles.pair}>
                <TextInputField label="Email" value={draft['proprietor.email']} keyboardType="email-address" autoCapitalize="none" onChangeText={set('proprietor.email')} style={styles.pairItem} />
                <TextInputField label="Phone" value={draft['proprietor.phone']} keyboardType="phone-pad" onChangeText={set('proprietor.phone')} style={styles.pairItem} />
              </View>
              <View style={styles.pair}>
                <TextInputField label="State" value={draft['proprietor.state']} onChangeText={set('proprietor.state')} style={styles.pairItem} />
                <TextInputField label="LGA" value={draft['proprietor.lga']} onChangeText={set('proprietor.lga')} style={styles.pairItem} />
              </View>
            </>
          ) : (
            <>
              <Text style={styles.sectionTitle}>Company contact</Text>
              <View style={styles.pair}>
                <TextInputField label="Email" value={draft.companyEmail} keyboardType="email-address" autoCapitalize="none" onChangeText={set('companyEmail')} style={styles.pairItem} />
                <TextInputField label="Phone" value={draft.phoneNumber} keyboardType="phone-pad" onChangeText={set('phoneNumber')} style={styles.pairItem} />
              </View>
            </>
          )}

          <View style={styles.moneyBlock}>
            <FeeBreakdown
              priceKobo={priceRow?.priceKobo ?? 0}
              platformFeeKobo={priceRow?.platformFeeKobo}
              walletKobo={walletKobo}
              loading={pricing.isPending}
              label={engine === 'bn' ? 'Business name registration' : 'Limited company registration'}
              note="Charged from your wallet when you submit the completed application — not now."
            />
          </View>

          <PrimaryButton
            label={create.isPending ? 'Opening your draft…' : 'Start the application'}
            onPress={() => create.mutate()}
            loading={create.isPending}
            disabled={!bnReady}
            style={styles.cta}
          />
          {create.isError ? <Text style={styles.apiError}>{getErrorMessage(create.error)}</Text> : null}

          <View style={[styles.noteCard, shadow1]}>
            <Info size={18} color={Colors.onSurfaceVariant} strokeWidth={2} />
            <Text style={styles.noteText}>
              Limited partnerships (LP) and limited liability partnerships (LLP) cannot be registered
              through this rail — CAC’s API exposes them for searching only, which is why they appear
              on the company-record screen and not here.
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Nests the flat form back into the shape bnAppBody / CompanyRegistration decode. */
function buildApplication(engine: ApplyEngine, d: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(d)) {
    const v = typeof value === 'string' ? value.trim() : value;
    if (!v) continue;
    const segs = path.split('.');
    let cur = out;
    for (let i = 0; i < segs.length - 1; i += 1) {
      const next = cur[segs[i]];
      if (!next || typeof next !== 'object') cur[segs[i]] = {};
      cur = cur[segs[i]] as Record<string, unknown>;
    }
    cur[segs[segs.length - 1]] = v;
  }
  if (engine === 'llc') delete out.lineOfBusiness;
  return out;
}

const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: Colors.background },
  flex:        { flex: 1 },
  content:     { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.xxl, paddingTop: Spacing.sm },
  intro:       { flexDirection: 'row', gap: Spacing.sm, alignItems: 'flex-start', backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginTop: Spacing.lg },
  introText:   { ...Typography.bodySm, color: Colors.onSurfaceVariant, flex: 1, lineHeight: 18 },
  sectionTitle:{ ...Typography.titleMd, color: Colors.onSurface, marginTop: Spacing.xl, marginBottom: Spacing.sm },
  fieldLabel:  { ...Typography.labelMd, color: Colors.onSurface, marginTop: Spacing.md, marginBottom: Spacing.xs },
  pair:        { flexDirection: 'row', gap: Spacing.sm },
  pairItem:    { flex: 1 },
  hint:        { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: -Spacing.xs, marginBottom: Spacing.sm, lineHeight: 17 },
  moneyBlock:  { marginTop: Spacing.xl },
  cta:         { marginTop: Spacing.lg },
  apiError:    { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.md, lineHeight: 18 },
  noteCard:    { flexDirection: 'row', gap: Spacing.sm, alignItems: 'flex-start', backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.lg, padding: Spacing.md, marginTop: Spacing.xl },
  noteText:    { ...Typography.labelSm, color: Colors.onSurfaceVariant, flex: 1, lineHeight: 18 },
});
