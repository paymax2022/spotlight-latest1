// Which contest does a board belong to when nobody asked for one by name?
//
// Two screens need the answer. The voting home shows one featured campaign, and
// the Leaderboard BOTTOM TAB is a parameterless route (`/voting/leaderboard`,
// src/constants/moduleTabs.ts) into a screen that used to read only
// `?contestId=`. With no param it fetched nothing — and because a query with
// `enabled: false` reports `isLoading: false` in @tanstack/react-query v5, the
// screen fell straight through to its empty state and told the user rankings would
// appear "once voting begins", however many campaigns were actually running.
//
// So the rule lives here once, and both screens call it. Before this, the home had
// the rule inline in useVotingLanding and the tab had none; a second definition is
// how one screen ends up denying what the other screen is displaying.
//
// "Running" is the VOTING WINDOW, not the stored status column. getVotingWindow
// mirrors the server's own gate (backend/internal/connect/voting/service.go
// `votingOpen`), and nothing in the schema flips `connect_contests.status` when a
// deadline passes — so a finished campaign is still listed as LIVE, and the list
// comes back `ORDER BY created_at DESC`, meaning a stale campaign can easily sort
// above the one people are voting in right now.
//
// Dependency-free (no React, no react-native) so it runs under plain node:test.
import type { Contest } from '../types/voting.types';
import { getVotingWindow } from './votingWindow';

/** A contest with a roster has something to rank; an empty ballot shows a bare board. */
const hasBoard = (c: Contest): boolean => (c.contestantCount ?? 0) > 0;

/**
 * Pick the campaign a leaderboard/hero should open, or `null` when the device
 * cannot list any. Order of preference:
 *
 * 1. accepting votes right now, with a roster (the ideal board);
 * 2. accepting votes right now, roster still filling — a campaign you can vote in
 *    now outranks a frozen one, which is the same priority the vote gating uses;
 * 3. standings that exist but are no longer accepting votes: a row still stored LIVE
 *    past its deadline, then an explicitly CLOSED one, each only if it has a roster;
 * 4. UPCOMING — name the next campaign rather than implying none exists;
 * 5. any remaining LIVE/CLOSED row, so the screen can say WHY its board is empty;
 * 6. null — nothing this user can see.
 *
 * @param contests an unfiltered contest list (see useContests)
 * @param now      injectable for tests
 */
export function pickFeaturedContest(contests: Contest[], now: number = Date.now()): Contest | null {
  const votable: Contest[] = [];
  const stale: Contest[] = [];
  const upcoming: Contest[] = [];
  const closed: Contest[] = [];

  for (const c of contests) {
    if (c.status === 'CLOSED') {
      closed.push(c);
    } else if (c.status === 'UPCOMING') {
      upcoming.push(c);
    } else if (c.status === 'LIVE') {
      // The window is the authority for the split, so a LIVE row outside its dates
      // lands in `stale` — which is exactly the state every contest is in after its
      // deadline, because nothing rewrites the status column.
      (getVotingWindow(c, now).open ? votable : stale).push(c);
    }
    // Any other ContestStatus (PAUSED, RESULTS_PUBLISHED) is another rail's
    // vocabulary; guessing a featured campaign from it would be inventing state.
  }

  return (
    votable.find(hasBoard) ??
    votable[0] ??
    stale.find(hasBoard) ??
    closed.find(hasBoard) ??
    stale[0] ??
    upcoming[0] ??
    closed[0] ??
    null
  );
}
