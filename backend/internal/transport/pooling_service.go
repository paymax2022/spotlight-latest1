package transport

// Ride pooling — the service half of the pooling API surface (WP-C).
//
// This file owns everything the pure engine in internal/transport/pooling
// deliberately refuses to touch: Postgres, the clock, the pool state machine,
// seat admission, invites, the driver rail and the admin surface. Money is
// NEVER computed here: every kobo a rider sees comes back from
// pooling.Quote / pooling.PreviewQuote on integers this package read from the
// frozen pool row, so a mid-pool rate-card or vehicle edit cannot move a
// committed share (design D-11).
//
// THE STATE MACHINE (design D-3, §3's CHECK)
//
//	OPEN      → seats are being filled. Joins are admitted while
//	            state='OPEN' AND seats_taken<seats_total AND the deadline has
//	            not passed.
//	CONFIRMED → the manifest is frozen: the last seat was decided
//	            (close_reason LAST_SEAT), A closed early (OWNER_CLOSED), or the
//	            expiry worker said so (EXPIRED). Locked totals are written on
//	            EVERY edge into this state — the CHECK
//	            trip_pools_locked_totals_ck requires them for any non-OPEN row.
//	IN_TRIP   → the first participant's handover PIN verified.
//	SETTLED   → WP-D's settlePoolMirror owns this edge; this file never writes it.
//	CANCELLED → the driver declined sharing, or an admin voided the pool.
//
// `REQUESTED` is NOT a pool state: it is a trip phase with no `trip_pools` row
// at all (a solo ride). Adding it to the enum would break the CHECK, so the
// "no pool yet" answer is a nil pool, not a sixth state.
//
// SEATS. `seats_taken` counts RESERVED active seats (PENDING + APPROVED), because
// the admission CAS is `WHERE state='OPEN' AND seats_taken <
// seats_total` executed by the JOIN — a pending request that did not hold a seat
// would let an unbounded queue form under a full pool, and the one-active-row-
// per-rider index only bounds that queue if the count IS the reservation count.
// The contract prose used to contradict this, describing Pool.seatsTaken as
// "APPROVED members only" while the SQL said otherwise; the description now
// states the reservation rule, the CAS and `trip_pools_seats_taken_ck`, so there
// is no divergence left to report — code and prose move together or the next
// reader has no tiebreaker. (Was WP-C, 2026-12-21; contract corrected 2026-12-25.)
//
// CONCURRENCY. One transaction per admission, ordered lock:
// pg_advisory_xact_lock(hashtext(poolID)) → conditional UPDATE with
// state_version as the compare-and-set value → 0 rows is NOT an error, it is the
// retryable answer POOL_FULL / POOL_STALE_VERSION. Idiom precedents:
// pin_attempts.go:46 (advisory xact lock), dispatch.go:164+ and
// event_transport.go:212-231 (0-row CAS as the answer). There is no Redis lock
// helper in this package and none was invented.
//
// MONEY. Two boundaries, because the settlement engine opens its own
// transaction and no single-tx promise survives contact with it (design §6 as
// corrected by WP-G D7): the seat commits first, then the commission rail runs
// through WP-B's reserveCommission / releaseCommission. A money failure
// COMPENSATES — the participant row is VOIDED and the seat returned, mirroring
// refundOnFailure (mobility_service.go:184-189) — and a compensation that itself
// fails leaves a trail: an ERROR log, a `pool.compensation_failed` row in trip_events
// for the pool's trip, and a same-named audit row in transport_audit_log — the last
// of which is dropped when there is no actor to name, because its admin_id is NOT
// NULL. It is NOT a Needs-attention predicate of its own, whatever this paragraph
// said before (see markPoolCompensationFailed below for which shapes are covered).
//
// ELIGIBILITY. `poolEligibility` (pool_eligibility.go, WP-B deliverable 3) is the
// ONLY place requiredKobo is derived. The brief predicted this symbol might not
// exist while WP-C worked and asked for driverCanCoverCashFee plus a seam
// comment; it landed, so the sites below call it directly and keep the seam
// comment naming the line the coordinator would have rewired.
//
// WHAT IS NEVER RETURNED: a participant PIN (compare only, via
// Service.checkPin), an invite cleartext after creation (only token_hash is
// stored), another member's rider id to an unprivileged viewer, a float in a
// money field, or an exact address in a discovery payload (brief §79).

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"spotlight/backend/internal/transport/pooling"
)

// ─── flags ────────────────────────────────────────────────────────────────────
//
// The route group is only mounted when FEATURE_RIDE_POOLING_ENABLED is on, so a
// flag-off environment answers 404 and no handler runs. These dials exist for
// the two places a route mount is not enough:
//
//   - EligibilityQuery.PoolingEnabled / CommissionHoldInput.PoolingEnabled must
//     be told the truth (WP-B fails the pool channel closed on false), and
//   - FEATURE_RIDE_POOLING_SHADOW decides enforce-vs-log for pool money gates.
//
// Package-level atomics, because Service and its constructor belong to WP-B and
// must not be edited to thread three bools through them; SetPoolSweepCadence in
// pool_settlement.go is the same in-package idiom and the same wiring site.

type poolingFlagSet struct{ enabled, shadow, discovery bool }

var poolingFlags atomic.Pointer[poolingFlagSet]

// SetPoolingFlags publishes the pooling feature flags for the transport package.
// RegisterFinance calls it before StartStuckSettlementReconciler and before
// mounting any pooling route.
func SetPoolingFlags(enabled, shadow, discovery bool) {
	poolingFlags.Store(&poolingFlagSet{enabled: enabled, shadow: shadow, discovery: discovery})
}

func poolFlags() poolingFlagSet {
	if f := poolingFlags.Load(); f != nil {
		return *f
	}
	return poolingFlagSet{}
}

// ─── seat classes (design D-17) ──────────────────────────────────────────────

// poolClassSeatsDefault is the server-side seat ceiling per trip service type.
// It mirrors the client's SERVICE_TYPES table
// (mobile-app/reactnative/src/features/mobility/constants/mobility.constants.ts:50-55:
// economy/comfort/premium 4, xl 6) — deliberately a SECOND table, not an import:
// D-17's whole point is that a client-declared number cannot bound a seat, so
// the Go side owns its own ceiling and TestPoolClassSeatsMatchClientTable pins
// the two together.
var poolClassSeatsDefault = map[string]int{
	"economy":      4,
	"comfort":      4,
	"premium":      4,
	"xl":           6,
	"ride_hailing": 4,
	"airport":      4,
}

// poolFallbackSeats is used for an unknown/absent service type. 4 is the value
// onboarding itself defaults to (onboarding.go:75-78 defaults capacity to 4), so
// an unmapped class cannot silently widen a pool.
const poolFallbackSeats = 4

// poolClassSeats returns the server-owned passenger-seat ceiling for a class.
func poolClassSeats(serviceType string) int {
	if n, ok := poolClassSeatsDefault[strings.ToLower(strings.TrimSpace(serviceType))]; ok {
		return n
	}
	return poolFallbackSeats
}

// resolvePoolSeats implements D-17's rule 2: seats_total =
// min(class_default, capacity_raw) when a vehicle row exists, else the class
// default with capacity_raw left NULL to record "no vehicle row". capacity_raw is
// stored verbatim alongside the resolved value so a future sign-off of the
// capacity meaning needs no data migration.
func resolvePoolSeats(classDefault, capacityRaw int, includesDriver bool) int {
	seats := classDefault
	if capacityRaw > 0 && capacityRaw < seats {
		seats = capacityRaw
	}
	// capacity_includes_driver defaults false: the app's classes count RIDER
	// seats, so a 5-seat sedan is a 4-passenger pool. When a deployment declares
	// the driver seat inclusive, one seat comes off.
	if includesDriver && seats > 1 {
		seats--
	}
	if seats < 1 {
		seats = 1
	}
	if seats > pooling.MaxJoiners+1 {
		seats = pooling.MaxJoiners + 1
	}
	return seats
}

// ─── stored rows ─────────────────────────────────────────────────────────────

const poolRowCols = `
		id, trip_id, driver_id::text, state, close_reason,
		seats_total::int, seats_taken::int, capacity_raw::int, capacity_includes_driver,
		fare_kobo, route_length_m::bigint, bonus_bps::bigint, commission_bps::bigint,
		commission_tier, reserved_kobo, gross_kobo, commission_locked_kobo, net_kobo,
		pickup_area, join_deadline_at, max_detour_m::bigint, max_detour_s::bigint,
		consented_at, driver_consented_at, confirmed_at, state_version`

type poolRow struct {
	ID          string
	TripID      string
	DriverID    *string // drivers.id — NOT a user id (trip_pools_driver_id_fkey)
	State       string
	CloseReason *string

	SeatsTotal             int
	SeatsTaken             int
	CapacityRaw            *int
	CapacityIncludesDriver bool

	FareKobo             int64
	RouteLengthM         int64
	BonusBps             int64
	CommissionBps        int64
	CommissionTier       *string
	ReservedKobo         int64
	GrossKobo            *int64
	CommissionLockedKobo *int64
	NetKobo              *int64

	PickupArea        *string
	JoinDeadlineAt    *time.Time
	MaxDetourM        int64
	MaxDetourS        int64
	ConsentedAt       *time.Time
	DriverConsentedAt *time.Time
	ConfirmedAt       *time.Time
	StateVersion      int64

	// paymentMethod is filled by the loaders from the trip row: the rail (D-16)
	// is a property of the RIDE's money, so it is read from trips, never trusted
	// from a body and never stored twice.
	paymentMethod string
}

func scanPoolRow(row pgx.Row) (*poolRow, error) {
	p := &poolRow{}
	if err := row.Scan(poolScanArgs(p)...); err != nil {
		return nil, err
	}
	return p, nil
}

// poolScanArgs is the scan target list for poolRowCols, in column order. Exposed
// as a function so a query that SELECTs the pool columns plus computed extras
// (nearby search adds ST_Distance) can append its own targets instead of
// re-listing twenty-six fields and drifting.
func poolScanArgs(p *poolRow) []any {
	return []any{
		&p.ID, &p.TripID, &p.DriverID, &p.State, &p.CloseReason,
		&p.SeatsTotal, &p.SeatsTaken, &p.CapacityRaw, &p.CapacityIncludesDriver,
		&p.FareKobo, &p.RouteLengthM, &p.BonusBps, &p.CommissionBps,
		&p.CommissionTier, &p.ReservedKobo, &p.GrossKobo, &p.CommissionLockedKobo, &p.NetKobo,
		&p.PickupArea, &p.JoinDeadlineAt, &p.MaxDetourM, &p.MaxDetourS,
		&p.ConsentedAt, &p.DriverConsentedAt, &p.ConfirmedAt, &p.StateVersion,
	}
}

// cashFunded is D-16's rail test: the driver's wallet owes the commission only
// when there is no escrow to carve it from.
func (p *poolRow) cashFunded() bool { return isCashPayment(p.paymentMethod) }

func (p *poolRow) setPaymentMethod(m string) { p.paymentMethod = m }

// joinable reports whether a new seat may be taken at all. The clock is read
// here, never in the engine (INTERFACES.md: "this package never reads a clock —
// you do").
func (p *poolRow) joinable(now time.Time) error {
	if p.State != "OPEN" {
		return pooling.NewError(pooling.CodeStateConflict, "this pool is %s and no longer taking riders", p.State)
	}
	if p.DriverConsentedAt == nil {
		return pooling.NewError(pooling.CodeStateConflict, "the driver has not agreed to share this ride yet")
	}
	if p.SeatsTaken >= p.SeatsTotal {
		return pooling.NewError(pooling.CodeFull, "every seat on this pool is reserved")
	}
	if p.JoinDeadlineAt != nil && !now.Before(*p.JoinDeadlineAt) {
		return pooling.NewError(pooling.CodeExpired, "this pool's join window closed at %s", p.JoinDeadlineAt.UTC().Format(time.RFC3339))
	}
	return nil
}

type participantRow struct {
	ID                string
	PoolID            string
	RiderID           string
	Role              pooling.Role
	State             pooling.MemberState
	PickupM           *int64
	DropoffM          *int64
	TravelledM        *int64
	InitialKobo       *int64
	ShareKobo         *int64
	BonusKobo         *int64
	DueKobo           *int64
	AuthorisedMaxKobo *int64
	Decision          *string
	DecidedBy         *string
	DecidedAt         *time.Time
	InviteID          *string
	Pin               *string
	PaidAt            *time.Time
	ReceiptRef        *string
	JoinedAt          time.Time
	LeftAt            *time.Time
	StateVersion      int64
	RequestIdemKey    *string
	DisplayName       *string
}

const participantCols = `
		m.id, m.pool_id, m.rider_id, m.role, m.state,
		m.pickup_m::bigint, m.dropoff_m::bigint, m.travelled_m::bigint,
		m.initial_kobo, m.share_kobo, m.bonus_kobo, m.due_kobo, m.authorised_max_kobo,
		m.decision, m.decided_by, m.decided_at, m.invite_id::text, m.pin,
		m.paid_at, m.receipt_ref, m.joined_at, m.left_at, m.state_version,
		m.request_idem_key,
		-- user_profiles (not public.profiles): the same display-name idiom as
		-- admin_modes.go:34 / bus.go:538, so a pooled rider and a parcel sender
		-- are named by one rule.
		COALESCE(NULLIF(up.full_name,''), up.display_name) AS display_name`

// participantFrom carries that name join. rider_id is an auth.users id, which is
// also user_profiles.id.
const participantFrom = ` FROM public.trip_pool_participants m
		JOIN public.trip_pools q ON q.id = m.pool_id
		LEFT JOIN user_profiles up ON up.id = m.rider_id`

// participantOrder is the engine's joiner order and therefore the
// largest-remainder tie-break (pool_settlement.go's loadPoolManifest uses the
// same key: decided_at, then joined_at, then id). Re-sorting it anywhere would
// move the odd kobo between commuters.
const participantOrder = `ORDER BY (m.decided_at IS NULL), m.decided_at, m.joined_at, m.id`

func scanParticipant(row pgx.Row) (participantRow, error) {
	var m participantRow
	err := row.Scan(&m.ID, &m.PoolID, &m.RiderID, &m.Role, &m.State,
		&m.PickupM, &m.DropoffM, &m.TravelledM,
		&m.InitialKobo, &m.ShareKobo, &m.BonusKobo, &m.DueKobo, &m.AuthorisedMaxKobo,
		&m.Decision, &m.DecidedBy, &m.DecidedAt, &m.InviteID, &m.Pin,
		&m.PaidAt, &m.ReceiptRef, &m.JoinedAt, &m.LeftAt, &m.StateVersion,
		&m.RequestIdemKey, &m.DisplayName)
	return m, err
}

func (m participantRow) stops() (pooling.JoinStops, bool) {
	if m.PickupM == nil || m.DropoffM == nil {
		return pooling.JoinStops{}, false
	}
	return pooling.JoinStops{RiderID: m.RiderID, PickupM: *m.PickupM, DropoffM: *m.DropoffM}, true
}

// ─── loaders ─────────────────────────────────────────────────────────────────

// loadPoolByID reads a pool plus its trip's payment rail. sql.ErrNoRows is
// mapped to POOL_NOT_FOUND (404) because every caller answers that way.
func (s *Service) loadPoolByID(ctx context.Context, ex poolExecutor, poolID string) (*poolRow, error) {
	if !isPoolID(poolID) {
		return nil, pooling.NewError(pooling.CodeNotFound, "no pool with that id")
	}
	q := fmt.Sprintf("SELECT %s FROM public.trip_pools WHERE id=$1", poolRowCols)
	p, err := scanPoolRow(ex.QueryRow(ctx, q, poolID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, pooling.NewError(pooling.CodeNotFound, "no pool with that id")
		}
		return nil, fmt.Errorf("transport: pooling: load pool %s: %w", poolID, err)
	}
	var pm string
	if err := ex.QueryRow(ctx, `SELECT payment_method FROM public.trips WHERE id=$1`, p.TripID).Scan(&pm); err != nil {
		return nil, fmt.Errorf("transport: pooling: payment rail of trip %s: %w", p.TripID, err)
	}
	p.setPaymentMethod(pm)
	return p, nil
}

func (s *Service) loadPoolByTrip(ctx context.Context, ex poolExecutor, tripID string) (*poolRow, error) {
	q := fmt.Sprintf("SELECT %s FROM public.trip_pools WHERE trip_id=$1", poolRowCols)
	p, err := scanPoolRow(ex.QueryRow(ctx, q, tripID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil // solo ride: no pool row, not a 404 on the pool
		}
		return nil, fmt.Errorf("transport: pooling: pool of trip %s: %w", tripID, err)
	}
	var pm string
	if err := ex.QueryRow(ctx, `SELECT payment_method FROM public.trips WHERE id=$1`, tripID).Scan(&pm); err != nil {
		return nil, fmt.Errorf("transport: pooling: payment rail of trip %s: %w", tripID, err)
	}
	p.setPaymentMethod(pm)
	return p, nil
}

// poolParticipants returns a pool's membership in manifest order.
func (s *Service) poolParticipants(ctx context.Context, ex poolExecutor, poolID string) ([]participantRow, error) {
	q := fmt.Sprintf(`SELECT %s%s WHERE m.pool_id=$1 %s`, participantCols, participantFrom, participantOrder)
	return scanParticipants(ex.Query(ctx, q, poolID))
}

// poolParticipantsForPools is the discovery/read fan-out variant: one query for
// N pools, grouped in the same manifest order, so a nearby list of 50 pools costs
// two round trips rather than a hundred.
func (s *Service) poolParticipantsForPools(ctx context.Context, poolIDs []string) (map[string][]participantRow, error) {
	out := make(map[string][]participantRow, len(poolIDs))
	if len(poolIDs) == 0 {
		return out, nil
	}
	q := fmt.Sprintf(`SELECT %s%s WHERE m.pool_id = ANY($1::uuid[]) %s`, participantCols, participantFrom, participantOrder)
	rows, err := s.db.Query(ctx, q, poolIDs)
	if err != nil {
		return nil, fmt.Errorf("transport: pooling: participants of %d pools: %w", len(poolIDs), err)
	}
	list, err := scanParticipants(rows, err)
	if err != nil {
		return nil, err
	}
	for _, m := range list {
		out[m.PoolID] = append(out[m.PoolID], m)
	}
	return out, nil
}

func scanParticipants(rows pgx.Rows, err error) ([]participantRow, error) {
	if err != nil {
		return nil, fmt.Errorf("transport: pooling: list participants: %w", err)
	}
	defer rows.Close()
	var out []participantRow
	for rows.Next() {
		m, err := scanParticipant(rows)
		if err != nil {
			return nil, fmt.Errorf("transport: pooling: scan participant: %w", err)
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("transport: pooling: participants: %w", err)
	}
	return out, nil
}

// driverUserOf resolves drivers.id → drivers.user_id. Every ledger account,
// every eligibility question and every settlement leg is keyed by the USER,
// while trips.driver_id and trip_pools.driver_id are the driver ROW id.
func (s *Service) driverUserOf(ctx context.Context, ex poolExecutor, driverRowID string) (string, error) {
	var uid string
	if err := ex.QueryRow(ctx, `SELECT user_id FROM public.drivers WHERE id=$1`, driverRowID).Scan(&uid); err != nil {
		return "", fmt.Errorf("transport: pooling: driver user of %s: %w", driverRowID, err)
	}
	return uid, nil
}

// ─── route projection (the engine takes metres, never coordinates) ──────────

// poolTrip is the frozen input a pool is opened from. Field set is exactly what
// the pooling engine and the D-17 seat rule need; nothing here is client-writable.
type poolTrip struct {
	ID            string
	RiderID       string
	DriverID      *string // drivers.id
	Phase         TripPhase
	ServiceType   string
	PaymentMethod string
	FareKobo      int64
	FareEstimate  *int64
	FinalFare     *int64
	DistanceM     *int64
	DurationS     *int64
	PickupLat     *float64
	PickupLng     *float64
	DestLat       *float64
	DestLng       *float64
	RoutePolyline *string
}

// poolTripFareKobo is F: what the rider is actually escrowed/charged for the
// ride, which is the number the split divides (D-2: the header fare, never a
// per-seat share).
func (t *poolTrip) poolTripFareKobo() int64 {
	for _, v := range []*int64{t.FinalFare, t.FareEstimate} {
		if v != nil && *v > 0 {
			return *v
		}
	}
	return t.FareKobo
}

func (s *Service) loadPoolTrip(ctx context.Context, tripID string) (*poolTrip, error) {
	var t poolTrip
	err := s.db.QueryRow(ctx, `
		SELECT id, rider_id, driver_id::text, phase, service_type, payment_method,
		       fare_kobo, fare_estimate_kobo, final_fare_kobo,
		       distance_m::bigint, duration_s::bigint,
		       pickup_lat, pickup_lng, dest_lat, dest_lng, route_polyline
		FROM public.trips WHERE id=$1`, tripID).Scan(
		&t.ID, &t.RiderID, &t.DriverID, &t.Phase, &t.ServiceType, &t.PaymentMethod,
		&t.FareKobo, &t.FareEstimate, &t.FinalFare,
		&t.DistanceM, &t.DurationS,
		&t.PickupLat, &t.PickupLng, &t.DestLat, &t.DestLng, &t.RoutePolyline)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, pooling.NewError(pooling.CodeNotFound, "no trip with that id")
	}
	if err != nil {
		return nil, fmt.Errorf("transport: pooling: load trip %s: %w", tripID, err)
	}
	return &t, nil
}

// poolRouteVertices returns the trip's directed path as ordered coordinates,
// pickup first. Preference:
//
//  1. trips.route_polyline — the route the fare was quoted on. Both shapes this
//     repo produces decode: the mock's "mock:lat,lng;lat,lng" list
//     (maps.go MockMaps.Route) and a Google-style encoded string.
//  2. the stored endpoints, which is what the quote degraded to when no route
//     came back.
//
// Two usable points are the minimum: with no directed line there is nothing to
// project a stop onto, and inventing one would charge a commuter for a route the
// server never computed.
func (s *Service) poolRouteVertices(t *poolTrip) ([]LatLng, bool) {
	if t.RoutePolyline != nil {
		if v := decodePoolPolyline(*t.RoutePolyline); len(v) >= 2 {
			return v, true
		}
	}
	if t.PickupLat != nil && t.PickupLng != nil && t.DestLat != nil && t.DestLng != nil {
		return []LatLng{{*t.PickupLat, *t.PickupLng}, {*t.DestLat, *t.DestLng}}, false
	}
	return nil, false
}

// decodePoolPolyline accepts this repo's mock shape and a Google encoded
// polyline. Unparseable input yields nil so the caller falls back to endpoints
// rather than routing against garbage.
func decodePoolPolyline(s string) []LatLng {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	if strings.HasPrefix(s, "mock:") {
		var out []LatLng
		for _, part := range strings.Split(strings.TrimPrefix(s, "mock:"), ";") {
			lat, lng, ok := cutPair(part)
			if !ok {
				return nil
			}
			out = append(out, LatLng{lat, lng})
		}
		return out
	}
	return decodeGooglePolyline(s)
}

func cutPair(s string) (lat, lng float64, ok bool) {
	a, b, found := strings.Cut(strings.TrimSpace(s), ",")
	if !found {
		return 0, 0, false
	}
	latF, err1 := strconv.ParseFloat(strings.TrimSpace(a), 64)
	lngF, err2 := strconv.ParseFloat(strings.TrimSpace(b), 64)
	if err1 != nil || err2 != nil {
		return 0, 0, false
	}
	return latF, lngF, true
}

// decodeGooglePolyline is the standard level-1 encoded-polyline reader
// (sign/offset 63). It exists because trips.route_polyline is written from the
// maps provider's response and a real adapter returns this format; a truncated or
// non-numeric string returns nil instead of a partial path.
func decodeGooglePolyline(enc string) []LatLng {
	const (
		inv = 1e-5
		sb  = 1 << 5
		bm  = 0b11111
	)
	var (
		out      []LatLng
		lat, lng int32
		idx      int
	)
	for idx < len(enc) {
		var shift int32
		var chunk int32
		for {
			if idx >= len(enc) {
				return nil
			}
			b := enc[idx]
			idx++
			chunk = int32(b&bm) << shift
			shift += sb
			if b&0x20 == 0 {
				break
			}
			if shift > 31 {
				return nil
			}
		}
		if chunk&1 != 0 {
			lat += ^(chunk >> 1)
		} else {
			lat += chunk >> 1
		}
		shift = 0
		chunk = 0
		for {
			if idx >= len(enc) {
				return nil
			}
			b := enc[idx]
			idx++
			chunk = int32(b&bm) << shift
			shift += sb
			if b&0x20 == 0 {
				break
			}
			if shift > 31 {
				return nil
			}
		}
		if chunk&1 != 0 {
			lng += ^(chunk >> 1)
		} else {
			lng += chunk >> 1
		}
		out = append(out, LatLng{float64(lat) * inv, float64(lng) * inv})
	}
	return out
}

// projectedLeg is one commuter's place on the directed route, in the only units
// the engine accepts. Offsets and detour seconds are computed here because
// INTERFACES.md is explicit that geometry and the clock belong to the caller.
type projectedLeg struct {
	Stops        pooling.JoinStops
	RouteLengthM int64
	HasRoute     bool
}

// projectLeg walks the candidate's two points onto the route and returns
// (pickup_m, dropoff_m) as metres from the trip's ORIGIN along a path normalised
// to routeLengthM, plus each stop's perpendicular offset and the driving time
// added by leaving and rejoining the line.
//
// Normalisation matters: route_polyline is the geometry while
// trips.distance_m is the billed length, and they differ by the provider's road
// factor. Distances are scaled onto the billed length so a commuter dropped at
// the trip's destination lands exactly on routeLengthM, which is what makes
// ValidateLeg's "dropoff <= route length" mean the same thing as the fare.
//
// Detour seconds use the trip's own observed speed (distance_m / duration_s) and
// fall back to the platform's ~30 km/h assumption (NewMockMaps's AvgSpeedMPS),
// so a detour budget is measured in the same units the ETA was quoted in. The
// factor of two is the round trip off-route; it is a deliberate upper bound:
// under-counting a detour is the failure mode that leaves a rider in the car an
// hour longer than the pool promised.
func projectLeg(vertices []LatLng, routeLengthM int64, pickup, dropoff LatLng, speedMPS float64) (projectedLeg, error) {
	if routeLengthM < 1 {
		return projectedLeg{}, pooling.NewError(pooling.CodeRouteInfeasible, "this pool has no usable route length")
	}
	if len(vertices) < 2 {
		return projectedLeg{}, pooling.NewError(pooling.CodeRouteInfeasible, "this pool's route is not recorded server-side")
	}
	if speedMPS <= 0 {
		speedMPS = defaultPoolSpeedMPS
	}
	raw := make([]float64, len(vertices)-1)
	var total float64
	for i := 1; i < len(vertices); i++ {
		raw[i-1] = haversineM(vertices[i-1], vertices[i])
		total += raw[i-1]
	}
	if total <= 0 {
		return projectedLeg{}, pooling.NewError(pooling.CodeRouteInfeasible, "this pool's route collapses to a point")
	}
	scale := float64(routeLengthM) / total

	along, offset, ok := projectOntoPath(vertices, raw, pickup)
	if !ok {
		return projectedLeg{}, pooling.NewError(pooling.CodeRouteInfeasible, "pickup could not be projected onto this route")
	}
	pickupM := clampInt64(int64(math.Round(along*scale)), 0, routeLengthM)
	pickupOffM := int64(math.Round(offset * scale))

	alongD, offsetD, ok := projectOntoPath(vertices, raw, dropoff)
	if !ok {
		return projectedLeg{}, pooling.NewError(pooling.CodeRouteInfeasible, "drop-off could not be projected onto this route")
	}
	dropoffM := clampInt64(int64(math.Round(alongD*scale)), 0, routeLengthM)
	dropoffOffM := int64(math.Round(offsetD * scale))

	leg := pooling.JoinStops{
		PickupM:        pickupM,
		DropoffM:       dropoffM,
		PickupOffsetM:  pickupOffM,
		DropoffOffsetM: dropoffOffM,
		PickupDetourS:  detourSeconds(pickupOffM, speedMPS),
		DropoffDetourS: detourSeconds(dropoffOffM, speedMPS),
	}
	return projectedLeg{Stops: leg, RouteLengthM: routeLengthM, HasRoute: true}, nil
}

// defaultPoolSpeedMPS is the platform's ~30 km/h urban assumption, the same
// number NewMockMaps ships with, so an ETA-less pool is not priced at walking
// pace.
const defaultPoolSpeedMPS = 8.33

// detourSeconds converts a perpendicular offset into added drive time, counting
// the round trip off the line. Integer kobo-style arithmetic: round once, never
// carry a float into a response.
func detourSeconds(offsetM int64, speedMPS float64) int64 {
	if offsetM <= 0 {
		return 0
	}
	return int64(math.Round(float64(offsetM) * 2 / speedMPS))
}

// projectOntoPath returns the along-path metre and perpendicular-metre
// coordinates of p on a polyline, choosing the nearest segment.
func projectOntoPath(vertices []LatLng, segLen []float64, p LatLng) (along, offset float64, ok bool) {
	best := math.Inf(1)
	for i := 1; i < len(vertices); i++ {
		a, b := vertices[i-1], vertices[i]
		al, off, inside := projectOntoSegment(a, b, p)
		// Points beyond either end still project (a rider picked up 200 m past the
		// polyline's end is real), but an extrapolated point must never beat a
		// genuine on-segment one, so it is ranked with a penalty that the RETURNED
		// offset does not carry: the detour budget is charged the true metres.
		score := off
		if !inside {
			score += extrapolationPenaltyM
		}
		if score < best {
			best = score
			offset = off
			along = segStart(segLen, i-1) + al
			ok = true
		}
	}
	return along, offset, ok
}

// extrapolationPenaltyM keeps an off-the-end projection from beating a genuine
// on-segment one in projectOntoPath's ranking.
const extrapolationPenaltyM = 1e6

func segStart(segLen []float64, i int) float64 {
	var acc float64
	for k := 0; k < i && k < len(segLen); k++ {
		acc += segLen[k]
	}
	return acc
}

// projectOntoSegment is a flat-earth projection over a short span (a route
// segment is kilometres at most, where the equirectangular approximation is good
// to well under a metre). `along` is the metres from a toward b inside the
// segment; `offset` is the perpendicular metres.
func projectOntoSegment(a, b, p LatLng) (along, offset float64, inside bool) {
	const mPerDegLat = 111320.0
	lonScale := mPerDegLat * math.Cos(((a.Lat+b.Lat)/2)*math.Pi/180)
	ax, ay := a.Lng*lonScale, a.Lat*mPerDegLat
	bx, by := b.Lng*lonScale, b.Lat*mPerDegLat
	px, py := p.Lng*lonScale, p.Lat*mPerDegLat
	dx, dy := bx-ax, by-ay
	ll := dx*dx + dy*dy
	if ll <= 0 {
		d := math.Hypot(px-ax, py-ay)
		return 0, d, false
	}
	t := ((px-ax)*dx + (py-ay)*dy) / ll
	if t < 0 {
		d := math.Hypot(px-ax, py-ay)
		return 0, d, false
	}
	if t > 1 {
		d := math.Hypot(px-bx, py-by)
		return math.Sqrt(ll), d, false
	}
	cx, cy := ax+t*dx, ay+t*dy
	return t * math.Sqrt(ll), math.Hypot(px-cx, py-cy), true
}

func clampInt64(v, lo, hi int64) int64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// poolLimits is the pool's detour budget in the engine's own shape.
func (p *poolRow) limits() pooling.DetourLimits {
	return pooling.DetourLimits{MaxOffsetM: p.MaxDetourM, MaxDetourS: p.MaxDetourS}
}

// manifestStops is the CUMULATIVE detour input every admission re-checks: the
// stops of every seat that could still be driven, i.e. PENDING and APPROVED rows
// only. A WITHDRAWN / DECLINED / VOIDED commuter's detour is not on the route any
// more, so leaving them in would refuse a join over a stop the driver will never
// make — and dropping PENDING rows would let a queue form that breaches the
// budget the moment it is approved.
func manifestStops(members []participantRow) []pooling.JoinStops {
	out := make([]pooling.JoinStops, 0, len(members))
	for _, m := range members {
		if m.Role != pooling.RoleJoiner {
			continue
		}
		if m.State != pooling.StatePending && m.State != pooling.StateApproved {
			continue
		}
		st, ok := m.stops()
		if !ok {
			continue
		}
		out = append(out, st)
	}
	return out
}

// ─── views ───────────────────────────────────────────────────────────────────

// PoolParticipantView is contracts PoolParticipant. There is deliberately no
// `pin` field: a commuter proves handover by supplying it and the server compares it
// (throttled by checkPin). A seat's owner receives its value as a sibling key of the
// participant object — `handoverPin` on the join answer and on
// GET /mobility/rides/{id}/pooling — never inside a roster, so the row another member
// or the driver is shown can no more carry a PIN than this one can.
type PoolParticipantView struct {
	ID                string              `json:"id"`
	RiderID           string              `json:"riderId,omitempty"`
	DisplayName       string              `json:"displayName,omitempty"`
	Initials          string              `json:"initials,omitempty"`
	Role              pooling.Role        `json:"role"`
	State             pooling.MemberState `json:"state"`
	Decision          *string             `json:"decision"`
	DecidedBy         *string             `json:"decidedBy"`
	DecidedAt         *time.Time          `json:"decidedAt"`
	PickupM           *int64              `json:"pickupM,omitempty"`
	DropoffM          *int64              `json:"dropoffM,omitempty"`
	TravelledM        *int64              `json:"travelledM,omitempty"`
	InitialKobo       *int64              `json:"initialKobo,omitempty"`
	ShareKobo         *int64              `json:"shareKobo,omitempty"`
	BonusKobo         *int64              `json:"bonusKobo,omitempty"`
	DueKobo           *int64              `json:"dueKobo,omitempty"`
	AuthorisedMaxKobo *int64              `json:"authorisedMaxKobo,omitempty"`
	PaymentMethod     string              `json:"paymentMethod,omitempty"`
	SettledAt         *time.Time          `json:"settledAt"`
	ReceiptRef        *string             `json:"receiptRef"`
	JoinedAt          time.Time           `json:"joinedAt"`
	LeftAt            *time.Time          `json:"leftAt"`
}

// PoolQuoteView is contracts PoolQuote: the deterministic projection of one
// manifest. `checksum` is the engine's own canonical digest, so a client can
// prove it rendered the table it was given.
type PoolQuoteView struct {
	BaseFareKobo      int64                 `json:"baseFareKobo"`
	RouteLengthM      int64                 `json:"routeLengthM"`
	GrossKobo         int64                 `json:"grossKobo"`
	CommissionBps     int64                 `json:"commissionBps"`
	CommissionTier    string                `json:"commissionTier,omitempty"`
	CommissionKobo    int64                 `json:"commissionKobo"`
	ReservedKobo      int64                 `json:"reservedKobo"`
	NetKobo           int64                 `json:"netKobo"`
	PrimaryDueKobo    int64                 `json:"primaryDueKobo"`
	JoinerDueKobo     []int64               `json:"joinerDueKobo"`
	SoloReferenceKobo int64                 `json:"soloReferenceKobo"`
	Checksum          string                `json:"checksum"`
	Contributing      int                   `json:"contributing"`
	Excluded          int                   `json:"excluded"`
	Participants      []PoolParticipantView `json:"participants"`
}

// PoolView is contracts Pool. `REQUESTED` never appears in State: a solo ride has
// no pool row, and the answer for that is a nil pool, not a sixth enum member.
type PoolView struct {
	ID                     string     `json:"id"`
	TripID                 string     `json:"tripId"`
	State                  string     `json:"state"`
	CloseReason            *string    `json:"closeReason"`
	SeatsTotal             int        `json:"seatsTotal"`
	SeatsTaken             int        `json:"seatsTaken"`
	CapacityRaw            *int       `json:"capacityRaw"`
	CapacityIncludesDriver bool       `json:"capacityIncludesDriver"`
	MaxSeatsOffered        int        `json:"maxSeatsOffered"`
	BonusBps               int64      `json:"bonusBps"`
	JoinDeadlineAt         *time.Time `json:"joinDeadlineAt"`
	MaxDetourM             int64      `json:"maxDetourM"`
	MaxDetourS             int64      `json:"maxDetourS"`
	// OriginArea is the pool's coarse pickup label ("Yaba"), never a coordinate and never an
	// exact address: the invariant above this file's header forbids the latter in a discovery
	// payload, and an invite recipient needs *something* to recognise the ride by. Discovery
	// candidates are projected by a different view, so this field only ever reaches a member,
	// the driver of record, the admin plane, or someone holding a valid invite token.
	// Destination is deliberately absent — no coarse label for it exists on trip_pools, and
	// inventing one from the trip's address would ship the exact drop-off to a stranger.
	OriginArea        string         `json:"originArea,omitempty"`
	ConsentedAt       *time.Time     `json:"consentedAt"`
	DriverConsentedAt *time.Time     `json:"driverConsentedAt"`
	ConfirmedAt       *time.Time     `json:"confirmedAt"`
	StateVersion      int64          `json:"stateVersion"`
	Quote             *PoolQuoteView `json:"quote,omitempty"`
}

type PoolInviteView struct {
	ID         string     `json:"id"`
	PoolID     string     `json:"poolId"`
	CreatedBy  string     `json:"createdBy"`
	Status     string     `json:"status"`
	ExpiresAt  time.Time  `json:"expiresAt"`
	AcceptedAt *time.Time `json:"acceptedAt"`
	Note       *string    `json:"note,omitempty"`
	URL        string     `json:"url,omitempty"` // one-time: only at creation
	CreatedAt  time.Time  `json:"createdAt"`
}

// poolView projects a stored row. The quote is attached by the callers that have
// one, because computing it needs the membership.
// areaLabel is the trimmed coarse pickup label, or "" when the pool has none — an empty
// string keeps the field out of the JSON (omitempty) rather than answering "" to a client
// that reads the absence as "no label".
func (p *poolRow) areaLabel() string {
	if p.PickupArea == nil {
		return ""
	}
	return strings.TrimSpace(*p.PickupArea)
}

func (p *poolRow) poolView(quote *PoolQuoteView) PoolView {
	seats := p.SeatsTotal - p.SeatsTaken
	if seats < 0 {
		seats = 0
	}
	return PoolView{
		ID: p.ID, TripID: p.TripID, State: p.State, CloseReason: p.CloseReason,
		SeatsTotal: p.SeatsTotal, SeatsTaken: p.SeatsTaken,
		CapacityRaw: p.CapacityRaw, CapacityIncludesDriver: p.CapacityIncludesDriver,
		MaxSeatsOffered: seats, BonusBps: p.BonusBps, JoinDeadlineAt: p.JoinDeadlineAt,
		MaxDetourM: p.MaxDetourM, MaxDetourS: p.MaxDetourS,
		ConsentedAt: p.ConsentedAt, DriverConsentedAt: p.DriverConsentedAt,
		OriginArea:  p.areaLabel(),
		ConfirmedAt: p.ConfirmedAt, StateVersion: p.StateVersion, Quote: quote,
	}
}

// poolViewer decides what one read may see. `identified` is the object-level
// authz answer for rider ids: the driver of record, A, and the admin plane get
// them; another commuter gets the manifest with identities stripped (brief §79).
type poolViewer struct {
	userID     string
	identified bool
	// fullNames is the privacy gate, and it is narrower than `identified`: a driver who
	// must match a rider id to a hand-off still sees only the DRV-09 form of the name.
	// Ops surfaces (admin detail, admin void, the support read of a pool's requests) set
	// it, because identifying a passenger is what a void, a dispute or a PIN lock needs.
	// Everyone else gets poolPublicName, and a caller always gets their own name back.
	// Before this field existed the legal name went to every plane and the clamp lived
	// only in the app (`poolingWire.ts:436-441`), which is a courtesy, not a boundary.
	fullNames     bool
	paymentMethod string
}

func (m participantRow) view(v poolViewer, sh *pooling.Share) PoolParticipantView {
	out := PoolParticipantView{
		ID: m.ID, Role: m.Role, State: m.State,
		Decision: m.Decision, DecidedBy: m.DecidedBy, DecidedAt: m.DecidedAt,
		PickupM: m.PickupM, DropoffM: m.DropoffM, TravelledM: m.TravelledM,
		InitialKobo: m.InitialKobo, ShareKobo: m.ShareKobo,
		BonusKobo: m.BonusKobo, DueKobo: m.DueKobo,
		AuthorisedMaxKobo: m.AuthorisedMaxKobo,
		SettledAt:         m.PaidAt, ReceiptRef: m.ReceiptRef,
		JoinedAt: m.JoinedAt, LeftAt: m.LeftAt,
		PaymentMethod: v.paymentMethod,
	}
	if m.DisplayName != nil {
		name := *m.DisplayName
		if !v.fullNames && m.RiderID != v.userID {
			name = poolPublicName(name)
		}
		out.DisplayName = name
		// From the projected name, not the raw row: initialsOf takes the first two
		// fields, so a three-word legal name would otherwise ship "CO" beside the
		// label "Chinedu W." and the app renders both (`poolingWire.ts:295-296`).
		out.Initials = initialsOf(name)
	}
	if v.identified || m.RiderID == v.userID {
		out.RiderID = m.RiderID
	}
	// An APPROVED row's money is the manifest's, recomputed — never the number the
	// row happened to store, which is a preview that may predate another decision.
	if sh != nil && sh.Contributes {
		out.TravelledM = &sh.TravelledM
		out.InitialKobo = &sh.InitialKobo
		out.ShareKobo = &sh.ShareKobo
		out.BonusKobo = &sh.BonusKobo
		out.DueKobo = &sh.DueKobo
	}
	return out
}

// poolPublicName is the server side of DRV-09: first word plus the last word's initial,
// "Chinedu Obi Wang" → "Chinedu W.". It must agree with `poolParticipantName` in
// `mobile-app/reactnative/src/features/mobility/utils/poolingWire.ts:437-440` on every non-empty
// name, because the app clamps whatever it is given and an idempotent rule is what makes that
// safe. One
// word is returned whole, and nothing is invented for an empty name — the app's "Passenger"
// fallback is a rendering choice, not a wire value.
func poolPublicName(name string) string {
	fields := strings.Fields(name)
	switch len(fields) {
	case 0:
		return ""
	case 1:
		return fields[0]
	}
	last := []rune(fields[len(fields)-1])
	return fields[0] + " " + string(last[0]) + "."
}

func initialsOf(name string) string {
	fields := strings.Fields(name)
	if len(fields) == 0 {
		return ""
	}
	var b strings.Builder
	for _, f := range fields[:min(2, len(fields))] {
		b.WriteRune(unicode.ToUpper([]rune(f)[0]))
	}
	return b.String()
}

// quoteInput projects the frozen pool row plus its membership onto the engine.
// Every joiner row is passed, whatever its state, in manifest order — the same
// set loadPoolManifest feeds pooling.Quote in pool_settlement.go, so the digest
// the rider's app renders and the one the settlement sweep prices are the same
// object. Non-APPROVED rows contribute zero (design D-11).
func (p *poolRow) quoteInput(members []participantRow) (pooling.QuoteInput, error) {
	in := pooling.QuoteInput{
		FareKobo:      p.FareKobo,
		RouteLengthM:  p.RouteLengthM,
		CommissionBps: p.CommissionBps,
		BonusBps:      p.BonusBps,
	}
	for _, m := range members {
		if m.Role == pooling.RolePrimary {
			if in.PrimaryRiderID != "" {
				return in, pooling.NewError(pooling.CodeStateConflict, "this pool has two primary riders recorded")
			}
			in.PrimaryRiderID = m.RiderID
			continue
		}
		st, ok := m.stops()
		leg := pooling.Leg{RiderID: m.RiderID, State: m.State}
		if ok {
			leg.PickupM, leg.DropoffM = st.PickupM, st.DropoffM
		}
		in.Joiners = append(in.Joiners, leg)
	}
	if in.PrimaryRiderID == "" {
		return in, pooling.NewError(pooling.CodeStateConflict, "this pool has no primary rider recorded")
	}
	return in, nil
}

// poolQuote is the single place this file turns a pool row into money. A stored
// manifest the engine refuses is a 409 with the engine's reason: an unpriceable
// pool must never render someone's fare.
func (s *Service) poolQuote(p *poolRow, members []participantRow) (*pooling.QuoteResult, *PoolQuoteView, error) {
	q, err := quoteRunOf(p, members)
	if err != nil {
		return nil, nil, err
	}
	return q, quoteViewOf(p, q, members, poolViewer{paymentMethod: p.paymentMethod}, nil), nil
}

// quoteViewOf renders an engine result. `candidate` is a not-yet-admitted commuter
// (preview only): the join screen needs their numbers before a row exists.
func quoteViewOf(p *poolRow, q *pooling.QuoteResult, members []participantRow, v poolViewer, candidate *pooling.Share) *PoolQuoteView {
	byRider := make(map[string]*pooling.Share, len(q.Participants))
	for i := range q.Participants {
		byRider[q.Participants[i].RiderID] = &q.Participants[i]
	}
	views := make([]PoolParticipantView, 0, len(members)+1)
	for _, m := range members {
		views = append(views, m.view(v, byRider[m.RiderID]))
	}
	if candidate != nil {
		views = append(views, PoolParticipantView{
			Role: pooling.RoleJoiner, State: pooling.StatePending,
			TravelledM: &candidate.TravelledM, InitialKobo: &candidate.InitialKobo,
			ShareKobo: &candidate.ShareKobo, BonusKobo: &candidate.BonusKobo,
			DueKobo: &candidate.DueKobo, PaymentMethod: v.paymentMethod,
			JoinedAt: time.Now().UTC(),
		})
	}
	tier := ""
	if p.CommissionTier != nil {
		tier = *p.CommissionTier
	}
	due := q.JoinerDueKobo
	if due == nil {
		due = []int64{}
	}
	return &PoolQuoteView{
		BaseFareKobo: q.FareKobo, RouteLengthM: q.RouteLengthM, GrossKobo: q.GrossKobo,
		CommissionBps: q.CommissionBps, CommissionTier: tier,
		CommissionKobo: q.CommissionKobo, ReservedKobo: p.ReservedKobo, NetKobo: q.NetKobo,
		PrimaryDueKobo: q.PrimaryDueKobo, JoinerDueKobo: due,
		SoloReferenceKobo: q.SoloReferenceKobo, Checksum: q.ManifestDigest(),
		Contributing: q.Contributing, Excluded: q.Excluded,
		Participants: views,
	}
}

// lockedTotals is the manifest frozen at the moment a pool stops being OPEN. The
// CHECK trip_pools_locked_totals_ck makes these mandatory on every non-OPEN row,
// so every edge out of OPEN writes them — including CANCELLED, which is why the
// driver-decline and admin-void paths price the pool before flipping state.
func lockedTotals(q *pooling.QuoteResult) (gross, commission, net int64) {
	return q.GrossKobo, q.CommissionKobo, q.NetKobo
}

// ─── reads ───────────────────────────────────────────────────────────────────

// GetPoolingForTrip serves GET /mobility/rides/{id}/pooling. Additive read: a
// solo ride answers pooling:null rather than 404, which is what lets an old
// client ignore the field entirely (brief §13).
//
// The second answer is the caller's OWN handover PIN, and nothing else: empty for
// a caller who is admitted to this read without holding a seat — the organiser A,
// whose handover runs on `trips.trip_pin` (mobility_service.go:549-551), and the
// driver, who verifies the PIN rather than reading it — and for a seat whose row
// carries none. This is deliberately the same rule solo already applies: whoever
// owns the credential can read it back, so a commuter who closes the app between
// joining and the kerb does not lose the ride. It is NOT a roster disclosure:
// every participant row in the quote goes through `participantRow.view`, which has
// no PIN field, so one commuter cannot obtain another's from here.
func (s *Service) GetPoolingForTrip(ctx context.Context, tripID, callerID string) (*PoolView, string, error) {
	var t poolTrip
	if err := s.db.QueryRow(ctx, `
		SELECT id, rider_id, driver_id::text, payment_method FROM public.trips WHERE id=$1`, tripID).
		Scan(&t.ID, &t.RiderID, &t.DriverID, &t.PaymentMethod); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, "", pooling.NewError(pooling.CodeNotFound, "no trip with that id")
		}
		return nil, "", fmt.Errorf("transport: pooling: trip %s: %w", tripID, err)
	}
	p, err := s.loadPoolByTrip(ctx, s.db, tripID)
	if err != nil {
		return nil, "", err
	}
	if p == nil {
		return nil, "", nil
	}
	members, err := s.poolParticipants(ctx, s.db, p.ID)
	if err != nil {
		return nil, "", err
	}
	isDriver, err := s.callerIsPoolDriver(ctx, p, callerID)
	if err != nil {
		return nil, "", err
	}
	v := poolViewer{userID: callerID, identified: isDriver || t.RiderID == callerID, paymentMethod: t.PaymentMethod}
	if !v.identified {
		if !containsRider(members, callerID) {
			return nil, "", pooling.NewError(pooling.CodeNotAuthorized, "you are not on this pool")
		}
		v.identified = false
	}
	_, q, err := s.poolQuote(p, members)
	if err != nil {
		return nil, "", err
	}
	view := p.poolView(q)
	// memberOf matches an ACTIVE seat only (PENDING or APPROVED), so a withdrawn,
	// declined or voided row stops yielding a PIN with the seat itself.
	handover := ""
	if mine, ok := memberOf(members, callerID); ok {
		handover = derefStr(mine.Pin)
	}
	return &view, handover, nil
}

func containsRider(members []participantRow, riderID string) bool {
	for _, m := range members {
		if m.RiderID == riderID && (m.State == pooling.StateApproved || m.State == pooling.StatePending) {
			return true
		}
	}
	return false
}

// memberOf returns the caller's own active row, if any.
func memberOf(members []participantRow, riderID string) (participantRow, bool) {
	for _, m := range members {
		if m.RiderID == riderID && (m.State == pooling.StateApproved || m.State == pooling.StatePending) {
			return m, true
		}
	}
	return participantRow{}, false
}

// callerHostsPool reports whether the caller's own ACTIVE seat on this pool is the primary one —
// that is, whether they are the person who opened the ride rather than a commuter who joined it.
//
// It asks about the CALLER's row instead of looking for any primary row on purpose. `containsRider`
// already answers "does this rider have a live seat here", and the role on that same row is the
// only fact that distinguishes host from passenger; scanning the roster for a `primary` row would
// report true for every caller whenever anyone is hosting, which is the opposite question. An
// inactive primary row (withdrawn, declined, voided) answers false, matching `memberOf`: a rider who
// no longer holds the seat has no screen to be mis-routed to.
func callerHostsPool(members []participantRow, callerID string) bool {
	mine, ok := memberOf(members, callerID)
	return ok && mine.Role == pooling.RolePrimary
}

// callerIsPoolDriver resolves trips.driver_id (a drivers.id) to the caller's
// drivers row, so a driver who was swapped out mid-pool stops seeing the pool as
// theirs and the driver who drove is the one the money settles to.
func (s *Service) callerIsPoolDriver(ctx context.Context, p *poolRow, callerID string) (bool, error) {
	if p.DriverID == nil || *p.DriverID == "" {
		return false, nil
	}
	var one int
	err := s.db.QueryRow(ctx, `SELECT 1 FROM public.drivers WHERE id=$1 AND user_id=$2`, *p.DriverID, callerID).Scan(&one)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("transport: pooling: driver match: %w", err)
	}
	return true, nil
}

// poolNearbySQL is the discovery query, kept as a package-level constant so a plan can be read
// against the exact text production runs. That reading has happened, but by hand: the EXPLAIN
// output quoted in design §3.1 came from a psql recipe over the seeded dev database, recorded in
// the evidence ledger, and no Go test in this repository runs this string (measured 2026-12-25:
// the only references to this constant are in this file). `state = 'OPEN'` must stay in this
// string: the GiST index trip_pools_open_geog_ix is PARTIAL on that
// predicate and the planner seq-scans without it (design §3.1).
//
// $1 lng, $2 lat, $3 limit, $4 radius metres.
const poolNearbySQL = `SELECT ` + poolRowCols + `,
			ST_Distance(q.geog, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography)::int AS distance_m
		FROM public.trip_pools q
		WHERE q.state = 'OPEN'
		  AND q.geog IS NOT NULL
		  AND q.driver_consented_at IS NOT NULL
		  AND (q.join_deadline_at IS NULL OR q.join_deadline_at > NOW())
		  AND q.seats_taken < q.seats_total
		  AND ST_DWithin(q.geog, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, $4::double precision)
		ORDER BY q.geog <-> ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, q.join_deadline_at
		LIMIT $3`

// activePoolCount caps the discovery fan-out so a mis-set radius cannot turn into
// thousands of per-pool participant reads.
const activePoolCount = 50

// ListNearbyPools is the ONLY place that spells the discovery SQL.
//
// `state='OPEN'` appears literally in the query text: the GiST index is partial
// (trip_pools_open_geog_ix … WHERE state='OPEN') and without the predicate the
// planner seq-scans the table. That plan was read, not assumed — design §3.1 records it
// against 2,000 seeded pools (`Bitmap Index Scan on trip_pools_open_geog_ix` with the
// predicate, `Seq Scan` without), and the evidence ledger keeps the recipe that produced
// it. What was never true is that a Go test proves it: the comment here used to name
// `TestListNearbyPoolsUsesOpenGeoIndex`, and no such test exists in this repository
// (grep the name and the only hit is this comment). So the predicate is defended by this
// sentence and by the shape of the constant, not by CI — one helper owns the text so no
// later caller can accidentally widen the predicate away, and if the index claim is ever
// wanted as a gate, the test has to be written, not cited.
func (s *Service) ListNearbyPools(ctx context.Context, callerID string, lat, lng float64, radiusM, limit int) ([]map[string]any, error) {
	fl := poolFlags()
	if !fl.enabled || !fl.discovery {
		return nil, pooling.NewError(pooling.CodeNotAuthorized, "pool discovery is not enabled")
	}
	if radiusM <= 0 {
		radiusM = 5000
	}
	if radiusM > 50000 {
		radiusM = 50000
	}
	if limit <= 0 {
		limit = 20
	}
	if limit > activePoolCount {
		limit = activePoolCount
	}
	if math.IsNaN(lat) || math.IsInf(lat, 0) || math.IsNaN(lng) || math.IsInf(lng, 0) {
		return nil, pooling.NewError(pooling.CodeNotFound, "a location is required")
	}
	if lat < -90 || lat > 90 || lng < -180 || lng > 180 {
		return nil, pooling.NewError(pooling.CodeNotFound, "a location is required")
	}
	rows, err := s.db.Query(ctx, poolNearbySQL, lng, lat, limit, radiusM)
	if err != nil {
		return nil, fmt.Errorf("transport: pooling: nearby search: %w", err)
	}
	type hit struct {
		p    *poolRow
		dist int
	}
	var hits []hit
	for rows.Next() {
		p := &poolRow{}
		var dist int
		if err := rows.Scan(append(poolScanArgs(p), &dist)...); err != nil {
			rows.Close()
			return nil, fmt.Errorf("transport: pooling: scan nearby pool: %w", err)
		}
		hits = append(hits, hit{p: p, dist: dist})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("transport: pooling: nearby search: %w", err)
	}
	if len(hits) == 0 {
		return []map[string]any{}, nil
	}
	ids := make([]string, 0, len(hits))
	tripIDs := make([]string, 0, len(hits))
	for _, h := range hits {
		ids = append(ids, h.p.ID)
		tripIDs = append(tripIDs, h.p.TripID)
	}
	byPool, err := s.poolParticipantsForPools(ctx, ids)
	if err != nil {
		return nil, err
	}
	rails, err := s.tripRails(ctx, tripIDs)
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(hits))
	for _, h := range hits {
		p := h.p
		p.setPaymentMethod(rails[p.TripID])
		members := byPool[p.ID]
		// A rider's own ride is not a discovery hit, and the rows are already in hand to say so.
		// `me.joined` is `containsRider`, which is true of the PRIMARY seat too, so before this
		// guard the feed listed the host their own booking among "rides already booked by someone
		// else" and sent them, on tap, to a commuter's screen: the handover PIN that screen is built
		// around is never issued to a primary row (`ShareRide` INSERTs it without a `pin`, and D-8
		// makes her trip PIN the handover), and its "Leave this ride" hits the refusal
		// `WithdrawFromPool` reserves for the organiser ("you opened this pool — close it instead of
		// withdrawing"). Skipping is the same shape as the unpriceable branch below — one row the
		// caller cannot act on must not sit in the list telling them it can be acted on. The ride
		// is not lost: `MyPoolSeats` returns it with role `primary`, and that is the read the app
		// routes a host from.
		if callerHostsPool(members, callerID) {
			continue
		}
		_, q, err := s.poolQuote(p, members)
		if err != nil {
			// A pool that cannot be priced is skipped, not fatal: one bad row must
			// not empty the whole feed.
			log.Printf("[transport] pooling: nearby pool %s unpriceable: %v", p.ID, err)
			continue
		}
		view := p.poolView(q)
		// brief §79: no addresses, no contacts, no other rider's identity. The
		// quote carries money, which is public per seat; identities are stripped.
		view.Quote.Participants = nil
		out = append(out, map[string]any{
			"pool":       view,
			"distanceM":  h.dist,
			"approxArea": p.PickupArea,
			"seatsLeft":  p.SeatsTotal - p.SeatsTaken,
			"me": map[string]any{
				"joined":   containsRider(members, callerID),
				"eligible": p.SeatsTaken < p.SeatsTotal,
			},
		})
	}
	return out, nil
}

func (s *Service) tripRails(ctx context.Context, tripIDs []string) (map[string]string, error) {
	out := make(map[string]string, len(tripIDs))
	if len(tripIDs) == 0 {
		return out, nil
	}
	rows, err := s.db.Query(ctx, `SELECT id, payment_method FROM public.trips WHERE id = ANY($1::uuid[])`, tripIDs)
	if err != nil {
		return nil, fmt.Errorf("transport: pooling: trip rails: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id, pm string
		if err := rows.Scan(&id, &pm); err != nil {
			return nil, fmt.Errorf("transport: pooling: scan trip rail: %w", err)
		}
		out[id] = pm
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("transport: pooling: trip rails: %w", err)
	}
	return out, nil
}

// mySeatsSQL is the "rides I hold a seat on" query. The CTE keeps the LIMIT on the
// PARTICIPANT rows, which is the set the rider thinks of as their seats; pulling the pool
// columns through `q.*` lets the outer SELECT reuse poolRowCols verbatim, so this read and
// every other pooling read stay projected by the same 26 fields.
//
// $1 rider id, $2 limit.
const mySeatsSQL = `WITH seats AS (
			SELECT m.id AS seat_id, m.role, m.state AS seat_state, m.joined_at AS seat_joined_at, q.*
			FROM public.trip_pool_participants m
			JOIN public.trip_pools q ON q.id = m.pool_id
			WHERE m.rider_id = $1
			  AND m.state IN ('PENDING','APPROVED')
			  AND q.state IN ('OPEN','CONFIRMED','IN_TRIP')
			ORDER BY m.joined_at DESC
			LIMIT $2
		)
		SELECT ` + poolRowCols + `, seat_id::text, role, seat_state, seat_joined_at
		FROM seats
		ORDER BY seat_joined_at DESC`

// MyPoolSeats answers GET /mobility/pools/mine: the rides the caller holds a live seat on.
//
// It exists because discovery cannot answer this question. poolNearbySQL is narrowed to
// OPEN pools with a free seat on purpose — that predicate is what makes the partial GiST
// index usable (design §3.1) — so the moment a host admits the last commuter the pool
// closes and the commuter's only server-side pointer to their own ride vanishes with it.
// Without this read a rider who joins, closes the app, and reopens it on the way to the
// kerb has no route back to their handover code, on any device. This walks
// trip_pool_participants_rider_ix (20273000000000_transport_trip_pooling.sql:177) instead
// and needs no coordinates.
//
// Only poolFeatureEnabled gates it, NOT the discovery dial: a deployment that stops showing
// strangers' rides must still let a commuter reach a seat they already hold. The answer is
// the pool view with no quote and no roster, so by the projection rule
// TestPoolingReadViewsExposeNoHandoverCredential pins, it can carry no PIN — a seat's code
// comes from GetPoolingForTrip, which scopes it to its owner.
func (s *Service) MyPoolSeats(ctx context.Context, callerID string, limit int) ([]map[string]any, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, err
	}
	if callerID == "" {
		return nil, pooling.NewError(pooling.CodeNotAuthorized, "a signed-in rider is required")
	}
	if limit <= 0 {
		limit = 10
	}
	if limit > activePoolCount {
		limit = activePoolCount
	}
	rows, err := s.db.Query(ctx, mySeatsSQL, callerID, limit)
	if err != nil {
		return nil, fmt.Errorf("transport: pooling: my seats: %w", err)
	}
	defer rows.Close()
	out := make([]map[string]any, 0, limit)
	for rows.Next() {
		p := &poolRow{}
		var seatID, role, seatState string
		var joinedAt time.Time
		if err := rows.Scan(append(poolScanArgs(p), &seatID, &role, &seatState, &joinedAt)...); err != nil {
			return nil, fmt.Errorf("transport: pooling: scan my seat: %w", err)
		}
		out = append(out, map[string]any{
			"pool": p.poolView(nil),
			"seat": map[string]any{
				"id":       seatID,
				"role":     role,
				"state":    seatState,
				"joinedAt": joinedAt,
			},
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("transport: pooling: my seats: %w", err)
	}
	return out, nil
}

// ─── mutation scaffolding ────────────────────────────────────────────────────

// poolFareFloorKobo repeats the live trips fare floor
// (20260616290000_transport.sql:27 `fare_kobo >= 150000`) so a pool is never opened
// on a fare the ride itself could not have been quoted at. Postgres still refuses
// the row; this turns that into the contract's 422 instead of a 500.
const poolFareFloorKobo int64 = 150000

// poolFeatureEnabled is the service-side half of the flag guard. The route group is
// not mounted at all when FEATURE_RIDE_POOLING_ENABLED is off (finance_routes.go),
// so arriving here means something wired a pooling route without the flag. Answer
// 403 rather than serve pooled money — WP-B's predicate does the same for
// ChannelPool, so the two halves agree.
func poolFeatureEnabled() error {
	if !poolFlags().enabled {
		return pooling.NewError(pooling.CodeNotAuthorized, "ride pooling is not enabled in this environment")
	}
	return nil
}

// poolTx runs one pool mutation as a single transaction that takes the pool's
// advisory lock BEFORE it reads anything: the seat CAS, the manifest write, the trip
// event and the audit row then commit together or not at all. This is the idiom at
// pin_attempts.go:46; `lockKey` is the pool id for every pool-scoped operation, and
// the trip id for consent (no pool row exists yet to lock on). A hashtext collision
// merges two pools into one queue, which is slower, never wrong.
func (s *Service) poolTx(ctx context.Context, lockKey string, fn func(tx pgx.Tx) error) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return fmt.Errorf("transport: pooling: begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, lockKey); err != nil {
		return fmt.Errorf("transport: pooling: advisory lock on %s: %w", lockKey, err)
	}
	if err := fn(tx); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("transport: pooling: commit: %w", err)
	}
	return nil
}

// poolAudit records one pooling mutation in transport_audit_log. Its admin_id is
// `UUID NOT NULL` with no foreign key (20260623000000_transport_mobility.sql:235-245,
// constraints verified live), so the actor must parse as a uuid — and one that does not is
// a hard error, not a skipped row, because `poolTx` commits on a nil callback error, which
// would move money with nothing to trace it back to (audit rank 8, A-6).
func poolAudit(ctx context.Context, ex auditExecer, actorID, action, entityID string, oldVal, newVal any, reason string) error {
	if _, err := uuid.Parse(actorID); err != nil {
		return fmt.Errorf("transport: pooling: audit %s: actor %q is not a uuid, so the mutation would commit unattributed: %w", action, actorID, err)
	}
	return writeAudit(ctx, ex, actorID, action, "trip_pool", entityID, oldVal, newVal, reason)
}

// classifyPoolParticipantErr maps a participants INSERT failure the way
// classifyBusTicketInsertErr (bus_lifecycle.go:137) maps a seat insert: only the
// named constraint is a retryable concurrency answer, and anything else stays an
// unexpected error instead of being dressed up as a conflict.
func classifyPoolParticipantErr(err error, poolID string) error {
	var pg *pgconn.PgError
	if !errors.As(err, &pg) || pg.Code != "23505" {
		return fmt.Errorf("transport: pooling: insert participant: %w", err)
	}
	switch pg.ConstraintName {
	case "trip_pool_participants_req_idem_ux":
		return pooling.NewError(pooling.CodeStateConflict, "that Idempotency-Key was already used on this pool")
	case "trip_pool_participants_one_active_ux":
		return pooling.NewError(pooling.CodeStateConflict, "you already hold a seat on this pool")
	case "trip_pool_participants_primary_ux":
		return pooling.NewError(pooling.CodeStateConflict, "this pool already has its primary rider")
	case "trip_pool_participants_leg_ck", "trip_pool_participants_positive_ck":
		return pooling.NewError(pooling.CodeRouteInfeasible, "this seat's stops or share are not valid for the pool's route")
	}
	return fmt.Errorf("transport: pooling: insert participant into %s: %w", poolID, err)
}

// quoteRun is the ONLY place this file calls the engine, so a refusal has one shape
// and the invariant tripwire cannot be skipped by a second call site.
func quoteRun(in pooling.QuoteInput) (*pooling.QuoteResult, error) {
	q, err := pooling.Quote(in)
	if err != nil {
		return nil, pooling.AsError(err)
	}
	if err := q.AssertInvariants(); err != nil {
		return nil, pooling.NewError(pooling.CodeStateConflict, "this pool's manifest failed the engine's invariants: %v", err)
	}
	return q, nil
}

// quoteRunOf prices a stored pool row plus its membership. Every caller that needs the
// manifest's numbers goes through here — reads, the driver rail, the money gate and the
// admin detail — so the digest a rider renders is the digest pool_settlement.go's
// loadPoolManifest prices (same frozen row, same participantOrder).
func quoteRunOf(p *poolRow, members []participantRow) (*pooling.QuoteResult, error) {
	in, err := p.quoteInput(members)
	if err != nil {
		return nil, err
	}
	return quoteRun(in)
}

// primaryOf finds the role=primary row. Every pool has exactly one
// (trip_pool_participants_primary_ux), so callers treat a miss as corruption.
func primaryOf(members []participantRow) (participantRow, bool) {
	for _, m := range members {
		if m.Role == pooling.RolePrimary {
			return m, true
		}
	}
	return participantRow{}, false
}

// poolLegs projects membership rows onto the engine's joiner list, preserving the
// stored manifest order (participantOrder). DECLINED / WITHDRAWN rows are passed too
// — Quote zeroes them, which is what keeps the digest stable across a decision.
func poolLegs(members []participantRow) []pooling.Leg {
	out := make([]pooling.Leg, 0, len(members))
	for _, m := range members {
		if m.Role == pooling.RolePrimary {
			continue
		}
		leg := pooling.Leg{RiderID: m.RiderID, State: m.State}
		if st, ok := m.stops(); ok {
			leg.PickupM, leg.DropoffM = st.PickupM, st.DropoffM
		}
		out = append(out, leg)
	}
	return out
}

// ─── frozen-input derivation (D-9, D-14, D-17) ───────────────────────────────

// poolVehicleCapacity reads the driver's declared seat count for D-17's
// `min(class_default, capacity_raw)`. It is read ONCE, at pool open, and the value
// is stored; a later vehicle edit cannot move a seat under a held reservation
// (D-17 rule 3). The pick is the driver's active vehicle, falling back to the most
// recently updated one, because `vehicles` has no "current vehicle" column and
// capacity itself is client-declared (onboarding.go:66-99 is its only writer) —
// which is exactly why it is a soft ceiling.
func (s *Service) poolVehicleCapacity(ctx context.Context, driverRowID *string) *int {
	if driverRowID == nil || *driverRowID == "" {
		return nil
	}
	var cap *int
	err := s.db.QueryRow(ctx, `
		SELECT capacity::int FROM public.vehicles
		WHERE driver_id=$1
		ORDER BY (status='active') DESC, updated_at DESC
		LIMIT 1`, *driverRowID).Scan(&cap)
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			log.Printf("transport: pooling: vehicle capacity for driver %s: %v", *driverRowID, err)
		}
		// No vehicle row is not a failure: capacity_raw stays NULL and the class
		// default is the ceiling, which is D-17 rule 2's documented branch.
		return nil
	}
	return cap
}

// poolCommissionSnapshot freezes the rate card for the driver whose wallet (or
// escrow) carries the commission. bps is derived from the SAME number WP-B's
// predicate uses — commissionForTier(tier).PlatformPct — because poolEligibility
// cross-checks the pool manifest's commission against platformFeeKobo and refuses
// the operation when they diverge. A pool with no assigned driver yet takes the
// default tier: accept-sharing re-snapshots from the real driver while the pool is
// still OPEN and nothing is committed.
func (s *Service) poolCommissionSnapshot(ctx context.Context, driverUserID string) (tier *string, bps int64, err error) {
	name := ""
	if driverUserID != "" {
		if err = s.db.QueryRow(ctx, `SELECT commission_tier FROM public.drivers WHERE user_id=$1`, driverUserID).Scan(&name); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, 0, pooling.NewError(pooling.CodeEligibilityUnknown, "the assigned driver could not be resolved, so the commission could not be verified")
			}
			return nil, 0, fmt.Errorf("transport: pooling: driver tier for %s: %w", driverUserID, err)
		}
	}
	c, err := s.commissionForTier(ctx, name)
	if err != nil {
		return nil, 0, err
	}
	bps = int64(math.Round(c.PlatformPct * 10000))
	if bps < 0 {
		bps = 0
	}
	if bps > 10000 {
		bps = 10000
	}
	if driverUserID == "" {
		// No tier to report yet: the pool prices at the default rate and the read
		// says so by omitting commissionTier, rather than claiming a tier nobody has.
		return nil, bps, nil
	}
	resolved := c.Tier
	return &resolved, bps, nil
}

// poolRouteLengthM is D: the length the split divides. trips.distance_m wins
// because that is the number the fare was quoted on; the polyline's own geodesic
// length is the fallback (a trip with no stored distance), and the great-circle
// endpoint distance the last resort. 0 means "no route to pool".
func (s *Service) poolRouteLengthM(t *poolTrip, vertices []LatLng) int64 {
	if t.DistanceM != nil && *t.DistanceM > 0 {
		return *t.DistanceM
	}
	var sum float64
	for i := 1; i < len(vertices); i++ {
		sum += haversineM(vertices[i-1], vertices[i])
	}
	if d := int64(math.Round(sum)); d > 0 {
		return d
	}
	if len(vertices) >= 2 {
		if d := int64(math.Round(haversineM(vertices[0], vertices[len(vertices)-1]))); d > 0 {
			return d
		}
	}
	return 0
}

// poolJoinETA is the engine's etaToAPickupSeconds for JoinWindowSeconds: the
// assigned driver's live position to A's pickup point. A missing position, missing
// pickup or a failed ETA reads as 0, which the engine turns into the full
// JoinWindowCapSeconds — the conservative answer, because the alternative is
// inventing a short window that closes a pool nobody could have joined in time.
// trips.duration_s is deliberately NOT used: it is the whole ride, and a pool whose
// window outlives the driver's approach fills with riders nobody can pick up.
func (s *Service) poolJoinETA(ctx context.Context, driverRowID *string, pickup *LatLng) int64 {
	if driverRowID == nil || pickup == nil || s.maps == nil {
		return 0
	}
	var lat, lng *float64
	if err := s.db.QueryRow(ctx, `SELECT current_lat, current_lng FROM public.drivers WHERE id=$1`, *driverRowID).Scan(&lat, &lng); err != nil {
		return 0
	}
	if lat == nil || lng == nil {
		return 0
	}
	eta, err := s.maps.ETA(ctx, LatLng{*lat, *lng}, *pickup)
	if err != nil || eta <= 0 {
		return 0
	}
	return int64(eta)
}

// poolJoinDeadline turns an ETA into the absolute end of the join window. The clock
// is read here, never in the engine (INTERFACES.md).
func poolJoinDeadline(etaSeconds int64) time.Time {
	return time.Now().UTC().Add(time.Duration(pooling.JoinWindowSeconds(etaSeconds)) * time.Second)
}

// poolPickup returns A's pickup point if the trip has one, for the geog column and
// the ETA.
func (t *poolTrip) poolPickup() *LatLng {
	if t.PickupLat == nil || t.PickupLng == nil {
		return nil
	}
	return &LatLng{*t.PickupLat, *t.PickupLng}
}

// ─── consent: POST /mobility/rides/{id}/pooling/consent ─────────────────────

// PoolConsentRequest is the decoded body. Nothing in it opens a pool on its own:
// fare, route, seats and rate are all read server-side.
type PoolConsentRequest struct {
	Consented       bool
	QuoteChecksum   string
	ExpectedVersion *int64
	IdempotencyKey  string
}

// PoolConsent is §64's move: A opts an EXISTING solo trip into sharing. It opens
// trip_pools with F, D, the bonus rate and the commission rule snapshotted, registers
// A as role=primary (the first seat), and never touches the trip — declining, or a
// driver who later declines sharing, leaves the solo booking exactly as it was.
func (s *Service) PoolConsent(ctx context.Context, tripID, callerID string, in PoolConsentRequest) (*PoolView, *PoolQuoteView, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, nil, err
	}
	t, err := s.loadPoolTrip(ctx, tripID)
	if err != nil {
		return nil, nil, err
	}
	if t.RiderID != callerID {
		return nil, nil, pooling.NewError(pooling.CodeNotAuthorized, "only the rider who booked this trip can consent to sharing it")
	}
	switch t.Phase {
	case PhaseCompleted, PhaseCancelled, PhaseNoShow:
		return nil, nil, pooling.NewError(pooling.CodeStateConflict, "this trip is %s, so there is no ride left to share", t.Phase)
	}
	// D-14: an external checkout has a frozen intent quote and adjustEscrow answers
	// 409 to a fare raise, so a paystack trip fails closed HERE rather than at the
	// first approval, which is where the rider would otherwise discover it.
	if isPaystackFunded(t.PaymentMethod) {
		return nil, nil, pooling.NewError(pooling.CodePaymentMethodUnsupported, "a trip funded at checkout has a frozen quote and cannot be pooled (D-14)")
	}
	fare := t.poolTripFareKobo()
	if fare < poolFareFloorKobo {
		return nil, nil, codedErr(http.StatusUnprocessableEntity, CodeFareBelowFloor, "this trip's fare is below the floor a pool can share")
	}

	if !in.Consented {
		// "false is a legitimate answer and must be recorded: it leaves the trip solo
		// and is never retried by the client" (contract, consent body).
		s.recordEvent(ctx, tripID, "pool.consent_declined", callerID, "", "", map[string]any{"payment_method": t.PaymentMethod})
		if err := poolAudit(ctx, s.db, callerID, "pool.consent_declined", "", nil,
			map[string]any{"trip_id": tripID, "consented": false}, "rider declined to share the ride"); err != nil {
			log.Printf("transport: pooling: audit consent decline %s: %v", tripID, err)
		}
		return nil, nil, nil
	}

	if existing, err := s.loadPoolByTrip(ctx, s.db, tripID); err != nil {
		return nil, nil, err
	} else if existing != nil {
		// Replay, not a second pool: the same Idempotency-Key on the primary row means
		// "give me the answer you already gave" (contract: consent is a money mutation).
		members, err := s.poolParticipants(ctx, s.db, existing.ID)
		if err != nil {
			return nil, nil, err
		}
		prim, ok := primaryOf(members)
		if ok && in.IdempotencyKey != "" && prim.RequestIdemKey != nil && *prim.RequestIdemKey == in.IdempotencyKey {
			q, view, err := s.poolQuote(existing, members)
			if err != nil {
				return nil, nil, err
			}
			pool := existing.poolView(view)
			_ = q
			return &pool, view, nil
		}
		return nil, nil, pooling.NewError(pooling.CodeStateConflict, "this trip is already shared; consent is not revisited").WithCurrentVersion(existing.StateVersion)
	}

	// D-17: the seat ceiling is derived once, from the server's class table and the
	// vehicle's DECLARED capacity, and both the raw and the resolved number are kept
	// so a later sign-off of what `capacity` means needs no data migration.
	classDefault := poolClassSeats(t.ServiceType)
	capacity := s.poolVehicleCapacity(ctx, t.DriverID)
	// capacity_includes_driver is false: the app's classes count RIDER seats (a
	// 5-seat sedan is a 4-passenger pool) and nothing in the schema declares
	// otherwise, so the conservative reading is stored and shown.
	seats := resolvePoolSeats(classDefault, derefInt(capacity), false)

	vertices, _ := s.poolRouteVertices(t)
	routeLen := s.poolRouteLengthM(t, vertices)
	if routeLen < 1 {
		return nil, nil, pooling.NewError(pooling.CodeRouteInfeasible, "this trip has no server-recorded route to pool against")
	}

	var driverUser string
	if t.DriverID != nil && *t.DriverID != "" {
		uid, err := s.driverUserOf(ctx, s.db, *t.DriverID)
		if err != nil {
			return nil, nil, err
		}
		driverUser = uid
	}
	tier, bps, err := s.poolCommissionSnapshot(ctx, driverUser)
	if err != nil {
		return nil, nil, err
	}
	limits := pooling.DefaultDetourLimits()

	// §11 item 5's window starts when the ride is actually approachable. With no
	// driver assigned yet there is no ETA to measure, so join_deadline_at is left
	// NULL and accept-sharing sets it — a pool must not expire while nobody has
	// agreed to make the detour.
	var deadline *time.Time
	if t.DriverID != nil {
		d := poolJoinDeadline(s.poolJoinETA(ctx, t.DriverID, t.poolPickup()))
		deadline = &d
	}

	// The checksum gate runs on the manifest the server is about to freeze (A alone,
	// so its digest is F/D/bps-dependent only). Brief §58: "If the server's
	// recomputed manifest no longer matches, consent is refused with
	// POOL_STALE_VERSION rather than charging a different number."
	if in.QuoteChecksum != "" {
		q, err := quoteRun(pooling.QuoteInput{
			FareKobo: fare, RouteLengthM: routeLen, CommissionBps: bps,
			BonusBps: pooling.BonusBps, PrimaryRiderID: t.RiderID,
		})
		if err != nil {
			return nil, nil, err
		}
		if got := q.ManifestDigest(); got != in.QuoteChecksum {
			return nil, nil, pooling.NewError(pooling.CodeStaleVersion, "the fare you were shown no longer matches this ride (expected %s, server priced %s)", in.QuoteChecksum, got)
		}
	}

	var poolID string
	err = s.poolTx(ctx, tripID, func(tx pgx.Tx) error {
		// Re-read under the lock: a concurrent consent on this trip may have committed
		// after the check above. trip_pools_trip_ux is the backstop.
		var taken bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM public.trip_pools WHERE trip_id=$1)`, tripID).Scan(&taken); err != nil {
			return fmt.Errorf("transport: pooling: probe pool for %s: %w", tripID, err)
		}
		if taken {
			return pooling.NewError(pooling.CodeStateConflict, "this trip is already shared")
		}
		if in.IdempotencyKey != "" {
			var clash string
			err := tx.QueryRow(ctx, `SELECT pool_id FROM public.trip_pool_participants WHERE request_idem_key=$1`, in.IdempotencyKey).Scan(&clash)
			if err == nil {
				return pooling.NewError(pooling.CodeStateConflict, "that Idempotency-Key already opened a pool")
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return fmt.Errorf("transport: pooling: probe idempotency key: %w", err)
			}
		}
		// geog is written by Go, not a trigger (migration header: the discovery index is
		// partial on state='OPEN', so a trigger would fight the state machine).
		const ins = `
			INSERT INTO public.trip_pools (
				trip_id, driver_id, state, seats_total, seats_taken,
				capacity_raw, capacity_includes_driver,
				fare_kobo, route_length_m, bonus_bps, commission_bps, commission_tier,
				geog, join_deadline_at, max_detour_m, max_detour_s,
				consented_at, state_version)
			VALUES (
				$1,$2,'OPEN',$3,1,$4,false,$5,$6,$7,$8,$9,
				CASE WHEN $10::double precision IS NULL OR $11::double precision IS NULL THEN NULL
				     ELSE ST_SetSRID(ST_MakePoint($11::double precision,$10::double precision),4326)::geography END,
				$12,$13::int,$14::int,NOW(),0)
			RETURNING id`
		err := tx.QueryRow(ctx, ins,
			tripID, t.DriverID, seats, capacity,
			fare, routeLen, pooling.BonusBps, bps, tier,
			t.PickupLat, t.PickupLng, deadline,
			limits.MaxOffsetM, limits.MaxDetourS).Scan(&poolID)
		if err != nil {
			var pg *pgconn.PgError
			if errors.As(err, &pg) && pg.Code == "23505" {
				return pooling.NewError(pooling.CodeStateConflict, "this trip is already shared")
			}
			return fmt.Errorf("transport: pooling: open pool for %s: %w", tripID, err)
		}
		// A's own row: role=primary, APPROVED at open (A never approves herself), due F
		// until a joiner changes the split. No PIN: A's handover is the trip PIN
		// (trips.trip_pin), which the existing solo verify-pin already checks (D-8).
		if _, err := tx.Exec(ctx, `
			INSERT INTO public.trip_pool_participants (
				pool_id, rider_id, role, state, initial_kobo, share_kobo, bonus_kobo, due_kobo,
				authorised_max_kobo, decision, decided_by, decided_at, joined_at, state_version, request_idem_key)
			VALUES ($1,$2,'primary','APPROVED',NULL,$3,0,$3,$3,'approved','rider',NOW(),NOW(),0,NULLIF($4,''))`,
			poolID, t.RiderID, fare, in.IdempotencyKey); err != nil {
			return classifyPoolParticipantErr(err, poolID)
		}
		meta := map[string]any{
			"pool_id": poolID, "fare_kobo": fare, "route_length_m": routeLen,
			"commission_bps": bps, "seats_total": seats, "capacity_raw": capacity,
		}
		if err := s.recordEventTx(ctx, tx, tripID, "pool.opened", callerID, "", "", meta); err != nil {
			return fmt.Errorf("transport: pooling: event pool.opened: %w", err)
		}
		return poolAudit(ctx, tx, callerID, "pool.open", poolID, nil, meta, "rider consented to share the ride")
	})
	if err != nil {
		return nil, nil, err
	}

	p, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, err
	}
	p.setPaymentMethod(t.PaymentMethod)
	members, err := s.poolParticipants(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, err
	}
	_, view, err := s.poolQuote(p, members)
	if err != nil {
		return nil, nil, err
	}
	pool := p.poolView(view)
	return &pool, view, nil
}

func derefInt(v *int) int {
	if v == nil {
		return 0
	}
	return *v
}

// ─── share text: POST /mobility/rides/{id}/pooling/share ────────────────────

// PoolShareText builds the privacy-safe summary a share link shows. The server owns
// this projection (brief §79): approximate area labels, a headcount, the ETA delta and
// nothing else — no address, no contact detail, no other rider's identity, no PIN,
// and no money that belongs to someone else.
//
// 403 POOL_CONSENT_REQUIRED when A has not consented: unlike decide, where the same
// code means "this recomputed fare needs fresh consent", here it means "there is no
// pool to talk about yet", which is what the contract's 403 line says.
func (s *Service) PoolShareText(ctx context.Context, tripID, callerID string) (map[string]any, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, err
	}
	p, err := s.loadPoolByTrip(ctx, s.db, tripID)
	if err != nil {
		return nil, err
	}
	if p == nil || p.ConsentedAt == nil {
		e := pooling.NewError(pooling.CodeConsentRequired, "the organiser has not agreed to share this ride yet")
		e.Status = http.StatusForbidden
		return nil, e
	}
	members, err := s.poolParticipants(ctx, s.db, p.ID)
	if err != nil {
		return nil, err
	}
	if _, ok := memberOf(members, callerID); !ok {
		return nil, pooling.NewError(pooling.CodeNotAuthorized, "only a rider on this pool can build its share text")
	}

	// Areas: the pool's own approximate pickup label plus any member area on file.
	// trip_pools.pickup_area is written by consent when a coarse label exists, never
	// from an exact address (see /tmp/ride/requests/WP-C-pickup-area.md).
	areas := make([]string, 0, 2)
	seen := map[string]bool{}
	if p.PickupArea != nil {
		if a := strings.TrimSpace(*p.PickupArea); a != "" && !seen[a] {
			seen[a] = true
			areas = append(areas, a)
		}
	}

	// The ETA delta is the engine's own cumulative detour for the live manifest, so a
	// share never promises a number the server did not compute.
	var etaDeltaS int64
	if stops := manifestStops(members); len(stops) > 0 {
		if a, err := pooling.AssessRoute(p.RouteLengthM, p.limits(), stops); err == nil {
			etaDeltaS = a.TotalDetourS
		}
	}
	headcount := 0
	for _, m := range members {
		if m.State == pooling.StateApproved || m.State == pooling.StatePending {
			headcount++
		}
	}

	where := "along your route"
	if len(areas) > 0 {
		where = "near " + strings.Join(areas, " / ")
	}
	text := fmt.Sprintf("Pooling a Spotlight ride %s — %d of %d seats filled, about %s added to the drive.",
		where, min(headcount, p.SeatsTotal), p.SeatsTotal, formatInterval(time.Duration(etaDeltaS)*time.Second))

	return map[string]any{
		"text":      text,
		"areas":     areas,
		"headcount": headcount,
		"etaDeltaS": etaDeltaS,
	}, nil
}

// ─── invites ─────────────────────────────────────────────────────────────────

// poolInviteTokenBytes is 32 bytes of crypto/rand, base64url without padding: the
// stays_staff_invite token shape (D-10) so a leaked row list cannot be enumerated and
// the DB only ever holds the SHA-256.
const poolInviteTokenBytes = 32

// newPoolInviteToken returns the cleartext (which exists only in this response) and
// the hash that is stored.
func newPoolInviteToken() (token, hash string, err error) {
	buf := make([]byte, poolInviteTokenBytes)
	if _, err = rand.Read(buf); err != nil {
		return "", "", fmt.Errorf("transport: pooling: invite token entropy: %w", err)
	}
	token = base64.RawURLEncoding.EncodeToString(buf)
	sum := sha256.Sum256([]byte(token))
	return token, fmt.Sprintf("%x", sum), nil
}

// poolInviteBaseURL is the deep link the invitees open. Wiring sets it from
// WEB_APP_BASE_URL (finance_routes.go); the path below is the client route the brief
// assumes and is filed for WP-E to confirm — see
// /tmp/ride/requests/WP-C-invite-link-route.md.
var poolInviteBase atomic.Pointer[string]

func SetPoolInviteBaseURL(base string) {
	v := strings.TrimRight(strings.TrimSpace(base), "/")
	poolInviteBase.Store(&v)
}

func poolInviteURL(token string) string {
	base := "https://www.spotlightng.com"
	if p := poolInviteBase.Load(); p != nil && *p != "" {
		base = *p
	}
	return base + "/ride/pool/invite/" + token
}

const inviteCols = `
		id, pool_id, created_by, status, expires_at, accepted_at, created_at`

type inviteRow struct {
	ID         string
	PoolID     string
	CreatedBy  string
	Status     string
	ExpiresAt  time.Time
	AcceptedAt *time.Time
	CreatedAt  time.Time
}

func (r inviteRow) view(url string) PoolInviteView {
	return PoolInviteView{
		ID: r.ID, PoolID: r.PoolID, CreatedBy: r.CreatedBy, Status: r.Status,
		ExpiresAt: r.ExpiresAt.UTC(), AcceptedAt: utcPtr(r.AcceptedAt),
		URL: url, CreatedAt: r.CreatedAt.UTC(),
	}
}

func utcPtr(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	v := t.UTC()
	return &v
}

// CreatePoolInvite is A inviting one named commuter: revocable, expiring, bound to
// this pool. The token is returned once.
func (s *Service) CreatePoolInvite(ctx context.Context, poolID, callerID, note string, ttlSeconds int) (*PoolInviteView, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, err
	}
	p, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		return nil, err
	}
	members, err := s.poolParticipants(ctx, s.db, poolID)
	if err != nil {
		return nil, err
	}
	prim, ok := primaryOf(members)
	if !ok || prim.RiderID != callerID {
		return nil, pooling.NewError(pooling.CodeNotAuthorized, "only the organiser of a pool can invite someone to it")
	}
	if p.State != "OPEN" {
		return nil, pooling.NewError(pooling.CodeStateConflict, "this pool is %s and is not taking invitations", p.State)
	}
	if p.SeatsTaken >= p.SeatsTotal {
		return nil, pooling.NewError(pooling.CodeFull, "every seat on this pool is already reserved")
	}
	// ttl: the caller's wish, clamped to the pool's own remaining join window, so an
	// invite can never outlive the thing it grants access to.
	window := int64(900)
	if p.JoinDeadlineAt != nil {
		left := int64(time.Until(*p.JoinDeadlineAt).Round(time.Second).Seconds())
		if left < window {
			window = left
		}
	}
	if ttlSeconds > 0 && int64(ttlSeconds) < window {
		window = int64(ttlSeconds)
	}
	if window < 60 {
		return nil, pooling.NewError(pooling.CodeExpired, "this pool's join window is shorter than the minimum invitation life")
	}
	token, hash, err := newPoolInviteToken()
	if err != nil {
		return nil, err
	}
	var out inviteRow
	err = s.poolTx(ctx, poolID, func(tx pgx.Tx) error {
		// The pool may have filled or confirmed while this request was in flight; the
		// seat probe is re-run under the lock, and state_version is bumped so a
		// concurrent reader's expectedVersion notices.
		var state string
		var taken, total int
		if err := tx.QueryRow(ctx, `SELECT state, seats_taken::int, seats_total::int FROM public.trip_pools WHERE id=$1`, poolID).
			Scan(&state, &taken, &total); err != nil {
			return fmt.Errorf("transport: pooling: recheck pool %s: %w", poolID, err)
		}
		if state != "OPEN" {
			return pooling.NewError(pooling.CodeStateConflict, "this pool is %s and is not taking invitations", state)
		}
		if taken >= total {
			return pooling.NewError(pooling.CodeFull, "every seat on this pool is already reserved")
		}
		const ins = `
			INSERT INTO public.trip_pool_invites (pool_id, created_by, token_hash, status, expires_at)
			VALUES ($1,$2,$3,'PENDING', NOW() + make_interval(secs => $4::int))
			RETURNING ` + inviteCols
		err := tx.QueryRow(ctx, ins, poolID, callerID, hash, int(window)).Scan(
			&out.ID, &out.PoolID, &out.CreatedBy, &out.Status, &out.ExpiresAt, &out.AcceptedAt, &out.CreatedAt)
		if err != nil {
			var pg *pgconn.PgError
			if errors.As(err, &pg) && pg.Code == "23505" {
				return fmt.Errorf("transport: pooling: invite token hash collided: %w", err)
			}
			return fmt.Errorf("transport: pooling: create invite for %s: %w", poolID, err)
		}
		if _, err := tx.Exec(ctx, `UPDATE public.trip_pools SET state_version = state_version + 1, updated_at = NOW() WHERE id=$1`, poolID); err != nil {
			return fmt.Errorf("transport: pooling: bump pool version on invite: %w", err)
		}
		return poolAudit(ctx, tx, callerID, "pool.invite_create", poolID, nil,
			map[string]any{"invite_id": out.ID, "expires_at": out.ExpiresAt, "note_len": len(note)}, "invitation to a shared ride")
	})
	if err != nil {
		return nil, err
	}
	v := out.view(poolInviteURL(token))
	v.Note = nilIfEmpty(note)
	return &v, nil
}

func nilIfEmpty(s string) *string {
	if s = strings.TrimSpace(s); s == "" {
		return nil
	}
	return &s
}

// RevokePoolInvite flips PENDING → REVOKED and keeps the row (D-10: revocation is a
// status, not a delete).
func (s *Service) RevokePoolInvite(ctx context.Context, poolID, inviteID, callerID string) (*PoolInviteView, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, err
	}
	p, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		return nil, err
	}
	// A terminal pool's invitations are history: flipping an ACCEPTED row to REVOKED
	// would rewrite what actually happened, so the window to revoke closes with the pool
	// rather than with the seat count.
	if p.State == "SETTLED" || p.State == "CANCELLED" {
		return nil, pooling.NewError(pooling.CodeStateConflict, "this pool is %s, its invitations are part of the record now", p.State)
	}
	members, err := s.poolParticipants(ctx, s.db, poolID)
	if err != nil {
		return nil, err
	}
	prim, ok := primaryOf(members)
	if !ok || prim.RiderID != callerID {
		return nil, pooling.NewError(pooling.CodeNotAuthorized, "only the organiser of a pool can revoke its invitations")
	}
	var out inviteRow
	err = s.poolTx(ctx, poolID, func(tx pgx.Tx) error {
		var current string
		err := tx.QueryRow(ctx, `SELECT status FROM public.trip_pool_invites WHERE id=$1 AND pool_id=$2`, inviteID, poolID).Scan(&current)
		if errors.Is(err, pgx.ErrNoRows) {
			return pooling.NewError(pooling.CodeNotFound, "no such invitation on this pool")
		}
		if err != nil {
			return fmt.Errorf("transport: pooling: load invite %s: %w", inviteID, err)
		}
		if current != "PENDING" {
			return pooling.NewError(pooling.CodeStateConflict, "that invitation is %s and cannot be revoked here", current)
		}
		// The status guard is in the WHERE clause, so a concurrent revoke loses here
		// instead of overwriting an ACCEPTED row (0 rows is the answer, not an error).
		const upd = `
			UPDATE public.trip_pool_invites SET status='REVOKED'
			 WHERE id=$1 AND pool_id=$2 AND status='PENDING'
			 RETURNING ` + inviteCols
		err = tx.QueryRow(ctx, upd, inviteID, poolID).Scan(
			&out.ID, &out.PoolID, &out.CreatedBy, &out.Status, &out.ExpiresAt, &out.AcceptedAt, &out.CreatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return pooling.NewError(pooling.CodeStateConflict, "that invitation was already handled")
		}
		if err != nil {
			return fmt.Errorf("transport: pooling: revoke invite %s: %w", inviteID, err)
		}
		if _, err := tx.Exec(ctx, `UPDATE public.trip_pools SET state_version = state_version + 1, updated_at = NOW() WHERE id=$1`, poolID); err != nil {
			return fmt.Errorf("transport: pooling: bump pool version on revoke: %w", err)
		}
		return poolAudit(ctx, tx, callerID, "pool.invite_revoke", poolID, map[string]any{"status": "PENDING"},
			map[string]any{"status": "REVOKED", "invite_id": inviteID}, "invitation withdrawn")
	})
	if err != nil {
		return nil, err
	}
	v := out.view("")
	return &v, nil
}

// ResolvePoolInvite turns a cleartext token into the pool preview. The token IS the
// authorisation, so an account that is not the invitee still only sees the preview
// (no riderId, no PIN); an invalid, expired or revoked token answers
// POOL_INVITE_INVALID rather than 404 so the screen can explain itself.
func (s *Service) ResolvePoolInvite(ctx context.Context, token, callerID string) (*PoolView, *PoolInviteView, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, nil, err
	}
	token = strings.TrimSpace(token)
	if token == "" || len(token) > 512 {
		return nil, nil, pooling.NewError(pooling.CodeInviteInvalid, "that invitation link is not valid")
	}
	sum := sha256.Sum256([]byte(token))
	var out inviteRow
	err := s.db.QueryRow(ctx, `SELECT `+inviteCols+` FROM public.trip_pool_invites WHERE token_hash=$1`, fmt.Sprintf("%x", sum)).
		Scan(&out.ID, &out.PoolID, &out.CreatedBy, &out.Status, &out.ExpiresAt, &out.AcceptedAt, &out.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, pooling.NewError(pooling.CodeInviteInvalid, "that invitation is not recognised")
	}
	if err != nil {
		return nil, nil, fmt.Errorf("transport: pooling: resolve invite: %w", err)
	}
	if out.Status != "PENDING" || !time.Now().Before(out.ExpiresAt) {
		if out.Status == "PENDING" {
			// Expire it lazily so the admin read and a second resolve agree.
			if _, err := s.db.Exec(ctx, `UPDATE public.trip_pool_invites SET status='EXPIRED' WHERE id=$1 AND status='PENDING' AND expires_at <= NOW()`, out.ID); err != nil {
				log.Printf("transport: pooling: lazy expire invite %s: %v", out.ID, err)
			}
		}
		return nil, nil, pooling.NewError(pooling.CodeInviteInvalid, "that invitation is %s", inviteWhy(out.Status, out.ExpiresAt))
	}
	p, err := s.loadPoolByID(ctx, s.db, out.PoolID)
	if err != nil {
		return nil, nil, err
	}
	members, err := s.poolParticipants(ctx, s.db, out.PoolID)
	if err != nil {
		return nil, nil, err
	}
	// The invitee sees the manifest, not the people: poolViewer.identified is false
	// unless they are already a member.
	v := poolViewer{userID: callerID, identified: containsRider(members, callerID), paymentMethod: p.paymentMethod}
	q, err := quoteRunOf(p, members)
	if err != nil {
		return nil, nil, err
	}
	view := quoteViewOf(p, q, members, v, nil)
	pool := p.poolView(view)
	inv := out.view("")
	return &pool, &inv, nil
}

func inviteWhy(status string, expires time.Time) string {
	switch status {
	case "REVOKED":
		return "withdrawn"
	case "ACCEPTED":
		return "already used"
	default:
		if !time.Now().Before(expires) {
			return "expired"
		}
		return strings.ToLower(status)
	}
}

// ─── preview and join ──────────────────────────────────────────────────────────────

// previewOf prices "this manifest + this candidate as if APPROVED" and trips the
// invariant wire. Preview, join and decide all go through one call site so the number a
// rider is shown, the number on their row and the number the hold is taken against
// cannot drift apart.
func previewOf(p *poolRow, members []participantRow, candidate pooling.Leg) (*pooling.QuoteResult, *pooling.Share, error) {
	in, err := p.quoteInput(members)
	if err != nil {
		return nil, nil, err
	}
	q, sh, err := pooling.PreviewQuote(in, candidate)
	if err != nil {
		return nil, nil, pooling.AsError(err)
	}
	if err := q.AssertInvariants(); err != nil {
		return nil, nil, pooling.NewError(pooling.CodeStateConflict, "this quote failed the engine's invariants: %v", err)
	}
	return q, sh, nil
}

// poolRouteCheck re-sums the detour of the LIVE manifest plus one candidate. D-6: the
// budget belongs to the POOL, so every admission is measured cumulatively — a
// per-join delta would walk four 400 m detours through a 500 m gate.
func poolRouteCheck(p *poolRow, members []participantRow, proj projectedLeg) error {
	if _, err := pooling.CheckJoin(p.RouteLengthM, p.limits(), manifestStops(members), proj.Stops); err != nil {
		return pooling.AsError(err)
	}
	return nil
}

// withoutCaller removes the caller's own live rows before re-pricing, so one commuter is
// never two legs in the same manifest.
func withoutCaller(members []participantRow, callerID string) []participantRow {
	out := make([]participantRow, 0, len(members))
	for _, m := range members {
		if m.RiderID == callerID && m.Role == pooling.RoleJoiner && m.holdsRoom() {
			continue
		}
		out = append(out, m)
	}
	return out
}

// holdsRoom is the seat-taking half of pooling.MemberState.Contributes: PENDING and
// APPROVED rows both still occupy the manifest (a DECLINED or WITHDRAWN row freed its
// seat, which is what lets the same account ask again).
func (m participantRow) holdsRoom() bool {
	return m.State == pooling.StatePending || m.State == pooling.StateApproved
}

// poolSpeedMPS is the trip's own observed pace — the only honest divisor for turning a
// detour in metres into the seconds the budget is written in. A trip with no recorded
// duration falls back to the platform's assumption instead of dividing by zero.
func poolSpeedMPS(t *poolTrip) float64 {
	if t.DistanceM != nil && t.DurationS != nil && *t.DistanceM > 0 && *t.DurationS > 0 {
		return float64(*t.DistanceM) / float64(*t.DurationS)
	}
	return defaultPoolSpeedMPS
}

// projectPoolCandidate turns two coordinates into a leg on THIS pool's frozen route:
// metres along route_length_m plus the off-route offsets the budget is spent from.
func (s *Service) projectPoolCandidate(ctx context.Context, p *poolRow, riderID string, pickup, dropoff LatLng) (projectedLeg, error) {
	t, err := s.loadPoolTrip(ctx, p.TripID)
	if err != nil {
		return projectedLeg{}, err
	}
	vertices, ok := s.poolRouteVertices(t)
	if !ok {
		return projectedLeg{}, pooling.NewError(pooling.CodeRouteInfeasible, "this pool's route is not recorded server-side")
	}
	leg, err := projectLeg(vertices, p.RouteLengthM, pickup, dropoff, poolSpeedMPS(t))
	if err != nil {
		return projectedLeg{}, err
	}
	leg.Stops.RiderID = riderID
	return leg, nil
}

// PoolPreview is GET /mobility/pools/{id}/preview and writes NOTHING: no seat, no
// participant row, no ledger hold. That is why the route is a GET and why this API has
// no POST …/quote (design §4, rewritten 2026-12-21).
func (s *Service) PoolPreview(ctx context.Context, poolID, callerID string, pickup, dropoff LatLng) (*PoolQuoteView, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, err
	}
	p, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		return nil, err
	}
	// The contract's 404 line is "not found or no longer OPEN".
	if p.State != "OPEN" {
		return nil, pooling.NewError(pooling.CodeNotFound, "this pool is %s and is no longer open for joining", p.State)
	}
	// A pool that cannot take a seat has no honest price to show. Full / past the
	// deadline answer with their canonical codes (409), which the contract's preview
	// block does not enumerate — reported as a status divergence.
	if err := p.joinable(time.Now()); err != nil {
		return nil, err
	}
	members, err := s.poolParticipants(ctx, s.db, poolID)
	if err != nil {
		return nil, err
	}
	proj, err := s.projectPoolCandidate(ctx, p, callerID, pickup, dropoff)
	if err != nil {
		return nil, err
	}
	live := withoutCaller(members, callerID)
	if err := poolRouteCheck(p, live, proj); err != nil {
		return nil, err
	}
	q, cand, err := previewOf(p, live, proj.Stops.Leg(pooling.StateApproved))
	if err != nil {
		return nil, err
	}
	// identified stays false: a previewer is not a member, so every OTHER rider is
	// rendered without an account id.
	return quoteViewOf(p, q, live, poolViewer{userID: callerID, paymentMethod: p.paymentMethod}, cand), nil
}

// PoolJoinRequest is POST /mobility/pools/{id}/join's body. The contract requires
// pickup, dest and expected_version; invite_token is optional, because an invite is an
// ALTERNATIVE admission path and never an extra permission (D-10).
type PoolJoinRequest struct {
	Pickup          LatLng
	Dest            LatLng
	ExpectedVersion *int64
	InviteToken     string
	IdempotencyKey  string
}

// errPoolReplayed unwinds the seat transaction after a duplicate Idempotency-Key:
// nothing was written and the caller re-reads the ORIGINAL result outside the tx. It
// never reaches the client.
var errPoolReplayed = errors.New("transport: pooling: request replayed")

// poolHold is what one admission changed about a pool's commission, kept so the caller
// can undo exactly that amount under exactly that key.
type poolHold struct {
	tripID       string
	driverUserID string
	seq          int64
	// deltaKobo is what trip_pools.reserved_kobo moves by in the caller's own UPDATE:
	// the journal's movement on the cash rail, the pledge's movement on the escrow rail.
	deltaKobo int64
	// held is the amount that actually LEFT the driver's wallet, so a later failure in
	// the same transaction has an exact, single-key undo.
	held int64
	// released is the amount paid back (nothing to undo; a failed release is marked).
	released int64
	// target is the commission the manifest now prices, for the audit trail.
	target int64
	// el is the predicate's answer whenever one was computed (reserve or verify path).
	// It IS the contract's PoolEligibility object — the same struct the feed and accept
	// rails return — so a client switches on one shape everywhere and this service never
	// hand-rolls a bool.
	el    CommissionEligibility
	elSet bool
}

// JoinPool takes the seat. Everything that can refuse does so inside ONE transaction,
// under `pg_advisory_xact_lock(hashtext(poolID))` (the pin_attempts.go:46 idiom):
//
//   - the replay probe on trip_pool_participants.request_idem_key, BEFORE any write;
//   - the seat CAS — one UPDATE whose WHERE clause carries every admission guard, so two
//     simultaneous joins cannot both win and 0 rows is the ANSWER (POOL_FULL /
//     POOL_STALE_VERSION / POOL_EXPIRED), never a 500 (dispatch.go:164+,
//     event_transport.go:212-231);
//   - the cumulative detour re-sum and the engine price;
//   - the commission hold (WP-B's rail) BEFORE the participant row exists;
//   - the row, the invite spend, the event and the audit.
//
// Money-first ordering is deliberate (WP-B-to-WP-C-eligibility-wiring.md §1): the ledger
// commits on its own connection, so a refusal here rolls the whole transaction back and
// leaves no seat to return and no row to void — the strongest form of the brief's "a
// money failure must COMPENSATE". The undo that remains necessary is the post-reserve
// failure (invite already spent, unique violation, a failed COMMIT), which releases the
// SAME (poolID, seq) delta; a release that itself fails writes pool.compensation_failed
// so the pool surfaces in admin Needs attention instead of stranding money against a
// seat nobody holds.
//
// The fourth answer is the seat's handover PIN, read back off the committed row. Without
// it the credential exists only inside trip_pool_participants: the join transaction
// generates it, the driver's verify-pin rail compares it, and nobody ever tells the
// commuter what to say at the kerb — while a solo rider gets exactly this value on every
// trip read (mobility_service.go:549-551). A replayed join yields the ORIGINAL row's PIN
// (poolJoinReplay), because a duplicate request must not mint a second credential or
// answer with a different one.
func (s *Service) JoinPool(ctx context.Context, poolID, callerID string, in PoolJoinRequest) (*PoolParticipantView, *PoolView, *PoolQuoteView, string, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, nil, nil, "", err
	}
	now := time.Now()
	p, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, nil, "", err
	}
	members, err := s.poolParticipants(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, nil, "", err
	}
	if _, ok := memberOf(members, callerID); ok {
		return nil, nil, nil, "", pooling.NewError(pooling.CodeStateConflict, "you already hold a seat on this pool")
	}
	if err := p.joinable(now); err != nil {
		return nil, nil, nil, "", err
	}
	inviteID, err := s.resolveJoinInvite(ctx, poolID, in.InviteToken, now)
	if err != nil {
		return nil, nil, nil, "", err
	}
	proj, err := s.projectPoolCandidate(ctx, p, callerID, in.Pickup, in.Dest)
	if err != nil {
		return nil, nil, nil, "", err
	}
	// Checked outside the lock as well, so the common refusal costs one round trip and
	// the authoritative re-check inside the transaction stays cheap.
	if err := poolRouteCheck(p, withoutCaller(members, callerID), proj); err != nil {
		return nil, nil, nil, "", err
	}

	var (
		participantID string
		hold          poolHold
	)
	applyErr := s.poolTx(ctx, poolID, func(tx pgx.Tx) error {
		// (1) replay BEFORE any write. The key sits on the participant row and its
		// unique index is GLOBAL, so a retry re-reads its own result instead of taking
		// a second seat — and never enters the ride-request replay path, which today
		// refunds a committed trip's escrow and 500s (mobility_service.go:214).
		if key := strings.TrimSpace(in.IdempotencyKey); key != "" {
			var prev string
			e := tx.QueryRow(ctx, `SELECT id FROM public.trip_pool_participants
					WHERE request_idem_key=$1 AND pool_id=$2`, key, poolID).Scan(&prev)
			if e == nil {
				participantID = prev
				return errPoolReplayed
			}
			if !errors.Is(e, pgx.ErrNoRows) {
				return fmt.Errorf("transport: pooling: join replay probe on %s: %w", poolID, e)
			}
		}

		// (2) the pool as it is NOW, inside the advisory lock.
		cur, e := s.loadPoolByID(ctx, tx, poolID)
		if e != nil {
			return e
		}
		live, e := s.poolParticipants(ctx, tx, poolID)
		if e != nil {
			return e
		}
		if _, ok := memberOf(live, callerID); ok {
			return pooling.NewError(pooling.CodeStateConflict, "you already hold a seat on this pool")
		}
		if e := cur.joinable(now); e != nil {
			return e
		}

		// (3) THE CAS. seats_taken, state_version and updated_at move in one statement
		// whose WHERE clause repeats every guard, so there is no read-then-write window.
		// RETURNING hands back the reserved_kobo/state_version PAIR the hold must be
		// priced against: a stale reserved read under a NEW seq is a double-hold.
		const cas = `
			UPDATE public.trip_pools
			   SET seats_taken = seats_taken + 1,
			       state_version = state_version + 1,
			       updated_at = NOW()
			 WHERE id=$1 AND state='OPEN' AND seats_taken < seats_total
			   AND ($2::bigint IS NULL OR state_version = $2)
			   AND (join_deadline_at IS NULL OR join_deadline_at > NOW())
			 RETURNING state_version, reserved_kobo`
		var seq, reserved int64
		e = tx.QueryRow(ctx, cas, poolID, in.ExpectedVersion).Scan(&seq, &reserved)
		if errors.Is(e, pgx.ErrNoRows) {
			return s.poolSeatRefusal(ctx, tx, poolID, in.ExpectedVersion, now)
		}
		if e != nil {
			return fmt.Errorf("transport: pooling: seat CAS on %s: %w", poolID, e)
		}
		cur.StateVersion, cur.ReservedKobo = seq, reserved

		// (4) the detour budget, re-summed against the membership as it stands now.
		others := withoutCaller(live, callerID)
		if e := poolRouteCheck(cur, others, proj); e != nil {
			return e
		}

		// (5) the engine prices this rider's prospective leg: `sh` is what they pay if A
		// approves, which is both their stored preview and their consent ceiling (D-8).
		_, sh, e := previewOf(cur, others, proj.Stops.Leg(pooling.StateApproved))
		if e != nil {
			return e
		}

		// (6) WP-B seam: swap for the unified pool eligibility predicate
		//     (/tmp/ride/briefs/WP-B.md deliverable 3). syncPoolReservation IS that
		//     predicate plus its rail (reserveCommission), priced against the manifest
		//     as it stands and reconciled to reserved_kobo read FROM THE LOCKED ROW.
		//     A PENDING row changes nobody's money — the contract's own decide text says
		//     a decline "contributes zero to S and moves no money", and WP-B's oracle
		//     pins "hold stays 50000 across pending and decline" — so the normal join is
		//     a zero-delta pass. The GATE still runs, which is what join's 402/422 lines
		//     are for: a driver whose tier or wallet cannot be read fails closed here
		//     rather than at the first approval.
		standing, e := quoteRunOf(cur, others)
		if e != nil {
			return e
		}
		hold, e = s.applyPoolReservation(ctx, cur, standing, seq)
		if e != nil {
			return e
		}
		if e := writePoolReservation(ctx, tx, poolID, hold); e != nil {
			return e
		}
		cur.ReservedKobo += hold.deltaKobo

		// (7) the row: PENDING (A decides, D-7), the preview's money, an authorisation
		// cap equal to what the rider was shown (D-8: a later re-price that would exceed
		// it refuses with POOL_CONSENT_REQUIRED), a per-participant handover PIN, and the
		// idempotency key.
		const ins = `
			INSERT INTO public.trip_pool_participants (
				pool_id, rider_id, role, state,
				pickup_m, dropoff_m, travelled_m,
				initial_kobo, share_kobo, bonus_kobo, due_kobo, authorised_max_kobo,
				invite_id, pin, joined_at, state_version, request_idem_key)
			VALUES ($1,$2,'joiner','PENDING',$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,NOW(),0,NULLIF($12,''))
			RETURNING id`
		e = tx.QueryRow(ctx, ins, poolID, callerID,
			proj.Stops.PickupM, proj.Stops.DropoffM, sh.TravelledM,
			sh.InitialKobo, sh.ShareKobo, sh.BonusKobo, sh.DueKobo,
			inviteID, generatePin(), strings.TrimSpace(in.IdempotencyKey)).Scan(&participantID)
		if e != nil {
			return classifyPoolParticipantErr(e, poolID)
		}

		// (8) the invite is spent by the same transaction that took the seat, guarded on
		// status='PENDING' so a double-tap loses here instead of re-admitting.
		if inviteID != nil {
			var used string
			e := tx.QueryRow(ctx, `
				UPDATE public.trip_pool_invites
				   SET status='ACCEPTED', accepted_at = NOW()
				 WHERE id=$1 AND pool_id=$2 AND status='PENDING'
				 RETURNING id`, *inviteID, poolID).Scan(&used)
			if errors.Is(e, pgx.ErrNoRows) {
				return pooling.NewError(pooling.CodeInviteInvalid, "that invitation was already used")
			}
			if e != nil {
				return fmt.Errorf("transport: pooling: spend invite on %s: %w", poolID, e)
			}
		}

		// (9) every transition leaves an event AND an audit row (s.recordModeEvent /
		// parcel_insurance_prepaid.go:355 precedent).
		if e := s.recordEventTx(ctx, tx, cur.TripID, "pool.join_requested", callerID, "", "",
			map[string]any{"pool_id": poolID, "participant_id": participantID, "due_kobo": sh.DueKobo,
				"seats_taken": cur.SeatsTaken + 1, "invited": inviteID != nil, "held_kobo": hold.deltaKobo}); e != nil {
			return fmt.Errorf("transport: pooling: event for join on %s: %w", poolID, e)
		}
		return poolAudit(ctx, tx, callerID, "pool.join", poolID,
			map[string]any{"seats_taken": cur.SeatsTaken, "reserved_kobo": reserved},
			map[string]any{"seats_taken": cur.SeatsTaken + 1, "participant_id": participantID,
				"due_kobo": sh.DueKobo, "held_kobo": hold.deltaKobo},
			"requested a seat on a shared ride")
	})

	if errors.Is(applyErr, errPoolReplayed) {
		return s.poolJoinReplay(ctx, poolID, callerID, participantID)
	}
	if applyErr != nil {
		s.undoPoolHold(ctx, poolID, hold, applyErr)
		return nil, nil, nil, "", applyErr
	}

	p2, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, nil, "", err
	}
	m2, err := s.poolParticipants(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, nil, "", err
	}
	q2, err := quoteRunOf(p2, m2)
	if err != nil {
		return nil, nil, nil, "", err
	}
	v := poolViewer{userID: callerID, paymentMethod: p2.paymentMethod}
	view := quoteViewOf(p2, q2, m2, v, nil)
	mine, ok := memberOf(m2, callerID)
	if !ok {
		return nil, nil, nil, "", fmt.Errorf("transport: pooling: join on %s committed but its row is gone", poolID)
	}
	out := mine.view(v, shareOf(q2, callerID))
	pool := p2.poolView(view)
	return &out, &pool, view, derefStr(mine.Pin), nil
}

// poolDriverUser resolves a pool's driver to the wallet account the rail moves money
// for. An empty id means no driver is snapshotted on the pool yet, which every money
// site must treat as a refusal rather than a zero.
func (s *Service) poolDriverUser(ctx context.Context, p *poolRow) (string, error) {
	if p.DriverID == nil || *p.DriverID == "" {
		return "", nil
	}
	return s.driverUserOf(ctx, s.db, *p.DriverID)
}

// reconcilePoolReservation reconciles trip_pools.reserved_kobo with the commission the
// manifest now prices and moves the difference through WP-B's rail. It is the ONLY
// place the pooling service touches driver money, so one function holds the whole rule:
// reserved_kobo == what this pool has funded (cash rail) or pledged (escrow rail), which
// is exactly what WP-D's capture cross-check compares the ledger against.
//
// Rail shapes (D-16, contracts decide/accept-sharing descriptions):
//
//   - wallet / escrow pool — the cut is withheld from the ESCROWED gross at settlement,
//     so no journal moves here and reserved_kobo is a PLEDGE that follows the manifest
//     up and down. Demanding a driver balance on this rail would double-collect.
//   - cash pool — the driver physically collects the fares, so a rise in the manifest's
//     commission must be funded first: max(0, commission − reserved) goes
//     wallet → AccountCommissionHold, and a fall comes back by reversal.
//
// Call it inside the caller's advisory-locked transaction with the reserved_kobo /
// state_version pair read from that same locked row (the seat CAS's RETURNING): a stale
// reserved read under a NEW seq is a double-hold, and a reused seq is a silent replay
// (/tmp/ride/requests/WP-B-to-WP-C-eligibility-wiring.md §1). The money itself cannot run
// inside this transaction — the ledger opens its own, and the settlement engine opens its
// own on a separate pool (wpG-drift.md item 2) — which is why a refusal rolls the caller's
// tx back and a post-money failure needs undoPoolHold.
//
// The target is explicit rather than always q.CommissionKobo: a pool that ceases to exist
// passes 0, so whatever it had funded comes back — no pooled ride will ever be settled to
// justify keeping it. applyPoolReservation is the everyday call.
func (s *Service) reconcilePoolReservation(ctx context.Context, p *poolRow, q *pooling.QuoteResult, target, seq int64) (poolHold, error) {
	out := poolHold{tripID: p.TripID, seq: seq, target: target}
	delta := target - p.ReservedKobo
	if delta == 0 {
		// Nothing moves, but the caller still answers with an eligibility object, so ask
		// the predicate rather than synthesising one here.
		out.el, out.elSet = s.poolEligibilityView(ctx, p, q)
		return out, nil
	}
	driverUser, err := s.poolDriverUser(ctx, p)
	if err != nil {
		return out, err
	}
	out.driverUserID = driverUser

	if delta < 0 {
		out.deltaKobo = delta
		out.el, out.elSet = s.poolEligibilityView(ctx, p, q)
		if !p.cashFunded() {
			return out, nil // the pledge shrinks; nothing was ever held, so nothing returns
		}
		// A release is a REVERSAL, not a negative journal: one key per (pool, seq), so a
		// retried undo cannot pay the driver back twice. A failure here means money is
		// still parked — mark it for admin Needs attention, never swallow it.
		if err := s.releaseCommission(ctx, p.TripID, p.ID, driverUser, -delta, seq); err != nil {
			s.markPoolCompensationFailed(ctx, p.ID, p.TripID, "commission_release", driverUser, -delta, seq, err, nil)
			return out, err
		}
		out.released = -delta
		return out, nil
	}

	if p.cashFunded() && driverUser == "" {
		// A cash pool with no driver account cannot be verified or funded. Fail closed
		// with the contract's own word for it rather than write an ownerless hold.
		return out, pooling.NewError(pooling.CodeEligibilityUnknown,
			"this pool has no driver recorded, so its commission cannot be verified")
	}
	flags := poolFlags()
	// WP-B seam: swap for the unified pool eligibility predicate
	// (/tmp/ride/briefs/WP-B.md deliverable 3). reserveCommission IS that predicate plus
	// its journal, and it is the gate for both rails.
	el, err := s.reserveCommission(ctx, CommissionHoldInput{
		PoolID:         p.ID,
		TripID:         p.TripID,
		DriverUserID:   driverUser,
		GrossKobo:      q.GrossKobo,
		CommissionKobo: q.CommissionKobo,
		ReservedKobo:   p.ReservedKobo,
		Seq:            seq,
		CashFunded:     p.cashFunded(),
		PoolingEnabled: flags.enabled,
		Shadow:         flags.shadow,
	})
	if err != nil {
		return out, err
	}
	el.LogShadow(p.ID)
	out.el, out.elSet = el, true
	if !p.cashFunded() {
		out.deltaKobo = delta // escrow: the pledge moves with the manifest
		return out, nil
	}
	// Shadow mode returns (ineligible, nil) and moves nothing: recording a delta anyway
	// would make reserved_kobo claim a hold the ledger does not have.
	if el.Eligible && el.RequiredKobo > 0 {
		out.held = el.RequiredKobo
		out.deltaKobo = el.RequiredKobo
	} else {
		out.deltaKobo = 0
	}
	return out, nil
}

// writePoolReservation records the reconciliation inside the CALLER's transaction, so the
// column and the seat/decision row commit or roll back together.
func writePoolReservation(ctx context.Context, tx pgx.Tx, poolID string, hold poolHold) error {
	if hold.deltaKobo == 0 {
		return nil
	}
	const q = `UPDATE public.trip_pools SET reserved_kobo = reserved_kobo + $2, updated_at = NOW() WHERE id=$1`
	if _, err := tx.Exec(ctx, q, poolID, hold.deltaKobo); err != nil {
		return fmt.Errorf("transport: pooling: record the commission hold on %s: %w", poolID, err)
	}
	return nil
}

// poolEligibilityView asks the predicate for a response object WITHOUT moving money. It
// exists so no handler in this feature ever renders a hand-computed eligible bool: the
// same function that gates the rail answers the client (D-4). A read failure returns
// ok=false and the caller omits the field rather than showing a guess.
func (s *Service) poolEligibilityView(ctx context.Context, p *poolRow, q *pooling.QuoteResult) (CommissionEligibility, bool) {
	driverUser, err := s.poolDriverUser(ctx, p)
	if err != nil || driverUser == "" {
		return CommissionEligibility{}, false
	}
	flags := poolFlags()
	el, err := s.poolEligibility(ctx, EligibilityQuery{
		DriverUserID:       driverUser,
		GrossKobo:          q.GrossKobo,
		ReservedKobo:       p.ReservedKobo,
		CashFunded:         p.cashFunded(),
		PoolCommissionKobo: q.CommissionKobo,
		Channel:            ChannelPool,
		Shadow:             flags.shadow,
		PoolingEnabled:     flags.enabled,
	})
	if err != nil {
		return CommissionEligibility{}, false
	}
	el.LogShadow(p.ID)
	return el, true
}

// poolRouteCheckManifest is the whole-manifest sibling of poolRouteCheck: it assesses the
// stops actually aboard, which is what an approval must re-sum (a PENDING row already
// spent the budget at join, so approving it changes money, not geometry — but a pool whose
// manifest was mutated by another path is caught here).
func poolRouteCheckManifest(p *poolRow, members []participantRow) error {
	a, err := pooling.AssessRoute(p.RouteLengthM, p.limits(), manifestStops(members))
	if err != nil {
		return pooling.AsError(err)
	}
	if !a.Feasible {
		if a.Refusal != nil {
			return a.Refusal
		}
		return pooling.NewError(pooling.CodeRouteInfeasible, "this pool's stops exceed its detour budget")
	}
	return nil
}

// rowDueKobo is the money an audit row records for one participant: the manifest's answer
// when the row contributes, otherwise what the row itself stores.
func rowDueKobo(m participantRow, sh *pooling.Share) int64 {
	if sh != nil && sh.Contributes {
		return sh.DueKobo
	}
	if m.DueKobo != nil {
		return *m.DueKobo
	}
	return 0
}

// undoPoolHold reverses a commission hold whose seat never landed. One key per reversal
// (release:pool:<poolID>:seq:<seq>) makes a retried undo converge on one effect; a
// FAILED undo is the strand case, and it is marked rather than swallowed.
func (s *Service) undoPoolHold(ctx context.Context, poolID string, hold poolHold, cause error) {
	if hold.held <= 0 {
		return
	}
	err := s.releaseCommission(ctx, hold.tripID, poolID, hold.driverUserID, hold.held, hold.seq)
	if err != nil {
		s.markPoolCompensationFailed(ctx, poolID, hold.tripID, "commission_hold", hold.driverUserID,
			hold.held, hold.seq, err, cause)
	}
}

// markPoolCompensationFailed is the last-resort trail: an ERROR log, a trip_events row when the
// pool has a trip (its actor_id is nullable), and a mode-event audit row in transport_audit_log
// under entity_type 'trip_pool'. That last leg is best-effort twice over — writeAudit's error is
// discarded, and transport_audit_log.admin_id is NOT NULL, so a caller with no actor to name
// (pool_settlement.go's "expired pool has no driver recorded") gets the log and the event only.
//
// What it does NOT do is raise its own Needs-attention row, however the design reads.
// The design spec says this marker "becomes the Operations → Needs attention item"
// (docs/superpowers/specs/2026-12-21-ride-sharing-pooling-design.md:592) and the file
// header used to agree; no disjunct of admin_pooling.go's poolExceptionSQL queries the
// audit table or the ledger, so the accurate statement of coverage is site by site. A failed
// release in the expiry sweep leaves `reserved_kobo` set — that UPDATE is ordered after the
// money and guarded on the amount read — so HOLD_WITHOUT_CAPTURE names it once the pool is
// CANCELLED. cancelPoolTx reverses the hold inside its own transaction (reconcilePoolReservation),
// so a failure rolls the zeroing back and nothing is left to see. What nothing sees is this
// function's own caller after a ROLLED-BACK decide or withdraw: the pool row reverts to its
// pre-transaction `reserved_kobo` while the hold account keeps the leg the dead transaction
// posted, and while the pool stays OPEN or CONFIRMED no predicate compares those two numbers.
// Making that visible is a decision, not a cleanup — the ledger-truth query needs a prefix index
// the schema does not have, and the audit-marker query is blind to the case above — so it is
// filed rather than invented here.
func (s *Service) markPoolCompensationFailed(ctx context.Context, poolID, tripID, kind, actorID string, kobo, seq int64, undoErr, cause error) {
	log.Printf("[transport] POOL_COMPENSATION_FAILED pool=%s trip=%s kind=%s kobo=%d seq=%d undo_err=%v cause=%v",
		poolID, tripID, kind, kobo, seq, undoErr, cause)
	meta := map[string]any{"pool_id": poolID, "kind": kind, "kobo": kobo, "seq": seq, "undo_error": undoErr.Error()}
	if cause != nil {
		meta["cause"] = cause.Error()
	}
	if tripID != "" {
		s.recordEvent(ctx, tripID, "pool.compensation_failed", actorID, "", "", meta)
	}
	s.recordModeEvent(ctx, actorID, "pool.compensation_failed", "trip_pool", poolID, "", "attention", meta)
}

// poolSeatRefusal names WHICH guard stopped the CAS, by re-reading the row the caller
// lost against. Full / expired / closed keep their canonical codes; a version mismatch
// adds the server's version to the body (PoolError.currentVersion).
func (s *Service) poolSeatRefusal(ctx context.Context, ex poolExecutor, poolID string, expected *int64, now time.Time) error {
	cur, err := s.loadPoolByID(ctx, ex, poolID)
	if err != nil {
		return err
	}
	stale := expected != nil && *expected != cur.StateVersion
	if err := cur.joinable(now); err != nil {
		if e, ok := err.(*pooling.Error); ok && stale {
			return e.WithCurrentVersion(cur.StateVersion)
		}
		return err
	}
	if stale {
		return pooling.NewError(pooling.CodeStaleVersion,
			"this pool changed while you were deciding; re-read it and try again").WithCurrentVersion(cur.StateVersion)
	}
	return pooling.NewError(pooling.CodeStateConflict,
		"that seat could not be taken; the pool changed under you").WithCurrentVersion(cur.StateVersion)
}

// resolveJoinInvite reads an invitation by its SHA-256 hash (the cleartext is never
// stored, D-10) and returns its id when it is live for THIS pool.
func (s *Service) resolveJoinInvite(ctx context.Context, poolID, token string, now time.Time) (*string, error) {
	tok := strings.TrimSpace(token)
	if tok == "" {
		return nil, nil
	}
	sum := sha256.Sum256([]byte(tok))
	var id, pid, status string
	var expires time.Time
	err := s.db.QueryRow(ctx, `
		SELECT id, pool_id, status, expires_at FROM public.trip_pool_invites WHERE token_hash=$1`,
		fmt.Sprintf("%x", sum)).Scan(&id, &pid, &status, &expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, pooling.NewError(pooling.CodeInviteInvalid, "that invitation is not recognised")
	}
	if err != nil {
		return nil, fmt.Errorf("transport: pooling: resolve invite token: %w", err)
	}
	if pid != poolID {
		return nil, pooling.NewError(pooling.CodeInviteInvalid, "that invitation is for a different ride")
	}
	if status != "PENDING" || !now.Before(expires) {
		return nil, pooling.NewError(pooling.CodeInviteInvalid, "that invitation is %s", inviteWhy(status, expires))
	}
	return &id, nil
}

// shareOf finds one rider's line in a manifest without assuming an index position
// (INTERFACES.md: Participants is longer than JoinerDueKobo, so never reindex).
func shareOf(q *pooling.QuoteResult, riderID string) *pooling.Share {
	for i := range q.Participants {
		if q.Participants[i].RiderID == riderID {
			return &q.Participants[i]
		}
	}
	return nil
}

// poolJoinReplay answers a duplicate Idempotency-Key with the ORIGINAL result: the row
// that key created, priced by the manifest as it stands now.
func (s *Service) poolJoinReplay(ctx context.Context, poolID, callerID, participantID string) (*PoolParticipantView, *PoolView, *PoolQuoteView, string, error) {
	p, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, nil, "", err
	}
	members, err := s.poolParticipants(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, nil, "", err
	}
	var mine *participantRow
	for i := range members {
		if members[i].ID == participantID {
			mine = &members[i]
		}
	}
	if mine == nil || mine.RiderID != callerID {
		// The key is globally unique, so a row under this key that is not the caller's
		// belongs to someone else. The refusal says nothing about who.
		return nil, nil, nil, "", pooling.NewError(pooling.CodeNotAuthorized, "that Idempotency-Key belongs to a different request")
	}
	q, err := quoteRunOf(p, members)
	if err != nil {
		return nil, nil, nil, "", err
	}
	v := poolViewer{userID: callerID, paymentMethod: p.paymentMethod}
	view := quoteViewOf(p, q, members, v, nil)
	pool := p.poolView(view)
	out := mine.view(v, shareOf(q, callerID))
	return &out, &pool, view, derefStr(mine.Pin), nil
}

// ─── the decision rail ───────────────────────────────────────────────────────────────

// poolDriverID is the driver rail's authority check in pooling's own vocabulary: the
// transport-wide driverGate answers 403 with transport's codes, but a pool refusal must
// carry a PoolErrorCode (contracts → PoolError).
func (s *Service) poolDriverID(ctx context.Context, userID string) (string, error) {
	id, err := s.driverGate(ctx, userID)
	if err != nil {
		return "", pooling.NewError(pooling.CodeNotAuthorized, "this account is not an approved driver")
	}
	return id, nil
}

// PoolDecideRequest is the decide body. expected_version is required by the contract, so
// two devices signed in as A cannot both answer one request.
type PoolDecideRequest struct {
	Decision        string // "approved" | "declined"
	ExpectedVersion *int64
	Reason          string
	IdempotencyKey  string
}

// ListPoolRequests is GET /mobility/pools/{id}/requests. Every joiner row comes back,
// PENDING and history together: an organiser who cannot see a past decline will invite the
// same person again. Account ids stay hidden unless the caller is support
// (participantRow.view), because the decision needs a name and an avatar, not a user id.
func (s *Service) ListPoolRequests(ctx context.Context, poolID, callerID string, isAdmin bool) ([]PoolParticipantView, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, err
	}
	p, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		return nil, err
	}
	members, err := s.poolParticipants(ctx, s.db, poolID)
	if err != nil {
		return nil, err
	}
	prim, _ := primaryOf(members)
	isDriver, err := s.callerIsPoolDriver(ctx, p, callerID)
	if err != nil {
		return nil, err
	}
	if !isAdmin && prim.RiderID != callerID && !isDriver {
		return nil, pooling.NewError(pooling.CodeNotAuthorized, "only the organiser, the driver or support can read a pool's requests")
	}
	q, err := quoteRunOf(p, members)
	if err != nil {
		return nil, err
	}
	v := poolViewer{userID: callerID, identified: isAdmin, fullNames: isAdmin, paymentMethod: p.paymentMethod}
	out := make([]PoolParticipantView, 0, len(members))
	for _, m := range members {
		if m.Role == pooling.RolePrimary && !isAdmin {
			continue
		}
		out = append(out, m.view(v, shareOf(q, m.RiderID)))
	}
	return out, nil
}

// DecidePoolRequest is the money-mutating admission: D-7's human gate, and the ONLY step
// that changes a hold (contracts decide: "Approval is the ONLY path that changes a hold";
// a decline "contributes zero to S and moves no money" — WP-B's oracle pins the hold at
// 50000 across pending and decline).
//
// One transaction, under the pool's advisory lock, in this order:
//
//	license guard → seat CAS-free version guard → cumulative re-sum of the detour with
//	this row → the engine re-prices the manifest → the consent ceiling is checked →
//	the commission rail moves → the row and the pool are written → CONFIRMED (and the
//	locked totals) if nothing is left to decide → event + audit.
//
// Approving is what makes a rider contribute, so approving is what raises gross by their
// bonus and therefore what needs the driver's wallet. A rider whose recomputed share
// climbed above what they authorised (authorised_max_kobo, written at join from the
// preview they were shown) is refused with POOL_CONSENT_REQUIRED rather than silently
// charged more (D-8, brief §85).
func (s *Service) DecidePoolRequest(ctx context.Context, poolID, participantID, callerID string,
	in PoolDecideRequest) (*PoolParticipantView, *PoolView, *PoolQuoteView, *CommissionEligibility, error) {

	if err := poolFeatureEnabled(); err != nil {
		return nil, nil, nil, nil, err
	}
	decision := strings.ToLower(strings.TrimSpace(in.Decision))
	if decision != "approved" && decision != "declined" {
		return nil, nil, nil, nil, pooling.NewError(pooling.CodeStateConflict, "decision must be approved or declined")
	}

	var (
		row       participantRow
		hold      poolHold
		q         *pooling.QuoteResult
		view      *PoolQuoteView
		pool      PoolView
		elig      *CommissionEligibility
		toState   = pooling.StateDeclined
		seatsOut  = 0
		decidedBy = "driver"
	)
	if decision == "approved" {
		toState = pooling.StateApproved
	}

	err := s.poolTx(ctx, poolID, func(tx pgx.Tx) error {
		p, err := s.loadPoolByID(ctx, tx, poolID)
		if err != nil {
			return err
		}
		members, err := s.poolParticipants(ctx, tx, poolID)
		if err != nil {
			return err
		}
		// Authority: the driver, or A where the product delegates the decision. The
		// contract's decide summary is explicit that both may act, and `decided_by`
		// records which one did.
		prim, _ := primaryOf(members)
		isDriver, err := s.callerIsPoolDriver(ctx, p, callerID)
		if err != nil {
			return err
		}
		// decidedBy is declared with the response fields above: the decide
		// response must name who answered, and that is only known here.
		if isDriver {
			decidedBy = "driver"
		} else if prim.RiderID == callerID {
			decidedBy = "rider"
		} else {
			return pooling.NewError(pooling.CodeNotAuthorized, "only the pool's driver or its organiser can decide a request")
		}
		if p.State != "OPEN" {
			return pooling.NewError(pooling.CodeStateConflict, "this pool is %s, so its requests are already closed", p.State)
		}
		if in.ExpectedVersion != nil && *in.ExpectedVersion != p.StateVersion {
			return pooling.NewError(pooling.CodeStaleVersion, "the pool changed while you were deciding").WithCurrentVersion(p.StateVersion)
		}
		var idx = -1
		for i := range members {
			if members[i].ID == participantID && members[i].PoolID == poolID {
				idx = i
			}
		}
		if idx < 0 {
			return pooling.NewError(pooling.CodeNotFound, "no such request on this pool")
		}
		row = members[idx]
		if row.State != pooling.StatePending {
			return pooling.NewError(pooling.CodeStateConflict, "that request was already answered (%s)", row.State)
		}

		// Re-price with this row moved, keeping every OTHER row exactly as it stands.
		next := make([]participantRow, 0, len(members))
		for i, m := range members {
			if i == idx {
				m.State = toState
			}
			next = append(next, m)
		}
		if toState == pooling.StateApproved {
			// The detour budget is re-summed at EVERY admission, cumulatively — an
			// approval can make a pool infeasible that a single join looked fine on.
			if err := poolRouteCheckManifest(p, next); err != nil {
				return err
			}
		}
		q, err = quoteRunOf(p, next)
		if err != nil {
			return err
		}
		sh := shareOf(q, row.RiderID)

		if toState == pooling.StateApproved && sh != nil && row.AuthorisedMaxKobo != nil && sh.DueKobo > *row.AuthorisedMaxKobo {
			// D-8: the rider authorised a ceiling, the pool grew past it. Charging the
			// higher number needs fresh consent, and 422 is the contract's word for it.
			return pooling.NewError(pooling.CodeConsentRequired,
				"this seat now costs %s, above the %s you agreed to — the rider must consent again",
				formatNaira(sh.DueKobo), formatNaira(*row.AuthorisedMaxKobo))
		}

		// WP-B seam: swap for the unified pool eligibility predicate
		// (/tmp/ride/briefs/WP-B.md deliverable 3). Approval is the only transition that
		// moves a hold, and this is the site it happens: money BEFORE the decision row,
		// priced on the manifest that includes it.
		hold, err = s.applyPoolReservation(ctx, p, q, p.StateVersion)
		if err != nil {
			return err
		}
		if err := writePoolReservation(ctx, tx, poolID, hold); err != nil {
			return err
		}
		if hold.elSet {
			e := hold.el
			elig = &e
		}

		// The row. A declined rider keeps the preview they were shown (due_kobo > 0 is a
		// CHECK, and history rows must not be rewritten to zero), but contributes nothing
		// to the manifest from here on.
		//
		// `state` and `decision` are not one vocabulary: trip_pool_participants_state_check
		// holds the uppercase engine constants (PENDING/APPROVED/…), while
		// trip_pool_participants_decision_check holds the lowercase verbs the API takes
		// ('approved'/'declined'). Writing a single value into both columns is refused by
		// 23514, so each column is bound from its own parameter — mirroring the expiry
		// writer below, which spells both halves out (state='DECLINED', decision='declined').
		const updRow = `
			UPDATE public.trip_pool_participants
			   SET state = $2, decision = $3, decided_by = $4, decided_at = NOW(),
			   travelled_m = COALESCE($5, travelled_m),
			   initial_kobo = COALESCE($6, initial_kobo),
			   share_kobo = COALESCE($7, share_kobo),
			   bonus_kobo = COALESCE($8, bonus_kobo),
			   due_kobo = COALESCE($9, due_kobo),
			   state_version = state_version + 1
			 WHERE id=$1 AND state='PENDING'`
		var money [5]*int64
		if sh != nil && toState == pooling.StateApproved {
			money = [5]*int64{&sh.TravelledM, &sh.InitialKobo, &sh.ShareKobo, &sh.BonusKobo, &sh.DueKobo}
		}
		tag, err := tx.Exec(ctx, updRow, participantID, string(toState), decision, decidedBy,
			money[0], money[1], money[2], money[3], money[4])
		if err != nil {
			return fmt.Errorf("transport: pooling: decide participant %s: %w", participantID, err)
		}
		if tag.RowsAffected() == 0 {
			// The row moved under us — someone else answered it. 0 rows is the answer.
			return pooling.NewError(pooling.CodeStateConflict, "that request was already answered")
		}
		if toState == pooling.StateDeclined {
			seatsOut = 1
		}

		// A decline frees the seat for someone else; an approval does not.
		// The pool's version advances with whatever the row and the money did.
		confirm := false
		if toState == pooling.StateApproved {
			left := 0
			for i, m := range next {
				if i != idx && m.Role == pooling.RoleJoiner && m.State == pooling.StatePending {
					left++
				}
			}
			confirm = left == 0
		}
		const bumpPool = `
			UPDATE public.trip_pools
			   SET seats_taken = GREATEST(1, seats_taken - $2),
			       state_version = state_version + 1,
			       updated_at = NOW()
			 WHERE id=$1`
		if _, err := tx.Exec(ctx, bumpPool, poolID, seatsOut); err != nil {
			return fmt.Errorf("transport: pooling: bump pool after decide on %s: %w", poolID, err)
		}
		if confirm {
			// "Approving the last seat transitions the pool to CONFIRMED and writes the
			// locked totals — exactly one transition wins" (contracts decide). The WHERE
			// clause is the arbiter: a concurrent close or a second last-seat approval
			// loses here rather than double-writing the snapshot.
			const conf = `
				UPDATE public.trip_pools
				   SET state='CONFIRMED', confirmed_at = NOW(),
				       gross_kobo = $2, commission_locked_kobo = $3, net_kobo = $4,
				       state_version = state_version + 1, updated_at = NOW()
				 WHERE id=$1 AND state='OPEN'`
			t2, err := tx.Exec(ctx, conf, poolID, q.GrossKobo, q.CommissionKobo, q.NetKobo)
			if err != nil {
				return fmt.Errorf("transport: pooling: confirm pool %s: %w", poolID, err)
			}
			if t2.RowsAffected() == 0 {
				return pooling.NewError(pooling.CodeStateConflict, "this pool was closed by someone else while the decision was being made")
			}
		}
		if err := s.recordEventTx(ctx, tx, p.TripID, "pool.request_"+decision, callerID, "", "",
			map[string]any{"pool_id": poolID, "participant_id": participantID, "due_kobo": rowDueKobo(row, sh),
				"held_delta_kobo": hold.deltaKobo, "confirmed": confirm, "reason": in.Reason,
				"idempotency_key": in.IdempotencyKey}); err != nil {
			return fmt.Errorf("transport: pooling: event for decide on %s: %w", poolID, err)
		}
		return poolAudit(ctx, tx, callerID, "pool.request_"+decision, poolID,
			map[string]any{"state": row.State, "reserved_kobo": p.ReservedKobo},
			map[string]any{"state": string(toState), "reserved_kobo": p.ReservedKobo + hold.deltaKobo,
				"participant_id": participantID, "confirmed": confirm}, in.Reason)
	})
	if err != nil {
		if hold.held > 0 {
			s.undoPoolHold(ctx, poolID, hold, err)
		}
		return nil, nil, nil, elig, err
	}

	// Re-read for the response so the caller sees the committed manifest, including a
	// CONFIRMED transition made by this very decision.
	p2, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, nil, elig, err
	}
	m2, err := s.poolParticipants(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, nil, elig, err
	}
	q2, err := quoteRunOf(p2, m2)
	if err != nil {
		return nil, nil, nil, elig, err
	}
	v := poolViewer{userID: callerID, paymentMethod: p2.paymentMethod}
	view = quoteViewOf(p2, q2, m2, v, nil)
	pool = p2.poolView(view)
	out := row.view(v, shareOf(q2, row.RiderID))
	// The re-read can land after another transaction already answered the same request, so
	// the response states the transition THIS call made — and that is all three of its
	// columns. `row` was read BEFORE the UPDATE, where the seat was still PENDING, so its
	// decision/decided_by/decided_at are NULL; patching only the state made the route
	// answer a successful approve with "decision": null on a row the database holds as
	// approved, and a client rendering this response showed an unanswered request.
	out.State = toState
	out.Decision = &decision
	out.DecidedBy = &decidedBy
	for _, m := range m2 {
		if m.ID == participantID && m.DecidedAt != nil {
			out.DecidedAt = m.DecidedAt
			break
		}
	}
	return &out, &pool, view, elig, nil
}

// syncParticipantMoney persists the manifest's numbers onto every row that contributes.
// pool_settlement.go's loadPoolManifest reads due_kobo FROM the row, so a preview written
// before another rider joined would otherwise be collected at the wrong number: F is
// split ONCE across the whole distance vector, so one rider's arrival moves the others'
// shares (largest-remainder). History rows keep their own preview — writing 0 would
// violate trip_pool_participants_positive_ck, and their numbers are the record of what
// that rider was once offered.
func syncParticipantMoney(ctx context.Context, tx pgx.Tx, poolID string, q *pooling.QuoteResult) error {
	for _, sh := range q.Participants {
		if !sh.Contributes {
			continue
		}
		const upd = `
			UPDATE public.trip_pool_participants
			   SET initial_kobo=$3, share_kobo=$4, bonus_kobo=$5, due_kobo=$6,
			       travelled_m=$2
			 WHERE pool_id=$1 AND rider_id=$7 AND state='APPROVED'`
		if _, err := tx.Exec(ctx, upd, poolID, sh.TravelledM, sh.InitialKobo, sh.ShareKobo,
			sh.BonusKobo, sh.DueKobo, sh.RiderID); err != nil {
			return fmt.Errorf("transport: pooling: sync money of %s on pool %s: %w", sh.RiderID, poolID, err)
		}
	}
	return nil
}

// applyPoolReservation reconciles the pool to the commission its CURRENT manifest prices.
func (s *Service) applyPoolReservation(ctx context.Context, p *poolRow, q *pooling.QuoteResult, seq int64) (poolHold, error) {
	return s.reconcilePoolReservation(ctx, p, q, q.CommissionKobo, seq)
}

// ─── exit edges: withdraw and close ──────────────────────────────────────────────────

// WithdrawFromPool is POST /mobility/pools/{id}/withdraw — D-7's exit door: while the pool
// is OPEN, or after CONFIRM but before the ride starts. A rider can only withdraw their own
// row, and only the rider (or support on the admin rail) may do it.
//
// releasedKobo in the response is the COMMISSION delta that stopped being owed, not a fare
// refund: nothing has been collected yet — paid_at is written by settlement, which is only
// reachable from IN_TRIP, and this route refuses from IN_TRIP onward.
func (s *Service) WithdrawFromPool(ctx context.Context, poolID, callerID, idemKey string) (*PoolView, *PoolQuoteView, int64, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, nil, 0, err
	}
	var (
		hold    poolHold
		mine    participantRow
		release int64
	)
	err := s.poolTx(ctx, poolID, func(tx pgx.Tx) error {
		p, err := s.loadPoolByID(ctx, tx, poolID)
		if err != nil {
			return err
		}
		members, err := s.poolParticipants(ctx, tx, poolID)
		if err != nil {
			return err
		}
		idx := -1
		for i := range members {
			if members[i].RiderID == callerID && members[i].holdsRoom() {
				idx = i
			}
		}
		if idx < 0 {
			return pooling.NewError(pooling.CodeNotAuthorized, "you do not hold a seat on this pool")
		}
		mine = members[idx]
		if mine.PaidAt != nil {
			return pooling.NewError(pooling.CodeStateConflict, "this seat's fare is already settled, so it cannot be withdrawn here")
		}
		if p.State != "OPEN" && p.State != "CONFIRMED" {
			return pooling.NewError(pooling.CodeStateConflict, "this pool is %s; a ride already on the road cannot be unpooled", p.State)
		}
		if mine.Role == pooling.RolePrimary {
			// A leaving their own pool IS closing it: there is no ride to withdraw from.
			return pooling.NewError(pooling.CodeStateConflict, "you opened this pool — close it instead of withdrawing")
		}

		next := make([]participantRow, 0, len(members))
		for i, m := range members {
			if i == idx {
				m.State = pooling.StateWithdrawn
			}
			next = append(next, m)
		}
		q, err := quoteRunOf(p, next)
		if err != nil {
			return err
		}

		// A CONFIRMED pool that just lost its last companion stops being a pool. Deciding
		// this BEFORE the money step keeps the request to ONE movement and therefore ONE
		// ledger key: cancelPoolTx releases the whole hold, so a separate shrink release
		// here would either double-refund the driver or collide with the same seq.
		aboard := 0
		for i, m := range next {
			if i != idx && m.Role == pooling.RoleJoiner && m.State == pooling.StateApproved {
				aboard++
			}
		}
		const upd = `
			UPDATE public.trip_pool_participants
			   SET state='WITHDRAWN', left_at = NOW(), state_version = state_version + 1
			 WHERE id=$1 AND state IN ('PENDING','APPROVED')`
		tag, err := tx.Exec(ctx, upd, mine.ID)
		if err != nil {
			return fmt.Errorf("transport: pooling: withdraw %s: %w", mine.ID, err)
		}
		if tag.RowsAffected() == 0 {
			return pooling.NewError(pooling.CodeStateConflict, "that seat was already released")
		}
		if p.State == "CONFIRMED" && aboard == 0 {
			// The caller's row is already WITHDRAWN, so cancelPoolTx's VOIDED sweep finds
			// only the riders it should: nobody withdraws on someone else's behalf.
			release, err = s.cancelPoolTx(ctx, tx, p, q, p.ReservedKobo, "LAST_SEAT", callerID,
				"the last rider left the pool", poolPreRideStates)
			return err
		}

		// WP-B seam: swap for the unified pool eligibility predicate
		// (/tmp/ride/briefs/WP-B.md deliverable 3). Leaving shrinks the manifest, so the
		// commission that was funded for this seat comes back — one reversal keyed by
		// (poolID, seq), so a retried withdraw cannot pay the driver twice.
		hold, err = s.applyPoolReservation(ctx, p, q, p.StateVersion)
		if err != nil {
			return err
		}
		if err := writePoolReservation(ctx, tx, poolID, hold); err != nil {
			return err
		}
		// The seat returns to the pool (never below the organiser's own place, which is
		// what trip_pools_seats_taken_ck >= 1 encodes).
		const releaseSeat = `
			UPDATE public.trip_pools
			   SET seats_taken = GREATEST(1, seats_taken - 1), state_version = state_version + 1, updated_at = NOW()
			 WHERE id=$1`
		if _, err := tx.Exec(ctx, releaseSeat, poolID); err != nil {
			return fmt.Errorf("transport: pooling: return seat on %s: %w", poolID, err)
		}
		if err := syncParticipantMoney(ctx, tx, poolID, q); err != nil {
			return err
		}
		release = -hold.deltaKobo
		if err := s.recordEventTx(ctx, tx, p.TripID, "pool.withdrawn", callerID, "", "",
			map[string]any{"pool_id": poolID, "participant_id": mine.ID, "released_kobo": release,
				"idempotency_key": idemKey}); err != nil {
			return fmt.Errorf("transport: pooling: event for withdraw on %s: %w", poolID, err)
		}
		return poolAudit(ctx, tx, callerID, "pool.withdraw", poolID,
			map[string]any{"state": mine.State, "reserved_kobo": p.ReservedKobo},
			map[string]any{"state": string(pooling.StateWithdrawn), "reserved_kobo": p.ReservedKobo + hold.deltaKobo,
				"released_kobo": release}, "withdrew from a shared ride")
	})
	if err != nil {
		return nil, nil, 0, err
	}
	p2, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, 0, err
	}
	m2, err := s.poolParticipants(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, 0, err
	}
	q2, err := quoteRunOf(p2, m2)
	if err != nil {
		return nil, nil, 0, err
	}
	view := quoteViewOf(p2, q2, m2, poolViewer{userID: callerID, paymentMethod: p2.paymentMethod}, nil)
	pool := p2.poolView(view)
	if release < 0 {
		release = 0
	}
	return &pool, view, release, nil
}

// PoolCloseRequest is POST /mobility/pools/{id}/close's body.
type PoolCloseRequest struct {
	ExpectedVersion *int64
	CloseReason     string // OWNER_CLOSED | LAST_SEAT
}

// ClosePool ends the offer early. Only A may close their own pool (contracts: 403 not A —
// the driver's equivalent is decline-sharing, which cancels with ALL_DECLINED), and only
// while it is OPEN: a pool already CONFIRMED, SETTLED or CANCELLED has no window left to
// shut, and the contract's 409 for close is exactly "pool already CONFIRMED or later".
//
// What the close does with the people already aboard is set by the manifest, not by the
// caller's word, because that is what the contract's own summary says: "A stops new joins
// early — existing seats and holds are honoured … Flips OPEN → CONFIRMED with
// close_reason='OWNER_CLOSED' when seats remain, releasing the unused reservation".
//
//   - companions aboard → confirmPoolTx. The pool becomes the CONFIRMED ride it would have
//     become at the join deadline: locked totals snapshotted, holds and seats kept.
//   - nobody aboard → cancelPoolTx. There is no pooled ride to honour, so the offer dies and
//     the whole hold comes back. LAST_SEAT is the caller's claim of exactly this fact, and it
//     may not be claimed while anybody is aboard.
//
// Both edges used to run cancelPoolTx, which voided every approved commuter's seat and
// released their holds a moment after the app told A "Existing passengers keep their seats".
// The contract, the mobile mock (pooling.mock.ts's mockClose lands on CONFIRMED) and the
// screen's own copy all said honour; only the server cancelled. The rider's fare went back to
// the solo number and the commuter's seat vanished with no notification and no refund to
// ask for, because from their side nothing was ever taken.
func (s *Service) ClosePool(ctx context.Context, poolID, callerID string, in PoolCloseRequest) (*PoolView, *PoolQuoteView, error) {
	if err := poolFeatureEnabled(); err != nil {
		return nil, nil, err
	}
	reason := strings.ToUpper(strings.TrimSpace(in.CloseReason))
	if reason == "" {
		reason = "OWNER_CLOSED"
	}
	if reason != "OWNER_CLOSED" && reason != "LAST_SEAT" {
		return nil, nil, pooling.NewError(pooling.CodeStateConflict, "close_reason must be OWNER_CLOSED or LAST_SEAT")
	}
	err := s.poolTx(ctx, poolID, func(tx pgx.Tx) error {
		p, err := s.loadPoolByID(ctx, tx, poolID)
		if err != nil {
			return err
		}
		members, err := s.poolParticipants(ctx, tx, poolID)
		if err != nil {
			return err
		}
		prim, ok := primaryOf(members)
		if !ok || prim.RiderID != callerID {
			return pooling.NewError(pooling.CodeNotAuthorized, "only the organiser can close this pool")
		}
		if p.State != "OPEN" {
			return pooling.NewError(pooling.CodeStateConflict,
				"this pool is %s, so its joining window is already shut", p.State)
		}
		if in.ExpectedVersion != nil && *in.ExpectedVersion != p.StateVersion {
			return pooling.NewError(pooling.CodeStaleVersion, "the pool changed while you were deciding").WithCurrentVersion(p.StateVersion)
		}
		// LAST_SEAT is the server's own word for "nobody is coming"; a client may not
		// claim it while companions are aboard.
		aboard := 0
		for _, m := range members {
			if m.Role == pooling.RoleJoiner && m.State == pooling.StateApproved {
				aboard++
			}
		}
		if reason == "LAST_SEAT" && aboard > 0 {
			return pooling.NewError(pooling.CodeStateConflict, "riders are still aboard this pool, so it is not a last-seat close")
		}
		q, err := quoteRunOf(p, members)
		if err != nil {
			return err
		}
		if aboard > 0 {
			return s.confirmPoolTx(ctx, tx, p, q, reason, callerID, aboard, "organiser closed the pool early with riders aboard")
		}
		_, err = s.cancelPoolTx(ctx, tx, p, q, p.ReservedKobo, reason, callerID, "organiser closed the pool", poolPreRideStates)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	p2, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, err
	}
	m2, err := s.poolParticipants(ctx, s.db, poolID)
	if err != nil {
		return nil, nil, err
	}
	q2, err := quoteRunOf(p2, m2)
	if err != nil {
		return nil, nil, err
	}
	view := quoteViewOf(p2, q2, m2, poolViewer{userID: callerID, paymentMethod: p2.paymentMethod}, nil)
	pool := p2.poolView(view)
	return &pool, view, nil
}

// confirmPoolTx is the early close that HONOURS the seats: OPEN → CONFIRMED.
//
// It is the same transition the last-seat approval makes (pooling_service.go's `confirm`
// block inside DecidePoolRequest) — same guarded UPDATE as the arbiter, same three locked
// totals from the same engine — with the two things an early close adds:
//
//   - close_reason is kept on the row. CONFIRMED + OWNER_CLOSED is the record that A shut
//     the window herself rather than the deadline expiring or the last seat landing, which is
//     what the rider's own screen reads to explain the state to her;
//   - the requests that never got answered are moot now, so they go the way the expiry sweep
//     and cancelPoolTx take them — DECLINED by 'system' — and each one gives its reserved
//     seat back. Leaving them PENDING on a CONFIRMED pool would strand them: decide refuses
//     any pool that is not OPEN, so A would see an unanswered request forever that nobody can
//     answer, and share.tsx would count it in "Seats filled".
//
// Riders already APPROVED are deliberately untouched, invites are expired (a live link into
// a pool that can no longer be joined is a dead end, not an offer), and reserved_kobo ends up
// equal to the commission this manifest locks: reconciling to q.CommissionKobo releases
// whatever the shrunk manifest stopped needing — "releasing the unused reservation" — and on
// a pool whose last approval already funded this manifest the delta is zero and nothing moves.
//
// Ordering follows cancelPoolTx rather than DecidePoolRequest: the guarded state CAS first
// (that is what "the database agreed this pool is confirmed" means), then everything the
// close moots, then the money and the record of it. Nothing here can leave a CONFIRMED pool
// whose reserved_kobo says otherwise, because every statement runs in the caller's
// advisory-locked transaction and a refusal anywhere rolls back the close.
func (s *Service) confirmPoolTx(ctx context.Context, tx pgx.Tx, p *poolRow, q *pooling.QuoteResult,
	reason, actorID string, aboard int, auditReason string) error {
	const upd = `
		UPDATE public.trip_pools
		   SET state='CONFIRMED', confirmed_at = NOW(), close_reason=$2,
		       gross_kobo=$3, commission_locked_kobo=$4, net_kobo=$5,
		       state_version = state_version + 1, updated_at = NOW()
		 WHERE id=$1 AND state='OPEN'`
	tag, err := tx.Exec(ctx, upd, p.ID, reason, q.GrossKobo, q.CommissionKobo, q.NetKobo)
	if err != nil {
		return fmt.Errorf("transport: pooling: confirm pool %s on close: %w", p.ID, err)
	}
	if tag.RowsAffected() == 0 {
		// Someone else's edge — the last-seat approval, the expiry sweep, the driver's
		// decline or an admin void — moved this pool between the read and here. Exactly one
		// transition wins, so this one loses with the contract's own 409.
		return pooling.NewError(pooling.CodeStateConflict, "this pool was closed or confirmed by someone else while the close was being made")
	}

	// The unanswered requests, counted by the statement that declines them so the seat
	// arithmetic below cannot drift from the rows that actually moved.
	const moot = `
		WITH declined AS (
			UPDATE public.trip_pool_participants
			   SET state='DECLINED', decision='declined', decided_by='system', decided_at = NOW(),
			       state_version = state_version + 1
			 WHERE pool_id=$1 AND state='PENDING'
			 RETURNING 1)
		SELECT count(*)::int FROM declined`
	var dropped int
	if err := tx.QueryRow(ctx, moot, p.ID).Scan(&dropped); err != nil {
		return fmt.Errorf("transport: pooling: decline unanswered requests of %s: %w", p.ID, err)
	}
	if dropped > 0 {
		// GREATEST(1, …) for the same reason the decide rail uses it: A's own seat is always
		// taken (trip_pools_seats_taken_ck >= 1), and seats_taken counts RESERVED seats, which
		// is what a PENDING request held.
		if _, err := tx.Exec(ctx, `
			UPDATE public.trip_pools
			   SET seats_taken = GREATEST(1, seats_taken - $2), state_version = state_version + 1, updated_at = NOW()
			 WHERE id=$1`, p.ID, dropped); err != nil {
			return fmt.Errorf("transport: pooling: free the seats of %s: %w", p.ID, err)
		}
	}
	if _, err := tx.Exec(ctx, `
		UPDATE public.trip_pool_invites SET status='EXPIRED' WHERE pool_id=$1 AND status='PENDING'`, p.ID); err != nil {
		return fmt.Errorf("transport: pooling: expire invites of %s: %w", p.ID, err)
	}
	hold, err := s.reconcilePoolReservation(ctx, p, q, q.CommissionKobo, p.StateVersion)
	if err != nil {
		return err
	}
	if err := writePoolReservation(ctx, tx, p.ID, hold); err != nil {
		return err
	}
	// One event and one audit row for the close, both after the reconciliation so they can
	// carry the money it settled on: an early close that released part of the hold is a
	// different fact from one that moved nothing, and the pair is what Operations reads.
	if err := s.recordEventTx(ctx, tx, p.TripID, "pool.closed", actorID, "", "",
		map[string]any{"pool_id": p.ID, "close_reason": reason, "state": "CONFIRMED",
			"seats_honoured": aboard, "requests_declined": dropped, "held_delta_kobo": hold.deltaKobo}); err != nil {
		return fmt.Errorf("transport: pooling: event for close of %s: %w", p.ID, err)
	}
	return poolAudit(ctx, tx, actorID, "pool.close", p.ID,
		map[string]any{"state": p.State, "reserved_kobo": p.ReservedKobo},
		map[string]any{"state": "CONFIRMED", "close_reason": reason, "gross_kobo": q.GrossKobo,
			"commission_locked_kobo": q.CommissionKobo, "net_kobo": q.NetKobo,
			"seats_honoured": aboard, "requests_declined": dropped,
			"reserved_kobo": p.ReservedKobo + hold.deltaKobo, "released_kobo": hold.released},
		auditReason)
}

// poolPreRideStates are the states a pool may be cancelled from on every rider-facing rail:
// the two that exist BEFORE the first handover. They are a value rather than a literal inside
// cancelPoolTx's UPDATE so that the one caller with a wider mandate — the admin void, see
// poolVoidGate in admin_pooling.go — has to say so at its own call site, and a withdrawal, a
// decline or a close cannot acquire IN_TRIP by forgetting a guard.
var poolPreRideStates = []string{"OPEN", "CONFIRMED"}

// poolDeadRideStates is the admin void's set: the pre-ride states plus IN_TRIP, which is only
// offered after the rail has read the trip and found the ride was called off.
var poolDeadRideStates = append(append([]string{}, poolPreRideStates...), "IN_TRIP")

// cancelPoolTx is the ONE exit edge that ENDS a pooled ride, shared by A's close when nobody
// is aboard, by a last-seat withdrawal, by the driver's decline and by an admin void. (A close
// WITH seats aboard takes confirmPoolTx instead, which is the same shape honouring the seats
// rather than voiding them.) It runs inside the caller's
// advisory-locked transaction and, in this order:
//
//  1. wins the transition with a guarded UPDATE — 0 rows means someone else already closed
//     or settled it, which is a 409 rather than a second write ("exactly one transition
//     wins", contracts decide; the same shape as dispatch.go:164+). It zeroes
//     reserved_kobo in the SAME statement that moves the state, so the column can never
//     claim a hold the ledger still has after a failed release: that failure rolls this
//     statement back with it.
//  2. makes everything the close moots moot: unanswered requests become DECLINED by
//     'system' (the exact shape pool_settlement.go's expiry sweep writes, so an admin sees
//     one form for a dead pool whoever closed it), riders aboard become VOIDED so
//     settlement can never collect from someone whose pooled ride ceased to exist, and live
//     invitations become EXPIRED;
//  3. writes the event and the audit row;
//  4. LAST, releases the pool's whole commission — money moves only once the database has
//     agreed the pool is dead, so a refusal here rolls the transaction back and leaves
//     nothing to compensate.
//
// It returns the commission that stopped being owed (releasedKobo in the response).
//
// The locked commission of a CANCELLED pool is 0 (gross = F, net = F, which is what
// trip_pools_net_ck and trip_pools_gross_ck allow): the pool produced no pooled ride, so the
// platform's cut on this trip belongs to the ordinary solo rail, not to the pool's hold.
// pool_settlement.go's sweep instead snapshots the SOLO commission into an EXPIRED pool —
// reported as a divergence, because that file is not mine to edit.
// trip_pools_locked_totals_ck is not conditional on CONFIRMED: `state = 'OPEN' OR (all three
// totals NOT NULL)`, so a CANCELLED row without totals would fail at COMMIT.
//
// fromStates is the caller's mandate, checked by the WHERE clause rather than by the caller's
// earlier read: pass poolPreRideStates, or poolDeadRideStates from the admin void after it has
// proved the ride was called off. An empty slice cancels nothing — the guard reports the row it
// refused rather than silently writing.
func (s *Service) cancelPoolTx(ctx context.Context, tx pgx.Tx, p *poolRow, q *pooling.QuoteResult, fromReserved int64, reason, actorID, auditReason string, fromStates []string) (int64, error) {
	if fromReserved < 0 {
		fromReserved = 0
	}
	const upd = `
		UPDATE public.trip_pools
		   SET state='CANCELLED', close_reason=$2, gross_kobo=$3,
		       commission_locked_kobo=0, net_kobo=$3, reserved_kobo=0,
		       state_version = state_version + 1, updated_at = NOW()
		 WHERE id=$1 AND state = ANY($4::text[])`
	tag, err := tx.Exec(ctx, upd, p.ID, reason, p.FareKobo, fromStates)
	if err != nil {
		return 0, fmt.Errorf("transport: pooling: close pool %s: %w", p.ID, err)
	}
	if tag.RowsAffected() == 0 {
		return 0, pooling.NewError(pooling.CodeStateConflict,
			"this pool is no longer in a state this action can close — it moved on while you were deciding")
	}
	if _, err := tx.Exec(ctx, `
		UPDATE public.trip_pool_participants
		   SET state='DECLINED', decision='declined', decided_by='system', decided_at = NOW(),
		       state_version = state_version + 1
		 WHERE pool_id=$1 AND state='PENDING'`, p.ID); err != nil {
		return 0, fmt.Errorf("transport: pooling: decline open requests of %s: %w", p.ID, err)
	}
	if _, err := tx.Exec(ctx, `
		UPDATE public.trip_pool_participants
		   SET state='VOIDED', left_at = NOW(), state_version = state_version + 1
		 WHERE pool_id=$1 AND role='joiner' AND state='APPROVED'`, p.ID); err != nil {
		return 0, fmt.Errorf("transport: pooling: void aboard riders of %s: %w", p.ID, err)
	}
	if _, err := tx.Exec(ctx, `
		UPDATE public.trip_pool_invites SET status='EXPIRED' WHERE pool_id=$1 AND status='PENDING'`, p.ID); err != nil {
		return 0, fmt.Errorf("transport: pooling: expire invites of %s: %w", p.ID, err)
	}
	if err := s.recordEventTx(ctx, tx, p.TripID, "pool.closed", actorID, "", "",
		map[string]any{"pool_id": p.ID, "close_reason": reason, "released_kobo": fromReserved}); err != nil {
		return 0, fmt.Errorf("transport: pooling: event for close of %s: %w", p.ID, err)
	}
	if err := poolAudit(ctx, tx, actorID, "pool.close", p.ID,
		map[string]any{"state": p.State, "reserved_kobo": p.ReservedKobo},
		map[string]any{"state": "CANCELLED", "close_reason": reason, "released_kobo": fromReserved},
		auditReason); err != nil {
		return 0, err
	}
	// WP-B seam: swap for the unified pool eligibility predicate
	// (/tmp/ride/briefs/WP-B.md deliverable 3). Target 0 = "this pool will never settle", so
	// every kobo it had funded comes back under ONE key (release:pool:<id>:seq:<version>).
	snap := *p
	snap.ReservedKobo = fromReserved
	if _, err := s.reconcilePoolReservation(ctx, &snap, q, 0, p.StateVersion); err != nil {
		return 0, err
	}
	return fromReserved, nil
}
