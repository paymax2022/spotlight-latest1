package pooling

// Second-join regression for the preview rail, found while reproducing staging's dead
// pooling write rails on 2026-12-23 (pool c3de6eea-341b-4062-81ad-baf9d8786769).
//
// Quote returns the manifest's non-contributing rows (PENDING / DECLINED / WITHDRAWN /
// VOIDED) at the END of Participants, priced at zero — quote.go's history loop.
// PreviewQuote identified the candidate by position, as the final entry, which is only
// true while every existing row contributes. Transport's previewOf prices the candidate
// against quoteInput(members), which passes EVERY row whatever its state, so the moment a
// pool holds one unanswered request the "candidate" read back is that other rider's
// history row: !Contributes, and the answer is UNKNOWN_MEMBER "preview row was not
// allocated a seat" — a 409 POOL_STATE_CONFLICT on POST /mobility/pools/{id}/preview and
// on the next commuter's join. Because a declined row is kept as history rather than
// deleted, one decline made the whole pool permanently unjoinable.

import (
	"testing"
)

func previewInput() QuoteInput {
	return QuoteInput{
		FareKobo: 1_000_000, RouteLengthM: 10_000, CommissionBps: 500,
		PrimaryRiderID: "A",
	}
}

// TestPreviewQuote_CandidateFoundWithHistoryRowsAboard is the red case: two rows aboard
// that contribute nothing, then a fresh candidate. The candidate must be the share that
// comes back, and its money must be the money the same candidate is quoted against an
// empty manifest — a history row holds no seat and must not move anyone's price.
func TestPreviewQuote_CandidateFoundWithHistoryRowsAboard(t *testing.T) {
	cand := Leg{RiderID: "C", PickupM: 3_000, DropoffM: 7_000}

	// The same candidate against a manifest of contributing rows only: the reference's
	// own trial, whose request() prices terms + approved legs and never lists the pending
	// card in the manifest. This is the number a commuter is shown and authorises (D-8).
	_, want, err := PreviewQuote(previewInput(), cand)
	if err != nil {
		t.Fatalf("preview with no history rows: %v", err)
	}

	in := previewInput()
	in.Joiners = []Leg{
		{RiderID: "B", State: StatePending, PickupM: 1_000, DropoffM: 9_500},
		{RiderID: "D", State: StateDeclined, PickupM: 2_000, DropoffM: 8_000},
	}
	q, got, err := PreviewQuote(in, cand)
	if err != nil {
		t.Fatalf("preview with a PENDING and a DECLINED row aboard: %v — this is the "+
			"POOL_STATE_CONFLICT/UNKNOWN_MEMBER that made the second join impossible", err)
	}
	if got.RiderID != "C" {
		t.Errorf("previewed rider = %q, want the candidate %q", got.RiderID, "C")
	}
	if got.Role != RoleJoiner {
		t.Errorf("previewed role = %q, want joiner — the positional read answered with A's row", got.Role)
	}
	if !got.Contributes {
		t.Errorf("candidate share Contributes = false, want true")
	}
	if *got != *want {
		t.Errorf("candidate share = %+v, want the history-free quote %+v — a row that "+
			"contributes nothing must not change the price a commuter is shown", *got, *want)
	}
	if err := q.AssertInvariants(); err != nil {
		t.Fatalf("preview invariants with history rows: %v", err)
	}
	if q.Contributing != 1 {
		t.Errorf("Contributing = %d, want 1 (only the candidate takes a seat)", q.Contributing)
	}
	if q.Excluded != 2 {
		t.Errorf("Excluded = %d, want 2 (both history rows stay in the manifest at zero)", q.Excluded)
	}
	// A's leg is the whole route and is unaffected by who is waiting.
	if pr := q.Participants[0]; pr.Role != RolePrimary || pr.TravelledM != 10_000 {
		t.Errorf("first participant = %+v, want the primary leg over the whole route", pr)
	}
}

// TestPreviewQuote_ApprovedRowAboardIsNotTheCandidate covers the other way the positional
// read could answer with the wrong rider: with a contributing row already aboard, the
// candidate is second-to-last among contributors and last in the list only when it is the
// final leg appended. Identify by rider, so an approved joiner's share is never handed to
// a newcomer as their own price.
func TestPreviewQuote_ApprovedRowAboardIsNotTheCandidate(t *testing.T) {
	in := previewInput()
	in.Joiners = []Leg{{RiderID: "E", State: StateApproved, PickupM: 4_000, DropoffM: 9_000}}

	q, sh, err := PreviewQuote(in, Leg{RiderID: "C", PickupM: 3_000, DropoffM: 7_000})
	if err != nil {
		t.Fatalf("preview with one approved joiner aboard: %v", err)
	}
	if sh.RiderID != "C" {
		t.Fatalf("previewed rider = %q, want C", sh.RiderID)
	}
	var aboard *Share
	for i := range q.Participants {
		if q.Participants[i].RiderID == "E" {
			aboard = &q.Participants[i]
		}
	}
	if aboard == nil {
		t.Fatalf("E disappeared from the manifest: %+v", q.Participants)
	}
	if *aboard == *sh {
		t.Errorf("candidate and the approved joiner share the identical money %+v — two "+
			"different legs cannot both be F*d/D split the same way", *sh)
	}
}

// TestPreviewQuote_StillRefusesAnUnseatableCandidate keeps the guard the positional read
// was partly standing in for: a leg the engine refuses to price is an error, not a zero
// share returned under somebody else's id.
func TestPreviewQuote_StillRefusesAnUnseatableCandidate(t *testing.T) {
	in := previewInput()
	in.Joiners = []Leg{{RiderID: "B", State: StatePending, PickupM: 1_000, DropoffM: 9_500}}

	for _, bad := range []Leg{
		{RiderID: "Z", PickupM: 9_000, DropoffM: 4_000},  // backwards
		{RiderID: "Z", PickupM: 5_000, DropoffM: 12_000}, // past the route end
	} {
		if _, _, err := PreviewQuote(in, bad); err == nil {
			t.Errorf("preview accepted the leg %+v", bad)
		} else if r := AsError(err).Rule; r != RuleRouteMismatch {
			t.Errorf("leg %+v refused with rule %q, want %q", bad, r, RuleRouteMismatch)
		}
	}
}
