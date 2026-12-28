// A NATIVE screen. Reads the lesson out of the curriculum already in the query
// cache rather than adding a per-lesson endpoint: the list is small, and one
// source of truth means the tick here and the tick on the course screen can
// never disagree.

import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Circle from 'lucide-react-native/icons/circle';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import Clock from 'lucide-react-native/icons/clock';
import Home from 'lucide-react-native/icons/house';
import Lock from 'lucide-react-native/icons/lock';
import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { getCurriculum, setLessonProgress, FILM_ACADEMY_LEARN_KEY } from '@/features/filmAcademy/api';
import { Lecture } from '@/features/filmAcademy/Lecture';
import { InlineVideo } from '@/features/filmAcademy/InlineVideo';
import { getErrorMessage } from '@/utils/errorMapper';
import { gateRefusal, gateRefusalMessage, lockedModuleMessage } from '@/features/filmAcademy/moduleGate';
import { HomeMenuButton } from '@/components/HomeMenu';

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

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack('/film-academy')} hitSlop={12} style={styles.back}>
          <ChevronLeft size={24} color={Colors.onSurface} />
        </Pressable>
        <Text style={styles.headerTitle} numberOfLines={1}>{moduleTitle || 'Lesson'}</Text>
        <HomeMenuButton />
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        {isLoading && (
          <View style={styles.state}>
            <ActivityIndicator color={Colors.primary} />
          </View>
        )}

        {!isLoading && !lesson && (
          <View style={styles.state}>
            <Text style={styles.stateText}>This lesson is no longer in your course.</Text>
            <Pressable onPress={() => router.replace('/film-academy/learn')} style={styles.retry}>
              <Text style={styles.retryText}>Back to my course</Text>
            </Pressable>
          </View>
        )}

        {!!lesson && (
          <>
            <Text style={styles.title}>{lesson.title}</Text>
            {!!lesson.estimated_minutes && (
              <View style={styles.metaRow}>
                <Clock size={14} color={Colors.onSurfaceVariant} />
                <Text style={styles.meta}>{lesson.estimated_minutes} min</Text>
                {lesson.is_required === false && <Text style={styles.meta}>· optional</Text>}
              </View>
            )}

            {!!lesson.description && <Text style={styles.body}>{lesson.description}</Text>}

            {!!lockMessage && (
              <View style={styles.lockedBanner} accessible accessibilityLabel={`This lesson is locked. ${lockMessage}`}>
                <Lock size={18} color={Colors.onSurfaceVariant} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.lockedText}>This lesson is locked</Text>
                  <Text style={styles.lockedDetail}>{lockMessage}</Text>
                </View>
              </View>
            )}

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
              <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">{error}</Text>
            )}

            {!lockMessage && (
              <Pressable
                onPress={toggle}
                disabled={busy}
                style={[styles.markBtn, lesson.completed && styles.markBtnDone, busy && styles.markBtnBusy]}
              >
                {busy ? (
                  <ActivityIndicator color={Colors.onSurface} />
                ) : (
                  <>
                    {lesson.completed
                      ? <CircleCheck size={18} color={Colors.teal} />
                      : <Circle size={18} color={Colors.onSurface} />}
                    <Text style={styles.markBtnText}>
                      {lesson.completed ? 'Completed — tap to undo' : 'Mark as complete'}
                    </Text>
                  </>
                )}
              </Pressable>
            )}

            {/* Continue to the next lesson (which may be in the next module —
                flatLessons is flattened across modules in curriculum order), or
                once this is the last lesson, back to the academy home. */}
            {nextLesson ? (
              <Pressable
                onPress={() => router.push(`/film-academy/lesson/${nextLesson.id}`)}
                style={styles.nextBtn}
              >
                <Text style={styles.nextBtnText} numberOfLines={1}>Next: {nextLesson.title}</Text>
                <ChevronRight size={18} color={Colors.onPrimary} />
              </Pressable>
            ) : (
              <Pressable
                onPress={() => router.replace('/film-academy')}
                style={styles.nextBtn}
              >
                <Home size={18} color={Colors.onPrimary} />
                <Text style={styles.nextBtnText}>Back to Academy</Text>
              </Pressable>
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: Colors.background },
  header:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                 paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.sm },
  back:        { width: 32, height: 32, justifyContent: 'center' },
  headerTitle: { ...Typography.labelLg, color: Colors.onSurfaceVariant, flex: 1, textAlign: 'center' },
  scroll:      { padding: Spacing.containerMargin, paddingBottom: Spacing.xl * 2, gap: Spacing.sm },

  state:       { alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xl },
  stateText:   { ...Typography.bodyMd, color: Colors.onSurfaceVariant, textAlign: 'center' },
  retry:       { paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm,
                 borderRadius: Radius.md, backgroundColor: Colors.surfaceVariant },
  retryText:   { ...Typography.labelLg, color: Colors.onSurface },

  title:       { ...Typography.headlineMd, color: Colors.onSurface },
  metaRow:     { flexDirection: 'row', alignItems: 'center', gap: 4 },
  meta:        { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  body:        { ...Typography.bodyMd, color: Colors.onSurfaceVariant, marginTop: Spacing.xs },
  lecture:     { marginTop: Spacing.sm, marginBottom: Spacing.sm },
  error:       { ...Typography.bodySm, color: Colors.error, marginTop: Spacing.xs },
  lockedBanner: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.sm,
                  padding: Spacing.md, borderRadius: Radius.md, backgroundColor: Colors.surfaceVariant },
  lockedText:  { ...Typography.labelLg, color: Colors.onSurface },
  lockedDetail: { ...Typography.bodySm, color: Colors.onSurfaceVariant },

  markBtn:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm,
                 backgroundColor: Colors.surface, borderRadius: Radius.md, paddingVertical: Spacing.md,
                 marginTop: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceVariant },
  markBtnDone: { borderColor: Colors.teal },
  markBtnBusy: { opacity: 0.6 },
  markBtnText: { ...Typography.labelLg, color: Colors.onSurface },

  nextBtn:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm,
                 backgroundColor: Colors.primary, borderRadius: Radius.md, paddingVertical: Spacing.md,
                 marginTop: Spacing.sm },
  nextBtnText: { ...Typography.labelLg, color: Colors.onPrimary, flexShrink: 1 },
});
