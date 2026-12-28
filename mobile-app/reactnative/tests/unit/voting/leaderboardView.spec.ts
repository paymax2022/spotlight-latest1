// The leaderboard's empty state used to be one fixed sentence — "Leaderboard will
// appear once voting begins" — shown whenever the ranked list was empty, INCLUDING
// when it was empty because the screen had been opened with no `?contestId=` and so
// never asked the server anything. A user with campaigns running read that as "no
// contest has started". This function makes the copy answer to the actual reason,
// so the screen can never assert something the data does not support.
//
// Dependency-free; runs under plain node:test like voting-window.spec.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveLeaderboardView } from '@/features/voting/utils/leaderboardView';
import { pickFeaturedContest } from '@/features/voting/utils/featuredContest';
import type { Contest } from '@/features/voting/types/voting.types';

const NOW = Date.parse('2026-06-15T12:00:00Z');

const contest = (over: Partial<Contest> = {}): Contest =>
  ({
    id: 'c1',
    title: 'Nollywood Rising Star',
    category: 'Film',
    status: 'LIVE',
    contestantCount: 4,
    totalVotes: 2,
    freeVotesPerDay: 1,
    paidVotingEnabled: true,
    startsAt: '2026-06-01T00:00:00Z',
    endsAt: '2026-07-01T00:00:00Z',
    ...over,
  }) as Contest;

test('a board with entries renders, whatever the window says', () => {
  // An ended campaign still owes the user its final standings.
  const v = resolveLeaderboardView({ contest: contest({ endsAt: '2026-06-14T00:00:00Z' }), count: 5, now: NOW });
  assert.equal(v.kind, 'rankings');
});

test('a votable campaign with no ballots says "no votes", never "no contest"', () => {
  const v = resolveLeaderboardView({ contest: contest(), count: 0, now: NOW });
  assert.equal(v.kind, 'noVotes');
  assert.match(v.title, /no votes yet/i);
  assert.doesNotMatch(`${v.title} ${v.subtitle}`, /hasn.t started|no contest/i);
});

test('still-resolving renders a spinner state and no claim', () => {
  const v = resolveLeaderboardView({ resolving: true, count: 0, now: NOW });
  assert.equal(v.kind, 'loading');
});

test('no campaign to show at all', () => {
  const v = resolveLeaderboardView({ contest: null, count: 0, now: NOW });
  assert.equal(v.kind, 'noContest');
  // Truthful: nothing is published to this device, which is not the same claim as
  // "no campaign has started".
  assert.match(v.subtitle, /published|admin console/i);
});

test('a failed read is not reported as an empty board', () => {
  const v = resolveLeaderboardView({ contest: null, count: 0, failed: true, now: NOW });
  assert.equal(v.kind, 'failed');
  assert.match(v.subtitle, /retry|connection/i);
  assert.doesNotMatch(v.title, /no contests/i);
});

test('a campaign whose opening date has not arrived says so, with the date', () => {
  const v = resolveLeaderboardView({
    contest: contest({ startsAt: '2026-07-01T09:00:00Z', endsAt: '2026-07-31T00:00:00Z' }),
    count: 0,
    now: NOW,
  });
  assert.equal(v.kind, 'notStarted');
  assert.match(v.title, /not.*open yet/i);
  assert.match(v.subtitle, /Nollywood Rising Star/);
  assert.match(v.subtitle, /2026/);
});

test('a campaign past its deadline says it closed', () => {
  const v = resolveLeaderboardView({
    contest: contest({ endsAt: '2026-06-14T00:00:00Z' }),
    count: 0,
    now: NOW,
  });
  assert.equal(v.kind, 'ended');
  assert.match(v.title, /closed/i);
});

test('a campaign marked live outside its own window is not reported as a vote drought', () => {
  // getVotingWindow's `not_live`: stored status is not LIVE but the dates are
  // open. The screen must not tell the user to go vote.
  const v = resolveLeaderboardView({
    contest: contest({ status: 'CLOSED', startsAt: '2026-06-01T00:00:00Z', endsAt: '2026-07-01T00:00:00Z' }),
    count: 0,
    now: NOW,
  });
  assert.equal(v.kind, 'notLive');
  assert.doesNotMatch(v.subtitle, /be the first to vote/i);
});

// The complaint, end to end: campaigns are running, the Leaderboard tab was opened
// without a contest id, and the screen said nothing had started. Composition of the
// two rules above — resolution and copy — so neither can regress quietly.
test('a running campaign opened from the tab never claims nothing has started', () => {
  const contests = [
    // The server lists created_at DESC, so the newest row is first: here that is the
    // campaign whose deadline already passed.
    contest({ id: 'expired', title: 'Open Mic', contestantCount: 9, endsAt: '2026-06-14T00:00:00Z' }),
    contest({ id: 'running', title: 'Nollywood Rising Star', contestantCount: 5 }),
  ];

  const featured = pickFeaturedContest(contests, NOW);
  assert.equal(featured?.id, 'running');

  const words = (kind: string, title: string, subtitle: string) => `${kind} ${title} ${subtitle}`;

  const empty = resolveLeaderboardView({ contest: featured, count: 0, now: NOW });
  assert.equal(empty.kind, 'noVotes');
  assert.doesNotMatch(words(empty.kind, empty.title, empty.subtitle), /no contest|not open|not started/i);

  const ranked = resolveLeaderboardView({ contest: featured, count: 5, now: NOW });
  assert.equal(ranked.kind, 'rankings');
});
