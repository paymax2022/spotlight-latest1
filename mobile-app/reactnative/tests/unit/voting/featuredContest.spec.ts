// Pins the rule that decides WHICH contest a leaderboard/hero shows when the
// caller did not name one. The Leaderboard bottom tab links `/voting/leaderboard`
// with no `?contestId=`, so the screen has to resolve the campaign itself — and
// the voting home already had a rule for this. Both now call this one function,
// because two definitions of "the featured contest" is exactly how a screen ends
// up claiming nothing is running while another screen lists three campaigns.
//
// Dependency-free (no React, no react-native) so it runs under plain node:test,
// like voting-window.spec.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickFeaturedContest } from '@/features/voting/utils/featuredContest';
import type { Contest } from '@/features/voting/types/voting.types';

const NOW = Date.parse('2026-06-15T12:00:00Z');

const contest = (over: Partial<Contest> = {}): Contest =>
  ({
    id: 'c-default',
    title: 'Default',
    category: 'Music',
    status: 'LIVE',
    contestantCount: 0,
    totalVotes: 0,
    freeVotesPerDay: 1,
    paidVotingEnabled: true,
    // Inside the window by default so a test only opts out when it cares.
    startsAt: '2026-06-01T00:00:00Z',
    endsAt: '2026-07-01T00:00:00Z',
    ...over,
  }) as Contest;

test('no contests at all resolves to nothing, not to a phantom campaign', () => {
  assert.equal(pickFeaturedContest([], NOW), null);
});

test('a campaign that is accepting votes wins over one that merely says LIVE', () => {
  // Nothing flips connect_contests.status when a deadline passes (see
  // votingWindow.ts), so a stale LIVE row can sit above a genuinely running one
  // in the server's created_at DESC ordering. Crowing the dead one is the bug.
  const ended = contest({ id: 'ended', title: 'Ended', contestantCount: 8, endsAt: '2026-06-14T00:00:00Z' });
  const running = contest({ id: 'running', title: 'Running', contestantCount: 3 });
  assert.equal(pickFeaturedContest([ended, running], NOW)?.id, 'running');
  assert.equal(pickFeaturedContest([running, ended], NOW)?.id, 'running');
});

test('among votable campaigns, one with a roster is preferred over an empty ballot', () => {
  const filling = contest({ id: 'filling', contestantCount: 0 });
  const stocked = contest({ id: 'stocked', contestantCount: 5 });
  assert.equal(pickFeaturedContest([filling, stocked], NOW)?.id, 'stocked');
});

test('a closed-window campaign with a real board still beats a ballot nobody joined', () => {
  // "Shows who is leading" is the leaderboard's job. When no campaign is taking
  // votes right now, the standings that exist win over an empty roster.
  const frozen = contest({ id: 'frozen', contestantCount: 6, endsAt: '2026-06-14T00:00:00Z' });
  const emptyButOpen = contest({ id: 'empty-open', contestantCount: 0 });
  assert.equal(pickFeaturedContest([frozen, emptyButOpen], NOW)?.id, 'empty-open');
  // …and the frozen board is next in line when nothing is open at all.
  const upcoming = contest({ id: 'next', status: 'UPCOMING', startsAt: '2026-07-01T00:00:00Z' });
  assert.equal(pickFeaturedContest([frozen, upcoming], NOW)?.id, 'frozen');
});

test('falls back through upcoming, then closed, so the tab names a campaign', () => {
  const upcoming = contest({ id: 'next', title: 'Next up', status: 'UPCOMING', startsAt: '2026-07-01T00:00:00Z' });
  const closed = contest({ id: 'done', status: 'CLOSED', endsAt: '2026-06-01T00:00:00Z' });
  assert.equal(pickFeaturedContest([closed, upcoming], NOW)?.id, 'next');
  assert.equal(pickFeaturedContest([closed], NOW)?.id, 'done');
});

test('a closed campaign with standings outranks a campaign nobody has joined', () => {
  // The Leaderboard answers "who is leading". An explicit CLOSED row with a roster
  // outranks a UPCOMING ballot, which can only ever show an empty board.
  const done = contest({ id: 'done', status: 'CLOSED', contestantCount: 7, endsAt: '2026-06-01T00:00:00Z' });
  const next = contest({ id: 'next', status: 'UPCOMING', contestantCount: 0, startsAt: '2026-07-01T00:00:00Z' });
  assert.equal(pickFeaturedContest([next, done], NOW)?.id, 'done');
  // …but a campaign you can vote in right now beats both, even with an empty roster.
  const open = contest({ id: 'open-now', contestantCount: 0 });
  assert.equal(pickFeaturedContest([next, done, open], NOW)?.id, 'open-now');
});

test('statuses outside live/upcoming/closed are not eligible', () => {
  // mapStatus (connectVoting.mapper.ts) only ever emits LIVE/CLOSED/UPCOMING for
  // the Connect rails, so PAUSED here would be a different rail's vocabulary; a
  // board must not guess on top of it.
  const paused = contest({ id: 'paused', status: 'PAUSED' });
  assert.equal(pickFeaturedContest([paused], NOW), null);
});
