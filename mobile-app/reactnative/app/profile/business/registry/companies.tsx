import React from 'react';
import { View, Text, ScrollView, StyleSheet, Platform, KeyboardAvoidingView, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import Building2 from 'lucide-react-native/icons/building-complex';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Search from 'lucide-react-native/icons/search';
import { useMutation } from '@tanstack/react-query';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import TextInputField from '@/components/TextInputField';
import PrimaryButton from '@/components/PrimaryButton';
import SegmentedControl from '@/components/SegmentedControl';
import StateView from '@/components/StateView';
import { searchCompanies } from '@/api/registry.api';
import { getErrorMessage } from '@/utils/errorMapper';
import type { RegistryCompanyHit, RegistryEntityType } from '@/types/registry';

type SearchType = 'fuzzy' | 'exact' | 'begins';

const TYPE_OPTIONS: { value: RegistryEntityType; label: string }[] = [
  { value: 'company',       label: 'Company' },
  { value: 'business_name', label: 'Business name' },
  { value: 'lp',            label: 'LP' },
  { value: 'llp',           label: 'LLP' },
];

export default function RegistryCompaniesScreen() {
  const [name, setName] = React.useState('');
  const [address, setAddress] = React.useState('');
  const [type, setType] = React.useState<RegistryEntityType>('company');
  const [searchType, setSearchType] = React.useState<SearchType>('fuzzy');

  const search = useMutation({ mutationFn: () => searchCompanies({ name, address, type, searchType, limit: 25 }) });
  const hits: RegistryCompanyHit[] = search.data ?? [];

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Search companies" subtitle="Open CAC company name search" />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={[styles.intro, shadow1]}>
            <Search size={20} color={Colors.secondary} strokeWidth={2} />
            <Text style={styles.introText}>
              Search the register before you commit to a name, or to find a company you know part of
              the name of. Pick a result to read its full record.
            </Text>
          </View>

          <TextInputField
            label="Company name"
            placeholder="e.g. ACME GLOBAL"
            autoCapitalize="characters"
            autoCorrect={false}
            value={name}
            onChangeText={setName}
          />

          <Text style={styles.fieldLabel}>Match</Text>
          <SegmentedControl
            options={[{ value: 'fuzzy', label: 'Contains' }, { value: 'begins', label: 'Begins with' }, { value: 'exact', label: 'Exact' }]}
            value={searchType}
            onChange={(v) => setSearchType(v)}
          />

          <Text style={styles.fieldLabel}>Entity type</Text>
          <SegmentedControl options={TYPE_OPTIONS} value={type} onChange={setType} scrollable />

          <View style={styles.field}>
            <TextInputField
              label="Town or state (optional)"
              placeholder="e.g. Lagos"
              value={address}
              onChangeText={setAddress}
            />
          </View>

          {search.isError ? <Text style={styles.apiError}>{getErrorMessage(search.error)}</Text> : null}

          <PrimaryButton
            label={search.isPending ? 'Searching…' : 'Search companies'}
            onPress={() => search.mutate()}
            loading={search.isPending}
            disabled={name.trim().length < 3}
            style={styles.searchBtn}
          />

          {search.isSuccess ? (
            hits.length === 0 ? (
              <StateView kind="empty" title="No company matched" message="Try a shorter name, or the Contains match." compact hideIcon />
            ) : (
              <View style={styles.results}>
                <Text style={styles.count}>{hits.length} match{hits.length === 1 ? '' : 'es'}</Text>
                {hits.map((h, i) => (
                    <Pressable
                      key={`${h.rc_number}-${i}`}
                      onPress={() => router.push(`/profile/business/registry/entity?rc=${encodeURIComponent(h.rc_number ?? '')}&type=${encodeURIComponent(type)}` as never)}
                      style={({ pressed }) => [styles.hit, shadow1, pressed && styles.pressed]}
                      accessibilityRole="button"
                      accessibilityLabel={`${h.entity_name}, ${h.rc_number}`}
                    >
                      <View style={styles.hitIcon}>
                        <Building2 size={20} color={Colors.primary} strokeWidth={2} />
                      </View>
                      <View style={styles.hitBody}>
                        <Text style={styles.hitTitle} numberOfLines={2}>{h.entity_name || 'Unnamed'}</Text>
                        <Text style={styles.hitSub} numberOfLines={1}>
                          {h.rc_number}
                          {h.entity_type ? ` · ${h.entity_type.replace(/_/g, ' ')}` : ''}
                        </Text>
                        {/* The search payload carries no status; only the full record answers that,
                            so this row shows what the search really returned. */}
                        {h.incorporation_date ? <Text style={styles.hitSub} numberOfLines={1}>Incorporated {h.incorporation_date}</Text> : null}
                        {h.entity_address ? <Text style={styles.hitSub} numberOfLines={1}>{h.entity_address}</Text> : null}
                      </View>
                      <ChevronRight size={18} color={Colors.outline} strokeWidth={2} />
                    </Pressable>
                ))}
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
  fieldLabel:  { ...Typography.labelMd, color: Colors.onSurface, marginTop: Spacing.lg, marginBottom: Spacing.sm },
  field:       { marginTop: Spacing.lg },
  searchBtn:   { marginTop: Spacing.lg },
  apiError:    { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.md, lineHeight: 18 },
  results:     { marginTop: Spacing.lg, gap: Spacing.sm },
  count:       { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginBottom: Spacing.xs },
  hit:         { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  hitIcon:     { width: 42, height: 42, borderRadius: Radius.md, backgroundColor: Colors.iconBgPurple, alignItems: 'center', justifyContent: 'center' },
  hitBody:     { flex: 1, gap: 2 },
  hitTitle:    { ...Typography.labelLg, color: Colors.onSurface },
  hitSub:      { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  pressed:     { opacity: 0.9 },
});
