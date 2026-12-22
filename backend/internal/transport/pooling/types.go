// Package pooling is the shared-rides allocation engine (design D-11).
//
// It is pure: no database, no network, no clock, and no float anywhere in the
// money API. Every amount is int64 kobo, every distance int64 metres, every
// rate int64 basis points. The golden fixture
// contracts/fixtures/ride-pooling-golden.json is the authority for what these
// functions must return; quote_test.go replays it case by case.
package pooling

// Units and fixed terms (design §5.1: "the pooling package takes no float in
// its money API at all").
const (
	// BonusBps is the joiner's convenience charge: 20% of their own initial
	// fare. It is pinned by the migration
	// (trip_pools.bonus_bps CHECK (bonus_bps = 2000)), so this package refuses
	// any other value rather than silently pricing a pool the ledger cannot
	// reproduce. Changing it is a migration, not a parameter.
	BonusBps int64 = 2000

	// BpsDenominator converts basis points to a fraction.
	BpsDenominator int64 = 10000

	// MaxSafeKobo is JavaScript's Number.MAX_SAFE_INTEGER (2^53-1), the reference's
	// own guard. An amount above it cannot round-trip through a JSON number on
	// either client, so a quote that would produce one is refused rather than
	// silently rounded.
	MaxSafeKobo int64 = 1<<53 - 1

	// MaxJoiners is seats_total's ceiling minus A (trip_pools.seats_total
	// CHECK BETWEEN 1 AND 60).
	MaxJoiners = 59

	// DefaultMaxDetourM / DefaultMaxDetourS are §11 item 4's working defaults,
	// stored per pool as max_detour_m / max_detour_s.
	DefaultMaxDetourM int64 = 500
	DefaultMaxDetourS int64 = 300

	// JoinWindowCapSeconds and JoinLeadSeconds are §11 item 5's working default
	// for join_deadline_at: min(10 min, driver ETA to A's pickup - 3 min).
	// They are one constant each so a product answer is a one-line change.
	JoinWindowCapSeconds int64 = 600
	JoinLeadSeconds      int64 = 180
)

// Role distinguishes A from a joiner. It is the wire value of
// trip_pool_participants.role and of PoolParticipant.role.
type Role string

const (
	RolePrimary Role = "primary"
	RoleJoiner  Role = "joiner"
)

// MemberState is trip_pool_participants.state / ParticipantState.
//
// Only APPROVED riders take a seat in the split: PENDING, DECLINED, WITHDRAWN
// and VOIDED contribute zero to the denominator, to the bonuses and to the
// commission (fixture meta.invariants, brief §40-§42).
type MemberState string

const (
	StatePending   MemberState = "PENDING"
	StateApproved  MemberState = "APPROVED"
	StateDeclined  MemberState = "DECLINED"
	StateWithdrawn MemberState = "WITHDRAWN"
	StateVoided    MemberState = "VOIDED"
)

// Contributes reports whether this state takes part in the allocation.
func (s MemberState) Contributes() bool { return s == StateApproved }

// Leg is one commuter's projected journey: two offsets on the directed route,
// in metres from A's pickup. RiderID and State exist so a caller can hand the
// whole manifest to Quote without pre-filtering history rows.
type Leg struct {
	RiderID  string
	State    MemberState
	PickupM  int64
	DropoffM int64
}

// QuoteInput is the frozen pool terms plus the manifest.
//
// FareKobo is F: trips.fare_kobo as quoted, never a client number.
// RouteLengthM is D: trip_pools.route_length_m as snapshotted at open.
// Joiners must be in immutable driver-approval order — that order is the
// largest-remainder tie-break, so re-sorting it changes who pays the odd kobo.
type QuoteInput struct {
	FareKobo      int64
	RouteLengthM  int64
	CommissionBps int64

	// BonusBps is optional: 0 means BonusBps. Any other value is refused.
	BonusBps int64

	PrimaryRiderID string
	Joiners        []Leg
}

// Share is one participant's allocation, shaped to feed PoolParticipant's money
// fields directly.
type Share struct {
	RiderID string
	Role    Role
	State   MemberState

	// Contributes is false for a PENDING/DECLINED/WITHDRAWN/VOIDED row, whose
	// money fields are all zero — it holds no seat and no escrow.
	Contributes bool

	TravelledM  int64
	InitialKobo int64 // F*d/D, half-up — the bonus's reference, never collected alone
	ShareKobo   int64 // base: the slice of F
	BonusKobo   int64 // 2000 bps of InitialKobo; always 0 for RolePrimary
	DueKobo     int64 // ShareKobo + BonusKobo (for A: ShareKobo)
}

// QuoteResult is the whole manifest's allocation. It is the single source of
// every integer the pool view, the receipts and the settlement legs use.
type QuoteResult struct {
	FareKobo      int64 // F, echoed
	RouteLengthM  int64 // D, echoed
	CommissionBps int64
	BonusBps      int64

	PrimaryDueKobo int64 // what A is charged (A never pays a bonus)
	JoinerDueKobo  []int64

	// Participants is primary-first, then every input joiner in the order
	// given, including the non-contributing ones.
	Participants []Share

	GrossKobo      int64 // F + Σ bonuses
	CommissionKobo int64 // applied once to GrossKobo, never per share
	NetKobo        int64 // GrossKobo - CommissionKobo

	// SoloReferenceKobo is F — the same-route solo price for A (§11 item 3).
	// A joiner's own solo price needs the rate card, which this package does
	// not read; see /tmp/ride/requests/wpA-solo-reference.md.
	SoloReferenceKobo int64

	Contributing int // APPROVED joiners counted in the split
	Excluded     int // rows that took no seat
}
