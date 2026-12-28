import Check from 'lucide-react-native/icons/check';
import IdCard from 'lucide-react-native/icons/id-card';
import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import PrimaryButton from '@/components/PrimaryButton';
import StateView from '@/components/StateView';
import { ID_TYPES } from '@/features/kycverify/constants';
import { kycVerifyDraft } from '@/features/kycverify/draft';
import { useUsedIdTypes } from '@/features/kycverify/hooks';
import type { IdType, KycTier } from '@/features/kycverify/types';

/** K4 — ID type select (BVN/NIN and, where allowed, passport/licence). */
export default function KycIdTypeScreen() {
  const [idType, setIdType] = useState<IdType>(kycVerifyDraft.current.idType);

  // A higher tier is verified with a DIFFERENT ID than the one already used —
  // offer only ID types that have not passed at a lower tier.
  const targetTier = kycVerifyDraft.current.targetTier as KycTier;
  const used = useUsedIdTypes(targetTier);
  const usedTypes = used.data ?? [];
  const options = ID_TYPES.filter((o) => !usedTypes.includes(o.value.toLowerCase()));
  const usedLabels = ID_TYPES.filter((o) => usedTypes.includes(o.value.toLowerCase())).map((o) => o.value);

  useEffect(() => {
    if (options.length > 0 && !options.some((o) => o.value === idType)) setIdType(options[0].value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [used.data]);

  // Consent gate — cannot reach any check screen without recorded consent.
  if (!kycVerifyDraft.current.consentGiven || !kycVerifyDraft.current.sessionId) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Choose ID type" />
        <StateView
          kind="error"
          icon="ShieldAlert"
          title="Consent required"
          message="Please review and accept the verification consent before continuing."
          actionLabel="Go to consent"
          onAction={() => router.replace('/kyc-verify/consent')}
        />
      </SafeAreaView>
    );
  }

  const next = () => {
    kycVerifyDraft.current.idType = idType;
    router.push('/kyc-verify/id-number');
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Choose ID type" />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        <Text style={styles.intro}>
          {usedLabels.length
            ? `You've already verified with your ${usedLabels.join(' and ')}. Choose a different ID for Tier ${targetTier}.`
            : 'Which government ID would you like to verify with?'}
        </Text>
        {targetTier > 1 && used.isPending ? <StateView kind="loading" message="Checking your previous verification…" /> : null}
        <View style={styles.list}>
          {(targetTier > 1 && used.isPending ? [] : options).map((opt) => {
            const selected = idType === opt.value;
            return (
              <Pressable
                key={opt.value}
                onPress={() => setIdType(opt.value)}
                style={[styles.option, selected && styles.optionOn]}
                accessibilityRole="button"
                accessibilityState={{ selected }}
              >
                <View style={[styles.optionIcon, selected && styles.optionIconOn]}>
                  <IdCard size={20} color={selected ? Colors.primary : Colors.onSurfaceVariant} strokeWidth={2} />
                </View>
                <Text style={[styles.optionLabel, selected && styles.optionLabelOn]}>{opt.label}</Text>
                {selected ? (
                  <View style={styles.tick}><Check size={12} color={Colors.onPrimary} strokeWidth={3} /></View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      </ScrollView>

      <SafeAreaView edges={['bottom']} style={styles.footer}>
        <PrimaryButton label="Continue" onPress={next} disabled={options.length === 0 || (targetTier > 1 && used.isPending)} />
      </SafeAreaView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  content: { padding: Spacing.containerMargin, gap: Spacing.md },
  intro: { ...Typography.bodyMd, color: Colors.onSurfaceVariant },
  list: { gap: Spacing.sm },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg,
    borderWidth: 1.5, borderColor: Colors.surfaceContainerHigh, padding: Spacing.md,
  },
  optionOn: { borderColor: Colors.primary, backgroundColor: Colors.surfaceContainerLow },
  optionIcon: { width: 40, height: 40, borderRadius: Radius.md, backgroundColor: Colors.surfaceContainer, alignItems: 'center', justifyContent: 'center' },
  optionIconOn: { backgroundColor: Colors.iconBgPurple },
  optionLabel: { ...Typography.bodyMd, color: Colors.onSurface, flex: 1 },
  optionLabelOn: { color: Colors.primary, fontWeight: '700' as const },
  tick: { width: 20, height: 20, borderRadius: Radius.full, backgroundColor: Colors.primary, alignItems: 'center', justifyContent: 'center' },
  footer: { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.md, paddingTop: Spacing.sm },
});
