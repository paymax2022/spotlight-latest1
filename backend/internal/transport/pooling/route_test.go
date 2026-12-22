package pooling

import (
	"testing"
)

// T05 (design §8): "reversed, zero-length, outside-span, 500 m offset boundary,
// cumulative-detour breach, re-evaluate after another join".
//
// Stops are already-projected metres along the directed route; projecting
// coordinates is the maps adapter's job, which is why nothing here is a float.

func stops(id string, pick, drop int64) JoinStops {
	return JoinStops{RiderID: id, PickupM: pick, DropoffM: drop}
}

func assertRefusal(t *testing.T, label string, err error, wantRule Rule) {
	t.Helper()
	if err == nil {
		t.Fatalf("%s: want %s, got no error", label, wantRule)
	}
	pe := AsError(err)
	if pe.Rule != wantRule {
		t.Errorf("%s: rule = %q, want %q", label, pe.Rule, wantRule)
	}
	if pe.Code != CodeRouteInfeasible {
		t.Errorf("%s: code = %q, want %s", label, pe.Code, CodeRouteInfeasible)
	}
	if pe.Status != 422 {
		t.Errorf("%s: status = %d, want 422", label, pe.Status)
	}
}

func TestRoute_Geometry(t *testing.T) {
	const routeM = int64(10_000)
	cases := []struct {
		name            string
		pickup, dropoff int64
		wantErr         bool
	}{
		{"full_route", 0, routeM, false},
		{"distinct_interior_endpoints", 3_000, 6_000, false}, // brief §77 explicitly allows this
		{"late_board_early_alight", 3_000, 8_000, false},
		{"one_metre_leg", 4_999, 5_000, false},
		{"reversed", 5_000, 2_000, true},
		{"zero_length", 4_000, 4_000, true},
		{"dropoff_past_route_end", 0, 11_000, true},
		{"pickup_before_origin", -1, 5_000, true},
		{"both_outside", 12_000, 13_000, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			err := ValidateLeg(routeM, c.pickup, c.dropoff)
			if !c.wantErr {
				if err != nil {
					t.Fatalf("want acceptance, got %v", err)
				}
				return
			}
			assertRefusal(t, c.name, err, RuleRouteMismatch)
		})
	}
	if err := ValidateLeg(0, 0, 1); AsError(err).Rule != RuleInvalidNumber {
		t.Errorf("a zero-length route should be an input error, got %v", err)
	}
}

func TestRoute_GeometryRefusesTheQuoteToo(t *testing.T) {
	// The fixture's three `*_at_request` rows are Quote-level refusals, not only
	// route-check refusals: quote() validates the legs it is given.
	for _, c := range []struct {
		name            string
		pickup, dropoff int64
	}{
		{"reversed_leg_at_request", 5_000, 2_000},
		{"out_of_route_at_request", 0, 11_000},
		{"zero_length_at_request", 4_000, 4_000},
	} {
		t.Run(c.name, func(t *testing.T) {
			_, err := Quote(QuoteInput{
				FareKobo: 1_000_000, RouteLengthM: 10_000, CommissionBps: 500, PrimaryRiderID: "A",
				Joiners: []Leg{{RiderID: "B", State: StateApproved, PickupM: c.pickup, DropoffM: c.dropoff}},
			})
			assertRefusal(t, c.name, err, RuleRouteMismatch)
		})
	}
}

func TestRoute_OffsetBoundary(t *testing.T) {
	// §11 item 4: 500 m per stop is the DEFAULT, so the boundary is inclusive.
	cases := []struct {
		name    string
		offsetM int64
		wantOK  bool
	}{
		{"exactly_at_limit", DefaultMaxDetourM, true},
		{"one_metre_over", DefaultMaxDetourM + 1, false},
		{"well_over", 4_000, false},
		{"zero_offset", 0, true},
		{"negative_offset", -1, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s := stops("B", 1_000, 6_000)
			s.PickupOffsetM = c.offsetM
			a, err := CheckJoin(10_000, DetourLimits{}, nil, s)
			if !c.wantOK {
				assertRefusal(t, c.name, err, RuleRouteMismatch)
				if a != nil && a.Feasible {
					t.Errorf("%s: assessment claims feasible next to an error", c.name)
				}
				return
			}
			if err != nil {
				t.Fatalf("%s: %v", c.name, err)
			}
			if !a.Feasible {
				t.Errorf("%s: assessment not feasible", c.name)
			}
			if a.MaxOffsetM != maxInt(0, c.offsetM) {
				t.Errorf("%s: MaxOffsetM = %d, want %d", c.name, a.MaxOffsetM, c.offsetM)
			}
			if a.Limits.MaxOffsetM != DefaultMaxDetourM || a.Limits.MaxDetourS != DefaultMaxDetourS {
				t.Errorf("%s: zero limits did not normalise to the defaults: %+v", c.name, a.Limits)
			}
		})
	}
	// The budget is per pool, so a dispatcher's tighter number must bite.
	tight := DetourLimits{MaxOffsetM: 120, MaxDetourS: 60}
	s := stops("B", 1_000, 6_000)
	s.PickupOffsetM = 400
	if _, err := CheckJoin(10_000, tight, nil, s); err == nil {
		t.Error("a 400 m offset passed a 120 m per-stop budget")
	}
	s2 := stops("B", 1_000, 6_000)
	s2.PickupOffsetM = 400
	if _, err := CheckJoin(10_000, DetourLimits{MaxOffsetM: 500, MaxDetourS: 300}, nil, s2); err != nil {
		t.Errorf("the default budget refused a 400 m offset: %v", err)
	}
}

// TestRoute_CumulativeDetourBreach is the case a per-candidate check misses: each
// join fits alone, the manifest does not fit together.
func TestRoute_CumulativeDetourBreach(t *testing.T) {
	first := stops("B", 1_000, 6_000)
	first.PickupDetourS, first.DropoffDetourS = 120, 80 // 200 s
	second := stops("C", 2_000, 9_000)
	second.PickupDetourS, second.DropoffDetourS = 90, 10 // 100 s

	// Alone, C fits the 300 s budget comfortably.
	if _, err := CheckJoin(10_000, DefaultDetourLimits(), nil, second); err != nil {
		t.Fatalf("C alone should fit: %v", err)
	}
	// B + C = 300 s exactly: still inside an inclusive budget.
	a, err := CheckJoin(10_000, DefaultDetourLimits(), []JoinStops{first}, second)
	if err != nil {
		t.Fatalf("300 s cumulative should fit the 300 s default: %v", err)
	}
	if a.TotalDetourS != 300 {
		t.Errorf("TotalDetourS = %d, want 300", a.TotalDetourS)
	}
	// One more second and the whole join is refused — this is the re-evaluation
	// after another join that T05 asks for.
	second.DropoffDetourS = 11
	if _, err := CheckJoin(10_000, DefaultDetourLimits(), []JoinStops{first}, second); err == nil {
		t.Fatal("301 s cumulative must breach the 300 s budget")
	} else if pe := AsError(err); pe.Code != CodeRouteInfeasible || pe.Rule != RuleRouteMismatch {
		t.Errorf("want ROUTE_MISMATCH/POOL_ROUTE_INFEASIBLE, got %+v", pe)
	} else if pe.Reason == "" {
		t.Error("breach must say which budget moved")
	}
	// A tighter per-pool budget must bite at the same place: B is 200 s, so a
	// 240 s pool has 40 s left for the candidate.
	third := stops("D", 5_500, 9_500)
	third.PickupDetourS, third.DropoffDetourS = 30, 10
	if _, err := CheckJoin(10_000, DetourLimits{MaxOffsetM: 500, MaxDetourS: 240}, []JoinStops{first}, third); err != nil {
		t.Errorf("240 s cumulative should fit a 240 s budget: %v", err)
	}
	third.DropoffDetourS = 11
	if _, err := CheckJoin(10_000, DetourLimits{MaxOffsetM: 500, MaxDetourS: 240}, []JoinStops{first}, third); err == nil {
		t.Error("241 s cumulative passed a 240 s pool budget")
	}
}

func TestRoute_StopOrder(t *testing.T) {
	// A drop-off must never be reordered ahead of its own pickup, and a
	// commuter who alights where the next boards keeps both at that metre.
	manifest := []JoinStops{
		{RiderID: "B", PickupM: 6_000, DropoffM: 9_000},
		{RiderID: "C", PickupM: 2_000, DropoffM: 6_000},
	}
	a, err := AssessRoute(10_000, DefaultDetourLimits(), manifest)
	if err != nil {
		t.Fatal(err)
	}
	want := []RouteStop{
		{RiderID: "C", Kind: StopPickup, ProjectedM: 2_000},
		{RiderID: "C", Kind: StopDropoff, ProjectedM: 6_000},
		{RiderID: "B", Kind: StopPickup, ProjectedM: 6_000},
		{RiderID: "B", Kind: StopDropoff, ProjectedM: 9_000},
	}
	if len(a.Stops) != len(want) {
		t.Fatalf("%d stops, want %d", len(a.Stops), len(want))
	}
	for i, w := range want {
		got := a.Stops[i]
		if got.RiderID != w.RiderID || got.Kind != w.Kind || got.ProjectedM != w.ProjectedM {
			t.Errorf("stop %d = %+v, want %+v", i, got, w)
		}
	}
	if a.Joiners != 2 {
		t.Errorf("Joiners = %d, want 2", a.Joiners)
	}
}

func TestRoute_AssessRouteRefusesBadManifest(t *testing.T) {
	if _, err := AssessRoute(0, DefaultDetourLimits(), nil); AsError(err).Rule != RuleInvalidNumber {
		t.Errorf("zero route length: %v", err)
	}
	if _, err := AssessRoute(10_000, DefaultDetourLimits(), []JoinStops{{RiderID: "B", PickupM: 7_000, DropoffM: 7_000}}); err == nil {
		t.Error("zero-length manifest leg was accepted")
	}
	// The candidate's stops are checked, not just the existing manifest's.
	if _, err := CheckJoin(10_000, DefaultDetourLimits(), []JoinStops{stops("B", 0, 5_000)}, stops("C", 9_000, 3_000)); err == nil {
		t.Error("reversed candidate leg was accepted")
	}
}

func TestRoute_JoinWindow(t *testing.T) {
	// §11 item 5: min(10 min, ETA - 3 min).
	for _, c := range []struct {
		etaS, want int64
	}{
		{0, JoinWindowCapSeconds}, // unknown ETA → the cap, not an instant close
		{-1, JoinWindowCapSeconds},
		{120, 0}, // the driver must leave now
		{180, 0},
		{181, 1},
		{300, 120},
		{600, 420},
		{900, JoinWindowCapSeconds},
		{3_600, JoinWindowCapSeconds},
	} {
		if got := JoinWindowSeconds(c.etaS); got != c.want {
			t.Errorf("JoinWindowSeconds(%d) = %d, want %d", c.etaS, got, c.want)
		}
	}
}

func maxInt(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}
