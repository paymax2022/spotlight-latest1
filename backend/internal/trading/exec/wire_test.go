package exec

// The wire, end to end: a pipeline decision, bridged, transmitted through the real envelope, into an
// adapter that actually fills — and the outcome still reporting that no money moved.
//
// Before this file the two halves of the execution boundary had never been in the same call. venue
// had no importer outside itself, and pipeline's Order was a value nothing converted, so every claim
// about "executes nothing" was a claim about a package nobody entered. These tests are the first
// time a decision reaches a fill, and they pin the two properties that make that safe to have:
//   - a paper fill is never money: the bridge asks the adapter and reports the answer, so a caller
//     cannot book a ledger leg from a simulation;
//   - an envelope refusal through the bridge leaves the venue's book empty, so "the guard said no"
//     and "the venue said no" are both provably *not executed* rather than merely unreported.
//
// venue.AllowAll is used deliberately and is named for it: it is a TESTS-ONLY guard. Production
// passes the risk engine, and the veto case below shows what a real guard does through this path.

import (
	"context"
	"errors"
	"testing"

	"spotlight/backend/internal/trading/paper"
	"spotlight/backend/internal/trading/quant/risk"
	"spotlight/backend/internal/trading/venue"
)

func TestRunReachesARealFillAndStillReportsNoMoney(t *testing.T) {
	v := paper.New("sim", paper.WithSlippageBps(25), paper.WithFeeBps(10), paper.WithQuote("BTC", 600_000_000))
	out := Run(context.Background(), v, venue.AllowAll{}, approvedResult(), "k1")
	if !out.Transmitted || out.Reason != ReasonTransmitted {
		t.Fatalf("the decision never reached the venue: %+v", out)
	}
	// The size the risk engine approved is the size that filled, to the kobo.
	if out.Order.NotionalKobo != 25_000_000 || out.Fill.FilledNotionalKobo != out.Order.NotionalKobo {
		t.Fatalf("size moved across the bridge: order=%d fill=%d", out.Order.NotionalKobo, out.Fill.FilledNotionalKobo)
	}
	if out.Fill.AvgPriceKobo != 600_000_000*10_025/10_000 {
		t.Errorf("fill price = %d, want the quote slipped adversely", out.Fill.AvgPriceKobo)
	}
	if out.Settles {
		t.Errorf("a paper fill was reported as money to reconcile: %+v", out)
	}
	if v.Fills() != 1 {
		t.Errorf("paper book holds %d fills, want 1", v.Fills())
	}
}

// Retrying an interrupted request is the normal case, and the same key must not create a second
// position. The bridge generates no key of its own, so this is a property of the pair.
func TestRetryingTheSameKeyFillsOnceAcrossTheBridge(t *testing.T) {
	v := paper.New("sim", paper.WithQuote("BTC", 600_000_000))
	first := Run(context.Background(), v, venue.AllowAll{}, approvedResult(), "k1")
	second := Run(context.Background(), v, venue.AllowAll{}, approvedResult(), "k1")
	if !first.Transmitted || !second.Transmitted {
		t.Fatalf("retry refused: %+v %+v", first, second)
	}
	if first.Fill != second.Fill {
		t.Errorf("the retry produced a different fill: %+v then %+v", first.Fill, second.Fill)
	}
	if v.Fills() != 1 {
		t.Errorf("paper book holds %d fills for one key, want 1", v.Fills())
	}
}

// A risk veto must leave the venue untouched, through the bridge rather than only inside the
// envelope: nothing in the book, no fill to reconcile, and the reason attributable to the guard.
func TestAGuardVetoThroughTheBridgeFillsNothing(t *testing.T) {
	v := paper.New("sim", paper.WithQuote("BTC", 600_000_000))
	out := Run(context.Background(), v, vetoGuard(errVetoed), approvedResult(), "k1")
	if out.Transmitted {
		t.Errorf("a vetoed order reported itself transmitted: %+v", out)
	}
	if !errors.Is(out.Err, venue.ErrPreTradeVetoed) || out.Reason != ReasonEnvelope {
		t.Errorf("veto misattributed: reason=%q err=%v", out.Reason, out.Err)
	}
	if v.Fills() != 0 {
		t.Errorf("a vetoed order still filled: %+v", mustReconcile(t, v))
	}
	if out.Fill.Status != venue.StatusRejected {
		t.Errorf("refusal fill status = %q, want rejected", out.Fill.Status)
	}
}

// The kill switch is the incident lever, so it has to work on this path too — and the reason must
// read as an envelope refusal, never as a venue error an on-call would chase in the adapter.
func TestAKilledVenueRefusesThroughTheBridge(t *testing.T) {
	v := paper.New("sim", paper.WithQuote("BTC", 600_000_000))
	v.Kill()
	out := Run(context.Background(), v, venue.AllowAll{}, approvedResult(), "k1")
	if out.Transmitted || out.Reason != ReasonEnvelope || !errors.Is(out.Err, venue.ErrKilled) {
		t.Fatalf("kill switch did not stop the bridge: %+v", out)
	}
	if v.Fills() != 0 {
		t.Errorf("a killed venue filled: %+v", mustReconcile(t, v))
	}
}

// The consequence commit 6 was written for: a fill through this bridge is the first thing in the
// codebase that measures realised slippage, so exactly one declared breaker stops being a gap, and
// the ones that need a LOST trade stay gaps. Over-claiming coverage is the bug; this pins the line.
func TestABridgedFillClosesExactlyTheSlippageGap(t *testing.T) {
	v := paper.New("sim", paper.WithSlippageBps(25), paper.WithQuote("BTC", 600_000_000))
	before := codesOf(risk.CircuitUnmeasured(v.CircuitInputs(), deployedCircuit()))
	// A venue with no fills observes nothing, so the deployed policy reads as six gaps here — the
	// series axes belong to the pipeline, not to the adapter, and this view says so.
	if want := "DATA_STALE PRICE_ANOMALY CONSECUTIVE_LOSSES LOSS_RATE ABNORMAL_SLIPPAGE VOL_SPIKE"; before != want {
		t.Fatalf("empty venue gap list = %q, want %q", before, want)
	}
	Run(context.Background(), v, venue.AllowAll{}, approvedResult(), "k1")
	after := codesOf(risk.CircuitUnmeasured(v.CircuitInputs(), deployedCircuit()))
	// Exactly one entry disappears, and it is the one this fill measured. Nothing else may move:
	// the venue has no outcome data, so a loss breaker closing here would be an over-claim.
	if want := "DATA_STALE PRICE_ANOMALY CONSECUTIVE_LOSSES LOSS_RATE VOL_SPIKE"; after != want {
		t.Errorf("gap list after one fill = %q, want %q", after, want)
	}
}

func deployedCircuit() risk.CircuitConfig {
	return risk.CircuitConfig{MaxConsecutiveLosses: 5, MaxLossRateBps: 6000, MaxSlippageBps: 50, MaxVolSpikeBps: 20_000}
}

func mustReconcile(t *testing.T, v *paper.Venue) []venue.Fill {
	t.Helper()
	f, err := v.Reconcile(context.Background())
	if err != nil {
		t.Fatalf("reconcile: %v", err)
	}
	return f
}

// codesOf renders a breach list as one comparable string, so a gap-list claim is an equality on the
// whole set rather than a membership check that misses an unexpected extra entry.
func codesOf(bs []risk.Breach) string {
	out := ""
	for i, b := range bs {
		if i > 0 {
			out += " "
		}
		out += b.Code
	}
	return out
}
