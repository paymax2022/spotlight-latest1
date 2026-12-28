package connectvoting

// LIVE-DB regression test for the campaign-stats undercount (Nollywood Rising Star:
// a contestant with 2 votes cast showed "1" on their Campaign Stats tile while the
// admin console showed "2").
//
// ROOT CAUSE, in one sentence: the tile summed connect_votes, which is the log of
// votes cast THROUGH THE APP, while votes cast on the website — and any paid vote
// whose tally projection the trigger skipped — live only in the universal engine's
// public.votes. The sum was complete; the log it read was not.
// See the header of Repository (THE TALLY SOURCE) and migration 20273100000000.
//
// WHY LIVE-DB AND NOT A FAKE: the fix is a Postgres VIEW that UNIONs two planes and
// anti-joins the projected rows on the trigger's own idempotency key. A mock accepts
// any SQL string, so it cannot tell a roster that counts a card purchase twice from
// one that counts it once — which is the entire risk of this change. These tests run
// the production trigger migrations' real behaviour: the connect_votes row is written
// by tg_connect_tally_follows_credit firing on the credit, exactly as a Paystack
// webhook does it, never by the test.
//
// Second defect covered here (contest scoping): GetRosterEntry aggregated
// connect_votes by option_ref with no contest filter at all, while the rank query two
// statements later scoped by contest_id. One contestant id carrying votes in more than
// one contest therefore reported the sum of BOTH on the tile — the opposite-direction
// version of the same missing definition.
//
// GATED ON TEST_DATABASE_URL only (see railTestPool):
//
//	TEST_DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:54322/postgres' \
//	  go test ./internal/connect/voting/ -run TestLiveDB_UnifiedTally -v

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

// tallyContest seeds a mirrored, open contest (legacy row + connect row under the same
// id, which is what 20261223000000_connect_contests_bridge.sql guarantees) with one
// active contestant. Cleanups are registered child-first so LIFO ordering removes the
// votes before the contest rows they reference.
func tallyContest(t *testing.T, pool *pgxpool.Pool, title string) (contestID, contestantID string) {
	t.Helper()
	ctx := context.Background()
	contestID = uuid.NewString()
	contestantID = uuid.NewString()

	if _, err := pool.Exec(ctx, `
		INSERT INTO public.contests (id, name, slug, status)
		VALUES ($1, $2, $3, 'active')`,
		contestID, "ZZ tally "+contestID[:8], "zz-tally-"+contestID[:8]); err != nil {
		t.Fatalf("seed legacy contest: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.connect_contests (id, title, status, paid_vote_kobo)
		VALUES ($1, $2, 'open', 1000)`, contestID, title); err != nil {
		t.Fatalf("seed connect contest: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.contestants (id, name, connect_contest_id, status, is_active)
		VALUES ($1, $2, $3, 'active', true)`,
		contestantID, "ZZ Contestant "+contestantID[:8], contestID); err != nil {
		t.Fatalf("seed contestant: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.connect_votes WHERE contest_id = $1`, contestID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.votes WHERE contest_id = $1`, contestID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.vote_transactions WHERE contest_id = $1`, contestID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.contestants WHERE id = $1`, contestantID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.connect_contests WHERE id = $1`, contestID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.contests WHERE id = $1`, contestID)
	})
	return contestID, contestantID
}

// tallyVoter seeds just enough of a user to own a vote. auth.users is enough here:
// nothing on the tally path reads user_profiles, and no money moves in these tests.
func tallyVoter(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	id := uuid.NewString()
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO auth.users (id, email) VALUES ($1, $2)`,
		id, "connect-tally-test-"+id+"@example.invalid"); err != nil {
		t.Fatalf("seed auth.users voter: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM auth.users WHERE id = $1`, id)
	})
	return id
}

// creditPurchase books a paid vote the way the paid rails do: a vote_transactions row
// whose credit fires tg_connect_tally_follows_credit (which writes the connect_votes
// projection), plus the engine's own confirmed votes row carrying the same
// payment_reference. Both planes hold the purchase, which is why the view has to
// recognise the projection instead of adding the two sums.
func creditPurchase(t *testing.T, pool *pgxpool.Pool, contestID, contestantID, voterID string, votes int, amountNaira string) string {
	t.Helper()
	ctx := context.Background()
	txnID := uuid.NewString()
	ref := "SPT-TALLY-" + uuid.NewString()[:12]
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.vote_transactions
			(id, contest_id, contestant_id, voter_user_id, payment_reference, amount_expected,
			 votes_purchased, bonus_votes, total_votes_to_credit, payment_status, vote_credit_status)
		VALUES ($1,$2,$3,$4,$5,$6::numeric,$7,0,$7,'successful','credited')`,
		txnID, contestID, contestantID, voterID, ref, amountNaira, votes); err != nil {
		t.Fatalf("credit purchase: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.votes
			(contest_id, contestant_id, voter_user_id, vote_type, vote_quantity, vote_status,
			 transaction_id, payment_reference, confirmed_at)
		VALUES ($1,$2,$3,'paid',$4,'confirmed',$5,$6,now())`,
		contestID, contestantID, voterID, votes, txnID, ref); err != nil {
		t.Fatalf("record paid vote row: %v", err)
	}
	return ref
}

// castWebFreeVote records a free vote on the UNIVERSAL ENGINE only — the rail
// 20260730120000_vote_bridge_free_vote.sql writes, and the one the connect plane never
// sees. This is the vote the tile used to lose.
func castWebFreeVote(t *testing.T, pool *pgxpool.Pool, contestID, contestantID, voterID string, qty int) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `
		INSERT INTO public.votes
			(contest_id, contestant_id, voter_user_id, vote_type, vote_quantity, vote_status, confirmed_at)
		VALUES ($1,$2,$3,'free',$4,'confirmed',now())`,
		contestID, contestantID, voterID, qty); err != nil {
		t.Fatalf("cast engine free vote: %v", err)
	}
}

// TestLiveDB_UnifiedTallyCountsEveryRail is the reported case, end to end through the
// functions the phone actually calls.
func TestLiveDB_UnifiedTallyCountsEveryRail(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()
	repo := NewRepository(pool)
	contestID, contestantID := tallyContest(t, pool, "ZZ Unified Tally")
	webVoter := tallyVoter(t, pool)
	cardVoter := tallyVoter(t, pool)

	castWebFreeVote(t, pool, contestID, contestantID, webVoter, 1)
	creditPurchase(t, pool, contestID, contestantID, cardVoter, 1, "10.00")

	// First prove the premise, not just the fix: the connect plane alone really does
	// read 1 for a contestant who received 2 votes. If this ever returns 2, the rail
	// changed and the view's anti-join needs re-reading, not this assertion deleting.
	var connectOnly int
	if err := pool.QueryRow(ctx,
		`SELECT COALESCE(SUM(quantity),0) FROM public.connect_votes
		  WHERE contest_id = $1 AND option_ref = $2`,
		contestID, contestantID).Scan(&connectOnly); err != nil {
		t.Fatalf("read connect-only tally: %v", err)
	}
	if connectOnly != 1 {
		t.Fatalf("premise broken: connect_votes sums to %d, want 1 — the undercount this test exists for is gone or the projection changed", connectOnly)
	}

	// The Campaign Stats tile: GET /api/v1/connect/contestants/:id → GetRosterEntry.
	entry, err := repo.GetRosterEntry(ctx, contestantID, "")
	if err != nil {
		t.Fatalf("GetRosterEntry: %v", err)
	}
	if entry == nil {
		t.Fatalf("GetRosterEntry returned no row for an active contestant")
	}
	if entry.TotalVotes != 2 || entry.FreeVotes != 1 || entry.PaidVotes != 1 {
		t.Errorf("campaign stats tally = total %d (free %d, paid %d), want 2 (free 1, paid 1)",
			entry.TotalVotes, entry.FreeVotes, entry.PaidVotes)
	}
	// Rank is computed against the same tally, so a one-contestant roster is still #1.
	if entry.Rank != 1 {
		t.Errorf("rank = %d, want 1", entry.Rank)
	}

	// The roster list screen, the results table and the contest card must agree with it.
	roster, err := repo.ListRoster(ctx, contestID, false, "")
	if err != nil {
		t.Fatalf("ListRoster: %v", err)
	}
	if len(roster) != 1 {
		t.Fatalf("roster length = %d, want 1", len(roster))
	}
	if roster[0].TotalVotes != 2 {
		t.Errorf("ListRoster total_votes = %d, want 2", roster[0].TotalVotes)
	}
	if roster[0].FreeVotes != 1 || roster[0].PaidVotes != 1 {
		t.Errorf("ListRoster buckets = free %d paid %d, want 1 and 1",
			roster[0].FreeVotes, roster[0].PaidVotes)
	}

	results, err := repo.Results(ctx, contestID)
	if err != nil {
		t.Fatalf("Results: %v", err)
	}
	if len(results) != 1 || results[0].TotalVotes != 2 {
		t.Errorf("Results = %+v, want one row totalling 2", results)
	}

	contests, err := repo.ListContestsByStatus(ctx, contestListMaxLimit, []string{"open"})
	if err != nil {
		t.Fatalf("ListContestsByStatus: %v", err)
	}
	var found bool
	for _, c := range contests {
		if c.ID == contestID {
			found = true
			// The contest card's number is the sum of its own roster rows, so a
			// campaign total below the participant's own total is the report verbatim.
			if c.TotalVotes != 2 {
				t.Errorf("contest card total_votes = %d, want 2", c.TotalVotes)
			}
			if c.ContestantCount != 1 {
				t.Errorf("contest card contestant_count = %d, want 1", c.ContestantCount)
			}
		}
	}
	if !found {
		t.Fatalf("seeded contest %s missing from ListContestsByStatus(open)", contestID)
	}
}

// TestLiveDB_UnifiedTallyCountsAPurchaseOnce guards the other side of the same number:
// a credited purchase exists in BOTH planes, so a naive union would report 2 votes for
// a 1-vote purchase. The view skips engine rows whose projection is present.
func TestLiveDB_UnifiedTallyCountsAPurchaseOnce(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()
	repo := NewRepository(pool)
	contestID, contestantID := tallyContest(t, pool, "ZZ No Double Count")
	voter := tallyVoter(t, pool)

	// 10 purchased + 5 bonus arrives as ONE credit of 15 on both planes.
	creditPurchase(t, pool, contestID, contestantID, voter, 15, "1000.00")

	entry, err := repo.GetRosterEntry(ctx, contestantID, "")
	if err != nil {
		t.Fatalf("GetRosterEntry: %v", err)
	}
	if entry == nil {
		t.Fatalf("no roster entry for an active contestant")
	}
	if entry.TotalVotes != 15 {
		t.Errorf("total_votes = %d, want 15 — a projected purchase counted twice", entry.TotalVotes)
	}
	if entry.PaidVotes != 15 {
		t.Errorf("paid_votes = %d, want 15", entry.PaidVotes)
	}

	// Reversal: the admin rail flips the engine row and the trigger deletes the
	// projection, so BOTH sides stop counting it. Showing votes a refund took back is
	// worse than a tile that needs a refresh.
	if _, err := pool.Exec(ctx,
		`UPDATE public.votes SET vote_status = 'reversed', reversed_at = now()
		  WHERE contest_id = $1 AND vote_status = 'confirmed'`, contestID); err != nil {
		t.Fatalf("reverse engine row: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`UPDATE public.vote_transactions SET vote_credit_status = 'reversed', payment_status = 'refunded'
		  WHERE contest_id = $1`, contestID); err != nil {
		t.Fatalf("reverse transaction: %v", err)
	}

	after, err := repo.GetRosterEntry(ctx, contestantID, "")
	if err != nil {
		t.Fatalf("GetRosterEntry after refund: %v", err)
	}
	if after.TotalVotes != 0 {
		t.Errorf("total_votes after refund = %d, want 0", after.TotalVotes)
	}
}

// TestLiveDB_TallyIsScopedToItsContest is the over-count half: an option_ref that
// carries votes in two contests must report one contest's votes, because the tile, the
// rank and the progress line all describe a single contest.
func TestLiveDB_TallyIsScopedToItsContest(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()
	repo := NewRepository(pool)

	homeID, contestantID := tallyContest(t, pool, "ZZ Scoped Home")
	otherID, _ := tallyContest(t, pool, "ZZ Scoped Other")
	voter := tallyVoter(t, pool)

	// 2 votes in the contestant's own contest, 5 against the SAME option_ref in the
	// other one. connect_votes has no FK tying option_ref to a contestant row, so this
	// is what a re-used label or a re-keyed promotion produces.
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.connect_votes (contest_id, voter_id, option_ref, paid, quantity, amount_kobo)
		VALUES ($1,$2,$3,false,2,0), ($4,$2,$3,false,5,0)`,
		homeID, voter, contestantID, otherID); err != nil {
		t.Fatalf("seed split-contest votes: %v", err)
	}

	entry, err := repo.GetRosterEntry(ctx, contestantID, "")
	if err != nil {
		t.Fatalf("GetRosterEntry: %v", err)
	}
	if entry.TotalVotes != 2 {
		t.Errorf("total_votes = %d, want 2 — votes from another contest leaked in (contest_id = %q)",
			entry.TotalVotes, entry.ContestID)
	}
	if entry.ContestID != homeID {
		t.Errorf("entry contest_id = %q, want %q", entry.ContestID, homeID)
	}

	// And the other contest's reads must not pick up the home contest's rows either.
	results, err := repo.Results(ctx, otherID)
	if err != nil {
		t.Fatalf("Results(other): %v", err)
	}
	for _, r := range results {
		if r.OptionRef == contestantID && r.TotalVotes != 5 {
			t.Errorf("Results in %s for the shared option = %d, want 5", otherID, r.TotalVotes)
		}
	}
}
