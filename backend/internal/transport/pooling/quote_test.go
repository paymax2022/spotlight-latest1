package pooling

import (
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"os"
	"path/filepath"
	"sort"
	"testing"
)

// ─── fixture plumbing ───────────────────────────────────────────────────────
// The fixtures are the requirements (design D-11). Discovery walks up from the
// test's working directory to the repo root; a missing fixture is a fatal error,
// never a skip — a skipped replay turns a red money test into a green lie.

const (
	goldenRel = "contracts/fixtures/ride-pooling-golden.json"
	sweepRel  = "contracts/fixtures/ride-pooling-sweep.json"
)

func fixturePath(t *testing.T, rel string) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	for i := 0; i < 10; i++ {
		candidate := filepath.Join(dir, rel)
		if _, statErr := os.Stat(candidate); statErr == nil {
			return candidate
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	t.Fatalf("fixture %s not found walking up from the test working directory; "+
		"run `go test` inside the repo (never skip a missing fixture)", rel)
	return ""
}

func loadJSON(t *testing.T, rel string, into any) {
	t.Helper()
	b, err := os.ReadFile(fixturePath(t, rel))
	if err != nil {
		t.Fatalf("read %s: %v", rel, err)
	}
	if err := json.Unmarshal(b, into); err != nil {
		t.Fatalf("parse %s: %v", rel, err)
	}
}

type fxRider struct {
	Start int64 `json:"start"`
	End   int64 `json:"end"`
}

type fxInput struct {
	Solo          int64     `json:"solo"`
	Length        int64     `json:"length"`
	CommissionBps int64     `json:"commissionBps"`
	BonusBps      *int64    `json:"bonusBps"`
	Riders        []fxRider `json:"riders"`
}

type fxFare struct {
	ID      string `json:"id"`
	Initial int64  `json:"initial"`
	Base    int64  `json:"base"`
	Bonus   int64  `json:"bonus"`
	Due     int64  `json:"due"`
}

type fxOutput struct {
	Primary int64    `json:"primary"`
	Fares   []fxFare `json:"fares"`
	Gross   int64    `json:"gross"`
	Fee     int64    `json:"fee"`
	Net     int64    `json:"net"`
	Error   string   `json:"error"`
}

type fxCase struct {
	Name   string   `json:"name"`
	Input  fxInput  `json:"input"`
	Output fxOutput `json:"output"`
}

type golden struct {
	Meta struct {
		Rounding   string   `json:"rounding"`
		Invariants []string `json:"invariants"`
	} `json:"meta"`
	Sweep struct {
		Iterations               int   `json:"iterations"`
		Counted                  int   `json:"counted"`
		ShareInvariantViolations int   `json:"shareInvariantViolations"`
		GrossInvariantViolations int   `json:"grossInvariantViolations"`
		Checksum                 int64 `json:"checksum"`
	} `json:"sweep"`
	Quotes []fxCase `json:"quotes"`
	Matrix []fxCase `json:"matrix"`
}

func loadGolden(t *testing.T) *golden {
	t.Helper()
	var g golden
	loadJSON(t, goldenRel, &g)
	if len(g.Quotes) != 9 {
		t.Fatalf("%s: expected 9 quotes rows, got %d", goldenRel, len(g.Quotes))
	}
	if len(g.Matrix) != 11 {
		t.Fatalf("%s: expected 11 matrix rows, got %d", goldenRel, len(g.Matrix))
	}
	if g.Sweep.Checksum != 1488749885 {
		t.Fatalf("%s: sweep.checksum is %d, want the recorded 1488749885", goldenRel, g.Sweep.Checksum)
	}
	return &g
}

// inputFor turns a fixture case into the engine's input. Joiners are APPROVED:
// the reference's quote() only ever sees the admitted set.
func inputFor(in fxInput) QuoteInput {
	qi := QuoteInput{
		FareKobo: in.Solo, RouteLengthM: in.Length,
		CommissionBps: in.CommissionBps, PrimaryRiderID: "A",
	}
	if in.BonusBps != nil {
		qi.BonusBps = *in.BonusBps
	}
	for _, r := range in.Riders {
		qi.Joiners = append(qi.Joiners, Leg{
			RiderID: fmt.Sprintf("R%d", len(qi.Joiners)+1), State: StateApproved,
			PickupM: r.Start, DropoffM: r.End,
		})
	}
	return qi
}

// assertCase replays one fixture row with per-field equality. No aggregate
// shortcut: two cancelling tie-break errors pass a sum and fail this.
func assertCase(t *testing.T, label string, in fxInput, want fxOutput) {
	t.Helper()
	got, err := Quote(inputFor(in))
	if err != nil {
		t.Fatalf("%s: Quote() returned %v, want a result", label, err)
	}
	compareQuote(t, label, got, in, want)
}

// compareQuote is the shared per-field replay used by both fixtures and by the
// pool trace, so a bill asserted in rejections_test.go is checked exactly as
// strictly as one in the quotes table.
func compareQuote(t *testing.T, label string, got *QuoteResult, in fxInput, want fxOutput) {
	t.Helper()
	if got.PrimaryDueKobo != want.Primary {
		t.Errorf("%s: primary = %d, want %d", label, got.PrimaryDueKobo, want.Primary)
	}
	if len(got.JoinerDueKobo) != len(want.Fares) {
		t.Fatalf("%s: %d joiner dues, want %d fares", label, len(got.JoinerDueKobo), len(want.Fares))
	}
	for i, w := range want.Fares {
		p := got.Participants[i+1]
		if p.Role != RoleJoiner {
			t.Fatalf("%s: participant %d role = %s, want joiner", label, i+1, p.Role)
		}
		if w.ID != "" && p.RiderID != w.ID {
			t.Errorf("%s: fare[%d] id = %s, want %s", label, i, p.RiderID, w.ID)
		}
		if p.InitialKobo != w.Initial {
			t.Errorf("%s: fare[%d].initial = %d, want %d", label, i, p.InitialKobo, w.Initial)
		}
		if p.ShareKobo != w.Base {
			t.Errorf("%s: fare[%d].base = %d, want %d", label, i, p.ShareKobo, w.Base)
		}
		if p.BonusKobo != w.Bonus {
			t.Errorf("%s: fare[%d].bonus = %d, want %d", label, i, p.BonusKobo, w.Bonus)
		}
		if p.DueKobo != w.Due {
			t.Errorf("%s: fare[%d].due = %d, want %d", label, i, p.DueKobo, w.Due)
		}
		if p.DueKobo != p.ShareKobo+p.BonusKobo {
			t.Errorf("%s: fare[%d] base+bonus != due", label, i)
		}
		if in.Riders[i].End-in.Riders[i].Start != p.TravelledM {
			t.Errorf("%s: fare[%d].travelled = %d, want %d", label, i, p.TravelledM, in.Riders[i].End-in.Riders[i].Start)
		}
		if got.JoinerDueKobo[i] != w.Due {
			t.Errorf("%s: joinerDueKobo[%d] = %d, want %d", label, i, got.JoinerDueKobo[i], w.Due)
		}
	}
	if got.GrossKobo != want.Gross {
		t.Errorf("%s: gross = %d, want %d", label, got.GrossKobo, want.Gross)
	}
	if got.CommissionKobo != want.Fee {
		t.Errorf("%s: fee = %d, want %d", label, got.CommissionKobo, want.Fee)
	}
	if got.NetKobo != want.Net {
		t.Errorf("%s: net = %d, want %d", label, got.NetKobo, want.Net)
	}
	// meta.invariants, on the ENGINE's numbers rather than the fixture's.
	var baseSum, dueSum int64 = got.PrimaryDueKobo, got.PrimaryDueKobo
	for _, p := range got.Participants[1:] {
		if p.Contributes {
			baseSum += p.ShareKobo
			dueSum += p.DueKobo
		}
	}
	if baseSum != in.Solo {
		t.Errorf("%s: primary+Σbase = %d, want fare %d", label, baseSum, in.Solo)
	}
	if dueSum != want.Gross {
		t.Errorf("%s: primary+Σdue = %d, want gross %d", label, dueSum, want.Gross)
	}
	if want.Net != want.Gross-want.Fee {
		t.Errorf("%s: net != gross-fee", label)
	}
	if err := got.AssertInvariants(); err != nil {
		t.Errorf("%s: AssertInvariants: %v", label, err)
	}
	if got.Participants[0].BonusKobo != 0 {
		t.Errorf("%s: A carries a bonus of %d, want 0", label, got.Participants[0].BonusKobo)
	}
	if got.SoloReferenceKobo != in.Solo {
		t.Errorf("%s: soloReference = %d, want F %d", label, got.SoloReferenceKobo, in.Solo)
	}
}

// ─── replays ────────────────────────────────────────────────────────────────

func TestQuote_GoldenFixture(t *testing.T) {
	g := loadGolden(t)
	for _, row := range g.Quotes {
		t.Run("quotes/"+row.Name, func(t *testing.T) {
			if row.Output.Error != "" {
				t.Fatalf("fixture row %s expected an error (%s); this test only replays quotable rows", row.Name, row.Output.Error)
			}
			assertCase(t, row.Name, row.Input, row.Output)
		})
	}
	for i, row := range g.Matrix {
		label := fmt.Sprintf("matrix/%d_solo%d_len%d", i, row.Input.Solo, row.Input.Length)
		t.Run(label, func(t *testing.T) {
			if row.Output.Error != "" {
				t.Fatalf("fixture row %s expected an error (%s)", label, row.Output.Error)
			}
			assertCase(t, label, row.Input, row.Output)
		})
	}
}

// TestQuote_PendingAndDeclinedContributeNothing pins meta.invariants[4]: adding
// PENDING / DECLINED / WITHDRAWN / VOIDED rows must not move one kobo, and those
// rows must carry zero money in the output.
func TestQuote_PendingAndDeclinedContributeNothing(t *testing.T) {
	g := loadGolden(t)
	for _, row := range g.Quotes {
		if len(row.Input.Riders) == 0 {
			continue
		}
		t.Run(row.Name, func(t *testing.T) {
			in := inputFor(row.Input)
			clean, err := Quote(in)
			if err != nil {
				t.Fatal(err)
			}
			for _, st := range []MemberState{StatePending, StateDeclined, StateWithdrawn, StateVoided} {
				noisy := in
				noisy.Joiners = append(append([]Leg{}, in.Joiners...),
					Leg{RiderID: "ghost", State: st, PickupM: 0, DropoffM: in.RouteLengthM},
					// A history row with impossible stops must not be validated
					// either: it is not taking a seat.
					Leg{RiderID: "history", State: st, PickupM: 9000, DropoffM: 100})
				got, err := Quote(noisy)
				if err != nil {
					t.Fatalf("state %s: %v", st, err)
				}
				if got.PrimaryDueKobo != clean.PrimaryDueKobo || got.GrossKobo != clean.GrossKobo ||
					got.CommissionKobo != clean.CommissionKobo || got.NetKobo != clean.NetKobo {
					t.Fatalf("state %s changed the bill: %+v vs %+v", st, got, clean)
				}
				for _, p := range got.Participants {
					if p.Contributes {
						continue
					}
					if p.ShareKobo != 0 || p.BonusKobo != 0 || p.DueKobo != 0 || p.InitialKobo != 0 {
						t.Errorf("state %s: %s carries money %+v", st, p.RiderID, p)
					}
				}
				if got.Excluded != 2 || got.Contributing != len(row.Input.Riders) {
					t.Errorf("state %s: contributing %d excluded %d, want %d/%d",
						st, got.Contributing, got.Excluded, len(row.Input.Riders), 2)
				}
			}
		})
	}
}

// TestQuote_BonusDoesNotChangeAsThePoolGrows pins meta.invariants[5]: a joiner's
// bonus is 20% of their own initial charge, so approving someone later must not
// re-price an earlier joiner's bonus (only their base moves).
func TestQuote_BonusDoesNotChangeAsThePoolGrows(t *testing.T) {
	in := inputFor(fxInput{
		Solo: 1_000_000, Length: 10_000, CommissionBps: 500,
		Riders: []fxRider{{Start: 0, End: 5000}, {Start: 0, End: 3000}},
	})
	one, err := Quote(QuoteInput{
		FareKobo: in.FareKobo, RouteLengthM: in.RouteLengthM, CommissionBps: in.CommissionBps,
		PrimaryRiderID: "A", Joiners: in.Joiners[:1],
	})
	if err != nil {
		t.Fatal(err)
	}
	two, err := Quote(in)
	if err != nil {
		t.Fatal(err)
	}
	if one.Participants[1].BonusKobo != two.Participants[1].BonusKobo {
		t.Errorf("B's bonus moved with pool size: %d -> %d", one.Participants[1].BonusKobo, two.Participants[1].BonusKobo)
	}
	if one.Participants[1].ShareKobo == two.Participants[1].ShareKobo {
		t.Error("B's base should shrink when C joins")
	}
}

// TestQuote_Refusals covers the quote-level rejections in the fixture's
// `rejections` map plus the reference's input guards.
func TestQuote_Refusals(t *testing.T) {
	base := func(mut func(*QuoteInput)) QuoteInput {
		in := inputFor(fxInput{
			Solo: 1_000_000, Length: 10_000, CommissionBps: 500,
			Riders: []fxRider{{Start: 0, End: 5000}},
		})
		if mut != nil {
			mut(&in)
		}
		return in
	}
	cases := []struct {
		name string
		in   QuoteInput
		rule Rule
		code ErrorCode
	}{
		{"reversed_leg", base(func(i *QuoteInput) {
			i.Joiners[0] = Leg{RiderID: "B", State: StateApproved, PickupM: 5000, DropoffM: 2000}
		}),
			RuleRouteMismatch, CodeRouteInfeasible},
		{"zero_length", base(func(i *QuoteInput) {
			i.Joiners[0] = Leg{RiderID: "B", State: StateApproved, PickupM: 4000, DropoffM: 4000}
		}),
			RuleRouteMismatch, CodeRouteInfeasible},
		{"outside_route", base(func(i *QuoteInput) {
			i.Joiners[0] = Leg{RiderID: "B", State: StateApproved, PickupM: 0, DropoffM: 11000}
		}),
			RuleRouteMismatch, CodeRouteInfeasible},
		{"before_origin", base(func(i *QuoteInput) {
			i.Joiners[0] = Leg{RiderID: "B", State: StateApproved, PickupM: -1, DropoffM: 5000}
		}),
			RuleRouteMismatch, CodeRouteInfeasible},
		{"commission_over_10000bps", base(func(i *QuoteInput) { i.CommissionBps = 10001 }), RuleInvalidCommission, CodeRouteInfeasible},
		{"negative_commission", base(func(i *QuoteInput) { i.CommissionBps = -1 }), RuleInvalidNumber, CodeRouteInfeasible},
		{"invalid_bonus_rate", base(func(i *QuoteInput) { i.BonusBps = 1500 }), RuleInvalidBonus, CodeRouteInfeasible},
		{"zero_fare", base(func(i *QuoteInput) {
			i.FareKobo = 1
			i.Joiners = nil
			for k := 0; k < 9; k++ {
				i.Joiners = append(i.Joiners, Leg{RiderID: fmt.Sprintf("R%d", k), State: StateApproved, PickupM: 0, DropoffM: 10000})
			}
		}), RuleZeroFare, CodeRouteInfeasible},
		{"zero_fare_share", base(func(i *QuoteInput) { i.FareKobo = 0 }), RuleInvalidNumber, CodeRouteInfeasible},
		{"route_length_zero", base(func(i *QuoteInput) { i.RouteLengthM = 0 }), RuleInvalidNumber, CodeRouteInfeasible},
		{"too_many_joiners", base(func(i *QuoteInput) {
			i.FareKobo = 1_000_000_000
			i.Joiners = nil
			for k := 0; k <= MaxJoiners; k++ {
				i.Joiners = append(i.Joiners, Leg{RiderID: fmt.Sprintf("R%d", k), State: StateApproved, PickupM: 0, DropoffM: 10000})
			}
		}), RuleInvalidNumber, CodeRouteInfeasible},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := Quote(c.in)
			if err == nil {
				t.Fatalf("want %s, got no error", c.rule)
			}
			pe := AsError(err)
			if pe.Rule != c.rule {
				t.Errorf("rule = %q, want %q (%v)", pe.Rule, c.rule, err)
			}
			if pe.Code != c.code {
				t.Errorf("code = %q, want %q", pe.Code, c.code)
			}
			if pe.Status != c.code.HTTPStatus() {
				t.Errorf("status = %d, want %d", pe.Status, c.code.HTTPStatus())
			}
			if body := pe.Body(); body["code"] != string(c.code) || body["error"] == "" {
				t.Errorf("body = %v", body)
			}
		})
	}
}

// TestQuote_CommissionAppliesOnceToGross is the T09-adjacent money-shape guard:
// §5 says commission is applied ONCE to gross, never per share. Feeing each leg
// separately and summing is a one-line refactor away, so the test asserts the
// engine's fee equals the once-on-gross value everywhere AND that the two
// methods genuinely disagree on the rows where they disagree — otherwise this
// test would prove nothing.
func TestQuote_CommissionAppliesOnceToGross(t *testing.T) {
	g := loadGolden(t)
	rows := append(append([]fxCase{}, g.Quotes...), g.Matrix...)
	var discriminating int
	for _, row := range rows {
		got, err := Quote(inputFor(row.Input))
		if err != nil {
			t.Fatal(err)
		}
		once, err := Prorate(got.GrossKobo, row.Input.CommissionBps, BpsDenominator)
		if err != nil {
			t.Fatal(err)
		}
		if got.CommissionKobo != once {
			t.Errorf("%s: fee %d != half-up(gross %d * %d bps) = %d",
				row.Name, got.CommissionKobo, got.GrossKobo, row.Input.CommissionBps, once)
		}
		var perLeg int64
		for _, p := range got.Participants {
			if !p.Contributes {
				continue
			}
			v, err := Prorate(p.DueKobo, row.Input.CommissionBps, BpsDenominator)
			if err != nil {
				t.Fatal(err)
			}
			perLeg += v
		}
		if perLeg != once {
			discriminating++
		}
		if got.CommissionKobo == perLeg && perLeg != once {
			t.Fatalf("%s: unreachable", row.Name)
		}
	}
	if discriminating != 3 {
		t.Errorf("expected 3 fixture rows where per-leg fees drift from the once-on-gross fee, got %d", discriminating)
	}
}

// ─── the float guard ────────────────────────────────────────────────────────
// Someone will eventually try to "simplify" Prorate to
// math.Round(float64(a) * n / d). This test pins why they cannot: it shows the
// float path agrees on every realistic case (so nobody claims the integer path
// is defensive theatre) and diverges by real kobo on documented large ones,
// where the exact rational value proves which side is wrong.

func floatInitial(fare, travelled, routeM int64) int64 {
	return int64(math.Round(float64(fare) * float64(travelled) / float64(routeM)))
}

func floatFee(gross, bps int64) int64 {
	return int64(math.Round(float64(gross) * float64(bps) / float64(BpsDenominator)))
}

func floatShare(fare int64, ds []int64, idx int) int64 {
	var s int64
	for _, d := range ds {
		s += d
	}
	vals := make([]float64, len(ds))
	floors := make([]int64, len(ds))
	for i, d := range ds {
		vals[i] = float64(fare) * float64(d) / float64(s)
		floors[i] = int64(math.Floor(vals[i]))
	}
	order := make([]int, len(ds))
	for i := range order {
		order[i] = i
	}
	for i := 1; i < len(order); i++ {
		for j := i; j > 0; j-- {
			a, b := order[j], order[j-1]
			fa, fb := vals[a]-math.Floor(vals[a]), vals[b]-math.Floor(vals[b])
			if fa > fb || (fa == fb && a < b) {
				order[j], order[j-1] = order[j-1], order[j]
				continue
			}
			break
		}
	}
	var assigned int64
	for _, f := range floors {
		assigned += f
	}
	res := append([]int64{}, floors...)
	for _, i := range order[:int(fare-assigned)] {
		res[i]++
	}
	return res[idx]
}

// exactHalfUp recomputes a/b with rational arithmetic and rounds half-up, an
// independent path from mulDivHalfUp's quotient/remainder test.
func exactHalfUp(t *testing.T, a, n, d int64) int64 {
	t.Helper()
	num := new(big.Int).Mul(big.NewInt(a), big.NewInt(n))
	r := new(big.Rat).SetFrac(num, big.NewInt(d))
	shifted := new(big.Rat).Add(r, new(big.Rat).SetFrac64(1, 2))
	q := new(big.Int).Quo(shifted.Num(), shifted.Denom())
	if !q.IsInt64() {
		t.Fatalf("exact reference exceeded int64")
	}
	return q.Int64()
}

func TestQuote_RoundingGuard_FloatAgreesOnlyWhereDocumented(t *testing.T) {
	// (1) Where they agree: every fixture row, at today's magnitudes.
	g := loadGolden(t)
	for _, row := range append(append([]fxCase{}, g.Quotes...), g.Matrix...) {
		for i, r := range row.Input.Riders {
			d := r.End - r.Start
			want := row.Output.Fares[i].Initial
			if got := floatInitial(row.Input.Solo, d, row.Input.Length); got != want {
				t.Errorf("unexpected float divergence on fixture row %s fare %d: float %d, fixture %d",
					row.Name, i, got, want)
			}
		}
		if got := floatFee(row.Output.Gross, row.Input.CommissionBps); got != row.Output.Fee {
			t.Errorf("unexpected float divergence on fee for %s: float %d, fixture %d", row.Name, got, row.Output.Fee)
		}
	}

	// (2) Where they must agree and do: the pinned primitive on a small case.
	if v, err := Prorate(199999, 4938, 9876); err != nil || v != 100000 {
		t.Errorf("Prorate(199999,4938,9876) = %d,%v; want 100000 (matrix row 1's half-up initial)", v, err)
	}

	// (3) Where the float path is WRONG and the integer path is right.
	type divergence struct {
		label                   string
		fare, travelled, routeM int64
	}
	for _, c := range []divergence{
		{"initial at the int64 ceiling", 840_155_954_798_992, 12_999, 18_911},
		{"initial, 2 kobo of drift", 6_252_091_547_968_286, 14_603, 18_939},
	} {
		exact := exactHalfUp(t, c.fare, c.travelled, c.routeM)
		fl := floatInitial(c.fare, c.travelled, c.routeM)
		got, err := Prorate(c.fare, c.travelled, c.routeM)
		if err != nil {
			t.Errorf("%s: Prorate: %v", c.label, err)
			continue
		}
		if got != exact {
			t.Errorf("%s: Prorate = %d, exact rational = %d", c.label, got, exact)
		}
		if fl == exact {
			t.Errorf("%s: this case was supposed to prove the float path drifts; both give %d", c.label, exact)
		}
		t.Logf("%s: exact %d, float64 %d (delta %d kobo)", c.label, exact, fl, fl-exact)
	}

	// (4) The same for the largest-remainder tie-break: float remainders are not
	// comparable, so the odd kobo lands on the wrong rider.
	fare := int64(5_042_739_884_551_456)
	ds := []int64{18209, 17223, 12255}
	want := exactSplit(t, fare, ds)
	shares, err := SplitFare(fare, ds)
	if err != nil {
		t.Fatal(err)
	}
	var sum int64
	for _, s := range shares {
		sum += s
	}
	if sum != fare {
		t.Errorf("SplitFare lost kobo: Σ=%d fare=%d", sum, fare)
	}
	for i := range ds {
		if shares[i] != want[i] {
			t.Errorf("split[%d]: engine %d, exact rational %d — the engine left the fare", i, shares[i], want[i])
		}
		if fl := floatShare(fare, ds, i); fl != want[i] {
			t.Logf("split[%d]: engine %d, float64 %d — the float path reallocates the odd kobo", i, shares[i], fl)
		}
	}
	if floatShare(fare, ds, 0) == shares[0] || floatShare(fare, ds, 2) == shares[2] {
		t.Error("expected the float share to differ at index 0 and 2; this case stopped proving anything")
	}
}

// exactSplit apportions fare across ds with big.Rat, independently of
// SplitFare's big.Int path: floor each exact share, then hand the residual kobo
// to the largest fractional parts, ties to the earlier index.
func exactSplit(t *testing.T, fare int64, ds []int64) []int64 {
	t.Helper()
	total := new(big.Int).SetInt64(0)
	for _, d := range ds {
		total.Add(total, big.NewInt(d))
	}
	type part struct {
		i     int
		floor int64
		rem   *big.Rat
	}
	parts := make([]part, len(ds))
	var assigned int64
	order := make([]int, len(ds))
	for i, d := range ds {
		order[i] = i
		v := new(big.Rat).SetFrac(new(big.Int).Mul(big.NewInt(fare), big.NewInt(d)), total)
		floored := new(big.Int).Quo(v.Num(), v.Denom()) // v >= 0
		rem := new(big.Rat).Sub(v, new(big.Rat).SetInt(floored))
		parts[i] = part{i: i, floor: floored.Int64(), rem: rem}
		assigned += floored.Int64()
	}
	residual := fare - assigned
	sort.SliceStable(order, func(a, b int) bool {
		c := parts[order[a]].rem.Cmp(parts[order[b]].rem)
		if c == 0 {
			return parts[order[a]].i < parts[order[b]].i
		}
		return c > 0
	})
	out := make([]int64, len(ds))
	for _, p := range parts {
		out[p.i] = p.floor
	}
	for _, i := range order[:int(residual)] {
		out[i]++
	}
	return out
}
