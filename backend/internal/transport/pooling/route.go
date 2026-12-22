package pooling

// route.go projects a commuter's stops onto the directed route and decides
// whether serving them still fits the pool's detour budget.
//
// What this package consumes is ALREADY-PROJECTED offsets in metres from A's
// pickup — the same input contract the reference states ("inputs are projected
// offsets on an already validated route, in metres"). Turning lat/lng into
// pickup_m / dropoff_m / offset_m / detour_s is the maps adapter's job and
// belongs to WP-C; no coordinate math happens here, so no float enters the
// package (design §5.1).

// StopKind distinguishes the two stops of one journey.
type StopKind string

const (
	StopPickup  StopKind = "pickup"
	StopDropoff StopKind = "dropoff"
)

// JoinStops is one commuter's journey as measured by the routing adapter.
//
//	{Pickup,Dropoff}M    projected positions on the directed route
//	{Pickup,Dropoff}OffsetM    how far the real stop sits off that line
//	{Pickup,Dropoff}DetourS    seconds added versus A's original ETA, under the
//	                           same traffic assumptions used for the ETA
type JoinStops struct {
	RiderID        string
	PickupM        int64
	DropoffM       int64
	PickupOffsetM  int64
	DropoffOffsetM int64
	PickupDetourS  int64
	DropoffDetourS int64
}

// Leg returns the geometry-only view usable by Quote.
func (s JoinStops) Leg(state MemberState) Leg {
	return Leg{RiderID: s.RiderID, State: state, PickupM: s.PickupM, DropoffM: s.DropoffM}
}

// DetourLimits is the per-pool routing budget (max_detour_m / max_detour_s).
// A zero field means the design default, so a caller that has no opinion still
// gets §11 item 4's numbers.
type DetourLimits struct {
	MaxOffsetM int64
	MaxDetourS int64
}

// DefaultDetourLimits returns 500 m per stop and 300 s cumulative.
func DefaultDetourLimits() DetourLimits {
	return DetourLimits{MaxOffsetM: DefaultMaxDetourM, MaxDetourS: DefaultMaxDetourS}
}

func (l DetourLimits) normalise() DetourLimits {
	if l.MaxOffsetM <= 0 {
		l.MaxOffsetM = DefaultMaxDetourM
	}
	if l.MaxDetourS <= 0 {
		l.MaxDetourS = DefaultMaxDetourS
	}
	return l
}

// RouteStop is one evaluated stop, ordered along the route.
type RouteStop struct {
	RiderID    string
	Kind       StopKind
	ProjectedM int64
	OffsetM    int64
	DetourS    int64
}

// RouteAssessment is the outcome of evaluating a whole manifest, so a refusal
// can be explained with the numbers that caused it instead of a bare 422.
type RouteAssessment struct {
	RouteLengthM int64
	Limits       DetourLimits // normalised, not the caller's zeros
	Stops        []RouteStop  // every stop, ordered along the route

	TotalDetourS int64 // Σ every stop's added seconds
	MaxOffsetM   int64 // worst single-stop offset seen
	Joiners      int

	// Feasible is true exactly when CheckJoin / AssessRoute return a nil error.
	Feasible bool
	Refusal  *Error
}

// ValidateLeg is the geometry gate: 0 <= pickup < dropoff <= routeLengthM.
// It refuses reversed travel, zero-length journeys and outside-route stops with
// one rule (ROUTE_MISMATCH → POOL_ROUTE_INFEASIBLE, 422), matching the
// fixture's three `*_at_request` rejections.
func ValidateLeg(routeLengthM, pickupM, dropoffM int64) error {
	if routeLengthM < 1 {
		return newError(RuleInvalidNumber, "route length %d must be >= 1 m", routeLengthM)
	}
	if pickupM < 0 || dropoffM < 0 {
		return newError(RuleRouteMismatch, "stops before the route origin: pickup %d m, dropoff %d m", pickupM, dropoffM)
	}
	if dropoffM > routeLengthM {
		return newError(RuleRouteMismatch, "dropoff %d m is past the route end %d m", dropoffM, routeLengthM)
	}
	if pickupM >= dropoffM {
		return newError(RuleRouteMismatch, "travel must be forward and non-zero: pickup %d m, dropoff %d m", pickupM, dropoffM)
	}
	return nil
}

// CheckJoin evaluates the manifest WITH one more commuter admitted, which is
// what the brief's "re-evaluate all stops at admission" means: a join that
// fitted alone can breach the cumulative budget after another join took
// minutes out of the route, so the whole list is re-summed rather than the
// candidate being tested in isolation. Existing stops keep their order; a
// drop-off is never moved ahead of its own pickup.
func CheckJoin(routeLengthM int64, limits DetourLimits, manifest []JoinStops, candidate JoinStops) (*RouteAssessment, error) {
	all := make([]JoinStops, 0, len(manifest)+1)
	all = append(all, manifest...)
	all = append(all, candidate)
	return AssessRoute(routeLengthM, limits, all)
}

// AssessRoute runs the same evaluation over a finished manifest (used again at
// approval, when a PENDING preview becomes a real seat).
func AssessRoute(routeLengthM int64, limits DetourLimits, manifest []JoinStops) (*RouteAssessment, error) {
	if routeLengthM < 1 {
		e := newError(RuleInvalidNumber, "route length %d must be >= 1 m", routeLengthM)
		return &RouteAssessment{RouteLengthM: routeLengthM, Limits: limits.normalise(), Refusal: e}, e
	}
	lim := limits.normalise()
	a := &RouteAssessment{RouteLengthM: routeLengthM, Limits: lim, Joiners: len(manifest)}
	for _, s := range manifest {
		if err := ValidateLeg(routeLengthM, s.PickupM, s.DropoffM); err != nil {
			a.Refusal = AsError(err)
			return a, err
		}
		a.Stops = append(a.Stops,
			RouteStop{RiderID: s.RiderID, Kind: StopPickup, ProjectedM: s.PickupM, OffsetM: s.PickupOffsetM, DetourS: s.PickupDetourS},
			RouteStop{RiderID: s.RiderID, Kind: StopDropoff, ProjectedM: s.DropoffM, OffsetM: s.DropoffOffsetM, DetourS: s.DropoffDetourS})
	}
	// Deterministic service order along the route. At an identical offset the
	// alighting stop goes first (the seat is freed before it is refilled) and
	// otherwise manifest order stands.
	sortStops(a.Stops)

	for _, s := range a.Stops {
		if s.OffsetM < 0 || s.DetourS < 0 {
			e := newError(RuleRouteMismatch, "%s %s stop reports a negative %d m / %d s", s.RiderID, s.Kind, s.OffsetM, s.DetourS)
			a.Refusal = e
			return a, e
		}
		if s.OffsetM > lim.MaxOffsetM {
			e := newError(RuleRouteMismatch, "%s %s stop is %d m off route, over the %d m limit", s.RiderID, s.Kind, s.OffsetM, lim.MaxOffsetM)
			a.Refusal = e
			return a, e
		}
		if s.OffsetM > a.MaxOffsetM {
			a.MaxOffsetM = s.OffsetM
		}
		a.TotalDetourS += s.DetourS
		if a.TotalDetourS < s.DetourS {
			e := newError(RuleInvalidNumber, "cumulative detour overflowed at %d s", a.TotalDetourS)
			a.Refusal = e
			return a, e
		}
	}
	if a.TotalDetourS > lim.MaxDetourS {
		e := newError(RuleRouteMismatch, "cumulative detour %d s exceeds the %d s budget for this pool", a.TotalDetourS, lim.MaxDetourS)
		a.Refusal = e
		return a, e
	}
	a.Feasible = true
	return a, nil
}

// sortStops orders stops by projected metre, boarding before alighting at the
// same metre, then stable manifest order.
func sortStops(stops []RouteStop) {
	for i := 1; i < len(stops); i++ {
		for j := i; j > 0 && stopBefore(stops[j], stops[j-1]); j-- {
			stops[j], stops[j-1] = stops[j-1], stops[j]
		}
	}
}

func stopBefore(a, b RouteStop) bool {
	if a.ProjectedM != b.ProjectedM {
		return a.ProjectedM < b.ProjectedM
	}
	if a.Kind != b.Kind {
		// A seat is released before it is filled: anyone counting simultaneous
		// riders off this list must not see a phantom extra passenger at the
		// metre where one alights and the next boards.
		return a.Kind == StopDropoff
	}
	return false
}

// JoinWindowSeconds is §11 item 5's working default for join_deadline_at:
// min(10 min, etaToAPickupSeconds - 3 min), never negative. etaSeconds <= 0
// means "unknown ETA", which yields the cap rather than an instant close, so a
// missing estimate cannot silently make a pool unjoinable.
func JoinWindowSeconds(etaToAPickupSeconds int64) int64 {
	if etaToAPickupSeconds <= 0 {
		return JoinWindowCapSeconds
	}
	window := etaToAPickupSeconds - JoinLeadSeconds
	if window > JoinWindowCapSeconds {
		return JoinWindowCapSeconds
	}
	if window < 0 {
		return 0
	}
	return window
}
