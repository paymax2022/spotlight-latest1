// A NATIVE topic quiz attempt: the server-drawn, shuffled questions, tap-to-
// autosave, a live countdown to the SERVER deadline, and the committed receipt.
//
// THE ANSWER KEY NEVER ARRIVES. Options carry opaque presentation ids, and the
// snapshot order is shuffled server-side.
// THE GATE IS EXACT. The server decides pass/fail with integer arithmetic
// (earned * 100 >= possible * 85); the percentage shown here is display-only.
// THE RECEIPT IS AT-MOST-ONCE. A duplicate submit returns the same committed
// result, and the mastery event stream (polled by the path screen) reconciles
// other devices shortly after.
//
// DESIGN: the prototype's `assignment` page (App.js:77) for the running attempt —
// an exercise chip, the title, one card per question, the design's `choice` rows
// as options, and the submit CTA docked in `sticky` above the answered count — and
// its `result` page (App.js:67) for the receipt.

import React, { useEffect, useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { goBack } from '@/lib/navigation';
import { confirmAsync, alertAsync } from '@/lib/confirm';
import {
  getTopicAttempt,
  getTopic,
  saveTopicAnswer,
  submitTopicAttempt,
  filmAcademyTopicAttemptKey,
  filmAcademyTopicKey,
  FILM_ACADEMY_PATH_KEY,
} from '@/features/filmAcademy/api';
import { getErrorMessage } from '@/utils/errorMapper';
import { topicStateColor } from '@/features/filmAcademy/topicState';
import {
  Button, Chip, ChoiceRow, Notice, ResultState, Spacer, StickyBar, StudioHeader,
} from '@/features/filmAcademy/components';
import { Glyph } from '@/features/filmAcademy/icons';
import { T, base } from '@/features/filmAcademy/studio';
import type {
  FilmTopicAttemptView,
  FilmTopicQuizReceipt,
  TopicLearnerState,
} from '@/features/filmAcademy/types';

/** The app's urgency accent, asked of the module that maps learner states — the
 *  Signature Studio palette has no red of its own (see `path.tsx`). */
const RETAKE = topicStateColor('REMEDIATION_REQUIRED');

function pad(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** Ticking mm:ss (hh:mm:ss past an hour) countdown to the server deadline. */
function useCountdown(deadlineAt: string | null): { text: string; remainingMs: number } {
  const target = deadlineAt ? new Date(deadlineAt).getTime() : null;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!target) return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [target]);

  if (!target) return { text: '—', remainingMs: 0 };
  const remainingMs = Math.max(0, target - now);
  const total = Math.floor(remainingMs / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const text = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  return { text, remainingMs };
}

function masteryMessage(state: TopicLearnerState, passed: boolean): string {
  if (state === 'MASTERED') return 'Mastered — the next topic is unlocked.';
  if (state === 'PASSED') {
    return 'Quiz passed. A practical or review hold must be cleared before the next topic unlocks.';
  }
  if (!passed) {
    return 'Below the 85% mastery gate. Re-read the topic and retake the quiz when you are ready.';
  }
  return 'Your result is recorded.';
}

function ResultView({
  result,
  outcomes,
}: {
  result: FilmTopicQuizReceipt;
  outcomes: Map<string, string>;
}) {
  const passed = result.masteryState === 'MASTERED' || result.masteryState === 'PASSED';

  return (
    <ResultState
      icon={(
        <Glyph
          name={result.masteryState === 'MASTERED' ? 'certificate' : passed ? 'done' : 'failed'}
          size={43}
          color={passed ? T.green : T.primary}
        />
      )}
      tone={passed ? 'success' : 'fail'}
      title={result.masteryState === 'MASTERED'
        ? 'Mastered'
        : result.masteryState === 'PASSED'
          ? 'Passed — hold open'
          : 'Not passed'}
      body={`${result.percentage}% · ${result.earnedPoints} of ${result.possiblePoints} points · ${
        result.answeredCount} of ${result.totalCount} answered · pass mark ${result.threshold}%`}
    >
      <Notice tone={passed ? 'success' : 'warn'} text={masteryMessage(result.masteryState, passed)} />

      {result.objectives.length > 0 && (
        <View style={base.box}>
          <View style={base.row}>
            <Glyph name="certificate" size={17} color={T.pressed} />
            <Text accessibilityRole="header" style={base.section}>By learning outcome</Text>
          </View>
          <Spacer h={4} />
          {result.objectives.map((objective) => (
            <View key={objective.objectiveId} style={base.summaryRow}>
              <View style={base.flex}>
                <Text style={styles.objectiveId}>{objective.objectiveId}</Text>
                {!!outcomes.get(objective.objectiveId) && (
                  <Text style={base.muted} numberOfLines={2}>
                    {outcomes.get(objective.objectiveId)}
                  </Text>
                )}
              </View>
              <Text style={base.label}>
                {objective.earnedPoints}/{objective.possiblePoints}
              </Text>
            </View>
          ))}
        </View>
      )}

      {result.nextTopic && result.masteryState === 'MASTERED' && result.nextTopic.canStartQuiz && (
        <Button
          title={`Next: ${result.nextTopic.title}`}
          icon="arrow"
          onPress={() => router.replace(`/film-academy/topic/${result.nextTopic!.topicId}` as never)}
        />
      )}
      <Button
        title="Back to topic"
        variant="secondary"
        onPress={() => router.replace(`/film-academy/topic/${result.topicId}` as never)}
      />
    </ResultState>
  );
}

export default function FilmAcademyTopicAttemptScreen() {
  const { attemptId } = useLocalSearchParams<{ attemptId: string }>();
  const queryClient = useQueryClient();
  const [localPicks, setLocalPicks] = useState<Record<string, string>>({});

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: filmAcademyTopicAttemptKey(attemptId ?? ''),
    queryFn: () => getTopicAttempt(attemptId!),
    enabled: !!attemptId,
  });

  // Outcome descriptions for the receipt's objective breakdown. Read from the
  // same cached topic the learner came from; a miss only shortens the labels.
  const topicQuery = useQuery({
    queryKey: filmAcademyTopicKey(data?.topicId ?? ''),
    queryFn: () => getTopic(data!.topicId),
    enabled: !!data?.topicId && !!data?.result,
  });
  const outcomes = useMemo(
    () => new Map((topicQuery.data?.outcomes ?? []).map((o) => [o.objective_id, o.description])),
    [topicQuery.data],
  );

  const answered = data?.answered ?? {};
  const questions = data?.questions ?? [];
  const pickOf = (aqId: string) => localPicks[aqId] ?? answered[aqId];
  const answeredCount = useMemo(
    () => questions.filter((q) => !!pickOf(q.attemptQuestionId)).length,
    [questions, localPicks, answered],
  );

  const { text: timeText, remainingMs } = useCountdown(data?.deadlineAt ?? null);
  // Freeze the form the moment the SERVER deadline passes on this device, not
  // only when a fetch happens to report `expired`. The server still enforces
  // the deadline on every save and submit.
  const timeUp = data?.state === 'in_progress' && !!data.deadlineAt
    && (data.expired || remainingMs <= 0);

  const save = useMutation({
    mutationFn: saveTopicAnswer,
    onError: async (e) => {
      // The server refused (expired or finalized). Reload so the screen reflects
      // the real state instead of letting the learner keep tapping.
      await alertAsync({ title: 'Could not save', message: getErrorMessage(e) });
      void refetch();
    },
  });

  const submit = useMutation({
    mutationFn: () => submitTopicAttempt(attemptId!),
    onSuccess: (result) => {
      queryClient.setQueryData(
        filmAcademyTopicAttemptKey(attemptId!),
        (prev: FilmTopicAttemptView | undefined) =>
          prev ? { ...prev, state: 'scored', result, questions: [] } : prev,
      );
      void queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_PATH_KEY });
      void queryClient.invalidateQueries({ queryKey: filmAcademyTopicKey(result.topicId) });
    },
    onError: (e) => { void alertAsync({ title: 'Could not submit', message: getErrorMessage(e) }); },
  });

  const tapOption = (attemptQuestionId: string, presentationOptionId: string) => {
    if (timeUp) return;
    setLocalPicks((m) => ({ ...m, [attemptQuestionId]: presentationOptionId }));
    save.mutate({ attemptId: attemptId!, attemptQuestionId, presentationOptionId });
  };

  const confirmSubmit = async () => {
    if (timeUp) { submit.mutate(); return; }
    const unanswered = questions.length - answeredCount;
    const ok = await confirmAsync({
      title: 'Submit your quiz?',
      message: unanswered > 0
        ? `You still have ${unanswered} unanswered question${unanswered === 1 ? '' : 's'}. The score is final once submitted.`
        : 'All questions are answered. The score is final once submitted.',
      confirmLabel: 'Submit',
      cancelLabel: 'Keep working',
    });
    if (ok) submit.mutate();
  };

  const showResult = !!data && (!!data.result || (data.state !== 'in_progress' && questions.length === 0));
  const backToTopic = () => router.replace(
    `/film-academy/topic/${data?.topicId ?? ''}` as never,
  );

  const running = !isLoading && !error && data?.state === 'in_progress' && questions.length > 0;

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title="Assignment"
        onBack={() => (data?.topicId ? backToTopic() : goBack('/film-academy/learn'))}
        onBell={() => router.push('/notifications')}
      />

      {isLoading && (
        <View style={[base.empty, styles.pageState]}>
          <ActivityIndicator color={T.primary} />
          <Text style={styles.stateText}>Opening your quiz…</Text>
        </View>
      )}

      {!!error && !isLoading && (
        <View style={[base.empty, styles.pageState]}>
          <Text style={styles.stateText}>Could not load this quiz attempt.</Text>
          <Button title="Try again" variant="secondary" onPress={() => refetch()} />
        </View>
      )}

      {!isLoading && !error && showResult && data?.result && (
        <ScrollView contentContainerStyle={styles.scroll}>
          <View style={base.body}>
            <ResultView result={data.result} outcomes={outcomes} />
          </View>
        </ScrollView>
      )}

      {running && (
        <>
          <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
            <View style={base.body}>
              <View style={base.between}>
                <Chip label={`Attempt ${data!.attemptNumber}`} icon="assignments" />
                {/* The kit chip, re-tinted — the countdown has no design precedent,
                    but the chip shape does, so the well takes `accent`'s own wash and
                    the metrics stay the design's (App.js:26). */}
                <Chip
                  label={timeUp ? 'Time up' : timeText}
                  icon="clock"
                  accent={timeUp ? RETAKE : undefined}
                />
              </View>
              <Spacer h={10} />
              <Text accessibilityRole="header" style={base.title}>Mastery check</Text>
              <Spacer />

              {timeUp && (
                <>
                  <Notice tone="warn" text="Time is up — your answers are frozen. Submit to record your result." />
                  <Spacer />
                </>
              )}

              {questions.map((q, idx) => {
                const picked = pickOf(q.attemptQuestionId);
                return (
                  <View key={q.attemptQuestionId} style={[base.box, styles.qCard]}>
                    <View style={base.between}>
                      <Text accessibilityRole="header" style={base.section}>Question {idx + 1}</Text>
                      <Text style={base.muted}>{q.points} pt{q.points === 1 ? '' : 's'}</Text>
                    </View>
                    <Text style={styles.stem}>{q.stem}</Text>
                    <View>
                      {q.options.map((o) => (
                        <ChoiceRow
                          key={o.presentationOptionId}
                          label={o.text}
                          selected={picked === o.presentationOptionId}
                          onPress={() => tapOption(q.attemptQuestionId, o.presentationOptionId)}
                          disabled={timeUp}
                        />
                      ))}
                    </View>
                  </View>
                );
              })}
            </View>
          </ScrollView>

          <StickyBar>
            <View style={base.between}>
              <Text style={base.muted}>
                {answeredCount} of {questions.length} answered
                {timeUp ? ' · time up' : ''}
              </Text>
              {/* Same reading as the body pill: the docked line is the only copy
                  visible once the paper scrolls, so it has to say the attempt is
                  over rather than leave a bare `—` when there is no deadline. */}
              <Text style={base.muted}>{timeUp ? 'Time up' : timeText}</Text>
            </View>
            <Button
              title={submit.isPending ? 'Submitting…' : 'Submit quiz'}
              onPress={() => { void confirmSubmit(); }}
              disabled={submit.isPending}
            />
          </StickyBar>
        </>
      )}
    </SafeAreaView>
  );
}

// Screen-local only where the prototype has no rule: the breathing room between
// question cards. The countdown is the kit `Chip` with a state accent. The option rows are the kit `ChoiceRow`,
// so their 9px rhythm is the design's own (`choice.marginBottom`, App.js:101)
// rather than a second spacing rule stacked on top of it. Question copy, option
// ids, the autosave tap and the server gate are untouched.
const styles = StyleSheet.create({
  scroll:      { paddingBottom: 8 },
  pageState:   { paddingHorizontal: 18 },
  stateText:   { ...base.muted, textAlign: 'center' },

  qCard:       { gap: 8, marginBottom: 12 },
  stem:        { ...base.para, marginVertical: 0 },

  objectiveId: { ...base.label, color: T.pressed },
});
