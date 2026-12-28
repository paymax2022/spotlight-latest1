# ADR-PR<pr-number>: Mirror credited paid votes into the connect tally

- **Status:** Accepted
- **Date:** 2026-08-31
- **Module:** voting (money path)

## Context

A wallet purchase debited ₦5,000, returned `votesCredited: 50`, and the
contestant's displayed count stayed at zero.

Both halves were working. The purchase writes the **universal** engine —
`votes`, `vote_totals` — via `incrementVoteTotals()`. The mobile roster and
leaderboard are served by Go's `ListRoster`, which sums
`connect_votes.quantity` (`backend/internal/connect/voting/repo.go:34`). Free
votes cast through the connect path write `connect_votes`; paid votes bought
through the web path never did. Nothing joined the two engines, so the money
path wrote a plane the app does not read.

The ledger itself was correct throughout: balanced `DEBIT`/`CREDIT` of 500000
kobo. This was a projection gap, not an accounting one.

## Decision

**1. Mirror, do not migrate.** A credited purchase is projected into
`connect_votes` by a new bridge (`src/server/voting-bridge/connect-tally.ts`).
Neither engine changes. `paid-vote.service.ts` and `totals.service.ts` are
brownfield-protected; per the `vote-bridge` skill they are imported and called,
never edited.

**2. The database supplies idempotency.** `connect_votes` already carries
`uq_connect_votes_idem`, a partial unique index on `idempotency_key`. The key is
`connect-tally:<payment reference>`. A Paystack webhook and a browser redirect
verifying the same transaction therefore collapse to one row, rather than
doubling somebody's votes — the TOCTOU the vote-bridge skill documents in
`verifyAndCreditPaidVote()`.

**3. A mirror failure never fails the purchase.** By the time the bridge runs the
money has moved and the votes are credited in the universal engine. Returning an
error would report a failed purchase that actually succeeded. It returns a reason
the caller logs loudly, and because the write is idempotent the miss is
replayable (`scripts/dev/repair-connect-tally.sh`).

**4. The card path gets a v2 route.** `app/api/votes/paid/verify/route.ts` is
protected, so `app/api/v2/votes/paid/verify/route.ts` calls the same protected
service unchanged and adds the mirror. Mobile now calls v2. It reads the
transaction row back rather than trusting the request body — the caller never
sends the contestant, the quantity or the buyer.

## Consequences

- The buyer sees the votes they paid for. Verified end to end: the reported
  purchase now returns `votes=50, rank=1` from `ListRoster`.
- Bonus votes count in the tally (`total_votes_to_credit`), while `amount_kobo`
  records money actually paid.
- A contestant that is not on the contest is refused, mirroring Go's
  `checkRosterTarget`, so a mispassed id cannot accumulate a phantom tally.

## Known limitations, deliberately not solved here

- **No reversal path.** `vote_totals` models reversals (`reversed_votes`);
  `connect_votes` has no equivalent. A refunded purchase keeps its connect votes.
  This predates the bridge — the connect plane never had a reversal concept — but
  the mirror now makes refunded paid votes visible where before they were absent
  from that plane entirely. Needs its own design.
- **Anonymous card purchases cannot be mirrored.** `connect_votes.voter_id` is
  NOT NULL and FKs `auth.users`. Those buyers still see no movement; the route
  logs a warning rather than dropping it silently.
- **The two engines remain two engines.** This projects one direction for one
  event. Consolidating them is a much larger piece of work.

## Addendum (2026-12-28): the read side gets one definition

The mirror above fixed one event in one direction. The report that followed it was
the same missing definition seen from the other seat: Nollywood Rising Star showed
**campaign stats total 1** while the participant had **2 votes and 1 like**, and the
admin console — reading the universal engine — showed 2.

Root cause: `ListRoster`, `Results`, `GetRosterEntry` and the contest card each summed
`connect_votes` directly. That log is complete for votes cast *through the app* and
incomplete for everything else — a free vote cast on the website never reaches the
connect plane, and a credited purchase whose projection the trigger skipped
(`bridge_outbox` reasons `missing_voter`, `invalid_quantity`, `invalid_amount`,
`contest_not_in_connect_plane`, `contestant_not_in_contest`) is absent by design.
Nothing was wrong with the sums; the log they read was not the whole record.

**Decision: derive at read time, in one place.** `public.contest_vote_tally`
(`supabase/migrations/20273100000000_unified_contest_vote_tally.sql`) FULL JOINs the
two planes per `(contest_id, option_ref)`, buckets `free_votes` / `paid_votes`, and
anti-joins engine paid rows onto the mirror's own idempotency key
(`'connect-tally:' || payment_reference`) so a projected purchase counts once. Every
vote COUNT in `backend/internal/connect/voting/repo.go` and
`backend/internal/connect/console/voting.go` reads that view. A view rather than a
second counter table was chosen because a cached tally is exactly the artefact that
drifted before (`20261003125654_fix_vote_totals_null_round_fragments.sql`), and because
derived reads fix historical rows with no backfill and no new writer on the money path.

Deliberate halves of this change:

- **Row-level vote reads stay on `connect_votes`** — `MyVotes`, `Supporters`,
  notifications. They need per-voter identity, amount and timestamp; a tally view
  carries none of that.
- **Console revenue stays on `connect_votes`.** `amount_kobo` exists only in the
  connect ledger; the engine prices purchases on `vote_transactions` in Naira.
  Reconciling them is a money change with its own audit, so a vote whose projection
  was skipped appears as a vote without its kobo. Counting a vote that happened is the
  bug; inventing a figure this plane cannot trace to a ledger row would be worse.
- **`contestant_votes` / `contestants.total_votes` are not part of this.** That is the
  competitions module's own cached column, a third plane, with its own writers.

**Still open, in the opposite direction.** There is no connect→engine projection:
`repo.go:267` (free), `repo.go:299` (paid) and `eviction_repo.go:254` write
`connect_votes` only, and nothing in `internal/connect` writes `public.votes`. So an
app-cast free vote that has no engine row is invisible to engine readers — the website
leaderboard and the admin console's `getLeaderboard` off `vote_totals`. This change
makes the app and the connect console agree with the ledger; it does not make the
website agree with the app. Closing that needs either a reverse projection (a second
trigger on the connect plane, with its own reversal rules) or moving engine reads onto
this view, which touches `totals.service.ts` — brownfield-protected under the
`vote-bridge` skill. Either way it is its own change, not a rider on a tally fix.
