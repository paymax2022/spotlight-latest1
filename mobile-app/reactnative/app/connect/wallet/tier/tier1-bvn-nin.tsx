import Fingerprint from 'lucide-react-native/icons/fingerprint-pattern';
import Lock from 'lucide-react-native/icons/lock';
import React, { useState } from 'react';
import { ScrollView, View, Text, Pressable, StyleSheet, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import PrimaryButton from '@/components/PrimaryButton';
import IdNumberField from '@/features/kycverify/components/IdNumberField';
import { validateIdNumber } from '@/features/kycverify/idFormats';
import CheckRow from '@/features/fx/components/CheckRow';
import { CONSENT_VERSION } from '@/features/kycverify/constants';
import { formatKobo } from '@/features/connect/constants/format';
import { useSubmitTier1 } from '@/features/connect/wallet/hooks';

// WL-13 — Tier 1: link BVN or NIN. Unlocks small gifting + a ₦30,000/day limit.
export default function Tier1BvnNin() {
  const submit = useSubmitTier1();
  const [type, setType] = useState<'bvn' | 'nin'>('bvn');
  const [value, setValue] = useState('');
  const [touched, setTouched] = useState(false);
  const [consent, setConsent] = useState(false);

  const idType = type === 'bvn' ? 'BVN' : 'NIN';
  const validation = validateIdNumber(idType, value);
  const valid = validation.ok;

  const onSubmit = () => {
    if (!valid || !consent) return;
    submit.mutate(
      { identifier: validation.normalized, identifierType: type, consentVersion: CONSENT_VERSION },
      {
        onSuccess: (r) => {
          if (r.reviewState === 'pending') router.replace('/connect/wallet/tier/pending');
          else router.replace('/connect/wallet/tier/status');
        },
        onError: (e: unknown) => Alert.alert('Verification failed', e instanceof Error ? e.message : 'Please try again.'),
      },
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Tier 1 · BVN / NIN" />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.heroCard}>
          <View style={styles.heroIcon}><Fingerprint size={24} color={Colors.primary} /></View>
          <Text style={styles.heroTitle}>Link your identity</Text>
          <Text style={styles.heroSub}>Tier 1 unlocks gifting up to {formatKobo(3_000_000)}/day.</Text>
        </View>

        <View style={styles.segment}>
          {(['bvn', 'nin'] as const).map((t) => (
            <Pressable key={t} style={[styles.segItem, type === t && styles.segItemActive]} onPress={() => setType(t)}>
              <Text style={[styles.segText, type === t && styles.segTextActive]}>{t.toUpperCase()}</Text>
            </Pressable>
          ))}
        </View>

        <IdNumberField
          idType={type === 'bvn' ? 'BVN' : 'NIN'}
          value={value}
          onChangeText={(t) => { setTouched(true); setValue(t); }}
          error={touched && value.length > 0 ? validation.error : undefined}
        />

        <View style={styles.consentCard}>
          <CheckRow
            checked={consent}
            onToggle={() => setConsent((v) => !v)}
            label={`I consent to Spotlight and its verification partners processing my ${type.toUpperCase()} to confirm my identity, in line with the Nigeria Data Protection Act (NDPA) and CBN KYC rules.`}
          />
        </View>

        <View style={styles.privacy}>
          <Lock size={14} color={Colors.onSurfaceVariant} />
          <Text style={styles.privacyText}>
            Your {type.toUpperCase()} is verified against the national registry and never stored in plain text.
            We only confirm a match.
          </Text>
        </View>
      </ScrollView>

      <View style={styles.footer}>
        <PrimaryButton label="Verify & continue" onPress={onSubmit} disabled={!valid || !consent} loading={submit.isPending} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  body: { paddingHorizontal: Spacing.containerMargin, paddingBottom: 40, gap: Spacing.md },
  heroCard: { alignItems: 'center', gap: Spacing.xs, paddingVertical: Spacing.lg },
  heroIcon: { width: 56, height: 56, borderRadius: Radius.full, backgroundColor: Colors.iconBgPurple, alignItems: 'center', justifyContent: 'center' },
  heroTitle: { ...Typography.titleLg, color: Colors.onSurface, marginTop: Spacing.sm },
  heroSub: { ...Typography.bodyMd, color: Colors.onSurfaceVariant, textAlign: 'center' },
  segment: { flexDirection: 'row', backgroundColor: Colors.surfaceContainerLow, borderRadius: Radius.full, padding: 4 },
  segItem: { flex: 1, paddingVertical: Spacing.sm, alignItems: 'center', borderRadius: Radius.full },
  segItemActive: { backgroundColor: Colors.primary },
  segText: { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  segTextActive: { color: Colors.onPrimary },
  consentCard: {
    backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg,
    borderWidth: 1, borderColor: Colors.surfaceContainerHigh, paddingHorizontal: Spacing.md, paddingVertical: Spacing.xs,
  },
  privacy: { flexDirection: 'row', gap: Spacing.sm, alignItems: 'flex-start' },
  privacyText: { ...Typography.labelSm, color: Colors.onSurfaceVariant, flex: 1, lineHeight: 18 },
  footer: { paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.md, borderTopWidth: 1, borderTopColor: Colors.surfaceContainerHigh },
});
