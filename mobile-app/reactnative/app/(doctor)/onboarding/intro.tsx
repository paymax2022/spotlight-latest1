import CalendarCheck from 'lucide-react-native/icons/calendar-check';
import HeartPulse from 'lucide-react-native/icons/heart-pulse';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import Sparkles from 'lucide-react-native/icons/sparkles';
import Stethoscope from 'lucide-react-native/icons/stethoscope';
import Wallet from 'lucide-react-native/icons/wallet';
import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import type { LucideIcon } from 'lucide-react-native';
import { Colors } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import PrimaryButton from '@/components/PrimaryButton';
import { TeleHeader } from '@/features/telemedicine/components';
import { OnboardingSlidePager, StateView } from '@/features/doctor/components';
import type { PagerSlide } from '@/features/doctor/components';
import { posterForIndex } from '@/features/doctor/constants';
import { useOnboardingSlides } from '@/features/doctor/hooks';

// Paged slides from useOnboardingSlides with dots + skip/next/get-started.
// Maps the contract's Ionicons name to a lucide icon (the rest of the app uses
// lucide); falls back to Sparkles for any unmapped name.

const ICON_MAP: Record<string, LucideIcon> = {
  'medkit-outline':        Stethoscope,
  'pulse-outline':         HeartPulse,
  'calendar-outline':      CalendarCheck,
  'wallet-outline':        Wallet,
  'shield-checkmark-outline': ShieldCheck,
  'shield-outline':        ShieldCheck,
};

export default function OnboardingIntroScreen() {
  const { data: slides, isLoading, isError, refetch } = useOnboardingSlides();
  const [index, setIndex] = useState(0);

  const pagerSlides: PagerSlide[] = useMemo(
    () => (slides ?? []).map((s, i) => ({
      id: s.id, title: s.title, body: s.body, icon: ICON_MAP[s.icon] ?? Sparkles, poster: posterForIndex(i),
    })),
    [slides],
  );

  const isLast = index >= pagerSlides.length - 1;

  const finish = () => router.push('/(doctor)/onboarding/upgrade-merchant');

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <TeleHeader
        title="Welcome"
        showBack={false}
        right={<Pressable onPress={finish} accessibilityRole="button"><Text style={styles.skip}>Skip</Text></Pressable>}
      />

      {isLoading && !slides ? (
        <StateView variant="loading" label="Loading" />
      ) : isError || !slides ? (
        <StateView variant="error" message="We could not load the intro." onRetry={() => refetch()} />
      ) : pagerSlides.length === 0 ? (
        <StateView variant="empty" icon={Sparkles} title="Nothing to show" message="Continue to set up your practice." />
      ) : (
        <View style={styles.flex}>
          <OnboardingSlidePager slides={pagerSlides} activeIndex={index} onIndexChange={setIndex} />
          <View style={styles.footer}>
            <PrimaryButton
              label={isLast ? 'Get started' : 'Next'}
              onPress={isLast ? finish : () => setIndex((i) => Math.min(i + 1, pagerSlides.length - 1))}
            />
          </View>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: Colors.background },
  flex:   { flex: 1 },
  skip:   { ...Typography.labelMd, color: Colors.secondary },
  footer: { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.lg },
});
