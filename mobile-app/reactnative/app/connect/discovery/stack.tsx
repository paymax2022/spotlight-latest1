import CalendarDays from 'lucide-react-native/icons/calendar-days';
import Heart from 'lucide-react-native/icons/heart';
import MapPin from 'lucide-react-native/icons/map-pin';
import Radio from 'lucide-react-native/icons/radio';
import RotateCcw from 'lucide-react-native/icons/rotate-ccw';
import SlidersHorizontal from 'lucide-react-native/icons/sliders-horizontal';
import Sparkles from 'lucide-react-native/icons/sparkles';
import Star from 'lucide-react-native/icons/star';
import UserRound from 'lucide-react-native/icons/user-round';
import Users from 'lucide-react-native/icons/users';
import X from 'lucide-react-native/icons/x';
import Zap from 'lucide-react-native/icons/zap';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Image, Pressable, StyleSheet, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import SegmentedControl from '@/components/SegmentedControl';
import { ConnectColors } from '@/features/connect/constants/connect.constants';
import { useDiscoveryStack, useSwipe } from '@/features/connect/discovery/hooks';
import { ProfileRequiredError } from '@/features/connect/discovery/api';
import DiscoveryVerifiedBadges from '@/features/connect/components/discovery-VerifiedBadges';
import type {
  DiscoveryFilters,
  DiscoveryMode,
  SwipeAction,
} from '@/features/connect/discovery/types';

const MODE_OPTIONS: { value: DiscoveryMode; label: string }[] = [
  { value: 'date', label: 'Date' },
  { value: 'network', label: 'Network' },
  { value: 'discover', label: 'Discover' },
];

const DEFAULT_FILTERS: DiscoveryFilters = {
  mode: 'date',
  minAge: 18,
  maxAge: 60,
  maxDistanceKm: 50,
  verifiedOnly: false,
  interests: [],
};

// Explore shortcuts surfaced above the deck so Discover is a hub, not just a
// one-card-at-a-time stack. Every target is an already-built Connect screen.
type ShortcutIcon = React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;
const EXPLORE_SHORTCUTS: { key: string; label: string; icon: ShortcutIcon; route: string }[] = [
  { key: 'picks', label: 'Daily picks', icon: Sparkles, route: '/connect/discovery/daily-picks' },
  { key: 'likes', label: 'Likes you', icon: Heart, route: '/connect/discovery/likes-you' },
  { key: 'nearby', label: 'Nearby', icon: MapPin, route: '/connect/discovery/map-nearby' },
  { key: 'live', label: 'Live', icon: Radio, route: '/connect/live' },
  { key: 'communities', label: 'Communities', icon: Users, route: '/connect/networking/communities' },
  { key: 'events', label: 'Events', icon: CalendarDays, route: '/connect/networking/events' },
];

function ExploreShortcuts() {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.shortcutsRow}
      style={styles.shortcutsWrap}
    >
      {EXPLORE_SHORTCUTS.map(({ key, label, icon: Icon, route }) => (
        <Pressable
          key={key}
          accessibilityRole="button"
          accessibilityLabel={label}
          onPress={() => router.push(route as never)}
          style={({ pressed }) => [styles.shortcut, pressed && styles.shortcutPressed]}
        >
          <View style={styles.shortcutIcon}>
            <Icon size={20} color={ConnectColors.brand} strokeWidth={2} />
          </View>
          <Text style={styles.shortcutLabel} numberOfLines={1}>
            {label}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

/**
 * Discovery card stack (PRD §10.2 DC-01). Date-mode swipe surface.
 * SAFETY §4: a swipe never opens a thread — only a mutual match (result.matched)
 * unlocks the match modal → messaging.
 */
export default function DiscoveryStackScreen() {
  const [mode, setMode] = useState<DiscoveryMode>('date');
  const [index, setIndex] = useState(0);
  // The deck follows the selected persona. Deriving filters from `mode` makes the
  // query re-run when the toggle changes and restarts the deck — this is what fixes
  // the previously-dead Network / Discover tabs (they never updated the filters).
  const filters = useMemo<DiscoveryFilters>(() => ({ ...DEFAULT_FILTERS, mode }), [mode]);
  const onModeChange = (m: DiscoveryMode) => {
    setMode(m);
    setIndex(0);
  };

  const stackQuery = useDiscoveryStack(filters);
  const swipe = useSwipe();

  const profiles = stackQuery.data ?? [];
  const current = profiles[index];

  // The ScrollView is one long-lived instance reused across every card in the
  // deck — advancing to the next profile only swaps `current`, it doesn't
  // remount. Without this, whatever scroll offset was left on the previous
  // profile carries straight over: swipe past someone you'd scrolled down on,
  // and the next profile silently opens mid-scroll instead of from the top.
  const scrollRef = useRef<ScrollView>(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [current?.id]);

  const headerRight = useMemo(
    () => (
      <View style={styles.headerActions}>
        <Pressable
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Your profile"
          onPress={() => router.push('/connect/profile/view')}
        >
          <UserRound size={22} color={Colors.onSurface} strokeWidth={2} />
        </Pressable>
        <Pressable
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Likes you"
          onPress={() => router.push('/connect/discovery/likes-you')}
        >
          <Heart size={22} color={ConnectColors.brand} strokeWidth={2} />
        </Pressable>
        <Pressable
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Filters"
          onPress={() => router.push('/connect/discovery/filters')}
        >
          <SlidersHorizontal size={22} color={Colors.onSurface} strokeWidth={2} />
        </Pressable>
      </View>
    ),
    [],
  );

  function advance() {
    setIndex((i) => i + 1);
  }

  function onAction(action: SwipeAction) {
    if (!current) return;
    const profileId = current.id;
    const name = current.displayName;
    swipe.mutate(
      { profileId, action },
      {
        onSuccess: (result) => {
          if (result.matched) {
            router.push({
              pathname: '/connect/discovery/match-modal',
              params: {
                matchId: result.matchId ?? '',
                threadId: result.threadId ?? '',
                profileId,
                name,
              },
            });
          }
          advance();
        },
        onError: () => {
          // fail-soft: advance so the deck never wedges; backend owns the truth.
          advance();
        },
      },
    );
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: Colors.background }} edges={['top']}>
      <ScreenHeader title="Discover" showBack={false} rightSlot={headerRight} />

      <ExploreShortcuts />

      <View style={styles.modeWrap}>
        <SegmentedControl options={MODE_OPTIONS} value={mode} onChange={onModeChange} />
      </View>

      {stackQuery.isLoading ? (
        <StateView kind="loading" message="Finding people near you…" />
      ) : stackQuery.error instanceof ProfileRequiredError ? (
        <StateView
          kind="empty"
          title="Set up your Connect profile"
          message="Create your profile to start discovering people. It only takes a minute."
          icon="Sparkles"
          actionLabel="Get started"
          onAction={() => router.push('/connect/onboarding/welcome')}
        />
      ) : stackQuery.isError ? (
        <StateView
          kind="error"
          title="Couldn't load profiles"
          message="Something went wrong while finding people."
          icon="CloudOff"
          actionLabel="Retry"
          onAction={() => stackQuery.refetch()}
        />
      ) : !current ? (
        <StateView
          kind="empty"
          title="You're all caught up"
          message="No more profiles right now. Check your daily picks or widen your filters."
          icon="Sparkles"
          actionLabel="View daily picks"
          onAction={() => router.push('/connect/discovery/daily-picks')}
        />
      ) : (
        <View style={styles.body}>
          <ScrollView ref={scrollRef} contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`View ${current.displayName}'s profile`}
              onPress={() =>
                router.push({
                  pathname: '/connect/discovery/profile-detail',
                  params: { id: current.id },
                })
              }
              style={styles.card}
            >
              {current.photos?.[0] ? (
                <Image source={{ uri: current.photos[0] }} style={styles.photo} resizeMode="cover" />
              ) : (
                <View style={styles.photo} />
              )}
              <View style={styles.cardBody}>
                <Text style={styles.name}>
                  {current.displayName}
                  {current.age ? `, ${current.age}` : ''}
                </Text>
                {current.headline ? <Text style={styles.headline}>{current.headline}</Text> : null}
                {current.distanceLabel && mode !== 'network' ? (
                  <View style={styles.distanceRow}>
                    <MapPin size={14} color={ConnectColors.muted} strokeWidth={2} />
                    <Text style={styles.distance}>{current.distanceLabel}</Text>
                  </View>
                ) : null}
                {mode === 'network' && (current.occupation || current.mutualConnections) ? (
                  <View style={styles.networkRow}>
                    {current.occupation ? (
                      <Text style={styles.networkMeta}>
                        {[current.occupation, current.company].filter(Boolean).join(' · ')}
                      </Text>
                    ) : null}
                    {current.mutualConnections ? (
                      <View style={styles.mutualRow}>
                        <Users size={14} color={ConnectColors.brand} strokeWidth={2} />
                        <Text style={styles.mutual}>
                          {current.mutualConnections} mutual connection
                          {current.mutualConnections === 1 ? '' : 's'}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}
                <DiscoveryVerifiedBadges flags={current.verified ?? []} size="sm" />
                {current.prompts?.[0] ? (
                  <View style={styles.promptCard}>
                    <Text style={styles.promptLabel}>{current.prompts[0].prompt}</Text>
                    <Text style={styles.promptAnswer}>{current.prompts[0].answer}</Text>
                  </View>
                ) : null}
              </View>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              onPress={() => router.push('/connect/discovery/daily-picks')}
              style={styles.dailyPicksBtn}
            >
              <Sparkles size={16} color={ConnectColors.brand} strokeWidth={2} />
              <Text style={styles.dailyPicksText}>See today's daily picks</Text>
            </Pressable>
          </ScrollView>

          <View style={styles.actionBar}>
            <ActionButton
              label="Rewind"
              onPress={() => router.push('/connect/discovery/rewind')}
              icon={<RotateCcw size={22} color={Colors.gold} strokeWidth={2.2} />}
              size="sm"
            />
            <ActionButton
              label="Pass"
              onPress={() => onAction('pass')}
              icon={<X size={26} color={Colors.error} strokeWidth={2.4} />}
              disabled={swipe.isPending}
            />
            <ActionButton
              label="Super like"
              onPress={() => onAction('super')}
              icon={<Star size={22} color={Colors.secondary} strokeWidth={2.2} />}
              size="sm"
              disabled={swipe.isPending}
            />
            <ActionButton
              label="Like"
              onPress={() => onAction('like')}
              icon={<Heart size={26} color={ConnectColors.brand} strokeWidth={2.4} />}
              disabled={swipe.isPending}
            />
            <ActionButton
              label="Boost"
              onPress={() => router.push('/connect/discovery/boost')}
              icon={<Zap size={22} color={Colors.gold} strokeWidth={2.2} />}
              size="sm"
            />
          </View>
        </View>
      )}
    </SafeAreaView>
  );
}

function ActionButton({
  label,
  onPress,
  icon,
  size = 'md',
  disabled,
}: {
  label: string;
  onPress: () => void;
  icon: React.ReactNode;
  size?: 'sm' | 'md';
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.circle,
        size === 'sm' && styles.circleSm,
        pressed && styles.circlePressed,
        disabled && styles.circleDisabled,
      ]}
    >
      {icon}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  shortcutsWrap: { flexGrow: 0, paddingTop: Spacing.xs },
  shortcutsRow: { paddingHorizontal: Spacing.containerMargin, gap: Spacing.md, paddingBottom: Spacing.xs },
  shortcut: { alignItems: 'center', width: 64, gap: 4 },
  shortcutPressed: { opacity: 0.7 },
  shortcutIcon: {
    width: 52,
    height: 52,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.iconBgPurple,
  },
  shortcutLabel: { ...Typography.caption, color: Colors.onSurfaceVariant, textAlign: 'center' },
  modeWrap: { paddingBottom: Spacing.sm },
  body: { flex: 1 },
  scroll: { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.md },
  card: {
    backgroundColor: Colors.surfaceContainerLowest,
    borderRadius: Radius.xl,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
  },
  photo: { width: '100%', height: 420, backgroundColor: Colors.surfaceContainerHigh },
  cardBody: { padding: Spacing.md, gap: Spacing.sm },
  name: { ...Typography.headlineMd, color: Colors.onSurface },
  headline: { ...Typography.bodyMd, color: ConnectColors.muted },
  distanceRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  distance: { ...Typography.labelSm, color: ConnectColors.muted },
  networkRow: { gap: 4 },
  networkMeta: { ...Typography.bodyMd, color: Colors.onSurface },
  mutualRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  mutual: { ...Typography.labelSm, color: ConnectColors.brand },
  promptCard: {
    backgroundColor: Colors.surfaceContainerLow,
    borderRadius: Radius.lg,
    padding: Spacing.md,
    gap: 4,
    marginTop: Spacing.xs,
  },
  promptLabel: { ...Typography.labelSm, color: ConnectColors.brand },
  promptAnswer: { ...Typography.bodyMd, color: Colors.onSurface },
  dailyPicksBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    marginTop: Spacing.md,
    paddingVertical: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.iconBgPurple,
  },
  dailyPicksText: { ...Typography.labelMd, color: ConnectColors.brand },
  actionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: Spacing.containerMargin,
    paddingVertical: Spacing.md,
    borderTopWidth: 1,
    borderTopColor: Colors.outlineVariant,
    backgroundColor: Colors.background,
  },
  circle: {
    width: 64,
    height: 64,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    ...({ shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.08, shadowRadius: 6, elevation: 2 }),
  },
  circleSm: { width: 48, height: 48 },
  circlePressed: { opacity: 0.8 },
  circleDisabled: { opacity: 0.5 },
});
