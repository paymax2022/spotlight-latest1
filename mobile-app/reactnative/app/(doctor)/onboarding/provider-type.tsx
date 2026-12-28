import HeartPulse from 'lucide-react-native/icons/heart-pulse';
import PawPrint from 'lucide-react-native/icons/paw-print';
import Stethoscope from 'lucide-react-native/icons/stethoscope';
import React, { useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import type { LucideIcon } from 'lucide-react-native';
import { Colors } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import PrimaryButton from '@/components/PrimaryButton';
import { TeleHeader } from '@/features/telemedicine/components';
import { ProviderTypeCard, StateView } from '@/features/doctor/components';
import { useSelectProviderType, useMerchantUpgradeStatus } from '@/features/doctor/hooks';
import { PROVIDER_TYPE_OPTIONS } from '@/features/doctor/constants';
import type { ProviderType } from '@/types/doctor.onboarding';

// Selectable card list over PROVIDER_TYPE_OPTIONS. Records the choice via
// useSelectProviderType, then routes into the consent gate. The chosen type is
// persisted on the merchant-upgrade status so the permissions step can route to
// the correct builder. PROVIDER_TYPE_OPTIONS is the only source of what may be
// chosen here — veterinary is absent from it, so it cannot be selected.

const ICON_MAP: Record<ProviderType, LucideIcon> = {
  doctor:       Stethoscope,
  specialist:   HeartPulse,
  veterinarian: PawPrint,
};

export default function ProviderTypeScreen() {
  const { data: status, isLoading, isError, refetch } = useMerchantUpgradeStatus();
  const selectType = useSelectProviderType();
  // The saved choice is the default; a tap overrides it for this visit.
  // DERIVED, not seeded into useState. useState reads its initial value only on
  // the FIRST render — which happens against placeholderData, where selectedType
  // is undefined — so the real value arriving from the query was discarded and
  // returning to this step always looked like nothing had been chosen.
  const [override, setOverride] = useState<ProviderType | undefined>();
  const selected = override ?? status?.selectedType;
  const [error, setError] = useState<string>();

  const handleContinue = async () => {
    if (!selected) {
      setError('Select the type of provider you are.');
      return;
    }
    setError(undefined);
    try {
      await selectType.mutateAsync({ providerType: selected });
      // permissions step using the persisted selectedType.
      router.push('/(doctor)/onboarding/consents');
    } catch {
      setError('Could not save your choice. Please try again.');
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <TeleHeader title="Provider type" />

      {isLoading && !status ? (
        <StateView variant="loading" label="Loading" />
      ) : isError || !status ? (
        <StateView variant="error" message="We could not load your onboarding." onRetry={() => refetch()} />
      ) : (
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
          <Text style={styles.heading}>What kind of provider are you?</Text>
          <Text style={styles.sub}>This sets up the right profile builder for your practice.</Text>

          <View style={styles.list}>
            {PROVIDER_TYPE_OPTIONS.map((opt) => (
              <ProviderTypeCard
                key={opt.type}
                label={opt.label}
                description={opt.description}
                icon={ICON_MAP[opt.type]}
                selected={selected === opt.type}
                onPress={() => setOverride(opt.type)}
                disabled={selectType.isPending}
              />
            ))}
          </View>

          {!!error && <Text style={styles.error}>{error}</Text>}

          <PrimaryButton
            label="Continue"
            onPress={handleContinue}
            loading={selectType.isPending}
            disabled={!selected}
            style={styles.btn}
          />
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:    { flex: 1, backgroundColor: Colors.background },
  content: { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.md, paddingBottom: Spacing.xxl },
  heading: { ...Typography.titleLg, color: Colors.onSurface, marginBottom: Spacing.xs },
  sub:     { ...Typography.bodyMd, color: Colors.onSurfaceVariant, marginBottom: Spacing.lg },
  list:    { marginBottom: Spacing.sm },
  error:   { ...Typography.labelMd, color: Colors.error, marginBottom: Spacing.sm, textAlign: 'center' },
  btn:     { marginTop: Spacing.sm },
});
