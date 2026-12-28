import CalendarClock from 'lucide-react-native/icons/calendar-clock';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Stethoscope from 'lucide-react-native/icons/stethoscope';
import React from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable, Platform } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useQuery } from '@tanstack/react-query';
import { Colors } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { shadow1, shadow2 } from '@/constants/tokens';
import {
  getSpecialties, PLACEHOLDER_SPECIALTIES,
} from '@/api/telemedicine.api';
import { useDoctors } from '@/features/telemedicine/useDoctors';
import { TeleHeader, SpecialtyChip, DoctorCard } from '@/features/telemedicine/components';
import { ProviderOnboardingCard } from '@/features/health/components';

export default function TelemedicineHome() {
  const { data: specialties = [] } = useQuery({
    queryKey: ['tele-specialties'],
    queryFn:  getSpecialties,
    placeholderData: PLACEHOLDER_SPECIALTIES,
  });

  // "Available now" is filtered by the SERVER (`available_now=true`), not in the
  // list below: service.go maps that param to `d.is_online = TRUE`, which is the
  // same predicate this screen used to apply to whichever 20 rows came back. Moving
  // it lets the section page through every online doctor instead of showing the
  // first page's share of them.
  const {
    doctors: online,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  } = useDoctors({ availableNow: true });

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <TeleHeader
        title="Telemedicine"
        right={
          <Pressable onPress={() => router.push('/services/telemedicine/appointments')} style={styles.calBtn}>
            <CalendarClock size={20} color={Colors.primary} strokeWidth={2} />
          </Pressable>
        }
      />

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        {/* Hero */}
        <LinearGradient
          colors={[Colors.primary, Colors.primaryContainer]}
          start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
          style={[styles.hero, shadow2]}
        >
          <View style={styles.heroIcon}>
            <Stethoscope size={26} color={Colors.white} strokeWidth={2} />
          </View>
          <Text style={styles.heroEyebrow}>SEE A DOCTOR NOW</Text>
          <Text style={styles.heroTitle}>Quality care, anywhere</Text>
          <Text style={styles.heroSub}>Book a licensed doctor for a secure video, audio or chat consultation.</Text>
          <Pressable style={styles.heroBtn} onPress={() => router.push('/services/telemedicine/doctors')}>
            <Text style={styles.heroBtnText}>Book now</Text>
            <ChevronRight size={18} color={Colors.primary} strokeWidth={2.4} />
          </Pressable>
        </LinearGradient>

        {/* Specialties */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Specialties</Text>
          <Pressable onPress={() => router.push('/services/telemedicine/doctors')}>
            <Text style={styles.link}>See all</Text>
          </Pressable>
        </View>
        <View style={styles.grid}>
          {specialties.slice(0, 6).map((s) => (
            <SpecialtyChip
              key={s.id}
              specialty={s}
              onPress={() => router.push(`/services/telemedicine/doctors?specialtyId=${s.id}`)}
            />
          ))}
        </View>

        {/* Online now */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Available now</Text>
          <View style={styles.onlineTag}>
            <View style={styles.onlineDot} />
            {/* "Showing" while a further page exists: the endpoint returns no total,
                so until the last (short) page arrives this is a loaded count, not
                the number of doctors online. */}
            <Text style={styles.onlineText}>
              {hasNextPage ? `Showing ${online.length} online` : `${online.length} online`}
            </Text>
          </View>
        </View>
        <View style={{ gap: Spacing.sm }}>
          {online.map((d) => (
            <DoctorCard key={d.id} doctor={d} onPress={() => router.push(`/services/telemedicine/doctor/${d.id}`)} />
          ))}
          {hasNextPage && (
            <Pressable
              onPress={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
              accessibilityRole="button"
              accessibilityLabel="Load more online doctors"
              style={({ pressed }) => [styles.loadMore, (pressed || isFetchingNextPage) && styles.loadMoreDim]}
            >
              <Text style={styles.loadMoreText}>{isFetchingNextPage ? 'Loading…' : 'Load more'}</Text>
            </Pressable>
          )}
        </View>

        {/* My appointments shortcut */}
        <Pressable style={[styles.apptShortcut, shadow1]} onPress={() => router.push('/services/telemedicine/appointments')}>
          <View style={styles.apptIcon}>
            <CalendarClock size={20} color={Colors.secondary} strokeWidth={2} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.apptTitle}>My appointments</Text>
            <Text style={styles.apptSub}>View upcoming and past consultations</Text>
          </View>
          <ChevronRight size={20} color={Colors.onSurfaceVariant} strokeWidth={2} />
        </Pressable>

        {/* Provider onboarding */}
        <View style={styles.providerCard}>
          <ProviderOnboardingCard />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: Colors.background },
  calBtn:      { width: 40, height: 40, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.surfaceContainerLow },
  content:     { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.lg, paddingBottom: Platform.OS === 'ios' ? 120 : 96 },
  hero:        { borderRadius: Radius.xl, padding: Spacing.cardPadding, marginBottom: Spacing.lg, gap: Spacing.xs, overflow: 'hidden' },
  heroIcon:    { width: 56, height: 56, borderRadius: Radius.lg, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.sm },
  heroEyebrow: { ...Typography.labelSm, color: 'rgba(255,255,255,0.75)' },
  heroTitle:   { ...Typography.headlineMd, color: Colors.onPrimary },
  heroSub:     { ...Typography.bodySm, color: 'rgba(255,255,255,0.8)', marginBottom: Spacing.md },
  heroBtn:     { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, height: 44, paddingHorizontal: Spacing.lg, borderRadius: Radius.full, backgroundColor: Colors.white },
  heroBtnText: { ...Typography.labelLg, color: Colors.primary },
  sectionHeader:{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: Spacing.lg, marginBottom: Spacing.md },
  sectionTitle:{ ...Typography.titleLg, color: Colors.onSurface },
  link:        { ...Typography.labelMd, color: Colors.secondary },
  grid:        { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: Spacing.sm },
  onlineTag:   { flexDirection: 'row', alignItems: 'center', gap: 6 },
  onlineDot:   { width: 8, height: 8, borderRadius: Radius.full, backgroundColor: '#16A34A' },
  onlineText:  { ...Typography.labelSm, color: '#16A34A' },
  loadMore:    { alignSelf: 'stretch', height: 44, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, backgroundColor: Colors.surfaceContainerLowest, alignItems: 'center', justifyContent: 'center' },
  loadMoreDim: { opacity: 0.6 },
  loadMoreText:{ ...Typography.labelMd, color: Colors.primary },
  apptShortcut:{ flexDirection: 'row', alignItems: 'center', gap: Spacing.md, marginTop: Spacing.lg, padding: Spacing.md, borderRadius: Radius.lg, backgroundColor: Colors.surfaceContainerLowest, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  apptIcon:    { width: 44, height: 44, borderRadius: Radius.md, backgroundColor: Colors.iconBgBlue, alignItems: 'center', justifyContent: 'center' },
  apptTitle:   { ...Typography.labelLg, color: Colors.onSurface },
  apptSub:     { ...Typography.caption, color: Colors.onSurfaceVariant },
  providerCard:{ marginTop: Spacing.lg },
});
