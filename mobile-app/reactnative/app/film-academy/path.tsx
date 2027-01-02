// A NATIVE screen: the learner's sequential topic path.
//
// Every state on this screen comes from the server (deriveTopicState against the
// mastery ledger, publication gates, holds and the approved question pool). The
// app does not infer that a topic is unlocked from local progress — a locked row
// carries the server's own blocker copy so the learner knows exactly what is
// outstanding. Mastery is exact integer arithmetic on the server: a topic opens
// its successor only at >= 85%, and a hold keeps a passed topic short of MASTERED.
//
// DESIGN: the prototype's `classroom` page (App.js:71) is the shape here — a page
// title with one muted line, the progress meter with its caption above the
// module list, then the work itself as a `moduleList` of `module` rows: 32px
// state tile, `itemTitle`, muted detail line, chevron, and the violet tint on the
// row the learner is actually standing on.

import React from 'react';
import {
  View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useQuery } from '@tanstack/react-query';
import { getTopicPath, FILM_ACADEMY_PATH_KEY } from '@/features/filmAcademy/api';
import { useMasteryEvents } from '@/features/filmAcademy/useMasteryEvents';
import { topicStateColor, topicStateLabel } from '@/features/filmAcademy/topicState';
import {
  Button, Chip, EmptyState, Notice, ProgressMeter, RowItem, Spacer, StudioHeader, Tile,
} from '@/features/filmAcademy/components';
import { Glyph, type GlyphName } from '@/features/filmAcademy/icons';
import { T, base } from '@/features/filmAcademy/studio';
import type { FilmTopicPathCourse, FilmTopicPathItem } from '@/features/filmAcademy/types';

/**
 * The app's own "needs a retake" accent, asked of the module that maps learner
 * states to colours (the same source the rows below read). Screens may not
 * import the token scales, and the Signature Studio palette has no failure
 * colour of its own.
 */
const RETAKE = topicStateColor('REMEDIATION_REQUIRED');

/** The prototype's module-row well colours: done, locked, open. */
function wellFor(topic: FilmTopicPathItem): string {
  if (topic.state === 'MASTERED') return T.enrolledBg;
  if (topic.state === 'LOCKED') return T.locked;
  return T.lavender;
}

function markFor(topic: FilmTopicPathItem): GlyphName {
  if (topic.state === 'MASTERED') return 'done';
  if (topic.state === 'LOCKED') return 'locked';
  if (topic.state === 'REMEDIATION_REQUIRED') return 'warn';
  return 'lessons';
}

function TopicRow({ topic, current }: { topic: FilmTopicPathItem; current: boolean }) {
  const color = topicStateColor(topic.state);
  return (
    <Pressable
      onPress={() => router.push(`/film-academy/topic/${topic.topicId}` as never)}
      accessibilityRole="button"
      accessibilityLabel={`${topic.title}, ${topicStateLabel(topic.state)}${
        topic.blockerMessage ? `. ${topic.blockerMessage}` : ''
      }`}
      style={({ pressed }) => [base.module, current && styles.rowTint, pressed && styles.pressed]}
    >
      {/* The well is the design's state fill; the glyph keeps the server-mapped
          state colour, so the row still reads at a glance. */}
      <Tile name={markFor(topic)} size={32} color={color} background={wellFor(topic)} />

      <View style={base.flex}>
        <Text style={base.itemTitle} numberOfLines={2}>{topic.title}</Text>
        <View style={styles.metaRow}>
          <Text style={[styles.stateLabel, { color }]}>{topicStateLabel(topic.state)}</Text>
          <Text style={base.muted}>
            · {topic.approvedQuestionCount}/{Math.max(20, topic.drawCount)} questions approved
          </Text>
        </View>
        {topic.pilot ? <Chip label="Pilot · not yet reviewed" /> : null}
        {!!topic.blockerMessage && (
          <Text style={base.muted} numberOfLines={2}>{topic.blockerMessage}</Text>
        )}
        {topic.openHolds.length > 0 && (
          <Text style={[base.muted, styles.hold]} numberOfLines={2}>
            Hold: {topic.openHolds[0].reason}
          </Text>
        )}
      </View>

      {topic.bestScore !== null && (
        <Text style={[base.label, { color }]}>{Math.round(topic.bestScore)}%</Text>
      )}
      <Glyph name="next" size={16} color={T.muted} />
    </Pressable>
  );
}

function CourseCard({ course, currentId }: { course: FilmTopicPathCourse; currentId: string | null }) {
  const mastered = course.topics.filter((t) => t.state === 'MASTERED').length;
  return (
    <>
      <Text style={base.muted}>{course.stageLabel}</Text>
      <Text style={styles.courseTitle}>{course.title}</Text>
      <Text style={base.muted}>
        {mastered} of {course.topics.length} topics mastered
      </Text>
      <Spacer h={9} />
      <View style={base.moduleList}>
        {course.topics.map((topic) => (
          <TopicRow key={topic.topicId} topic={topic} current={topic.topicId === currentId} />
        ))}
      </View>
    </>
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

  // The single row the design tints: the first topic that is neither mastered nor
  // locked — where the learner is actually standing.
  const flat = (data?.courses ?? []).flatMap((c) => c.topics);
  const currentId = (
    flat.find((t) => t.state !== 'MASTERED' && t.state !== 'LOCKED') ?? flat[0]
  )?.topicId ?? null;

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title="Learning path"
        onBack={() => goBack('/film-academy/learn')}
        onBell={() => router.push('/notifications')}
      />

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={T.primary} />
        }
      >
        <View style={base.body}>
          <Text accessibilityRole="header" style={base.title}>Topic path</Text>
          <Text style={base.muted}>
            {summary
              ? `${summary.masteredTopics} of ${summary.totalTopics} topics mastered`
              : 'Master one topic before the next one opens.'}
          </Text>
          <Spacer />

          {isLoading && (
            <View style={base.empty}>
              <ActivityIndicator color={T.primary} />
              <Text style={styles.stateText}>Loading your topic path…</Text>
            </View>
          )}

          {!!error && !isLoading && (
            <View style={base.empty}>
              <Text style={styles.stateText}>
                The topic path is not available right now. Your academy may still be
                reviewing the curriculum.
              </Text>
              <Button title="Try again" variant="secondary" onPress={() => refetch()} />
            </View>
          )}

          {!isLoading && !error && !!summary && (
            <>
              <View style={base.box}>
                {/* Fed the server's own percent (0–100), not a locally re-derived
                    mastered/total ratio — the bar shows what the server scored.
                    `caption` is the prototype's Progress row (App.js:28), so the
                    violet number echoes the exact value the fill draws. */}
                <ProgressMeter value={pct} max={100} caption="Overall mastery" />
                <Spacer h={12} />
                <RowItem label="Published topics" value={String(summary.publishedTopics)} />
                <RowItem label="In progress" value={String(summary.inProgressTopics)} />
                {/* The retake count keeps its server-mapped accent, so the one
                    number that asks for action still stands out of the list. */}
                <View style={base.summaryRow}>
                  <Text style={base.muted}>To retake</Text>
                  <Text style={[base.label, summary.remediationTopics > 0 && styles.retake]}>
                    {summary.remediationTopics}
                  </Text>
                </View>
              </View>
              <Spacer h={12} />
              <Notice tone="info" text="Each topic must be passed at 85% or higher before the next one opens." />
            </>
          )}

          {!isLoading && !error && data?.courses.length === 0 && (
            <EmptyState
              title="No topics yet"
              body="No topics have been imported yet. Your academy will open the path once the curriculum has been reviewed and published."
              icon={<Tile name="lessons" size={64} />}
            />
          )}

          {!isLoading && !error && data?.courses.map((course) => (
            <View key={course.courseId} style={styles.course}>
              <CourseCard course={course} currentId={currentId} />
            </View>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

// Screen-local only where the prototype has no rule: the space a course block
// needs from the next one, the meter's violet percentage, and the retake accent.
// Row metrics, tile fills and the tint all come from `base` / `T`.
const styles = StyleSheet.create({
  scroll:      { paddingBottom: 24 },
  stateText:   { ...base.muted, textAlign: 'center' },
  course:      { marginTop: 20, gap: 2 },
  courseTitle: { ...base.section, marginTop: 2 },
  retake:      { color: RETAKE },
  rowTint:     { backgroundColor: T.moduleActiveBg },
  pressed:     base.pressed,
  metaRow:     { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 },
  stateLabel:  { fontSize: 12, lineHeight: 18, fontWeight: '700' },
  hold:        { color: RETAKE },
});
