// Package exec is the bridge between the decision plane and the execution boundary: it turns an
// approved pipeline verdict into a transmittable venue order and runs it through the one safe entry
// point, `venue.Transmit`.
//
// This package did not exist until now. `internal/trading/quant/pipeline` produced an Order, and
// `internal/trading/venue` accepted one, and nothing connected them — so §8 of the go-live runbook
// could truthfully describe a tested contract while no code path from a decision to a transmit call
// existed. That is the same defect this whole arc kept finding one layer down: a guard nobody can
// reach is not a guard, and an envelope nobody enters is not a safety property. Building the bridge
// is what makes "executes nothing" a claim about an adapter (NoopAdapter, disabled, killed) rather
// than about a missing wire.
//
// Two rules keep it honest:
//
//   - A refusal by THIS layer is reported as ours, before the venue is consulted at all. "The
//     committee said no" and "the venue said no" page different people.
//   - An outcome only claims money settled if the adapter answers that it does — and an adapter that
//     stays silent is read as settling, because the failure mode worth preventing is a real venue
//     skipping reconciliation by forgetting a method.
package exec

import (
	"context"
	"errors"
	"strings"

	"spotlight/backend/internal/trading/quant/pipeline"
	"spotlight/backend/internal/trading/venue"
)

// Bridge refusals. Each one names a shape the pipeline can hand over that must never reach a venue.
var (
	ErrNotApproved      = errors.New("exec: the pipeline did not approve a trade")
	ErrNoOrder          = errors.New("exec: the approved verdict carried no order")
	ErrUnsized          = errors.New("exec: the approved order carries no positive size")
	ErrUnknownSide      = errors.New("exec: the order side is neither long nor short")
	ErrIncomplete       = errors.New("exec: the order is missing its strategy or asset identity")
	ErrNoIdempotencyKey = errors.New("exec: a transmittable order needs a caller-generated idempotency key")
)

// Outcome reasons are stable, low-cardinality codes for a receipt or a log line: who refused, not why
// in prose. The error text stays with Err.
const (
	ReasonPolicy      = "policy"      // this layer refused; the venue was never asked
	ReasonEnvelope    = "envelope"    // venue.Transmit's fail-closed checks refused
	ReasonVenue       = "venue"       // the adapter itself failed
	ReasonTransmitted = "transmitted" // accepted by the adapter (paper or real)
)

// Outcome is the record of one attempt. It is deliberately serialisable and free of secrets: no
// credentials, no venue URLs, no raw responses.
type Outcome struct {
	Key         string
	Order       venue.Order
	Fill        venue.Fill
	Transmitted bool
	// Settles reports whether this fill is money that must be reconciled against the ledger.
	// False only for an adapter that says so (a paper venue).
	Settles bool
	Reason  string
	Err     error
}

// Settler lets an adapter declare that its fills carry no money leg. Adapters that do not implement
// it are treated as settling real money.
type Settler interface {
	Settles() bool
}

func settlesMoney(a venue.Adapter) bool {
	s, ok := a.(Settler)
	if !ok {
		return true
	}
	return s.Settles()
}

// Bridge converts an approved verdict into the venue's Order type, verbatim on size and stop. It
// never computes: sizing belongs to risk, and a bridge that "corrected" a number would be a second
// authority over how much of the fund is at stake.
func Bridge(res pipeline.Result, key string) (venue.Order, error) {
	if !res.Approved {
		return venue.Order{}, ErrNotApproved
	}
	o := res.Final
	if o == nil {
		return venue.Order{}, ErrNoOrder
	}
	if strings.TrimSpace(key) == "" {
		return venue.Order{}, ErrNoIdempotencyKey
	}
	if o.NotionalKobo <= 0 {
		return venue.Order{}, ErrUnsized
	}
	if strings.TrimSpace(o.Strategy) == "" || strings.TrimSpace(o.Asset) == "" {
		return venue.Order{}, ErrIncomplete
	}
	side := venue.Side(strings.TrimSpace(o.Side))
	if side != venue.Long && side != venue.Short {
		return venue.Order{}, ErrUnknownSide
	}
	return venue.Order{
		ClientOrderID:   strings.TrimSpace(key),
		Strategy:        o.Strategy,
		Asset:           o.Asset,
		Side:            side,
		NotionalKobo:    o.NotionalKobo,
		StopDistanceBps: o.StopDistanceBps,
	}, nil
}

// Run is the only way out of the building. It bridges, then hands the order to venue.Transmit, which
// applies its checks in order (well-formed → enabled → not killed → withdrawals disabled →
// pre-trade guard) and calls Submit at most once. Nothing here calls Adapter.Submit directly.
func Run(ctx context.Context, a venue.Adapter, g venue.Guard, res pipeline.Result, key string) Outcome {
	order, err := Bridge(res, key)
	if err != nil {
		return Outcome{Key: key, Fill: venue.Fill{ClientOrderID: key, Status: venue.StatusRejected}, Reason: ReasonPolicy, Err: err}
	}
	out := Outcome{Key: order.ClientOrderID, Order: order, Settles: settlesMoney(a)}
	fill, terr := venue.Transmit(ctx, a, g, order)
	out.Fill = fill
	switch {
	case terr == nil:
		out.Transmitted = fill.Status != venue.StatusRejected && fill.ClientOrderID == order.ClientOrderID
		out.Reason = ReasonTransmitted
	case errors.Is(terr, venue.ErrBadOrder):
		// The envelope rejected what our own bridge built. That is a disagreement between the two
		// validators, and it is ours: report it as a policy refusal, never as a venue decision.
		out.Reason = ReasonPolicy
	case errors.Is(terr, venue.ErrNotEnabled), errors.Is(terr, venue.ErrKilled),
		errors.Is(terr, venue.ErrWithdrawalsPossible), errors.Is(terr, venue.ErrPreTradeVetoed):
		out.Reason = ReasonEnvelope
	default:
		out.Reason = ReasonVenue
	}
	out.Err = errors.Join(out.Err, terr)
	return out
}
