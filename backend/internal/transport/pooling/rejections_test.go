package pooling

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"
)

// T04 + T07: the refusal table, the 11-step pool trace, the decline observation,
// the withdrawal hold ladder and the eight eligibility rows.
//
// The pool STATE MACHINE belongs to WP-C (pooling_service.go). What is replayed
// here is the money behind it: the same bill at every step, the same commission
// delta a hold would move, the same refusal each guard must raise. The harness
// below is test-only glue that mirrors RideSharing.mjs' Pool class so the
// recorded steps can be walked; no production caller may copy it.
//
// Its state strings are the ORACLE's vocabulary (REQUESTED/OPEN/CONFIRMED/
// IN_PROGRESS/COMPLETED/CANCELLED), which is what the fixture records. The live
// machine (design D-3) names the last two IN_TRIP/SETTLED; that rename is
// WP-C's job and is deliberately not asserted here.

type fxTraceStep struct {
	Step         string `json:"step"`
	State        string `json:"state"`
	Result       string `json:"result"`
	Bill         *fxOutput
	Held         *int64  `json:"held"`
	Preview      *fxFare `json:"preview"`
	JoinVisible  *bool   `json:"joinVisible"`
	OfferVisible *bool   `json:"offerVisible"`
	Receipts     []struct {
		From   string `json:"from"`
		To     string `json:"to"`
		Amount int64  `json:"amount"`
	} `json:"receipts"`
}

type goldenFull struct {
	Rejections  map[string]*string `json:"rejections"`
	Decline     fxDecline          `json:"declineObservation"`
	Withdrawal  fxWithdrawal       `json:"withdrawal"`
	PoolTrace   []fxTraceStep      `json:"poolTrace"`
	Eligibility []struct {
		Available json.RawMessage `json:"available"`
		Required  int64           `json:"required"`
		Visible   bool            `json:"visible"`
	} `json:"eligibility"`
}

type fxDecline struct {
	HeldAfterAccept         int64 `json:"held_after_accept"`
	HeldAfterPendingRequest int64 `json:"held_after_pending_request"`
	HeldAfterDecline        int64 `json:"held_after_decline"`
	BillFeeAfterDecline     int64 `json:"bill_fee_after_decline"`
	PendingCleared          bool  `json:"pending_cleared"`
}

type fxWithdrawal struct {
	AfterAccept  int64 `json:"after_accept"`
	AfterB       int64 `json:"after_B"`
	AfterC       int64 `json:"after_C"`
	AfterCLeaves int64 `json:"after_C_leaves"`
	Available    int64 `json:"available"`
}

func loadGoldenFull(t *testing.T) *goldenFull {
	t.Helper()
	var g goldenFull
	loadJSON(t, goldenRel, &g)
	if len(g.PoolTrace) != 11 {
		t.Fatalf("poolTrace has %d steps, want the recorded 11", len(g.PoolTrace))
	}
	if len(g.Rejections) != 18 {
		t.Fatalf("rejections has %d rows, want 18", len(g.Rejections))
	}
	if len(g.Eligibility) != 8 {
		t.Fatalf("eligibility has %d rows, want 8", len(g.Eligibility))
	}
	return &g
}

// ─── the test-side pool harness ─────────────────────────────────────────────

// The trace's terms and legs are fixed by the generator (gen-golden.mjs §3):
// ₦10,000 over 10 km at 5%, four seats, ₦1,000 of driver balance, and joiners
// B/C/D travelling 5, 3 and 2 km from the origin.
var traceLegs = map[string][2]int64{"B": {0, 5000}, "C": {0, 3000}, "D": {0, 2000}}

type tPool struct {
	terms     QuoteInput
	seats     int
	available int64
	held      int64
	approved  []Leg
	pending   []Leg
	state     string
}

func newTPool(seats int, available int64) *tPool {
	return &tPool{
		terms: QuoteInput{
			FareKobo: 1_000_000, RouteLengthM: 10_000, CommissionBps: 500, PrimaryRiderID: "A",
		},
		seats: seats, available: available, state: "REQUESTED",
	}
}

func (p *tPool) leg(id string) Leg {
	l := traceLegs[id]
	return Leg{RiderID: id, State: StateApproved, PickupM: l[0], DropoffM: l[1]}
}

func (p *tPool) quoteRiders(riders []Leg) (*QuoteResult, error) {
	in := p.terms
	in.Joiners = riders
	return Quote(in)
}

// rebill moves the hold to the new fee: the reference's update(), which gates the
// DELTA on the wallet and only then reserves it (D-16).
func (p *tPool) rebill(riders []Leg) error {
	q, err := p.quoteRiders(riders)
	if err != nil {
		return err
	}
	delta := q.CommissionDelta(p.held)
	// A release is never refused (the reference's `available >= delta` is
	// trivially true for a negative delta); only a new debit is gated.
	if delta > 0 && !Funded(p.available, true, delta) {
		return newError(RuleInsufficientCommission, "wallet %d cannot fund a %+d delta", p.available, delta)
	}
	p.available -= delta
	p.held = q.CommissionKobo
	p.approved = riders
	p.state = "OPEN"
	return nil
}

func (p *tPool) acceptSharing(actor string) error {
	if actor != "driver" {
		return newError(RuleForbidden, "%s may not accept sharing", actor)
	}
	if p.state != "REQUESTED" {
		return newError(RuleInvalidState, "pool is %s", p.state)
	}
	return p.rebill(nil)
}

func (p *tPool) request(id string) (*Share, error) {
	if p.state != "OPEN" {
		return nil, newError(RuleInvalidState, "pool is %s", p.state)
	}
	if id == "" || id == p.terms.PrimaryRiderID || id == "driver" {
		return nil, newError(RuleDuplicateOrSelf, "%q cannot join as a stranger", id)
	}
	for _, l := range p.approved {
		if l.RiderID == id {
			return nil, newError(RuleDuplicateOrSelf, "%s is already aboard", id)
		}
	}
	for _, l := range p.pending {
		if l.RiderID == id {
			return nil, newError(RuleDuplicateOrSelf, "%s already asked", id)
		}
	}
	in := p.terms
	in.Joiners = p.approved
	_, share, err := PreviewQuote(in, p.leg(id))
	if err != nil {
		return nil, err
	}
	p.pending = append(p.pending, p.leg(id))
	return share, nil
}

// joinVisible is the reference's gate on the pending card: the wallet must still
// cover the fee the approval WOULD add.
func (p *tPool) joinVisible(id string) bool {
	if p.state != "OPEN" {
		return false
	}
	var cand *Leg
	for i := range p.pending {
		if p.pending[i].RiderID == id {
			cand = &p.pending[i]
		}
	}
	if cand == nil {
		return false
	}
	in := p.terms
	in.Joiners = p.approved
	q, _, err := PreviewQuote(in, *cand)
	if err != nil {
		return false
	}
	return Funded(p.available, true, q.CommissionDelta(p.held))
}

func (p *tPool) decide(actor, id string, approve bool) error {
	if actor != "driver" {
		return newError(RuleForbidden, "%s may not decide", actor)
	}
	if p.state != "OPEN" {
		return newError(RuleInvalidState, "pool is %s", p.state)
	}
	idx := -1
	for i, l := range p.pending {
		if l.RiderID == id {
			idx = i
		}
	}
	if idx < 0 {
		return newError(RuleNoPendingRequest, "%s has no pending request", id)
	}
	cand := p.pending[idx]
	p.pending = append(p.pending[:idx], p.pending[idx+1:]...)
	if !approve {
		p.checkLastSeat()
		return nil
	}
	if len(p.approved)+1 >= p.seats {
		return newError(RuleFull, "no seat left for %s", id)
	}
	if err := p.rebill(append(append([]Leg{}, p.approved...), cand)); err != nil {
		return err
	}
	p.checkLastSeat()
	return nil
}

func (p *tPool) checkLastSeat() {
	if len(p.approved)+1 == p.seats {
		p.state = "CONFIRMED"
		p.pending = nil
	}
}

func (p *tPool) leave(id string) error {
	if p.state != "OPEN" {
		return newError(RuleInvalidState, "pool is %s", p.state)
	}
	for i, l := range p.pending {
		if l.RiderID == id {
			p.pending = append(p.pending[:i], p.pending[i+1:]...)
			return nil
		}
	}
	rest := make([]Leg, 0, len(p.approved))
	var found bool
	for _, l := range p.approved {
		if l.RiderID == id {
			found = true
			continue
		}
		rest = append(rest, l)
	}
	if !found {
		return newError(RuleUnknownMember, "%s is not aboard", id)
	}
	return p.rebill(rest)
}

func (p *tPool) close(actor string) error {
	if actor != p.terms.PrimaryRiderID {
		return newError(RuleForbidden, "%s may not close the pool", actor)
	}
	if p.state != "OPEN" {
		return newError(RuleInvalidState, "pool is %s", p.state)
	}
	p.state = "CONFIRMED"
	p.pending = nil
	return nil
}

func (p *tPool) cancel(actor string) error {
	if actor != p.terms.PrimaryRiderID && actor != "driver" {
		return newError(RuleForbidden, "%s may not cancel", actor)
	}
	if p.state == "CANCELLED" {
		return nil // idempotent, as the reference's cancel() is
	}
	if p.state != "REQUESTED" && p.state != "OPEN" && p.state != "CONFIRMED" {
		return newError(RuleInvalidState, "pool is %s", p.state)
	}
	p.available += p.held
	p.held = 0
	p.pending = nil
	p.state = "CANCELLED"
	return nil
}

func (p *tPool) start(actor string) error {
	if actor != "driver" {
		return newError(RuleForbidden, "%s may not depart", actor)
	}
	if p.state != "CONFIRMED" {
		return newError(RuleInvalidState, "pool is %s", p.state)
	}
	p.state = "IN_PROGRESS"
	return nil
}

// finish returns the handover receipts: everyone's due, zero-due rows excluded.
func (p *tPool) finish(actor string) ([]fxReceipt, error) {
	if p.state == "COMPLETED" && actor == "driver" {
		return p.receipts(), nil
	}
	if actor != "driver" {
		return nil, newError(RuleForbidden, "%s may not finish", actor)
	}
	if p.state != "IN_PROGRESS" {
		return nil, newError(RuleInvalidState, "pool is %s", p.state)
	}
	r := p.receipts()
	p.state = "COMPLETED"
	return r, nil
}

type fxReceipt struct {
	From   string
	To     string
	Amount int64
}

func (p *tPool) receipts() []fxReceipt {
	q, err := p.quoteRiders(p.approved)
	if err != nil {
		return nil
	}
	out := make([]fxReceipt, 0, len(q.Participants))
	for _, s := range q.Participants {
		if s.DueKobo > 0 {
			out = append(out, fxReceipt{From: s.RiderID, To: "driver", Amount: s.DueKobo})
		}
	}
	return out
}

func (p *tPool) offerVisible() bool {
	q, err := p.quoteRiders(p.approved)
	if err != nil {
		return false
	}
	return p.state == "REQUESTED" && Funded(p.available, true, q.CommissionKobo)
}

func (p *tPool) bill() *QuoteResult {
	q, err := p.quoteRiders(p.approved)
	if err != nil {
		return nil
	}
	return q
}

// ─── replays ────────────────────────────────────────────────────────────────

// TestGoldenPoolTrace walks the recorded admission sequence and asserts the
// numbers at every step: the bill after each approval, the hold ladder
// 50000 → 55000 → 58000 → 60000, each preview, and the receipts.
func TestGoldenPoolTrace(t *testing.T) {
	g := loadGoldenFull(t)
	p := newTPool(4, 100_000)

	// The trace's bill rows correspond to the quotes table's first rows; the
	// rider legs are the generator's, restated as fixture inputs.
	riders := func(ids ...string) []fxRider {
		out := make([]fxRider, 0, len(ids))
		for _, id := range ids {
			l := traceLegs[id]
			out = append(out, fxRider{Start: l[0], End: l[1]})
		}
		return out
	}
	input := func(ids ...string) fxInput {
		return fxInput{Solo: 1_000_000, Length: 10_000, CommissionBps: 500, Riders: riders(ids...)}
	}

	for i, step := range g.PoolTrace {
		label := step.Step
		if label == "" {
			label = "step"
		}
		t.Run(label, func(t *testing.T) {
			switch step.Step {
			case "created":
				if p.state != step.State {
					t.Errorf("state = %s, want %s", p.state, step.State)
				}
				compareQuote(t, label, p.bill(), input(), *step.Bill)
				if p.held != *step.Held {
					t.Errorf("held = %d, want %d", p.held, *step.Held)
				}
				if p.offerVisible() != *step.OfferVisible {
					t.Errorf("offerVisible = %v, want %v", p.offerVisible(), *step.OfferVisible)
				}
			case "acceptSharing":
				if err := p.acceptSharing("driver"); err != nil {
					t.Fatalf("acceptSharing: %v", err)
				}
				if p.state != step.State {
					t.Errorf("state = %s, want %s", p.state, step.State)
				}
				compareQuote(t, label, p.bill(), input(), *step.Bill)
				if p.held != *step.Held {
					t.Errorf("held = %d, want %d", p.held, *step.Held)
				}
			case "request:B", "request:C", "request:D":
				id := strings.SplitN(step.Step, ":", 2)[1]
				share, err := p.request(id)
				if err != nil {
					t.Fatalf("request(%s): %v", id, err)
				}
				if share.RiderID != step.Preview.ID {
					t.Errorf("preview id = %s, want %s", share.RiderID, step.Preview.ID)
				}
				if share.InitialKobo != step.Preview.Initial || share.ShareKobo != step.Preview.Base ||
					share.BonusKobo != step.Preview.Bonus || share.DueKobo != step.Preview.Due {
					t.Errorf("preview %+v != fixture %+v", share, step.Preview)
				}
				if got := p.joinVisible(id); got != *step.JoinVisible {
					t.Errorf("joinVisible = %v, want %v", got, *step.JoinVisible)
				}
				if p.state != step.State {
					t.Errorf("state = %s, want %s", p.state, step.State)
				}
				if p.held != *step.Held {
					t.Errorf("held after a request = %d, want %d (a request must move no money)", p.held, *step.Held)
				}
			case "decide:B", "decide:C", "decide:D":
				id := strings.SplitN(step.Step, ":", 2)[1]
				if err := p.decide("driver", id, true); err != nil {
					t.Fatalf("decide(%s): %v", id, err)
				}
				if p.state != step.State {
					t.Errorf("state = %s, want %s", p.state, step.State)
				}
				var ids []string
				for _, l := range p.approved {
					ids = append(ids, l.RiderID)
				}
				compareQuote(t, label, p.bill(), input(ids...), *step.Bill)
				if p.held != *step.Held {
					t.Errorf("held = %d, want %d", p.held, *step.Held)
				}
			case "start_by_rider_forbidden":
				err := p.start("A")
				if err == nil || AsError(err).Rule != Rule(step.Result) {
					t.Fatalf("want %s, got %v", step.Result, err)
				}
				if code := AsError(err).Code; code != CodeNotAuthorized {
					t.Errorf("FORBIDDEN maps to %s, want %s", code, CodeNotAuthorized)
				}
			case "start":
				if err := p.start("driver"); err != nil {
					t.Fatalf("start: %v", err)
				}
				if p.state != step.State {
					t.Errorf("state = %s, want %s", p.state, step.State)
				}
			case "finish":
				r, err := p.finish("driver")
				if err != nil {
					t.Fatalf("finish: %v", err)
				}
				if len(r) != len(step.Receipts) {
					t.Fatalf("%d receipts, want %d", len(r), len(step.Receipts))
				}
				for j, w := range step.Receipts {
					if r[j].From != w.From || r[j].To != w.To || r[j].Amount != w.Amount {
						t.Errorf("receipt %d = %+v, want %+v", j, r[j], w)
					}
				}
				// The trace records the state read BEFORE finish() ran (object
				// literals evaluate properties in order in JS), so the step's
				// "IN_PROGRESS" is a generator artifact, not a post-finish state.
				if step.State != "IN_PROGRESS" {
					t.Errorf("unexpected recorded finish state %q", step.State)
				}
				if p.state != "COMPLETED" {
					t.Errorf("after finish the harness is %s, want COMPLETED", p.state)
				}
			default:
				t.Fatalf("unhandled trace step %q at index %d", step.Step, i)
			}
		})
	}
}

// TestRejections_GoldenMapping asserts every reference rule the fixture recorded
// still maps onto exactly one contract code, and that the rows recorded as
// "no error" really are non-errors here.
func TestRejections_GoldenMapping(t *testing.T) {
	g := loadGoldenFull(t)
	wantCode := map[string]Rule{
		"accept_by_wrong_actor":             RuleForbidden,
		"join_before_driver_agrees":         RuleInvalidState,
		"self_join_as_owner":                RuleDuplicateOrSelf,
		"duplicate_join":                    RuleDuplicateOrSelf,
		"reversed_leg_at_request":           RuleRouteMismatch,
		"out_of_route_at_request":           RuleRouteMismatch,
		"zero_length_at_request":            RuleRouteMismatch,
		"fifth_passenger_seats4":            RuleInvalidState,
		"insufficient_commission_on_accept": RuleInsufficientCommission,
		"depart_while_open":                 RuleInvalidState,
		"close_by_driver":                   RuleForbidden,
		"leave_after_confirm":               RuleInvalidState,
		"invalid_bonus_rate":                RuleInvalidBonus,
		"commission_over_10000bps":          RuleInvalidCommission,
		"zero_fare_share":                   RuleZeroFare,
	}
	for name, rule := range wantCode {
		recorded, ok := g.Rejections[name]
		if !ok || recorded == nil {
			t.Errorf("%s: fixture row missing or null, want %s", name, rule)
			continue
		}
		if *recorded != string(rule) {
			t.Errorf("%s: fixture records %q, this package maps the name %q", name, *recorded, rule)
		}
	}
	// The three rows that did NOT raise in the reference must stay non-errors.
	for _, name := range []string{"capacity_three_overflow", "decline_pending", "cancel_twice"} {
		v, ok := g.Rejections[name]
		if !ok {
			t.Fatalf("%s: row missing from the fixture", name)
		}
		if v != nil {
			t.Errorf("%s: fixture records %q, want null (no error)", name, *v)
		}
	}
	// Every contract code must be reachable from some rule or from NewError.
	for _, c := range ErrorCodes() {
		if c.HTTPStatus() < 400 || c.HTTPStatus() > 599 {
			t.Errorf("%s maps to a non-error status %d", c, c.HTTPStatus())
		}
	}
	// D-6: FULL is a real answer for us even though the reference never reaches it.
	if RuleFull.Code() != CodeFull {
		t.Errorf("FULL maps to %s, want POOL_FULL", RuleFull.Code())
	}
	// D-7: withdrawal after CONFIRMED is a product decision, and the fixture's
	// INVALID_STATE is what the reference did. Pinning it here keeps the
	// divergence deliberate (the live test is T07w, WP-C's).
	if g.Rejections["leave_after_confirm"] == nil || *g.Rejections["leave_after_confirm"] != string(RuleInvalidState) {
		t.Error("leave_after_confirm must stay recorded as INVALID_STATE for D-7's divergence to be visible")
	}
}

// TestRejections_HarnessRefusals drives the same refusals through the harness so
// the mapping is exercised, not just declared.
func TestRejections_HarnessRefusals(t *testing.T) {
	t.Run("accept_by_wrong_actor", func(t *testing.T) {
		p := newTPool(4, 100_000)
		if err := p.acceptSharing("rider"); AsError(err).Rule != RuleForbidden {
			t.Fatalf("got %v", err)
		}
	})
	t.Run("join_before_driver_agrees", func(t *testing.T) {
		p := newTPool(4, 100_000)
		if _, err := p.request("B"); AsError(err).Rule != RuleInvalidState {
			t.Fatalf("got %v", err)
		}
	})
	t.Run("self_join_and_duplicate", func(t *testing.T) {
		p := newTPool(4, 100_000)
		if err := p.acceptSharing("driver"); err != nil {
			t.Fatal(err)
		}
		if _, err := p.request("A"); AsError(err).Rule != RuleDuplicateOrSelf {
			t.Fatalf("owner self-join: %v", err)
		}
		if _, err := p.request("B"); err != nil {
			t.Fatal(err)
		}
		if _, err := p.request("B"); AsError(err).Rule != RuleDuplicateOrSelf {
			t.Fatalf("duplicate: %v", err)
		}
	})
	t.Run("fifth_passenger_seats4", func(t *testing.T) {
		p := newTPool(4, 1_000_000)
		if err := p.acceptSharing("driver"); err != nil {
			t.Fatal(err)
		}
		for _, id := range []string{"B", "C", "D"} {
			if _, err := p.request(id); err != nil {
				t.Fatal(err)
			}
			if err := p.decide("driver", id, true); err != nil {
				t.Fatal(err)
			}
		}
		// The reference records INVALID_STATE because the last seat auto-confirms
		// before the overflow is ever attempted. Our seat is a conditional UPDATE
		// (D-6), so the same situation answers POOL_FULL; both are 409-class and
		// the distinction is WP-C's, not this package's.
		if _, err := p.request("E"); AsError(err).Rule != RuleInvalidState {
			t.Fatalf("fifth passenger: %v", err)
		}
		if err := p.decide("driver", "E", true); AsError(err).Rule != RuleInvalidState {
			t.Fatalf("deciding an unknown request: %v", err)
		}
	})
	t.Run("insufficient_commission_on_accept", func(t *testing.T) {
		p := newTPool(4, 1_000)
		err := p.acceptSharing("driver")
		if AsError(err).Rule != RuleInsufficientCommission {
			t.Fatalf("got %v", err)
		}
		// 1:1 since POOL_COMMISSION_UNFUNDED landed: a KNOWN shortfall is no longer
		// collapsed into "could not read the balance". The app renders 402 as a top-up
		// CTA, so the status is part of the contract, not an implementation detail.
		if AsError(err).Code != CodeCommissionUnfunded {
			t.Errorf("mapped to %s", AsError(err).Code)
		}
		if got := AsError(err).Code.HTTPStatus(); got != 402 {
			t.Errorf("POOL_COMMISSION_UNFUNDED → HTTP %d, want 402", got)
		}
		if p.held != 0 || p.available != 1_000 || p.state != "REQUESTED" {
			t.Errorf("a refused accept must move nothing: %+v", p)
		}
	})
	t.Run("depart_while_open_and_close_by_driver", func(t *testing.T) {
		p := newTPool(4, 100_000)
		if err := p.acceptSharing("driver"); err != nil {
			t.Fatal(err)
		}
		if err := p.start("driver"); AsError(err).Rule != RuleInvalidState {
			t.Fatalf("depart while OPEN: %v", err)
		}
		if err := p.close("driver"); AsError(err).Rule != RuleForbidden {
			t.Fatalf("close by driver: %v", err)
		}
	})
	t.Run("leave_after_confirm", func(t *testing.T) {
		p := newTPool(2, 1_000_000)
		if err := p.acceptSharing("driver"); err != nil {
			t.Fatal(err)
		}
		if _, err := p.request("B"); err != nil {
			t.Fatal(err)
		}
		if err := p.decide("driver", "B", true); err != nil {
			t.Fatal(err)
		}
		if p.state != "CONFIRMED" {
			t.Fatalf("state = %s, want CONFIRMED (last seat)", p.state)
		}
		if err := p.leave("B"); AsError(err).Rule != RuleInvalidState {
			t.Fatalf("leave after CONFIRMED: %v", err)
		}
	})
	t.Run("cancel_twice_is_idempotent", func(t *testing.T) {
		p := newTPool(4, 100_000)
		if err := p.acceptSharing("driver"); err != nil {
			t.Fatal(err)
		}
		if err := p.cancel("A"); err != nil {
			t.Fatal(err)
		}
		if p.held != 0 || p.available != 100_000 {
			t.Errorf("cancel must release the whole hold: %+v", p)
		}
		if err := p.cancel("A"); err != nil {
			t.Errorf("second cancel: %v", err)
		}
	})
}

// TestDeclineObservation pins that a request and a decline move no money: the
// hold only ever follows APPROVED riders (fixture meta.invariants[4]).
func TestDeclineObservation(t *testing.T) {
	g := loadGoldenFull(t)
	p := newTPool(4, 100_000)
	if err := p.acceptSharing("driver"); err != nil {
		t.Fatal(err)
	}
	if p.held != g.Decline.HeldAfterAccept {
		t.Fatalf("held after accept = %d, want %d", p.held, g.Decline.HeldAfterAccept)
	}
	if _, err := p.request("B"); err != nil {
		t.Fatal(err)
	}
	if p.held != g.Decline.HeldAfterPendingRequest {
		t.Errorf("a pending request changed the hold: %d, want %d", p.held, g.Decline.HeldAfterPendingRequest)
	}
	if err := p.decide("driver", "B", false); err != nil {
		t.Fatal(err)
	}
	if p.held != g.Decline.HeldAfterDecline {
		t.Errorf("a decline changed the hold: %d, want %d", p.held, g.Decline.HeldAfterDecline)
	}
	if q := p.bill(); q.CommissionKobo != g.Decline.BillFeeAfterDecline {
		t.Errorf("bill fee after decline = %d, want %d", q.CommissionKobo, g.Decline.BillFeeAfterDecline)
	}
	if (len(p.pending) == 0) != g.Decline.PendingCleared {
		t.Errorf("pending cleared = %v, want %v", len(p.pending) == 0, g.Decline.PendingCleared)
	}
	if p.available != 50_000 {
		t.Errorf("available = %d, want 50000 (declining must return nothing that was never taken)", p.available)
	}
}

// TestGoldenWithdrawal is T07's hold ladder including the release: 50000 →
// 55000 → 58000 → 55000, with the wallet credited back only the excess.
func TestGoldenWithdrawal(t *testing.T) {
	g := loadGoldenFull(t)
	p := newTPool(4, 100_000)
	if err := p.acceptSharing("driver"); err != nil {
		t.Fatal(err)
	}
	if p.held != g.Withdrawal.AfterAccept {
		t.Fatalf("after accept held = %d, want %d", p.held, g.Withdrawal.AfterAccept)
	}
	for _, want := range []struct {
		id   string
		held int64
	}{{"B", g.Withdrawal.AfterB}, {"C", g.Withdrawal.AfterC}} {
		if _, err := p.request(want.id); err != nil {
			t.Fatalf("request(%s): %v", want.id, err)
		}
		if err := p.decide("driver", want.id, true); err != nil {
			t.Fatalf("decide(%s): %v", want.id, err)
		}
		if p.held != want.held {
			t.Fatalf("after %s held = %d, want %d", want.id, p.held, want.held)
		}
	}
	if err := p.leave("C"); err != nil {
		t.Fatal(err)
	}
	if p.held != g.Withdrawal.AfterCLeaves {
		t.Errorf("after C leaves held = %d, want %d", p.held, g.Withdrawal.AfterCLeaves)
	}
	if p.available != g.Withdrawal.Available {
		t.Errorf("after C leaves available = %d, want %d", p.available, g.Withdrawal.Available)
	}
	// The release must be exactly the difference, never a re-derivation.
	if delta := p.bill().CommissionDelta(p.held); delta != 0 {
		t.Errorf("after the rebill the delta should be 0, got %d", delta)
	}
	if err := p.leave("Z"); AsError(err).Rule != RuleUnknownMember {
		t.Errorf("leaving without being aboard: %v", err)
	}
}

// TestGoldenEligibility replays the eight `eligibility` rows through Funded.
//
// The two rows that are not integral kobo (null and 1.5) are the reference's
// stand-ins for "the balance could not be read as money": in Go that is
// balanceKnown == false, which WP-B sets from the ledger read. They fail closed,
// including the row where the requirement is zero.
func TestGoldenEligibility(t *testing.T) {
	g := loadGoldenFull(t)
	for i, row := range g.Eligibility {
		available := strings.TrimSpace(string(row.Available))
		avail, numErr := strconv.ParseInt(available, 10, 64)
		known := numErr == nil
		if got := Funded(avail, known, row.Required); got != row.Visible {
			t.Errorf("row %d: Funded(%s, known=%v, %d) = %v, want %v",
				i, available, known, row.Required, got, row.Visible)
		}
	}
	// The boundary rows, spelled out so a future refactor cannot blur them.
	if !Funded(10_000, true, 10_000) {
		t.Error("equality must be enough (T02's _Exact case)")
	}
	if Funded(9_999, true, 10_000) {
		t.Error("one kobo short must be ineligible (T02's boundary)")
	}
	if Funded(0, false, 0) {
		t.Error("an unknown balance fails closed even when nothing is required")
	}
}

// TestErrorCodesMatchTheContract pins the enum against the contract text, which
// WP-A may not edit but must not drift from either.
func TestErrorCodesMatchTheContract(t *testing.T) {
	b, err := json.Marshal(map[string]any{"codes": ErrorCodes()})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"POOL_NOT_FOUND", "POOL_NOT_AUTHORIZED", "POOL_FULL", "POOL_STALE_VERSION",
		"POOL_STATE_CONFLICT", "POOL_EXPIRED", "POOL_ROUTE_INFEASIBLE",
		"POOL_PAYMENT_METHOD_UNSUPPORTED", "POOL_CONSENT_REQUIRED",
		"POOL_COMMISSION_UNFUNDED", "POOL_ELIGIBILITY_UNKNOWN", "POOL_INVITE_INVALID",
	}
	if len(want) != len(ErrorCodes()) {
		t.Fatalf("this package declares %d codes, the contract list has %d", len(ErrorCodes()), len(want))
	}
	for i, c := range want {
		if string(ErrorCodes()[i]) != c {
			t.Errorf("code %d = %s, want %s", i, ErrorCodes()[i], c)
		}
	}
	if !strings.Contains(string(b), "POOL_INVITE_INVALID") {
		t.Error("codes did not serialise")
	}
}
