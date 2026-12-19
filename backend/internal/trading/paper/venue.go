// Package paper is a venue.Adapter that fills everything it is handed — in memory, with no money
// behind it.
//
// It exists because of two findings in this arc. §8 of the go-live runbook proved the execution
// boundary had NO importer: the envelope was tested, but nothing could reach it from a decision, so
// "executes nothing" was really "is never called". And commit 6 proved four of the six declared
// circuit breakers could never fire because no code produced their inputs — with no adapter, no
// venue had ever returned a Fill, so a loss streak, a loss rate and a realised-slippage figure were
// all structurally absent, and `ConsecutiveLosses: 0` read as clean when it meant unknowable.
//
// This package is the rung under a real venue (§5 / §12 ladder stage `paper`): the bridge in
// internal/trading/exec can be exercised end to end against an adapter that genuinely accepts and
// genuinely reports, while the answer to "did this move money?" stays false by construction. It is
// not a stand-in for the security review a real adapter needs — it has no credentials to
// scope-check, which is exactly why it can never be promoted past `paper`.
//
// Rules encoded here:
//   - the zero value is disabled; only New() turns a venue on;
//   - fills are deterministic (no clock, no random, no goroutine ordering) so a reproduced run
//     prints the same numbers;
//   - a missing or non-positive quote is a refusal, never an invented print;
//   - every fill is stored once, keyed by ClientOrderID, and a key reused with different order
//     bytes is refused loudly;
//   - the venue reports which breaker axes it has actually observed, so the coverage gap list can
//     only shrink with evidence.
package paper

import (
	"context"
	"errors"
	"math"
	"strconv"
	"strings"
	"sync"

	"spotlight/backend/internal/trading/quant/risk"
	"spotlight/backend/internal/trading/venue"
)

// Paper refusals. Each is an adapter failure, which internal/trading/exec reports as ReasonVenue —
// distinct from an envelope refusal and from a policy refusal.
var (
	ErrNoQuote       = errors.New("paper: no quote for that asset, and a paper venue will not invent a print")
	ErrBadQuote      = errors.New("paper: a quote must be a positive number of kobo per unit")
	ErrKeyConflict   = errors.New("paper: that idempotency key already belongs to a different order")
	ErrUnknownOrder  = errors.New("paper: no order with that client id")
	ErrAlreadyFilled = errors.New("paper: the order already filled — a paper fill is instant and final")
)

// Venue is an in-memory adapter. Safe for concurrent use; the book is guarded so a retried Submit
// cannot interleave two records for one key.
type Venue struct {
	mu      sync.Mutex
	name    string
	enabled bool
	killed  bool

	slipBps int64 // configured adverse slippage, in basis points
	feeBps  int64 // configured taker fee, in basis points

	quotes map[string]int64      // normalised asset -> kobo per unit
	fills  map[string]venue.Fill // ClientOrderID -> the one fill it produced
	prints map[string]orderPrint // ClientOrderID -> the order bytes that produced it
	book   []entry               // submission order, so Reconcile and averages are stable
}

type entry struct {
	key  string
	slip int64 // measured, not configured: derived from the stored fill against the quote used
}

// orderPrint is the comparable fingerprint used to detect a reused idempotency key.
type orderPrint struct {
	strategy, asset, side string
	notional, stop        int64
}

func printOf(o venue.Order) orderPrint {
	return orderPrint{
		strategy: strings.TrimSpace(o.Strategy),
		asset:    normaliseAsset(o.Asset),
		side:     strings.TrimSpace(string(o.Side)),
		notional: o.NotionalKobo,
		stop:     o.StopDistanceBps,
	}
}

func normaliseAsset(a string) string { return strings.ToUpper(strings.TrimSpace(a)) }

// Option configures a venue at construction. Keeping configuration here — rather than exported
// mutable fields — is what lets the zero value stay disabled.
type Option func(*Venue)

// MaxSlippageBps is 100% of the print. Beyond that the kobo arithmetic below can overflow int64 and
// hand back a negative "price", which is not a simulation but noise — so the configuration is
// capped, and the cap is readable through ConfiguredSlippageBps rather than applied in silence.
const MaxSlippageBps = 10_000

// maxSafeQuote is the largest print whose slipped price is guaranteed to stay inside int64: the
// worst case multiplies by (10_000 + MaxSlippageBps) before dividing by 10_000.
const maxSafeQuote = (int64(1) << 62) / (10_000 + MaxSlippageBps)

// WithSlippageBps sets the adverse execution slippage every fill pays. Sign is ignored — slippage is
// a cost, so it can never flatter the strategy — and the magnitude is capped at MaxSlippageBps.
func WithSlippageBps(bps int64) Option {
	return func(v *Venue) { v.slipBps = clampBps(bps, MaxSlippageBps) }
}

// WithFeeBps sets the taker fee charged on every fill, capped at MaxSlippageBps for the same reason.
func WithFeeBps(bps int64) Option { return func(v *Venue) { v.feeBps = clampBps(bps, MaxSlippageBps) } }

func clampBps(bps, max int64) int64 {
	a := abs64(bps)
	if a > max {
		return max
	}
	return a
}

// WithQuote seeds a price for an asset. A non-positive value is stored as-is so Submit can answer
// ErrBadQuote rather than silently dropping the operator's intent.
func WithQuote(asset string, kobo int64) Option {
	return func(v *Venue) { v.quotes[normaliseAsset(asset)] = kobo }
}

func abs64(x int64) int64 {
	if x == math.MinInt64 {
		// No positive counterpart exists; treat it as "no cost configured".
		return 0
	}
	if x < 0 {
		return -x
	}
	return x
}

// New returns an ENABLED paper venue. This is the only constructor: `var v paper.Venue` is disabled
// by design, so a forgotten New cannot produce a working trade simulator.
func New(name string, opts ...Option) *Venue {
	if strings.TrimSpace(name) == "" {
		name = "paper"
	}
	v := &Venue{
		name:    name,
		enabled: true,
		quotes:  map[string]int64{},
		fills:   map[string]venue.Fill{},
		prints:  map[string]orderPrint{},
	}
	for _, o := range opts {
		if o != nil {
			o(v)
		}
	}
	return v
}

func (v *Venue) Name() string { return v.name }

// Enabled reports the construction state. The zero value is false.
func (v *Venue) Enabled() bool { return v.enabled }

// WithdrawalsDisabled is true because there are no credentials at all — the same vacuous attestation
// NoopAdapter makes. It is NOT a template for a real adapter, which must verify key scopes.
func (v *Venue) WithdrawalsDisabled() bool { return true }

func (v *Venue) Killed() bool { return v.killed }

// Kill engages the per-venue switch. Existing fills stay in the book: halting is not rewinding, and
// a reconciliation that loses history is worse than one that shows it stopped.
func (v *Venue) Kill() {
	v.mu.Lock()
	v.killed = true
	v.mu.Unlock()
}

// Settles answers internal/trading/exec's question: are these fills money that must be reconciled
// against the ledger? Never for a paper venue, so nothing downstream can book a leg from it.
func (v *Venue) Settles() bool { return false }

// SetQuote publishes a price. Rejecting a non-positive print here keeps the failure at the place it
// was introduced instead of at the order that needed it.
func (v *Venue) SetQuote(asset string, kobo int64) error {
	if kobo <= 0 || kobo > maxSafeQuote {
		return ErrBadQuote
	}
	v.mu.Lock()
	v.quotes[normaliseAsset(asset)] = kobo
	v.mu.Unlock()
	return nil
}

// Submit fills in full at the quoted price moved adversely by the configured slippage. It is
// idempotent on ClientOrderID and refuses a key that carries different order bytes.
//
// Callers go through venue.Transmit; the enabled/killed guards here are defence in depth against a
// direct call, which the contract forbids.
func (v *Venue) Submit(_ context.Context, o venue.Order) (venue.Fill, error) {
	rejected := venue.Fill{ClientOrderID: o.ClientOrderID, Status: venue.StatusRejected}
	v.mu.Lock()
	defer v.mu.Unlock()
	if !v.enabled {
		return rejected, venue.ErrNotEnabled
	}
	if v.killed {
		return rejected, venue.ErrKilled
	}
	fp := printOf(o)
	if prior, ok := v.fills[o.ClientOrderID]; ok {
		if v.prints[o.ClientOrderID] != fp {
			// Honouring this would spend a second order under the first one's receipt.
			return rejected, ErrKeyConflict
		}
		return prior, nil
	}
	quote, ok := v.quotes[fp.asset]
	if !ok {
		return rejected, ErrNoQuote
	}
	// A print seeded through WithQuote bypasses SetQuote's check, so the bound is asserted again
	// here: the multiply below must not be able to wrap.
	if quote <= 0 || quote > maxSafeQuote {
		return rejected, ErrBadQuote
	}
	// Adverse in both directions: a long pays up, a short receives less. The sign is the whole
	// point — a slippage model that favours the trade inflates every simulated result and hides the
	// breaker this number feeds.
	avg := quote * (10_000 + v.slipBps) / 10_000
	if o.Side == venue.Short {
		avg = quote * (10_000 - v.slipBps) / 10_000
	}
	diff := avg - quote
	if diff < 0 {
		diff = -diff
	}
	f := venue.Fill{
		ClientOrderID:      o.ClientOrderID,
		VenueOrderID:       v.name + "-" + o.ClientOrderID,
		Status:             venue.StatusFilled,
		FilledNotionalKobo: o.NotionalKobo,
		AvgPriceKobo:       avg,
		FeeKobo:            o.NotionalKobo * v.feeBps / 10_000,
	}
	v.fills[o.ClientOrderID] = f
	v.prints[o.ClientOrderID] = fp
	// Measured from the stored numbers, so the figure a breaker reads is an observation of this
	// fill rather than an echo of the configuration that produced it.
	v.book = append(v.book, entry{key: o.ClientOrderID, slip: diff * 10_000 / quote})
	return f, nil
}

// Cancel refuses rather than pretending: a paper fill is terminal the moment it is accepted, so
// there is never a working order to withdraw. A real adapter will have something to cancel; the
// contract stays the same shape so a caller cannot confuse "canceled" with "nothing happened".
func (v *Venue) Cancel(_ context.Context, clientOrderID string) error {
	v.mu.Lock()
	defer v.mu.Unlock()
	if _, ok := v.fills[clientOrderID]; !ok {
		return ErrUnknownOrder
	}
	return ErrAlreadyFilled
}

// Reconcile returns every fill in submission order — the same view a ledger reconciliation would
// use against a real venue, which is the reason the ordering is stable rather than map-random.
func (v *Venue) Reconcile(context.Context) ([]venue.Fill, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	out := make([]venue.Fill, 0, len(v.book))
	for _, e := range v.book {
		out = append(out, v.fills[e.key])
	}
	return out, nil
}

// ConfiguredSlippageBps reports the slippage this venue will actually apply AFTER the cap above, so
// a caller can tell "capped" from "configured" instead of guessing from a fill.
func (v *Venue) ConfiguredSlippageBps() int64 {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.slipBps
}

// Fills counts the recorded fills, which is what a caller compares against its own receipts.
func (v *Venue) Fills() int {
	v.mu.Lock()
	defer v.mu.Unlock()
	return len(v.book)
}

// CircuitInputs projects this venue's book into the risk gate's breaker inputs.
//
// It sets a bit only for an axis it has actually measured, and the rule it follows is commit 6's:
// a paper venue that has never filled declares nothing. So an empty venue leaves ABNORMAL_SLIPPAGE
// in the gap list, and a venue with fills removes exactly that entry — the other two fill-dependent
// axes (CONSECUTIVE_LOSSES, LOSS_RATE) stay gaps until something can say a trade LOST, which needs
// positions and an exit price, not just a fill.
func (v *Venue) CircuitInputs() risk.CircuitInputs {
	v.mu.Lock()
	defer v.mu.Unlock()
	in := risk.CircuitInputs{}
	if len(v.book) == 0 {
		return in
	}
	var sum int64
	for _, e := range v.book {
		sum += e.slip
	}
	in.ObservedSlippageBps = risk.Bps(sum / int64(len(v.book)))
	in.Observed |= risk.CircuitSlippage
	return in
}

// Summary is a debug line with no secrets and no venue URLs, for a log or an admin row.
func (v *Venue) Summary() string {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.name + " fills=" + strconv.Itoa(len(v.book)) + " killed=" + strconv.FormatBool(v.killed)
}
