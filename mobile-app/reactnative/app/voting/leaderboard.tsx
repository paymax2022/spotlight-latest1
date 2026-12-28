import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import EyeOff from 'lucide-react-native/icons/eye-off';
import Trophy from 'lucide-react-native/icons/trophy';
import React, { useMemo } from 'react';
import {
  View, Text, FlatList, StyleSheet, Pressable, RefreshControl, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import { useLeaderboardState } from '@/features/voting/hooks/useLeaderboard';
import { useContests } from '@/features/voting/hooks/useContests';
import { useVotingRealtime } from '@/features/voting/hooks/useVotingRealtime';
import { useContestDetails } from '@/features/voting/hooks/useContestDetails';
import { pickFeaturedContest } from '@/features/voting/utils/featuredContest';
import { resolveLeaderboardView } from '@/features/voting/utils/leaderboardView';
import { getVotingWindow } from '@/features/voting/utils/votingWindow';
import TopThreePodium from '@/features/voting/components/TopThreePodium';
import LeaderboardRow from '@/features/voting/components/LeaderboardRow';
import ContestStatusBadge from '@/features/voting/components/ContestStatusBadge';
import CountdownTimer from '@/features/voting/components/CountdownTimer';
import { HomeMenuButton } from '@/components/HomeMenu';
import type { ContestStatus } from '@/features/voting/types/voting.types';

export default function LeaderboardScreen() {
  const { contestId } = useLocalSearchParams<{ contestId: string }>();

  // The Leaderboard TAB links here with no `?contestId=` (src/constants/moduleTabs.ts),
  // so this screen has to work out which campaign it is showing. It used to read only
  // the param: with none, both queries are `enabled: false`, and a disabled query
  // reports `isLoading: false` under @tanstack/react-query v5 — so the screen skipped
  // its spinner, got an empty list, and printed its one unconditional "nothing has
  // begun" message over a module that had campaigns running. Same endpoint, same rule
  // the voting home uses (utils/featuredContest.ts), so the tab cannot contradict home.
  const contestsQuery = useContests();
  const featured = useMemo(
    () => pickFeaturedContest(contestsQuery.data ?? []),
    [contestsQuery.data],
  );
  const activeId = contestId || featured?.id || '';

  const { data: contest, isLoading: detailsLoading } = useContestDetails(activeId);
  const {
    data: lbState, isLoading, isError: boardError, refetch, isRefetching,
  } = useLeaderboardState(activeId);
  // Live: a vote cast anywhere re-ranks this board without a pull-to-refresh.
  useVotingRealtime(activeId || undefined);

  // Admin can hide the leaderboard for the contest or its active phase.
  const hidden = lbState?.hidden === true || contest?.showLeaderboard === false;
  const hiddenReason =
    lbState?.reason ??
    (contest?.activePhaseLabel
      ? `The leaderboard is hidden during ${contest.activePhaseLabel}.`
      : 'The organiser has hidden the leaderboard for this contest.');

  const leaderboard = hidden ? [] : (lbState?.entries ?? []);
  const topThree = leaderboard.filter((e) => e.rank <= 3);
  const restList = leaderboard.filter((e) => e.rank > 3);

  // "Started" is the voting window, not the status column: votingWindow.ts mirrors the
  // server gate (backend `votingOpen`), and nothing flips connect_contests.status when a
  // deadline passes. One gate feeds the badge, the countdown and the empty-state copy, so
  // the header can't say Live while the body says closed.
  const gate = contest ? getVotingWindow(contest) : null;
  const badgeStatus: ContestStatus | null = contest
    ? (gate?.reason === 'ended' ? 'CLOSED' : contest.status)
    : null;
  const view = resolveLeaderboardView({
    contest,
    count: leaderboard.length,
    resolving:
      contestsQuery.isLoading ||
      (!activeId && !contestsQuery.isFetched) ||
      // Either read for a known campaign can still be in flight; the board arriving
      // before the contest does must not read as "there are no contests".
      (!!activeId && (isLoading || detailsLoading)),
    // A failed contest list only matters when it left the screen with nothing to name;
    // a deep link that DID name a campaign still has its own board result.
    failed: (!activeId && contestsQuery.isError) || (!!activeId && boardError),
  });

  // Shown whenever the tab chose the campaign itself, including the hidden case: a
  // hidden board for one campaign should not dead-end the screen, since the list
  // payload carries no leaderboard-visibility flag (only the per-contest board
  // response does), so the rule cannot skip a hidden campaign before asking it.
  const browseAction = !contestId ? (
    <Pressable
      onPress={() => router.push('/voting/contests')}
      style={styles.emptyAction}
      accessibilityRole="button"
      accessibilityLabel="Browse all contests"
    >
      <Text style={styles.emptyActionLabel}>Browse all contests</Text>
    </Pressable>
  ) : null;

  // Only for a board with NO entries at all. FlatList draws ListHeaderComponent even
  // when its data is empty, and `data` here is the tail beyond the podium — so a
  // contest with one to three ranked contestants used to show the Top 3 AND "No
  // rankings yet" on the same screen — one of the two ways the reported symptom
  // appeared (the other is the missing `?contestId=` above).
  const emptyState = (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>{view.title}</Text>
      <Text style={styles.emptySub}>{view.subtitle}</Text>
      {view.kind !== 'loading' && browseAction}
    </View>
  );

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      {/* Header */}
      <View style={styles.header}>
        <Pressable
          onPress={() => goBack('/voting')}
          style={styles.backBtn}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={22} color={Colors.onSurface} strokeWidth={2} />
        </Pressable>
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Leaderboard</Text>
          {contest && (
            <Pressable
              onPress={() => router.push(`/voting/contest-details?contestId=${activeId}`)}
              accessibilityRole="button"
              accessibilityLabel={`Open ${contest.title}`}
            >
              <Text style={styles.subtitle} numberOfLines={1}>
                {contestId ? contest.title : `Now showing · ${contest.title}`}
              </Text>
            </Pressable>
          )}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          {badgeStatus && <ContestStatusBadge status={badgeStatus} size="sm" />}
          <HomeMenuButton />
        </View>
      </View>

      {/* Countdown */}
      {gate?.open && contest?.endsAt && (
        <View style={styles.countdownRow}>
          <Text style={styles.countdownLabel}>Voting closes in</Text>
          <CountdownTimer endsAt={contest.endsAt} color={Colors.primary} />
        </View>
      )}

      {view.kind === 'loading' ? (
        <View style={styles.loader}><ActivityIndicator size="large" color={Colors.primary} /></View>
      ) : hidden ? (
        <View style={styles.empty}>
          <EyeOff size={40} color={Colors.onSurfaceVariant} strokeWidth={1.5} />
          <Text style={styles.emptyTitle}>Leaderboard hidden</Text>
          <Text style={styles.emptySub}>{hiddenReason}</Text>
          {browseAction}
        </View>
      ) : (
        <FlatList
          data={restList}
          keyExtractor={(e) => e.contestant.id}
          refreshControl={
            // Both reads: when no contest has been resolved there is no board query to
            // refresh, and the empty state's "pull down to refresh" promise is about the
            // contest list.
            <RefreshControl
              refreshing={isRefetching || contestsQuery.isRefetching}
              onRefresh={() => { void contestsQuery.refetch(); void refetch(); }}
              tintColor={Colors.primary}
            />
          }
          ListHeaderComponent={
            <>
              {topThree.length > 0 && (
                <View style={[styles.podiumCard, shadow1]}>
                  <View style={styles.podiumHeader}>
                    <Trophy size={16} color='#F59E0B' strokeWidth={2} />
                    <Text style={styles.podiumTitle}>Top 3</Text>
                  </View>
                  <TopThreePodium entries={topThree} />
                </View>
              )}
              {restList.length > 0 && (
                <Text style={styles.restLabel}>Full Rankings</Text>
              )}
            </>
          }
          renderItem={({ item, index }) => (
            <View style={styles.rowWrap}>
              <LeaderboardRow
                entry={item}
                onPress={() => router.push(`/voting/contestant-profile?contestantId=${item.contestant.id}&contestId=${activeId}`)}
                onVote={() => router.push(`/voting/contestant-profile?contestantId=${item.contestant.id}&contestId=${activeId}`)}
              />
              {index < restList.length - 1 && <View style={styles.divider} />}
            </View>
          )}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
          ListEmptyComponent={leaderboard.length === 0 ? emptyState : null}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:      { flex: 1, backgroundColor: Colors.background },
  header:    { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.md, gap: Spacing.sm },
  backBtn:   { width: 40, height: 40, borderRadius: Radius.full, backgroundColor: Colors.surfaceContainerLow, alignItems: 'center', justifyContent: 'center' },
  titleBlock: { flex: 1 },
  title:     { ...Typography.titleLg, color: Colors.onSurface },
  subtitle:  { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  countdownRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.containerMargin, marginBottom: Spacing.sm },
  countdownLabel: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  loader:    { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list:      { padding: Spacing.containerMargin, paddingBottom: 100, gap: 0 },
  podiumCard: { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.xl, padding: Spacing.lg, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, marginBottom: Spacing.md },
  podiumHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginBottom: Spacing.md },
  podiumTitle: { ...Typography.titleMd, color: Colors.onSurface },
  restLabel: { ...Typography.labelMd, color: Colors.onSurface, marginBottom: Spacing.sm },
  rowWrap:   { backgroundColor: Colors.surfaceContainerLowest, borderRadius: 0 },
  divider:   { height: 1, backgroundColor: Colors.surfaceContainerHigh, marginHorizontal: Spacing.md },
  empty:     { paddingVertical: Spacing.xxl, alignItems: 'center', gap: Spacing.sm },
  emptyTitle: { ...Typography.titleMd, color: Colors.onSurface },
  emptySub:   { ...Typography.bodyMd, color: Colors.onSurfaceVariant, textAlign: 'center' },
  emptyAction: {
    marginTop: Spacing.xs, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm,
    borderRadius: Radius.full, backgroundColor: Colors.surfaceContainerLowest,
    borderWidth: 1, borderColor: Colors.primary,
  },
  emptyActionLabel: { ...Typography.labelMd, color: Colors.primary },
});
