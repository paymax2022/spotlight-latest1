import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable, ActivityIndicator, Platform } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import ChevronUp from 'lucide-react-native/icons/chevron-up';
import Paperclip from 'lucide-react-native/icons/paperclip';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import X from 'lucide-react-native/icons/x';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import TextInputField from '@/components/TextInputField';
import PrimaryButton from '@/components/PrimaryButton';
import StateView from '@/components/StateView';
import { FeeBreakdown } from '@/features/business/FeeBreakdown';
import { RegistryDocumentCard } from '@/features/business/RegistryDocumentCard';
import { attachmentSizeLabel, pickRegistryAttachment, type RegistryAttachment } from '@/features/business/registryAttachment';
import {
  PROPRIETOR_DOC_FIELDS, STAGE_LABEL, buildStepBody, getPath, registrationPriceKey, setPath, stepReady, stepsFor, textAt,
  type RegistryStepDef, type StepField,
} from '@/features/business/registrySteps';
import { registryEngineLabel, registryStatusChip } from '@/features/business/registryDisplay';
import { toneColors } from '@/features/business/statusDisplay';
import { getTask, isRegistryTaskPaid, patchTask, runStep, submitTask } from '@/api/registry.api';
import { getPricing } from '@/api/business.api';
import { getWallet } from '@/api/wallet.api';
import { formatNaira, nairaToKobo } from '@/utils/money';
import { getErrorMessage } from '@/utils/errorMapper';
import type { RegistryDocument, RegistryTask } from '@/types/registry';

/**
 * One registration application, start to finish.
 *
 * The screen is a procedure, not a menu: the steps come from the server's own vocabulary
 * (`registrySteps.ts` mirrors the Go switch arms) and are grouped into before-filing, build-the-
 * application, and after-submission, because that is the order CAC accepts them in.
 *
 * Two rules hold the whole screen together.
 *
 *  MONEY: nothing here charges until the final submission. The fee then comes from the admin-
 *  editable price table read at that moment (₦20,000 for a business name, ₦100,000 for an LLC by
 *  default) and is snapshotted onto the task, so an admin edit never re-prices a filing already paid for.
 *
 *  FILES: a document is attached to the call that needs it and is never saved. sanitizeDraft stores
 *  "[omitted:file]" in place of any base64, so the server refuses a business-name submission whose
 *  body arrives without the passport and signature — before the debit rather than after it.
 */
type StepOutput = { data: unknown; document?: RegistryDocument; error?: string };

export default function RegistryTaskScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const qc = useQueryClient();
  const taskQ = useQuery({
    queryKey: ['registry', 'task', id],
    queryFn: () => getTask(String(id)),
    enabled: Boolean(id),
    staleTime: 0,
  });
  const task = taskQ.data;

  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const seededFor = useRef('');
  useEffect(() => {
    if (!task || seededFor.current === task.id) return;
    seededFor.current = task.id;
    const app = getPath(task.payload, 'application');
    setDraft(app && typeof app === 'object' ? (app as Record<string, unknown>) : {});
  }, [task]);

  const [openStep, setOpenStep] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, Record<string, string>>>({});
  const [files, setFiles] = useState<Record<string, RegistryAttachment>>({});
  const [outputs, setOutputs] = useState<Record<string, StepOutput>>({});
  const [attachError, setAttachError] = useState('');

  const pricing = useQuery({ queryKey: ['registry', 'pricing'], queryFn: getPricing, staleTime: 0 });
  const { data: wallet } = useQuery({ queryKey: ['wallet', 'balance'], queryFn: getWallet, staleTime: 0 });
  const walletKobo = wallet && !wallet.balanceUnavailable ? nairaToKobo(wallet.balance) : undefined;

  const steps = useMemo(() => stepsFor(task?.engine ?? ''), [task?.engine]);
  const stages = useMemo(() => {
    const order: RegistryStepDef['stage'][] = ['prepare', 'file', 'aftermath'];
    return order.map((stage) => ({ stage, items: steps.filter((s) => s.stage === stage) })).filter((g) => g.items.length);
  }, [steps]);

  const paid = isRegistryTaskPaid(task);
  const editable = Boolean(task) && !paid && !['submitted', 'approved', 'delivered'].includes(String(task?.status));
  const priceKey = task ? registrationPriceKey(task) : '';
  const priceRow = pricing.data?.find((p) => p.serviceKey === priceKey);

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => patchTask(String(id), body),
    onSuccess: (next) => { qc.setQueryData(['registry', 'task', id], next); },
  });

  const step = useMutation({
    mutationFn: (vars: { def: RegistryStepDef; body: Record<string, unknown> }) => runStep(String(id), vars.def.step, vars.body),
    onSuccess: (res, vars) => {
      setOutputs((o) => ({ ...o, [vars.def.step]: { data: res.data, document: res.document } }));
      qc.setQueryData(['registry', 'task', id], res.task);
      // Keep the answers on screen: an incomplete form should not reset after one stage succeeds.
      persistDraft(mergeIntoDraft(draft, vars.def, answers[vars.def.step] ?? {}, files, vars.def.step));
      setOpenStep(null);
    },
    onError: (err, vars) => {
      setOutputs((o) => ({ ...o, [vars.def.step]: { data: undefined, error: getErrorMessage(err) } }));
    },
  });

  const submit = useMutation({
    mutationFn: () => submitTask(String(id), buildSubmitBody(task!, draft, files)),
    onSuccess: (res) => {
      qc.setQueryData(['registry', 'task', id], res.task);
      qc.invalidateQueries({ queryKey: ['wallet', 'balance'] });
    },
  });

  if (taskQ.isPending) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Application" />
        <View style={styles.center}><ActivityIndicator /></View>
      </SafeAreaView>
    );
  }
  if (taskQ.isError || !task) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Application" />
        <StateView kind="error" title="This application could not be read" message={getErrorMessage(taskQ.error)}
          actionLabel="Try again" onAction={() => taskQ.refetch()} />
      </SafeAreaView>
    );
  }

  const chip = registryStatusChip(task.status);
  const tc = toneColors(chip.tone);

  /** Writes the durable half of a step's answers back into the draft, then autosaves. */
  function persistDraft(next: Record<string, unknown>) {
    setDraft(next);
    if (editable) save.mutate(next);
  }

  function answer(def: RegistryStepDef, path: string) {
    return answers[def.step]?.[path] ?? textAt(draft, path);
  }

  function setAnswer(def: RegistryStepDef, path: string, v: string) {
    setAnswers((a) => ({ ...a, [def.step]: { ...(a[def.step] ?? {}), [path]: v } }));
  }

  function fileKey(stepName: string, path: string) { return `${stepName}::${path}`; }

  function attach(stepName: string, path: string) {
    setAttachError('');
    void (async () => {
      try {
        const picked = await pickRegistryAttachment();
        if (!picked) return;
        setFiles((f) => ({ ...f, [fileKey(stepName, path)]: picked }));
        const def = steps.find((x) => x.step === stepName);
        if (def) setAnswer(def, path, picked.base64);
      } catch (e) {
        setAttachError(e instanceof Error ? e.message : 'That file could not be read.');
      }
    })();
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title={task.subject || registryEngineLabel(task.engine)} subtitle={registryEngineLabel(task.engine)} />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        <View style={styles.headRow}>
          <Text style={[styles.chip, { backgroundColor: tc.bg, color: tc.fg }]}>{chip.label}</Text>
          {paid ? (
            <Text style={[styles.chip, { backgroundColor: Colors.surfaceContainerHigh, color: Colors.onSurfaceVariant }]}>Fee paid</Text>
          ) : null}
        </View>
        {task.providerRef ? <Row k="CAC reference" v={task.providerRef} /> : null}
        {task.lastError ? (
          <View style={styles.errorCard}>
            <Text style={styles.errorTitle}>Last failure</Text>
            <Text style={styles.errorBody}>{task.lastError}</Text>
          </View>
        ) : null}
        {save.isError ? <Text style={styles.apiError}>Autosave failed: {getErrorMessage(save.error)}</Text> : null}

        {/* ------------------------------------------------------------------ money ------ */}
        <View style={styles.moneyBlock}>
          {paid ? (
            <FeeBreakdown
              priceKobo={task.priceKobo}
              platformFeeKobo={task.platformFeeKobo}
              label={`${registryEngineLabel(task.engine)} — paid`}
              note="These are the ledger figures recorded at submission. An admin price change cannot move them."
            />
          ) : (
            <FeeBreakdown
              priceKobo={priceRow?.priceKobo ?? 0}
              platformFeeKobo={priceRow?.platformFeeKobo}
              walletKobo={walletKobo}
              loading={pricing.isPending}
              label={registryEngineLabel(task.engine)}
              note="Nothing is charged until you submit. Complete the steps below first."
            />
          )}
        </View>

        {/* ------------------------------------------------------------- documents ------- */}
        {task.engine === 'bn' && !paid ? (
          <SubmissionDocuments
            fields={PROPRIETOR_DOC_FIELDS}
            files={files}
            stepName="__submit__"
            setFiles={setFiles}
            fileKey={fileKey}
            attachError={attachError}
            onAttach={(path) => attach('__submit__', path)}
          />
        ) : null}

        {/* ------------------------------------------------------------------ steps ------ */}
        {stages.map(({ stage, items }) => (
          <View key={stage}>
            <Text style={styles.stageTitle}>{STAGE_LABEL[stage]}</Text>
            {items.map((def) => {
              const needsRef = Boolean(def.needsRef) && !task.providerRef;
              const out = outputs[def.step];
              const isOpen = openStep === def.step;
              const sheetValues = Object.fromEntries(def.fields.map((f) => [f.path, answer(def, f.path)]));
              const ready = stepReady(def, sheetValues);
              return (
                <View key={def.step} style={[styles.stepCard, shadow1]}>
                  <Pressable
                    onPress={() => setOpenStep(isOpen ? null : def.step)}
                    style={styles.stepHead}
                    accessibilityRole="button"
                    accessibilityLabel={`${def.label}. ${needsRef ? 'Needs the CAC reference first' : ''}`}
                  >
                    <View style={styles.stepHeadText}>
                      <Text style={styles.stepLabel}>{def.label}</Text>
                      <Text style={styles.stepBlurb}>{def.blurb}</Text>
                    </View>
                    {isOpen ? <ChevronUp size={18} color={Colors.onSurfaceVariant} /> : <ChevronDown size={18} color={Colors.onSurfaceVariant} />}
                  </Pressable>

                  {needsRef ? <Text style={styles.needsRef}>Available once CAC has issued the application reference.</Text> : null}

                  {out?.error ? <Text style={styles.apiError}>{out.error}</Text> : null}
                  {out && !out.error && out.data !== undefined ? <StepOutput data={out.data} /> : null}
                  {out?.document ? <RegistryDocumentCard document={out.document} caption={def.label} /> : null}

                  {isOpen ? (
                    <View style={styles.sheet}>
                      {def.fields.length === 0 ? (
                        <Text style={styles.muted}>This stage uses your saved details as they stand. Run it whenever you want CAC’s answer.</Text>
                      ) : null}
                      {def.fields.map((f) => (
                        <FieldEditor
                          key={f.path}
                          field={f}
                          value={answer(def, f.path)}
                          file={files[fileKey(def.step, f.path)]}
                          onChangeText={(v) => setAnswer(def, f.path, v)}
                          onAttach={() => attach(def.step, f.path)}
                          onClear={() => {
                            setFiles((prev) => { const n = { ...prev }; delete n[fileKey(def.step, f.path)]; return n; });
                            setAnswer(def, f.path, '');
                          }}
                        />
                      ))}
                      {attachError ? <Text style={styles.apiError}>{attachError}</Text> : null}
                      <PrimaryButton
                        label={step.isPending && openStep === def.step ? 'Running…' : `Run “${def.label}”`}
                        disabled={needsRef || !ready || step.isPending}
                        loading={step.isPending && openStep === def.step}
                        onPress={() => step.mutate({
                          def,
                          body: buildStepBody(withFiles(def, sheetValues, files, def.step), def.fields),
                        })}
                      />
                      {!ready ? <Text style={styles.muted}>Fill the required fields to run this stage.</Text> : null}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        ))}

        {/* ---------------------------------------------------------------- submit ------- */}
        {!paid ? (
          <View style={[styles.submitCard, shadow1]}>
            <ShieldCheck size={20} color={Colors.secondary} strokeWidth={2} />
            <Text style={styles.submitTitle}>Submit and pay</Text>
            <Text style={styles.submitBody}>
              {task.engine === 'bn'
                ? 'This files the business name with CAC and debits the registration fee from your wallet.'
                : 'This submits the company application CAC already holds against your reference, and debits the registration fee from your wallet.'}
            </Text>
            {submit.isError ? <Text style={styles.apiError}>{getErrorMessage(submit.error)}</Text> : null}
            <PrimaryButton
              label={submit.isPending ? 'Submitting…' : `Submit · ${priceRow ? `pay ${formatNaira(priceRow.priceKobo)}` : 'pay the listed fee'}`}
              onPress={() => submit.mutate()}
              loading={submit.isPending}
              disabled={!priceRow || (walletKobo != null && priceRow.priceKobo > walletKobo)}
              style={styles.submitBtn}
            />
            {!pricing.isPending && !priceRow ? (
              <Text style={styles.muted}>This rail has no price on the server yet, so it cannot be bought. The registry pricing screen sets one.</Text>
            ) : null}
            {walletKobo != null && priceRow && walletKobo < priceRow.priceKobo ? (
              <Text style={styles.muted}>Your wallet holds less than the fee. Top up, then submit — the charge is a single debit.</Text>
            ) : null}
          </View>
        ) : (
          <View style={styles.doneCard}>
            <Text style={styles.doneTitle}>Filed with CAC</Text>
            <Text style={styles.submitBody}>
              Use “Check status” for CAC’s verdict. Once it issues the certificate, the download stage hands the
              file to you there and then — this app keeps no copy of the bytes.
            </Text>
            <Pressable onPress={() => router.replace('/profile/business/registry' as never)} style={styles.linkBtn} accessibilityRole="button">
              <Text style={styles.linkText}>Back to the registry</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

// --------------------------------------------------------------------------- draft merge -----

/**
 * The durable half of a step's answers, layered onto the draft.
 *
 * Transient keys (an affiliate key, an RRR) and every file are left out: the first belong to one
 * call, and the second must never reach the row. Everything else is what the next step should be
 * able to read back, which is why a successful stage writes it home.
 */
function mergeIntoDraft(
  draft: Record<string, unknown>,
  def: RegistryStepDef,
  values: Record<string, string>,
  files: Record<string, RegistryAttachment>,
  stepName: string,
): Record<string, unknown> {
  let next = draft;
  for (const f of def.fields) {
    if (f.transient || f.kind === 'file') continue;
    const v = values[f.path];
    if (v == null || !v.trim()) continue;
    const body = buildStepBody({ [f.path]: v }, [f]);
    const value = getPath(body, f.path);
    if (value === undefined) continue;
    next = setPath(next, f.path, value);
  }
  return next;
}

/** Puts attached bytes back into the sheet values so buildStepBody can nest them. */
function withFiles(
  def: RegistryStepDef,
  values: Record<string, string>,
  files: Record<string, RegistryAttachment>,
  prefix: string,
): Record<string, string> {
  const out = { ...values };
  for (const f of def.fields) {
    if (f.kind !== 'file') continue;
    const a = files[`${prefix}::${f.path}`];
    if (a) out[f.path] = a.base64;
  }
  return out;
}

/** The BN submit body: the draft plus the real document bytes, for this call only. */
function buildSubmitBody(task: RegistryTask, draft: Record<string, unknown>, files: Record<string, RegistryAttachment>): Record<string, unknown> {
  if (task.engine !== 'bn') return {};
  let body = { ...draft };
  for (const f of PROPRIETOR_DOC_FIELDS) {
    const a = files[`__submit__::${f.path}`];
    if (a) body = setPath(body, f.path, a.base64);
  }
  return body;
}

// ------------------------------------------------------------------------------ pieces --------

function SubmissionDocuments({
  fields, files, stepName, setFiles, fileKey, attachError, onAttach,
}: {
  fields: StepField[];
  files: Record<string, RegistryAttachment>;
  stepName: string;
  setFiles: React.Dispatch<React.SetStateAction<Record<string, RegistryAttachment>>>;
  fileKey: (step: string, path: string) => string;
  attachError: string;
  onAttach: (path: string) => void;
}) {
  return (
    <View style={[styles.stepCard, shadow1]}>
      <Text style={styles.stepLabel}>Proprietor documents</Text>
      <Text style={styles.stepBlurb}>
        CAC needs the photograph and the signature with the filing. They are sent at submission and
        are not kept on the application afterwards.
      </Text>
      {fields.map((f) => {
        const attached = files[fileKey(stepName, f.path)];
        return (
          <View key={f.path} style={styles.docRow}>
            <Text style={styles.docLabel}>{f.label}{f.required ? ' *' : ''}</Text>
            {attached ? (
              <View style={styles.docAttached}>
                <Paperclip size={14} color={Colors.secondary} strokeWidth={2} />
                <Text style={styles.docName} numberOfLines={1}>{attached.name}</Text>
                <Text style={styles.docSize}>{attachmentSizeLabel(attached.bytes)}</Text>
                <Pressable
                  onPress={() => setFiles((prev) => { const n = { ...prev }; delete n[fileKey(stepName, f.path)]; return n; })}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${f.label}`}
                >
                  <X size={16} color={Colors.onSurfaceVariant} strokeWidth={2} />
                </Pressable>
              </View>
            ) : (
              <Pressable onPress={() => onAttach(f.path)} style={styles.docPick} accessibilityRole="button">
                <Text style={styles.docPickText}>{f.required ? 'Attach' : 'Attach (optional)'}</Text>
              </Pressable>
            )}
          </View>
        );
      })}
      {attachError ? <Text style={styles.apiError}>{attachError}</Text> : null}
    </View>
  );
}

function FieldEditor({
  field, value, file, onChangeText, onAttach, onClear,
}: {
  field: StepField;
  value: string;
  file?: RegistryAttachment;
  onChangeText: (v: string) => void;
  onAttach: () => void;
  onClear: () => void;
}) {
  if (field.kind === 'file') {
    return (
      <View style={styles.docRow}>
        <Text style={styles.docLabel}>{field.label}{field.required ? ' *' : ''}</Text>
        {file ? (
          <View style={styles.docAttached}>
            <Paperclip size={14} color={Colors.secondary} strokeWidth={2} />
            <Text style={styles.docName} numberOfLines={1}>{file.name}</Text>
            <Text style={styles.docSize}>{attachmentSizeLabel(file.bytes)}</Text>
            <Pressable onPress={onClear} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Remove ${field.label}`}>
              <X size={16} color={Colors.onSurfaceVariant} strokeWidth={2} />
            </Pressable>
          </View>
        ) : (
          <Pressable onPress={onAttach} style={styles.docPick} accessibilityRole="button">
            <Text style={styles.docPickText}>{field.required ? 'Attach' : 'Attach (optional)'}</Text>
          </Pressable>
        )}
        {field.hint ? <Text style={styles.hint}>{field.hint}</Text> : null}
      </View>
    );
  }
  if (field.kind === 'select' && field.options?.length) {
    // A chip row, not a segmented control: a segmented control must show something, and showing the
    // first option while the draft holds nothing would read as an answer the member never gave.
    // Tapping the active chip clears it again.
    return (
      <View style={styles.fieldWrap}>
        <Text style={styles.fieldLabel}>{field.label}{field.required ? ' *' : ''}</Text>
        <View style={styles.chips}>
          {field.options.map((o) => {
            const on = value === o.value;
            return (
              <Pressable
                key={o.value}
                onPress={() => onChangeText(on ? '' : o.value)}
                style={[styles.chipBtn, on && styles.chipBtnOn]}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
              >
                <Text style={[styles.chipText, on && styles.chipTextOn]}>{o.label}</Text>
              </Pressable>
            );
          })}
        </View>
        {field.hint ? <Text style={styles.hint}>{field.hint}</Text> : null}
      </View>
    );
  }
  const multiline = field.kind === 'textarea' || field.kind === 'list';
  return (
    <View style={styles.fieldWrap}>
      <TextInputField
        label={`${field.label}${field.required ? ' *' : ''}`}
        placeholder={field.kind === 'list' ? 'One entry per line' : undefined}
        value={value}
        onChangeText={onChangeText}
        multiline={multiline}
        numberOfLines={multiline ? 4 : 1}
        keyboardType={field.kind === 'number' ? 'numeric' : field.kind === 'email' ? 'email-address' : field.kind === 'phone' ? 'phone-pad' : 'default'}
        autoCapitalize={field.kind === 'email' ? 'none' : 'sentences'}
        style={multiline ? styles.multiline : undefined}
      />
      {field.hint ? <Text style={styles.hint}>{field.hint}</Text> : null}
    </View>
  );
}

/**
 * Renders whatever a stage returned. The shapes are CAC's own and there are thirty-odd of them, so
 * this reads scalars and one level of nesting rather than pretending to know each record type; a
 * screen that needs a specific rail's fields nicely is the purchase screen, which does have those.
 */
function StepOutput({ data }: { data: unknown }) {
  const rows = useMemo(() => flatten(data), [data]);
  if (!rows.length) {
    return <Text style={styles.muted}>CAC answered with no fields to show.</Text>;
  }
  return (
    <View style={styles.out}>
      {rows.slice(0, 24).map((r) => (
        <View key={r.k} style={styles.row}>
          <Text style={styles.rowKey}>{r.k}</Text>
          <Text style={styles.rowVal} numberOfLines={4}>{r.v}</Text>
        </View>
      ))}
      {rows.length > 24 ? <Text style={styles.muted}>…and {rows.length - 24} more fields.</Text> : null}
    </View>
  );
}

function flatten(data: unknown): { k: string; v: string }[] {
  if (data == null) return [];
  if (Array.isArray(data)) {
    return data.slice(0, 24).map((item, i) => ({ k: `${i + 1}`, v: scalarOr(item) }));
  }
  if (typeof data === 'object') {
    return Object.entries(data as Record<string, unknown>).map(([k, v]) => ({ k: prettify(k), v: scalarOr(v) }));
  }
  return [{ k: 'answer', v: String(data) }];
}

function scalarOr(v: unknown): string {
  if (v == null) return '—';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map((x) => scalarOr(x)).join(', ');
  if (typeof v === 'object') {
    const inner = Object.entries(v as Record<string, unknown>);
    return inner.map(([k, x]) => `${prettify(k)}: ${scalarOr(x)}`).join(' · ');
  }
  return String(v);
}

function prettify(k: string) { return k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).trim(); }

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
  center:      { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content:     { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.xxl, paddingTop: Spacing.sm },
  headRow:     { flexDirection: 'row', gap: Spacing.sm, alignItems: 'center', flexWrap: 'wrap' },
  chip:        { ...Typography.labelSm, paddingHorizontal: Spacing.sm, paddingVertical: 4, borderRadius: Radius.full, overflow: 'hidden', fontWeight: '700' },
  errorCard:   { backgroundColor: Colors.errorContainer, borderRadius: Radius.lg, padding: Spacing.md, marginTop: Spacing.md },
  errorTitle:  { ...Typography.labelMd, color: Colors.error, marginBottom: 4 },
  errorBody:   { ...Typography.bodySm, color: Colors.onSurfaceVariant, lineHeight: 18 },
  moneyBlock:  { marginTop: Spacing.lg },
  stageTitle:  { ...Typography.titleMd, color: Colors.onSurface, marginTop: Spacing.xl, marginBottom: Spacing.sm },
  stepCard:    { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginTop: Spacing.sm },
  stepHead:    { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm },
  stepHeadText:{ flex: 1 },
  stepLabel:   { ...Typography.labelMd, color: Colors.onSurface },
  stepBlurb:   { ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: 4, lineHeight: 18 },
  needsRef:    { ...Typography.labelSm, color: '#A15C00', marginTop: Spacing.sm },
  sheet:       { marginTop: Spacing.md, borderTopWidth: 1, borderTopColor: Colors.surfaceContainerHigh, paddingTop: Spacing.md },
  fieldWrap:   { marginBottom: Spacing.sm },
  fieldLabel:  { ...Typography.labelMd, color: Colors.onSurface, marginBottom: Spacing.xs },
  multiline:   { minHeight: 96, textAlignVertical: 'top' },
  hint:        { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: -Spacing.xs, lineHeight: 17 },
  chips:       { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  chipBtn:     { borderWidth: 1, borderColor: Colors.outlineVariant, borderRadius: Radius.full, paddingHorizontal: Spacing.md, paddingVertical: 6, backgroundColor: Colors.surfaceContainerLowest },
  chipBtnOn:   { borderColor: Colors.primary, backgroundColor: Colors.primaryContainer },
  chipText:    { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  chipTextOn:  { color: Colors.onPrimaryContainer, fontWeight: '700' },
  docRow:      { marginBottom: Spacing.md },
  docLabel:    { ...Typography.labelMd, color: Colors.onSurface, marginBottom: Spacing.xs },
  docPick:     { borderWidth: 1, borderColor: Colors.outlineVariant, borderRadius: Radius.md, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.md, alignSelf: 'flex-start' },
  docPickText: { ...Typography.labelMd, color: Colors.primary },
  docAttached: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.md, padding: Spacing.sm },
  docName:     { ...Typography.labelSm, color: Colors.onSurface, flexShrink: 1, maxWidth: Platform.OS === 'web' ? 260 : 180 },
  docSize:     { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  out:         { marginTop: Spacing.md, borderTopWidth: 1, borderTopColor: Colors.surfaceContainerHigh, paddingTop: Spacing.xs },
  row:         { flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.md, paddingVertical: Spacing.xs },
  rowKey:      { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  rowVal:      { ...Typography.labelSm, color: Colors.onSurface, flexShrink: 1, textAlign: 'right' },
  muted:       { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.sm, lineHeight: 18 },
  apiError:    { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.md, lineHeight: 18 },
  submitCard:  { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginTop: Spacing.xl, gap: Spacing.xs },
  submitTitle: { ...Typography.titleMd, color: Colors.onSurface },
  submitBody:  { ...Typography.bodySm, color: Colors.onSurfaceVariant, lineHeight: 18 },
  submitBtn:   { marginTop: Spacing.md },
  doneCard:    { backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.lg, padding: Spacing.md, marginTop: Spacing.xl, gap: Spacing.xs },
  doneTitle:   { ...Typography.titleMd, color: Colors.onSurface },
  linkBtn:     { marginTop: Spacing.sm },
  linkText:    { ...Typography.labelMd, color: Colors.primary },
});
