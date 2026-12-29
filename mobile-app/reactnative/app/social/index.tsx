import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import AtSign from 'lucide-react-native/icons/at-sign';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import HandCoins from 'lucide-react-native/icons/hand-coins';
import History from 'lucide-react-native/icons/rotate-ccw-clock';
import Send from 'lucide-react-native/icons/send';
import Split from 'lucide-react-native/icons/split';
import Users from 'lucide-react-native/icons/users';
import React, { useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable, Image } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import SectionHeader from '@/components/SectionHeader';
import StateView from '@/components/StateView';
import CashtagAvatar from '@/features/social/components/CashtagAvatar';
import ActivityRow from '@/features/social/components/ActivityRow';
import RequestRow from '@/features/social/components/RequestRow';
import { useMyCashtag, useActivity, useRequests } from '@/features/social/hooks';
import { buildInbox } from '@/features/social/lib/requests';
import { SocialColors, formatNaira } from '@/features/social/constants/social.constants';
import { HomeMenuButton } from '@/components/HomeMenu';

export default function SocialHome() {
  const me = useMyCashtag();
  const activity = useActivity();
  // The receiver's side of a request has to be visible on the way in, or the
  // person who owes the money never finds the screen that lets them pay it.
  const requestsQuery = useRequests();
  const inbox = buildInbox(requestsQuery.data ?? []);
  const [activeNav, setActiveNav] = useState<'send' | 'request' | 'split' | 'pool' | 'activity'>('send');

  const loading = me.isLoading && activity.isLoading;
  const errored = me.isError && activity.isError;
  const noCashtag = !!me.data && !me.data.handle;

  const refetchAll = () => { me.refetch(); activity.refetch(); requestsQuery.refetch(); };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={{ flex: 1 }}>
        <View style={styles.header}>
          <Pressable onPress={() => goBack('/')} hitSlop={10} style={styles.iconBtn} accessibilityLabel="Go back">
            <ArrowLeft size={22} color={Colors.onSurface} strokeWidth={2} />
          </Pressable>
          <View style={styles.headerTitleWrap}>
            <Text style={styles.eyebrow}>Spotlight</Text>
            <Text style={styles.headerTitle}>Social Pay</Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Pressable onPress={() => router.push('/social/cashtag-setup')} hitSlop={10} style={styles.iconBtn} accessibilityLabel="Cashtag settings">
              <AtSign size={20} color={Colors.onSurface} strokeWidth={2} />
            </Pressable>
            <HomeMenuButton />
          </View>
        </View>

        {loading ? (
          <StateView kind="loading" message="Loading your feed…" />
        ) : errored ? (
          <StateView kind="error" title="Couldn't load Social Pay" actionLabel="Retry" onAction={refetchAll} />
        ) : (
          <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
          {/* Hero banner */}
          <Image source={{ uri: 'https://res.cloudinary.com/paymax/image/upload/v1793137524/Friends_split_bills_with_Cashtag_dlit9r.png' }} style={styles.heroBanner} resizeMode="cover" />

          {/* Identity card */}
          <Pressable onPress={() => router.push('/social/cashtag-setup')} style={styles.idCard}>
            <CashtagAvatar name={me.data?.displayName} handle={me.data?.handle ?? undefined} color={me.data?.avatarColor ?? Colors.primary} size={48} verified />
            <View style={{ flex: 1 }}>
              <Text style={styles.idName}>{me.data?.displayName}</Text>
              <Text style={styles.idHandle}>{me.data?.handle ?? 'Set up your cashtag →'}</Text>
            </View>
          </Pressable>

          {noCashtag ? (
            <View style={styles.noticeCard}>
              <Text style={styles.noticeText}>Create your @cashtag so friends can pay you in one tap.</Text>
              <Pressable onPress={() => router.push('/social/cashtag-setup')}><Text style={styles.noticeAction}>Set it up</Text></Pressable>
            </View>
          ) : null}

          {/* Quick actions */}
          <View style={styles.actionsRow}>
            <QuickAction icon={Send} label="Send" onPress={() => router.push('/social/pay')} />
            <QuickAction icon={HandCoins} label="Request" onPress={() => router.push('/social/request')} />
            <QuickAction icon={Split} label="Split" onPress={() => router.push('/social/split/create')} />
            <QuickAction icon={Users} label="Pool" onPress={() => router.push('/social/pool/create')} />
          </View>

          {/* Money people are asking this account for — actionable, so it comes
              before the feed rather than buried in it. */}
          {inbox.pendingCount > 0 ? (
            <View style={styles.toPayCard}>
              <Pressable
                onPress={() => router.push('/social/requests')}
                accessibilityRole="button"
                style={styles.toPayHead}
              >
                <View style={styles.toPayIcon}>
                  <HandCoins size={18} color={SocialColors.danger} strokeWidth={2} />
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={styles.toPayTitle}>
                    {inbox.pendingCount === 1 ? '1 request to pay' : `${inbox.pendingCount} requests to pay`}
                  </Text>
                  <Text style={styles.toPaySub}>{formatNaira(inbox.toPayKobo)} waiting on you</Text>
                </View>
                <ChevronRight size={20} color={SocialColors.muted} />
              </Pressable>
              {inbox.toPay.slice(0, 2).map((req) => (
                <RequestRow key={req.id} req={req} onPress={() => router.push(`/social/requests/${req.id}`)} />
              ))}
            </View>
          ) : null}

          {/* Activity */}
          <SectionHeader title="Recent activity" actionLabel="See all" onAction={() => router.push('/social/activity')} style={styles.sectionHeader} />
          {(activity.data?.length ?? 0) === 0 ? (
            <StateView kind="empty" compact title="No activity yet" message="Your sends, requests, splits and pools appear here." icon="Send" />
          ) : (
            <View style={styles.card}>
              {activity.data!.slice(0, 6).map((a) => (
                <ActivityRow key={a.id} item={a} onPress={() => router.push('/social/activity')} />
              ))}
            </View>
          )}

          <View style={{ height: Spacing.xxl }} />
          </ScrollView>
        )}
      </View>

      {/* Bottom Navigation */}
      <View style={styles.bottomNav}>
        <NavButton icon={Send} label="Send" active={activeNav === 'send'} onPress={() => router.push('/social/send')} />
        {/* The nav item is the inbox — everything asked of you and everything
            you asked for. Creating a new request stays on the quick action. */}
        <NavButton icon={HandCoins} label="Requests" active={activeNav === 'request'} onPress={() => router.push('/social/requests')} />
        <NavButton icon={Split} label="Split" active={activeNav === 'split'} onPress={() => router.push('/social/split/create')} />
        <NavButton icon={Users} label="Pool" active={activeNav === 'pool'} onPress={() => router.push('/social/pool/create')} />
        <NavButton icon={History} label="Activity" active={activeNav === 'activity'} onPress={() => router.push('/social/activity')} />
      </View>
    </SafeAreaView>
  );
}

function NavButton({ icon: Icon, label, active, onPress }: { icon: typeof Send; label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.navButton, active && styles.navButtonActive]}>
      <Icon size={20} color={active ? SocialColors.brand : SocialColors.muted} strokeWidth={2} />
      <Text style={[styles.navLabel, active && styles.navLabelActive]}>{label}</Text>
    </Pressable>
  );
}

function QuickAction({ icon: Icon, label, onPress }: { icon: typeof Send; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.action, pressed && { opacity: 0.8 }]}>
      <View style={styles.actionIcon}><Icon size={20} color={SocialColors.brand} strokeWidth={2} /></View>
      <Text style={styles.actionLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  heroBanner: { width: '100%', height: 240, borderRadius: Radius.lg, marginBottom: Spacing.md },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.sm, gap: Spacing.sm },
  iconBtn: { width: 40, height: 40, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.surfaceContainerLow },
  headerTitleWrap: { flex: 1 },
  eyebrow: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  headerTitle: { ...Typography.headlineMd, color: Colors.onSurface },
  scroll: { paddingHorizontal: Spacing.containerMargin, gap: Spacing.md, paddingTop: Spacing.sm },
  idCard: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, backgroundColor: SocialColors.surface, borderRadius: Radius.lg, padding: Spacing.cardPadding, ...shadow1 },
  idName: { ...Typography.titleMd, color: Colors.onSurface },
  idHandle: { ...Typography.bodyMd, color: SocialColors.accent },
  noticeCard: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, backgroundColor: SocialColors.warnBg, borderRadius: Radius.md, padding: Spacing.md },
  noticeText: { ...Typography.bodySm, color: SocialColors.warnText, flex: 1 },
  noticeAction: { ...Typography.labelMd, color: SocialColors.warnText },
  actionsRow: { flexDirection: 'row', gap: Spacing.sm },
  toPayCard: { backgroundColor: SocialColors.surface, borderRadius: Radius.lg, paddingHorizontal: Spacing.cardPadding, paddingVertical: Spacing.sm, gap: Spacing.xs, ...shadow1, borderWidth: 1, borderColor: SocialColors.warnBg },
  toPayHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xs },
  toPayIcon: { width: 36, height: 36, borderRadius: Radius.full, backgroundColor: SocialColors.warnBg, alignItems: 'center', justifyContent: 'center' },
  toPayTitle: { ...Typography.labelLg, color: Colors.onSurface },
  toPaySub: { ...Typography.bodySm, color: SocialColors.muted },
  action: { flex: 1, alignItems: 'center', gap: 6, backgroundColor: SocialColors.surface, borderRadius: Radius.lg, paddingVertical: Spacing.md, ...shadow1 },
  actionIcon: { width: 44, height: 44, borderRadius: Radius.md, backgroundColor: SocialColors.surfaceAlt, alignItems: 'center', justifyContent: 'center' },
  actionLabel: { ...Typography.labelSm, color: SocialColors.text },
  sectionHeader: { paddingHorizontal: 0, marginTop: Spacing.sm },
  card: { backgroundColor: SocialColors.surface, borderRadius: Radius.lg, paddingHorizontal: Spacing.cardPadding, paddingVertical: Spacing.xs, ...shadow1 },
  bottomNav: { flexDirection: 'row', backgroundColor: SocialColors.surface, borderTopWidth: 1, borderTopColor: SocialColors.border, paddingHorizontal: Spacing.xs, paddingVertical: Spacing.sm },
  navButton: { flex: 1, alignItems: 'center', gap: 4, paddingVertical: Spacing.sm },
  navButtonActive: { opacity: 1 },
  navLabel: { ...Typography.labelSm, color: SocialColors.muted },
  navLabelActive: { color: SocialColors.brand },
});
