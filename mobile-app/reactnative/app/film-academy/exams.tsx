// A NATIVE screen. Every exam offered to this learner's programme, with attempts
// remaining and whether they may start it right now.
// SERVER-AUTHORITATIVE. This list carries NO questions and NO answer key — the
// draw, the shuffle, the deadline and the score all happen on the server when an
// attempt starts (PRD BK-10). Two distinct "closed" cases: (1) the feature flag is
// OFF, so /api/academy/exams 503s and this renders the load-failure state — the
// plane is simply not live yet; (2) the flag is ON but the learner is not yet
// exam-eligible, so the server 200s with locked+reason and the shared lockCopy
// renders the actionable lock below. Only case (2) is a "lock to explain".
// GATING MIRRORS THE SERVER. `canStart` and `blockerMessage` come straight from
// examEligibility, so the button a learner sees disabled is disabled for the exact
// reason the server would refuse the start — the app never invents its own gate.
// DESIGN: the prototype's classroom module list (App.js:71) is the index shape —
// `moduleList` of `module` rows with a 32px state tile, `itemTitle` and a muted
// detail line — and an opened row expands the `assignment`-page shape (App.js:76)
// beneath it: a kind chip, the title, the brief, and the facts in a `base.box`.

import React, { useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getExams,
  startExamAttempt,
  FILM_ACADEMY_EXAMS_KEY,
} from '@/features/filmAcademy/api';
import { lockCopy } from '@/features/filmAcademy/lockCopy';
import { getErrorMessage } from '@/utils/errorMapper';
import { gateRefusal, gateRefusalMessage } from '@/features/filmAcademy/moduleGate';
import { secureRandomId } from '@/lib/secureRandom';
import { T, base } from '@/features/filmAcademy/studio';
import {
  Button, Chip, EmptyState, Notice, RowItem, Spacer, StickyBar, StudioHeader, Tile,
} from '@/features/filmAcademy/components';
import { Glyph } from '@/features/filmAcademy/icons';
import type { FilmAcademyExamSummary } from '@/features/filmAcademy/types';

/** '45 min · Pass 60% · 1/3 attempts' — the one muted line the design gives a row. */
function rowDetail(exam: FilmAcademyExamSummary): string {
  const attempts = exam.maxAttempts > 0
    ? `${exam.attemptsUsed}/${exam.maxAttempts} attempts`
    : `${exam.attemptsUsed} attempts`;
  return `${exam.timeLimitMinutes} min · Pass ${exam.passMark}% · ${attempts}`;
}

function formatInstant(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

/** The opened row: the `assignment` page's frame around the facts and the gate. */
function ExamDetail({ exam, error }: { exam: FilmAcademyExamSummary; error: string | null }) {
  const attemptsLeft = exam.maxAttempts > 0 ? exam.maxAttempts - exam.attemptsUsed : null;
  return (
    <View style={styles.detail}>
      <View style={base.chips}>
        <Chip label={exam.kind} />
      </View>
      <Text accessibilityRole="header" style={base.section}>{exam.title}</Text>
      {!!exam.description && <Text style={base.para}>{exam.description}</Text>}

      <View style={base.box}>
        <RowItem label="Time limit" value={`${exam.timeLimitMinutes} min`} />
        <RowItem label="Pass mark" value={`${exam.passMark}%`} />
        <RowItem
          label="Attempts"
          value={exam.maxAttempts > 0
            ? `${exam.attemptsUsed}/${exam.maxAttempts} used${attemptsLeft !== null ? ` · ${attemptsLeft} left` : ''}`
            : `${exam.attemptsUsed} used`}
        />
        {(exam.opensAt || exam.closesAt) && (
          <RowItem
            label="Available"
            value={exam.opensAt
              ? `Opens ${formatInstant(exam.opensAt)}`
              : `Open now${exam.closesAt ? ` · closes ${formatInstant(exam.closesAt)}` : ''}`}
          />
        )}
      </View>

      {!exam.canStart && (
        <>
          <Spacer h={12} />
          <Notice tone="info" text={exam.blockerMessage || 'Not available right now.'} />
        </>
      )}

      {!!error && (
        <>
          <Spacer h={12} />
          {/* The kit Notice carries the alert role; the live region rides on the
              wrapper so a refusal is still announced on a screen reader. */}
          <View accessibilityLiveRegion="polite">
            <Notice tone="warn" text={error} />
          </View>
        </>
      )}
    </View>
  );
}

export default function FilmAcademyExamsScreen() {
  const queryClient = useQueryClient();
  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: FILM_ACADEMY_EXAMS_KEY,
    queryFn: getExams,
  });

  const exams = data?.exams ?? [];
  const lock = lockCopy(data?.reason);

  // One opened row at a time — the design shows a single brief, not a wall of them.
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<{ id: string; message: string } | null>(null);

  const activeId = openId ?? exams.find((e) => e.canStart)?.id ?? exams[0]?.id ?? null;
  const active = exams.find((e) => e.id === activeId) ?? null;

  const start = async () => {
    if (!active) return;
    setBusy(true);
    setStartError(null);
    try {
      // A fresh key per tap. startExamAttempt is idempotent on the SERVER side for
      // the same key, so a genuine double-submit of THIS tap can't spend two
      // attempts, while a deliberate re-start after a refusal draws cleanly.
      const attempt = await startExamAttempt(active.id, secureRandomId());
      await queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_EXAMS_KEY });
      router.push(`/film-academy/exams/${attempt.attemptId}` as never);
    } catch (e) {
      // A module checkpoint quiz refused by the module gate gets plain copy, and
      // the list is refreshed so the row shows the server's blocker instead.
      const refusal = gateRefusal(e);
      setStartError({
        id: active.id,
        message: refusal ? gateRefusalMessage(refusal) : getErrorMessage(e),
      });
      if (refusal) void queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_EXAMS_KEY });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader onBell={() => router.push('/notifications')} />
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={T.primary} />}
      >
        <View style={base.body}>
          <Text accessibilityRole="header" style={base.title}>Exams</Text>
          <Text style={base.muted}>Every paper your academy has opened for you.</Text>
          <Spacer />

          {isLoading && (
            <View style={base.empty}>
              <ActivityIndicator color={T.primary} />
              <Text style={styles.stateText}>Loading your exams…</Text>
            </View>
          )}

          {!!error && !isLoading && (
            <View style={base.empty}>
              <Text style={styles.stateText}>Could not load your exams.</Text>
              <Pressable onPress={() => refetch()} hitSlop={10} accessibilityRole="button" style={styles.linkTap}>
                <Text style={base.link}>Try again</Text>
              </Pressable>
            </View>
          )}

          {!isLoading && !error && data?.locked && (
            <EmptyState
              title={lock.title}
              body={lock.detail}
              icon={<Tile name="locked" size={64} />}
            />
          )}

          {!isLoading && !error && !data?.locked && exams.length === 0 && (
            <EmptyState
              title="No exams yet"
              body="No exams have been published for your programme yet. They will appear here once your academy opens them."
            />
          )}

          {!isLoading && !error && !data?.locked && exams.length > 0 && (
            <View style={base.moduleList}>
              {exams.map((exam) => {
                const opened = exam.id === activeId;
                return (
                  <React.Fragment key={exam.id}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: opened }}
                      onPress={() => setOpenId(exam.id)}
                      style={[base.module, opened && styles.moduleOpen]}
                    >
                      <Tile
                        size={32}
                        background={exam.canStart ? T.lavender : T.locked}
                        icon={(
                          <Glyph
                            name={exam.canStart ? 'play' : 'locked'}
                            size={20}
                            color={exam.canStart ? T.primary : T.muted}
                          />
                        )}
                      />
                      <View style={base.flex}>
                        <Text style={base.itemTitle}>{exam.title}</Text>
                        <Text style={base.muted}>{rowDetail(exam)}</Text>
                      </View>
                      <Glyph name="next" size={16} color={T.muted} />
                    </Pressable>
                    {opened && (
                      <ExamDetail
                        exam={exam}
                        error={startError?.id === exam.id ? startError.message : null}
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>

      {!isLoading && !error && data?.locked && lock.cta && (
        <StickyBar>
          <Button title={lock.cta.label} onPress={() => router.push(lock.cta!.route as never)} />
        </StickyBar>
      )}

      {!isLoading && !error && !data?.locked && !!active && (
        <StickyBar>
          <Button
            title={busy ? 'Starting…' : 'Start exam'}
            onPress={() => { void start(); }}
            disabled={!active.canStart || busy}
          />
        </StickyBar>
      )}
    </SafeAreaView>
  );
}

// Screen-local only where the prototype has no rule: the opened cell continues the
// active-row tint (`moduleActiveBg`) and drops its own hairline so the list still
// reads as one bordered stack.
const styles = StyleSheet.create({
  scroll:      { paddingBottom: 24 },
  stateText:   { ...base.muted, textAlign: 'center' },
  // The design's own link is text-sized; padding brings the touch box to 44.
  linkTap:     { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  moduleOpen:  { backgroundColor: T.moduleActiveBg, borderBottomWidth: 0 },
  detail:      {
    backgroundColor: T.moduleActiveBg,
    paddingHorizontal: 12,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderColor: T.border,
  },
});
