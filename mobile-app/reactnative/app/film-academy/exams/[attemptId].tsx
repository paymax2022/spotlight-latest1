// A NATIVE exam attempt: the shuffled, server-drawn questions, tap-to-autosave
// answers, a live countdown to the SERVER deadline, and the committed result.
// THE KEY NEVER ARRIVES. Each option carries an opaque presentationOptionId, not
// a bank id, and nothing here says which option is correct — not while answering,
// and not afterwards. The learner sees only their own last saved pick. (PRD BK-10)
// THE DEADLINE IS THE SERVER'S. The countdown renders from deadlineAt but the
// refusal to accept an answer is enforced server-side at 409; this screen reflects
// that rather than trusting the phone's clock. A reload resumes the same attempt
// with saved answers replayed, because getAttempt reads the immutable snapshot.
// RESULT IS A DIFFERENT VIEW OF THE SAME ROUTE. Once the attempt is scored (or
// expired without a submit), getAttempt returns the result / an empty question
// set, and this screen renders the receipt instead of a live paper.
// DESIGN: the prototype keeps a working screen quiet (App.js:73, 76) — one page
// headline, the prompt as prose and the options as `choice` rows. The countdown,
// the answered count and the progress meter are muted lines in the sticky dock —
// never a pill, and never inside the scroll: on a long paper the learner must see
// time remaining while they answer, because the deadline is the server's.

import React, { useEffect, useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { confirmAsync, alertAsync } from '@/lib/confirm';
import {
  getAttempt,
  saveAttemptAnswer,
  submitExamAttempt,
  filmAcademyAttemptKey,
  FILM_ACADEMY_EXAMS_KEY,
} from '@/features/filmAcademy/api';
import { getErrorMessage } from '@/utils/errorMapper';
import { displayPercent } from '@/features/filmAcademy/moduleGate';
import { T, base } from '@/features/filmAcademy/studio';
import {
  Button, ChoiceRow, Notice, ProgressMeter, ResultState, RowItem, Spacer, StickyBar,
  StudioHeader,
} from '@/features/filmAcademy/components';
import { Glyph } from '@/features/filmAcademy/icons';
import type {
  FilmAcademyExamResult,
  FilmAcademyAttemptView,
} from '@/features/filmAcademy/types';

function pad(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** Ticking mm:ss (hh:mm:ss past an hour) countdown to the server deadline. */
function useCountdown(deadlineAt: string | null): { text: string; remainingMs: number } {
  const target = deadlineAt ? new Date(deadlineAt).getTime() : null;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!target) return undefined;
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

function ResultView({ result }: { result: FilmAcademyExamResult }) {
  // Shown from points and rounded down, so 84.6% never reads as 85%. The verdict
  // above is the server's `passed`, never derived from this number.
  const pct = displayPercent(result.earnedPoints, result.maxPoints) ?? Math.floor(result.scorePercent);
  return (
    <ResultState
      icon={(
        <Glyph
          name={result.passed ? 'done' : 'failed'}
          size={43}
          color={result.passed ? T.green : T.primary}
        />
      )}
      tone={result.passed ? 'success' : 'fail'}
      title={result.passed ? 'Passed' : 'Not passed'}
      body="Your result is recorded. A tutor or your academy can tell you what happens next."
    >
      <View style={base.box}>
        <RowItem label="Score" value={`${pct}%`} strong />
        <RowItem label="Points" value={`${result.earnedPoints} of ${result.maxPoints}`} />
        <RowItem label="Answered" value={`${result.answeredCount} of ${result.totalCount}`} />
      </View>
    </ResultState>
  );
}

export default function FilmAcademyAttemptScreen() {
  const { attemptId } = useLocalSearchParams<{ attemptId: string }>();
  const queryClient = useQueryClient();
  const [localPicks, setLocalPicks] = useState<Record<string, string>>({});

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: filmAcademyAttemptKey(attemptId ?? ''),
    queryFn: () => getAttempt(attemptId!),
    enabled: !!attemptId,
  });

  const answered = data?.answered ?? {};
  const questions = data?.questions ?? [];
  const pickOf = (aqId: string) => localPicks[aqId] ?? answered[aqId];
  const answeredCount = useMemo(
    () => questions.filter((q) => !!pickOf(q.attemptQuestionId)).length,
    [questions, localPicks, answered],
  );

  const { text: timeText } = useCountdown(data?.deadlineAt ?? null);
  const timeUp = data?.state === 'in_progress' && data.expired;

  const save = useMutation({
    mutationFn: saveAttemptAnswer,
    onError: async (e) => {
      // The server refused (expired or finalized). Reload so the screen reflects
      // the real state instead of letting the learner keep tapping.
      await alertAsync({ title: 'Could not save', message: getErrorMessage(e) });
      void refetch();
    },
  });

  const submit = useMutation({
    mutationFn: () => submitExamAttempt(attemptId!),
    onSuccess: (result) => {
      queryClient.setQueryData(filmAcademyAttemptKey(attemptId!), (prev: FilmAcademyAttemptView | undefined) =>
        prev ? { ...prev, state: 'scored', result, questions: [] } : prev);
      void queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_EXAMS_KEY });
    },
    onError: (e) => { void alertAsync({ title: 'Could not submit', message: getErrorMessage(e) }); },
  });

  const tapOption = (attemptQuestionId: string, presentationOptionId: string) => {
    // Past the deadline the paper is frozen — the server refuses late saves, so
    // tapping must not fire a doomed autosave.
    if (data?.expired) return;
    setLocalPicks((m) => ({ ...m, [attemptQuestionId]: presentationOptionId }));
    save.mutate({ attemptId: attemptId!, attemptQuestionId, presentationOptionId });
  };

  const confirmSubmit = async () => {
    // Past the deadline there is nothing to reconsider — record directly.
    if (data?.expired) { submit.mutate(); return; }
    const unanswered = questions.length - answeredCount;
    const ok = await confirmAsync({
      title: 'Submit your exam?',
      message: unanswered > 0
        ? `You still have ${unanswered} unanswered question${unanswered === 1 ? '' : 's'}. Once you submit, the score is final and cannot be changed.`
        : 'All questions are answered. Once you submit, the score is final and cannot be changed.',
      confirmLabel: 'Submit',
      cancelLabel: 'Keep working',
    });
    if (ok) submit.mutate();
  };

  const showResult = !!data && (!!data.result || (data.state !== 'in_progress' && questions.length === 0));
  const pct = questions.length > 0 ? Math.round((answeredCount / questions.length) * 100) : 0;

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title="Exam"
        onBack={() => router.replace('/film-academy/exams')}
        onBell={() => router.push('/notifications')}
      />

      {isLoading && (
        <View style={[base.empty, styles.state]}>
          <ActivityIndicator color={T.primary} />
          <Text style={styles.stateText}>Opening your exam…</Text>
        </View>
      )}

      {!!error && !isLoading && (
        <View style={[base.empty, styles.state]}>
          <Text style={styles.stateText}>Could not load this exam.</Text>
          <Pressable onPress={() => refetch()} hitSlop={10} accessibilityRole="button" style={styles.linkTap}>
            <Text style={base.link}>Try again</Text>
          </Pressable>
        </View>
      )}

      {!isLoading && !error && showResult && data?.result && (
        <>
          <ScrollView contentContainerStyle={styles.scroll}>
            <View style={base.body}>
              <ResultView result={data.result} />
            </View>
          </ScrollView>

          <StickyBar>
            <Button
              title="Back to exams"
              onPress={() => router.replace('/film-academy/exams')}
              testID="film-academy-attempt-back"
            />
          </StickyBar>
        </>
      )}

      {!isLoading && !error && data?.state === 'in_progress' && questions.length > 0 && (
        <>
          <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
            <View style={base.body}>
              <Text accessibilityRole="header" style={base.title}>Your exam</Text>
              <Spacer h={8} />

              {data.expired && (
                <>
                  <Notice tone="warn" text="Time is up — your answers are frozen. Submit to record your result." />
                  <Spacer h={14} />
                </>
              )}

              {questions.map((q, idx) => {
                const picked = pickOf(q.attemptQuestionId);
                return (
                  <View key={q.attemptQuestionId} style={styles.question}>
                    <Text style={base.muted}>
                      Question {idx + 1} of {questions.length} · {q.points} pt{q.points === 1 ? '' : 's'}
                    </Text>
                    <Text style={styles.stem}>{q.stem}</Text>
                    {q.options.map((o) => (
                      <ChoiceRow
                        key={o.presentationOptionId}
                        label={o.text}
                        selected={picked === o.presentationOptionId}
                        onPress={() => tapOption(q.attemptQuestionId, o.presentationOptionId)}
                        // A frozen paper carries real disabled state, not a dim veil: the
                        // server refuses a late save, and the stem keeps its contrast.
                        disabled={data.expired}
                      />
                    ))}
                  </View>
                );
              })}
            </View>
          </ScrollView>

          <StickyBar>
            {/* The clock rides in the dock, above the one action, so it stays on screen
                however long the paper gets — the server refuses a submit past the
                deadline, so hiding it in the scroll body would strand the learner. */}
            <View style={base.between}>
              <Text style={[base.muted, base.flex]}>
                {timeUp ? 'Time up' : `Time left ${timeText}`} · {answeredCount} of {questions.length} answered · answers save as you tap
              </Text>
              <Text style={styles.pct}>{pct}%</Text>
            </View>
            <ProgressMeter value={answeredCount} max={questions.length} />
            <Button
              title={submit.isPending ? 'Submitting…' : 'Submit exam'}
              onPress={() => { void confirmSubmit(); }}
              disabled={submit.isPending}
              testID="film-academy-attempt-submit"
            />
          </StickyBar>
        </>
      )}
    </SafeAreaView>
  );
}

// Screen-local only for what the prototype never drew: the rhythm between questions
// (a hairline, as in its row lists), the question prompt as prose at the body size
// without the design's `para` block margins, and the dock meter's inline percent.
const styles = StyleSheet.create({
  scroll:    { flexGrow: 1, paddingBottom: 24 },
  state:     { paddingTop: 48, paddingHorizontal: 18 },
  stateText: { ...base.muted, textAlign: 'center' },
  linkTap:   { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  pct:       { fontSize: 12, fontWeight: '700', color: T.primary },
  question:  {
    paddingBottom: 16,
    marginBottom: 16,
    borderBottomWidth: 1,
    borderColor: T.border,
    gap: 2,
  },
  stem:      { ...base.para, marginTop: 6, marginBottom: 10 },
});
