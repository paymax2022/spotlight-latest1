import Plus from 'lucide-react-native/icons/plus';
import React, { useEffect, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable, Platform, KeyboardAvoidingView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import TextInputField from '@/components/TextInputField';
import SelectField from '@/components/SelectField';
import PrimaryButton from '@/components/PrimaryButton';
import { TeleHeader } from '@/features/telemedicine/components';
import { SectionCard, StateView, WizardProgress, EditableListCard, ToggleRow } from '@/features/doctor/components';
import { useVetProfileDraft, useSaveVetProfileDraft } from '@/features/doctor/hooks';
import { NIGERIAN_STATES } from '@/features/doctor/constants';
import type { ClinicAffiliation } from '@/types/doctor.batch1';

const blank = (): ClinicAffiliation => ({ id: `aff-${Date.now()}`, name: '', role: '', state: undefined, city: '', isPrimary: false });

export default function VetAffiliationsScreen() {
  const { data: draft, isLoading, isError, refetch } = useVetProfileDraft();
  const save = useSaveVetProfileDraft();

  const [list, setList] = useState<ClinicAffiliation[] | null>(null);
  const [editing, setEditing] = useState<ClinicAffiliation | null>(null);

  useEffect(() => {
    if (draft && list === null) setList(draft.affiliations);
  }, [draft, list]);

  const items = list ?? [];
  const set = (patch: Partial<ClinicAffiliation>) => setEditing((e) => (e ? { ...e, ...patch } : e));

  const saveEntry = () => {
    if (!editing || !editing.name.trim()) return;
    setList((prev) => {
      const base = prev ?? [];
      const next = base.some((a) => a.id === editing.id) ? base.map((a) => (a.id === editing.id ? editing : a)) : [...base, editing];
      return editing.isPrimary ? next.map((a) => ({ ...a, isPrimary: a.id === editing.id })) : next;
    });
    setEditing(null);
  };

  const handleNext = async () => {
    if (!draft) return;
    try {
      await save.mutateAsync({ draft: { affiliations: items, completedSteps: [...new Set([...draft.completedSteps, 'affiliations' as const])] } });
      router.push('/(doctor)/vet/profile/setup/experience');
    } catch { /* surfaced */ }
  };

  if (isLoading && !draft) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <TeleHeader title="Clinic affiliations" />
        <StateView variant="loading" label="Loading" />
      </SafeAreaView>
    );
  }

  if (isError || !draft || list === null) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <TeleHeader title="Clinic affiliations" />
        <StateView variant="error" message="We could not load your affiliations." onRetry={() => refetch()} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <TeleHeader title="Clinic affiliations" />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <WizardProgress current={7} total={10} label="Clinic affiliation" />

          <SectionCard title="Where you practise" style={styles.card}>
            <Text style={styles.hint}>Add the clinics or animal hospitals you are affiliated with.</Text>

            {items.length === 0 && !editing && <Text style={styles.empty}>No affiliations added yet.</Text>}

            {items.map((a) => (
              <EditableListCard
                key={a.id}
                title={a.name}
                subtitle={a.role}
                meta={[a.city, a.state].filter(Boolean).join(', ')}
                badge={a.isPrimary ? 'Primary' : undefined}
                onEdit={() => setEditing(a)}
                onRemove={() => setList((prev) => (prev ?? []).filter((x) => x.id !== a.id))}
              />
            ))}

            {editing ? (
              <View style={styles.form}>
                <TextInputField label="Clinic / hospital name" placeholder="e.g. Greenfield Vet Clinic" value={editing.name} onChangeText={(name) => set({ name })} />
                <TextInputField label="Your role" placeholder="e.g. Consultant Veterinarian" value={editing.role ?? ''} onChangeText={(role) => set({ role })} />
                <SelectField label="State" placeholder="Select state" value={editing.state} options={NIGERIAN_STATES} onChange={(state) => set({ state })} />
                <TextInputField label="City" placeholder="e.g. Lagos" value={editing.city ?? ''} onChangeText={(city) => set({ city })} />
                <ToggleRow label="Primary place of practice" value={editing.isPrimary} onValueChange={(isPrimary) => set({ isPrimary })} />
                <View style={styles.formActions}>
                  <PrimaryButton label="Cancel" onPress={() => setEditing(null)} variant="secondary" style={styles.formBtn} />
                  <PrimaryButton label="Save" onPress={saveEntry} disabled={!editing.name.trim()} style={styles.formBtn} />
                </View>
              </View>
            ) : (
              <Pressable style={styles.addBtn} onPress={() => setEditing(blank())} accessibilityRole="button" accessibilityLabel="Add affiliation">
                <Plus size={18} color={Colors.primary} strokeWidth={2.4} />
                <Text style={styles.addText}>Add an affiliation</Text>
              </Pressable>
            )}
          </SectionCard>

          <PrimaryButton label="Continue" onPress={handleNext} loading={save.isPending} style={styles.btn} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: Colors.background },
  flex:        { flex: 1 },
  content:     { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.md, paddingBottom: Spacing.xxl },
  card:        { marginBottom: Spacing.md },
  hint:        { ...Typography.bodySm, color: Colors.onSurfaceVariant, marginBottom: Spacing.md },
  empty:       { ...Typography.bodyMd, color: Colors.onSurfaceVariant, marginBottom: Spacing.md },
  form:        { marginTop: Spacing.xs, gap: Spacing.xs },
  formActions: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.sm },
  formBtn:     { flex: 1 },
  addBtn:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, height: 52, borderRadius: Radius.lg, borderWidth: 1.5, borderStyle: 'dashed', borderColor: Colors.primary, backgroundColor: Colors.primaryFixed, marginTop: Spacing.xs },
  addText:     { ...Typography.labelMd, color: Colors.primary },
  btn:         { marginTop: Spacing.sm },
});
