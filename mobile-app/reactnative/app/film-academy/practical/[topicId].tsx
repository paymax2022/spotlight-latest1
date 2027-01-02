// A NATIVE practical assessment screen: the brief, the rubric, the learner's own
// evidence and the reviewer's grade.
//
// Nothing here decides eligibility or the pass mark. The server says whether the
// learner can submit, freezes the rubric at submission, and computes the score.
// The screen therefore mirrors `eligibility` verbatim and shows the reviewer's
// feedback instead of inventing a result.
//
// DESIGN: the prototype's `assignment` page (App.js:77) — an exercise chip, the
// brief title, the task in `para`, the assessment criteria inside a `box`, the
// file/link affordance as a secondary button, and the submit CTA docked in the
// sticky bar, disabled until the work is valid.

import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, Pressable, TextInput, ActivityIndicator,
  Alert, RefreshControl, Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { goBack } from '@/lib/navigation';
import {
  FILM_ACADEMY_PATH_KEY,
  filmAcademyPracticalKey,
  filmAcademyTopicKey,
  getPractical,
  savePracticalDraft,
  submitPractical,
} from '@/features/filmAcademy/api';
import { Lecture } from '@/features/filmAcademy/Lecture';
import { useMasteryEvents } from '@/features/filmAcademy/useMasteryEvents';
import { getErrorMessage } from '@/utils/errorMapper';
import { topicStateColor } from '@/features/filmAcademy/topicState';
import {
  Button, Chip, Notice, Spacer, StatePill, StickyBar, StudioHeader, Tile,
} from '@/features/filmAcademy/components';
import { Glyph } from '@/features/filmAcademy/icons';
import { T, base } from '@/features/filmAcademy/studio';
import type {
  FilmPracticalAssessment,
  FilmPracticalSubmission,
} from '@/features/filmAcademy/types';

/** The app's failure accent, asked of the module that maps learner states — the
 *  studio palette has no red of its own (see `path.tsx`). */
const RETAKE = topicStateColor('REMEDIATION_REQUIRED');

function formatDate(value: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString();
}

function openLink(url: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  void Linking.openURL(url).catch(() => {});
}

function SubmittedEvidence({ submission }: { submission: FilmPracticalSubmission }) {
  return (
    <>
      {!!submission.submissionText && (
        <Text style={styles.submittedText} numberOfLines={8}>{submission.submissionText}</Text>
      )}
      {!!submission.mediaUrl && (
        <PressableLink url={submission.mediaUrl} label="View submitted media" />
      )}
      {!!submission.mediaNote && (
        <Text style={base.muted}>{submission.mediaNote}</Text>
      )}
    </>
  );
}

function PressableLink({ url, label }: { url: string; label: string }) {
  return (
    <Pressable
      onPress={() => openLink(url)}
      style={styles.linkRow}
      accessibilityRole="link"
      hitSlop={8}
    >
      <Glyph name="resources" size={15} color={T.pressed} />
      <Text style={base.link}>{label}</Text>
    </Pressable>
  );
}

function GradedAttempt({
  submission,
  assessment,
}: {
  submission: FilmPracticalSubmission;
  assessment: FilmPracticalAssessment;
}) {
  const rubric = submission.rubricSnapshot.length > 0 ? submission.rubricSnapshot : assessment.rubric;
  const labels = new Map(rubric.map((criterion) => [criterion.id, criterion.label]));
  return (
    <View style={styles.historyCard}>
      <View style={base.between}>
        <Text style={base.label}>Attempt {submission.attemptNumber}</Text>
        {submission.passed
          ? <StatePill label="Passed" accent={T.green} fill={T.enrolledBg} />
          : <StatePill label="Not passed" accent={RETAKE} />}
      </View>
      <Text style={base.muted}>
        {submission.earnedPoints ?? 0} of {submission.possiblePoints ?? 0} points ·{' '}
        {Math.round(submission.percentage ?? 0)}% · graded {formatDate(submission.gradedAt)}
      </Text>
      {submission.rubricScores.map((score) => (
        <View key={score.criterionId} style={styles.scoreRow}>
          <View style={base.flex}>
            <Text style={base.label}>{labels.get(score.criterionId) ?? score.criterionId}</Text>
            {!!score.comment && <Text style={base.muted}>{score.comment}</Text>}
          </View>
          <Text style={base.label}>{score.points} pts</Text>
        </View>
      ))}
      {!!submission.feedback && (
        <View style={base.notice}>
          <Text style={base.itemTitle}>Reviewer feedback</Text>
          <Text style={base.noticeText}>{submission.feedback}</Text>
        </View>
      )}
      <SubmittedEvidence submission={submission} />
    </View>
  );
}

export default function FilmAcademyPracticalScreen() {
  const { topicId } = useLocalSearchParams<{ topicId: string }>();
  const queryClient = useQueryClient();

  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: filmAcademyPracticalKey(topicId ?? ''),
    queryFn: () => getPractical(topicId!),
    enabled: !!topicId,
  });

  useMasteryEvents(!!data);

  const [text, setText] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [mediaNote, setMediaNote] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const hydratedDraft = useRef<string | null>(null);

  const draft = data?.submissions.find((submission) => submission.status === 'draft') ?? null;
  const inReview = data?.submissions.find((submission) => submission.status === 'submitted') ?? null;
  const graded = (data?.submissions ?? []).filter((submission) => submission.status === 'graded');
  const passing = graded.find((submission) => submission.passed === true) ?? null;
  const assessment = data?.assessment ?? null;

  useEffect(() => {
    if (!draft || hydratedDraft.current === draft.id) return;
    hydratedDraft.current = draft.id;
    setText(draft.submissionText);
    setMediaUrl(draft.mediaUrl);
    setMediaNote(draft.mediaNote);
  }, [draft]);

  const invalidate = async (id: string) => {
    await queryClient.invalidateQueries({ queryKey: filmAcademyPracticalKey(id) });
    await queryClient.invalidateQueries({ queryKey: filmAcademyTopicKey(id) });
    await queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_PATH_KEY });
  };

  const save = useMutation({
    mutationFn: () =>
      savePracticalDraft(topicId!, {
        submissionText: text,
        mediaUrl: mediaUrl.trim(),
        mediaNote: mediaNote.trim(),
      }),
    onSuccess: async (submission) => {
      hydratedDraft.current = submission.id;
      setFormError(null);
      setNotice('Draft saved on the server. You can come back and finish it later.');
      await invalidate(topicId!);
    },
    onError: (e) => {
      setNotice(null);
      setFormError(getErrorMessage(e));
    },
  });

  const submit = useMutation({
    mutationFn: async () => {
      // Persist the current edits first: the reviewer must see exactly what the
      // learner sees, not an older saved draft.
      const submission = await savePracticalDraft(topicId!, {
        submissionText: text,
        mediaUrl: mediaUrl.trim(),
        mediaNote: mediaNote.trim(),
      });
      hydratedDraft.current = submission.id;
      return submitPractical(topicId!, submission.id);
    },
    onSuccess: async () => {
      setFormError(null);
      setNotice('Submitted for review. Your grade and feedback will appear here.');
      await invalidate(topicId!);
    },
    onError: (e) => {
      setNotice(null);
      setFormError(getErrorMessage(e));
    },
  });

  const confirmSubmit = () => {
    setFormError(null);
    setNotice(null);
    if (!text.trim() && !mediaUrl.trim()) {
      setFormError('Add your written work or an https link to the media you produced before submitting.');
      return;
    }
    if (mediaUrl.trim() && !/^https?:\/\//i.test(mediaUrl.trim())) {
      setFormError('The media link must start with http:// or https://.');
      return;
    }
    Alert.alert(
      'Submit for review?',
      'The rubric and pass mark are fixed when you submit, and this attempt can no longer be edited.',
      [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Submit', onPress: () => submit.mutate() },
      ],
    );
  };

  const busy = save.isPending || submit.isPending;
  const canSubmit = data?.eligibility.canSubmit === true && !inReview && !passing;
  const reason = data?.eligibility.reason ?? null;
  const showForm = !!data && !passing && !inReview && canSubmit;

  const status = passing
    ? { label: 'Passed', tint: T.enrolledBg, color: T.green }
    : inReview
      ? { label: 'In review', tint: T.lavender, color: T.purple }
      : assessment?.active
        ? { label: 'Practical required', tint: T.lavender, color: T.purple }
        : { label: 'Not open', tint: T.locked, color: T.muted };

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title="Assignment"
        onBack={() => goBack('/film-academy/learn')}
        onBell={() => router.push('/notifications')}
      />

      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={T.primary} />
        }
      >
        {isLoading && (
          <View style={base.empty}>
            <ActivityIndicator color={T.primary} />
            <Text style={styles.stateText}>Opening the practical assessment…</Text>
          </View>
        )}

        {!!error && !isLoading && (
          <View style={base.empty}>
            <Text style={styles.stateText}>
              This practical could not be opened. It may not be part of your programme,
              or the academy is still preparing it.
            </Text>
            <Button
              title="Back to the topic"
              variant="secondary"
              onPress={() => router.replace(`/film-academy/topic/${topicId ?? ''}` as never)}
            />
          </View>
        )}

        {!!data && (
          <View style={base.body}>
            <Chip label="Practical exercise" icon="assignments" />
            <Spacer h={10} />
            <Text accessibilityRole="header" style={base.title}>{assessment?.title ?? 'Practical assessment'}</Text>
            <Text style={base.muted}>{data.topicTitle}</Text>
            <Spacer />

            {!assessment && (
              <View style={base.box}>
                <View style={base.row}>
                  <Tile name="locked" size={32} color={T.muted} background={T.locked} />
                  <View style={base.flex}>
                    <Text style={base.itemTitle}>Not open yet</Text>
                    <Text style={base.muted}>
                      {reason
                        || 'The academy has not published a practical assessment for this topic yet.'}
                    </Text>
                  </View>
                </View>
              </View>
            )}

            {!!assessment && (
              <>
                <View style={base.between}>
                  <StatePill label={status.label} accent={status.color} fill={status.tint} />
                  <Text style={base.muted}>
                    Pass mark {assessment.passPercent}% · {data.eligibility.attemptsUsed} of{' '}
                    {assessment.maxAttempts} attempts used
                  </Text>
                </View>

                <Spacer />
                <View style={base.box}>
                  <Text accessibilityRole="header" style={base.section}>Your brief</Text>
                  <Spacer h={6} />
                  <Lecture markdown={assessment.briefMarkdown} />
                  {!!assessment.submissionInstructions && (
                    <Text style={base.muted}>{assessment.submissionInstructions}</Text>
                  )}
                </View>

                <Spacer />
                {/* The prototype's `box` around the assessment criteria (App.js:77):
                    the rubric is the grade contract, so it sits in one frame. */}
                <View style={base.box}>
                  <Text accessibilityRole="header" style={base.section}>How your work is marked</Text>
                  <Spacer h={6} />
                  <Text style={[base.muted, styles.rubricIntro]}>
                    A reviewer scores every line. Passing needs {assessment.passPercent}% or more;
                    the server adds the points and decides the result.
                  </Text>
                  {assessment.rubric.map((criterion) => (
                    <View key={criterion.id} style={base.summaryRow}>
                      <View style={base.flex}>
                        <Text style={base.label}>{criterion.label}</Text>
                        {!!criterion.description && (
                          <Text style={base.muted}>{criterion.description}</Text>
                        )}
                      </View>
                      <Text style={base.label}>{criterion.maxPoints} pts</Text>
                    </View>
                  ))}
                </View>
              </>
            )}

            {!!passing && (
              <>
                <Spacer />
                <View style={[base.notice, styles.passBox]}>
                  <View style={base.row}>
                    <Glyph name="done" size={18} color={T.green} />
                    <Text style={[base.itemTitle, styles.passTitle]}>Practical passed</Text>
                  </View>
                  <Text style={base.noticeText}>
                    {passing.earnedPoints} of {passing.possiblePoints} points ·{' '}
                    {Math.round(passing.percentage ?? 0)}% · graded {formatDate(passing.gradedAt)}.
                    {data.eligibility.passed
                      ? ' This requirement is complete.'
                      : ''}
                  </Text>
                  {!!passing.feedback && (
                    <Text style={base.noticeText}>{passing.feedback}</Text>
                  )}
                </View>
              </>
            )}

            {!passing && !!inReview && (
              <>
                <Spacer />
                <View style={base.box}>
                  <Text accessibilityRole="header" style={base.section}>With a reviewer</Text>
                  <Spacer h={6} />
                  <Text style={base.muted}>
                    Attempt {inReview.attemptNumber} was submitted on {formatDate(inReview.submittedAt)}.
                    You will see the grade and feedback on this screen; the topic stays locked until
                    the practical is passed.
                  </Text>
                  <Spacer h={6} />
                  <SubmittedEvidence submission={inReview} />
                </View>
              </>
            )}

            {!passing && !inReview && !!reason && (
              <>
                <Spacer />
                <Notice tone="info" text={reason} />
              </>
            )}

            {showForm && (
              <View style={base.box}>
                <Text accessibilityRole="header" style={base.section}>
                  {draft ? 'Finish your submission' : 'Submit your work'}
                </Text>
                <Spacer h={6} />
                <Text style={base.muted}>
                  Write your work below, or paste an https link to the media you produced
                  (video, audio, photos). Add at least one of the two.
                </Text>
                <Spacer h={12} />

                <Text style={styles.inputLabel}>Written work</Text>
                <TextInput
                  value={text}
                  onChangeText={setText}
                  style={[styles.field, styles.textArea]}
                  multiline
                  textAlignVertical="top"
                  maxLength={20_000}
                  placeholder="Write your submission here…"
                  placeholderTextColor={T.muted}
                  accessibilityLabel="Written practical submission"
                />

                <Text style={styles.inputLabel}>Media link</Text>
                <TextInput
                  value={mediaUrl}
                  onChangeText={setMediaUrl}
                  style={styles.field}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  maxLength={2_000}
                  placeholder="https://…"
                  placeholderTextColor={T.muted}
                  accessibilityLabel="Link to your practical media"
                />

                <Text style={styles.inputLabel}>Media note (optional)</Text>
                <TextInput
                  value={mediaNote}
                  onChangeText={setMediaNote}
                  style={styles.field}
                  maxLength={2_000}
                  placeholder="What should the reviewer know about the link?"
                  placeholderTextColor={T.muted}
                  accessibilityLabel="Note about the media link"
                />

                {!!notice && (
                  <>
                    <Spacer h={12} />
                    <View accessibilityLiveRegion="polite">
                      <Notice tone="success" text={notice} />
                    </View>
                  </>
                )}
                {!!formError && (
                  <>
                    <Spacer h={12} />
                    <View accessibilityLiveRegion="polite">
                      <Notice tone="warn" text={formError} />
                    </View>
                  </>
                )}
              </View>
            )}

            {graded.length > 0 && !!assessment && (
              <>
                <Spacer />
                <Text accessibilityRole="header" style={base.section}>Your attempts</Text>
                <Spacer h={9} />
                <View style={styles.historyList}>
                  {graded.map((submission) => (
                    <GradedAttempt
                      key={submission.id}
                      submission={submission}
                      assessment={assessment}
                    />
                  ))}
                </View>
              </>
            )}

            <Spacer />
            <Button
              title="Back to the topic"
              variant="secondary"
              onPress={() => router.replace(`/film-academy/topic/${topicId ?? ''}` as never)}
            />
          </View>
        )}
      </ScrollView>

      {showForm && (
        <StickyBar>
          <Button
            title={submit.isPending ? 'Submitting…' : 'Submit for review'}
            onPress={confirmSubmit}
            disabled={busy}
            icon="upload"
          />
          <Button
            title={save.isPending ? 'Saving…' : 'Save draft'}
            variant="secondary"
            onPress={() => save.mutate()}
            disabled={busy}
          />
        </StickyBar>
      )}
    </SafeAreaView>
  );
}

// Screen-local only where the prototype has no rule: the field frame (the design
// has one text field, `search`, and this form stacks labelled ones), the nested
// attempt cards, and the success tint on the passed panel. Everything else — box,
// notice, summaryRow, enrolled pill, section / label / muted type — is `base`.
const styles = StyleSheet.create({
  scroll:      { paddingBottom: 8 },
  stateText:   { ...base.muted, textAlign: 'center' },

  rubricIntro: { marginBottom: 4 },

  passBox:     { backgroundColor: T.successBg, borderColor: T.successBorder, gap: 4 },
  passTitle:   { color: T.green, marginBottom: 0 },

  historyList: { gap: 12 },
  historyCard: { ...base.box, gap: 6 },
  scoreRow:    { ...base.summaryRow, alignItems: 'flex-start', gap: 10 },
  submittedText: { ...base.para, marginVertical: 4 },
  linkRow:     { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', minHeight: 44 },

  inputLabel:  { ...base.label, marginBottom: 6 },
  field:       { ...base.search, flexDirection: 'column', alignItems: 'stretch', gap: 6, marginBottom: 12 },
  textArea:    { minHeight: 160 },
});
