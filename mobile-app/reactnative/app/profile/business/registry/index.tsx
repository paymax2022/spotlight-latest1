import React from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import Building2 from 'lucide-react-native/icons/building-complex';
import CalendarClock from 'lucide-react-native/icons/calendar-clock';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import FileSearch from 'lucide-react-native/icons/file-search';
import FileText from 'lucide-react-native/icons/file-text';
import Layers from 'lucide-react-native/icons/layers';
import ScanSearch from 'lucide-react-native/icons/scan-search';
import Users from 'lucide-react-native/icons/users';
import { useQuery } from '@tanstack/react-query';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import { listTasks, isRegistryTaskPaid } from '@/api/registry.api';
import { registryStatusChip, registryEngineLabel } from '@/features/business/registryDisplay';
import { toneColors } from '@/features/business/statusDisplay';
import { formatNaira } from '@/utils/money';
import type { RegistryTask } from '@/types/registry';

const ENTRIES = [
  {
    href: '/profile/business/registry/entity',    icon: ScanSearch,     bg: Colors.iconBgBlue,   tint: Colors.secondary,
    title: 'Check an RC / BN number',              sub: 'Read the registered record, its status and TIN.',
  },
  {
    href: '/profile/business/registry/companies', icon: Building2,      bg: Colors.iconBgPurple, tint: Colors.primary,
    title: 'Search companies by name',             sub: 'Open search across CAC company records.',
  },
  {
    href: '/profile/business/registry/people',    icon: Users,          bg: Colors.iconBgGreen,  tint: '#15803D',
    title: "Find a person's companies",            sub: 'Directorships and shareholdings by name, plus a phone filter.',
  },
  {
    href: '/profile/business/registry/annual-returns', icon: CalendarClock, bg: Colors.iconBgGold, tint: '#A15C00',
    title: 'Annual returns',                       sub: 'Which years are outstanding, what CAC charges, then file.',
  },
  {
    href: '/profile/business/registry/documents', icon: FileText,       bg: Colors.iconBgBlue,   tint: Colors.secondary,
    title: 'Reports, TIN & VRC',                   sub: 'Single search, status report, share capital, charges, winding-up.',
  },
  {
    href: '/profile/business/registry/apply',     icon: Layers,         bg: Colors.iconBgPurple, tint: Colors.primary,
    title: 'Register a business name or LLC',      sub: '₦20,000 for a business name, ₦100,000 for a company — charged at submission.',
  },
];

function taskHref(task: RegistryTask): string {
  return `/profile/business/registry/task?id=${encodeURIComponent(task.id)}`;
}

export default function RegistryHubScreen() {
  const tasksQuery = useQuery({ queryKey: ['registry', 'tasks'], queryFn: () => listTasks(25) });
  const tasks = tasksQuery.data ?? [];

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="CAC registry services" subtitle="Look ups, filings and documents" />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={tasksQuery.isRefetching} onRefresh={() => tasksQuery.refetch()} tintColor={Colors.primary} />}
      >
          <View style={[styles.intro, shadow1]}>
            <View style={styles.introIcon}>
              <FileSearch size={22} color={Colors.primary} strokeWidth={2} />
            </View>
            <Text style={styles.introText}>
              Everything here runs against the Corporate Affairs Commission. Look ups are answered
              live; a report, a filing or a registration is priced by our current rate card and
              debited from your wallet when you confirm it.
            </Text>
          </View>

          <Text style={styles.sectionTitle}>Services</Text>
          <View style={styles.group}>
            {ENTRIES.map((e) => {
              const Icon = e.icon;
              return (
                <Pressable
                  key={e.href}
                  onPress={() => router.push(e.href as never)}
                  style={({ pressed }) => [styles.cta, shadow1, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={e.title}
                >
                  <View style={[styles.ctaIcon, { backgroundColor: e.bg }]}>
                    <Icon size={22} color={e.tint} strokeWidth={2} />
                  </View>
                  <View style={styles.ctaBody}>
                    <Text style={styles.ctaTitle}>{e.title}</Text>
                    <Text style={styles.ctaSub}>{e.sub}</Text>
                  </View>
                  <ChevronRight size={18} color={Colors.outline} strokeWidth={2} />
                </Pressable>
              );
            })}
          </View>

          <Text style={styles.sectionTitle}>Your registry activity</Text>
          {tasksQuery.isLoading && !tasksQuery.data ? (
            <StateView kind="loading" message="Loading your applications and purchases" compact />
          ) : tasksQuery.isError ? (
            <StateView
              kind="error"
              title="Couldn't load your activity"
              message="Your applications and purchased reports will appear here."
              actionLabel="Retry"
              onAction={() => tasksQuery.refetch()}
              compact
            />
          ) : tasks.length === 0 ? (
            <View style={styles.emptyHint}>
              <Text style={styles.emptyHintText}>
                Nothing filed yet. A look up that turned into a filing, or a registration you start,
                will be listed here so you can pick it up again.
              </Text>
            </View>
          ) : (
            <View style={styles.group}>
              {tasks.map((t) => {
                const chip = registryStatusChip(t.status);
                const tc = toneColors(chip.tone);
                const paid = isRegistryTaskPaid(t);
                return (
                  <Pressable
                    key={t.id}
                    onPress={() => router.push(taskHref(t) as never)}
                    style={({ pressed }) => [styles.row, shadow1, pressed && styles.pressed]}
                    accessibilityRole="button"
                    accessibilityLabel={`${registryEngineLabel(t.engine)} ${t.subject ?? ''} ${chip.label}`}
                  >
                    <View style={styles.rowBody}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {t.subject || registryServiceName(t)}
                      </Text>
                      <Text style={styles.rowSub} numberOfLines={1}>
                        {registryEngineLabel(t.engine)}
                        {paid && t.priceKobo ? ` · ${formatNaira(t.priceKobo)} paid` : t.priceKobo ? ` · ${formatNaira(t.priceKobo)}` : ''}
                      </Text>
                    </View>
                    <Text style={[styles.chip, { backgroundColor: tc.bg, color: tc.fg }]}>{chip.label}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
      </ScrollView>
    </SafeAreaView>
  );
}

/** A purchase row has no subject until the rail names one; the service label carries the meaning. */
function registryServiceName(task: RegistryTask): string {
  return task.serviceKey ? task.serviceKey.replace(/_/g, ' ') : 'Registry task';
}

const styles = StyleSheet.create({
  safe:         { flex: 1, backgroundColor: Colors.background },
  content:      { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.sm, paddingBottom: Spacing.xxl },
  intro:        { flexDirection: 'row', gap: Spacing.md, alignItems: 'flex-start', backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginBottom: Spacing.lg },
  introIcon:    { width: 44, height: 44, borderRadius: Radius.md, backgroundColor: Colors.iconBgPurple, alignItems: 'center', justifyContent: 'center' },
  introText:    { ...Typography.bodySm, color: Colors.onSurfaceVariant, flex: 1, lineHeight: 18 },
  sectionTitle: { ...Typography.titleMd, color: Colors.onSurface, marginBottom: Spacing.sm, marginTop: Spacing.sm },
  group:        { gap: Spacing.sm, marginBottom: Spacing.lg },
  cta:          { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  ctaIcon:      { width: 44, height: 44, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
  ctaBody:      { flex: 1, gap: 2 },
  ctaTitle:     { ...Typography.labelLg, color: Colors.onSurface },
  ctaSub:       { ...Typography.labelSm, color: Colors.onSurfaceVariant, lineHeight: 17 },
  row:          { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  rowBody:      { flex: 1, gap: 2 },
  rowTitle:     { ...Typography.labelLg, color: Colors.onSurface },
  rowSub:       { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  chip:         { ...Typography.labelSm, paddingHorizontal: Spacing.sm, paddingVertical: 4, borderRadius: Radius.full, overflow: 'hidden', fontWeight: '700' },
  emptyHint:    { backgroundColor: Colors.iconBgBlue, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.lg },
  emptyHintText:{ ...Typography.bodySm, color: Colors.onSurface },
  pressed:      { opacity: 0.9 },
});
