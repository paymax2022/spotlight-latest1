import React from 'react';
import { View, Text, ScrollView, StyleSheet, Platform, KeyboardAvoidingView, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Users from 'lucide-react-native/icons/users';
import { useMutation } from '@tanstack/react-query';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import TextInputField from '@/components/TextInputField';
import PrimaryButton from '@/components/PrimaryButton';
import StateView from '@/components/StateView';
import { searchAffiliates } from '@/api/registry.api';
import { rolesLabel, entityStatusTone } from '@/features/business/registryDisplay';
import { toneColors } from '@/features/business/statusDisplay';
import { getErrorMessage } from '@/utils/errorMapper';
import type { RegistryAffiliateHit } from '@/types/registry';

export default function RegistryPeopleScreen() {
  const [firstName, setFirstName] = React.useState('');
  const [lastName, setLastName] = React.useState('');
  const [otherName, setOtherName] = React.useState('');
  const [phone, setPhone] = React.useState('');
  const [rc, setRc] = React.useState('');

  const search = useMutation({
    mutationFn: () => searchAffiliates({ firstName, lastName, otherName, phone, rc, limit: 30 }),
  });
  const hits: RegistryAffiliateHit[] = search.data ?? [];
  const ready = firstName.trim().length >= 2 && lastName.trim().length >= 2;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="People and their companies" subtitle="Directorships and shareholdings" />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={[styles.intro, shadow1]}>
            <Users size={20} color={Colors.secondary} strokeWidth={2} />
            <Text style={styles.introText}>
              Search by the person's registered name. A phone number narrows the name search — it
              cannot be searched on its own, because CAC indexes people by name.
            </Text>
          </View>

          <View style={styles.pair}>
            <TextInputField label="First name" placeholder="e.g. Amina" value={firstName} onChangeText={setFirstName} style={styles.half} />
            <TextInputField label="Surname" placeholder="e.g. Bello" value={lastName} onChangeText={setLastName} style={styles.half} />
          </View>

          <View style={styles.pair}>
            <TextInputField label="Other name (optional)" placeholder="Middle name" value={otherName} onChangeText={setOtherName} style={styles.half} />
            <TextInputField label="Phone (optional)" placeholder="0803…" keyboardType="phone-pad" value={phone} onChangeText={setPhone} style={styles.half} />
          </View>

          <View style={styles.field}>
            <TextInputField
              label="Restrict to one RC/BN (optional)"
              placeholder="e.g. RC1234567"
              autoCapitalize="characters"
              autoCorrect={false}
              value={rc}
              onChangeText={setRc}
            />
          </View>

          {search.isError ? <Text style={styles.apiError}>{getErrorMessage(search.error)}</Text> : null}

          <PrimaryButton
            label={search.isPending ? 'Searching…' : 'Find companies'}
            onPress={() => search.mutate()}
            loading={search.isPending}
            disabled={!ready}
            style={styles.searchBtn}
          />

          {search.isSuccess ? (
            hits.length === 0 ? (
              <StateView
                kind="empty"
                title="No registered connection"
                message="CAC returned nothing for this name. Check the spelling against the person's ID, since the register matches the filed name."
                compact
                hideIcon
              />
            ) : (
              <View style={styles.results}>
                <Text style={styles.count}>{hits.length} entit{hits.length === 1 ? 'y' : 'ies'} found</Text>
                {hits.map((h, i) => {
                  const tone = entityStatusTone(h.entity_status);
                  const tc = toneColors(tone);
                  return (
                    <Pressable
                      key={`${h.entity_number}-${i}`}
                      onPress={() => h.entity_number
                        ? router.push(`/profile/business/registry/entity?rc=${encodeURIComponent(h.entity_number)}&type=company` as never)
                        : undefined}
                      style={({ pressed }) => [styles.hit, shadow1, pressed && styles.pressed]}
                      accessibilityRole="button"
                      accessibilityLabel={`${h.entity_name}, ${rolesLabel(h.affiliation_type)}`}
                    >
                      <View style={styles.hitBody}>
                        <Text style={styles.hitTitle} numberOfLines={2}>{h.entity_name || 'Unnamed entity'}</Text>
                        <Text style={styles.hitSub} numberOfLines={1}>{h.entity_number} · {rolesLabel(h.affiliation_type)}</Text>
                        {h.entity_status ? (
                          <Text style={[styles.statusChip, { backgroundColor: tc.bg, color: tc.fg }]}>{h.entity_status}</Text>
                        ) : null}
                      </View>
                      <ChevronRight size={18} color={Colors.outline} strokeWidth={2} />
                    </Pressable>
                  );
                })}
              </View>
            )
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: Colors.background },
  flex:        { flex: 1 },
  content:     { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.xxl, paddingTop: Spacing.sm },
  intro:       { flexDirection: 'row', gap: Spacing.sm, alignItems: 'flex-start', backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginBottom: Spacing.lg },
  introText:   { ...Typography.bodySm, color: Colors.onSurfaceVariant, flex: 1, lineHeight: 18 },
  pair:        { flexDirection: 'row', gap: Spacing.sm },
  half:        { flex: 1 },
  field:       { marginTop: Spacing.lg },
  searchBtn:   { marginTop: Spacing.lg },
  apiError:    { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.md, lineHeight: 18 },
  results:     { marginTop: Spacing.lg, gap: Spacing.sm },
  count:       { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginBottom: Spacing.xs },
  hit:         { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  hitBody:     { flex: 1, gap: 4 },
  hitTitle:    { ...Typography.labelLg, color: Colors.onSurface },
  hitSub:      { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  statusChip:  { ...Typography.labelSm, alignSelf: 'flex-start', paddingHorizontal: Spacing.sm, paddingVertical: 3, borderRadius: Radius.full, overflow: 'hidden', fontWeight: '700' },
  pressed:     { opacity: 0.9 },
});
