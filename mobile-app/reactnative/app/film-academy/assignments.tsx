// A NATIVE screen. Brief, submission, and the tutor's grade in one place, so a
// learner never has to remember what they sent.
// A graded assignment is read-only here AND on the server: resubmitting would
// erase the tutor's score and feedback, so the form is not offered at all.
// PAGINATED. The list used to render every assignment a learner had ever been
// set, in one response and one render. A cohort's brief list grows all term, so
// both grew with it; pages of 10 are fetched as the learner asks for them.
// PARTS. An assignment may be delivered in parts, each scheduled in a programme
// week (week 1-4). Each part is submitted on its own, so a learner who sends
// week 1 and later sends week 2 keeps both — before this the single
// (assignment, learner) submission row meant the second upload overwrote the
// first. An assignment with NO parts renders and submits exactly as before.
// DESIGN: the brief list is the prototype's classroom module list (App.js:71) —
// `moduleList` of `module` rows, a 32px tile whose fill carries the state, the
// title in `itemTitle` and the due line muted. Opening a row expands the
// `assignment` page (App.js:76): chip, headline, brief, criteria box, submission.

import React, { useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TextInput, Pressable, ActivityIndicator,
  RefreshControl, Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import {
  getAssignments,
  submitAssignment,
  submitAssignmentPart,
  FILM_ACADEMY_ASSIGNMENTS_KEY,
} from '@/features/filmAcademy/api';
import { lockCopy } from '@/features/filmAcademy/lockCopy';
import { getErrorMessage } from '@/utils/errorMapper';
import { T, base } from '@/features/filmAcademy/studio';
import {
  Button, Chip, EmptyState, Notice, RowItem, Spacer, StickyBar, StudioHeader, Tile,
} from '@/features/filmAcademy/components';
import { Glyph } from '@/features/filmAcademy/icons';
import type {
  FilmAcademyAssignment,
  FilmAcademyAssignmentPart,
  FilmAcademySubmission,
} from '@/features/filmAcademy/types';

const PAGE_SIZE = 10;

function formatDate(iso: string | null): string {
  if (!iso) return 'No deadline';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'No deadline';
  return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Nothing sent yet, or parts still owed — the row the learner still has to act on. */
function needsWork(a: FilmAcademyAssignment): boolean {
  return a.parts.length > 0 ? !a.partsComplete : !a.submission;
}

/** Shared submission fields — identical for a whole assignment and for one part. */
function SubmissionFields({
  link, text, onLink, onText,
}: {
  link: string;
  text: string;
  onLink: (v: string) => void;
  onText: (v: string) => void;
}) {
  return (
    <View style={styles.form}>
      <Text style={base.label}>Link to your work</Text>
      <View style={base.search}>
        <TextInput
          value={link}
          onChangeText={onLink}
          placeholder="https://…"
          placeholderTextColor={T.muted}
          autoCapitalize="none"
          keyboardType="url"
          style={base.inputFlex}
        />
      </View>
      <Text style={base.label}>Or write your submission</Text>
      <TextInput
        value={text}
        onChangeText={onText}
        placeholder="Type your answer…"
        placeholderTextColor={T.muted}
        multiline
        style={styles.inputMultiline}
      />
    </View>
  );
}

function SubmittedLink({ submission }: { submission: FilmAcademySubmission | null }) {
  if (!submission?.submission_link) return null;
  return (
    <Pressable
      onPress={() => void Linking.openURL(submission.submission_link!).catch(() => {})}
      accessibilityRole="button"
      hitSlop={8}
      style={styles.linkRow}
    >
      <Glyph name="resources" size={16} color={T.pressed} />
      <Text style={[base.link, styles.linkText]} numberOfLines={1}>{submission.submission_link}</Text>
    </Pressable>
  );
}

/** One week's deliverable inside a multi-part assignment. */
function PartRow({ part }: { part: FilmAcademyAssignmentPart }) {
  const queryClient = useQueryClient();
  const submission = part.submission;
  const graded = submission?.status === 'graded';

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState(submission?.submission_link ?? '');
  const [text, setText] = useState(submission?.submission_text ?? '');

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await submitAssignmentPart({
        partId: part.id,
        submissionLink: link.trim() || undefined,
        submissionText: text.trim() || undefined,
      });
      await queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_ASSIGNMENTS_KEY });
      setOpen(false);
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const empty = !link.trim() && !text.trim();

  return (
    <View style={[base.box, styles.part]}>
      <View style={base.chips}>
        <Chip label={`Week ${part.week_number}`} icon="calendar" />
        {graded && (
          <Chip
            label={`${submission!.score}${part.max_score ? `/${part.max_score}` : ''}`}
            tone="solid"
          />
        )}
        {!graded && !!submission && <Chip label="Sent" />}
      </View>

      <Text style={base.itemTitle}>Part {part.part_number}: {part.title}</Text>
      <Text style={base.muted}>
        Due {formatDate(part.due_date)}{part.is_required ? '' : ' · optional'}
      </Text>

      {!!part.description && <Text style={styles.partBody}>{part.description}</Text>}

      {graded && !!submission?.feedback && (
        <Notice tone="success" text={`Tutor feedback: ${submission.feedback}`} />
      )}

      <SubmittedLink submission={submission} />

      {graded ? (
        <Text style={styles.closed}>Graded — this part is closed.</Text>
      ) : open ? (
        <>
          <SubmissionFields link={link} text={text} onLink={setLink} onText={setText} />
          {!!error && (
            <View accessibilityLiveRegion="polite">
              <Notice tone="warn" text={error} />
            </View>
          )}
          {/* A part's send stays with the part: each part is submitted on its own,
              so there is no single page-level action it could belong to. */}
          <Button
            title={busy ? 'Sending…' : (submission ? 'Resubmit' : 'Submit')}
            onPress={() => { void send(); }}
            disabled={busy || empty}
            style={styles.partSend}
          />
        </>
      ) : (
        <Button
          title={submission ? 'Change this part' : `Submit part ${part.part_number}`}
          variant="secondary"
          icon="upload"
          onPress={() => setOpen(true)}
        />
      )}
    </View>
  );
}

/** The opened row's body — the prototype's assignment page for one brief. */
function AssignmentBody({
  assignment, link, text, onLink, onText, formShown, onShowForm, error,
}: {
  assignment: FilmAcademyAssignment;
  link: string;
  text: string;
  onLink: (v: string) => void;
  onText: (v: string) => void;
  formShown: boolean;
  onShowForm: () => void;
  error: string | null;
}) {
  const submission = assignment.submission;
  const graded = submission?.status === 'graded';
  const parts = assignment.parts;
  const stillToSent = assignment.partsTotal - assignment.partsSubmitted;

  return (
    <View style={styles.detail}>
      <View style={base.chips}>
        {!!assignment.week_number && <Chip label={`Week ${assignment.week_number}`} icon="calendar" />}
        {!!assignment.submission_format && <Chip label={assignment.submission_format} />}
        {graded && (
          <Chip
            label={`${submission!.score}${assignment.max_score ? `/${assignment.max_score}` : ''}`}
            tone="solid"
          />
        )}
        {!graded && !!submission && <Chip label="Submitted" />}
      </View>

      <Text accessibilityRole="header" style={base.section}>{assignment.title}</Text>
      {!!assignment.description && <Text style={base.para}>{assignment.description}</Text>}

      <View style={base.box}>
        <RowItem label="Due" value={formatDate(assignment.due_date)} />
        {/* The marking criteria are prose, not a value. The prototype's assignment page
            (App.js:76) draws them as a `section` head over an unbounded `para` inside
            the box, so a long rubric keeps its tail on the one screen whose job is to
            say how the work is marked. */}
        {!!assignment.rubric && (
          <View style={styles.rubric}>
            <Text accessibilityRole="header" style={base.section}>How it is marked</Text>
            <Text style={base.para}>{assignment.rubric}</Text>
          </View>
        )}
        {parts.length > 0 && (
          <RowItem
            label="Parts"
            value={assignment.partsComplete
              ? 'All parts submitted.'
              : `${stillToSent} part${stillToSent === 1 ? '' : 's'} still to send.`}
          />
        )}
      </View>

      {parts.length > 0 && (
        <>
          <Text style={styles.subHead}>Parts</Text>
          <Text style={styles.closed}>
            Each part is sent on its own, from the button inside it.
          </Text>
          <View style={styles.partList}>{parts.map((p) => <PartRow key={p.id} part={p} />)}</View>
        </>
      )}

      {parts.length === 0 && (
        <>
          {graded && (
            <Notice
              tone="success"
              text={`Tutor feedback: ${submission!.feedback || 'No written feedback was left.'}`}
            />
          )}

          <SubmittedLink submission={submission} />

          {graded ? (
            <Text style={styles.closed}>This assignment has been graded and is now closed.</Text>
          ) : formShown ? (
            <>
              <SubmissionFields link={link} text={text} onLink={onLink} onText={onText} />
              {!!error && (
                <View accessibilityLiveRegion="polite">
                  <Notice tone="warn" text={error} />
                </View>
              )}
              <Text style={styles.closed}>
                Your link and your note go to your tutor together — send from the bar below.
              </Text>
            </>
          ) : (
            <Button
              title="Change my submission"
              variant="secondary"
              icon="upload"
              onPress={onShowForm}
            />
          )}
        </>
      )}
    </View>
  );
}

export default function FilmAcademyAssignmentsScreen() {
  const queryClient = useQueryClient();
  const {
    data, isLoading, error, refetch, isRefetching,
    fetchNextPage, hasNextPage, isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: FILM_ACADEMY_ASSIGNMENTS_KEY,
    queryFn: ({ pageParam }) => getAssignments(pageParam as number, PAGE_SIZE),
    initialPageParam: 1,
    // hasMore is computed server-side from the exact row count, so the button
    // disappears at the right moment rather than after one empty fetch.
    getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
  });

  const first = data?.pages?.[0];
  const assignments = useMemo(
    () => (data?.pages ?? []).flatMap((p) => p.assignments),
    [data],
  );
  const total = first?.total ?? assignments.length;
  const lock = lockCopy(first?.reason);

  // One opened brief at a time, so the dock always names the action for the brief on
  // screen. It defaults to the first one the learner still owes, as the old always-
  // open layout effectively did.
  const [openId, setOpenId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { link: string; text: string }>>({});
  const [formIds, setFormIds] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState<{ id: string; message: string } | null>(null);

  const activeId = openId
    ?? assignments.find(needsWork)?.id
    ?? assignments[0]?.id
    ?? null;
  const active = assignments.find((a) => a.id === activeId) ?? null;

  // Derived default: an unedited brief reads its own last submission back into the
  // fields, which is what the old uncontrolled form seeded from.
  const draftOf = (a: FilmAcademyAssignment) => drafts[a.id] ?? {
    link: a.submission?.submission_link ?? '',
    text: a.submission?.submission_text ?? '',
  };
  const setDraft = (a: FilmAcademyAssignment, key: 'link' | 'text', value: string) => {
    const current = draftOf(a);
    setDrafts((prev) => ({ ...prev, [a.id]: { ...current, [key]: value } }));
  };

  const send = async () => {
    if (!active) return;
    setBusy(true);
    setSendError(null);
    try {
      const d = draftOf(active);
      await submitAssignment({
        assignmentId: active.id,
        submissionLink: d.link.trim() || undefined,
        submissionText: d.text.trim() || undefined,
      });
      await queryClient.invalidateQueries({ queryKey: FILM_ACADEMY_ASSIGNMENTS_KEY });
      // The draft belonged to the send that just landed — drop it so the row reads
      // back from the server's submission rather than a stale local copy.
      const sentId = active.id;
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[sentId];
        return next;
      });
      setFormIds((prev) => ({ ...prev, [sentId]: false }));
    } catch (e) {
      setSendError({ id: active.id, message: getErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  // The dock's one action, per page state — never a submit that cannot submit.
  const dock: { title: string; onPress: () => void; disabled?: boolean } | null = (() => {
    if (isLoading || error) return null;
    if (first?.locked) {
      return lock.cta
        ? { title: lock.cta.label, onPress: () => router.push(lock.cta!.route as never) }
        : null;
    }
    if (assignments.length === 0) {
      return { title: 'Go to classroom', onPress: () => router.push('/film-academy/learn' as never) };
    }
    if (!active) return null;
    const toClassroom = {
      title: 'Back to classroom',
      onPress: () => router.push('/film-academy/learn' as never),
    };
    if (active.parts.length > 0) return active.partsComplete ? toClassroom : null;
    const graded = active.submission?.status === 'graded';
    const draft = draftOf(active);
    const formShown = formIds[active.id] ?? !active.submission;
    // The prototype's own dock rule: once the brief is in, the action is leaving it.
    // Graded is closed for good; a submitted-but-unmarked brief can still be
    // replaced from the row's own "Change my submission" button.
    if (graded || (active.submission && !formShown)) return toClassroom;
    return {
      title: busy ? 'Sending…' : (active.submission ? 'Resubmit' : 'Submit assignment'),
      onPress: () => { void send(); },
      disabled: busy || (!draft.link.trim() && !draft.text.trim()),
    };
  })();

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader onBell={() => router.push('/notifications')} />
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={T.primary} />}
      >
        <View style={base.body}>
          <Text accessibilityRole="header" style={base.title}>Assignments</Text>
          <Text style={base.muted}>Every brief your tutors have set you.</Text>
          <Spacer />

          {isLoading && (
            <View style={base.empty}>
              <ActivityIndicator color={T.primary} />
              <Text style={styles.stateText}>Loading your assignments…</Text>
            </View>
          )}

          {!!error && !isLoading && (
            <View style={base.empty}>
              <Text style={styles.stateText}>Could not load your assignments.</Text>
              <Pressable onPress={() => refetch()} hitSlop={10} accessibilityRole="button" style={styles.linkTap}>
                <Text style={base.link}>Try again</Text>
              </Pressable>
            </View>
          )}

          {!isLoading && !error && first?.locked && (
            <EmptyState
              title={lock.title}
              body={lock.detail}
              icon={<Tile name="locked" size={64} />}
            />
          )}

          {!isLoading && !error && !first?.locked && assignments.length === 0 && (
            <EmptyState
              title="No assignments yet"
              body="No assignments have been set yet. They will appear here when your tutors publish them."
            />
          )}

          {!isLoading && !error && !first?.locked && assignments.length > 0 && (
            <>
              <Text style={base.muted}>Showing {assignments.length} of {total}</Text>
              <Spacer h={8} />
              <View style={base.moduleList}>
                {assignments.map((a) => {
                  const opened = a.id === activeId;
                  const graded = a.submission?.status === 'graded';
                  const owed = needsWork(a);
                  const d = draftOf(a);
                  const id = a.id;
                  return (
                    <React.Fragment key={a.id}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded: opened }}
                        onPress={() => setOpenId(id)}
                        style={[base.module, opened && styles.moduleOpen]}
                      >
                        <Tile
                          size={32}
                          background={graded ? T.enrolledBg : owed ? T.lavender : T.locked}
                          icon={(
                            <Glyph
                              name={graded ? 'done' : owed ? 'upload' : 'clock'}
                              size={20}
                              color={graded ? T.green : owed ? T.primary : T.muted}
                            />
                          )}
                        />
                        <View style={base.flex}>
                          <Text style={base.itemTitle}>{a.title}</Text>
                          <Text style={base.muted}>
                            {a.week_number ? `Week ${a.week_number} · ` : ''}
                            {a.parts.length > 0
                              ? `${a.partsSubmitted}/${a.partsTotal} parts · Due ${formatDate(a.due_date)}`
                              : graded
                                ? `Graded · Due ${formatDate(a.due_date)}`
                                : `Due ${formatDate(a.due_date)}`}
                          </Text>
                        </View>
                        <Glyph name="next" size={16} color={T.muted} />
                      </Pressable>
                      {opened && (
                        <AssignmentBody
                          assignment={a}
                          link={d.link}
                          text={d.text}
                          onLink={(v) => setDraft(a, 'link', v)}
                          onText={(v) => setDraft(a, 'text', v)}
                          formShown={formIds[id] ?? !a.submission}
                          onShowForm={() => setFormIds((prev) => ({ ...prev, [id]: true }))}
                          error={sendError?.id === id ? sendError.message : null}
                        />
                      )}
                    </React.Fragment>
                  );
                })}
              </View>

              <Spacer />
              {hasNextPage ? (
                <Button
                  title={isFetchingNextPage ? 'Loading…' : 'Load more'}
                  variant="secondary"
                  onPress={() => { void fetchNextPage(); }}
                  disabled={isFetchingNextPage}
                />
              ) : (
                <Text style={[base.muted, styles.endLine]}>That is all of your assignments.</Text>
              )}
            </>
          )}
        </View>
      </ScrollView>

      {!!dock && (
        <StickyBar>
          <Button
            title={dock.title}
            onPress={dock.onPress}
            disabled={dock.disabled}
            testID="film-academy-assignments-dock"
          />
        </StickyBar>
      )}
    </SafeAreaView>
  );
}

// Screen-local only for what the prototype never had to draw: an opened cell that
// continues the active-row tint inside the bordered list, and the multiline field
// (the design has one single-line search field, so `base.search` is extended).
const styles = StyleSheet.create({
  scroll:         { paddingBottom: 24 },
  stateText:      { ...base.muted, textAlign: 'center' },
  // The design's own link is text-sized; padding brings the touch box to 44.
  linkTap:        { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  endLine:        { textAlign: 'center', paddingVertical: 12 },
  moduleOpen:     { backgroundColor: T.moduleActiveBg, borderBottomWidth: 0 },
  detail:         {
    backgroundColor: T.moduleActiveBg,
    paddingHorizontal: 12,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderColor: T.border,
    gap: 2,
  },
  subHead:        { ...base.section, marginTop: 14, marginBottom: 8 },
  // The rubric block is the prototype's box content (head over prose); it needs its
  // own air above because the hairline summary row before it carries no bottom margin.
  rubric:         { marginTop: 12 },
  partList:       { gap: 12, marginTop: 10 },
  part:           { gap: 2 },
  partBody:       { ...base.muted, marginTop: 2 },
  partSend:       { marginTop: 10 },
  closed:         { ...base.muted, marginTop: 8 },
  linkRow:        {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    minHeight: 44, paddingVertical: 8, marginTop: 4,
  },
  linkText:       { flex: 1, minWidth: 0 },
  form:           { gap: 8, marginTop: 12 },
  inputMultiline: {
    ...base.search,
    minHeight: 96,
    alignItems: 'flex-start',
    textAlignVertical: 'top',
  },
});
