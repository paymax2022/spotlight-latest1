// A NATIVE screen. Modules and lessons for the enrolled learner, with progress.
// "Locked" is a first-class state, not an error: an applicant who has not been
// approved or has not paid gets a reason and a way forward, because a blank
// screen here reads as a broken app.

import BookOpen from 'lucide-react-native/icons/book-open';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Circle from 'lucide-react-native/icons/circle';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import Clock from 'lucide-react-native/icons/clock';
import Lock from 'lucide-react-native/icons/lock';
import React from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AcademyColors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import {
  getCurriculum, startExamAttempt, FILM_ACADEMY_LEARN_KEY, FILM_ACADEMY_EXAMS_KEY,
} from '@/features/filmAcademy/api';
import { lockCopy } from '@/features/filmAcademy/lockCopy';
import {
  gateRefusal, gateRefusalMessage, lockedModuleMessage, scoreSummary,
} from '@/features/filmAcademy/moduleGate';
import { Button, Chip, EmptyState, Notice, ProgressMeter, Tile } from '@/features/filmAcademy/components';
import { getErrorMessage } from '@/utils/errorMapper';
import { secureRandomId } from '@/lib/secureRandom';
import type { FilmAcademyLesson, FilmAcademyModule } from '@/features/filmAcademy/types';
import { HomeMenuButton } from '@/components/HomeMenu';

function ModuleQuizSection({ module, isLessonsComplete }: { module: FilmAcademyModule; isLessonsComplete: boolean }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = React.useState(false);
  const [startError, setStartError] = React.useState<string | null>(null);

  if (!module.quiz) return null;

  const quiz = module.quiz;
  const hasAttempted = !!quiz.lastResult;
  // Pass/fail is the server's verdict on exact points, never re-derived here.
  const passed = hasAttempted && quiz.lastResult!.passed === true;

  // The quiz route takes an ATTEMPT id, so start (or resume) one first. A refusal
  // from the module gate gets its own copy and refreshes the course, because it
  // means this screen's lock state is stale.
  const start = async () => {
    setBusy(true);
    setStartError(null);
    try {
      const attempt = await startExamAttempt(quiz.id, secureRandomId());
      void queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_EXAMS_KEY });
      router.push(`/film-academy/exams/${attempt.attemptId}` as never);
    } catch (e) {
      const refusal = gateRefusal(e);
      setStartError(refusal ? gateRefusalMessage(refusal) : getErrorMessage(e));
      if (refusal) void queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_LEARN_KEY });
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.quizSection}>
      <View style={styles.quizHeader}>
        <Tile icon={<BookOpen size={20} color={AcademyColors.primary} />} size={36} />
        <View style={styles.quizHeadBody}>
          <Text style={styles.quizTitle}>{quiz.title}</Text>
          <Chip label={`Pass mark: ${quiz.passMark}%`} />
        </View>
      </View>

      {!isLessonsComplete && <Notice tone="info" text="Complete all lessons first" />}

      {isLessonsComplete && !hasAttempted && quiz.canStart !== false && (
        <Button title={busy ? 'Starting…' : 'Take Quiz'} onPress={start} disabled={busy} />
      )}

      {!!startError && <Notice tone="warn" text={startError} />}

      {hasAttempted && (
        <View style={styles.quizResult}>
          <Notice
            tone={passed ? 'success' : 'warn'}
            text={`${passed ? 'Quiz Passed' : 'Quiz Failed'} — Score: ${scoreSummary(quiz.lastResult!)}`}
          />
          {!passed && quiz.canStart !== false && (
            <Button title="Retry" variant="ghost" onPress={start} disabled={busy} />
          )}
        </View>
      )}
    </View>
  );
}

// A locked module still shows its outline (titles only — the server blanks the
// lesson content), with the reason in words so it does not rely on the icon.
// Locked is explained, not accused: the notice reads as information.
function ModuleLockedBanner({ message }: { message: string }) {
  return <Notice tone="info" text={`Locked — ${message}`} />;
}

function LessonRow({ lesson, locked }: { lesson: FilmAcademyLesson; locked?: boolean }) {
  if (locked) {
    return (
      <View style={styles.lessonRow} accessible accessibilityLabel={`${lesson.title}, locked`}>
        <Tile icon={<Lock size={15} color={AcademyColors.muted} />} size={30} />
        <View style={styles.lessonBody}>
          <Text style={[styles.lessonTitle, styles.lessonTitleDone]}>{lesson.title}</Text>
          {!!lesson.estimated_minutes && (
            <Text style={styles.lessonMeta}>{lesson.estimated_minutes} min</Text>
          )}
        </View>
      </View>
    );
  }
  return (
    <Pressable
      onPress={() => router.push(`/film-academy/lesson/${lesson.id}` as never)}
      accessibilityRole="button"
      style={styles.lessonRow}
    >
      <Tile
        icon={lesson.completed
          ? <CircleCheck size={16} color={AcademyColors.primary} />
          : <Circle size={16} color={AcademyColors.muted} />}
        size={30}
      />
      <View style={styles.lessonBody}>
        <Text style={[styles.lessonTitle, lesson.completed && styles.lessonTitleDone]}>
          {lesson.title}
        </Text>
        {!!lesson.estimated_minutes && (
          <View style={styles.lessonMetaRow}>
            <Clock size={12} color={AcademyColors.muted} />
            <Text style={styles.lessonMeta}>{lesson.estimated_minutes} min</Text>
          </View>
        )}
      </View>
      <ChevronRight size={16} color={AcademyColors.muted} />
    </Pressable>
  );
}

export default function FilmAcademyLearnScreen() {
  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: FILM_ACADEMY_LEARN_KEY,
    queryFn: getCurriculum,
  });

  const pct = data && data.totalLessons > 0
    ? Math.round((data.completedLessons / data.totalLessons) * 100)
    : 0;

  const lock = lockCopy(data?.reason);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => goBack('/film-academy')} hitSlop={12} style={styles.back}>
          <ChevronLeft size={24} color={AcademyColors.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>My course</Text>
        <HomeMenuButton />
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={AcademyColors.primary} />}
      >
        {isLoading && (
          <View style={styles.state}>
            <ActivityIndicator color={AcademyColors.primary} />
            <Text style={styles.stateText}>Loading your course…</Text>
          </View>
        )}

        {!!error && !isLoading && (
          <View style={styles.state}>
            <Text style={styles.stateText}>Could not load your course.</Text>
            <Button title="Try again" variant="ghost" onPress={() => refetch()} />
          </View>
        )}

        {!isLoading && !error && data?.locked && (
          <EmptyState
            title={lock.title}
            body={lock.detail}
            action={!!lock.cta && (
              <Button title={lock.cta.label} onPress={() => router.push(lock.cta!.route as never)} />
            )}
          />
        )}

        {!isLoading && !error && !data?.locked && (
          <>
            <View style={styles.card}>
              <Text style={styles.progressPct}>{pct}%</Text>
              <Text style={styles.cardMeta}>
                {data!.completedLessons} of {data!.totalLessons} lesson
                {data!.totalLessons === 1 ? '' : 's'} complete
              </Text>
              <ProgressMeter value={data!.completedLessons} max={data!.totalLessons} />
              <Pressable
                onPress={() => router.push('/film-academy/assignments' as never)}
                accessibilityRole="button"
                style={styles.assignLink}
              >
                <Text style={styles.assignLinkText}>My assignments</Text>
                <ChevronRight size={16} color={AcademyColors.primary} />
              </Pressable>
            </View>

            {data!.modules.length === 0 && (
              <EmptyState
                title="No lessons yet"
                body="No lessons have been published yet. Check back soon."
              />
            )}

            {data!.modules.map((m, idx) => {
              const isLessonsComplete = m.lessons.length > 0 && m.completedCount === m.lessons.length;
              return (
                <View key={m.id} style={styles.card}>
                  <Text style={styles.moduleTitle}>{m.title}</Text>
                  {!!m.description && <Text style={styles.cardMeta}>{m.description}</Text>}
                  {m.isLocked && <ModuleLockedBanner message={lockedModuleMessage(data!.modules, idx)} />}
                  <Text style={styles.moduleMeta}>
                    {m.completedCount} of {m.lessons.length} complete
                  </Text>
                  {m.lessons.map((l) => <LessonRow key={l.id} lesson={l} locked={m.isLocked} />)}
                  {!m.isLocked && (
                    <ModuleQuizSection module={m} isLessonsComplete={isLessonsComplete} />
                  )}
                </View>
              );
            })}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

// Signature Studio kit pass: surfaces are white on the cloud ground, borders and
// wells are lavender, text is ink/muted, and every strip/button/meter is a kit
// component. Muted text sits at ≥14px (semibold labels) or ≥16px; the 12px
// lesson meta reads in ink so small copy never relies on the muted ratio.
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
  card:        { backgroundColor: '#FFFFFF', borderRadius: Radius.lg, padding: Spacing.lg, gap: Spacing.xs },
  cardMeta:    { ...Typography.bodySm, color: AcademyColors.muted },
  progressPct: { ...Typography.headlineMd, color: AcademyColors.ink },
  assignLink:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                 minHeight: 44, marginTop: Spacing.sm },
  assignLinkText: { ...Typography.labelLg, color: AcademyColors.primary },

  moduleTitle: { ...Typography.titleMd, color: AcademyColors.ink },
  moduleMeta:  { ...Typography.labelMd, color: AcademyColors.muted, marginBottom: Spacing.xs },

  lessonRow:   { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, minHeight: 44,
                 paddingVertical: Spacing.sm, borderTopWidth: 1, borderTopColor: AcademyColors.lavender },
  lessonBody:  { flex: 1, gap: 2 },
  lessonTitle: { ...Typography.bodyMd, color: AcademyColors.ink },
  lessonTitleDone: { color: AcademyColors.muted },
  lessonMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  lessonMeta:  { ...Typography.labelSm, color: AcademyColors.ink },

  quizSection: { marginTop: Spacing.md, paddingTop: Spacing.md, borderTopWidth: 1,
                 borderTopColor: AcademyColors.lavender, gap: Spacing.md },
  quizHeader:  { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  quizHeadBody: { flex: 1, gap: 6 },
  quizTitle:   { ...Typography.labelLg, color: AcademyColors.ink },
  quizResult:  { gap: Spacing.md },
});
