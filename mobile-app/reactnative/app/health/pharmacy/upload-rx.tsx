import Camera from 'lucide-react-native/icons/camera';
import FileText from 'lucide-react-native/icons/file-text';
import ImageIcon from 'lucide-react-native/icons/image';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import X from 'lucide-react-native/icons/x';
import React, { useState } from 'react';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { View, Text, ScrollView, StyleSheet, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import PrimaryButton from '@/components/PrimaryButton';
import TextInputField from '@/components/TextInputField';
import { useUploadPrescription } from '@/features/health/pharmacy/hooks';
import type { RxUploadFile } from '@/features/health/pharmacy/api';
import { useAuthStore } from '@/store/authStore';

const RX_DOC_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'];

export default function UploadRxScreen() {
  const [attached, setAttached] = useState<RxUploadFile | null>(null);
  const userName = useAuthStore((s) => s.user?.fullName ?? '');
  const [patientName, setPatientName] = useState(userName);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const upload = useUploadPrescription();

  const onSubmit = async () => {
    if (!attached) {
      setError('Attach a clear photo or file of your prescription first.');
      return;
    }
    if (!patientName.trim()) {
      setError('Enter the patient name on the prescription.');
      return;
    }
    setError(null);
    try {
      await upload.mutateAsync({ patientName: patientName.trim(), note: note.trim() || undefined, file: attached });
      // Uploads are listed in the Rx wallet; rx-status reads e-Rx records only.
      router.replace('/health/pharmacy/rx-wallet');
    } catch {
      setError('Upload failed. Please try again.');
    }
  };

  const takePhoto = async () => {
    setError(null);
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      setError('Camera access is needed to photograph your prescription.');
      return;
    }
    const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 });
    if (res.canceled || !res.assets?.length) return;
    const a = res.assets[0];
    setAttached({ uri: a.uri, fileName: a.fileName ?? `rx-${Date.now()}.jpg`, mimeType: a.mimeType ?? 'image/jpeg' });
  };

  const chooseFile = async () => {
    setError(null);
    const res = await DocumentPicker.getDocumentAsync({ type: RX_DOC_TYPES, copyToCacheDirectory: true, multiple: false });
    if (res.canceled || !res.assets?.length) return;
    const f = res.assets[0];
    const mimeType = f.mimeType ?? '';
    if (!RX_DOC_TYPES.includes(mimeType)) {
      setError('Attach a photo (JPG, PNG, WEBP, HEIC) or a PDF.');
      return;
    }
    setAttached({ uri: f.uri, fileName: f.name, mimeType });
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Upload prescription" subtitle="Pharmacist-verified before dispensing" />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {/* Attach */}
        {attached ? (
          <View style={[styles.preview, shadow1]}>
            <View style={styles.previewThumb}>
              <FileText size={28} color={Colors.secondary} strokeWidth={2} />
            </View>
            <View style={styles.heroBody}>
              <Text style={styles.previewName} numberOfLines={1}>{attached.fileName}</Text>
              <Text style={styles.previewSub}>Ready to submit for verification</Text>
            </View>
            <Pressable onPress={() => setAttached(null)} hitSlop={8}>
              <X size={20} color={Colors.onSurfaceVariant} />
            </Pressable>
          </View>
        ) : (
          <View style={styles.attachRow}>
            <Pressable style={[styles.attach, shadow1]} onPress={takePhoto}>
              <View style={[styles.attachIcon, { backgroundColor: Colors.iconBgBlue }]}>
                <Camera size={24} color={Colors.secondary} strokeWidth={2} />
              </View>
              <Text style={styles.attachLabel}>Take photo</Text>
            </Pressable>
            <Pressable style={[styles.attach, shadow1]} onPress={chooseFile}>
              <View style={[styles.attachIcon, { backgroundColor: Colors.iconBgTeal }]}>
                <ImageIcon size={24} color={Colors.teal} strokeWidth={2} />
              </View>
              <Text style={styles.attachLabel}>Choose file</Text>
            </Pressable>
          </View>
        )}

        <View style={styles.form}>
          <TextInputField label="Patient name" value={patientName} onChangeText={setPatientName} placeholder="Name on the prescription" />
          <TextInputField
            label="Note to pharmacist (optional)"
            value={note}
            onChangeText={setNote}
            placeholder="Anything the pharmacist should know…"
            multiline
            numberOfLines={3}
          />
        </View>

        {/* HL-3 assurance */}
        <View style={styles.assure}>
          <ShieldCheck size={16} color={Colors.teal} strokeWidth={2} />
          <Text style={styles.assureText}>
            Your prescription is reviewed by a licensed pharmacist (PCN-verified). It cannot be dispensed twice.
          </Text>
        </View>

        {error ? <Text style={styles.error}>{error}</Text> : null}
      </ScrollView>

      <View style={styles.footer}>
        <PrimaryButton label="Submit for verification" onPress={onSubmit} loading={upload.isPending} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  content: { padding: Spacing.containerMargin, gap: Spacing.lg, paddingBottom: 40 },
  attachRow: { flexDirection: 'row', gap: Spacing.md },
  attach: {
    flex: 1,
    backgroundColor: Colors.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    borderRadius: Radius.lg,
    padding: Spacing.lg,
    alignItems: 'center',
    gap: Spacing.sm,
  },
  attachIcon: { width: 52, height: 52, borderRadius: Radius.lg, alignItems: 'center', justifyContent: 'center' },
  attachLabel: { ...Typography.labelMd, color: Colors.onSurface },
  preview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    backgroundColor: Colors.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    borderRadius: Radius.lg,
    padding: Spacing.md,
  },
  previewThumb: {
    width: 52,
    height: 52,
    borderRadius: Radius.md,
    backgroundColor: Colors.iconBgBlue,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroBody: { flex: 1 },
  previewName: { ...Typography.labelLg, color: Colors.onSurface },
  previewSub: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  form: { gap: 0 },
  assure: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    backgroundColor: Colors.iconBgTeal,
    borderRadius: Radius.md,
    padding: Spacing.md,
  },
  assureText: { ...Typography.bodySm, color: Colors.tertiaryContainer, flex: 1, lineHeight: 18 },
  error: { ...Typography.labelMd, color: Colors.error },
  footer: { padding: Spacing.containerMargin, borderTopWidth: 1, borderTopColor: Colors.outlineVariant, backgroundColor: Colors.background },
});
