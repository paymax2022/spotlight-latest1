package trading

// Commit 8: the coverage row must read the adapter that is actually wired.
//
// Until now breakerUnmeasured projected risk.SeriesOnly — a constant. That made the deployed
// answer correct by luck: the four gaps ARE open today, but the code said so because a line of
// prose was copied into a mask, not because anything consulted the venue. The moment a caller
// wires a filling adapter, the row would keep reporting four asleep guards while the fills were
// sitting in the object right next to it — which is the same zero-read-as-clean illusion this arc
// has closed three times, now living in the *reporting* layer instead of the input layer.
//
// These tests pin the derivation, and the one that matters most is the negative: a paper venue
// that has genuinely filled must close NOTHING on the deployed row, because its fills are
// simulations and it declares Settles:false. Crediting coverage an adapter cannot defend is the
// over-claim commit 6 was written about, pointed at the console this time.

import (
	"context"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"spotlight/backend/internal/trading/paper"
	"spotlight/backend/internal/trading/quant/risk"
	"spotlight/backend/internal/trading/venue"
)

// venueOrder is a well-formed order the paper venue will accept, so the tests below can produce a
// venue that has really filled something rather than one configured to look like it.
var venueOrder = venue.Order{
	ClientOrderID: "cov-1", Strategy: "momentum", Asset: "BTC",
	Side: venue.Long, NotionalKobo: 500_000, StopDistanceBps: 120,
}

// filledPaper returns a paper venue that has produced at least one fill with adverse slippage, so
// its own CircuitInputs reports a non-zero realised slippage AND the matching Observed bit.
func filledPaper(t *testing.T) *paper.Venue {
	t.Helper()
	v := paper.New("paper-cov", paper.WithQuote("BTC", 50_000_000), paper.WithSlippageBps(25))
	if _, err := venue.Transmit(context.Background(), v, venue.AllowAll{}, venueOrder); err != nil {
		t.Fatalf("premise: the paper venue must fill, got %v", err)
	}
	in := v.CircuitInputs()
	if in.ObservedSlippageBps <= 0 || in.Observed&risk.CircuitSlippage == 0 {
		t.Fatalf("premise: a filled paper venue must report measured slippage, got %+v", in)
	}
	return v
}

// settling is a test adapter that claims whatever axes the case names AND declares it moves real
// money — the only combination the projection is allowed to credit.
type settling struct {
	name  string
	input risk.CircuitInputs
}

func (s settling) Name() string              { return s.name }
func (s settling) Enabled() bool             { return true }
func (s settling) WithdrawalsDisabled() bool { return true }
func (s settling) Killed() bool              { return false }
func (s settling) Kill()                     {}
func (s settling) Settles() bool             { return true }
func (s settling) CircuitInputs() risk.CircuitInputs {
	return s.input
}
func (s settling) Submit(context.Context, venue.Order) (venue.Fill, error) {
	return venue.Fill{Status: venue.StatusFilled}, nil
}
func (s settling) Cancel(context.Context, string) error { return nil }
func (s settling) Reconcile(context.Context) ([]venue.Fill, error) {
	return nil, nil
}

// silent is an adapter that satisfies venue.Adapter and nothing else. The projection must treat it
// as reporting no inputs at all — it cannot be asked what it measured, so it measures nothing.
type silent struct{ name string }

func (s silent) Name() string              { return s.name }
func (s silent) Enabled() bool             { return true }
func (s silent) WithdrawalsDisabled() bool { return true }
func (s silent) Killed() bool              { return false }
func (s silent) Kill()                     {}
func (s silent) Submit(context.Context, venue.Order) (venue.Fill, error) {
	return venue.Fill{Status: venue.StatusRejected}, nil
}
func (s silent) Cancel(context.Context, string) error            { return nil }
func (s silent) Reconcile(context.Context) ([]venue.Fill, error) { return nil, nil }

const (
	allFourGaps  = "DATA_STALE CONSECUTIVE_LOSSES LOSS_RATE ABNORMAL_SLIPPAGE"
	threeOfFour  = "DATA_STALE CONSECUTIVE_LOSSES LOSS_RATE"
	seriesClosed = "CONSECUTIVE_LOSSES LOSS_RATE ABNORMAL_SLIPPAGE"
)

func gapList(b []risk.Breach) string {
	out := ""
	for i, x := range b {
		if i > 0 {
			out += " "
		}
		out += x.Code
	}
	return out
}

// A build with nothing wired reports the series-only gaps, and the row has to say that nothing is
// wired rather than silently rendering the same list as if it had consulted something.
func TestCoverageNothingWiredStillReportsItsSource(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	got := gapList(breakerUnmeasured(circuit, nil))
	if got != allFourGaps {
		t.Fatalf("nil adapter gaps = %q, want %q", got, allFourGaps)
	}
	row := breakerCoverageRow(circuit, nil)
	wired, ok := row["wired"].(gin.H)
	if !ok {
		t.Fatalf("the row must name what it consulted, got %#v", row["wired"])
	}
	if wired["venue"] != "none" || wired["settles"] != false || wired["reports_inputs"] != false {
		t.Errorf("wired = %#v, want venue:none settles:false reports_inputs:false", wired)
	}
}

// The adapter shipped in this build: reject-all, no inputs. Four gaps, and the row names it.
func TestCoverageNoopAdapterClosesNoGap(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	noop := venue.NewNoopAdapter("noop")
	if got := gapList(breakerUnmeasured(circuit, noop)); got != allFourGaps {
		t.Fatalf("NoopAdapter gaps = %q, want %q", got, allFourGaps)
	}
	wired := breakerCoverageRow(circuit, noop)["wired"].(gin.H)
	if wired["venue"] != "noop" || wired["reports_inputs"] != false {
		t.Errorf("wired = %#v, want venue:noop reports_inputs:false", wired)
	}
}

// An adapter that cannot answer the question gets no credit for it. The point of this case is that
// the projection asks rather than assumes: absence of a method is reported, not guessed away.
func TestCoverageSilentAdapterIsReportedAsSilent(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	if got := gapList(breakerUnmeasured(circuit, silent{"legacy"})); got != allFourGaps {
		t.Fatalf("silent adapter gaps = %q, want %q", got, allFourGaps)
	}
	wired := breakerCoverageRow(circuit, silent{"legacy"})["wired"].(gin.H)
	if wired["venue"] != "legacy" || wired["reports_inputs"] != false || wired["settles"] != false {
		t.Errorf("wired = %#v, want venue:legacy reports_inputs:false settles:false", wired)
	}
}

// THE MARQUEE CASE. A paper venue that has really filled reports measured slippage, and the fills
// are simulations: Settles() is false. Crediting them would let a §12 PAPER rung look like live
// protection on the admin console, and would break the rule commit 6 established in the opposite
// direction — an unmeasured axis is an admission, never a gift.
func TestCoverageSimulatedFillsCloseNothing(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	v := filledPaper(t)
	if v.Settles() {
		t.Fatal("premise: the paper venue must not settle money")
	}
	if got := gapList(breakerUnmeasured(circuit, v)); got != allFourGaps {
		t.Fatalf("filled paper venue gaps = %q, want %q — a simulation cannot close a guard", got, allFourGaps)
	}
	wired := breakerCoverageRow(circuit, v)["wired"].(gin.H)
	// Both facts are on the row so an operator can see WHY nothing closed: the venue does answer the
	// question, and the answer is that its fills settle no money.
	if wired["venue"] != "paper-cov" || wired["reports_inputs"] != true || wired["settles"] != false {
		t.Errorf("wired = %#v, want venue:paper-cov reports_inputs:true settles:false", wired)
	}
}

// A real adapter that settles and measures slippage closes exactly that one gap, and the other
// three stay open with their own named dependency.
func TestCoverageSettlingAdapterClosesOnlyWhatItMeasures(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	a := settling{name: "real", input: risk.CircuitInputs{
		ObservedSlippageBps: 12, Observed: risk.CircuitSlippage,
	}}
	if got := gapList(breakerUnmeasured(circuit, a)); got != threeOfFour {
		t.Fatalf("slippage-only adapter gaps = %q, want %q", got, threeOfFour)
	}
	wired := breakerCoverageRow(circuit, a)["wired"].(gin.H)
	if wired["venue"] != "real" || wired["settles"] != true || wired["reports_inputs"] != true {
		t.Errorf("wired = %#v, want venue:real settles:true reports_inputs:true", wired)
	}
}

// Measured zeros are a claim too. A settling adapter that says "I counted the losing streak and it
// is zero" must close the streak axes without closing the feed axis it never mentioned.
func TestCoverageMeasuredZerosCloseTheirOwnAxes(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	a := settling{name: "real", input: risk.CircuitInputs{
		ConsecutiveLosses: 0, RecentLossRateBps: 0,
		Observed: risk.CircuitLossStreak | risk.CircuitLossRate,
	}}
	if got := gapList(breakerUnmeasured(circuit, a)); got != "DATA_STALE ABNORMAL_SLIPPAGE" {
		t.Fatalf("measured-zero adapter gaps = %q, want %q", got, "DATA_STALE ABNORMAL_SLIPPAGE")
	}
}

// Full inputs from a settling adapter empty the list. This is the shape the row is allowed to take
// once a venue exists, and it is only reachable through that route.
func TestCoverageFullSettlingAdapterClosesEveryGap(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	a := settling{name: "real", input: risk.CircuitInputs{
		ConsecutiveLosses: 1, RecentLossRateBps: 200, ObservedSlippageBps: 5,
		Observed: risk.CircuitLossStreak | risk.CircuitLossRate | risk.CircuitSlippage | risk.CircuitFeedAge,
	}}
	if got := gapList(breakerUnmeasured(circuit, a)); got != "" {
		t.Fatalf("fully-reporting adapter gaps = %q, want none", got)
	}
	row := breakerCoverageRow(circuit, a)
	// Declared must still be six and measured must still name every one of them: an empty gap list
	// is not a licence to drop axes from the census.
	configured, _ := row["configured"].([]string)
	measured, _ := row["measured"].([]string)
	if len(configured) != 6 || len(measured) != 6 {
		t.Errorf("configured=%v measured=%v, want six of each", configured, measured)
	}
}

// An adapter may only ever ADD coverage, never remove it. VOL_SPIKE and PRICE_ANOMALY come from the
// pipeline's own series, so an adapter that reports inputs without those bits must not be able to
// make a watched guard look asleep.
func TestCoverageAdapterCannotStealTheSeriesAxes(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	a := settling{name: "real", input: risk.CircuitInputs{Observed: risk.CircuitSlippage, ObservedSlippageBps: 5}}
	admin := risk.Codes(breakerUnmeasured(circuit, a))
	live := risk.Codes(evaluateWith(calmSeries).Unmeasured)
	for _, c := range admin {
		if c == "VOL_SPIKE" || c == "PRICE_ANOMALY" {
			t.Fatalf("adapter input removed a series axis from the census: %v (pipeline says %v)", admin, live)
		}
	}
	// And the member wire is untouched by any of this: /evaluate still reports the four.
	if got := gapList(evaluateWith(calmSeries).Unmeasured); got != allFourGaps {
		t.Fatalf("member wire gaps = %q, want %q — this commit must not change the decision wire", got, allFourGaps)
	}
}

// fullVoice is an adapter that ANSWERS the inputs question but never says whether it settles. This
// is the shape a legacy or half-built adapter has, and it is the one case where "reports_inputs" and
// "settles" genuinely come apart — an adapter whose fills cannot be believed must not close a guard
// just because it volunteered a number.
type fullVoice struct {
	name  string
	input risk.CircuitInputs
}

func (f fullVoice) Name() string              { return f.name }
func (f fullVoice) Enabled() bool             { return true }
func (f fullVoice) WithdrawalsDisabled() bool { return true }
func (f fullVoice) Killed() bool              { return false }
func (f fullVoice) Kill()                     {}
func (f fullVoice) CircuitInputs() risk.CircuitInputs {
	return f.input
}
func (f fullVoice) Submit(context.Context, venue.Order) (venue.Fill, error) {
	return venue.Fill{Status: venue.StatusFilled}, nil
}
func (f fullVoice) Cancel(context.Context, string) error            { return nil }
func (f fullVoice) Reconcile(context.Context) ([]venue.Fill, error) { return nil, nil }

// An unattested settlement is no settlement. The row must still show that the venue spoke, so an
// operator can tell "the adapter declined to answer" from "the adapter answered but never proved it
// moves money" — the fixes are opposite (implement the method vs. wire a real venue).
func TestCoverageUnattestedSettlementClosesNothing(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	a := fullVoice{name: "legacy-broker", input: risk.CircuitInputs{
		ConsecutiveLosses: 1, RecentLossRateBps: 200, ObservedSlippageBps: 5,
		Observed: risk.CircuitLossStreak | risk.CircuitLossRate | risk.CircuitSlippage | risk.CircuitFeedAge,
	}}
	if got := gapList(breakerUnmeasured(circuit, a)); got != allFourGaps {
		t.Fatalf("adapter with inputs but no Settles() closed gaps: %q, want %q", got, allFourGaps)
	}
	wired := breakerCoverageRow(circuit, a)["wired"].(gin.H)
	if wired["venue"] != "legacy-broker" || wired["reports_inputs"] != true || wired["settles"] != false {
		t.Errorf("wired = %#v, want venue:legacy-broker reports_inputs:true settles:false", wired)
	}
	// The same object, once it attests settlement, closes everything it named. Only the attestation
	// differs between the two cases above — which is what makes this the load-bearing pair.
	b := settling{name: "legacy-broker", input: a.input}
	if got := gapList(breakerUnmeasured(circuit, b)); got != "" {
		t.Fatalf("the identical adapter with Settles()==true gaps = %q, want none", got)
	}
}

// The deployed handler must hold the adapter it reports about. Without this, the derivation has no
// source at the call site and the row would be reading a nil that happens to render correctly.
func TestDeployedHandlerWiresTheRejectAllAdapter(t *testing.T) {
	h := NewHandler(nil, nil, nil, venue.NewNoopAdapter("noop"))
	if h.venue == nil {
		t.Fatal("the handler holds no adapter, so its coverage row cannot be a statement about the build")
	}
	if n := h.venue.Name(); n != "noop" {
		t.Errorf("wired adapter = %q, want noop", n)
	}
	if h.venue.Enabled() {
		t.Error("the adapter wired by default must be disabled")
	}
	if !h.venue.Killed() {
		t.Error("the adapter wired by default must be killed: nothing may transmit")
	}
}

// The row and the function must be the SAME derivation, for every adapter shape. They are two
// surfaces an operator reads side by side, and a projection that consulted the adapter in one and the
// constant in the other would show a guard asleep on one line and live on the next.
func TestCoverageRowAndFunctionAgreeForEveryAdapter(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	cases := []struct {
		what string
		a    venue.Adapter
	}{
		{"nothing wired", nil},
		{"the shipped reject-all", venue.NewNoopAdapter("noop")},
		{"an adapter with no voice", silent{"legacy"}},
		{"a filled paper venue", filledPaper(t)},
		{"an adapter that speaks but never attests", fullVoice{name: "legacy-broker", input: risk.CircuitInputs{ObservedSlippageBps: 5, Observed: risk.CircuitSlippage}}},
		{"a settling venue, slippage only", settling{name: "real", input: risk.CircuitInputs{ObservedSlippageBps: 12, Observed: risk.CircuitSlippage}}},
		{"a settling venue, everything", settling{name: "real", input: risk.CircuitInputs{
			ConsecutiveLosses: 1, RecentLossRateBps: 200, ObservedSlippageBps: 5,
			Observed: risk.CircuitLossStreak | risk.CircuitLossRate | risk.CircuitSlippage | risk.CircuitFeedAge,
		}}},
	}
	for _, c := range cases {
		fromFn := gapList(breakerUnmeasured(circuit, c.a))
		row := breakerCoverageRow(circuit, c.a)
		entries, _ := row["unmeasured"].([]gin.H)
		parts := make([]string, 0, len(entries))
		for _, e := range entries {
			parts = append(parts, e["code"].(string))
		}
		fromRow := strings.Join(parts, " ")
		if fromFn != fromRow {
			t.Errorf("%s: breakerUnmeasured=%q but the row says %q", c.what, fromFn, fromRow)
		}
		// And the row's own source block must obey the rule that defines this commit: an adapter's
		// inputs count if and only if it both answers the question and settles money.
		wired, _ := row["wired"].(gin.H)
		credited := wired["reports_inputs"] == true && wired["settles"] == true
		if credited && fromRow == allFourGaps {
			t.Errorf("%s: adapter credited (%#v) yet every gap survived — the credit is not reaching the list", c.what, wired)
		}
		if !credited && fromRow != allFourGaps {
			t.Errorf("%s: gaps %q closed without credit: %#v", c.what, fromRow, wired)
		}
	}
}
