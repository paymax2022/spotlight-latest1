// Why the leaderboard is showing what it shows — in words the data supports.
//
// `app/voting/leaderboard.tsx` had ONE string for an empty ranked list:
// "No rankings yet / Leaderboard will appear once voting begins." That sentence was
// wrong in three different situations (the screen had no contest to ask about, the
// campaign had not opened yet, and the campaign was open but nobody had voted), and
// it was wrong LOUDLY: a user with campaigns running concluded the app thought no
// contest had started. An empty list is not a state, so it cannot be described by
// one message.
//
// The rule is here rather than in the screen because this app has no component-test
// harness — no .spec.tsx files, no @testing-library/react-native — so a screen's copy
// is only reviewable as prose. Pulled out, it is a decision table that node:test can
// actually run. (Spotlight Connect's own board, app/connect/voting/leaderboard.tsx, was
// checked against this: it resolves contests[0] and renders SegmentedControl, so it
// never made the claim being fixed here.)
//
// Dependency-free besides votingWindow/voteFormatters, both of which are pure.
import type { Contest } from '../types/voting.types';
import { getVotingWindow } from './votingWindow';
import { formatDate } from './voteFormatters';

export type LeaderboardViewKind =
  /** Still working out the contest or fetching its board — say nothing yet. */
  | 'loading'
  /** This device can list no contest at all. */
  | 'noContest'
  /** A campaign is named, but its opening date has not arrived. */
  | 'notStarted'
  /** The read failed — never rendered as "there is nothing", which would be a lie. */
  | 'failed'
  /** A campaign is named, but voting is not open for it (status/phase). */
  | 'notLive'
  /** A campaign is named and its deadline has passed with nothing recorded. */
  | 'ended'
  /** Voting is open and nobody has cast a ballot yet. */
  | 'noVotes'
  /** There are entries; render them. */
  | 'rankings';

export interface LeaderboardView {
  kind: LeaderboardViewKind;
  title: string;
  subtitle: string;
}

export interface LeaderboardViewInput {
  /** The resolved contest, or null/undefined while it is unknown. */
  contest?: Contest | null;
  /** Entries the board returned (0 when hidden by an admin is handled by the caller). */
  count: number;
  /** True while the contest list or the board request is still in flight. */
  resolving?: boolean;
  /** True when the underlying read failed. An error is not an empty leaderboard. */
  failed?: boolean;
  /** Injectable for tests. */
  now?: number;
}

/**
 * Precedence matters: entries beat everything (an ended campaign still owes the
 * user its final standings), then "we do not know yet", then "the read failed",
 * then "there is nothing to show", then the specific reason a named campaign has an
 * empty board.
 */
export function resolveLeaderboardView(input: LeaderboardViewInput): LeaderboardView {
  const { contest, count, resolving = false, failed = false, now } = input;

  if (count > 0) return { kind: 'rankings', title: '', subtitle: '' };

  if (resolving) return { kind: 'loading', title: 'Loading rankings', subtitle: '' };

  // Above the "which campaign?" question on purpose: a board that failed to load is
  // blank for a different reason than a campaign with no ballots, and an error must
  // never be presented as an empty leaderboard.
  if (failed) {
    return {
      kind: 'failed',
      title: "Couldn't load the leaderboard",
      subtitle: 'Check your connection, then pull down to retry.',
    };
  }

  if (!contest) {
    return {
      kind: 'noContest',
      title: 'No contests yet',
      subtitle:
        'Contests are published from the admin console. Pull down to refresh — the first one opens straight here.',
    };
  }

  const name = contest.title?.trim() || 'This contest';
  const gate = getVotingWindow(contest, now);
  if (gate.open) {
    return {
      kind: 'noVotes',
      title: 'No votes yet',
      subtitle: `Voting is open for ${name}. Rankings fill in as ballots arrive — be the first.`,
    };
  }

  if (gate.reason === 'not_started') {
    return {
      kind: 'notStarted',
      title: 'Voting is not open yet',
      subtitle: contest.startsAt
        ? `${name} opens on ${formatDate(contest.startsAt)}. The board appears once voting begins.`
        : `${name} has not started yet. The board appears once voting begins.`,
    };
  }

  if (gate.reason === 'ended') {
    return {
      kind: 'ended',
      title: 'Voting has closed',
      subtitle: contest.endsAt
        ? `${name} closed on ${formatDate(contest.endsAt)} with no recorded votes.`
        : `${name} has closed with no recorded votes.`,
    };
  }

  return {
    kind: 'notLive',
    title: 'No rankings yet',
    subtitle: `Voting is not open for ${name}, so there is nothing to rank.`,
  };
}
