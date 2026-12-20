package paper

// The paper venue: the first adapter that actually fills, and the first real source for a
// circuit breaker's input.
//
// Commit 6 of this arc proved four of the six declared breakers could never fire because nothing
// in the build produced their inputs — no fills, therefore no loss streak, no loss rate, no
// realised slippage. The reason was §8's honest finding: the execution boundary had no importer at
// all, so no adapter had ever returned a Fill. This package is the rung under a real venue: an
// in-memory adapter that fills everything it is handed, moves no money, and computes its own
// execution prices deterministically, so the wire from a decision to a fill can be exercised and
// the slippage breaker gets a number that is MEASURED from a fill rather than asserted by a config
// reader.
//
// The properties these tests pin are the ones that make a paper adapter safe to hold:
//   - the zero value is disabled, so a forgotten constructor cannot start filling;
//   - it declares its fills are not money (exec.Settler), so nothing downstream books a ledger leg;
//   - a fill is replay-identical and stored once, because a paper book that double-counts its own
//     simulation teaches a false reconciliation lesson;
//   - a missing quote is a refusal, never a guessed price — inventing a print is the same failure
//     this whole arc has been removing, one layer at a time;
//   - realised slippage is adverse in BOTH directions and feeds the breaker list, so the gap
//     report shrinks by exactly the axis this venue observes and no more.

import (
	"context"
	"errors"
	"testing"

	"spotlight/backend/internal/trading/quant/risk"
	"spotlight/backend/internal/trading/venue"
)

const (
	// btcQuote is kobo per unit: ₦6,000,000.00 per BTC.
	btcQuote = 600_000_000
	// ethQuote is chosen so a 25 bps slip divides exactly, keeping the arithmetic claims readable.
	ethQuote = 30_000_000
	// size is the risk-approved notional in kobo: ₦250,000.00.
	size = 25_000_000
)

// policy is the deployed circuit configuration from serverPolicy (promotion_handler.go:51),
// restated here so the paper venue's coverage claims are made against the caps production uses.
// internal/trading pins that literal against its own source, so the pair cannot drift silently.
func policy() risk.CircuitConfig {
	return risk.CircuitConfig{MaxConsecutiveLosses: 5, MaxLossRateBps: 6000, MaxSlippageBps: 50, MaxVolSpikeBps: 20_000}
}

func ord(id, asset string, side venue.Side) venue.Order {
	return venue.Order{ClientOrderID: id, Strategy: "trend", Asset: asset, Side: side, NotionalKobo: size, StopDistanceBps: 120}
}

func send(t *testing.T, a venue.Adapter, o venue.Order) (venue.Fill, error) {
	t.Helper()
	return venue.Transmit(context.Background(), a, venue.AllowAll{}, o)
}

// codes projects a []Breach to its codes for set comparison.
func codes(bs []risk.Breach) string {
	out := ""
	for i, b := range bs {
		if i > 0 {
			out += " "
		}
		out += b.Code
	}
	return out
}

func has(bs []risk.Breach, code string) bool {
	for _, b := range bs {
		if b.Code == code {
			return true
		}
	}
	return false
}

// filled transmits and asserts the shape every accepted paper order must have: full size, our key
// echoed back, terminal status. A partial fill would make every downstream PnL claim ambiguous.
func filled(t *testing.T, a venue.Adapter, want venue.Order) venue.Fill {
	t.Helper()
	f, err := venue.Transmit(context.Background(), a, venue.AllowAll{}, want)
	if err != nil {
		t.Fatalf("transmit of %+v failed: %v", want, err)
	}
	if f.Status != venue.StatusFilled {
		t.Fatalf("status = %q, want filled", f.Status)
	}
	if f.FilledNotionalKobo != want.NotionalKobo {
		t.Fatalf("filled %d of %d kobo, want a full fill", f.FilledNotionalKobo, want.NotionalKobo)
	}
	if f.ClientOrderID != want.ClientOrderID {
		t.Fatalf("fill echoed %q, want %q", f.ClientOrderID, want.ClientOrderID)
	}
	return f
}

// Fail-closed default. New is the only way in: a zero-value venue must not fill, because the
// failure mode is someone declaring `var v paper.Venue` and getting a working trade simulator.
func TestZeroValueVenueFillsNothing(t *testing.T) {
	var v Venue
	if v.Enabled() {
		t.Errorf("the zero value reported itself enabled")
	}
	if _, err := send(t, &v, ord("k1", "BTC", venue.Long)); !errors.Is(err, venue.ErrNotEnabled) {
		t.Errorf("zero value err = %v, want venue.ErrNotEnabled", err)
	}
	// And the guard holds on the path the contract forbids but nothing enforces at compile time: a
	// direct Submit that skips venue.Transmit. The envelope is the rule, the adapter agrees with it.
	if _, err := v.Submit(context.Background(), ord("k1", "BTC", venue.Long)); !errors.Is(err, venue.ErrNotEnabled) {
		t.Errorf("direct Submit on the zero value err = %v, want venue.ErrNotEnabled", err)
	}
	// And the explicit constructor IS enabled — otherwise the above is just a broken type.
	if !New("p").Enabled() {
		t.Errorf("New() returned a disabled venue")
	}
}

// The claim exec reads to decide whether a fill is money. A paper venue must answer false, and it
// must still satisfy the withdrawal attestation, because there are no credentials at all.
func TestPaperFillsAreNotMoney(t *testing.T) {
	v := New("p")
	if v.Settles() {
		t.Errorf("a paper venue claimed its fills are money to reconcile")
	}
	if !v.WithdrawalsDisabled() {
		t.Errorf("a venue with no credentials must attest that nothing can withdraw")
	}
}

// The fill is derived from the quote and the configured slip, so the arithmetic is the contract.
// Getting the direction wrong would flatter every simulated strategy — and later, the slippage
// breaker.
func TestLongFillsAboveTheQuoteByTheConfiguredSlip(t *testing.T) {
	v := New("p", WithSlippageBps(25), WithFeeBps(10), WithQuote("BTC", btcQuote))
	o := ord("k1", "BTC", venue.Long)
	f := filled(t, v, o)
	// Untyped constants throughout: the comparisons below are against int64 fields, and the
	// arithmetic must be exact kobo math, not a float rounding.
	if f.AvgPriceKobo != btcQuote*10_025/10_000 {
		t.Errorf("avg price = %d, want %d (quote %d slipped up 25 bps)", f.AvgPriceKobo, btcQuote*10_025/10_000, btcQuote)
	}
	if f.FeeKobo != size*10/10_000 {
		t.Errorf("fee = %d, want %d", f.FeeKobo, size*10/10_000)
	}
	if f.VenueOrderID == "" {
		t.Errorf("a fill with no venue id cannot be reconciled")
	}
}

func TestShortFillsBelowTheQuoteByTheSameSlip(t *testing.T) {
	v := New("p", WithSlippageBps(25), WithQuote("BTC", btcQuote))
	o := ord("k2", "BTC", venue.Short)
	f := filled(t, v, o)
	if f.AvgPriceKobo != btcQuote*9_975/10_000 {
		t.Errorf("avg price = %d, want %d (a short must be slipped the other way)", f.AvgPriceKobo, btcQuote*9_975/10_000)
	}
}

// Idempotency, pinned as a stored fact rather than a promise: the envelope may call Submit once per
// Transmit, but a caller that retries a timed-out request must not end up with two fills.
func TestTheSameKeyFillsOnceAndReplaysIdentically(t *testing.T) {
	v := New("p", WithSlippageBps(25), WithQuote("BTC", btcQuote))
	o := ord("k1", "BTC", venue.Long)
	first := filled(t, v, o)
	second := filled(t, v, o)
	if first != second {
		t.Errorf("retry changed the fill: %+v then %+v", first, second)
	}
	fs, err := v.Reconcile(context.Background())
	if err != nil {
		t.Fatalf("reconcile: %v", err)
	}
	if len(fs) != 1 {
		t.Errorf("reconcile returned %d fills for one key, want 1", len(fs))
	}
}

// A reused key carrying different bytes is a caller bug, and honouring it would spend a second
// order under the first one's receipt.
func TestReusedKeyWithDifferentBytesIsRefused(t *testing.T) {
	v := New("p", WithSlippageBps(25), WithQuote("BTC", btcQuote), WithQuote("ETH", ethQuote))
	first := filled(t, v, ord("k1", "BTC", venue.Long))
	_, err := send(t, v, ord("k1", "ETH", venue.Long))
	if !errors.Is(err, ErrKeyConflict) {
		t.Fatalf("err = %v, want ErrKeyConflict", err)
	}
	fs, _ := v.Reconcile(context.Background())
	if len(fs) != 1 || fs[0] != first {
		t.Errorf("a refused order changed the book: %+v", fs)
	}
}

// The refuse-dont-invent rule, and its corollary: a refusal leaves no trace, so the same key is
// still usable once the operator supplies the missing print.
func TestNoQuoteIsRefusedRatherThanPriced(t *testing.T) {
	v := New("p", WithSlippageBps(25))
	_, err := send(t, v, ord("k1", "BTC", venue.Long))
	if !errors.Is(err, ErrNoQuote) {
		t.Fatalf("err = %v, want ErrNoQuote", err)
	}
	if fs, _ := v.Reconcile(context.Background()); len(fs) != 0 {
		t.Errorf("a refused order was stored anyway: %+v", fs)
	}
	if err := v.SetQuote("BTC", 0); !errors.Is(err, ErrBadQuote) {
		t.Errorf("a zero quote err = %v, want ErrBadQuote", err)
	}
	if err := v.SetQuote("BTC", btcQuote); err != nil {
		t.Fatalf("SetQuote: %v", err)
	}
	filled(t, v, ord("k1", "BTC", venue.Long))
}

// The kill switch belongs to the adapter, not the envelope: Transmit reads Killed(), so a venue
// that cannot flip it cannot be halted.
func TestKillSwitchStopsFillingAndKeepsTheBook(t *testing.T) {
	v := New("p", WithSlippageBps(25), WithQuote("BTC", btcQuote))
	filled(t, v, ord("k1", "BTC", venue.Long))
	v.Kill()
	if !v.Killed() {
		t.Fatalf("Kill() did not engage the switch")
	}
	_, err := send(t, v, ord("k2", "BTC", venue.Long))
	if !errors.Is(err, venue.ErrKilled) {
		t.Fatalf("err = %v, want venue.ErrKilled", err)
	}
	fs, _ := v.Reconcile(context.Background())
	if len(fs) != 1 {
		t.Errorf("post-kill order reached the book: %+v", fs)
	}
}

// An adapter that reports a successful cancel of something it never held is worse than one that
// says no: the caller's ledger would then diverge from the venue's.
func TestCancelRefusesWhatItCannotCancel(t *testing.T) {
	v := New("p", WithSlippageBps(25), WithQuote("BTC", btcQuote))
	if err := v.Cancel(context.Background(), "never-sent"); !errors.Is(err, ErrUnknownOrder) {
		t.Errorf("unknown id err = %v, want ErrUnknownOrder", err)
	}
	filled(t, v, ord("k1", "BTC", venue.Long))
	if err := v.Cancel(context.Background(), "k1"); !errors.Is(err, ErrAlreadyFilled) {
		t.Errorf("terminal fill err = %v, want ErrAlreadyFilled (paper fills instantly)", err)
	}
}

// Coverage, the empty case. A venue with no fills has observed nothing, so the slippage breaker
// must still be reported as a gap — the projection may only ever shrink the list with evidence.
func TestAnEmptyVenueFeedsNoBreaker(t *testing.T) {
	in := New("p", WithSlippageBps(25), WithQuote("BTC", btcQuote)).CircuitInputs()
	if in.Observed&risk.CircuitSlippage != 0 {
		t.Errorf("a venue with zero fills claimed to have measured slippage: %+v", in)
	}
	if in.ObservedSlippageBps != 0 {
		t.Errorf("empty venue slippage = %d, want 0", in.ObservedSlippageBps)
	}
	if got := codes(risk.CircuitUnmeasured(in, policy())); !has(risk.CircuitUnmeasured(in, policy()), "ABNORMAL_SLIPPAGE") {
		t.Errorf("gap list %q must still name ABNORMAL_SLIPPAGE before any fill exists", got)
	}
}

// Coverage, the filled case. This is the first point in the codebase where ABNORMAL_SLIPPAGE moves
// from "declared, unmeasurable" to "measured": the number comes out of the stored fills, and the
// gap list loses exactly that entry and no others.
func TestAFillMakesSlippageMeasuredAndClosesItsGap(t *testing.T) {
	v := New("p", WithSlippageBps(25), WithQuote("BTC", btcQuote), WithQuote("ETH", ethQuote))
	filled(t, v, ord("k1", "BTC", venue.Long))
	filled(t, v, ord("k2", "ETH", venue.Short))
	in := v.CircuitInputs()
	if in.Observed&risk.CircuitSlippage == 0 {
		t.Fatalf("fills exist and the venue still denies measuring slippage: %+v", in)
	}
	if in.ObservedSlippageBps != 25 {
		t.Errorf("realised slippage = %d bps, want the 25 both fills paid", in.ObservedSlippageBps)
	}
	gaps := risk.CircuitUnmeasured(in, policy())
	if has(gaps, "ABNORMAL_SLIPPAGE") {
		t.Errorf("a measured axis is still reported unmeasured: %q", codes(gaps))
	}
	// The other three fill-dependent axes stay gaps: this venue fills, it does not yet settle a
	// position, so it cannot know a trade lost.
	for _, want := range []string{"CONSECUTIVE_LOSSES", "LOSS_RATE"} {
		if !has(gaps, want) {
			t.Errorf("gap list %q dropped %s with no outcome data to justify it", codes(gaps), want)
		}
	}
	if len(risk.EvalCircuitBreakers(in, policy())) != 0 {
		t.Errorf("25 bps tripped a 50 bps cap: %q", codes(risk.EvalCircuitBreakers(in, policy())))
	}
}

// And the breaker fires when the venue is configured to slip badly. The cap is production's, so
// this is the first executed proof that ABNORMAL_SLIPPAGE is reachable at all.
func TestSlippageAboveTheDeployedCapTrips(t *testing.T) {
	v := New("p", WithSlippageBps(80), WithQuote("BTC", btcQuote))
	filled(t, v, ord("k1", "BTC", venue.Long))
	trips := risk.EvalCircuitBreakers(v.CircuitInputs(), policy())
	if !has(trips, "ABNORMAL_SLIPPAGE") {
		t.Fatalf("80 bps of realised slippage did not trip the 50 bps cap: %q", codes(trips))
	}
}

// Determinism is what makes a paper book useful: two venues, same configuration, same order, same
// fill bytes. Anything else and a reproduced incident depends on the process that ran it.
func TestIdenticalConfigurationFillsIdentically(t *testing.T) {
	a := New("alpha", WithSlippageBps(25), WithFeeBps(10), WithQuote("BTC", btcQuote))
	b := New("alpha", WithSlippageBps(25), WithFeeBps(10), WithQuote("BTC", btcQuote))
	fa := filled(t, a, ord("k1", "BTC", venue.Long))
	fb := filled(t, b, ord("k1", "BTC", venue.Long))
	if fa.AvgPriceKobo != fb.AvgPriceKobo || fa.FeeKobo != fb.FeeKobo || fa.VenueOrderID != fb.VenueOrderID {
		t.Errorf("two identically configured venues disagreed: %+v vs %+v", fa, fb)
	}
}

// Measured, not echoed. The venue derives its slippage figure from the stored fill against the
// quote it used, so when the arithmetic genuinely rounds away, the number reported is zero — and
// only the Observed bit says the axis was watched. That is commit 6's zero-versus-unknown rule
// applied at the source of the data: a caller that reads 0 bps here must be told "measured clean",
// not "never measured", and a projection that just echoes its own configuration cannot say that.
func TestASlippageThatRoundsAwayIsMeasuredZeroNotUnknown(t *testing.T) {
	// quote = 1 kobo, slip = 25 bps: the slipped price truncates back to 1, so the fill really paid
	// no measurable slippage at this scale.
	v := New("p", WithSlippageBps(25), WithQuote("BTC", 1))
	f := filled(t, v, ord("k1", "BTC", venue.Long))
	if f.AvgPriceKobo != 1 {
		t.Fatalf("fill price = %d, want the truncated quote 1", f.AvgPriceKobo)
	}
	in := v.CircuitInputs()
	if in.ObservedSlippageBps != 0 {
		t.Errorf("realised slippage = %d, want a measured 0", in.ObservedSlippageBps)
	}
	if in.Observed&risk.CircuitSlippage == 0 {
		t.Fatalf("a fill exists and the axis is not claimed — this is the invention this whole " +
			"mechanism exists to remove")
	}
	if has(risk.CircuitUnmeasured(in, policy()), "ABNORMAL_SLIPPAGE") {
		t.Errorf("a measured zero was reported as an unmeasured axis")
	}
}

// Reconcile is the view a ledger comparison reads, so it must be stable across calls and follow
// submission order. Map iteration would give a different order per call, which makes a
// reconciliation diff depend on Go's hash seed — the loop below is what turns that from a latent
// flake into a failing assertion.
func TestReconcileIsStableAndInSubmissionOrder(t *testing.T) {
	v := New("p", WithQuote("A", 100_000_000), WithQuote("B", 200_000_000), WithQuote("C", 300_000_000),
		WithQuote("D", 400_000_000), WithQuote("E", 500_000_000))
	keys := []string{"k1", "k2", "k3", "k4", "k5"}
	assets := []string{"A", "B", "C", "D", "E"}
	for i, k := range keys {
		filled(t, v, ord(k, assets[i], venue.Long))
	}
	first := ""
	for round := 0; round < 20; round++ {
		fs, err := v.Reconcile(context.Background())
		if err != nil {
			t.Fatalf("reconcile: %v", err)
		}
		got := ""
		for i, f := range fs {
			if i > 0 {
				got += " "
			}
			got += f.ClientOrderID
		}
		if got != "k1 k2 k3 k4 k5" {
			t.Fatalf("round %d reconcile order = %q, want submission order", round, got)
		}
		if round == 0 {
			first = got
		} else if got != first {
			t.Fatalf("reconcile was not stable: %q then %q", first, got)
		}
	}
}

// The quote book keys on a normalised asset, because the pipeline's asset strings and an operator's
// seeded quotes will not agree about case or padding. A miss here is an ErrNoQuote on a venue that
// has the print, which reads as a data outage.
func TestAssetLookupIgnoresCaseAndPadding(t *testing.T) {
	v := New("p", WithQuote(" btc ", 600_000_000))
	filled(t, v, ord("k1", "BTC", venue.Long))
	if err := v.SetQuote("eth", 30_000_000); err != nil {
		t.Fatalf("SetQuote: %v", err)
	}
	filled(t, v, ord("k2", " ETH", venue.Short))
	if v.Fills() != 2 {
		t.Errorf("fills = %d, want 2", v.Fills())
	}
}

// The cap is a promise about arithmetic, not a style preference: an uncapped slip multiplies the
// print by more than int64 kobo can hold and the venue would hand back a negative "price". So the
// configured value is clamped, the clamp is READABLE (a silent clamp is the same family of sin as
// an invented zero), and a print too large to slip safely is refused rather than wrapped.
func TestAnAbsurdSlipIsCappedAndSaysSo(t *testing.T) {
	v := New("p", WithSlippageBps(9_000_000), WithQuote("BTC", btcQuote))
	if v.ConfiguredSlippageBps() != MaxSlippageBps {
		t.Fatalf("configured slippage = %d, want the %d bps cap announced", v.ConfiguredSlippageBps(), MaxSlippageBps)
	}
	f := filled(t, v, ord("k1", "BTC", venue.Long))
	// 10_000 bps of slip on a long is exactly double the print, and the measured figure must agree.
	if f.AvgPriceKobo != btcQuote*2 {
		t.Errorf("avg price = %d, want %d", f.AvgPriceKobo, btcQuote*2)
	}
	if in := v.CircuitInputs(); in.ObservedSlippageBps != 10_000 {
		t.Errorf("measured slippage = %d bps, want 10_000", in.ObservedSlippageBps)
	}
	// A negative configuration is a cost too, never a rebate.
	if n := New("q", WithSlippageBps(-25)); n.ConfiguredSlippageBps() != 25 {
		t.Errorf("negative slip = %d bps, want +25 (slippage can never pay the strategy)", n.ConfiguredSlippageBps())
	}
}

func TestAPrintTooLargeToSlipSafelyIsRefused(t *testing.T) {
	huge := int64(1) << 50
	if err := (&Venue{}).SetQuote("BTC", huge); !errors.Is(err, ErrBadQuote) {
		t.Errorf("SetQuote(%d) err = %v, want ErrBadQuote", huge, err)
	}
	// WithQuote bypasses the setter on purpose (it seeds the map directly), so Submit must still
	// refuse rather than multiply into a wrapped price.
	v := New("p", WithSlippageBps(100), WithQuote("BTC", huge))
	if _, err := send(t, v, ord("k1", "BTC", venue.Long)); !errors.Is(err, ErrBadQuote) {
		t.Errorf("Submit err = %v, want ErrBadQuote (a wrapped price would be worse than none)", err)
	}
	if v.Fills() != 0 {
		t.Errorf("an overflowing print still filled: %d", v.Fills())
	}
}
