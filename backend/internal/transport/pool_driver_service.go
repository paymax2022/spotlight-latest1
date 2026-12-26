package transport

// The DRIVER rail of ride pooling: the four operations contracts declares under
// `/driver/*` that no Go code provided before the HTTP seam (WP-C2). Design
// D-6/D-7 (a driver's answer is what makes a pool approachable), D-16 (accepting
// reserves the commission in the SAME operation) and D-17 rule 4 (a seat the
// vehicle cannot carry is a refusal) are stated here once, in the shape
// pooling_service.go already uses for the rider rail:
//
//	one advisory-locked transaction (s.poolTx) → a conditional UPDATE that is the
//	guard AND the write → quoteRunOf on the locked row → WP-B's reservation rail
//	(s.applyPoolReservation) → writePoolReservation → event + audit, commit or
//	nothing.
//
// A refusal leaves the solo trip exactly as it was: nothing in this file touches
// `trips`, and the decline runs the same exit edge as A's close (cancelPoolTx), so
// a dead pool has one shape whoever killed it.

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"spotlight/backend/internal/transport/pooling"
)

// isPoolNoRows is "the row is not there", for both shapes this package meets:
// pgx.ErrNoRows from a QueryRow, and the wrapped form loaders return. A 404 is a
// different answer from a 500 and the difference is this one predicate.
func isPoolNoRows(err error) bool {
	return errors.Is(err, pgx.ErrNoRows)
}

// poolDriverGuard answers the one question every /driver/pooling route asks: is
// the caller the driver this pool's ride is assigned to? It is trips.driver_id
// resolved through drivers.user_id (s.callerIsPoolDriver), never a body field, so
// a driver swapped out mid-pool stops seeing the pool as theirs. A false answer is
// the contract's 403 POOL_NOT_AUTHORIZED.
func (s *Service) poolDriverGuard(ctx context.Context, p *poolRow, callerID string) error {
	isDriver, err := s.callerIsPoolDriver(ctx, p, callerID)
	if err != nil {
		return err
	}
	if !isDriver {
		return pooling.NewError(pooling.CodeNotAuthorized, "this pool's ride is not assigned to you")
	}
	return nil
}

// ─── GET /driver/pools/{id} ──────────────────────────────────────────────────

// DriverPoolDetail is the driver's full manifest: every stop, every share and what
// is currently held. It is the rider read with the identities ON (the driver of
// record is `identified` in poolViewer terms) plus the eligibility object the
// driver's money screen needs, from the same predicate that gates the rail (D-4) —
// never a bool a handler computed.
//
// A pool whose trip moved on is still readable: an operator who cannot see the
// manifest of a CANCELLED or SETTLED pool cannot answer the rider's question about
// it. Only the caller check refuses.
func (s *Service) DriverPoolDetail(ctx context.Context, poolID, callerID string) (*PoolView, *PoolQuoteView, []PoolParticipantView, *CommissionEligibility, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, nil, nil, nil, err
	}
	p, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	if err := s.poolDriverGuard(ctx, p, callerID); err != nil {
		return nil, nil, nil, nil, err
	}
	members, err := s.poolParticipants(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	q, view, err := s.poolQuote(p, members)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	// quoteViewOf renders the manifest for a stripped viewer; the driver gets the
	// named one, so re-render with identified=true rather than post-patching ids.
	view = quoteViewOf(p, q, members, poolViewer{userID: callerID, identified: true, paymentMethod: p.paymentMethod}, nil)
	pool := p.poolView(view)
	var elig *CommissionEligibility
	if el, ok := s.poolEligibilityView(ctx, p, q); ok {
		elig = &el
	}
	return &pool, view, view.Participants, elig, nil
}

// ─── POST /driver/trips/{id}/accept-sharing ──────────────────────────────────

// DriverAcceptSharingRequest is the decoded accept-sharing body. Coordinates,
// fare, tier and commission are all read server-side: a body can only LOWER the
// seat count (D-17) and narrow the detour budget, never price anything.
type DriverAcceptSharingRequest struct {
	ExpectedVersion *int64
	SeatsOffered    int
	MaxDetourM      *int64
	MaxDetourS      *int64
	IdempotencyKey  string
}

// DriverAcceptSharing is §65's requirement in one operation: the driver agrees to
// make the detour AND the platform reserves its commission, atomically enough that
// there is no window in which a pool is discoverable but unfunded.
//
// What it does, in order:
//
//  1. refuses a caller who is not the assigned driver (403) and a pool that is not
//     OPEN (409) — an IN_TRIP/SETTLED pool cannot be re-accepted;
//  2. freezes the seat count (D-17 rule 3): seats_total is what the pool opened
//     with, and seats_offered may only lower it. A driver who declares fewer seats
//     than riders already hold is REFUSED, not silently over-allocated (rule 4), and
//     a declared number above the server's ceiling is clamped to it, because a
//     client-declared value can lower a ceiling but never raise one;
//  3. opens the join window if consent left it NULL, and RE-ANCHORS it if it is
//     already in the past — §11 item 5's clock starts when the ride becomes
//     actually approachable, which is this statement, not A's consent (§64 notes it
//     for the no-driver-assigned case). A driver who takes longer to answer than the
//     window is long leaves a pool whose deadline expired while nobody could join it:
//     the join CAS (`join_deadline_at > NOW()`, pooling_service.go:2606) refuses
//     every commuter, and the row still reads OPEN until the expiry sweep's grace has
//     run (pool_settlement.go:554-563), so the driver is offered a shared ride that can
//     never be shared. A deadline that has not yet passed is left exactly as it is —
//     a rider who read "joins close 19:40" must not find a later one.
//  4. wins the transition with ONE guarded UPDATE, so two taps accept once and a
//     re-accept after driver_consented_at is set is a no-op that answers with the
//     current pool (the money key below is deterministic per state_version, so a
//     replay cannot double-hold either);
//  5. prices the locked manifest and reconciles the commission through WP-B's rail
//     (applyPoolReservation → reserveCommission). An unfundable cash hold comes back
//     as 402 POOL_COMMISSION_UNFUNDED from the rail and ROLLS THE CAS BACK — that is
//     the whole point of running money inside the transaction: the driver is left
//     with a solo trip, no consent stamp and no parked kobo.
//
// It returns the pool plus the eligibility the rail enforced, which is what the
// contract's 200 body asks for ({pool, eligibility, driverVisible: true}).
func (s *Service) DriverAcceptSharing(ctx context.Context, tripID, callerID string, in DriverAcceptSharingRequest) (*PoolView, *CommissionEligibility, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, nil, err
	}
	p, err := s.loadPoolByTrip(ctx, s.db, tripID)
	if err != nil {
		return nil, nil, err
	}
	if p == nil {
		return nil, nil, pooling.NewError(pooling.CodeNotFound, "this ride has not been offered for sharing yet")
	}
	if err := s.poolDriverGuard(ctx, p, callerID); err != nil {
		return nil, nil, err
	}
	seats, err := poolOfferedSeats(p, in.SeatsOffered)
	if err != nil {
		return nil, nil, err
	}
	detourM, detourS, err := poolOfferedDetour(in.MaxDetourM, in.MaxDetourS)
	if err != nil {
		return nil, nil, err
	}
	// The window starts here when consent could not start it (no driver, so no ETA), and
	// starts AGAIN when the stored one has already run out while the driver had not answered
	// (see the doc above). A deadline still in the future is deliberately not touched: $5 is
	// NULL then, and the COALESCE keeps the value a commuter was shown. Re-read of the row
	// inside the tx does not need it: a deadline computed a few milliseconds early is still an
	// absolute timestamp.
	var deadline *time.Time
	if expired := p.JoinDeadlineAt != nil && !time.Now().Before(*p.JoinDeadlineAt); p.JoinDeadlineAt == nil || expired {
		t, err := s.loadPoolTrip(ctx, p.TripID)
		if err != nil {
			return nil, nil, err
		}
		d := poolJoinDeadline(s.poolJoinETA(ctx, t.DriverID, t.poolPickup()))
		deadline = &d
	}

	var (
		hold     poolHold
		accepted bool
	)
	err = s.poolTx(ctx, p.ID, func(tx pgx.Tx) error {
		cur, err := s.loadPoolByID(ctx, tx, p.ID)
		if err != nil {
			return err
		}
		if err := s.poolDriverGuard(ctx, cur, callerID); err != nil {
			return err
		}
		if cur.State != "OPEN" {
			return pooling.NewError(pooling.CodeStateConflict, "this pool is %s, so sharing cannot be accepted any more", cur.State)
		}
		if cur.DriverConsentedAt != nil {
			// Already accepted — the honest answer is the pool as it stands, not a
			// second write and not a 409 for a tap that arrived twice.
			accepted = true
			return nil
		}
		if in.ExpectedVersion != nil && *in.ExpectedVersion != cur.StateVersion {
			return pooling.NewError(pooling.CodeStaleVersion, "the ride changed while you were deciding").WithCurrentVersion(cur.StateVersion)
		}
		// The seat freeze and the consent stamp are ONE statement whose WHERE clause
		// repeats every guard (dispatch.go:164+, event_transport.go:212-231). 0 rows is
		// the answer, never a 500: someone else moved this pool.
		//
		// `$5` is bound ONLY when the stored window was missing or already expired (see the
		// deadline block above), so `COALESCE($5, join_deadline_at)` fills a NULL and re-arms
		// a dead window while leaving a running one alone. The reverse order — which this
		// statement used to carry — silently keeps an expired stamp, and the join CAS then
		// refuses every commuter on a pool the driver has just agreed to share.
		const cas = `
			UPDATE public.trip_pools
			   SET driver_consented_at = NOW(),
			       seats_total = $2,
			       max_detour_m = COALESCE($3, max_detour_m),
			       max_detour_s = COALESCE($4, max_detour_s),
			       join_deadline_at = COALESCE($5, join_deadline_at),
			       state_version = state_version + 1,
			       updated_at = NOW()
			 WHERE id=$1 AND state='OPEN' AND driver_consented_at IS NULL
			   AND seats_taken <= $2
			   AND ($6::bigint IS NULL OR state_version = $6)
			 RETURNING state_version, reserved_kobo`
		var seq, reserved int64
		err = tx.QueryRow(ctx, cas, cur.ID, seats, detourM, detourS, deadline, in.ExpectedVersion).Scan(&seq, &reserved)
		if err == nil {
			cur.StateVersion, cur.ReservedKobo, cur.SeatsTotal = seq, reserved, seats
		} else if isPoolNoRows(err) {
			return s.poolAcceptRefusal(ctx, tx, cur, in.ExpectedVersion)
		} else {
			return fmt.Errorf("transport: pooling: accept-sharing CAS on %s: %w", cur.ID, err)
		}
		members, err := s.poolParticipants(ctx, tx, cur.ID)
		if err != nil {
			return err
		}
		q, err := quoteRunOf(cur, members)
		if err != nil {
			return err
		}
		// WP-B's rail, priced against reserved_kobo read FROM THE LOCKED ROW (a stale
		// reserved under a NEW seq is a double-hold). An escrow-rail pool moves nothing
		// and still gets an eligibility object; a cash pool funds the delta or refuses.
		hold, err = s.applyPoolReservation(ctx, cur, q, seq)
		if err != nil {
			return err
		}
		if err := writePoolReservation(ctx, tx, cur.ID, hold); err != nil {
			return err
		}
		if err := s.recordEventTx(ctx, tx, cur.TripID, "pool.driver_accepted", callerID, "", "",
			map[string]any{"pool_id": cur.ID, "seats_total": seats, "held_kobo": hold.held,
				"released_kobo": hold.released, "reserved_kobo": cur.ReservedKobo + hold.deltaKobo,
				"idempotency_key": strings.TrimSpace(in.IdempotencyKey)}); err != nil {
			return fmt.Errorf("transport: pooling: event for accept-sharing on %s: %w", cur.ID, err)
		}
		return poolAudit(ctx, tx, callerID, "pool.driver_accept", cur.ID,
			map[string]any{"driver_consented_at": nil, "seats_total": p.SeatsTotal, "reserved_kobo": p.ReservedKobo},
			map[string]any{"driver_consented_at": time.Now().UTC().Format(time.RFC3339), "seats_total": seats,
				"reserved_kobo": cur.ReservedKobo + hold.deltaKobo, "held_kobo": hold.held},
			"driver accepted sharing this ride")
	})
	if err != nil {
		return nil, nil, err
	}

	p2, err := s.loadPoolByID(ctx, s.db, p.ID)
	if err != nil {
		return nil, nil, err
	}
	m2, err := s.poolParticipants(ctx, s.db, p.ID)
	if err != nil {
		return nil, nil, err
	}
	q2, err := quoteRunOf(p2, m2)
	if err != nil {
		return nil, nil, err
	}
	view := quoteViewOf(p2, q2, m2, poolViewer{userID: callerID, identified: true, paymentMethod: p2.paymentMethod}, nil)
	pool := p2.poolView(view)
	// The eligibility the rail enforced is the answer; only a re-accept (no rail run)
	// falls back to a fresh read, so the driver never sees a number the gate did not.
	if !accepted && hold.elSet {
		el := hold.el
		return &pool, &el, nil
	}
	el, ok := s.poolEligibilityView(ctx, p2, q2)
	if !ok {
		return &pool, nil, nil
	}
	return &pool, &el, nil
}

// poolOfferedSeats applies D-17 rule 4 to what the driver asked for. seats_total as
// opened IS the server's ceiling (rule 2 resolved it from the class table and the
// snapshotted capacity), so a larger request is clamped down to it and a smaller one
// is honoured — but never below the riders who already hold a seat, which is a
// refusal rather than a silent over-allocation the settlement sweep would inherit.
func poolOfferedSeats(p *poolRow, requested int) (int, error) {
	if requested <= 0 {
		return p.SeatsTotal, nil // "accept as offered": the opened number stands
	}
	if requested < p.SeatsTaken {
		return 0, pooling.NewError(pooling.CodeStateConflict,
			"%d riders already hold a seat on this pool, so it cannot be offered with %d seats", p.SeatsTaken, requested)
	}
	if p.CapacityRaw != nil && *p.CapacityRaw > 0 && *p.CapacityRaw < p.SeatsTaken {
		return 0, pooling.NewError(pooling.CodeStateConflict,
			"this vehicle declares %d seats but %d riders are already aboard the pool", *p.CapacityRaw, p.SeatsTaken)
	}
	if requested > p.SeatsTotal {
		return p.SeatsTotal, nil
	}
	return requested, nil
}

// poolOfferedDetour narrows the per-pool detour budget (design §11 item 4: the
// columns hold the defaults so a dispatcher can set them per pool). It can only
// tighten what consent snapshotted — widening a budget a rider already agreed to
// would let the driver reroute the ride after the fact.
func poolOfferedDetour(m, sec *int64) (*int64, *int64, error) {
	if m != nil && (*m < 0 || *m > poolMaxDetourM) {
		return nil, nil, pooling.NewError(pooling.CodeRouteInfeasible, "a detour of %d metres is outside what a pool may allow", *m)
	}
	if sec != nil && (*sec < 0 || *sec > poolMaxDetourS) {
		return nil, nil, pooling.NewError(pooling.CodeRouteInfeasible, "a detour of %d seconds is outside what a pool may allow", *sec)
	}
	return m, sec, nil
}

// poolMaxDetourM / poolMaxDetourS mirror the contract's declared bounds for
// max_detour_m / max_detour_s (0..20000, 0..3600) — the same numbers the columns
// default inside of (500 m offset, 300 s cumulative).
const (
	poolMaxDetourM = 20000
	poolMaxDetourS = 3600
)

// poolAcceptRefusal explains a lost CAS the way poolSeatRefusal explains a lost
// seat: the answer depends on WHY no row moved, and a stale version is a different
// client action (refetch) from an already-accepted pool (nothing to do).
func (s *Service) poolAcceptRefusal(ctx context.Context, tx pgx.Tx, cur *poolRow, expected *int64) error {
	live, err := s.loadPoolByID(ctx, tx, cur.ID)
	if err != nil {
		return err
	}
	if live.DriverConsentedAt != nil {
		return nil // another accept won; this one is a no-op answer, not a failure
	}
	if expected != nil && *expected != live.StateVersion {
		return pooling.NewError(pooling.CodeStaleVersion, "the ride changed while you were deciding").WithCurrentVersion(live.StateVersion)
	}
	return pooling.NewError(pooling.CodeStateConflict, "this pool was changed by someone else — reload it and accept again")
}

// ─── POST /driver/trips/{id}/decline-sharing ─────────────────────────────────

// DriverDeclineSharing is the driver's answer to A's offer. It CANCELS the pool
// through cancelPoolTx — the single exit edge close/withdraw/expire already use —
// so a declined pool and a closed one are the same row shape for an operator
// (state CANCELLED, close_reason ALL_DECLINED, unanswered requests DECLINED by
// 'system', riders aboard VOIDED, invites EXPIRED, holds released under one key),
// and the SOLO TRIP IS NOT TOUCHED: the assignment, the phase and the escrow a
// booking put up all stay exactly as they were (§65's "refusal leaves the solo trip
// intact"). The driver's reason goes to the audit row, never to a rider's screen.
func (s *Service) DriverDeclineSharing(ctx context.Context, tripID, callerID, reason string) (*PoolView, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, err
	}
	p, err := s.loadPoolByTrip(ctx, s.db, tripID)
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, pooling.NewError(pooling.CodeNotFound, "this ride has not been offered for sharing yet")
	}
	if err := s.poolDriverGuard(ctx, p, callerID); err != nil {
		return nil, err
	}
	reasonText := strings.TrimSpace(reason)
	if reasonText == "" {
		reasonText = "driver declined to share this ride"
	}
	if len(reasonText) > 500 {
		reasonText = reasonText[:500]
	}
	err = s.poolTx(ctx, p.ID, func(tx pgx.Tx) error {
		cur, err := s.loadPoolByID(ctx, tx, p.ID)
		if err != nil {
			return err
		}
		if err := s.poolDriverGuard(ctx, cur, callerID); err != nil {
			return err
		}
		if cur.State != "OPEN" && cur.State != "CONFIRMED" {
			return pooling.NewError(pooling.CodeStateConflict, "this pool is %s, so there is nothing left to decline", cur.State)
		}
		members, err := s.poolParticipants(ctx, tx, cur.ID)
		if err != nil {
			return err
		}
		q, err := quoteRunOf(cur, members)
		if err != nil {
			return err
		}
		if _, err := s.cancelPoolTx(ctx, tx, cur, q, cur.ReservedKobo, "ALL_DECLINED", callerID, reasonText, poolPreRideStates); err != nil {
			return err
		}
		return poolAudit(ctx, tx, callerID, "pool.driver_decline", cur.ID,
			map[string]any{"state": cur.State, "reserved_kobo": cur.ReservedKobo},
			map[string]any{"state": "CANCELLED", "close_reason": "ALL_DECLINED"}, reasonText)
	})
	if err != nil {
		return nil, err
	}
	p2, err := s.loadPoolByID(ctx, s.db, p.ID)
	if err != nil {
		return nil, err
	}
	m2, err := s.poolParticipants(ctx, s.db, p.ID)
	if err != nil {
		return nil, err
	}
	q2, err := quoteRunOf(p2, m2)
	if err != nil {
		return nil, err
	}
	view := quoteViewOf(p2, q2, m2, poolViewer{userID: callerID, identified: true, paymentMethod: p2.paymentMethod}, nil)
	pool := p2.poolView(view)
	return &pool, nil
}

// ─── POST /driver/trips/{id}/pooling/participants/{participantId}/verify-pin ─

// VerifyParticipantPin is D-8's per-commuter handover check. It delegates the
// entire throttle to the rail the solo trip already speaks (s.checkPin), so
// PIN_MISMATCH / cooldown 429 / hard-lock 423 and their bodies
// (attempts_before_cooldown, retry_after_s) cannot drift between the two screens;
// only the entity namespace is pooling's own ('trip_participant', keyed by the
// participant id, so one commuter's bad guesses never cool down another's).
//
// The PIN is read from the row and compared in constant time inside checkPin. No
// projection of a participant carries it, and trip_pool_participants has no PostgREST
// grant at all (ADR-PR858 lockdown). A seat's OWNER does receive its value — as a
// sibling key of the participant object on POST …/join and on
// GET /mobility/rides/{id}/pooling, never inside a roster — so the views this driver
// route returns stay as PIN-free as every other participant row a driver reads.
//
// A seat with no PIN on file — which in this schema is the organiser's row, always — is refused
// before the attempt counter, because "no PIN on file" can never match and counting it would let
// the driver lock their own handover by trying the trip PIN here.
func (s *Service) VerifyParticipantPin(ctx context.Context, tripID, participantID, callerID, pin string) (*PoolParticipantView, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, err
	}
	p, err := s.loadPoolByTrip(ctx, s.db, tripID)
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, pooling.NewError(pooling.CodeNotFound, "this ride has no pool")
	}
	if err := s.poolDriverGuard(ctx, p, callerID); err != nil {
		return nil, err
	}
	var m participantRow
	row := s.db.QueryRow(ctx, `SELECT `+participantCols+participantFrom+` WHERE m.id=$1 AND m.pool_id=$2`,
		participantID, p.ID)
	if m, err = scanParticipant(row); err != nil {
		if isPoolNoRows(err) {
			return nil, pooling.NewError(pooling.CodeNotFound, "that commuter is not on this ride's pool")
		}
		return nil, fmt.Errorf("transport: pooling: load participant %s: %w", participantID, err)
	}
	if m.State != pooling.StateApproved {
		// A PENDING commuter has no seat to hand over and a VOIDED/WITHDRAWN one has
		// no ride; neither is a PIN problem, and answering 422 here would invite the
		// driver to keep guessing.
		return nil, pooling.NewError(pooling.CodeStateConflict, "this commuter's seat is %s, so there is no handover to verify", m.State)
	}
	if m.Role == pooling.RolePrimary || derefStr(m.Pin) == "" {
		// The organiser's row is written with NO pin (pooling_service.go:1922-1932 — "A's
		// handover is the trip PIN"), so nothing on this rail can ever match it: checkPin
		// treats an empty expected value as never-matching (pin_attempts.go:32-34, :70) and
		// COUNTS the attempt. Answering through that path made the driver's own 5 correct
		// guesses a 15-minute cooldown and 15 of them a support-only lock on a seat that was
		// boarding with a code the driver already has. Refuse before the throttle is touched
		// and name the code to use instead.
		return nil, pooling.NewError(pooling.CodeStateConflict,
			"the organiser boards with the trip PIN, not a handover PIN — use the trip's own PIN check")
	}
	if err := s.checkPin(ctx, "trip_participant", m.ID, "handover", derefStr(m.Pin), strings.TrimSpace(pin), callerID); err != nil {
		return nil, err
	}
	// D-3's IN_TRIP edge, which this rail is the only place in the backend that can lawfully
	// drive: `pooling_service.go:23` defines the state as "the first participant's handover PIN
	// verified". Until now nothing wrote it, so every branch keyed on it was decoration — the
	// admin void's IN_TRIP branch (admin_pooling.go:941-961), the sweep leaving a riding pool
	// alone, the attention volumes (the exception SQL reads IN_TRIP at admin_pooling.go:185, :195
	// and :277 — `admin_overview.go` is a different package and holds no pooling logic at all),
	// and the rider's own "the ride is already under way" / "You are on board" copy. See rank 13.
	if err := s.markPoolInTrip(ctx, p, m.ID, callerID); err != nil {
		return nil, err
	}
	// Price the HANDOVER on the whole manifest, not on this one row. quoteRunOf derives
	// the run from its primary rider, and a single joiner carries none, so quoting
	// []participantRow{m} fails with "this pool has no primary rider recorded" and the
	// driver cannot complete a verified handover on any pool. Every other read rail in
	// this file loads the membership first (see the decline path's poolParticipants →
	// quoteRunOf), and the share shown here has to be the one the pool was confirmed at.
	members, err := s.poolParticipants(ctx, s.db, p.ID)
	if err != nil {
		return nil, err
	}
	q, err := quoteRunOf(p, members)
	if err != nil {
		return nil, err
	}
	v := m.view(poolViewer{userID: callerID, identified: true, paymentMethod: p.paymentMethod}, shareOf(q, m.RiderID))
	return &v, nil
}

// markPoolInTrip moves a CONFIRMED pool to IN_TRIP the first time a handover on it verifies.
// It runs inside poolTx like every other pooling mutation, and it is a no-op rather than an
// error when the pool is already past CONFIRMED, because the second, third and fourth
// commuter boarding the same run all verify handovers too — the edge happens once and the
// handovers happen many times.
//
// A database failure is returned, not swallowed. Losing this write leaves the pool in
// CONFIRMED, which is precisely the state an operator may void and the unwind sweep may
// dismantle, so "the handover succeeded" would be a lie about a money-bearing guard. The
// driver's retry is harmless: the PIN check is idempotent and the CAS below can only win once.
func (s *Service) markPoolInTrip(ctx context.Context, p *poolRow, participantID, actorID string) error {
	if p.State != "CONFIRMED" {
		return nil
	}
	return s.poolTx(ctx, p.ID, func(tx pgx.Tx) error {
		moved, err := casPoolInTrip(ctx, tx, p.ID)
		if err != nil || !moved {
			return err
		}
		// The caller's row is updated so a view built after this call cannot re-serve the
		// pre-handover state from the same load.
		p.State = "IN_TRIP"
		if err := s.recordEventTx(ctx, tx, p.TripID, "pool.state_in_trip", actorID, "", "",
			map[string]any{"pool_id": p.ID, "participant_id": participantID}); err != nil {
			return fmt.Errorf("transport: pooling: event for in-trip edge on %s: %w", p.ID, err)
		}
		return poolAudit(ctx, tx, actorID, "pool.in_trip", p.ID,
			map[string]any{"state": "CONFIRMED"},
			map[string]any{"state": "IN_TRIP", "first_handover": participantID},
			"first handover verified on this pool")
	})
}

// casPoolInTrip is the edge as one statement: the WHERE clause is the arbiter, so a concurrent
// close, void or another handover loses quietly instead of double-writing. It takes the
// package's auditExecer (service.go:682), which both *pgxpool.Pool and pgx.Tx satisfy, so the
// guard is testable without a server and runs inside the caller's transaction.
//
// Only CONFIRMED is offered: `trip_pools_locked_totals_ck` (20273000000000:95) refuses any
// non-OPEN row without the frozen totals, so an OPEN→IN_TRIP write would be SQLSTATE 23514
// where the state machine intends a refusal, and SETTLED/CANCELLED pools must never move back.
func casPoolInTrip(ctx context.Context, ex auditExecer, poolID string) (bool, error) {
	const cas = `
		UPDATE public.trip_pools
		   SET state='IN_TRIP', state_version = state_version + 1, updated_at = NOW()
		 WHERE id=$1 AND state='CONFIRMED'`
	tag, err := ex.Exec(ctx, cas, poolID)
	if err != nil {
		return false, fmt.Errorf("transport: pooling: IN_TRIP edge on %s: %w", poolID, err)
	}
	return tag.RowsAffected() == 1, nil
}
