// A NATIVE screen: the learner's sequential topic path.
//
// Every state on this screen comes from the server (deriveTopicState against the
// mastery ledger, publication gates, holds and the approved question pool). The
// app does not infer that a topic is unlocked from local progress — a locked row
// carries the server's own blocker copy so the learner knows exactly what is
// outstanding. Mastery is exact integer arithmetic on the server: a topic opens
// its successor only at >= 85%, and a hold keeps a passed topic short of MASTERED.

import AlertTriangle from 'lucide-react-native/icons/triangle-exclamation-point';
import BookOpen from 'lucide-react-native/icons/book-open';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import Lock from 'lucide-react-native/icons/lock';
import React from 'react';
import {
  View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useQuery } from '@tanstack/react-query';
import { AcademyColors, Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { getTopicPath, FILM_ACADEMY_PATH_KEY } from '@/features/filmAcademy/api';
import { useMasteryEvents } from '@/features/filmAcademy/useMasteryEvents';
import { topicStateColor, topicStateLabel } from '@/features/filmAcademy/topicState';
import { Button, Chip, EmptyState, Notice, ProgressMeter, Tile } from '@/features/filmAcademy/components';
import type { FilmTopicPathCourse, FilmTopicPathItem } from '@/features/filmAcademy/types';
import { HomeMenuButton } from '@/components/HomeMenu';

function TopicRow({ topic }: { topic: FilmTopicPathItem }) {
  const color = topicStateColor(topic.state);
  const locked = topic.state === 'LOCKED';
  return (
    <Pressable
      onPress={() => router.push(`/film-academy/topic/${topic.topicId}` as never)}
      accessibilityRole="button"
      accessibilityLabel={`${topic.title}, ${topicStateLabel(topic.state)}${
        topic.blockerMessage ? `. ${topic.blockerMessage}` : ''
      }`}
      style={styles.topicRow}
    >
      {/* The well is the kit's neutral lavender; the glyph inside keeps its
          server-mapped state colour, so the row still reads at a glance. */}
      <Tile
        icon={
          topic.state === 'MASTERED' ? (
            <CircleCheck size={16} color={color} />
          ) : locked ? (
            <Lock size={15} color={color} />
          ) : topic.state === 'REMEDIATION_REQUIRED' ? (
            <AlertTriangle size={15} color={color} />
          ) : (
            <BookOpen size={15} color={color} />
          )
        }
        size={36}
      />

      <View style={styles.topicBody}>
        <Text style={[styles.topicTitle, locked && styles.topicTitleLocked]} numberOfLines={2}>
          {topic.title}
        </Text>
        <View style={styles.topicMetaRow}>
          <Text style={[styles.stateLabel, { color }]}>{topicStateLabel(topic.state)}</Text>
          <Text style={styles.topicMeta}>
            · {topic.approvedQuestionCount}/{Math.max(20, topic.drawCount)} questions approved
          </Text>
        </View>
        {topic.pilot ? <Chip label="Pilot · not yet reviewed" /> : null}
        {!!topic.blockerMessage && (
          <Text style={styles.blocker} numberOfLines={2}>{topic.blockerMessage}</Text>
        )}
        {topic.openHolds.length > 0 && (
          <Text style={styles.hold} numberOfLines={2}>
            Hold: {topic.openHolds[0].reason}
          </Text>
        )}
      </View>

      {topic.bestScore !== null && (
        <Text style={[styles.score, { color }]}>{Math.round(topic.bestScore)}%</Text>
      )}
      <ChevronRight size={16} color={AcademyColors.muted} />
    </Pressable>
  );
}

function CourseCard({ course }: { course: FilmTopicPathCourse }) {
  const mastered = course.topics.filter((t) => t.state === 'MASTERED').length;
  return (
    <View style={styles.card}>
      <Text style={styles.stageLabel}>{course.stageLabel}</Text>
      <Text style={styles.courseTitle}>{course.title}</Text>
      <Text style={styles.courseMeta}>
        {mastered} of {course.topics.length} topics mastered
      </Text>
      <View style={styles.topicList}>
        {course.topics.map((topic) => <TopicRow key={topic.topicId} topic={topic} />)}
      </View>
    </View>
  );
}

export default function FilmAcademyPathScreen() {
  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: FILM_ACADEMY_PATH_KEY,
    queryFn: getTopicPath,
  });

  useMasteryEvents(!isLoading && !error, data?.eventsCursor ?? 0);

  const summary = data?.summary;
  const pct = summary?.percentMastered ?? 0;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack('/film-academy')} hitSlop={12} style={styles.back}>
          <ChevronLeft size={24} color={AcademyColors.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>Topic path</Text>
        <HomeMenuButton />
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={AcademyColors.primary} />
        }
      >
        {isLoading && (
          <View style={styles.state}>
            <ActivityIndicator color={AcademyColors.primary} />
            <Text style={styles.stateText}>Loading your topic path…</Text>
          </View>
        )}

        {!!error && !isLoading && (
          <View style={styles.state}>
            <Text style={styles.stateText}>
              The topic path is not available right now. Your academy may still be
              reviewing the curriculum.
            </Text>
            <Button title="Try again" variant="ghost" onPress={() => refetch()} />
          </View>
        )}

        {!isLoading && !error && !!summary && (
          <View style={styles.summaryCard}>
            <Text style={styles.summaryPct}>{Math.round(pct)}%</Text>
            <Text style={styles.summaryMeta}>
              {summary.masteredTopics} of {summary.totalTopics} topics mastered
            </Text>
            {/* Fed the server's own percent (0–100), not a locally re-derived
                mastered/total ratio — the bar shows what the server scored. */}
            <ProgressMeter value={pct} max={100} />
            <View style={styles.summaryRow}>
              <View style={styles.summaryItem}>
                <Text style={styles.summaryValue}>{summary.publishedTopics}</Text>
                <Text style={styles.summaryLabel}>published</Text>
              </View>
              <View style={styles.summaryItem}>
                <Text style={styles.summaryValue}>{summary.inProgressTopics}</Text>
                <Text style={styles.summaryLabel}>in progress</Text>
              </View>
              <View style={styles.summaryItem}>
                <Text style={[styles.summaryValue, summary.remediationTopics > 0 && { color: Colors.error }]}>
                  {summary.remediationTopics}
                </Text>
                <Text style={styles.summaryLabel}>to retake</Text>
              </View>
            </View>
            <Notice tone="info" text="Each topic must be passed at 85% or higher before the next one opens." />
          </View>
        )}

        {!isLoading && !error && data?.courses.length === 0 && (
          <EmptyState
            title="No topics yet"
            body="No topics have been imported yet. Your academy will open the path once the curriculum has been reviewed and published."
          />
        )}

        {!isLoading && !error && data?.courses.map((course) => (
          <CourseCard key={course.courseId} course={course} />
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

// Signature Studio kit pass: white cards on cloud, lavender rules, ink/muted
// text. State colours stay server-mapped (topicStateColor) — this screen renders
// them, it does not judge them. Meta text moved to ≥14px semibold so the muted
// tint sits inside the D4 body rules; the pilot pill became the kit Chip.
const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: AcademyColors.cloud },
  header:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                 paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.sm },
  back:        { width: 32, height: 32, justifyContent: 'center' },
  headerTitle: { ...Typography.headlineMd, color: AcademyColors.ink },
  scroll:      { padding: Spacing.containerMargin, paddingBottom: Spacing.xl * 2, gap: Spacing.md },

  state:       { alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xl },
  stateText:   { ...Typography.bodyMd, color: AcademyColors.muted, textAlign: 'center' },

  // '#FFFFFF' card surface on cloud — the kit's own card colour (CohortCard).
  summaryCard: { backgroundColor: '#FFFFFF', borderRadius: Radius.lg, padding: Spacing.lg,
                 gap: Spacing.xs },
  summaryPct:  { ...Typography.headlineLg, color: AcademyColors.ink },
  summaryMeta: { ...Typography.bodySm, color: AcademyColors.muted },
  summaryRow:  { flexDirection: 'row', marginTop: Spacing.md, gap: Spacing.lg },
  summaryItem: { flex: 1, gap: 2 },
  summaryValue:{ ...Typography.titleMd, color: AcademyColors.ink },
  summaryLabel:{ ...Typography.labelMd, color: AcademyColors.muted },

  card:        { backgroundColor: '#FFFFFF', borderRadius: Radius.lg, padding: Spacing.lg,
                 gap: 2 },
  stageLabel:  { ...Typography.labelSm, color: AcademyColors.ink, textTransform: 'uppercase',
                 letterSpacing: 0.5 },
  courseTitle: { ...Typography.titleMd, color: AcademyColors.ink },
  courseMeta:  { ...Typography.labelMd, color: AcademyColors.muted, marginBottom: Spacing.sm },
  topicList:   { gap: 0 },

  topicRow:    { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, minHeight: 44,
                 paddingVertical: Spacing.md, borderTopWidth: 1, borderTopColor: AcademyColors.lavender },
  topicBody:   { flex: 1, gap: 4 },
  topicTitle:  { ...Typography.bodyMd, color: AcademyColors.ink },
  topicTitleLocked: { color: AcademyColors.muted },
  topicMetaRow:{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 },
  stateLabel:  { ...Typography.labelMd },
  topicMeta:   { ...Typography.labelMd, color: AcademyColors.muted },
  blocker:     { ...Typography.bodySm, color: AcademyColors.ink },
  hold:        { ...Typography.bodySm, color: Colors.error },
  score:       { ...Typography.labelLg, fontWeight: '700' },
});
