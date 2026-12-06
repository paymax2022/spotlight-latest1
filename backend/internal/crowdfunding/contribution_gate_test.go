package crowdfunding

// Issue #5, domain layer. These are PURE tests: the point they defend is that the
// card rail cannot drift from the wallet rail's gates, and drift is a property of
// the CODE SHAPE, not of any database row — so it is provable without a pool.
//
// The rule they pin:
//   - There is exactly ONE implementation of "may this campaign take money right
//     now", and both contribution rails consult it. A card rail that re-listed the
//     conditions could silently disagree with the wallet rail (the classic shape:
//     a paused campaign keeps accepting one payment method and not the other).
//   - A donation has no server-side price, so the validated amount IS the requested
//     amount — and if a campaign rule ever does adjust it, it must adjust it inside
//     the validation step, so the freeze, the gateway cross-check and the booking all
//     move together.
//   - The number that gets escrowed is the gateway-verified capture, and the domain
//     refuses, with zero writes, when it is not the number it agreed to.

import (
	"errors"
	"testing"
	"time"
)

func TestContributionGateErr(t *testing.T) {
	open := time.Now().Add(24 * time.Hour)
	paused := time.Now().Add(-time.Hour)
	deleted := time.Now().Add(-time.Hour)
	expired := time.Now().Add(-time.Hour)
	now := time.Now()

	tbl := []struct {
		name string
		gate campaignGate
		want error
	}{
		{"active passes", campaignGate{Status: "active", ReviewStatus: "ACTIVE", Deadline: open}, nil},
		{"soft-deleted is not found", campaignGate{Status: "active", ReviewStatus: "ACTIVE", Deadline: open, DeletedAt: &deleted}, ErrCampaignNotFound},
		// The one a per-rail copy would drop first: nothing about 'paused' is visible
		// in status, so a gate list written from memory of the columns misses it.
		{"owner-paused refuses money", campaignGate{Status: "active", ReviewStatus: "ACTIVE", Deadline: open, PausedAt: &paused}, ErrCampaignPaused},
		{"not active", campaignGate{Status: "draft", ReviewStatus: "ACTIVE", Deadline: open}, ErrCampaignNotAccepting},
		{"published without review", campaignGate{Status: "active", ReviewStatus: "PENDING", Deadline: open}, ErrCampaignNotReviewed},
		{"past deadline", campaignGate{Status: "active", ReviewStatus: "ACTIVE", Deadline: expired}, ErrCampaignDeadline},
	}
	for _, tc := range tbl {
		t.Run(tc.name, func(t *testing.T) {
			got := tc.gate.err(now)
			if !errors.Is(got, tc.want) {
				t.Fatalf("gate err = %v, want %v", got, tc.want)
			}
		})
	}
}

// TestContributionGateErr_PausedBeatsNotActive fixes the ordering: a campaign that
// is BOTH paused and no longer active must report the pause. It matters because the
// handler maps them to different HTTP statuses, and a caller (or an auditor reading
// a refusal log) must not be told "this campaign is closed" about one that its
// creator stopped mid-flight.
func TestContributionGateErr_PausedBeatsNotActive(t *testing.T) {
	paused := time.Now().Add(-time.Minute)
	g := campaignGate{Status: "closed", ReviewStatus: "ACTIVE", Deadline: time.Now().Add(time.Hour), PausedAt: &paused}
	if err := g.err(time.Now()); !errors.Is(err, ErrCampaignPaused) {
		t.Fatalf("err = %v, want ErrCampaignPaused", err)
	}
}

func TestVerifiedAmountMustMatchTheFrozenRequest(t *testing.T) {
	if err := checkVerifiedAmount(50_000, 50_000); err != nil {
		t.Fatalf("equal amounts refused: %v", err)
	}
	// Both directions: over-capture (the payer's card was charged more than the
	// campaign agreed to take) and under-capture (booking the frozen figure would
	// post ledger legs for kobo that never arrived, leaving the journal unbalanced).
	for _, tc := range []struct{ frozen, verified int64 }{{50_000, 60_000}, {50_000, 40_000}, {50_000, 0}} {
		err := checkVerifiedAmount(tc.frozen, tc.verified)
		if !errors.Is(err, ErrVerifiedAmountMismatch) {
			t.Errorf("checkVerifiedAmount(%d,%d) = %v, want ErrVerifiedAmountMismatch", tc.frozen, tc.verified, err)
		}
	}
}

// TestContributionMinimumIsTheSameOnBothRails: the ₦1 floor is currently declared in
// two places (the wallet rail's `binding:"required,min=100"` and the card rail's
// pre-flight). This pins the constant so the two cannot drift by someone editing one
// literal.
func TestContributionMinimumIsTheSameOnBothRails(t *testing.T) {
	if ContributionMinimumKobo != 100 {
		t.Fatalf("ContributionMinimumKobo = %d, want 100 (₦1): it must equal the wallet rail's binding:\"required,min=100\"", ContributionMinimumKobo)
	}
	if err := checkContributionAmount(ContributionMinimumKobo - 1); !errors.Is(err, ErrContributionBelowMinimum) {
		t.Errorf("50 kobo accepted: %v", err)
	}
	if err := checkContributionAmount(ContributionMinimumKobo); err != nil {
		t.Errorf("the exact minimum was refused: %v", err)
	}
	if err := checkContributionAmount(0); !errors.Is(err, ErrContributionBelowMinimum) {
		t.Errorf("zero accepted: %v", err)
	}
	if err := checkContributionAmount(-5_000); !errors.Is(err, ErrContributionBelowMinimum) {
		t.Errorf("negative accepted: %v", err)
	}
}
