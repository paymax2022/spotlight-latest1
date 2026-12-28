import BarChart3 from 'lucide-react-native/icons/chart-column';
import Bell from 'lucide-react-native/icons/bell';
import Briefcase from 'lucide-react-native/icons/briefcase';
import Building2 from 'lucide-react-native/icons/building-complex';
import CalendarCheck from 'lucide-react-native/icons/calendar-check';
import CalendarDays from 'lucide-react-native/icons/calendar-days';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import FileBarChart from 'lucide-react-native/icons/file-chart-column-increasing';
import FolderOpen from 'lucide-react-native/icons/folder-open';
import Hammer from 'lucide-react-native/icons/hammer';
import History from 'lucide-react-native/icons/rotate-ccw-clock';
import ListChecks from 'lucide-react-native/icons/list-checks';
import Lock from 'lucide-react-native/icons/lock';
import Megaphone from 'lucide-react-native/icons/megaphone';
import PartyPopper from 'lucide-react-native/icons/party-popper';
import Plus from 'lucide-react-native/icons/plus';
import QrCode from 'lucide-react-native/icons/qr-code';
import ReceiptText from 'lucide-react-native/icons/receipt-text';
import Settings from 'lucide-react-native/icons/settings';
import Siren from 'lucide-react-native/icons/siren';
import Sparkles from 'lucide-react-native/icons/sparkles';
import Vote from 'lucide-react-native/icons/vote';
import Wrench from 'lucide-react-native/icons/wrench';
import React from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import SectionHeader from '@/components/SectionHeader';
import EstateAccessGate from '@/components/EstateAccessGate';
import { useEstateMembership } from '@/features/property/hooks';
import { hasEstateAccess } from '@/features/property/estateAccess';
import ElectionHeaderBanner from '@/features/election/components/ElectionHeaderBanner';
import AccessCodeCard from '@/features/visitor/components/AccessCodeCard';
import VisitEventRow from '@/features/visitor/components/VisitEventRow';
import RestrictionBanner from '@/features/visitor/components/RestrictionBanner';
import { useAccessCodes, useRestrictionStatus, useUnreadCount, useVisitHistory } from '@/features/visitor/hooks/useVisitor';
import { isActive } from '@/features/visitor/utils/visitorFormatters';

const QUICK_ACTIONS = [
  { key: 'create', label: 'Invite visitor', icon: Plus,       bg: Colors.iconBgPurple, color: Colors.primary,   route: '/visitor/create' },
  { key: 'active', label: 'Active codes',   icon: ListChecks, bg: Colors.iconBgBlue,   color: Colors.secondary, route: '/visitor/active' },
  { key: 'history',label: 'History',        icon: History,    bg: Colors.iconBgTeal,   color: Colors.teal,      route: '/visitor/history' },
] as const;

// Estate-management sections — consolidated here (the occupant/tenant hub)
// instead of scattered as separate top-level service icons. Estate community
// features (elections, meetings, announcements, maintenance, facilities,
// documents, AI notes) live here too — they "share visitor logic" per the PRD.
const ESTATE_HUB = [
  { key: 'properties',    label: 'Properties',      icon: Building2,     route: '/properties' },
  { key: 'dues',          label: 'Dues & Rent',     icon: ReceiptText,   route: '/dues' },
  { key: 'reports',       label: 'Reports',         icon: FileBarChart,  route: '/reports' },
  { key: 'tasks',         label: 'Estate Tasks',    icon: ListChecks,    route: '/tasks' },
  { key: 'maintenance',   label: 'Maintenance',     icon: Wrench,        route: '/repairs' },
  { key: 'facilities',    label: 'Facilities',      icon: CalendarCheck, route: '/facilities' },
  { key: 'documents',     label: 'Documents',       icon: FolderOpen,    route: '/documents' },
  { key: 'announcements', label: 'Announcements',   icon: Megaphone,     route: '/announcements' },
  { key: 'meetings',      label: 'Meetings',        icon: CalendarDays,  route: '/meetings' },
  { key: 'elections',     label: 'Elections',       icon: Vote,          route: '/election/list' },
  { key: 'vendors',       label: 'Vendors',         icon: Hammer,        route: '/vendors' },
  { key: 'vendorPortal',  label: 'Vendor Portal',   icon: Briefcase,     route: '/vendor-portal' },
  { key: 'aiNotes',       label: 'AI Notes',        icon: Sparkles,      route: '/ai-notes' },
  { key: 'emergencies',   label: 'Emergencies',     icon: Siren,         route: '/emergencies' },
  { key: 'settings',      label: 'Estate Settings', icon: Settings,      route: '/estate-settings' },
] as const;

/**
 * Visitor access is estate-scoped: every /api/v1/visitor route resolves the
 * caller's estate_residents row and 403s without one. Check that membership
 * before mounting the dashboard so non-members never fire visitor queries that
 * cannot succeed — and never see an error screen where a clear next step belongs.
 */
export default function VisitorDashboard() {
  const { data, isLoading, isError, refetch } = useEstateMembership();

  if (isLoading) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Visitors" subtitle="Manage gate access" />
        <StateView kind="loading" message="Checking estate access…" />
      </SafeAreaView>
    );
  }
  if (isError) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Visitors" subtitle="Manage gate access" />
        <StateView
          kind="error"
          title="Couldn't check access"
          message="Please try again."
          actionLabel="Retry"
          onAction={() => refetch()}
        />
      </SafeAreaView>
    );
  }
  if (!hasEstateAccess(data)) return <VisitorLocked />;
  return <VisitorDashboardInner />;
}

function VisitorLocked() {
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Visitors" subtitle="Manage gate access" />

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <EstateAccessGate />

        {/* Service map stays visible but inert, so the shape of the module is
            discoverable without offering actions that would 403. */}
        <View style={styles.actionsRow}>
          {QUICK_ACTIONS.map((a) => {
            const Icon = a.icon;
            return (
              <View key={a.key} style={[styles.action, styles.disabled]}>
                <View style={[styles.actionIcon, { backgroundColor: a.bg }]}>
                  <Icon size={22} color={Colors.onSurfaceVariant} strokeWidth={1.8} />
                </View>
                <Text style={styles.actionLabel}>{a.label}</Text>
              </View>
            );
          })}
        </View>

        <View style={[styles.cta, styles.disabled]}>
          <View style={styles.ctaIcon}>
            <Lock size={22} color={Colors.onPrimary} strokeWidth={1.8} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.ctaTitle}>Create an access code</Text>
            <Text style={styles.ctaSub}>Available once your estate account is active</Text>
          </View>
        </View>

        <SectionHeader title="Estate management" style={styles.section} />
        <View style={styles.estateGrid}>
          {ESTATE_HUB.map((it) => {
            const Icon = it.icon;
            return (
              <View key={it.key} style={[styles.estateTile, styles.disabled]}>
                <View style={styles.estateIcon}>
                  <Icon size={20} color={Colors.onSurfaceVariant} strokeWidth={1.8} />
                </View>
                <Text style={styles.estateLabel} numberOfLines={2}>{it.label}</Text>
              </View>
            );
          })}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function VisitorDashboardInner() {
  const restriction = useRestrictionStatus();
  const codes = useAccessCodes();
  const history = useVisitHistory();
  const unread = useUnreadCount();

  const hardBanned = restriction.data?.state === 'hard_ban';
  const activeCodes = (codes.data ?? []).filter(isActive);
  const recent = (history.data ?? []).slice(0, 3);

  const handleCreate = () => {
    if (hardBanned) router.push('/visitor/restricted');
    else router.push('/visitor/create');
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader
        title="Visitors"
        subtitle="Manage gate access"
        rightSlot={
          <Pressable onPress={() => router.push('/visitor/notifications')} accessibilityRole="button" accessibilityLabel="Notifications" style={styles.bell}>
            <Bell size={22} color={Colors.onSurface} strokeWidth={1.8} />
            {(unread.data ?? 0) > 0 ? (
              <View style={styles.bellBadge}><Text style={styles.bellBadgeText}>{(unread.data ?? 0) > 9 ? '9+' : unread.data}</Text></View>
            ) : null}
          </Pressable>
        }
      />

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {restriction.data ? (
          <RestrictionBanner status={restriction.data} onPress={() => router.push('/visitor/restricted')} />
        ) : null}

        {/* Estate election banner — scoped to this module (occupant/tenant only) */}
        <ElectionHeaderBanner />

        {/* Quick actions */}
        <View style={styles.actionsRow}>
          {QUICK_ACTIONS.map((a) => {
            const Icon = a.icon;
            const onPress = a.key === 'create' ? handleCreate : () => router.push(a.route as never);
            return (
              <Pressable
                key={a.key}
                onPress={onPress}
                accessibilityRole="button"
                accessibilityLabel={a.label}
                style={({ pressed }) => [styles.action, pressed && styles.pressed]}
              >
                <View style={[styles.actionIcon, { backgroundColor: a.bg }]}>
                  <Icon size={22} color={a.color} strokeWidth={1.8} />
                </View>
                <Text style={styles.actionLabel}>{a.label}</Text>
              </Pressable>
            );
          })}
        </View>

        {/* Primary CTA */}
        <Pressable
          onPress={handleCreate}
          accessibilityRole="button"
          style={({ pressed }) => [styles.cta, pressed && styles.pressed]}
        >
          <View style={styles.ctaIcon}>
            <QrCode size={22} color={Colors.onPrimary} strokeWidth={1.8} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.ctaTitle}>Create an access code</Text>
            <Text style={styles.ctaSub}>Generate a QR + numeric code in seconds</Text>
          </View>
          <ChevronRight size={20} color={Colors.onPrimary} strokeWidth={2} />
        </Pressable>

        {/* Secondary links */}
        <View style={styles.linkRow}>
          <Pressable onPress={() => router.push('/visitor/event-guests')} accessibilityRole="button" style={({ pressed }) => [styles.linkCard, pressed && styles.pressed]}>
            <PartyPopper size={18} color={Colors.secondary} strokeWidth={1.8} />
            <Text style={styles.linkText}>Event guests</Text>
          </Pressable>
          <Pressable onPress={() => router.push('/visitor/analytics')} accessibilityRole="button" style={({ pressed }) => [styles.linkCard, pressed && styles.pressed]}>
            <BarChart3 size={18} color={Colors.teal} strokeWidth={1.8} />
            <Text style={styles.linkText}>Analytics</Text>
          </Pressable>
        </View>

        {/* Estate management — consolidated occupant/tenant hub */}
        <SectionHeader title="Estate management" style={styles.section} />
        <View style={styles.estateGrid}>
          {ESTATE_HUB.map((it) => {
            const Icon = it.icon;
            return (
              <Pressable
                key={it.key}
                onPress={() => router.push(it.route as never)}
                accessibilityRole="button"
                accessibilityLabel={it.label}
                style={({ pressed }) => [styles.estateTile, pressed && styles.pressed]}
              >
                <View style={styles.estateIcon}>
                  <Icon size={20} color={Colors.primary} strokeWidth={1.8} />
                </View>
                <Text style={styles.estateLabel} numberOfLines={2}>{it.label}</Text>
              </Pressable>
            );
          })}
        </View>

        {/* Active codes */}
        <SectionHeader
          title="Active codes"
          actionLabel={activeCodes.length ? 'See all' : undefined}
          onAction={() => router.push('/visitor/active')}
          style={styles.section}
        />

        {codes.isLoading ? (
          <StateView kind="loading" compact message="Loading your codes…" />
        ) : codes.isError ? (
          <StateView
            kind="error"
            title="Couldn't load codes"
            message="Something went wrong. Please try again."
            actionLabel="Retry"
            onAction={() => codes.refetch()}
            compact
          />
        ) : activeCodes.length === 0 ? (
          <StateView
            kind="empty"
            icon="Ticket"
            title="No active codes"
            message="Invite a visitor to generate an access code."
            actionLabel="Invite visitor"
            onAction={handleCreate}
            compact
          />
        ) : (
          <View style={styles.list}>
            {activeCodes.slice(0, 3).map((c) => (
              <AccessCodeCard key={c.id} code={c} onPress={() => router.push(`/visitor/code/${c.id}`)} />
            ))}
          </View>
        )}

        {/* Recent activity */}
        {recent.length > 0 ? (
          <>
            <SectionHeader title="Recent activity" actionLabel="See all" onAction={() => router.push('/visitor/history')} style={styles.section} />
            <View style={styles.activityCard}>
              {recent.map((e) => (
                <VisitEventRow key={e.id} event={e} />
              ))}
            </View>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  scroll: { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.xxl, gap: Spacing.md },
  disabled: { opacity: 0.45 },
  actionsRow: { flexDirection: 'row', gap: Spacing.md },
  action: { flex: 1, alignItems: 'center', gap: Spacing.xs, paddingVertical: Spacing.sm },
  pressed: { opacity: 0.8 },
  actionIcon: { width: 52, height: 52, borderRadius: Radius.lg, alignItems: 'center', justifyContent: 'center' },
  actionLabel: { ...Typography.labelSm, color: Colors.onSurface, textAlign: 'center' },
  cta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    backgroundColor: Colors.primary,
    borderRadius: Radius.lg,
    padding: Spacing.md,
    ...shadow1,
  },
  ctaIcon: {
    width: 44, height: 44, borderRadius: Radius.md,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.primaryContainer,
  },
  ctaTitle: { ...Typography.labelLg, color: Colors.onPrimary },
  ctaSub: { ...Typography.bodySm, color: Colors.inversePrimary },
  bell: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  bellBadge: { position: 'absolute', top: 4, right: 2, minWidth: 16, height: 16, borderRadius: 8, backgroundColor: Colors.error, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3 },
  bellBadgeText: { ...Typography.caption, color: Colors.onError },
  linkRow: { flexDirection: 'row', gap: Spacing.md },
  linkCard: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, minHeight: 48, borderRadius: Radius.lg, backgroundColor: Colors.surfaceContainerLowest, borderWidth: 1, borderColor: Colors.surfaceContainerLow },
  linkText: { ...Typography.labelMd, color: Colors.onSurface },
  section: { paddingHorizontal: 0, marginTop: Spacing.sm },
  estateGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  estateTile: { width: '25%', alignItems: 'center', gap: 6, paddingVertical: Spacing.sm },
  estateIcon: { width: 52, height: 52, borderRadius: Radius.lg, backgroundColor: Colors.iconBgPurple, alignItems: 'center', justifyContent: 'center' },
  estateLabel: { ...Typography.labelSm, color: Colors.onSurface, textAlign: 'center' },
  list: { gap: Spacing.sm },
  activityCard: {
    backgroundColor: Colors.surfaceContainerLowest,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.surfaceContainerLow,
    paddingHorizontal: Spacing.md,
    ...shadow1,
  },
});
