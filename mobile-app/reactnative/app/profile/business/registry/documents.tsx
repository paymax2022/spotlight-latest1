import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Platform, KeyboardAvoidingView, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import FileText from 'lucide-react-native/icons/file-text';
import KeyRound from 'lucide-react-native/icons/key-round';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import Users from 'lucide-react-native/icons/users';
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
import StateView from '@/components/StateView';
import { FeeBreakdown } from '@/features/business/FeeBreakdown';
import { RegistryDocumentCard } from '@/features/business/RegistryDocumentCard';
import { registryStatusChip } from '@/features/business/registryDisplay';
import { toneColors } from '@/features/business/statusDisplay';
import { purchase } from '@/api/registry.api';
import { getPricing } from '@/api/business.api';
import { getWallet } from '@/api/wallet.api';
import { formatNaira, nairaToKobo } from '@/utils/money';
import { getErrorMessage } from '@/utils/errorMapper';
import type { PremiumServiceKey, RegistryPurchaseReceipt } from '@/types/registry';

/**
 * The paid read rails: one search, a TIN, and the eight VRC views — plus the two document
 * downloads. Annual returns has its own screen because its subject is a set of years, not a number.
 *
 * Prices come from getPricing() on every render, so an admin edit in the registry-pricing console
 * changes the figure the member is about to pay; nothing here holds a naira constant. The VRC rails
 * take a VRC code, not an RC number — the code is issued on the CAC/VAS portal against an RC, and
 * this app cannot mint one, so the subject label says exactly which token is wanted.
 */
type RailKind = 'entity' | 'roster' | 'capital' | 'holders' | 'charges' | 'winding' | 'tin' | 'document';

interface RailDef {
  key: PremiumServiceKey;
  label: string;
  blurb: string;
  kind: RailKind;
  group: 'reports' | 'vrc' | 'records';
  /** True when the subject is a VRC code; VRC endpoints accept nothing else. */
  vrc?: boolean;
  needsType?: boolean;
}

const RAILS: RailDef[] = [
  { key: 'single_service', label: 'Single search', blurb: 'The fullest non-VRC company view: record, affiliates, share capital and shareholders in one read.', kind: 'entity', group: 'reports', needsType: true },
  { key: 'status_report', label: 'Status report', blurb: 'CAC’s own status document for the entity.', kind: 'document', group: 'reports', needsType: true },
  { key: 'generate_tin', label: 'Generate TIN', blurb: 'Mints a tax identification number for the entity and returns it.', kind: 'tin', group: 'records' },
  { key: 'vrc_company', label: 'Company particulars', blurb: 'The registered record plus memorandum objectives, through a VRC.', kind: 'entity', group: 'vrc', vrc: true },
  { key: 'vrc_affiliates', label: 'Directors & affiliates', blurb: 'Who stands behind the entity — the only view that answers for an LLP.', kind: 'roster', group: 'vrc', vrc: true },
  { key: 'vrc_share_capital', label: 'Share capital', blurb: 'Stated capital, in figures and in words.', kind: 'capital', group: 'vrc', vrc: true },
  { key: 'vrc_share_distribution', label: 'Share distribution', blurb: 'Every holder and the number of shares allotted to them.', kind: 'holders', group: 'vrc', vrc: true },
  { key: 'vrc_charges', label: 'Charges on assets', blurb: 'Registered security interests — type, amount, asset and holding bank.', kind: 'charges', group: 'vrc', vrc: true },
  { key: 'vrc_winding_up', label: 'Winding-up record', blurb: 'Dissolution stage and the gazette trail, when CAC holds one.', kind: 'winding', group: 'vrc', vrc: true },
  { key: 'vrc_certificate', label: 'Certificate', blurb: 'The certificate of incorporation for the VRC’s entity.', kind: 'document', group: 'vrc', vrc: true },
  { key: 'vrc_status_report', label: 'Full status report', blurb: 'The comprehensive VRC status document.', kind: 'document', group: 'vrc', vrc: true },
];

const GROUPS = [
  { value: 'reports', label: 'Reports' },
  { value: 'vrc', label: 'VRC views' },
  { value: 'records', label: 'Records' },
] as const;

type Group = (typeof GROUPS)[number]['value'];

const TYPE_OPTIONS = [
  { value: 'company', label: 'Company' },
  { value: 'business_name', label: 'Business name' },
];

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const s = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const rows = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(rec) : []);

export default function RegistryDocumentsScreen() {
  const params = useLocalSearchParams<{ rc?: string; rail?: string }>();
  const [group, setGroup] = useState<Group>(
    RAILS.find((r) => r.key === params.rail)?.group ?? 'reports',
  );
  const [railKey, setRailKey] = useState<PremiumServiceKey>(
    (RAILS.find((r) => r.key === params.rail)?.key ?? 'single_service') as PremiumServiceKey,
  );
  const [subject, setSubject] = useState((params.rc ?? '').trim().toUpperCase());
  const [entityType, setEntityType] = useState('company');
  const [tinFields, setTinFields] = useState({ address: '', state: '', lga: '', phone: '', email: '' });
  const [receipt, setReceipt] = useState<RegistryPurchaseReceipt | null>(null);

  const rail = RAILS.find((r) => r.key === railKey) ?? RAILS[0];

  const pricing = useQuery({ queryKey: ['registry', 'pricing'], queryFn: getPricing, staleTime: 0 });
  const priceRow = pricing.data?.find((p) => p.serviceKey === rail.key);

  const { data: wallet } = useQuery({ queryKey: ['wallet', 'balance'], queryFn: getWallet, staleTime: 0 });
  const walletKobo = wallet && !wallet.balanceUnavailable ? nairaToKobo(wallet.balance) : undefined;
  const insufficient = walletKobo != null && priceRow != null && walletKobo < priceRow.priceKobo;

  const buy = useMutation({
    mutationFn: () =>
      purchase({
        serviceKey: rail.key,
        rcNumber: subject,
        entityType: rail.needsType ? entityType : undefined,
        ...(rail.kind === 'tin'
          ? {
              address: tinFields.address,
              state: tinFields.state,
              lga: tinFields.lga,
              phone: tinFields.phone,
              email: tinFields.email,
            }
          : {}),
      }),
    onSuccess: setReceipt,
  });

  const visible = useMemo(() => RAILS.filter((r) => r.group === group), [group]);
  const chip = receipt ? registryStatusChip(receipt.task.status) : null;
  const chipColors = chip ? toneColors(chip.tone) : null;

  const pickRail = (r: RailDef) => {
    setRailKey(r.key);
    setReceipt(null);
    buy.reset();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Reports & documents" subtitle="Priced reads from the CAC registry" />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <SegmentedControl
            options={GROUPS as never}
            value={group}
            onChange={(g) => {
              setGroup(g);
              const first = RAILS.find((r) => r.group === g);
              if (first) pickRail(first);
            }}
          />

          <View style={styles.railList}>
            {visible.map((r) => {
              const on = r.key === rail.key;
              const row = pricing.data?.find((p) => p.serviceKey === r.key);
              return (
                <Pressable
                  key={r.key}
                  onPress={() => pickRail(r)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  style={[styles.railRow, on && styles.railRowOn]}
                >
                  <Text style={[styles.railName, on && styles.railNameOn]}>{r.label}</Text>
                  <Text style={styles.railPrice}>
                    {row ? formatNaira(row.priceKobo) : row === undefined && pricing.isPending ? '…' : 'Not priced'}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={styles.blurb}>{rail.blurb}</Text>

          {!rail.vrc && pricing.data && !priceRow?.isActive ? (
            <Text style={styles.note}>This rail is not on the price list yet, so it cannot be bought. Your registry administrator sets the price.</Text>
          ) : null}

          <TextInputField
            label={rail.vrc ? 'VRC code' : 'RC / BN number'}
            placeholder={rail.vrc ? 'The VRC issued for this company' : 'e.g. RC1234567'}
            autoCapitalize="characters"
            autoCorrect={false}
            value={subject}
            onChangeText={(v) => { setSubject(rail.vrc ? v.trim().toUpperCase() : v.toUpperCase()); setReceipt(null); }}
          />
          {rail.vrc ? (
            <Text style={styles.note}>
              A VRC is bought from CAC/VAS against a specific RC number; this app can use a code you
              already hold but cannot mint one. Paste the code for the company you are investigating.
            </Text>
          ) : null}

          {rail.needsType ? (
            <>
              <Text style={styles.fieldLabel}>Entity type</Text>
              <SegmentedControl options={TYPE_OPTIONS} value={entityType} onChange={setEntityType} />
            </>
          ) : null}

          {rail.kind === 'tin' ? (
            <>
              <Text style={styles.fieldLabel}>Contact detail CAC records with the TIN</Text>
              <TextInputField label="Address" value={tinFields.address} onChangeText={(v) => setTinFields((f) => ({ ...f, address: v }))} />
              <View style={styles.pair}>
                <TextInputField label="State" value={tinFields.state} onChangeText={(v) => setTinFields((f) => ({ ...f, state: v }))} style={styles.pairItem} />
                <TextInputField label="LGA" value={tinFields.lga} onChangeText={(v) => setTinFields((f) => ({ ...f, lga: v }))} style={styles.pairItem} />
              </View>
              <View style={styles.pair}>
                <TextInputField label="Phone" value={tinFields.phone} keyboardType="phone-pad" onChangeText={(v) => setTinFields((f) => ({ ...f, phone: v }))} style={styles.pairItem} />
                <TextInputField label="Email" value={tinFields.email} autoCapitalize="none" keyboardType="email-address" onChangeText={(v) => setTinFields((f) => ({ ...f, email: v }))} style={styles.pairItem} />
              </View>
            </>
          ) : null}

          <View style={styles.moneyBlock}>
            <FeeBreakdown
              priceKobo={priceRow?.priceKobo ?? 0}
              platformFeeKobo={priceRow?.platformFeeKobo}
              walletKobo={walletKobo}
              loading={pricing.isPending}
              label={rail.label}
              note={priceRow ? `Includes Spotlight’s fee of ${formatNaira(priceRow.platformFeeKobo)}; the rest is the registry charge.` : undefined}
            />
          </View>

          <PrimaryButton
            label={buy.isPending ? 'Charging and reading CAC…' : `Pay ${priceRow ? formatNaira(priceRow.priceKobo) : ''} and get ${rail.label.toLowerCase()}`}
            onPress={() => buy.mutate()}
            loading={buy.isPending}
            disabled={!priceRow?.isActive || subject.trim().length < 4 || insufficient}
            style={styles.payBtn}
          />
          {insufficient ? <Text style={styles.note}>Your wallet balance is short of this rail. Top up to continue.</Text> : null}
          {buy.isError ? <Text style={styles.apiError}>{getErrorMessage(buy.error)}</Text> : null}
          {buy.isError ? (
            <Text style={styles.note}>
              If the rail was charged before CAC refused, it appears in your registry activity as a
              failed task with the ledger reference — reopen it there instead of buying a second copy.
            </Text>
          ) : null}

          {receipt ? (
            <View style={[styles.card, shadow1]}>
              <View style={styles.cardHead}>
                <Text style={styles.cardTitle}>{rail.label}</Text>
                {chip && chipColors ? (
                  <Text style={[styles.chip, { backgroundColor: chipColors.bg, color: chipColors.fg }]}>{chip.label}</Text>
                ) : null}
              </View>
              {receipt.replayed ? <Text style={styles.note}>Replayed from your earlier attempt — no second debit, and the same answer.</Text> : null}
              <FeeBreakdown
                priceKobo={receipt.task.priceKobo}
                platformFeeKobo={receipt.task.platformFeeKobo}
                label="Charged to your wallet"
              />
              <RailResult kind={rail.kind} data={receipt.data} />
              <RegistryDocumentCard document={receipt.document} caption={rail.label} />
              <Pressable
                onPress={() => router.push(`/profile/business/registry/task?id=${encodeURIComponent(receipt.task.id)}` as never)}
                style={({ pressed }) => [styles.linkBtn, pressed && { opacity: 0.9 }]}
                accessibilityRole="button"
              >
                <Text style={styles.linkText}>Open this in your registry activity</Text>
              </Pressable>
            </View>
          ) : (
            <StateView
              kind="empty"
              title="Nothing bought yet"
              message="Pick a rail, enter its number, then pay to read CAC. Each rail is charged once per purchase."
              icon="FileText"
            />
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Renders one rail's answer in the shape CAC actually returned — no generic JSON dump. */
function RailResult({ kind, data }: { kind: RailKind; data: unknown }) {
  const d = rec(data);
  if (kind === 'tin') {
    const tin = s(d.tin);
    return tin ? <Row k="Generated TIN" v={tin} icon={<KeyRound size={15} color={Colors.onSurfaceVariant} strokeWidth={2} />} /> : null;
  }
  if (kind === 'entity') {
    // single_service nests the record under `entity`; vrc_company returns the record itself.
    const e = rec(d.entity);
    const r = Object.keys(e).length ? e : d;
    const share = rec(d.shareCapital);
    const holders = rows(d.shareholders);
    const affiliates = rows(d.affiliates);
    return (
      <View style={styles.rows}>
        <Row k="Name" v={s(r.entity_name) || '—'} />
        <Row k="RC / BN" v={s(r.rc_number) || '—'} />
        <Row k="Status" v={s(r.entity_status) || '—'} />
        {r.tin ? <Row k="TIN" v={s(r.tin)} /> : null}
        {r.registration_date ? <Row k="Incorporated" v={s(r.registration_date)} /> : null}
        {r.address ? <Row k="Address" v={s(r.address)} /> : null}
        {Array.isArray(r.line_of_business) && r.line_of_business.length ? <Row k="Line of business" v={(r.line_of_business as string[]).join(', ')} /> : null}
        {share.share_capital ? <Row k="Share capital" v={`₦${Number(share.share_capital).toLocaleString('en-NG')}`} /> : null}
        {affiliates.length ? <ListBlock title={`Affiliates (${affiliates.length})`} items={affiliates.map(personLine)} icon={<Users size={15} color={Colors.onSurfaceVariant} strokeWidth={2} />} /> : null}
        {holders.length ? <ListBlock title={`Shareholders (${holders.length})`} items={holders.map(holderLine)} /> : null}
        {Array.isArray(r.objectives) && r.objectives.length ? (
          <ListBlock title="Memorandum objectives" items={(r.objectives as string[]).slice(0, 8)} />
        ) : null}
      </View>
    );
  }
  if (kind === 'roster') {
    const people = rows(d.affiliates);
    return (
      <View style={styles.rows}>
        <Row k="Entity" v={s(d.name) || s(d.rc_number) || '—'} />
        {d.type ? <Row k="Type" v={s(d.type)} /> : null}
        {d.status ? <Row k="Status" v={s(d.status)} /> : null}
        {d.registration_date ? <Row k="Registered" v={s(d.registration_date)} /> : null}
        {people.length ? (
          <ListBlock title={`People on record (${people.length})`} items={people.map(personLine)} icon={<Users size={15} color={Colors.onSurfaceVariant} strokeWidth={2} />} />
        ) : (
          <Text style={styles.note}>CAC returned the company record but no affiliate rows.</Text>
        )}
      </View>
    );
  }
  if (kind === 'capital') {
    return (
      <View style={styles.rows}>
        <Row k="Entity" v={s(d.company_name) || s(d.rc_number) || '—'} />
        <Row k="Share capital" v={d.share_capital != null ? `₦${Number(d.share_capital).toLocaleString('en-NG')}` : '—'} icon={<ShieldCheck size={15} color={Colors.onSurfaceVariant} strokeWidth={2} />} />
        {d.share_capital_in_words ? <Row k="In words" v={s(d.share_capital_in_words)} /> : null}
        {d.date_of_incorporation ? <Row k="Incorporated" v={s(d.date_of_incorporation)} /> : null}
        {d.company_status ? <Row k="Company status" v={s(d.company_status)} /> : null}
      </View>
    );
  }
  if (kind === 'holders') {
    const holders = rows(d.affiliates);
    const total = holders.reduce((n, h) => n + Number(h.shares_allotted ?? 0), 0);
    return (
      <View style={styles.rows}>
        <Row k="Entity" v={s(d.company_name) || s(d.rc_number) || '—'} />
        <Row k="Shares allotted" v={total.toLocaleString('en-NG')} />
        {holders.length ? (
          <ListBlock title={`Holders (${holders.length})`} items={holders.map(holderLine)} icon={<Users size={15} color={Colors.onSurfaceVariant} strokeWidth={2} />} />
        ) : (
          <Text style={styles.note}>CAC returned no allotment rows for this VRC.</Text>
        )}
      </View>
    );
  }
  if (kind === 'charges') {
    const charges = rows(d.charges);
    return (
      <View style={styles.rows}>
        <Row k="Entity" v={s(d.company_name) || s(d.rc_number) || '—'} />
        <Row k="Registered charges" v={charges.length ? String(charges.length) : 'None'} />
        {charges.length ? (
          <ListBlock
            title="Security interests"
            items={charges.map((c) => `${s(c.type) || 'Charge'} · ₦${Number(c.amount ?? 0).toLocaleString('en-NG')}${c.asset ? ` · ${s(c.asset)}` : ''}${c.holding_bank ? ` · ${s(c.holding_bank)}` : ''}`)}
            icon={<ShieldCheck size={15} color={Colors.onSurfaceVariant} strokeWidth={2} />}
          />
        ) : (
          <Text style={styles.note}>No charge is registered against this entity’s assets, so it is unencumbered on CAC’s record.</Text>
        )}
      </View>
    );
  }
  if (kind === 'winding') {
    const pubs = rows(d.publication);
    const stage = s(d.winding_up_stage);
    const wound = stage !== '' && stage.toUpperCase() !== 'NONE';
    return (
      <View style={styles.rows}>
        <Row k="Entity" v={s(d.company_name) || s(d.rc_number) || '—'} />
        <Row k="Winding-up type" v={s(d.winding_up_type) || 'None recorded'} />
        <Row k="Stage" v={stage || 'None recorded'} />
        {wound ? <Text style={styles.warn}>CAC holds a dissolution record for this entity.</Text> : <Text style={styles.note}>No dissolution is recorded — an empty stage is the normal answer for a live company.</Text>}
        {pubs.length ? (
          <ListBlock title={`Gazette notices (${pubs.length})`} items={pubs.map((p) => `${s(p.type) || 'Notice'} · ${s(p.name)}${p.date ? ` · ${s(p.date)}` : ''}${p.page ? ` · page ${s(p.page)}` : ''}`)} />
        ) : null}
      </View>
    );
  }
  return null;
}

function personLine(p: Rec): string {
  const name = [s(p.first_name), s(p.other_name), s(p.surname) || s(p.last_name)].filter(Boolean).join(' ') || s(p.corporate_name) || 'Unnamed';
  const role = s(p.type) || s(p.affiliation_type);
  return role ? `${name} — ${role}` : name;
}

function holderLine(h: Rec): string {
  const name = s(h.corporate_name) || [s(h.first_name), s(h.last_name) || s(h.surname)].filter(Boolean).join(' ') || 'Unnamed holder';
  const shares = h.shares_allotted != null ? Number(h.shares_allotted).toLocaleString('en-NG') : '—';
  return `${name} — ${shares} shares${h.share_type ? ` (${s(h.share_type)})` : ''}`;
}

function ListBlock({ title, items, icon }: { title: string; items: string[]; icon?: React.ReactElement }) {
  return (
    <View style={styles.block}>
      <View style={styles.blockHead}>
        {icon}
        <Text style={styles.blockTitle}>{title}</Text>
      </View>
      {items.map((t, i) => (
        <Text key={`${i}-${t.slice(0, 12)}`} style={styles.blockItem}>{t}</Text>
      ))}
    </View>
  );
}

function Row({ k, v, icon }: { k: string; v: string; icon?: React.ReactElement }) {
  return (
    <View style={styles.row}>
      <View style={styles.rowKeyWrap}>
        {icon}
        <Text style={styles.rowKey}>{k}</Text>
      </View>
      <Text style={styles.rowVal}>{v}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: Colors.background },
  flex:        { flex: 1 },
  content:     { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.xxl, paddingTop: Spacing.sm },
  railList:    { marginTop: Spacing.md, gap: Spacing.xs },
  railRow:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.md, paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, borderRadius: Radius.lg, backgroundColor: Colors.surfaceContainerLowest, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  railRowOn:   { borderColor: Colors.primary, backgroundColor: Colors.surfaceContainer },
  railName:    { ...Typography.labelMd, color: Colors.onSurface, flex: 1 },
  railNameOn:  { color: Colors.primary, fontWeight: '700' },
  railPrice:   { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  blurb:       { ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: Spacing.md, lineHeight: 18 },
  fieldLabel:  { ...Typography.labelMd, color: Colors.onSurface, marginTop: Spacing.lg, marginBottom: Spacing.xs },
  pair:        { flexDirection: 'row', gap: Spacing.sm },
  pairItem:    { flex: 1 },
  note:        { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.sm, lineHeight: 18 },
  warn:        { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.sm, lineHeight: 18 },
  apiError:    { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.md, lineHeight: 18 },
  moneyBlock:  { marginTop: Spacing.lg },
  payBtn:      { marginTop: Spacing.lg },
  card:        { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginTop: Spacing.lg },
  cardHead:    { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.xs },
  cardTitle:   { ...Typography.titleMd, color: Colors.onSurface, flex: 1 },
  rows:        { gap: Spacing.xs, marginTop: Spacing.sm },
  row:         { flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.md, paddingVertical: Spacing.xs },
  rowKeyWrap:  { flexDirection: 'row', alignItems: 'center', gap: 6 },
  rowKey:      { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  rowVal:      { ...Typography.labelMd, color: Colors.onSurface, flexShrink: 1, textAlign: 'right' },
  block:       { marginTop: Spacing.sm, paddingTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.surfaceContainerHigh, gap: 4 },
  blockHead:   { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 },
  blockTitle:  { ...Typography.labelMd, color: Colors.onSurface },
  blockItem:   { ...Typography.bodySm, color: Colors.onSurfaceVariant, lineHeight: 18 },
  chip:        { ...Typography.labelSm, paddingHorizontal: Spacing.sm, paddingVertical: 4, borderRadius: Radius.full, overflow: 'hidden', fontWeight: '700' },
  linkBtn:     { marginTop: Spacing.md },
  linkText:    { ...Typography.labelMd, color: Colors.primary },
});
