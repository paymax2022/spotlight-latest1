import Award from 'lucide-react-native/icons/award';
import Briefcase from 'lucide-react-native/icons/briefcase';
import Languages from 'lucide-react-native/icons/languages';
import MessageSquareQuote from 'lucide-react-native/icons/message-square-quote';
import React from 'react';
import { View, Text, ScrollView, StyleSheet, Platform, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Colors } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import { getDoctor, getDoctorReviews, formatKobo, PLACEHOLDER_DOCTORS } from '@/api/telemedicine.api';
import { TeleHeader, DoctorAvatar, RatingStars } from '@/features/telemedicine/components';
import PrimaryButton from '@/components/PrimaryButton';

export default function DoctorProfileScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();

  const { data: doctor, isLoading } = useQuery({
    queryKey: ['tele-doctor', id],
    queryFn:  () => getDoctor(String(id)),
    placeholderData: PLACEHOLDER_DOCTORS?.find((d) => d.id === id),
  });

  // Reviews come from the server: a profile that showed invented praise would be
  // a claim about a real doctor nobody made.
  const { data: reviews = [] } = useQuery({
    queryKey: ['tele-doctor-reviews', id],
    queryFn:  () => getDoctorReviews(String(id)),
  });

  if (isLoading && !doctor) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <TeleHeader title="Doctor" />
        <ActivityIndicator color={Colors.primary} style={{ marginTop: Spacing.xl }} />
      </SafeAreaView>
    );
  }

  if (!doctor) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <TeleHeader title="Doctor" />
        <Text style={styles.empty}>Doctor not found.</Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <TeleHeader title="Doctor Profile" />

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        <View style={[styles.headCard, shadow1]}>
          <DoctorAvatar initials={doctor.initials} color={doctor.avatarColor} size={84} online={doctor.isOnline} uri={doctor.photoUri} />
          <Text style={styles.name}>{doctor.name}</Text>
          <Text style={styles.title}>{doctor.title}</Text>
          <Text style={styles.specialties}>{doctor.specialties.join(' • ')}</Text>
          <RatingStars rating={doctor.rating} reviewCount={doctor.reviewCount} size={18} />
        </View>

        <View style={styles.statsRow}>
          <Stat icon={<Briefcase size={18} color={Colors.primary} strokeWidth={2} />} value={`${doctor.yearsExperience} yrs`} label="Experience" />
          <Stat icon={<Award size={18} color={Colors.secondary} strokeWidth={2} />} value={doctor.rating.toFixed(1)} label="Rating" />
          <Stat icon={<Languages size={18} color={Colors.teal} strokeWidth={2} />} value={String(doctor.languages.length)} label="Languages" />
        </View>

        {doctor.bio ? (
          <Section title="About">
            <Text style={styles.bio}>{doctor.bio}</Text>
          </Section>
        ) : null}

        {/* No languages column on the live doctor row yet, so the section only
            appears when there is something true to say in it. */}
        {doctor.languages.length > 0 && (
          <Section title="Languages">
            <View style={styles.tagWrap}>
              {doctor.languages.map((l) => (
                <View key={l} style={styles.tag}><Text style={styles.tagText}>{l}</Text></View>
              ))}
            </View>
          </Section>
        )}

        <Section title={`Reviews (${doctor.reviewCount})`}>
          <View style={{ gap: Spacing.md }}>
            {reviews.map((r) => (
              <View key={r.id} style={styles.review}>
                <View style={styles.reviewHead}>
                  <View style={styles.reviewIcon}>
                    <MessageSquareQuote size={14} color={Colors.primary} strokeWidth={2} />
                  </View>
                  {/* The review row carries an opaque patient id, not a name. */}
                  <Text style={styles.reviewName}>Patient</Text>
                  <View style={{ flex: 1 }} />
                  <RatingStars rating={r.rating} size={13} />
                </View>
                <Text style={styles.reviewText}>{r.comment}</Text>
              </View>
            ))}
            {reviews.length === 0 && (
              <Text style={styles.noReviews}>No reviews yet for this doctor.</Text>
            )}
          </View>
        </Section>
      </ScrollView>

      <View style={styles.footer}>
        <View>
          <Text style={styles.feeLabel}>Consultation fee</Text>
          <Text style={styles.fee}>{formatKobo(doctor.feeKobo)}</Text>
        </View>
        <PrimaryButton
          label="Book appointment"
          fullWidth={false}
          style={{ flex: 1, marginLeft: Spacing.md }}
          // The health intake (M1–M17) is keyed to an appointment, so it runs after
          // booking: the success screen hands the patient straight to it.
          onPress={() =>
            router.push({
              pathname: '/services/telemedicine/doctor/[id]/book',
              params: { id: doctor.id },
            })
          }
        />
      </View>
    </SafeAreaView>
  );
}

function Stat({ icon, value, label }: { icon: React.ReactNode; value: string; label: string }) {
  return (
    <View style={[styles.stat, shadow1]}>
      {icon}
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={{ marginTop: Spacing.lg }}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <View style={{ marginTop: Spacing.sm }}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: Colors.background },
  content:     { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.lg, paddingBottom: 140 },
  headCard:    { alignItems: 'center', gap: 4, padding: Spacing.lg, borderRadius: Radius.xl, backgroundColor: Colors.surfaceContainerLowest, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  name:        { ...Typography.headlineMd, color: Colors.onSurface, marginTop: Spacing.sm },
  title:       { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  specialties: { ...Typography.labelMd, color: Colors.secondary, marginBottom: 4 },
  statsRow:    { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.md },
  stat:        { flex: 1, alignItems: 'center', gap: 4, paddingVertical: Spacing.md, borderRadius: Radius.lg, backgroundColor: Colors.surfaceContainerLowest, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  statValue:   { ...Typography.titleMd, color: Colors.onSurface },
  statLabel:   { ...Typography.caption, color: Colors.onSurfaceVariant },
  sectionTitle:{ ...Typography.titleLg, color: Colors.onSurface },
  bio:         { ...Typography.bodyMd, color: Colors.onSurfaceVariant, lineHeight: 24 },
  tagWrap:     { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
  tag:         { paddingHorizontal: Spacing.md, height: 34, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.surfaceContainerLow, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  tagText:     { ...Typography.labelMd, color: Colors.onSurface },
  review:      { padding: Spacing.md, borderRadius: Radius.lg, backgroundColor: Colors.surfaceContainerLowest, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, gap: 6 },
  reviewHead:  { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  reviewIcon:  { width: 28, height: 28, borderRadius: Radius.full, backgroundColor: Colors.iconBgPurple, alignItems: 'center', justifyContent: 'center' },
  reviewName:  { ...Typography.labelMd, color: Colors.onSurface },
  reviewText:  { ...Typography.bodySm, color: Colors.onSurfaceVariant, lineHeight: 20 },
  noReviews:   { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  footer:      { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.md, paddingBottom: Platform.OS === 'ios' ? 32 : Spacing.md, backgroundColor: Colors.surfaceContainerLowest, borderTopWidth: 1, borderTopColor: Colors.surfaceContainerHigh },
  feeLabel:    { ...Typography.caption, color: Colors.onSurfaceVariant },
  fee:         { ...Typography.titleLg, color: Colors.primary, fontWeight: '800' },
  empty:       { ...Typography.bodyMd, color: Colors.onSurfaceVariant, textAlign: 'center', marginTop: Spacing.xl },
});
