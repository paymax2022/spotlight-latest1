import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import BadgeCheck from 'lucide-react-native/icons/badge-check';
import ExternalLink from 'lucide-react-native/icons/external-link';
import Heart from 'lucide-react-native/icons/heart';
import MapPin from 'lucide-react-native/icons/map-pin';
import Music from 'lucide-react-native/icons/eighth-notes';
import PlayCircle from 'lucide-react-native/icons/circle-play';
import Share2 from 'lucide-react-native/icons/share-2';
import React, { useState } from 'react';
import {
  ScrollView, View, Text, StyleSheet, Pressable, ActivityIndicator, Image, Platform, Alert, Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import PrimaryButton from '@/components/PrimaryButton';
import { useContestantProfile, useShareContestant, useToggleContestantLike } from '@/features/voting/hooks/useContestantProfile';
import { useContestDetails } from '@/features/voting/hooks/useContestDetails';
import { useFreeVoteAllocation, useCastFreeVotes } from '@/features/voting/hooks/useVote';
import { useVotePackages } from '@/features/voting/hooks/useVotePackages';
import { getVotingWindow } from '@/features/voting/utils/votingWindow';
import RankBadge from '@/features/voting/components/RankBadge';
import SupportersList from '@/features/voting/components/SupportersList';
import RankMovementBadge from '@/features/voting/components/RankMovementBadge';
import FreeVoteBadge from '@/features/voting/components/FreeVoteBadge';
import FreeVoteResetCountdown from '@/features/voting/components/FreeVoteResetCountdown';
import ContestantStatsCard from '@/features/voting/components/ContestantStatsCard';
import VoteConfirmationSheet from '@/features/voting/components/VoteConfirmationSheet';
import ShareBottomSheet from '@/features/voting/components/ShareBottomSheet';
import { formatVoteCount } from '@/features/voting/utils/voteFormatters';
import { localityLine } from '@/features/voting/utils/rosterLocality';
import { contestantPhotoUri } from '@/features/voting/utils/contestantPhoto';
import SongPlayer from '@/features/openmic/components/SongPlayer';
import ContestantVideo from '@/features/voting/components/ContestantVideo';
import { contestantVideoSource, resolveReaderAddress } from '@/features/voting/utils/contestantVideo';
import { isPlayableHttpUrl } from '@/features/openmic/absolute-url';
import { appOrigin, mediaUrl } from '@/features/openmic/media';
import type { VotePackage } from '@/features/voting/types/voting.types';
import { HomeMenuButton } from '@/components/HomeMenu';

/**
 * The sample link is contestant-submitted registration data, so it is untrusted
 * input: only http(s) is allowed through. Without this check a crafted entry
 * could put a `javascript:` or `file:` URL in front of every voter who opens
 * the profile.
 */
function safeMediaUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null; // not a parseable absolute URL
  }
}

/** "youtube.com" from a full URL — enough for the voter to see where it goes. */
function linkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'external link';
  }
}

export default function ContestantProfileScreen() {
  const { contestantId, contestId } = useLocalSearchParams<{ contestantId: string; contestId: string }>();
  const [voteOpen, setVoteOpen]   = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareUrl, setShareUrl]   = useState<string | undefined>(undefined);
  /**
   * The photo address this screen already tried and failed to load. Held as the
   * url rather than a boolean so moving to another contestant retries: a flag
   * would keep showing initials for a picture that only failed on the previous
   * profile.
   */
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);

  const { data: contestant, isLoading } = useContestantProfile(contestantId ?? '');
  const toggleLike = useToggleContestantLike(contestantId ?? '');
  const shareMutation = useShareContestant(contestantId ?? '');
  const { data: parentContest } = useContestDetails(contestId ?? '');
  // Deadline-aware, not status-only: nothing flips a contest to 'ended' when its
  // end date passes, so a finished contest still reports LIVE.
  const votingWindow = getVotingWindow(parentContest);
  const { data: freeVotes }  = useFreeVoteAllocation(contestId ?? '', contestantId ?? '');
  const { data: packages }   = useVotePackages(contestId);

  // Organiser visibility (per-contest / per-phase). Default visible.
  const showVoteCount = parentContest?.showVoteCount !== false;
  const showRank      = parentContest?.showRank !== false;
  const castFree = useCastFreeVotes();
  const qc = useQueryClient();

  const sampleUrl = safeMediaUrl(contestant?.mediaUrl);
  // The picture is the API's answer, not the stored column: since #1172 Go names
  // frontend-web's contestant-photo reader, which serves the bytes from whichever
  // plane holds them. That address arrives absolute or root-relative depending on
  // the deployment's media base, so it gets the same treatment as the song URL
  // below — this device's origin glued on — and an address there is nothing to
  // load, or one that 404s, drops to the initials placeholder instead of an
  // empty hero.
  const photoUri = contestantPhotoUri(contestant?.photo, appOrigin());
  // The roster's song address is minted by our own backend, but it still passes
  // the same allowlist as any other value handed to a native player, and
  // `mediaUrl` is what turns a root-relative reader path into one this device
  // can reach — a phone's `localhost` is the phone.
  const rawSongUrl = mediaUrl(contestant?.songUrl);
  const songUrl = rawSongUrl && isPlayableHttpUrl(rawSongUrl) ? rawSongUrl : null;
  /**
   * The uploaded video profile, in the form a player can be aimed at.
   *
   * Same arrangement as the song above: the Go roster has already decided whether the
   * stored value is loadable and left it empty when it is not, so an absent source
   * here means "this contestant has no clip", and the section below renders nothing
   * rather than a player pointed at a 404. `appOrigin()` is needed because the reader
   * address arrives root-relative on a deployment with no media base configured, and
   * this device's origin is the only thing that can complete it.
   */
  const videoSource = contestantVideoSource(contestant?.videoUrl, appOrigin());
  // The still under the play button is the picture the hero above already draws, so
  // it goes through the same check and a key that would not load is left out.
  const videoPoster = resolveReaderAddress(contestant?.photo, appOrigin());
  const openSample = async () => {
    if (!sampleUrl) return;
    const ok = await Linking.canOpenURL(sampleUrl).catch(() => false);
    if (!ok) {
      Alert.alert('Cannot open link', 'No app on this device can open that link.');
      return;
    }
    Linking.openURL(sampleUrl).catch(() =>
      Alert.alert('Cannot open link', 'Something went wrong opening the performance sample.'),
    );
  };

  const handleFreeVote = async (votes: number) => {
    if (!contestant) return;
    try {
      await castFree.mutateAsync({ contestantId: contestant.id, contestId: contestId ?? '', votes });
      setVoteOpen(false);
      router.push(`/voting/vote-success?contestantId=${contestant.id}&contestId=${contestId}&votes=${votes}&voteType=FREE`);
    } catch (e: any) {
      setVoteOpen(false);
      const msg =
        e?.response?.data?.error ?? e?.response?.data?.message ?? 'We could not cast your vote. Please try again.';
      Alert.alert('Vote failed', msg);
    }
  };

  const handleToggleLike = () => {
    if (!contestant) return;
    toggleLike.mutate(!!contestant.likedByMe);
  };

  const handleOpenShare = async () => {
    if (!contestant) return;
    try {
      const result = await shareMutation.mutateAsync();
      setShareUrl(result.url);
    } catch {
      // Recording the share failed (e.g. feature flag off, or offline) — still
      // its own default link when shareUrl is undefined.
      setShareUrl(undefined);
    }
    setShareOpen(true);
  };

  const handlePaidVote = (pkg: VotePackage, votes: number) => {
    setVoteOpen(false);
    router.push(
      `/voting/payment-method?contestantId=${contestantId}&contestId=${contestId}&votes=${votes}&amount=${pkg.amount}&packageId=${pkg.id}`,
    );
  };

  if (isLoading || !contestant) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={styles.loader}><ActivityIndicator size="large" color={Colors.primary} /></View>
      </SafeAreaView>
    );
  }

  // NO MOCK FALLBACK. These previously read `?? MOCK_…`, which meant a live
  // response that was missing, empty or still loading silently rendered invented
  // vote packages — regardless of EXPO_PUBLIC_VOTING_USE_MOCK.
  // That was not merely cosmetic: handlePaidVote builds the payment URL from
  // `pkg.amount` and `pkg.id`, so a tap on a fabricated package sent a real voter
  // into checkout with a price and a package id the server has never heard of.
  // Absent data now reads as absent. Free-vote state falls back to a ZERO
  // allowance (never a generous invented one), and paid packages simply are not
  // offered until the server says what they are.
  // `freeVotes` stays possibly-undefined on purpose: "we do not know yet" and
  // "you have none left" are different facts, and the reset countdown below is
  // only truthful for the second one. Substituting a zero allowance would show a
  // countdown to a date the server never sent.
  const displayPackages: VotePackage[] = packages ?? [];
  // Where they are from, most specific part first. On a local contest the quarter is
  // what a voter is checking, and the state on its own is what a roster from before
  // the village tier can offer.
  const locality = localityLine(contestant);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      {/* Floating controls */}
      <View style={styles.floatingBar}>
        <Pressable
          onPress={() => goBack(`/voting/contestants?contestId=${contestId}`)}
          style={styles.floatBtn}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={20} color={Colors.onSurface} strokeWidth={2} />
        </Pressable>
        <View style={styles.floatRight}>
          <Pressable
            onPress={handleOpenShare}
            style={styles.floatBtn}
            accessibilityRole="button"
            accessibilityLabel={`Share ${contestant.stageName ?? contestant.name}'s profile`}
          >
            <Share2 size={20} color={Colors.onSurface} strokeWidth={2} />
          </Pressable>
          <Pressable
            onPress={handleToggleLike}
            style={styles.floatBtn}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={contestant.likedByMe ? 'Unlike' : 'Like'}
          >
            <Heart
              size={20}
              color={Colors.error}
              fill={contestant.likedByMe ? Colors.error : 'transparent'}
              strokeWidth={2}
            />
          </Pressable>
          <HomeMenuButton />
        </View>
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        {/* Hero image */}
        <View style={styles.heroWrap}>
          {photoUri && photoUri !== failedPhoto ? (
            <Image
              source={{ uri: photoUri }}
              style={styles.heroImage}
              resizeMode="cover"
              accessibilityLabel={contestant.name}
              onError={() => setFailedPhoto(photoUri)}
            />
          ) : (
            <View style={[styles.heroImage, styles.heroPh]}>
              <Text style={styles.heroInitial}>{contestant.name.charAt(0)}</Text>
            </View>
          )}
          {showRank && (
            <View style={styles.heroOverlay}>
              <View style={styles.heroRank}>
                <RankBadge rank={contestant.rank} size="lg" />
                <RankMovementBadge movement={contestant.movement} />
              </View>
            </View>
          )}
        </View>

        <View style={styles.body}>
          {/* Name & identity */}
          <View style={styles.nameBlock}>
            <View style={styles.nameRow}>
              <Text style={styles.stageName}>{contestant.stageName ?? contestant.name}</Text>
              {contestant.isVerified && (
                <BadgeCheck size={20} color={Colors.secondary} fill={Colors.secondary} strokeWidth={0} />
              )}
            </View>
            <Text style={styles.realName}>{contestant.name}</Text>
            <View style={styles.tagsRow}>
              {locality && (
                <View style={styles.tag}>
                  <MapPin size={12} color={Colors.onSurfaceVariant} strokeWidth={2} />
                  <Text style={styles.tagText}>{locality}</Text>
                </View>
              )}
              {contestant.category && (
                <View style={styles.tag}>
                  <Music size={12} color={Colors.onSurfaceVariant} strokeWidth={2} />
                  <Text style={styles.tagText}>{contestant.category}</Text>
                </View>
              )}
            </View>
          </View>

          {/* Vote stats strip */}
          <View style={[styles.voteStrip, shadow1]}>
            <Text style={styles.voteCount}>{showVoteCount ? formatVoteCount(contestant.votes ?? 0) : '—'}</Text>
            <Text style={styles.voteLabel}>Total Votes</Text>
            <View style={styles.stripDivider} />
            {!freeVotes ? (
              // Unknown, not zero — say nothing rather than assert an allowance.
              <Text style={styles.voteLabel}>—</Text>
            ) : freeVotes.remaining === 0 ? (
              <FreeVoteResetCountdown
                resetAt={freeVotes.resetsAt}
                size="sm"
                onReset={() =>
                  qc.invalidateQueries({ queryKey: ['voting', 'free-votes', contestId] })
                }
              />
            ) : (
              <FreeVoteBadge remaining={freeVotes.remaining} total={freeVotes.total} />
            )}
          </View>

          {/* The video profile the applicant could hand in with their entry, played
              where the voter already is. Above the bio on purpose: it is the reason a
              contest asks for one, and "Performance sample" below is still only a link
              that leaves the app. */}
          {videoSource && (
            <View style={[styles.section, shadow1]}>
              <Text style={styles.sectionTitle}>Video profile</Text>
              <ContestantVideo
                source={videoSource}
                poster={videoPoster}
                label={`${contestant.stageName ?? contestant.name} — uploaded with their entry`}
              />
            </View>
          )}

          {/* Bio */}
          {contestant.bio && (
            <View style={[styles.section, shadow1]}>
              <Text style={styles.sectionTitle}>About</Text>
              <Text style={styles.bio}>{contestant.bio}</Text>
            </View>
          )}

          {/* The finished song, for voters and for the artist themselves.
              Rendered on the URL alone: the Go roster leaves `song_url` empty
              for a draft upload and for every moderated state, so an absent
              address here means "the server has not published audio", not
              "the player is broken". */}
          {songUrl && (
            <View style={[styles.section, shadow1]}>
              <Text style={styles.sectionTitle}>Their song</Text>
              <SongPlayer
                url={songUrl}
                kind="song"
                label={`${contestant.stageName ?? contestant.name} — official beat entry`}
              />
            </View>
          )}

          {/* Performance sample — the link submitted with the entry. */}
          {sampleUrl && (
            <Pressable
              onPress={openSample}
              accessibilityRole="link"
              accessibilityLabel={`Watch performance sample on ${linkHost(sampleUrl)}`}
              style={({ pressed }) => [styles.section, shadow1, pressed && styles.samplePressed]}
            >
              <Text style={styles.sectionTitle}>Performance sample</Text>
              <View style={styles.sampleRow}>
                <PlayCircle size={20} color={Colors.primary} strokeWidth={2} />
                <Text style={styles.sampleHost} numberOfLines={1}>{linkHost(sampleUrl)}</Text>
                <ExternalLink size={14} color={Colors.onSurfaceVariant} strokeWidth={2} />
              </View>
              <Text style={styles.sampleHint}>Opens outside the app</Text>
            </Pressable>
          )}

          {/* Stats */}
          <ContestantStatsCard contestant={contestant} />

          {/* Who voted. Safe on a PUBLIC screen: the server answers 403 to
              anyone who does not own this contestant, so for every other viewer
              this renders nothing. The contestant sees their supporters here as
              well as on their dashboard. */}
          <SupportersList contestantId={contestant.id} />

          {/* Vote CTA — gated on the SAME window the server enforces, so a closed
              contest never offers an action that is going to be refused. Users
              used to tap through and meet "Voting is closed" on the next screen. */}
          <View style={styles.ctaBlock}>
            {!votingWindow.open && (
              <Text style={styles.votingClosedNote}>{votingWindow.message}</Text>
            )}
            <PrimaryButton
              label={
                votingWindow.open
                  ? `Vote for ${contestant.stageName ?? contestant.name}`
                  : 'Voting closed'
              }
              onPress={() => votingWindow.open && setVoteOpen(true)}
              disabled={!votingWindow.open}
              style={styles.voteBtn}
            />
            {votingWindow.open && (
              <PrimaryButton
                label="Buy Vote Packages"
                onPress={() => router.push(`/voting/buy-votes?contestantId=${contestant.id}&contestId=${contestId}`)}
                variant="secondary"
              />
            )}
          </View>
        </View>
      </ScrollView>

      <VoteConfirmationSheet
        visible={voteOpen}
        onClose={() => setVoteOpen(false)}
        contestant={contestant}
        // In the sheet an unknown allowance is treated as none: offering a free
        // vote the server has not authorised produces a failed cast and a
        // confusing error, which is worse than not offering it.
        freeVotes={freeVotes ?? { total: 0, used: 0, remaining: 0, resetsAt: '' }}
        packages={displayPackages}
        onConfirmFree={handleFreeVote}
        onConfirmPaid={handlePaidVote}
        isFreeLoading={castFree.isPending}
      />

      <ShareBottomSheet
        visible={shareOpen}
        onClose={() => setShareOpen(false)}
        contestantName={contestant.stageName ?? contestant.name}
        shareUrl={shareUrl}
        shareText={`Vote for ${contestant.stageName ?? contestant.name} in the Spotlight Contest! 🎤`}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: Colors.background },
  loader:      { flex: 1, alignItems: 'center', justifyContent: 'center' },
  floatingBar: { position: 'absolute', top: Platform.OS === 'ios' ? 54 : 12, left: 0, right: 0, flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: Spacing.containerMargin, zIndex: 10 },
  floatBtn:    { width: 40, height: 40, borderRadius: Radius.full, backgroundColor: 'rgba(255,255,255,0.9)', alignItems: 'center', justifyContent: 'center' },
  floatRight:  { flexDirection: 'row', gap: Spacing.sm },
  heroWrap:    { height: 320, position: 'relative' },
  heroImage:   { width: '100%', height: '100%' },
  heroPh:      { backgroundColor: Colors.primaryContainer, alignItems: 'center', justifyContent: 'center' },
  heroInitial: { ...Typography.displayLg, color: Colors.onPrimaryContainer },
  heroOverlay: { ...StyleSheet.absoluteFillObject, justifyContent: 'flex-end', padding: Spacing.lg },
  heroRank:    { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  content:     { paddingBottom: 100 },
  body:        { padding: Spacing.containerMargin, gap: Spacing.md },
  nameBlock:   { gap: 4 },
  nameRow:     { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stageName:   { ...Typography.headlineMd, color: Colors.onSurface },
  realName:    { ...Typography.bodyMd, color: Colors.onSurfaceVariant },
  tagsRow:     { flexDirection: 'row', gap: Spacing.sm, marginTop: 6 },
  tag:         { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: Colors.surfaceContainerLow, paddingVertical: 4, paddingHorizontal: Spacing.sm, borderRadius: Radius.full },
  tagText:     { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  voteStrip:   { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.xl, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  voteCount:   { ...Typography.titleLg, color: Colors.primary, fontWeight: '700' as const },
  voteLabel:   { ...Typography.labelSm, color: Colors.onSurfaceVariant, flex: 1 },
  stripDivider: { width: 1, height: 28, backgroundColor: Colors.surfaceContainerHigh },
  section:     { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.xl, padding: Spacing.lg, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, gap: Spacing.sm },
  sectionTitle: { ...Typography.titleMd, color: Colors.onSurface },
  bio:         { ...Typography.bodyMd, color: Colors.onSurfaceVariant, lineHeight: 26 },
  samplePressed: { opacity: 0.7 },
  sampleRow:   { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  sampleHost:  { ...Typography.bodyMd, color: Colors.primary, flex: 1 },
  sampleHint:  { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  ctaBlock:    { gap: Spacing.sm },
  votingClosedNote: { ...Typography.caption, color: Colors.onSurfaceVariant, textAlign: 'center' },
  voteBtn:     {},
});
