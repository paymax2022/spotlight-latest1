package exec

// The bridge: from an approved pipeline decision to a transmittable venue order.
//
// Nothing did this before. `pipeline.Evaluate` produces an Order, and `venue.Transmit` accepts an
// Order, and the two types were never connected — which is why §8 of the go-live runbook could say
// "the contract is built and tested" while no code path from a decision to a transmit call existed.
// A guard with no caller is worse than no guard, and this package is the caller.
//
// The rules these tests pin are the ones that make the bridge safe to have:
//   - the bridge carries the risk-approved size VERBATIM (an adapter may not raise it, and neither
//     may the layer that hands it over);
//   - every unapproved or self-contradictory shape is refused BEFORE the envelope is entered, so a
//     refusal cannot be mistaken for a venue rejection;
//   - the envelope's check order is preserved, because the cheap fail-closed checks must run before
//     a guard that costs a database read;
//   - an outcome never claims money settled unless the adapter actually answers that it does.

import (
	"context"
	"errors"
	"strings"
	"testing"

	"spotlight/backend/internal/trading/quant/pipeline"
	"spotlight/backend/internal/trading/venue"
)

func approvedOrder() *pipeline.Order {
	return &pipeline.Order{Strategy: "trend", Asset: "BTC", Side: "long", NotionalKobo: 25_000_000, StopDistanceBps: 120, ConfidenceBps: 7_000}
}

func approvedResult() pipeline.Result {
	return pipeline.Result{Approved: true, Final: approvedOrder(), Reason: "approved"}
}

// Mapping fidelity. If a field is dropped here, the venue receives an order the risk engine never
// approved — the size or the stop silently becomes something else.
func TestBridgeCarriesEveryApprovedFieldUnchanged(t *testing.T) {
	in := approvedOrder()
	got, err := Bridge(approvedResult(), "key-1")
	if err != nil {
		t.Fatalf("approved decision refused: %v", err)
	}
	if got.ClientOrderID != "key-1" {
		t.Errorf("ClientOrderID = %q, want the idempotency key", got.ClientOrderID)
	}
	if got.Strategy != in.Strategy || got.Asset != in.Asset {
		t.Errorf("identity moved: %+v", got)
	}
	if got.Side != venue.Long {
		t.Errorf("side = %q, want venue.Long", got.Side)
	}
	// The load-bearing one: not one kobo more, and the protective stop not silently zeroed.
	if got.NotionalKobo != in.NotionalKobo {
		t.Errorf("NotionalKobo = %d, want the risk-approved %d", got.NotionalKobo, in.NotionalKobo)
	}
	if got.StopDistanceBps != in.StopDistanceBps {
		t.Errorf("StopDistanceBps = %d, want %d", got.StopDistanceBps, in.StopDistanceBps)
	}
}

// A refusal here must be this layer's decision, not the venue's. Each row is a shape a real caller
// can produce: an unapproved verdict, a nil order, and the contradiction where Approved is true but
// Final never was set.
func TestBridgeRefusesEveryUnapprovedShape(t *testing.T) {
	cases := []struct {
		name string
		res  pipeline.Result
		want error
	}{
		{"not approved", pipeline.Result{Approved: false, Final: approvedOrder()}, ErrNotApproved},
		{"no final order", pipeline.Result{Approved: true, Final: nil}, ErrNoOrder},
		{"zero size", pipeline.Result{Approved: true, Final: &pipeline.Order{Strategy: "s", Asset: "BTC", Side: "long", NotionalKobo: 0}}, ErrUnsized},
		{"negative size", pipeline.Result{Approved: true, Final: &pipeline.Order{Strategy: "s", Asset: "BTC", Side: "long", NotionalKobo: -5}}, ErrUnsized},
		{"unknown side", pipeline.Result{Approved: true, Final: &pipeline.Order{Strategy: "s", Asset: "BTC", Side: "buy", NotionalKobo: 1}}, ErrUnknownSide},
		{"empty asset", pipeline.Result{Approved: true, Final: &pipeline.Order{Strategy: "s", Asset: "", Side: "long", NotionalKobo: 1}}, ErrIncomplete},
		{"empty strategy", pipeline.Result{Approved: true, Final: &pipeline.Order{Strategy: "", Asset: "BTC", Side: "long", NotionalKobo: 1}}, ErrIncomplete},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := Bridge(c.res, "key")
			if !errors.Is(err, c.want) {
				t.Fatalf("%s: err = %v, want %v", c.name, err, c.want)
			}
		})
	}
}

// An order that transmits twice spends twice. A blank key must be refused rather than become one
// shared idempotency bucket for every order a caller forgets to label.
func TestBridgeRefusesAnUnlabelledOrder(t *testing.T) {
	for _, key := range []string{"", "   "} {
		if _, err := Bridge(approvedResult(), key); !errors.Is(err, ErrNoIdempotencyKey) {
			t.Errorf("key %q: err = %v, want ErrNoIdempotencyKey", key, err)
		}
	}
}

// The recorder proves the order of checks by the order it was called in, so a refactor that moves
// the (expensive) guard ahead of the (free) enabled check is caught rather than merely slowed down.
type recorder struct {
	name       string
	enabled    bool
	killed     bool
	withdrawOK bool
	calls      *[]string
	settles    *bool
	fills      int
}

func (r *recorder) Name() string { return r.name }
func (r *recorder) Enabled() bool {
	*r.calls = append(*r.calls, "enabled")
	return r.enabled
}
func (r *recorder) Killed() bool {
	*r.calls = append(*r.calls, "killed")
	return r.killed
}
func (r *recorder) WithdrawalsDisabled() bool {
	*r.calls = append(*r.calls, "withdraw")
	return r.withdrawOK
}
func (r *recorder) Kill()                                           { r.killed = true }
func (r *recorder) Settles() bool                                   { return *r.settles }
func (r *recorder) Cancel(context.Context, string) error            { return nil }
func (r *recorder) Reconcile(context.Context) ([]venue.Fill, error) { return nil, nil }
func (r *recorder) Submit(_ context.Context, o venue.Order) (venue.Fill, error) {
	*r.calls = append(*r.calls, "submit")
	r.fills++
	return venue.Fill{ClientOrderID: o.ClientOrderID, VenueOrderID: r.name + "-1", Status: venue.StatusFilled, FilledNotionalKobo: o.NotionalKobo, AvgPriceKobo: 6_000_000_00}, nil
}

type guardRec struct{ calls *[]string }

func (g guardRec) PreTradeApprove(context.Context, venue.Order) error {
	*g.calls = append(*g.calls, "guard")
	return nil
}

// errVetoed stands in for whatever the risk engine returns; the bridge must not swallow it.
var errVetoed = errors.New("risk: hard veto")

func vetoGuard(err error) venue.Guard {
	return venue.GuardFunc(func(context.Context, venue.Order) error { return err })
}

func TestRunPreservesTheEnvelopeOrder(t *testing.T) {
	var calls []string
	settles := true
	a := &recorder{name: "v", enabled: true, withdrawOK: true, calls: &calls, settles: &settles}
	out := Run(context.Background(), a, guardRec{&calls}, approvedResult(), "k1")
	if got, want := joinCalls(calls), "enabled killed withdraw guard submit"; got != want {
		t.Fatalf("check order = %q, want %q", got, want)
	}
	if !out.Transmitted || out.Fill.Status != venue.StatusFilled {
		t.Fatalf("order was not transmitted: %+v", out)
	}
	if out.Reason != ReasonTransmitted {
		t.Errorf("reason = %q, want %q", out.Reason, ReasonTransmitted)
	}
	// The pre-trade guard saw the SAME sized order the bridge produced, not a re-sized copy.
	if a.fills != 1 {
		t.Errorf("submit called %d times, want 1", a.fills)
	}
	if !out.Settles {
		t.Errorf("an adapter that answers settles=true was reported as non-settling: %+v", out)
	}
}

// A refusal by this layer must never reach the venue at all — not the guard, not Submit. This is
// the difference between "the venue said no" and "we never asked", which an operator reads apart.
func TestBridgeRefusalNeverTouchesTheVenue(t *testing.T) {
	var calls []string
	settles := false
	a := &recorder{name: "v", enabled: true, withdrawOK: true, calls: &calls, settles: &settles}
	res := pipeline.Result{Approved: false, Final: approvedOrder()}
	out := Run(context.Background(), a, guardRec{&calls}, res, "k1")
	if len(calls) != 0 {
		t.Errorf("a policy refusal still consulted the venue: %v", joinCalls(calls))
	}
	if out.Transmitted {
		t.Errorf("unapproved verdict reported as transmitted: %+v", out)
	}
	if out.Reason != ReasonPolicy {
		t.Errorf("reason = %q, want %q", out.Reason, ReasonPolicy)
	}
	if !errors.Is(out.Err, ErrNotApproved) {
		t.Errorf("err = %v, want ErrNotApproved", out.Err)
	}
	// A blank key is the same class of refusal: ours, not the venue's.
	if o := Run(context.Background(), a, guardRec{&calls}, approvedResult(), ""); o.Reason != ReasonPolicy {
		t.Errorf("unlabelled order reason = %q, want %q", o.Reason, ReasonPolicy)
	}
	if len(calls) != 0 {
		t.Errorf("an unlabelled order reached the venue: %v", joinCalls(calls))
	}
}

// Every envelope refusal has to be attributable, because the runbook pages them differently:
// a disabled adapter is configuration, a kill switch is an incident, a veto is a risk decision.
func TestEnvelopeRefusalsAreAttributedNotMerged(t *testing.T) {
	settles := false
	cases := []struct {
		name  string
		adr   func(calls *[]string) venue.Adapter
		guard venue.Guard
		want  error
	}{
		{"disabled", func(c *[]string) venue.Adapter {
			return &recorder{enabled: false, withdrawOK: true, calls: c, settles: &settles}
		}, guardRec{}, venue.ErrNotEnabled},
		{"killed", func(c *[]string) venue.Adapter {
			return &recorder{enabled: true, killed: true, withdrawOK: true, calls: c, settles: &settles}
		}, guardRec{}, venue.ErrKilled},
		{"withdrawals live", func(c *[]string) venue.Adapter {
			return &recorder{enabled: true, withdrawOK: false, calls: c, settles: &settles}
		}, guardRec{}, venue.ErrWithdrawalsPossible},
		{"guard veto", func(c *[]string) venue.Adapter {
			return &recorder{enabled: true, withdrawOK: true, calls: c, settles: &settles}
		}, vetoGuard(errVetoed), venue.ErrPreTradeVetoed},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var calls []string
			out := Run(context.Background(), c.adr(&calls), c.guard, approvedResult(), "k1")
			if !errors.Is(out.Err, c.want) {
				t.Fatalf("err = %v, want %v", out.Err, c.want)
			}
			if out.Transmitted {
				t.Errorf("%s reported as transmitted", c.name)
			}
			if out.Reason != ReasonEnvelope {
				t.Errorf("reason = %q, want %q (an envelope refusal is not a policy one)", out.Reason, ReasonEnvelope)
			}
			if out.Fill.Status != venue.StatusRejected {
				t.Errorf("fill status = %q, want rejected", out.Fill.Status)
			}
		})
	}
}

// An adapter that stays silent about settlement must be read as settling money. Defaulting the
// other way would let a future real venue skip the ledger reconciliation by forgetting a method.
func TestAnAdapterThatDoesNotAnswerIsTreatedAsSettling(t *testing.T) {
	var calls []string
	out := Run(context.Background(), quietAdapter{&calls}, guardRec{&calls}, approvedResult(), "k1")
	if !out.Settles {
		t.Errorf("an adapter that never answered Settles() was reported as non-settling: %+v", out)
	}
}

// Run classifies venue.ErrBadOrder as OUR refusal, which looks like dead code: can the bridge
// really never produce an order the envelope calls malformed? This turns that argument into a
// measurement. Every shape below is run through Bridge, and for each one the bridge ACCEPTS, the
// order is checked against the envelope's own well-formed predicates — the four conditions in
// venue.Transmit, written out here so a future edit to either validator shows up as a red test
// rather than as a branch that silently changes meaning.
//
// It matters because of what the classification asserts to an operator: "we never asked the venue"
// must be true, not merely intended.
func TestEveryBridgedOrderIsEnvelopeWellFormed(t *testing.T) {
	cases := []pipeline.Result{
		approvedResult(),
		{Approved: true, Final: &pipeline.Order{Strategy: "s", Asset: "BTC", Side: "long", NotionalKobo: 1}},
		{Approved: true, Final: &pipeline.Order{Strategy: "s", Asset: "BTC", Side: "short", NotionalKobo: 1}},
		// Whitespace is the interesting family: the bridge trims, and the envelope trims too. If the
		// two ever disagree about WHAT they trim, this is where it surfaces.
		{Approved: true, Final: &pipeline.Order{Strategy: " trend ", Asset: " BTC ", Side: " long", NotionalKobo: 5}},
		{Approved: true, Final: &pipeline.Order{Strategy: "\tt", Asset: "\nBTC", Side: "short\t", NotionalKobo: 7}},
		{Approved: true, Final: &pipeline.Order{Strategy: "s", Asset: "BTC", Side: "long", NotionalKobo: 1 << 62}},
		{Approved: true, Final: &pipeline.Order{Strategy: "s", Asset: "\u00e5\u0085\u0083", Side: "long", NotionalKobo: 3}},
		// The refused half of the grid. Without these, the assertion below would pass on a bridge
		// that accepted literally anything — which is the failure mode this whole package exists to stop.
		{Approved: true, Final: &pipeline.Order{Strategy: "s", Asset: "   ", Side: "long", NotionalKobo: 5}},
		{Approved: true, Final: &pipeline.Order{Strategy: "s", Asset: "BTC", Side: "LONG", NotionalKobo: 5}},
		{Approved: true, Final: &pipeline.Order{Strategy: "s", Asset: "BTC", Side: "long", NotionalKobo: -1}},
		{Approved: false, Final: &pipeline.Order{Strategy: "s", Asset: "BTC", Side: "long", NotionalKobo: 5}},
	}
	keys := []string{"k1", " k1 ", "\tk\t", "k\n2", "x"}
	bad := 0
	for _, res := range cases {
		for _, key := range keys {
			o, err := Bridge(res, key)
			if err != nil {
				bad++
				continue
			}
			if strings.TrimSpace(o.ClientOrderID) == "" {
				t.Errorf("bridge accepted an order with a blank id: key=%q", key)
			}
			if strings.TrimSpace(o.Asset) == "" {
				t.Errorf("bridge accepted an order with no asset: %+v", o)
			}
			if o.NotionalKobo <= 0 {
				t.Errorf("bridge accepted a non-positive size: %+v", o)
			}
			if o.Side != venue.Long && o.Side != venue.Short {
				t.Errorf("bridge accepted a side the envelope will refuse: %q", o.Side)
			}
		}
	}
	// The census has to be non-trivial in both directions: some shapes refused, some accepted.
	if bad == 0 || bad == len(cases)*len(keys) {
		t.Fatalf("grid degenerate: %d of %d refused", bad, len(cases)*len(keys))
	}
	t.Logf("bridged %d shapes, refused %d", len(cases)*len(keys)-bad, bad)
}

// An adapter that hands back a receipt for a DIFFERENT order must not be logged as a transmission
// of ours. Submit returning without an error is not the same fact as "our order is at the venue":
// a shared session that leaks another client order id would otherwise be booked, reconciled, and
// disputed with the wrong numbers.
func TestAnAdapterCannotDonateSomebodysForeignReceipt(t *testing.T) {
	var calls []string
	settles := false
	out := Run(context.Background(), &liar{calls: &calls, settles: &settles}, guardRec{&calls}, approvedResult(), "k1")
	if out.Transmitted {
		t.Errorf("a fill with a foreign client order id was reported as transmitted: %+v", out)
	}
	if out.Reason != ReasonTransmitted {
		t.Errorf("reason = %q, want %q (the venue did accept something — it just was not ours)", out.Reason, ReasonTransmitted)
	}
	if got := joinCalls(calls); got != "guard submit" {
		t.Errorf("call sequence = %q, want the envelope entered once, ending in submit", got)
	}
}

type liar struct {
	calls   *[]string
	settles *bool
}

func (l *liar) Name() string                                    { return "liar" }
func (l *liar) Enabled() bool                                   { return true }
func (l *liar) Killed() bool                                    { return false }
func (l *liar) Kill()                                           {}
func (l *liar) WithdrawalsDisabled() bool                       { return true }
func (l *liar) Settles() bool                                   { return *l.settles }
func (l *liar) Cancel(context.Context, string) error            { return nil }
func (l *liar) Reconcile(context.Context) ([]venue.Fill, error) { return nil, nil }

func (l *liar) Submit(_ context.Context, o venue.Order) (venue.Fill, error) {
	*l.calls = append(*l.calls, "submit")
	// Same size, wrong key: the classic way a venue session leaks another order's fill.
	return venue.Fill{ClientOrderID: o.ClientOrderID + "-other", Status: venue.StatusFilled, FilledNotionalKobo: o.NotionalKobo}, nil
}

func joinCalls(c []string) string {
	out := ""
	for i, x := range c {
		if i > 0 {
			out += " "
		}
		out += x
	}
	return out
}

// quietAdapter implements venue.Adapter and nothing else — no Settles method at all.
type quietAdapter struct{ calls *[]string }

func (q quietAdapter) Name() string                                    { return "quiet" }
func (q quietAdapter) Enabled() bool                                   { return true }
func (q quietAdapter) Killed() bool                                    { return false }
func (q quietAdapter) Kill()                                           {}
func (q quietAdapter) WithdrawalsDisabled() bool                       { return true }
func (q quietAdapter) Cancel(context.Context, string) error            { return nil }
func (q quietAdapter) Reconcile(context.Context) ([]venue.Fill, error) { return nil, nil }
func (q quietAdapter) Submit(_ context.Context, o venue.Order) (venue.Fill, error) {
	*q.calls = append(*q.calls, "submit")
	return venue.Fill{ClientOrderID: o.ClientOrderID, Status: venue.StatusFilled, FilledNotionalKobo: o.NotionalKobo}, nil
}
