// A NATIVE topic screen: the teaching article, approved media, learning
// outcomes and the mastery quiz for ONE topic.
//
// HONEST BY CONSTRUCTION. The article and every media URL are withheld by the
// server until the topic passes its publication gate (approved article, reviewed
// media, rights, accessibility). When they are withheld this screen says why
// instead of rendering an empty lesson. The quiz button mirrors the server's
// canStartQuiz decision and never invents an unlock.
//
// THE QUIZ IS A SEPARATE, SERVER-AUTHORITATIVE ATTEMPT. Starting it draws an
// immutable form on the server; this screen only navigates to the runner.
//
// DESIGN: the prototype's `detail` page (App.js:58) gives the top — a full-bleed
// still with bottom radii, then the page title, a chip row, the prose, and the
// rows below; the classroom's module list (App.js:71) gives the section stacks.
// Sections stay stacked rather than tabbed: this page's panels are gated
// independently, and hiding one behind a tab would hide the reason it is closed.

import React, { useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, Image, Linking,
  RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { goBack } from '@/lib/navigation';
import {
  getTopic,
  getPractical,
  startTopicQuiz,
  filmAcademyTopicKey,
  filmAcademyPracticalKey,
  FILM_ACADEMY_PATH_KEY,
} from '@/features/filmAcademy/api';
import { useMasteryEvents } from '@/features/filmAcademy/useMasteryEvents';
import {
  topicStateColor,
  topicStateLabel,
  topicStateQuizPassed,
} from '@/features/filmAcademy/topicState';
import { Lecture } from '@/features/filmAcademy/Lecture';
import { InlineVideo } from '@/features/filmAcademy/InlineVideo';
import { getErrorMessage } from '@/utils/errorMapper';
import { secureRandomId } from '@/lib/secureRandom';
import {
  Button, Chip, Notice, Photo, Spacer, StatePill, StudioHeader, Tile,
} from '@/features/filmAcademy/components';
import { Glyph } from '@/features/filmAcademy/icons';
import { T, base } from '@/features/filmAcademy/studio';
import type { FilmTopicDetail, FilmTopicMediaAsset, FilmPracticalView } from '@/features/filmAcademy/types';

/** See `path.tsx`: the studio palette carries no failure tint, so the one accent
 *  a failing topic wears comes from the module that maps learner states. */
const RETAKE = topicStateColor('REMEDIATION_REQUIRED');

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A two-line verdict panel: the design's notice box, the state accent on the
 *  headline line, the detail in the notice's own 12/19 copy. */
function ResultPanel({ ok, title, detail }: { ok: boolean; title: string; detail: string }) {
  return (
    <View style={[base.notice, !ok && styles.panelFail]}>
      <Text style={[base.itemTitle, { color: ok ? T.green : RETAKE }]}>{title}</Text>
      <Text style={base.noticeText}>{detail}</Text>
    </View>
  );
}

function MediaAsset({ asset }: { asset: FilmTopicMediaAsset }) {
  const title = asset.instructions || asset.mediaType;
  if (asset.mediaType === 'photo_or_diagram') {
    return (
      <View style={styles.mediaCard}>
        <Text style={base.itemTitle}>{title}</Text>
        <Image
          source={{ uri: asset.url }}
          style={styles.mediaImage}
          resizeMode="cover"
          accessibilityLabel={asset.altText || title}
        />
        {!!asset.altText && <Text style={base.muted}>{asset.altText}</Text>}
      </View>
    );
  }
  if (asset.mediaType === 'teaching_video' || asset.mediaType === 'comparison_clip') {
    return (
      <View style={styles.mediaCard}>
        <InlineVideo url={asset.url} label={title} />
        {!!asset.captionsUrl && (
          <Pressable
            onPress={() => void Linking.openURL(asset.captionsUrl).catch(() => {})}
            style={styles.mediaLink}
            accessibilityRole="link"
            hitSlop={8}
          >
            <Glyph name="resources" size={15} color={T.pressed} />
            <Text style={base.link}>Captions</Text>
          </Pressable>
        )}
        {!!asset.transcript && (
          <Text style={base.muted} numberOfLines={8}>{asset.transcript}</Text>
        )}
      </View>
    );
  }
  return (
    <Pressable
      onPress={() => void Linking.openURL(asset.url).catch(() => {})}
      style={({ pressed }) => [styles.mediaCard, styles.mediaRow, pressed && styles.pressed]}
      accessibilityRole="link"
    >
      <Tile name="play" size={32} />
      <View style={base.flex}>
        <Text style={base.itemTitle}>{title}</Text>
        <Text style={base.muted}>
          {asset.mediaType.toUpperCase()} — opens outside Spotlight
        </Text>
      </View>
      <Glyph name="arrow" size={17} color={T.muted} />
      {!!asset.transcript && (
        <Text style={styles.transcript} numberOfLines={6}>{asset.transcript}</Text>
      )}
    </Pressable>
  );
}

function QuizSection({ topic }: { topic: FilmTopicDetail }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const start = useMutation({
    mutationFn: () => startTopicQuiz(topic.topicId, secureRandomId()),
    onSuccess: async (attempt) => {
      await queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_PATH_KEY });
      await queryClient.invalidateQueries({ queryKey: filmAcademyTopicKey(topic.topicId) });
      router.push(`/film-academy/topic-attempt/${attempt.attemptId}` as never);
    },
    onError: (e) => setError(getErrorMessage(e)),
  });

  const passed = topicStateQuizPassed(topic.state);
  const color = topicStateColor(topic.state);

  return (
    <View style={base.box}>
      <View style={base.row}>
        <Tile name="certificate" size={32} />
        <View style={base.flex}>
          <Text style={styles.headTitle}>Mastery check</Text>
          <Text style={base.muted}>
            {topic.drawCount} questions · pass mark {topic.quizMinimumPercent}% · exact arithmetic
          </Text>
        </View>
        {/* The kit owns the pill and its `${accent}20` wash; the row centres it,
            exactly as `classBanner` centres the design's own `Enrolled` pill. */}
        <StatePill label={topicStateLabel(topic.state)} accent={color} />
      </View>

      {passed && (
        <ResultPanel
          ok
          title={topic.state === 'MASTERED' ? 'Topic mastered' : 'Quiz passed — hold open'}
          detail={`Best score ${Math.round(topic.bestScore ?? 0)}% · ${topic.attemptsCount} attempt${
            topic.attemptsCount === 1 ? '' : 's'}${
            topic.masteredAt ? ` · mastered ${formatDate(topic.masteredAt)}` : ''}`}
        />
      )}

      {passed && topic.state === 'PASSED' && (
        <Text style={base.muted}>
          A practical or review hold must be cleared before the next topic unlocks.
        </Text>
      )}

      {!passed && topic.lastResult && (
        <ResultPanel
          ok={false}
          title={`${topic.lastResult.percentage}% — below ${topic.lastResult.threshold}%`}
          detail={`${topic.lastResult.earnedPoints} of ${topic.lastResult.possiblePoints} points on ${
            formatDate(topic.lastResult.submittedAt)}. Revise the article and retake the quiz.`}
        />
      )}

      {topic.canStartQuiz ? (
        <>
          <Button
            title={start.isPending
              ? 'Starting…'
              : topic.state === 'IN_PROGRESS'
                ? 'Resume quiz'
                : topic.state === 'REMEDIATION_REQUIRED'
                  ? 'Retake quiz'
                  : 'Start quiz'}
            onPress={() => { setError(null); start.mutate(); }}
            disabled={start.isPending}
          />
          <Text style={base.muted}>
            Your answers save as you go. The timer and the score run on the server —
            leaving this screen does not pause the attempt.
          </Text>
        </>
      ) : !passed ? (
        <Notice tone="info" text={topic.blockerMessage || 'This topic quiz is not open yet.'} />
      ) : null}

      {!!error && (
        // The kit Notice carries the alert role; the live region rides on the
        // wrapper so a refusal is still announced on a screen reader.
        <View accessibilityLiveRegion="polite">
          <Notice tone="warn" text={error} />
        </View>
      )}
    </View>
  );
}

function PracticalSection({ practical }: { practical: FilmPracticalView }) {
  const assessment = practical.assessment;
  if (!assessment) return null;
  const { eligibility } = practical;
  const status = eligibility.passed
    ? { label: 'Passed', color: T.green, tint: T.enrolledBg }
    : eligibility.inReview
      ? { label: 'In review', color: topicStateColor('UNDER_REVIEW'), tint: T.lavender }
      : assessment.active
        ? { label: 'Required', color: T.muted, tint: T.locked }
        : { label: 'Not open', color: T.muted, tint: T.locked };

  return (
    <View style={base.box}>
      <View style={base.row}>
        <Tile name="assignments" size={32} />
        <View style={base.flex}>
          <Text style={styles.headTitle}>Practical assessment</Text>
          <Text style={base.muted}>{assessment.title}</Text>
        </View>
        <StatePill label={status.label} accent={status.color} fill={status.tint} />
      </View>

      <Text style={base.muted}>
        {eligibility.passed
          ? 'Your practical is passed. The topic completes once the quiz is also passed and no hold remains.'
          : eligibility.inReview
            ? 'Your work is with a reviewer. The grade and feedback will appear here.'
            : `A reviewer marks your work against a published rubric. Pass mark ${assessment.passPercent}% · ${eligibility.attemptsUsed} of ${assessment.maxAttempts} attempts used.`}
      </Text>

      <Button
        title={eligibility.passed
          ? 'View grade and feedback'
          : eligibility.inReview
            ? 'View submission'
            : eligibility.draftSubmissionId
              ? 'Continue practical'
              : 'Open practical'}
        variant={eligibility.passed ? 'secondary' : 'primary'}
        onPress={() => router.push(`/film-academy/practical/${practical.topicId}` as never)}
      />
    </View>
  );
}

export default function FilmAcademyTopicScreen() {
  const { topicId } = useLocalSearchParams<{ topicId: string }>();
  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: filmAcademyTopicKey(topicId ?? ''),
    queryFn: () => getTopic(topicId!),
    enabled: !!topicId,
  });

  // The practical is optional per topic: when none is configured, or the
  // assessment feature is off, the card is simply absent.
  const practicalQuery = useQuery({
    queryKey: filmAcademyPracticalKey(topicId ?? ''),
    queryFn: () => getPractical(topicId!),
    enabled: !!topicId && !!data,
    retry: false,
  });

  useMasteryEvents(!!data);

  const color = data ? topicStateColor(data.state) : T.muted;
  const media = (data?.mediaAssets ?? []).filter((asset) => asset.published && !!asset.url);
  const scoredAttempts = data?.attempts ?? [];

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title={data?.title ?? 'Topic'}
        onBack={() => goBack('/film-academy/learn')}
        onBell={() => router.push('/notifications')}
      />

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={T.primary} />
        }
      >
        {isLoading && (
          <View style={base.empty}>
            <ActivityIndicator color={T.primary} />
            <Text style={styles.stateText}>Opening the topic…</Text>
          </View>
        )}

        {!!error && !isLoading && (
          <View style={base.empty}>
            <Text style={styles.stateText}>
              This topic could not be opened. It may not be part of your programme,
              or the academy is still preparing it.
            </Text>
            <Button
              title="Back to my path"
              variant="secondary"
              onPress={() => router.replace('/film-academy/path')}
            />
          </View>
        )}

        {!!data && (
          <>
            <Photo slot={data.topicId} style={styles.hero} />

            <View style={base.body}>
              {/* Title first, then its line, then the chips: `App.js:58` renders
                  `<Title>` as the first thing in the body and puts everything else
                  under it. An eyebrow above the heading is a different page's voice —
                  the prototype never stacks one. */}
              <Text accessibilityRole="header" style={base.title}>{data.title}</Text>
              <Text style={base.muted}>{data.stageLabel} · {data.courseTitle}</Text>

              <View style={base.chips}>
                <StatePill label={topicStateLabel(data.state)} accent={color} />
                <Chip label={`${data.approvedQuestionCount} approved questions`} icon="lessons" />
                <Chip label={`Pass ${data.quizMinimumPercent}%`} icon="check" />
              </View>

              {data.pilot && (
                <>
                  <Spacer h={12} />
                  <Notice
                    tone="warn"
                    text="Pilot delivery — this lesson and its questions have not completed faculty or SME review yet. Your work counts toward unlocking the next topic, but it cannot earn a certificate."
                  />
                </>
              )}

              {data.outcomes.length > 0 && (
                <>
                  <Spacer />
                  <View style={base.box}>
                    <Text accessibilityRole="header" style={base.section}>What you will be able to do</Text>
                    <Spacer h={4} />
                    {data.outcomes.map((outcome) => (
                      <View key={outcome.objective_id} style={styles.outcomeRow}>
                        <Text style={styles.outcomeId}>{outcome.objective_id}</Text>
                        <Text style={styles.outcomeText}>{outcome.description}</Text>
                      </View>
                    ))}
                  </View>
                </>
              )}

              <Spacer />
              {data.articleLocked || !data.article ? (
                <View style={base.box}>
                  <View style={base.row}>
                    <Tile name="locked" size={32} color={T.muted} background={T.locked} />
                    <View style={base.flex}>
                      <Text style={styles.headTitle}>The lesson is not open yet</Text>
                      <Text style={base.muted}>
                        {data.publicationBlockers[0]?.message
                          || data.blockerMessage
                          || 'This topic has not completed academic publication review.'}
                      </Text>
                    </View>
                  </View>
                  {data.publicationBlockers.length > 1 && (
                    <View style={styles.blockerList}>
                      {data.publicationBlockers.slice(1).map((blocker) => (
                        <Text key={blocker.code} style={base.muted}>· {blocker.message}</Text>
                      ))}
                    </View>
                  )}
                </View>
              ) : (
                <View style={base.box}>
                  <Lecture markdown={data.article} />
                </View>
              )}

              {media.length > 0 && (
                <>
                  <Spacer />
                  <Text accessibilityRole="header" style={base.section}>Teaching media</Text>
                  <Spacer h={9} />
                  <View style={base.moduleList}>
                    {media.map((asset) => <MediaAsset key={asset.assetId} asset={asset} />)}
                  </View>
                </>
              )}

              {data.holds.length > 0 && (
                <>
                  <Spacer />
                  <View style={[base.notice, styles.panelFail]}>
                    <Text style={[base.itemTitle, styles.failText]}>Academic hold</Text>
                    {data.holds.map((hold, index) => (
                      <Text key={`${hold.type}-${index}`} style={styles.holdReason}>
                        {hold.reason}
                      </Text>
                    ))}
                    <Text style={base.noticeText}>
                      A tutor or academy admin must clear this hold before the next topic opens.
                    </Text>
                  </View>
                </>
              )}

              <Spacer />
              <QuizSection topic={data} />

              {practicalQuery.data && (
                <>
                  <Spacer />
                  <PracticalSection practical={practicalQuery.data} />
                </>
              )}

              {scoredAttempts.length > 0 && (
                <>
                  <Spacer />
                  <Text accessibilityRole="header" style={base.section}>Your attempts</Text>
                  <Spacer h={9} />
                  <View style={base.box}>
                    {scoredAttempts.map((attempt) => (
                      <View key={attempt.attemptId} style={base.summaryRow}>
                        <View style={base.flex}>
                          <Text style={base.label}>
                            {attempt.earnedPoints} of {attempt.possiblePoints} points
                          </Text>
                          <Text style={base.muted}>
                            {formatDate(attempt.submittedAt)} · pass mark {attempt.threshold}%
                          </Text>
                        </View>
                        {attempt.passed
                          ? <StatePill label="Passed" accent={T.green} fill={T.enrolledBg} />
                          : <StatePill label="Not passed" accent={RETAKE} />}
                      </View>
                    ))}
                  </View>
                </>
              )}

              {data.nextTopicId && data.state === 'MASTERED' && (
                <>
                  <Spacer />
                  <Button
                    title="Next topic"
                    icon="arrow"
                    onPress={() => router.push(`/film-academy/topic/${data.nextTopicId}` as never)}
                  />
                </>
              )}

              <Spacer />
              <Button
                title="Back to my path"
                variant="secondary"
                onPress={() => router.replace('/film-academy/path')}
              />
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

// Screen-local only where the prototype has no rule: the hero height/radii come
// from App.js:58 (205 / 15) but `base.hero` is the home page's 249px variant, and
// the failure panel keeps the notice box shape with the app's own retake accent.
// State pills, chip rows, tiles and prose all come from the kit.
const styles = StyleSheet.create({
  scroll:      { paddingBottom: 24 },
  stateText:   { ...base.muted, textAlign: 'center' },
  hero:        { height: 205, borderBottomLeftRadius: 15, borderBottomRightRadius: 15 },

  headTitle:   { ...base.label, marginBottom: 2 },
  pressed:     base.pressed,

  outcomeRow:  { gap: 2, paddingVertical: 8, borderTopWidth: 1, borderTopColor: T.border },
  outcomeId:   { ...base.muted, color: T.pressed, fontWeight: '700' },
  outcomeText: { ...base.para, marginVertical: 0, color: T.ink },

  mediaCard:   { backgroundColor: T.bg, padding: 12, gap: 8, borderBottomWidth: 1, borderColor: T.border },
  mediaRow:    { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  mediaImage:  { width: '100%', aspectRatio: 16 / 9, borderRadius: 11, backgroundColor: T.lavender },
  mediaLink:   { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', minHeight: 44 },
  transcript:  { ...base.muted, flexBasis: '100%' },

  panelFail:   { backgroundColor: `${RETAKE}0D`, borderColor: `${RETAKE}33`, gap: 4 },
  failText:    { color: RETAKE },
  holdReason:  { ...base.noticeText, color: RETAKE },
  blockerList: { gap: 2, marginTop: 6 },
});
