import Plus from 'lucide-react-native/icons/plus';
import React, { useEffect, useState } from 'react';
import { Text, ScrollView, StyleSheet, Pressable, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import PrimaryButton from '@/components/PrimaryButton';
import { TeleHeader } from '@/features/telemedicine/components';
import { SectionCard, StateView, WizardProgress, UploadField, EditableListCard } from '@/features/doctor/components';
import type { UploadFieldState } from '@/features/doctor/components';
import { useVetProfileDraft, useSaveVetProfileDraft } from '@/features/doctor/hooks';
import type { UploadedFile } from '@/types/doctor.batch1';
import { pickFileForField } from '@/features/registration/utils/filePicker';
import type { PickedUpload } from '@/features/registration/types/registration.types';
import { DOCTOR_USE_MOCK, doctorUploadFile } from '@/api/doctor.client';

export default function VetCertificatesScreen() {
  const { data: draft, isLoading, isError, refetch } = useVetProfileDraft();
  const save = useSaveVetProfileDraft();

  const [list, setList] = useState<UploadedFile[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [state, setState] = useState<UploadFieldState>('empty');
  const [fileName, setFileName] = useState<string | undefined>();
  const [picked, setPicked] = useState<PickedUpload>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (draft && list === null) setList(draft.certificates);
  }, [draft, list]);

  const certs = list ?? [];

  const pick = async () => {
    setError(undefined);
    const file = await pickFileForField('.pdf,.jpg,.jpeg,.png');
    if (!file) return;
    setPicked(file);
    setFileName(file.name);
    setState('selected');
  };

  const doUpload = async () => {
    if (!picked) return;
    setState('uploading');
    try {
      if (!DOCTOR_USE_MOCK) await doctorUploadFile('document', { uri: picked.uri, fileName: picked.name, mimeType: picked.mimeType });
      const uploaded: UploadedFile = {
        id: `vet-cert-${Date.now()}`,
        uri: picked.uri,
        fileName: picked.name,
        mimeType: picked.mimeType,
        uploadedAt: new Date().toISOString(),
      };
      setList((prev) => [...(prev ?? []), uploaded]);
      setState('empty');
      setFileName(undefined);
      setPicked(undefined);
      setAdding(false);
    } catch {
      setState('error');
      setError('Upload failed. Please try again.');
    }
  };

  const removeCert = (id: string) => setList((prev) => (prev ?? []).filter((c) => c.id !== id));

  const handleNext = async () => {
    if (!draft) return;
    try {
      await save.mutateAsync({ draft: { certificates: certs, completedSteps: [...new Set([...draft.completedSteps, 'certificates' as const])] } });
      router.push('/(doctor)/vet/profile/setup/affiliations');
    } catch { /* surfaced */ }
  };

  if (isLoading && !draft) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <TeleHeader title="Certificates" />
        <StateView variant="loading" label="Loading" />
      </SafeAreaView>
    );
  }

  if (isError || !draft || list === null) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <TeleHeader title="Certificates" />
        <StateView variant="error" message="We could not load your certificates." onRetry={() => refetch()} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <TeleHeader title="Certificates" />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        <WizardProgress current={6} total={10} label="Veterinary certificates" />

        <SectionCard title="Professional certificates" style={styles.card}>
          <Text style={styles.hint}>Add any additional veterinary certificates or fellowships (optional).</Text>

          {certs.length === 0 && !adding ? (
            <Text style={styles.empty}>No certificates added yet.</Text>
          ) : (
            certs.map((c) => (
              <EditableListCard key={c.id} title={c.fileName} meta={`Uploaded ${new Date(c.uploadedAt).toLocaleDateString('en-NG')}`} onRemove={() => removeCert(c.id)} />
            ))
          )}

          {adding && (
            <View style={styles.uploadWrap}>
              <UploadField label="Certificate" state={state} fileName={fileName} errorText={error} onPick={pick} onUpload={doUpload} onRetry={doUpload} />
            </View>
          )}

          {!adding && (
            <Pressable style={styles.addBtn} onPress={() => { setAdding(true); setState('empty'); }} accessibilityRole="button" accessibilityLabel="Add certificate">
              <Plus size={18} color={Colors.primary} strokeWidth={2.4} />
              <Text style={styles.addText}>Add a certificate</Text>
            </Pressable>
          )}
        </SectionCard>

        <PrimaryButton label="Continue" onPress={handleNext} loading={save.isPending} style={styles.btn} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:       { flex: 1, backgroundColor: Colors.background },
  content:    { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.md, paddingBottom: Spacing.xxl },
  card:       { marginBottom: Spacing.md },
  hint:       { ...Typography.bodySm, color: Colors.onSurfaceVariant, marginBottom: Spacing.md },
  empty:      { ...Typography.bodyMd, color: Colors.onSurfaceVariant, marginBottom: Spacing.md },
  uploadWrap: { marginTop: Spacing.xs },
  addBtn:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, height: 52, borderRadius: Radius.lg, borderWidth: 1.5, borderStyle: 'dashed', borderColor: Colors.primary, backgroundColor: Colors.primaryFixed, marginTop: Spacing.xs },
  addText:    { ...Typography.labelMd, color: Colors.primary },
  btn:        { marginTop: Spacing.sm },
});
