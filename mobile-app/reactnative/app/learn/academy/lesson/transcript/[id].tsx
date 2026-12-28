import Bookmark from 'lucide-react-native/icons/bookmark';
import BookmarkCheck from 'lucide-react-native/icons/bookmark-check';
import Check from 'lucide-react-native/icons/check';
import React, { useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import PrimaryButton from '@/components/PrimaryButton';
import TextInputField from '@/components/TextInputField';
import StateView from '@/components/StateView';
import { useLesson, useSaveNote, useNotes, useBookmarks, useAddBookmark, useRemoveBookmark } from '@/features/academy/hooks';
import { findBookmarkByHref } from '@/features/academy/bookmarks';

/** L7 — Lesson transcript & notes: read transcript, jot a personal note, bookmark. */
export default function LessonTranscript() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const lesson = useLesson(id);
  const notes = useNotes();
  const saveNote = useSaveNote();
  const bookmarks = useBookmarks();
  const addBookmark = useAddBookmark();
  const removeBookmark = useRemoveBookmark();

  const [draft, setDraft] = useState('');
  const [saved, setSaved] = useState(false);

  const existing = notes.data?.filter((n) => n.lessonId === id) ?? [];

  // Bookmarks are keyed by the lesson's canonical route and persisted via the API
  // (previously a local useState that vanished on navigate). The control reflects
  // the real saved state and toggles it.
  const bookmarkHref = `/learn/academy/lesson/${id}`;
  const savedBookmark = findBookmarkByHref(bookmarks.data ?? [], bookmarkHref);
  const isBookmarked = !!savedBookmark;
  const toggleBookmark = () => {
    if (!lesson.data) return;
    if (savedBookmark) removeBookmark.mutate(savedBookmark.id);
    else addBookmark.mutate({ kind: 'lesson', title: lesson.data.title, subjectName: 'Lesson', href: bookmarkHref });
  };

  const onSave = () => {
    if (!draft.trim() || !lesson.data) return;
    saveNote.mutate(
      { lessonId: id, lessonTitle: lesson.data.title, subjectName: 'Lesson', body: draft.trim() },
      { onSuccess: () => { setDraft(''); setSaved(true); setTimeout(() => setSaved(false), 1800); } },
    );
  };

  if (lesson.isLoading) return <SafeAreaView style={styles.safe} edges={['top']}><ScreenHeader title="Transcript" /><StateView kind="loading" message="Loading transcript…" /></SafeAreaView>;
  if (!lesson.data) return <SafeAreaView style={styles.safe} edges={['top']}><ScreenHeader title="Transcript" /><StateView kind="error" title="Lesson not found" /></SafeAreaView>;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader
        title="Transcript & notes"
        subtitle={lesson.data.title}
        rightSlot={
          <Pressable onPress={toggleBookmark} hitSlop={8} accessibilityLabel={isBookmarked ? 'Remove bookmark' : 'Bookmark lesson'}>
            {isBookmarked ? <BookmarkCheck size={22} color={Colors.primary} /> : <Bookmark size={22} color={Colors.onSurfaceVariant} />}
          </Pressable>
        }
      />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Text style={styles.section}>Transcript</Text>
        <Text style={styles.transcript}>{lesson.data.transcript}</Text>

        <Text style={styles.section}>Add a note</Text>
        <TextInputField
          placeholder="Write a quick note for this lesson…"
          value={draft}
          onChangeText={setDraft}
          multiline
          numberOfLines={4}
        />
        {saved ? (
          <View style={styles.savedRow}><Check size={14} color={Colors.teal} strokeWidth={3} /><Text style={styles.savedText}>Saved to My notes</Text></View>
        ) : null}

        {existing.length ? (
          <>
            <Text style={styles.section}>Your notes for this lesson</Text>
            {existing.map((n) => (
              <View key={n.id} style={[styles.noteCard, shadow1]}>
                <Text style={styles.noteBody}>{n.body}</Text>
              </View>
            ))}
          </>
        ) : null}
      </ScrollView>
      <View style={styles.footer}>
        <PrimaryButton label="Save note" onPress={onSave} disabled={!draft.trim()} loading={saveNote.isPending} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  scroll: { padding: Spacing.containerMargin, paddingBottom: Spacing.xxl, gap: Spacing.xs },
  section: { ...Typography.labelMd, color: Colors.onSurfaceVariant, textTransform: 'uppercase', marginTop: Spacing.md, marginBottom: Spacing.xs },
  transcript: { ...Typography.bodyMd, color: Colors.onSurface, lineHeight: 24 },
  savedRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  savedText: { ...Typography.labelSm, color: Colors.teal, fontWeight: '700' },
  noteCard: { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.md, padding: Spacing.md },
  noteBody: { ...Typography.bodySm, color: Colors.onSurface },
  footer: { padding: Spacing.containerMargin, borderTopWidth: 1, borderTopColor: Colors.outlineVariant },
});
