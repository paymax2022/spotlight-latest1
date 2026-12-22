package transport

// The pool commission hold rail (design D-16 / §5, WP-B).
//
// Three operations, one rail:
//
//	reserveCommission — a driver commits to a ride whose platform cut must come out
//	                   of their own wallet: move max(0, commission − reserved) from
//	                   the wallet into AccountCommissionHold BEFORE the commitment
//	                   is written (cash rail only).
//	captureCommission — the ride completed: move what is held to paymax_revenue.
//	releaseCommission — the commitment was undone (withdrawal, decline, expiry,
//	                   void, driver replacement): reverse it back to the wallet.
//
// Why a real journal and not a column: no existing balance reader nets a hold
// column (§5.1, ledger/repository.go:127 is the projection), so a reservation that
// is only a number in trip_pools.reserved_kobo would leave the wallet spendable and
// the platform unsecured — which is precisely the defect D-16 names: today
// settleCashTrip debits AFTER completion, so an insolvent driver creates an
// unsecured debt. reserved_kobo stays the reservation RECORD for the delta rule and
// support traceability (D-5); the money itself moves here.
//
// Rail scope (D-16): on the escrow/wallet rail the platform's cut is carved from the
// escrowed gross at settlement (D-15's ServiceFeeKobo), so reserveCommission moves
// NOTHING — holdRequired is false there and the caller writes the pledge row only.
// Demanding a driver balance on that rail would double-collect.
//
// Every leg is: balanced double-entry, keyed by a deterministic Idempotency-Key,
// audited with recordModeEvent, and fail-closed. One key per reversal, so a hold can
// never be released twice (parcel_insurance_prepaid.go:236-251 is the precedent this
// copies, including "verify the row is on the ledger rather than trusting an
// ErrDuplicate from the Redis fast path").

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"

	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/tiers"
	"spotlight/backend/internal/transport/pooling"
)

// codePoolCommissionUnfunded is the contract's PoolErrorCode for an unfundable cash
// hold (contracts/transport.openapi.yaml → PoolErrorCode, HTTP 402). It is WP-A's
// pooling const, not a local string: the enum lives in one place, so a contract
// rename reaches this refusal automatically. The error SHAPE stays the transport
// layer's own codedErr, because pool acceptance is a transport route and
// CodedError is what those routes already answer with (402 + {error, code}).
const codePoolCommissionUnfunded = string(pooling.CodeCommissionUnfunded)

// CommissionHoldInput is one pool commission reservation. GrossKobo /
// CommissionKobo come from pooling.Quote on the SERVER's manifest (never a request
// body): GrossKobo is what the tier percentage is taken on and CommissionKobo is
// what the manifest was priced at, and poolEligibility refuses if the two disagree.
// ReservedKobo MUST be the pool row's trip_pools.reserved_kobo read inside the
// caller's locked transaction — the delta is defined against it, so a stale read is
// a double-hold. Seq is a per-pool monotonic counter (state_version is the natural
// source) that makes each delta's key unique; replaying the same Seq is a no-op.
type CommissionHoldInput struct {
	PoolID         string
	TripID         string
	DriverUserID   string
	GrossKobo      int64
	CommissionKobo int64
	ReservedKobo   int64
	Seq            int64
	CashFunded     bool
	PoolingEnabled bool
	Shadow         bool
}

// reserveCommission funds a pool's commission delta at the moment a driver commits.
// It is the pool channel's eligibility gate AS WELL AS its money move: it calls
// poolEligibility first and refuses before any journal is posted, so accept-sharing
// cannot be wider than the solo feed/accept rail (deliverable: "never let a pool
// accept bypass it"). The committed amount is the eligibility's RequiredKobo, never
// a number the caller computed.
//
// The debit itself goes through ledger.PostJournalWithGuard, which takes the wallet
// advisory lock, RE-READS the balance inside that lock, and runs the tier guard
// there (§5.1: the pre-filter read is not the acceptance authority). So the
// eligibility result is the cheap decision and the in-tx re-check is the one that
// commits money; a driver who spent their wallet between the two is refused with
// ErrInsufficientFunds rather than left owing.
//
// Returns the eligibility it enforced plus an error. Refusals are CodedError with
// code POOL_COMMISSION_UNFUNDED / HTTP 402 so the client can say "top up" and retry
// after funding. An escrow-rail input moves nothing and returns (el, nil).
func (s *Service) reserveCommission(ctx context.Context, in CommissionHoldInput) (CommissionEligibility, error) {
	if in.PoolID == "" || in.DriverUserID == "" {
		return CommissionEligibility{}, errors.New("transport: commission hold needs a pool id and a driver")
	}
	if !isPoolID(in.PoolID) {
		return CommissionEligibility{}, errors.New("transport: commission hold pool id is not a uuid")
	}
	if !in.PoolingEnabled {
		// Fail closed rather than trust the route layer: the flag is what keeps
		// pooled money rails uncallable in production.
		return CommissionEligibility{}, codedErr(http.StatusConflict, CodeInvalidState, "pooling is not enabled")
	}
	if s.ledger == nil {
		return CommissionEligibility{}, errors.New("transport: ledger not wired")
	}

	el, err := s.poolEligibility(ctx, EligibilityQuery{
		DriverUserID:       in.DriverUserID,
		GrossKobo:          in.GrossKobo,
		ReservedKobo:       in.ReservedKobo,
		CashFunded:         in.CashFunded,
		PoolCommissionKobo: in.CommissionKobo,
		Channel:            ChannelPool,
		Shadow:             in.Shadow,
		PoolingEnabled:     in.PoolingEnabled,
	})
	if err != nil {
		return el, commissionUnfunded("the platform commission for this pooled ride could not be verified")
	}
	if !in.CashFunded {
		// Escrow rail: reserved_kobo is a pledge, not a payment (D-16).
		return el, nil
	}
	if !el.Eligible {
		if el.Mode == ModeShadow {
			// Shadow: log the would-have-refused decision, move no money, let the
			// caller write the pledge only. Solo channels never reach here (they are
			// always enforce — see EligibilityQuery.mode).
			el.LogShadow(in.PoolID)
			return el, nil
		}
		return el, commissionUnfunded(topUpCopy(el))
	}
	if el.RequiredKobo <= 0 {
		return el, nil // nothing owed, or already fully reserved: no journal
	}

	wallet, err := s.ledger.GetOrCreateUserWallet(ctx, in.DriverUserID)
	if err != nil {
		return el, err
	}
	hold, err := s.ledger.GetOrCreateStandingAccount(ctx, ledger.AccountCommissionHold)
	if err != nil {
		return el, err
	}
	key := poolHoldKey(in.PoolID, in.Seq)
	err = s.ledger.PostJournalWithGuard(ctx, ledger.JournalEntry{
		Reference:       poolHoldReference(in.TripID, in.PoolID),
		IdempotencyKey:  key,
		AmountKobo:      el.RequiredKobo,
		DebitAccountID:  wallet.ID,
		CreditAccountID: hold.ID,
		Description:     "ride pooling platform commission (held until the ride completes)",
	}, in.DriverUserID, s.tiers.EnforceCheckoutDebitLimitTx)
	switch {
	case errors.Is(err, ledger.ErrInsufficientFunds):
		// The unlocked pre-filter said yes; the in-tx re-check says no. That is the
		// race §5.1 exists for — refuse, and do not write the seat.
		return el, commissionUnfunded(topUpCopy(el))
	case isTierGateRefusal(err):
		// The money is there but this account may not commit it (KYC tier / daily
		// debit cap). Not a top-up problem, so not a 402: the contract's own word for
		// it is eligibility reason `tier_gate`, and the driver app already renders
		// DRIVER_NOT_APPROVED for a KYC block. The PoolErrorCode enum has no tier
		// value, so the code stays transport's (see
		// /tmp/ride/requests/WP-B-to-WP-C-eligibility-wiring.md §4).
		el.Reason = ReasonTierGate
		return el, codedErr(http.StatusForbidden, CodeNotApproved, tierGateCopy(err))
	// An identical replay returns nil (PostJournalWithGuard's own legs-match check),
	// so ErrDuplicate here means the key is held by a DIFFERENT journal: never a
	// silent no-op, that would park an unknown amount against this pool.
	case err != nil:
		return el, fmt.Errorf("transport: hold pool commission %s: %w", key, err)
	}
	// Verify the hold leg actually landed instead of trusting the posting path
	// (Redis fast path / ON CONFLICT DO NOTHING can both hide an absent row).
	if err := s.holdLegPosted(ctx, key+":credit", hold.ID, el.RequiredKobo, poolHoldReference(in.TripID, in.PoolID)); err != nil {
		return el, err
	}
	s.recordModeEvent(ctx, in.DriverUserID, "pool.commission_held", "trip_pool", in.PoolID, "", "held",
		map[string]any{"trip_id": in.TripID, "held_kobo": el.RequiredKobo, "commission_kobo": el.CommissionKobo,
			"reserved_kobo": el.ReservedKobo, "seq": in.Seq, "reference": poolHoldReference(in.TripID, in.PoolID)})
	return el, nil
}

// captureCommission books a completed pool's held commission as platform revenue:
// AccountCommissionHold → paymax_revenue, once per pool under
// commission:pool:<poolID>. It is the sibling of settleCashTrip's cash_fee:<trip>
// leg — a POOLED trip must never also run settleCashTrip, or the platform collects
// twice (T09 counts platform rows per trip). Choosing between them is the completion
// path's job (WP-D); this function only moves what is provably held.
//
// expectedKobo > 0 is a cross-check against the manifest: if the pool holds a
// different amount, nothing is posted and the caller surfaces an exception rather
// than guessing which number is right. The posting itself is standing → standing, so
// there is no wallet leg and no tier guard (the shape holdParcelPremiumCard uses).
func (s *Service) captureCommission(ctx context.Context, tripID, poolID, driverUserID string, expectedKobo int64) (int64, error) {
	if s.ledger == nil {
		return 0, errors.New("transport: ledger not wired")
	}
	if poolID == "" {
		return 0, errors.New("transport: commission capture needs a pool id")
	}
	held, err := s.poolCommissionHeldKobo(ctx, poolID)
	if err != nil {
		return 0, err
	}
	if held <= 0 {
		return 0, nil // nothing reserved on the cash rail — nothing to capture
	}
	if expectedKobo > 0 && expectedKobo != held {
		return 0, fmt.Errorf("transport: pool %s holds %d kobo but the manifest prices %d — refusing to capture either",
			poolID, held, expectedKobo)
	}
	hold, err := s.ledger.GetOrCreateStandingAccount(ctx, ledger.AccountCommissionHold)
	if err != nil {
		return 0, err
	}
	rev, err := s.ledger.GetOrCreateStandingAccount(ctx, ledger.AccountPaymaxRevenue)
	if err != nil {
		return 0, err
	}
	key := poolCaptureKey(poolID)
	ref := poolCaptureReference(tripID, poolID)
	err = s.ledger.PostJournal(ctx, ledger.JournalEntry{
		Reference:       ref,
		IdempotencyKey:  key,
		AmountKobo:      held,
		DebitAccountID:  hold.ID,
		CreditAccountID: rev.ID,
		Description:     "ride pooling platform commission (captured on completion)",
	})
	if err != nil && !errors.Is(err, ledger.ErrDuplicate) {
		return 0, fmt.Errorf("transport: capture pool commission %s: %w", key, err)
	}
	if err := s.holdLegPosted(ctx, key+":debit", hold.ID, held, ref); err != nil {
		return 0, err
	}
	s.recordModeEvent(ctx, driverUserID, "pool.commission_captured", "trip_pool", poolID, "held", "captured",
		map[string]any{"trip_id": tripID, "captured_kobo": held, "reference": ref})
	return held, nil
}

// releaseCommission returns a pool's held commission delta to the driver's wallet
// (withdrawal, declined request, pool expiry, void, driver replacement). It is
// reversal, not a negative journal: PostReversal writes the balanced
// REVERSAL_DEBIT / REVERSAL_CREDIT pair under ONE key per (pool, delta), so a retried
// release — a webhook, a sweep tick, a user tapping twice — converges on one effect
// and can never pay the driver back twice.
//
// Like the premium refund it copies, it runs on a detached, bounded context (the
// caller's context is frequently the thing that failed: a cancelled request, a
// sweep's closing tx) and verifies the reversal is on the ledger rather than
// trusting ErrDuplicate from the Redis fast path. A returned error means money is
// still parked: the caller must raise an exception row (Operations → Needs
// attention), never swallow it.
func (s *Service) releaseCommission(ctx context.Context, tripID, poolID, driverUserID string, deltaKobo, seq int64) error {
	if deltaKobo <= 0 {
		return nil
	}
	if poolID == "" || driverUserID == "" {
		return errors.New("transport: commission release needs a pool id and a driver")
	}
	if s.ledger == nil {
		return errors.New("transport: ledger not wired")
	}
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()

	wallet, err := s.ledger.GetOrCreateUserWallet(cctx, driverUserID)
	if err != nil {
		return err
	}
	hold, err := s.ledger.GetOrCreateStandingAccount(cctx, ledger.AccountCommissionHold)
	if err != nil {
		return err
	}
	key := poolReleaseKey(poolID, seq)
	ref := poolReleaseReference(tripID, poolID, seq)
	err = s.ledger.PostReversal(cctx, wallet.ID, hold.ID, deltaKobo, ref, key)
	if err != nil && !errors.Is(err, ledger.ErrDuplicate) {
		return fmt.Errorf("transport: release pool commission %s: %w", key, err)
	}
	if ok, vErr := s.entryPosted(cctx, key+":rev_debit"); vErr != nil || !ok {
		return fmt.Errorf("transport: commission release %s not on the ledger (err=%v)", key, vErr)
	}
	s.recordModeEvent(cctx, driverUserID, "pool.commission_released", "trip_pool", poolID, "held", "released",
		map[string]any{"trip_id": tripID, "released_kobo": deltaKobo, "seq": seq, "reference": ref})
	return nil
}

// poolCommissionHeldKobo projects how much of ONE pool is still sitting in the
// commission hold: the ledger's own sign rule (CREDIT/REVERSAL_DEBIT positive,
// DEBIT/REVERSAL_CREDIT negative, ledger/repository.go:127) restricted to this
// pool's hold, release AND capture keys. The capture leg is a DEBIT on the hold
// account, so including its key is what makes a captured pool read 0 — leaving it
// out would report a captured commission as still parked, and turn a retried
// completion into a second `commission:pool:` post that the idempotency key (not
// this projection) would have to catch. The `%` is load-bearing: PostJournal writes
// the two sides under `commission:pool:<id>:debit` / `:credit`, and a pool id is a
// full UUID, so the prefix can never reach into another pool's legs.
//
// It deliberately scopes by idempotency-key prefix rather than by account balance:
// AccountCommissionHold is a single global standing account that every pool and
// every concurrent test suite moves, so a balance read both misattributes and
// flakes (same argument as cashFeeRevenueLegKobo in cash_ride_live_db_test.go).
func (s *Service) poolCommissionHeldKobo(ctx context.Context, poolID string) (int64, error) {
	if !isPoolID(poolID) {
		return 0, fmt.Errorf("transport: pool id %q is not a uuid — refusing a wildcard-scoped ledger read", poolID)
	}
	var held int64
	const q = `
		SELECT COALESCE(SUM(CASE WHEN e.type IN ('CREDIT','REVERSAL_DEBIT') THEN e.amount_kobo ELSE -e.amount_kobo END), 0)
		FROM ledger_entries e
		JOIN ledger_accounts a ON a.id = e.account_id
		WHERE a.type = $2
		  AND (e.idempotency_key LIKE $1 OR e.idempotency_key LIKE $3 OR e.idempotency_key LIKE $4)`
	if err := s.db.QueryRow(ctx, q,
		"hold:pool:"+poolID+":%",
		string(ledger.AccountCommissionHold),
		"release:pool:"+poolID+":%",
		"commission:pool:"+poolID+"%").Scan(&held); err != nil {
		return 0, fmt.Errorf("transport: read pool %s commission hold: %w", poolID, err)
	}
	return held, nil
}

// holdLegPosted verifies that a specific journal leg is durably on the ledger of
// record (not the Redis fast path) AND is the leg we think it is: right account,
// right kobo, right reference. A posting that cannot be verified is an error —
// money paths do not proceed on "probably fine".
func (s *Service) holdLegPosted(ctx context.Context, key, accountID string, amountKobo int64, reference string) error {
	e, found, err := s.ledger.EntryByKey(ctx, key)
	if err != nil {
		return err
	}
	if !found {
		return fmt.Errorf("transport: ledger leg %s is missing — refusing to treat this commission move as done", key)
	}
	if e.AccountID != accountID || e.AmountKobo != amountKobo || e.Reference != reference {
		return fmt.Errorf("transport: ledger leg %s is not this pool's commission move (account=%s want=%s amount=%d want=%d reference=%s want=%s)",
			key, e.AccountID, accountID, e.AmountKobo, amountKobo, e.Reference, reference)
	}
	return nil
}

// isTierGateRefusal recognises the debit guard's own refusals, as opposed to an
// infrastructure failure. PostJournalWithGuard runs the guard INSIDE the posting tx, so
// any of these means nothing was written and the driver can be told exactly what to do.
// Anything else (a pool exhaustion, a serialization error) is not a policy answer and
// must stay an opaque error rather than a tidy refusal.
func isTierGateRefusal(err error) bool {
	return errors.Is(err, tiers.ErrWalletDisabled) ||
		errors.Is(err, tiers.ErrCheckoutAllowanceExceeded) ||
		errors.Is(err, tiers.ErrDailyLimitExceeded)
}

// tierGateCopy is the driver-facing sentence for a tier-gate refusal. It never says
// "top up", because the money is not the problem.
func tierGateCopy(err error) string {
	switch {
	case errors.Is(err, tiers.ErrWalletDisabled):
		return "your account is not KYC-verified, so it cannot hold a platform commission — complete KYC to pool a cash ride"
	case errors.Is(err, tiers.ErrCheckoutAllowanceExceeded):
		return "this commission hold is above what an unverified account may commit today — complete KYC to raise it"
	default:
		return "this commission hold is above your account's daily debit limit — pool a smaller ride or wait for the window to reset"
	}
}

// commissionUnfunded is the wire refusal for a cash pool the driver cannot fund.
// The contract pairs POOL_COMMISSION_UNFUNDED with HTTP 402, and the code comes from
// WP-A's pooling enum (see codePoolCommissionUnfunded) so the two packages can never
// drift apart; only the shape here is transport's own, because pool acceptance is a
// transport route that answers with CodedError like its neighbours.
func commissionUnfunded(message string) error {
	return codedErr(http.StatusPaymentRequired, codePoolCommissionUnfunded, message)
}

// topUpCopy is the driver-facing sentence for a known shortfall. It names the
// amount because the driver's next action is a top-up with a number in mind, and it
// formats through the in-package integer helper (formatNaira) rather than any float.
func topUpCopy(el CommissionEligibility) string {
	return fmt.Sprintf("your wallet is short of the %s platform commission hold for this pooled ride — top up to accept",
		formatNaira(el.RequiredKobo))
}

// ─── keys and references ──────────────────────────────────────────────────────
// Every pooling ledger reference carries the POOL id (D-13's ref discipline): a bare
// trip:<id> would be claimable by one of the six live trip:-prefix sweeps. The keys
// are deterministic, never time- or nonce-derived, so a retry converges on the same
// row (deltaEscrowKey / holdRefundKey are the in-repo precedents).

func poolHoldReference(tripID, poolID string) string {
	return "trip:" + tripID + ":pool:" + poolID + ":hold"
}

func poolCaptureReference(tripID, poolID string) string {
	return "trip:" + tripID + ":pool:" + poolID + ":capture"
}

func poolReleaseReference(tripID, poolID string, seq int64) string {
	return "trip:" + tripID + ":pool:" + poolID + ":release:" + strconv.FormatInt(seq, 10)
}

func poolHoldKey(poolID string, seq int64) string {
	return "hold:pool:" + poolID + ":delta:" + strconv.FormatInt(seq, 10)
}

func poolCaptureKey(poolID string) string {
	return "commission:pool:" + poolID
}

func poolReleaseKey(poolID string, seq int64) string {
	return "release:pool:" + poolID + ":seq:" + strconv.FormatInt(seq, 10)
}

// isPoolID gates every pool-derived ledger key. The id is a bind parameter, but it is
// embedded INSIDE a LIKE pattern ("hold:pool:" || $1 || ":%"), where % and _ are
// still wildcards — so it must be provably a UUID rather than an escaped guess. A
// pool id carrying either would widen the read (or a release key) across other
// pools' legs.
func isPoolID(poolID string) bool {
	_, err := uuid.Parse(poolID)
	return err == nil
}
