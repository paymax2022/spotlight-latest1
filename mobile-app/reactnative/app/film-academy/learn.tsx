// A NATIVE screen. Modules and lessons for the enrolled learner, with progress.
// "Locked" is a first-class state, not an error: an applicant who has not been
// approved or has not paid gets a reason and a way forward, because a blank
// screen here reads as a broken app.
//
// DESIGN: the prototype's `learn` page (App.js:69) opens the body with the page
// title and one muted line; the `classroom` page (App.js:71) supplies everything
// below it — a `learningCard` (film still + play disc over the section line, the
// progress meter and the continue CTA), then `Modules` as a `moduleList` of
// `module` rows whose 32px tile encodes done / locked / in-progress, the active
// row wearing the violet tint. An opened row expands in place, the way the exams
// index does, because this course keeps its lesson list and checkpoint quiz on
// the module rather than behind a separate lesson picker.

import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getCurriculum, startExamAttempt, FILM_ACADEMY_LEARN_KEY, FILM_ACADEMY_EXAMS_KEY,
} from '@/features/filmAcademy/api';
import { lockCopy } from '@/features/filmAcademy/lockCopy';
import {
  gateRefusal, gateRefusalMessage, lockedModuleMessage, scoreSummary,
} from '@/features/filmAcademy/moduleGate';
import {
  Button, Chip, EmptyState, ListRow, Notice, Photo, ProgressMeter, Spacer, StudioHeader, Tile,
} from '@/features/filmAcademy/components';
import { Glyph } from '@/features/filmAcademy/icons';
import { T, base } from '@/features/filmAcademy/studio';
import { getErrorMessage } from '@/utils/errorMapper';
import { secureRandomId } from '@/lib/secureRandom';
import type { FilmAcademyLesson, FilmAcademyModule } from '@/features/filmAcademy/types';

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
        <Tile name="lessons" size={32} />
        <View style={styles.quizHeadBody}>
          <Text style={base.itemTitle}>{quiz.title}</Text>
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
            <Button title="Retry" variant="secondary" onPress={start} disabled={busy} />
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
  // The design's own state fills and marks (App.js:71): the well carries the state
  // tint, the glyph keeps the tile's fixed 20px — the prototype's `Tile` draws its
  // icon at 20 whatever the well size is, so a 32px well never shrinks the mark.
  const well = locked ? T.locked : lesson.completed ? T.enrolledBg : T.lavender;
  const name = locked ? 'locked' : lesson.completed ? 'done' : 'play';
  const markColor = locked ? T.muted : lesson.completed ? T.green : T.primary;

  if (locked) {
    return (
      <View style={styles.lessonRow} accessible accessibilityLabel={`${lesson.title}, locked`}>
        <Tile name={name} size={32} color={markColor} background={well} />
        <View style={base.flex}>
          <Text style={[base.itemTitle, styles.lessonTitleLocked]}>{lesson.title}</Text>
          {!!lesson.estimated_minutes && (
            <Text style={base.muted}>{lesson.estimated_minutes} min</Text>
          )}
        </View>
      </View>
    );
  }
  return (
    <Pressable
      onPress={() => router.push(`/film-academy/lesson/${lesson.id}` as never)}
      accessibilityRole="button"
      style={({ pressed }) => [styles.lessonRow, pressed && styles.pressed]}
    >
      <Tile name={name} size={32} color={markColor} background={well} />
      <View style={base.flex}>
        <Text style={base.itemTitle}>{lesson.title}</Text>
        {!!lesson.estimated_minutes && (
          <View style={styles.lessonMetaRow}>
            <Glyph name="clock" size={12} color={T.muted} />
            <Text style={base.muted}>{lesson.estimated_minutes} min</Text>
          </View>
        )}
      </View>
      <Glyph name="next" size={16} color={T.muted} />
    </Pressable>
  );
}

export default function FilmAcademyLearnScreen() {
  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: FILM_ACADEMY_LEARN_KEY,
    queryFn: getCurriculum,
  });

  const lock = lockCopy(data?.reason);

  // Which lesson the continue CTA opens: the first unfinished lesson of an
  // unlocked module, or the last lesson of the course once everything is done
  // (the prototype's "Review final lesson"). Presentation only — the lesson
  // screen re-checks the gate on the server before it lets anything be marked.
  const modules = data?.modules ?? [];
  const openModules = modules.filter((m) => !m.isLocked);
  const openLessons = openModules.flatMap((m) => m.lessons);
  const allLessons = modules.flatMap((m) => m.lessons);
  const complete = !!data && data.totalLessons > 0 && data.completedLessons >= data.totalLessons;
  const resume = complete
    ? allLessons[allLessons.length - 1] ?? null
    : openLessons.find((l) => !l.completed) ?? openLessons[0] ?? null;
  const resumeModuleId = modules.find((m) => m.lessons.some((l) => l.id === resume?.id))?.id ?? null;

  // One module open at a time; the row carrying the learner's next lesson starts
  // open, so the screen lands on the work in front of them.
  //
  // `undefined` means "the learner has not touched a row yet" and is deliberately
  // distinct from `null`, which means "they closed one". Collapsing the derived
  // default with `setOpenId(null)` used to be a no-op: `null` fell straight back
  // through `resumeModuleId ?? openModules[0]` and the same row reopened, so the
  // one module the screen chose for them could never be shut.
  const [openId, setOpenId] = useState<string | null | undefined>(undefined);
  // The row carrying the learner's next lesson opens by default; a course with no
  // resume — every module locked, or none published at all — still shows one module
  // so its locked banner is on screen, not a wall of rows that all need a tap
  // before anything is readable. Derived rather than seeded into state, because
  // `data` is undefined on the first render and `useState(resumeModuleId)` would
  // latch to null forever.
  const activeId = openId === undefined
    ? resumeModuleId ?? openModules[0]?.id ?? modules[0]?.id ?? null
    : openId;

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader onBell={() => router.push('/notifications')} />

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={T.primary} />}
      >
        <View style={base.body}>
          <Text accessibilityRole="header" style={base.title}>My learning</Text>
          <Text style={base.muted}>Your filmmaking journey, at a glance.</Text>
          <Spacer />

          {isLoading && (
            <View style={base.empty}>
              <ActivityIndicator color={T.primary} />
              <Text style={styles.stateText}>Loading your course…</Text>
            </View>
          )}

          {!!error && !isLoading && (
            <View style={base.empty}>
              <Text style={styles.stateText}>Could not load your course.</Text>
              {/* The kit Button, not a bare link: every other recovery action in the
                  academy — `path.tsx`, the attempt screen, the enrolment gate — is a
                  real control, and the prototype has no link-shaped retry. */}
              <Button title="Try again" variant="secondary" onPress={() => refetch()} />
            </View>
          )}

          {!isLoading && !error && data?.locked && (
            <EmptyState
              title={lock.title}
              body={lock.detail}
              icon={<Tile name="film" size={64} />}
              action={!!lock.cta && (
                <Button title={lock.cta.label} onPress={() => router.push(lock.cta!.route as never)} />
              )}
            />
          )}

          {!isLoading && !error && !data?.locked && (
            <>
              {modules.length === 0 && (
                <EmptyState
                  title="No lessons yet"
                  body="No lessons have been published yet. Check back soon."
                  icon={<Tile name="film" size={64} />}
                />
              )}

              {modules.length > 0 && resume && (
                <View style={base.learningCard}>
                  {/* The design's camera-on-set slot, with the dark play disc
                      centred over it (App.js:71). */}
                  <Photo slot={3} style={styles.still}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Open lesson"
                      onPress={() => router.push(`/film-academy/lesson/${resume.id}` as never)}
                      style={base.playOverlay}
                    >
                      <Glyph name="play" size={28} color={T.white} />
                    </Pressable>
                  </Photo>
                  <View style={styles.cardCopy}>
                    <Text accessibilityRole="header" style={base.section}>
                      {complete ? 'Programme complete' : resume.title}
                    </Text>
                    <Spacer h={9} />
                    <ProgressMeter
                      value={data!.completedLessons}
                      max={data!.totalLessons}
                      caption={`${data!.completedLessons} of ${data!.totalLessons} lesson${data!.totalLessons === 1 ? '' : 's'} complete`}
                    />
                    <Spacer h={10} />
                    <Button
                      title={complete ? 'Review final lesson' : 'Continue learning'}
                      onPress={() => router.push(`/film-academy/lesson/${resume.id}` as never)}
                    />
                  </View>
                </View>
              )}

              {/* "Modules" labels the list, not the resume card, so it sits with the
                  list's own guard. The prototype prints it on every classroom that
                  has modules (App.js:71); under the old guard a learner with modules
                  but no resume lesson — nothing published yet, or every lesson
                  locked — got a wall of rows with no heading at all. */}
              {modules.length > 0 && (
                <>
                  <Spacer />
                  <Text accessibilityRole="header" style={base.section}>Modules</Text>
                  <Spacer h={9} />
                </>
              )}

              {modules.length > 0 && (
                <View style={base.moduleList}>
                  {modules.map((m, idx) => {
                    const isLessonsComplete = m.lessons.length > 0 && m.completedCount === m.lessons.length;
                    const done = isLessonsComplete;
                    const locked = !!m.isLocked;
                    const opened = m.id === activeId;
                    // Tile state, straight from the prototype's module list
                    // (App.js:71): done wears the enrolled green, locked the neutral
                    // well, the module in progress the brand lavender — and the glyph
                    // keeps the tile's fixed 20px in every well size.
                    return (
                      <React.Fragment key={m.id}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ expanded: opened }}
                          onPress={() => setOpenId(opened ? null : m.id)}
                          style={[
                            base.module,
                            (opened || (!done && !locked)) && styles.moduleTint,
                            opened && styles.moduleOpen,
                          ]}
                        >
                          <Tile
                            name={locked ? 'locked' : done ? 'done' : 'play'}
                            size={32}
                            color={locked ? T.muted : done ? T.green : T.primary}
                            background={locked ? T.locked : done ? T.enrolledBg : T.lavender}
                          />
                          <View style={base.flex}>
                            <Text style={base.itemTitle}>{m.title}</Text>
                            <Text style={base.muted}>
                              {m.completedCount} of {m.lessons.length} complete
                              {!locked && !done ? ' · In progress' : ''}
                            </Text>
                          </View>
                          <Glyph name="next" size={16} color={T.muted} />
                        </Pressable>

                        {opened && (
                          <View style={styles.moduleBody}>
                            {!!m.description && <Text style={base.muted}>{m.description}</Text>}
                            {locked && <ModuleLockedBanner message={lockedModuleMessage(modules, idx)} />}
                            {m.lessons.map((l) => (
                              <LessonRow key={l.id} lesson={l} locked={locked} />
                            ))}
                            {!locked && (
                              <ModuleQuizSection module={m} isLessonsComplete={isLessonsComplete} />
                            )}
                          </View>
                        )}
                      </React.Fragment>
                    );
                  })}
                </View>
              )}

              <Spacer />
              <ListRow
                icon="assignments"
                title="My assignments"
                onPress={() => router.push('/film-academy/assignments' as never)}
              />
            </>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

// Screen-local only where the prototype has no rule: the learning card's inner
// padding (App.js:71 uses `{padding:13}`), the still's 186px height, and the
// expanded module panel. The lesson rows reuse `base.item` metrics with the
// hairline flipped to the top edge, so the last row does not double the panel's
// own border.
const styles = StyleSheet.create({
  scroll:        { paddingBottom: 24 },
  stateText:     { ...base.muted, textAlign: 'center' },

  still:         { height: 186 },
  cardCopy:      { padding: 13 },

  moduleTint:    { backgroundColor: T.moduleActiveBg },
  moduleOpen:    { borderBottomWidth: 0 },
  moduleBody:    {
    backgroundColor: T.white,
    paddingHorizontal: 12,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderColor: T.border,
    gap: 0,
  },

  lessonRow:     { ...base.item, borderBottomWidth: 0, borderTopWidth: 1, borderTopColor: T.border },
  lessonMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  lessonTitleLocked: { color: T.muted },
  pressed:       base.pressed,

  quizSection: { borderTopWidth: 1, borderTopColor: T.border, marginTop: 12, paddingTop: 12, gap: 12 },
  quizHeader:  { flexDirection: 'row', alignItems: 'center', gap: 10 },
  quizHeadBody: { flex: 1, gap: 6, minWidth: 0 },
  quizResult:  { gap: 12 },
});
