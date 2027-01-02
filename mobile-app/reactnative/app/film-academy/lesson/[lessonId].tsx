// A NATIVE screen. Reads the lesson out of the curriculum already in the query
// cache rather than adding a per-lesson endpoint: the list is small, and one
// source of truth means the tick here and the tick on the course screen can
// never disagree.
//
// DESIGN: the prototype's `lesson` page (App.js:74) — a lesson chip, the page
// title, the film still, then prose in `para` under `section` heads, with the
// completion action docked in the sticky bar rather than floating mid-article.

import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getCurriculum, setLessonProgress, FILM_ACADEMY_LEARN_KEY } from '@/features/filmAcademy/api';
import { Lecture } from '@/features/filmAcademy/Lecture';
import { InlineVideo } from '@/features/filmAcademy/InlineVideo';
import { getErrorMessage } from '@/utils/errorMapper';
import { gateRefusal, gateRefusalMessage, lockedModuleMessage } from '@/features/filmAcademy/moduleGate';
import {
  Button, Chip, EmptyState, Notice, Photo, Spacer, StickyBar, StudioHeader, Tile,
} from '@/features/filmAcademy/components';
import { Glyph } from '@/features/filmAcademy/icons';
import { T, base } from '@/features/filmAcademy/studio';

export default function FilmAcademyLessonScreen() {
  const { lessonId } = useLocalSearchParams<{ lessonId: string }>();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: FILM_ACADEMY_LEARN_KEY,
    queryFn: getCurriculum,
  });

  const modules = data?.modules ?? [];
  const flatLessons = modules.flatMap((m) => m.lessons);
  const lessonIndex = flatLessons.findIndex((l) => l.id === lessonId);
  const lesson = lessonIndex >= 0 ? flatLessons[lessonIndex] : null;
  const nextLesson = lessonIndex >= 0 ? flatLessons[lessonIndex + 1] ?? null : null;
  const moduleIndex = modules.findIndex((m) => m.lessons.some((l) => l.id === lessonId));
  const moduleTitle = moduleIndex >= 0 ? modules[moduleIndex].title : '';
  // A locked module's lessons arrive as outlines (content blanked by the server),
  // so show why instead of empty panes and a Mark-complete the server refuses.
  const lockMessage = moduleIndex >= 0 && modules[moduleIndex].isLocked
    ? lockedModuleMessage(modules, moduleIndex)
    : null;

  const toggle = async () => {
    if (!lesson) return;
    setBusy(true);
    setError(null);
    try {
      await setLessonProgress(lesson.id, !lesson.completed);
      await queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_LEARN_KEY });
    } catch (e) {
      const refusal = gateRefusal(e);
      setError(refusal ? gateRefusalMessage(refusal, lockMessage ?? undefined) : getErrorMessage(e));
      // The module was locked after this screen loaded: refresh so it shows that.
      if (refusal) void queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_LEARN_KEY });
    } finally {
      setBusy(false);
    }
  };

  // The one muted line the design gives a page under its title: module, length,
  // and whether the lesson is optional.
  const metaLines = [
    moduleTitle,
    lesson?.estimated_minutes ? `${lesson.estimated_minutes} min` : '',
    lesson?.is_required === false ? 'optional' : '',
  ].filter(Boolean).join(' · ');

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title="Lesson"
        onBack={() => goBack('/film-academy/learn')}
        onBell={() => router.push('/notifications')}
      />

      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={base.body}>
          {isLoading && (
            <View style={base.empty}>
              <ActivityIndicator color={T.primary} />
            </View>
          )}

          {!isLoading && !lesson && (
            <EmptyState
              title="Lesson unavailable"
              body="This lesson is no longer in your course."
              icon={<Tile name="lessons" size={64} />}
              action={(
                <Button title="Back to my course" onPress={() => router.replace('/film-academy/learn')} />
              )}
            />
          )}

          {!!lesson && (
            <>
              <Chip label={`Lesson ${lessonIndex + 1} of ${flatLessons.length}`} icon="lessons" />
              <Spacer h={10} />
              <Text accessibilityRole="header" style={base.title}>{lesson.title}</Text>
              {!!metaLines && <Text style={base.muted}>{metaLines}</Text>}
              {/* The one-paragraph summary the prototype puts straight under the
                  title + meta line (App.js:74). It is served data, and it is the
                  only place the lesson says what it is about before the lecture. */}
              {!!lesson.description && <Text style={base.para}>{lesson.description}</Text>}
              <Spacer h={14} />

              {/* The design's lesson still (App.js:74, 200px, radius 13). Only an
                  unlocked lesson gets one: a locked outline has no content to
                  sit under. */}
              {!lockMessage && <Photo slot={3} style={styles.still} borderRadius={13} />}

              {!!lockMessage && (
                <View
                  style={styles.lockBox}
                  accessible
                  accessibilityLabel={`This lesson is locked. ${lockMessage}`}
                >
                  <View style={styles.lockHead}>
                    <Glyph name="locked" size={17} color={T.noticeText} />
                    <Text style={base.itemTitle}>This lesson is locked</Text>
                  </View>
                  <Text style={base.noticeText}>{lockMessage}</Text>
                </View>
              )}

              <Spacer />

              {/* The lecture itself. Rendered above the video links, because the
                  reading is the lesson and the video supports it. */}
              {!lockMessage && !!lesson.content_markdown && (
                <View style={styles.lecture}>
                  <Lecture markdown={lesson.content_markdown} />
                </View>
              )}

              {/* Played in place. These used to call Linking.openURL, which handed
                  the learner to the YouTube app or a new tab and lost their place
                  in the course. */}
              {!lockMessage && !!lesson.video_url && (
                <InlineVideo url={lesson.video_url} label="Watch the lesson" />
              )}

              {!lockMessage && !!lesson.resource_url && (
                <InlineVideo
                  url={lesson.resource_url}
                  label={lesson.resource_label || 'Further material'}
                />
              )}

              {!!error && (
                // The kit Notice carries the alert role; the live region rides on
                // the wrapper so a refusal is still announced on a screen reader.
                <View accessibilityLiveRegion="polite">
                  <Notice tone="warn" text={error} />
                </View>
              )}
            </>
          )}
        </View>
      </ScrollView>

      {!!lesson && (
        <StickyBar>
          {!lockMessage && (
            <Button
              title={busy
                ? 'Saving…'
                : lesson.completed ? 'Completed — tap to undo' : 'Mark as complete'}
              onPress={() => { void toggle(); }}
              disabled={busy}
            />
          )}
          {nextLesson ? (
            <Button
              title={`Next: ${nextLesson.title}`}
              variant="secondary"
              icon="arrow"
              onPress={() => router.push(`/film-academy/lesson/${nextLesson.id}`)}
            />
          ) : (
            <Button
              title="Back to Academy"
              variant="secondary"
              onPress={() => router.replace('/film-academy')}
            />
          )}
        </StickyBar>
      )}
    </SafeAreaView>
  );
}

// Screen-local only where the prototype has no rule: the lock box keeps the
// screen's own two-line copy inside the design's `notice` metrics, and the
// reading block takes the `box` frame so long markdown stays off the page edge.
const styles = StyleSheet.create({
  scroll:   { paddingBottom: 8 },
  still:    { height: 200 },
  lockBox:  { ...base.notice, gap: 4, marginTop: 14 },
  lockHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  lecture:  { ...base.box },
});
