package transport

// Commission eligibility — the ONE server-side gate (design D-4 / D-16, WP-B).
//
// Before this file the platform's "can this driver afford the commission on a
// cash ride?" question existed twice, hand-rolled at the two enforcement points:
// the open-requests feed filter (dispatch.go) and the solo accept guard
// (dispatch.go). Both called Service.driverCanCoverCashFee, which only ever
// answered "bool". A pooled accept needs the SAME decision plus the numbers
// behind it (how much must move, is a hold required, why was it refused), so the
// arithmetic was lifted here once and both original sites now call it.
//
// Channels keep DIFFERENT user-facing behaviour on purpose:
//
//	feed          — silent filter (a card the driver cannot pay for is not shown)
//	solo accept   — 403 INSUFFICIENT_DRIVER_BALANCE + top-up copy
//	pool accept   — 402 refusal from reserveCommission, never a silent pass
//
// What is NOT allowed is a channel with its own arithmetic. poolEligibility is
// the only place requiredKobo is computed, and the pool money rail
// (reserveCommission) calls it rather than re-deriving the delta, so a pooled
// accept cannot bypass the gate by computing the number itself.
//
// Money is int64 kobo end to end; the only float in the path is the one
// platformFeeKobo already lives on (math.Round on the tier percentage), which is
// deliberately NOT duplicated here — pooling never invents a rate (§5).

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strconv"

	"spotlight/backend/internal/transport/pooling"
)

// EligibilityChannel records who asked. It changes only the shadow-mode policy
// and the log line — never the arithmetic. That asymmetry is what makes one
// predicate safe to share.
type EligibilityChannel string

const (
	// ChannelFeed is the driver's open-requests list (solo, existing behaviour).
	ChannelFeed EligibilityChannel = "feed"
	// ChannelAccept is the solo accept route (existing behaviour).
	ChannelAccept EligibilityChannel = "accept"
	// ChannelPool is any pooling admission: accept-sharing, join, approve-request.
	ChannelPool EligibilityChannel = "pool"
)

// EligibilityReason is the machine-readable PoolEligibility.reason
// (contracts/transport.openapi.yaml:459). Enum members only, never prose; a
// client switches on these, so they must not drift.
type EligibilityReason string

const (
	// ReasonSufficient: eligible, nothing to fund.
	ReasonSufficient EligibilityReason = "sufficient"
	// ReasonInsufficientBalance: the wallet is KNOWN and short by a knowable amount.
	ReasonInsufficientBalance EligibilityReason = "insufficient_balance"
	// ReasonUnknownBalance: the balance could not be read. Fails closed — an
	// unknown balance is never treated as a zero that satisfies 0 >= 0.
	ReasonUnknownBalance EligibilityReason = "unknown_balance"
	// ReasonTierGate: the driver's commission tier / the rate card could not be
	// resolved, or a pool's priced commission disagrees with the tier figure.
	ReasonTierGate EligibilityReason = "tier_gate"
	// ReasonFeatureOff: a pool-channel question while pooling is not enabled.
	ReasonFeatureOff EligibilityReason = "feature_off"
)

// EligibilityMode is PoolEligibility.mode. Shadow logs a would-have-refused
// decision without refusing it; it exists for the brief's shadow-then-enforce
// release sequence (FEATURE_RIDE_POOLING_SHADOW) and applies to POOL CHANNELS
// ONLY — see CommissionEligibility.Mode.
type EligibilityMode string

const (
	ModeEnforce EligibilityMode = "enforce"
	ModeShadow  EligibilityMode = "shadow"
)

// EligibilityQuery is one channel's question. GrossKobo and ReservedKobo must
// come from server state (the trip row, trip_pools.reserved_kobo), never from a
// request body: the requirement is derived from them, so a client-supplied
// number would be the gate.
type EligibilityQuery struct {
	DriverUserID string
	// GrossKobo is what the platform's percentage is taken on: a solo cash fare, or
	// the pool manifest's pooling.QuoteResult.GrossKobo.
	GrossKobo int64
	// ReservedKobo is trip_pools.reserved_kobo already funded for this pool; 0 for a
	// solo trip. Negative is treated as none.
	ReservedKobo int64
	// CashFunded is the rail (D-16): true when the cut must come out of the
	// DRIVER's wallet because there is no escrow to carve it from. False = the
	// escrow/wallet rail, where the fee is withheld from escrowed gross at
	// settlement and no driver balance is demanded at all.
	CashFunded bool
	// PoolCommissionKobo is the commission the pool manifest was actually priced at
	// (pooling.QuoteResult.CommissionKobo, i.e. the pool's snapshotted
	// commission_bps on gross). When > 0 it is cross-checked against the tier
	// figure and a divergence refuses the operation; 0 = solo, nothing to check.
	PoolCommissionKobo int64
	Channel            EligibilityChannel
	// Shadow turns would-have-refused pool decisions into log lines. Ignored on
	// solo channels: the live cash gate is never relaxed by a rollout dial.
	Shadow bool
	// PoolingEnabled gates the pool channel. When false, a pool question answers
	// eligible=false / reason=feature_off so no pooled money rail can be reached
	// with the feature off; solo channels are unaffected (they predate the flag).
	PoolingEnabled bool
}

// CommissionEligibility is the shared answer. Its JSON shape is
// contracts PoolEligibility; the caller that renders it (WP-C's handlers) adds
// nothing to the arithmetic.
type CommissionEligibility struct {
	Eligible bool `json:"eligible"`
	// Reason is always set, including when Eligible is true.
	Reason EligibilityReason `json:"reason"`
	// RequiredKobo is max(0, commission − reserved) on the cash rail and 0 on the
	// escrow rail: exactly what must move before the commitment is admitted.
	RequiredKobo int64 `json:"requiredKobo"`
	// AvailableKobo is reported only when it was actually read (contract: "never
	// the value a debit is gated on" — the gated re-read happens inside
	// ledger.PostJournalWithGuard's tx under the wallet advisory lock).
	AvailableKobo  *int64 `json:"availableKobo"`
	CommissionKobo int64  `json:"commissionKobo"`
	ReservedKobo   int64  `json:"reservedKobo"`
	// HoldRequired is true only on the cash rail with a positive delta (D-16):
	// the client may show "we will hold ₦x from your wallet", and the server must
	// move it. An escrow-rail pool reports the tier but demands no balance.
	HoldRequired   bool               `json:"holdRequired"`
	CommissionTier string             `json:"commissionTier,omitempty"`
	Mode           EligibilityMode    `json:"mode"`
	Channel        EligibilityChannel `json:"-"`
}

// poolEligibility is the gate (D-4). It returns a non-nil error exactly when the
// answer could NOT be computed — ledger unwired, tier/rate card unreadable,
// wallet balance unreadable, or a pool manifest whose commission the tier
// refuses to reproduce. Callers MUST fail closed on an error, and both existing
// callers do: the feed hides, the accept refuses. A computed "cannot afford" is
// NOT an error: it is Eligible=false with a reason.
//
// The balance is read only when money must actually move (requiredKobo > 0),
// which preserves the pre-refactor behaviour exactly — a zero-fee tier never
// touched the ledger — and keeps the escrow rail from creating a wallet row it
// has no business needing.
func (s *Service) poolEligibility(ctx context.Context, q EligibilityQuery) (CommissionEligibility, error) {
	mode := q.mode()
	base := CommissionEligibility{
		ReservedKobo: clampKobo(q.ReservedKobo),
		Mode:         mode,
		Channel:      q.Channel,
	}

	// A pool question with pooling switched off is refused before any read: the
	// feature flag is what keeps pooled money rails unreachable in production, so
	// it must outrank the arithmetic rather than be left to the route layer.
	if q.Channel == ChannelPool && !q.PoolingEnabled {
		base.Reason = ReasonFeatureOff
		return base, nil
	}

	// A cash question with no ledger wired cannot be answered at all — that was the
	// first thing the pre-refactor gate checked, and it stays first so the failure
	// shape (and the live "cash trips fail closed when WithLedger is missing"
	// behaviour) is unchanged.
	if q.CashFunded && s.ledger == nil {
		base.Reason = ReasonUnknownBalance
		return base, errors.New("transport: ledger not wired")
	}

	// The tier is needed on BOTH rails: the cash rail to price the fee, the escrow
	// rail because D-16 still requires the server to report the tier it waived.
	var tier string
	if err := s.db.QueryRow(ctx, `SELECT commission_tier FROM drivers WHERE user_id=$1`, q.DriverUserID).Scan(&tier); err != nil {
		base.Reason = ReasonTierGate
		return base, fmt.Errorf("transport: resolve driver tier: %w", err)
	}
	base.CommissionTier = tier

	commission, err := s.platformFeeKobo(ctx, tier, q.GrossKobo)
	if err != nil {
		base.Reason = ReasonTierGate
		return base, err
	}
	if commission < 0 {
		base.Reason = ReasonTierGate
		return base, fmt.Errorf("transport: negative platform commission %d for tier %q", commission, tier)
	}
	base.CommissionKobo = commission

	// A pool manifest carries its own priced commission (from the pool's
	// snapshotted commission_bps). platformFeeKobo stays the ONLY commission
	// calculator (§5), so a disagreement means the snapshot and the live rate card
	// diverged — refuse, do not silently reprice a driver's commitment.
	if q.PoolCommissionKobo > 0 && q.PoolCommissionKobo != commission {
		base.Reason = ReasonTierGate
		return base, fmt.Errorf("transport: pool commission %d does not match tier %s on gross %d (%d): refusing to fund either",
			q.PoolCommissionKobo, tier, q.GrossKobo, commission)
	}

	required, holdRequired := commissionRequirement(q.CashFunded, commission, base.ReservedKobo)
	base.RequiredKobo = required
	base.HoldRequired = holdRequired
	if !q.CashFunded {
		// Escrow rail: the platform's cut is carved from the escrowed gross when the
		// trip settles (D-15's ServiceFeeKobo). Nothing is owed by the driver now,
		// so no balance is read and nothing is refused.
		base.Reason = ReasonSufficient
		base.Eligible = true
		return base, nil
	}
	if required <= 0 {
		// Either the tier takes nothing or the pool already holds it. No debit is
		// coming, so pooling.Funded (which fails closed on an unknown balance) is
		// deliberately NOT consulted: it gates a movement, and there is none.
		base.Reason = ReasonSufficient
		base.Eligible = true
		return base, nil
	}

	if s.ledger == nil {
		base.Reason = ReasonUnknownBalance
		return base, errors.New("transport: ledger not wired")
	}
	balance, err := s.ledger.GetBalance(ctx, q.DriverUserID)
	if err != nil {
		base.Reason = ReasonUnknownBalance
		return base, fmt.Errorf("transport: driver balance: %w", err)
	}
	avail := balance
	base.AvailableKobo = &avail
	// Funded is the oracle's visible(): known, integral, >= requirement, equality
	// enough. WP-A owns the predicate, WP-B owns what is required and what counts
	// as known (INTERFACES.md) — both are decided above.
	base.Eligible = pooling.Funded(avail, true, required)
	base.Reason = ReasonInsufficientBalance
	if base.Eligible {
		base.Reason = ReasonSufficient
	}
	return base, nil
}

// commissionRequirement is D-16's delta rule, in one place: the cash rail owes
// max(0, commission − already-reserved); the escrow rail owes nothing up front.
// holdRequired is true exactly when a journal must move money to admit the
// commitment, which is also the only case a balance read is justified.
func commissionRequirement(cashFunded bool, commissionKobo, reservedKobo int64) (required int64, holdRequired bool) {
	if !cashFunded {
		return 0, false
	}
	required = commissionKobo - clampKobo(reservedKobo)
	if required < 0 {
		return 0, false
	}
	return required, required > 0
}

// decideCommission composes the requirement with a balance read. Extracted so
// the whole decision table is provable without Postgres (money_authz_test.go
// house style) and so poolEligibility has no arithmetic of its own.
func decideCommission(q EligibilityQuery, commissionKobo, availableKobo int64, balanceKnown bool) CommissionEligibility {
	required, holdRequired := commissionRequirement(q.CashFunded, commissionKobo, q.ReservedKobo)
	el := CommissionEligibility{
		RequiredKobo: required, HoldRequired: holdRequired,
		CommissionKobo: commissionKobo, ReservedKobo: clampKobo(q.ReservedKobo),
		Channel: q.Channel, Mode: q.mode(),
	}
	switch {
	case !q.CashFunded || required <= 0:
		el.Eligible, el.Reason = true, ReasonSufficient
	case !balanceKnown:
		el.Reason = ReasonUnknownBalance
	default:
		avail := availableKobo
		el.AvailableKobo = &avail
		el.Eligible = pooling.Funded(avail, true, required)
		el.Reason = ReasonSufficient
		if !el.Eligible {
			el.Reason = ReasonInsufficientBalance
		}
	}
	return el
}

// mode resolves the rollout dial. Shadow applies to pool channels only: the solo
// cash gate is live money behaviour and a flag that could switch it off would
// re-open the unsecured-debt hole D-16 exists to close.
func (q EligibilityQuery) mode() EligibilityMode {
	if q.Shadow && q.Channel == ChannelPool {
		return ModeShadow
	}
	return ModeEnforce
}

// Proceeds is what a caller acts on: proceed unless an ENFORCE-mode pool
// decision, or a solo decision, says otherwise. Shadow-mode pool decisions
// always proceed (and are logged by the caller via LogShadow).
func (e CommissionEligibility) Proceeds() bool {
	return e.Eligible || e.Mode == ModeShadow
}

// LogShadow records a would-have-refused pooling decision without changing it,
// which is the release sequence the brief asks for (shadow, then enforce). It is
// a no-op for a decision that would not have been refused.
func (e CommissionEligibility) LogShadow(poolID string) {
	if e.Mode != ModeShadow || e.Eligible {
		return
	}
	log.Printf("[transport] pooling shadow: driver would have been refused pool=%s channel=%s reason=%s required=%d available=%s",
		poolID, e.Channel, e.Reason, e.RequiredKobo, koboOrUnknown(e.AvailableKobo))
}

func koboOrUnknown(v *int64) string {
	if v == nil {
		return "unknown"
	}
	return strconv.FormatInt(*v, 10)
}

// clampKobo folds a negative reservation to zero. A pool row cannot hold less
// than nothing; trusting a negative would shrink the requirement below the truth.
func clampKobo(kobo int64) int64 {
	if kobo < 0 {
		return 0
	}
	return kobo
}

// driverCanCoverCashFee is the pre-refactor bool-shaped gate, kept as a thin
// delegation so no call site (including the pooled rails being written in
// parallel) can drift back to hand-rolled arithmetic. New code should call
// poolEligibility directly and keep the reason/numbers.
func (s *Service) driverCanCoverCashFee(ctx context.Context, driverUserID string, fareKobo int64) (bool, error) {
	el, err := s.poolEligibility(ctx, EligibilityQuery{
		DriverUserID: driverUserID,
		GrossKobo:    fareKobo,
		CashFunded:   true,
		Channel:      ChannelAccept,
	})
	if err != nil {
		return false, err
	}
	return el.Eligible, nil
}
