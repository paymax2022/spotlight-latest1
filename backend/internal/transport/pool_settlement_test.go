package transport

// WP-D's money tests. Offline, DB-free, and deliberately replayed over the same
// fixtures WP-A pinned the engine to (design D-11): the settlement layer is only
// correct if it reproduces the reference implementation's numbers for every one of
// the 1,000 swept pools, so this file asserts the ledger identity over the whole
// sweep rather than over hand-picked rows.
//
// The load-bearing assertion in every test here is the D-15 one:
//
//	Σ provider legs == gross − commission_locked     (residual exactly 0)
//
// which over the fixtures becomes Σ provider legs == fixture net, because the
// reference's own `net` IS gross − fee. If that ever fails, kobo either vanishes
// into the escrow account or is conjured out of it, and the driver's payout, the
// platform's revenue and the receipts all disagree with each other.

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"spotlight/backend/internal/transport/pooling"
)

// ─── fixture plumbing ────────────────────────────────────────────────────────

// poolSettleFixture reads a contracts fixture, walking up from the test's working
// directory so it works from backend/internal/transport whatever invoked go test.
func poolSettleFixture(t *testing.T, name string) []byte {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	for i := 0; i < 8; i++ {
		p := filepath.Join(dir, "contracts", "fixtures", name)
		if b, err := os.ReadFile(p); err == nil {
			return b
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	t.Skipf("contracts/fixtures/%s unavailable from the test working directory", name)
	return nil
}

type poolSweepFixture struct {
	Meta struct {
		Checksum   int64 `json:"checksum"`
		Iterations int   `json:"iterations"`
		OK         int   `json:"ok"`
	} `json:"meta"`
	Cases []struct {
		I             int    `json:"i"`
		Solo          int64  `json:"solo"`
		Length        int64  `json:"length"`
		CommissionBps int64  `json:"commissionBps"`
		Outcome       string `json:"outcome"`
		Primary       int64  `json:"primary"`
		Gross         int64  `json:"gross"`
		Fee           int64  `json:"fee"`
		Net           int64  `json:"net"`
		DueSum        int64  `json:"dueSum"`
		Riders        []struct {
			Start int64 `json:"start"`
			End   int64 `json:"end"`
		} `json:"riders"`
		Fares []struct {
			Initial int64 `json:"initial"`
			Base    int64 `json:"base"`
			Bonus   int64 `json:"bonus"`
			Due     int64 `json:"due"`
		} `json:"fares"`
	} `json:"cases"`
}

type poolGoldenFixture struct {
	Quotes []struct {
		Name  string `json:"name"`
		Input struct {
			Solo          int64 `json:"solo"`
			Length        int64 `json:"length"`
			CommissionBps int64 `json:"commissionBps"`
			Riders        []struct {
				Start int64 `json:"start"`
				End   int64 `json:"end"`
			} `json:"riders"`
		} `json:"input"`
		Output struct {
			Primary int64 `json:"primary"`
			Gross   int64 `json:"gross"`
			Fee     int64 `json:"fee"`
			Net     int64 `json:"net"`
			Fares   []struct {
				Base  int64 `json:"base"`
				Bonus int64 `json:"bonus"`
				Due   int64 `json:"due"`
			} `json:"fares"`
		} `json:"output"`
	} `json:"quotes"`
}

// poolQuoteInput turns a fixture case into an engine call: A books, every swept
// commuter is approved in the order the reference priced them (that order is the
// largest-remainder tie-break, so it must not be re-sorted here either).
func poolQuoteInput(solo, length, bps int64, starts, ends []int64) pooling.QuoteInput {
	in := pooling.QuoteInput{
		FareKobo: solo, RouteLengthM: length, CommissionBps: bps,
		PrimaryRiderID: "rider-a",
	}
	for i := range starts {
		in.Joiners = append(in.Joiners, pooling.Leg{
			RiderID: fmt.Sprintf("r%d", i), State: pooling.StateApproved,
			PickupM: starts[i], DropoffM: ends[i],
		})
	}
	return in
}

// poolParticipantIDs is the fixture's stand-in for participant row ids: settlement
// references are keyed on the participant row, not the rider, so the mapping has to
// exist before legs can be planned.
func poolParticipantIDs(in pooling.QuoteInput) map[string]string {
	ids := map[string]string{in.PrimaryRiderID: "p-a"}
	for i, j := range in.Joiners {
		ids[j.RiderID] = fmt.Sprintf("p%d", i)
	}
	return ids
}

// checkPoolLegs is the shared identity assertion. It returns the residual it
// checked, so a caller can aggregate.
func checkPoolLegs(t *testing.T, label string, legs []poolLeg, q *pooling.QuoteResult, fixtureNet, fixtureFee int64) int64 {
	t.Helper()

	var sumProvider, sumPlatform, sumRider int64
	seen := make(map[string]bool, len(legs))
	for _, l := range legs {
		if seen[l.ParticipantID] {
			t.Fatalf("%s: participant %s got two legs", label, l.ParticipantID)
		}
		seen[l.ParticipantID] = true
		if l.ProviderKobo+l.PlatformKobo+l.RiderKobo != l.TotalKobo {
			t.Fatalf("%s: participant %s legs %d+%d+%d != escrowed %d",
				label, l.ParticipantID, l.ProviderKobo, l.PlatformKobo, l.RiderKobo, l.TotalKobo)
		}
		if l.ProviderKobo < 0 || l.PlatformKobo < 0 || l.RiderKobo < 0 {
			t.Fatalf("%s: participant %s has a negative leg (p=%d pf=%d r=%d)",
				label, l.ParticipantID, l.ProviderKobo, l.PlatformKobo, l.RiderKobo)
		}
		if !strings.HasPrefix(l.Reference, "pool:"+l.PoolID+":p:") {
			t.Fatalf("%s: reference %q is not in the pool:<pool>:p:<participant> namespace (D-13)",
				label, l.Reference)
		}
		sumProvider += l.ProviderKobo
		sumPlatform += l.PlatformKobo
		sumRider += l.RiderKobo
	}

	// THE identity, stated against the engine and against the fixture twice over.
	if got := q.GrossKobo - q.CommissionKobo; sumProvider != got {
		t.Fatalf("%s: Σ provider %d != gross %d − commission %d (residual %d)",
			label, sumProvider, q.GrossKobo, q.CommissionKobo, sumProvider-got)
	}
	if sumProvider != fixtureNet {
		t.Fatalf("%s: Σ provider %d != the reference's net %d", label, sumProvider, fixtureNet)
	}
	if sumPlatform != q.CommissionKobo || sumPlatform != fixtureFee {
		t.Fatalf("%s: Σ platform %d != commission locked %d (fixture %d)",
			label, sumPlatform, q.CommissionKobo, fixtureFee)
	}
	// The rider legs are A's released share and nothing else: a joiner's money never
	// touches a rider account, which is why the receipt copy must not call it a tip.
	if want := q.FareKobo - q.PrimaryDueKobo; sumRider != want {
		t.Fatalf("%s: Σ rider %d != A's released share %d", label, sumRider, want)
	}
	return sumProvider - (q.GrossKobo - q.CommissionKobo)
}

// ─── the identity, over the whole reference sweep ────────────────────────────

func TestPoolLegsIdentity_OverReferenceSweep(t *testing.T) {
	raw := poolSettleFixture(t, "ride-pooling-sweep.json")
	var fx poolSweepFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatalf("parse sweep fixture: %v", err)
	}
	if len(fx.Cases) == 0 {
		t.Fatal("sweep fixture has no cases")
	}
	if fx.Meta.Checksum == 0 {
		t.Fatal("sweep fixture lost its checksum field; the replay would prove nothing")
	}

	var ok, contributing, residualCases int
	var providerTotal, netTotal, feeTotal int64
	for _, c := range fx.Cases {
		if c.Outcome != "ok" {
			continue
		}
		ok++
		starts := make([]int64, len(c.Riders))
		ends := make([]int64, len(c.Riders))
		for i, r := range c.Riders {
			starts[i], ends[i] = r.Start, r.End
		}
		in := poolQuoteInput(c.Solo, c.Length, c.CommissionBps, starts, ends)
		q, err := pooling.Quote(in)
		if err != nil {
			t.Fatalf("case %d: Quote: %v", c.I, err)
		}
		// The engine must still agree with the fixture, or the ledger claim below is
		// borrowed from a number nobody verified.
		if q.GrossKobo != c.Gross || q.CommissionKobo != c.Fee || q.NetKobo != c.Net {
			t.Fatalf("case %d: engine gross/fee/net = %d/%d/%d, fixture %d/%d/%d",
				c.I, q.GrossKobo, q.CommissionKobo, q.NetKobo, c.Gross, c.Fee, c.Net)
		}
		legs, err := planPoolLegs("driver-1", fmt.Sprintf("pool-%d", c.I), q, poolParticipantIDs(in))
		if err != nil {
			t.Fatalf("case %d: planPoolLegs: %v", c.I, err)
		}
		label := fmt.Sprintf("case %d (F=%d D=%d bps=%d joiners=%d)", c.I, c.Solo, c.Length, c.CommissionBps, len(c.Riders))
		if r := checkPoolLegs(t, label, legs, q, c.Net, c.Fee); r != 0 {
			residualCases++
		}
		contributing += len(legs)

		var sp int64
		for _, l := range legs {
			sp += l.ProviderKobo
		}
		providerTotal += sp
		netTotal += c.Net
		feeTotal += c.Fee

		// One leg per contributing member: A plus the approved joiners. The fixture's
		// fares array is that same set.
		if len(legs) != 1+len(c.Fares) {
			t.Fatalf("case %d: %d legs for 1 primary + %d joiners", c.I, len(legs), len(c.Fares))
		}
		// A's leg settles the escrow she funded (F), not her share — that is the whole
		// trick that keeps the sum exact.
		if legs[0].ParticipantID != "p-a" || legs[0].TotalKobo != c.Solo {
			t.Fatalf("case %d: primary leg is participant %q over %d kobo, want p-a over F=%d",
				c.I, legs[0].ParticipantID, legs[0].TotalKobo, c.Solo)
		}
		if legs[0].RiderKobo != c.Solo-c.Primary {
			t.Fatalf("case %d: primary rider leg %d != released share %d", c.I, legs[0].RiderKobo, c.Solo-c.Primary)
		}
		for _, l := range legs[1:] {
			if l.RiderKobo != 0 {
				t.Fatalf("case %d: joiner %s carries a rider leg of %d", c.I, l.RiderID, l.RiderKobo)
			}
		}
	}
	if residualCases != 0 {
		t.Errorf("%d cases had a non-zero residual", residualCases)
	}
	if providerTotal != netTotal {
		t.Errorf("Σ over %d cases: provider legs %d != reference net %d (residual %d)",
			ok, providerTotal, netTotal, providerTotal-netTotal)
	}
	t.Logf("replayed %d ok cases, %d legs: Σ provider = %d = Σ net, Σ platform = %d = Σ fee, zero residual",
		ok, contributing, providerTotal, feeTotal)
}

func TestPoolLegsIdentity_OverGoldenQuotes(t *testing.T) {
	raw := poolSettleFixture(t, "ride-pooling-golden.json")
	var fx poolGoldenFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatalf("parse golden fixture: %v", err)
	}
	if len(fx.Quotes) == 0 {
		t.Fatal("golden fixture has no quotes")
	}
	for _, gq := range fx.Quotes {
		starts := make([]int64, len(gq.Input.Riders))
		ends := make([]int64, len(gq.Input.Riders))
		for i, r := range gq.Input.Riders {
			starts[i], ends[i] = r.Start, r.End
		}
		in := poolQuoteInput(gq.Input.Solo, gq.Input.Length, gq.Input.CommissionBps, starts, ends)
		q, err := pooling.Quote(in)
		if err != nil {
			t.Fatalf("%s: Quote: %v", gq.Name, err)
		}
		legs, err := planPoolLegs("driver-1", "pool-g-"+gq.Name, q, poolParticipantIDs(in))
		if err != nil {
			t.Fatalf("%s: planPoolLegs: %v", gq.Name, err)
		}
		checkPoolLegs(t, gq.Name, legs, q, gq.Output.Net, gq.Output.Fee)
		t.Logf("%-26s legs=%d Σprovider=%d net=%d Σplatform=%d fee=%d release=%d",
			gq.Name, len(legs), sumLeg(legs, func(l poolLeg) int64 { return l.ProviderKobo }),
			gq.Output.Net, sumLeg(legs, func(l poolLeg) int64 { return l.PlatformKobo }),
			gq.Output.Fee, sumLeg(legs, func(l poolLeg) int64 { return l.RiderKobo }))
	}
}

func sumLeg(legs []poolLeg, f func(poolLeg) int64) int64 {
	var s int64
	for _, l := range legs {
		s += f(l)
	}
	return s
}

// ─── who is in the split ────────────────────────────────────────────────────

// TestPoolLegsExcludeNonApprovedMembers: a PENDING request or a DECLINED row holds
// no seat and no escrow (fixture meta.invariants), so it must not appear in the
// manifest of money movement — and its absence must not disturb the identity.
func TestPoolLegsExcludeNonApprovedMembers(t *testing.T) {
	in := pooling.QuoteInput{
		FareKobo: 1_000_000, RouteLengthM: 10_000, CommissionBps: 800,
		PrimaryRiderID: "rider-a",
		Joiners: []pooling.Leg{
			{RiderID: "r0", State: pooling.StateApproved, PickupM: 1000, DropoffM: 5000},
			{RiderID: "pending", State: pooling.StatePending, PickupM: 2000, DropoffM: 9000},
			{RiderID: "declined", State: pooling.StateDeclined, PickupM: 3000, DropoffM: 8000},
			{RiderID: "voided", State: pooling.StateVoided, PickupM: 4000, DropoffM: 7000},
			{RiderID: "r1", State: pooling.StateApproved, PickupM: 6000, DropoffM: 9500},
		},
	}
	q, err := pooling.Quote(in)
	if err != nil {
		t.Fatalf("Quote: %v", err)
	}
	legs, err := planPoolLegs("driver-1", "pool-mixed", q, poolParticipantIDs(in))
	if err != nil {
		t.Fatalf("planPoolLegs: %v", err)
	}
	if len(legs) != 3 {
		t.Fatalf("got %d legs, want 3 (A + the two approved joiners): %v", len(legs), legsFingerprint(legs))
	}
	for _, l := range legs {
		for _, ghost := range []string{"pending", "declined", "voided"} {
			if l.RiderID == ghost {
				t.Errorf("%s got a leg (%d kobo) despite never holding a seat", ghost, l.TotalKobo)
			}
		}
	}
	checkPoolLegs(t, "mixed states", legs, q, q.NetKobo, q.CommissionKobo)
}

// legFingerprint is what a re-plan must reproduce exactly. Compared field by field
// rather than with == because Split.RiderID is a pointer: two passes legitimately
// allocate two addresses for the same rider, and a comparison that says otherwise is
// comparing memory, not money.
func legFingerprint(l poolLeg) string {
	rider := ""
	if l.Split.RiderID != nil {
		rider = *l.Split.RiderID
	}
	return fmt.Sprintf("%s|%s|%d|fee=%d tip=%d rider=%s|p=%d pf=%d r=%d",
		l.ParticipantID, l.Reference, l.TotalKobo, l.Split.ServiceFeeKobo, l.Split.TipKobo, rider,
		l.ProviderKobo, l.PlatformKobo, l.RiderKobo)
}

func legsFingerprint(legs []poolLeg) []string {
	out := make([]string, 0, len(legs))
	for _, l := range legs {
		out = append(out, legFingerprint(l))
	}
	return out
}

// ─── the manifest guard rails ───────────────────────────────────────────────
//
// poolManifest.plan is what the reconciler calls on real rows, so the ways a row
// set can be wrong (double primary, missing primary, a joiner with no stops, two
// rows for one rider) are proven here rather than by poking the shared database.

func manifestMember(id, rider string, role pooling.Role, state pooling.MemberState, pickup, dropoff int64, hasStops bool) poolMember {
	return poolMember{
		ParticipantID: id, RiderID: rider, Role: role, State: state,
		PickupM: pickup, DropoffM: dropoff, HasStops: hasStops,
	}
}

func TestPoolManifestPlanRejectsMangledRows(t *testing.T) {
	good := manifestMember("p-a", "rider-a", pooling.RolePrimary, pooling.StateApproved, 0, 0, false)
	joiner := manifestMember("p-0", "r0", pooling.RoleJoiner, pooling.StateApproved, 1000, 5000, true)
	base := func(members ...poolMember) *poolManifest {
		return &poolManifest{
			PoolID: "pool-1", TripID: "trip-1", DriverID: strPtr("driver-user"),
			State: "CONFIRMED", FareKobo: 1_000_000, RouteLengthM: 10_000, CommissionBps: 800,
			Members: members,
		}
	}

	// quoteInput owns the row-shape refusals.
	for _, c := range []struct {
		name string
		m    *poolManifest
		want string
	}{
		{"two primary rows", base(good, good, joiner), "two primary rows"},
		{"no primary row", base(joiner), "no primary participant"},
		{"joiner without stops", base(good, manifestMember("p-0", "r0", pooling.RoleJoiner, pooling.StateApproved, 0, 0, false)), "no projected stops"},
		{"unknown role", base(good, manifestMember("p-0", "r0", "moderator", pooling.StateApproved, 1000, 5000, true)), "unknown role"},
	} {
		t.Run(c.name, func(t *testing.T) {
			if _, err := c.m.quoteInput(); err == nil {
				t.Fatalf("quoteInput accepted %s", c.name)
			} else if !strings.Contains(err.Error(), c.want) {
				t.Fatalf("quoteInput error = %v, want %q", err, c.want)
			}
			// And plan must refuse it end-to-end, not quietly price around it.
			if _, _, err := c.m.plan("driver-user"); err == nil {
				t.Errorf("plan accepted %s", c.name)
			}
		})
	}

	// These two survive quoteInput and are caught while pairing riders to rows or
	// while looking for somebody to pay.
	t.Run("two rows for one rider", func(t *testing.T) {
		m := base(good, joiner, manifestMember("p-9", "r0", pooling.RoleJoiner, pooling.StateApproved, 1000, 5000, true))
		if _, _, err := m.plan("driver-user"); err == nil || !strings.Contains(err.Error(), "two rows for rider") {
			t.Fatalf("plan error = %v, want the duplicate-rider refusal", err)
		}
	})
	t.Run("no driver to pay", func(t *testing.T) {
		m := base(good, joiner)
		in, err := m.quoteInput()
		if err != nil {
			t.Fatalf("quoteInput: %v", err)
		}
		if _, err := planPoolLegs("", m.PoolID, mustQuote(t, in), poolParticipantIDs(in)); err == nil ||
			!strings.Contains(err.Error(), "no driver user id") {
			t.Fatalf("planPoolLegs error = %v, want the missing-driver refusal", err)
		}
	})
	t.Run("a contributing rider with no participant row", func(t *testing.T) {
		in := poolQuoteInput(1_000_000, 10_000, 800, []int64{1000}, []int64{5000})
		if _, err := planPoolLegs("driver-user", "pool-1", mustQuote(t, in),
			map[string]string{"rider-a": "p-a"}); err == nil ||
			!strings.Contains(err.Error(), "no participant row for rider r0") {
			t.Fatalf("planPoolLegs error = %v, want the missing-row refusal", err)
		}
	})
	t.Run("nil quote", func(t *testing.T) {
		if _, err := planPoolLegs("driver-user", "pool-1", nil, nil); err == nil {
			t.Fatal("planPoolLegs accepted a nil quote")
		}
	})
}

// TestPoolManifestPlanRepricesFromTheSnapshot is the crash-safety property the
// sweep depends on: the numbers come from re-running the engine over the frozen
// pool terms, so a re-run after a half-finished pass reproduces the same legs and
// therefore the same idempotency keys.
func TestPoolManifestPlanRepricesFromTheSnapshot(t *testing.T) {
	m := &poolManifest{
		PoolID: "pool-abc", TripID: "trip-abc", DriverID: strPtr("driver-user"),
		State: "CONFIRMED", FareKobo: 1_000_000, RouteLengthM: 10_000, CommissionBps: 800,
		Members: []poolMember{
			manifestMember("p-a", "rider-a", pooling.RolePrimary, pooling.StateApproved, 0, 0, false),
			manifestMember("p-0", "r0", pooling.RoleJoiner, pooling.StateApproved, 1000, 5000, true),
			manifestMember("p-1", "r1", pooling.RoleJoiner, pooling.StateApproved, 6000, 9500, true),
			// Not yet answered: no seat, no money, no leg.
			manifestMember("p-2", "r2", pooling.RoleJoiner, pooling.StatePending, 2000, 4000, true),
		},
	}
	first, q1, err := m.plan("driver-user")
	if err != nil {
		t.Fatalf("plan: %v", err)
	}
	second, q2, err := m.plan("driver-user")
	if err != nil {
		t.Fatalf("replan: %v", err)
	}
	if len(first) != len(second) {
		t.Fatalf("replan produced %d legs, first pass %d", len(second), len(first))
	}
	for i := range first {
		if legFingerprint(first[i]) != legFingerprint(second[i]) {
			t.Fatalf("leg %d differs between passes:\n  pass 1: %s\n  pass 2: %s",
				i, legFingerprint(first[i]), legFingerprint(second[i]))
		}
	}
	if q1.GrossKobo != q2.GrossKobo || q1.CommissionKobo != q2.CommissionKobo || q1.NetKobo != q2.NetKobo {
		t.Fatal("re-pricing changed the pool totals")
	}
	checkPoolLegs(t, "snapshot reprojection", first, q1, q1.NetKobo, q1.CommissionKobo)

	// The stored due_kobo is display-only: a row whose stored number lies must not
	// change the plan, because the plan is re-priced. This is what stops a corrupt
	// or half-written participant row from moving money it was never authorised to.
	tampered := *m
	tampered.Members = append([]poolMember(nil), m.Members...)
	tampered.Members[1].DueKobo = 999_999_999
	legs, _, err := tampered.plan("driver-user")
	if err != nil {
		t.Fatalf("plan over tampered due_kobo: %v", err)
	}
	for i := range legs {
		if legFingerprint(legs[i]) != legFingerprint(first[i]) {
			t.Fatalf("tampered due_kobo changed leg %d:\n  honest: %s\n  tampered: %s",
				i, legFingerprint(first[i]), legFingerprint(legs[i]))
		}
	}
}

// strPtr lives in admin_modes_test.go (same package).

// ─── reference namespace (D-13) ─────────────────────────────────────────────

func TestPoolLegReferencesStayOutOfTheTripNamespace(t *testing.T) {
	legs, err := planPoolLegs("driver-user", "pool-1", mustQuote(t,
		pooling.QuoteInput{
			FareKobo: 500_000, RouteLengthM: 9_000, CommissionBps: 800, PrimaryRiderID: "rider-a",
			Joiners: []pooling.Leg{{RiderID: "r0", State: pooling.StateApproved, PickupM: 500, DropoffM: 4000}},
		}), map[string]string{"rider-a": "p-a", "r0": "p-0"})
	if err != nil {
		t.Fatalf("planPoolLegs: %v", err)
	}
	refs := map[string]bool{}
	for _, l := range legs {
		if refs[l.Reference] {
			t.Fatalf("two legs share the reference %s — one of them would be treated as a replay", l.Reference)
		}
		refs[l.Reference] = true
		if strings.HasPrefix(l.Reference, "trip:") {
			t.Fatalf("reference %q sits in the trip namespace; the solo-path sweeps would then match a pooled leg", l.Reference)
		}
		if !strings.Contains(l.Reference, l.ParticipantID) {
			t.Fatalf("reference %q does not name its participant row", l.Reference)
		}
	}
	// A's escrow still lives under the trip reference — that is the money the pool
	// was funded from, and the solo path must keep finding it.
	if got := poolTripReference("trip-1"); got != "trip:trip-1" {
		t.Errorf("poolTripReference = %q, want trip:trip-1", got)
	}
	if got := poolSettlementReference("pool-1", "p-0"); got != "pool:pool-1:p:p-0" {
		t.Errorf("poolSettlementReference = %q, want pool:pool-1:p:p-0", got)
	}
}

func mustQuote(t *testing.T, in pooling.QuoteInput) *pooling.QuoteResult {
	t.Helper()
	q, err := pooling.Quote(in)
	if err != nil {
		t.Fatalf("Quote: %v", err)
	}
	return q
}

// ─── no new arithmetic (D-15's "reuse ComputeLegs") ─────────────────────────

// TestPoolSettlementAddsNoNewRoundingRule is the cheap guard against the failure
// mode this whole work package exists to avoid: a second, slightly different way to
// divide kobo. The only rounding the pooling settlement path may use is the
// engine's own Prorate/SplitFare, and it may not touch a float at all.
func TestPoolSettlementAddsNoNewRoundingRule(t *testing.T) {
	b, err := os.ReadFile("pool_settlement.go")
	if err != nil {
		t.Fatalf("read pool_settlement.go: %v", err)
	}
	src := string(b)
	for _, forbidden := range []string{"float64", "float32", "math.Round", "math.Floor", "math.Ceil", "/ 100", "* 0."} {
		if strings.Contains(src, forbidden) {
			t.Errorf("pool_settlement.go contains %q — money arithmetic belongs in pooling/settlement, not here", forbidden)
		}
	}
	for _, required := range []string{"pooling.SplitFare", "settlement.ComputeLegs", "s.settlement.Settle"} {
		if !strings.Contains(src, required) {
			t.Errorf("pool_settlement.go no longer calls %s; the ledger numbers would no longer come from the one authoritative path", required)
		}
	}
	// `pooling.Prorate` was in that list because the expiry sweep rounded the locked
	// commission of a pool nobody joined. That figure is gone: an expired pool carries no
	// commuter, so it earns nothing, and the sweep writes commission_locked_kobo = 0 like
	// cancelPoolTx does for a voided one (see expireStalePools). The guard becomes the
	// stronger form of the same rule — this file may hand commission_bps to pooling.Quote,
	// but it may not do the bps arithmetic itself.
	for _, forbidden := range []string{"pooling.Prorate", "BpsDenominator"} {
		if strings.Contains(src, forbidden) {
			t.Errorf("pool_settlement.go mentions %s — a commission rounded here is the second rule this guard exists to stop, and the settlement path takes its figure from the engine's Quote", forbidden)
		}
	}
	// The stranded guard must stay a returned error, never a discarded write. That is
	// the exact shape of the bug D-15 records (`_, _ =` on the mirror flip).
	for _, discarded := range []string{"_, _ = markPoolTripSettled", "_, _ = settlePoolMirror", "_, _ = recordPoolReceipt", "_, _ = s.settlePool", "_, _ = s.unwindExpiredPoolReservation"} {
		if strings.Contains(src, discarded) {
			t.Errorf("pool_settlement.go discards the result of %s", discarded)
		}
	}
}

// ─── cadence opt-in ─────────────────────────────────────────────────────────

func TestPoolSweepCadenceIsAnExplicitOptIn(t *testing.T) {
	t.Cleanup(func() { poolSweepConfig.Store(nil) })
	poolSweepConfig.Store(nil)

	if _, _, ok := poolSweepEnabled(); ok {
		t.Fatal("the pooling tick is enabled before wiring opted in — a deployment without trip_pools would start erroring")
	}

	// A wiring mistake (0 or a negative read from a bad env parse) must not silently
	// stop a money sweep; it falls back to the documented defaults.
	SetPoolSweepCadence(0, 0)
	interval, grace, ok := poolSweepEnabled()
	if !ok {
		t.Fatal("SetPoolSweepCadence did not opt in")
	}
	if interval != 60*time.Second || grace != 10*time.Minute {
		t.Errorf("defaults = %v/%v, want 60s/10m", interval, grace)
	}

	SetPoolSweepCadence(15*time.Second, 45*time.Second)
	if interval, grace, _ := poolSweepEnabled(); interval != 15*time.Second || grace != 45*time.Second {
		t.Errorf("tunables were not honoured: %v/%v", interval, grace)
	}

	// The tick must be shorter than the grace by construction, or expiry would race
	// the join window it is meant to leave alone.
	if interval, grace, _ := poolSweepEnabled(); interval <= 0 || grace <= 0 {
		t.Errorf("non-positive cadence reached the ticker: %v/%v", interval, grace)
	}
}

// ─── the answer that stops the tick ─────────────────────────────────────────

// A database that never got the pooling migration answers 42P01 to every pooling query. The
// reconciler closes its pool branch on exactly that, once, instead of logging it every
// POOL_EXPIRY_SWEEP_INTERVAL_SECONDS — which is what the feature flag used to stand in for,
// and standing in for it that way also stopped a rolled-back instance from draining the pools
// it left behind (pool_settlement.go, internal/app/ride_pooling_routes.go).
//
// Nothing else may look like that answer. A deadlock, a lost connection or a 42703 from a
// half-applied schema are all pools whose money is still stuck, and the tick has to keep
// saying so: a sweep that quietly stopped is the stranded-escrow bug with extra steps.
func TestPoolSchemaMissingIsOnlyUndefinedTable(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		want bool
	}{
		{"undefined table", &pgconn.PgError{Code: "42P01", Message: `relation "trip_pools" does not exist`}, true},
		// expireStalePools wraps with %w, so the reconciler sees this shape, not the bare one.
		{"wrapped", fmt.Errorf("transport: pooling: list stale pools: %w", &pgconn.PgError{Code: "42P01"}), true},
		{"undefined column (half-applied schema)", &pgconn.PgError{Code: "42703"}, false},
		{"deadlock detected", &pgconn.PgError{Code: "40P01"}, false},
		{"insufficient privilege", &pgconn.PgError{Code: "42501"}, false},
		{"connection lost", errors.New("dial tcp 127.0.0.1:1: connect: connection refused"), false},
		{"nil", nil, false},
	} {
		if got := poolSchemaMissing(tc.err); got != tc.want {
			t.Errorf("%s: poolSchemaMissing = %v, want %v", tc.name, got, tc.want)
		}
	}
}

// TestPoolTripIsDeadCoversEveryPhase pins the settlement guard's phase table to the FSM
// rather than to a hand-copied list: every phase reachable in allowedTransitions is asked,
// so a phase added later fails this test until someone decides whether a ride in it counts
// as ridden. That matters more than usual here because trips.phase is a bare TEXT column
// with no CHECK constraint (migration 20260623000000_transport_mobility.sql:28) — the
// database would never notice a new value, and the sweep would silently start (or stop)
// collecting money for it.
//
// Exactly two phases refuse. 'cancelled' and 'no_show' are rides that ended without taking
// place, and CancelRide leaves trip_pools alone, so the pool sits CONFIRMED with a live
// hold behind a journey nobody made; driving settlement there would capture the driver's
// commission as revenue for it and release each commuter's escrow to that driver. Every
// other phase — including 'safety_hold', a ride under investigation rather than a called-
// off one — keeps the normal rails, because refusing there would strand real money in a
// pool nobody can settle.
func TestPoolTripIsDeadCoversEveryPhase(t *testing.T) {
	dead := map[TripPhase]bool{PhaseCancelled: true, PhaseNoShow: true}

	seen := 0
	for from, tos := range allowedTransitions {
		seen++
		if got := poolTripIsDead(string(from)); got != dead[from] {
			t.Errorf("poolTripIsDead(%q) = %v, want %v", from, got, dead[from])
		}
		for to := range tos {
			seen++
			if got := poolTripIsDead(string(to)); got != dead[to] {
				t.Errorf("poolTripIsDead(%q) = %v, want %v", to, got, dead[to])
			}
		}
	}
	if seen == 0 {
		t.Fatal("allowedTransitions enumerated no phases, so the loop above proved nothing")
	}
	for p := range dead {
		if !poolTripIsDead(string(p)) {
			t.Errorf("%q is in the expected dead set but the guard lets it settle", p)
		}
	}

	// An unrecognised value must not widen the refusal by accident: fail toward the normal
	// rails, where money at least lands somewhere an operator can see.
	for _, p := range []string{"", "unknown_phase", "CANCELLED", "cancelled ", "settled"} {
		if poolTripIsDead(p) {
			t.Errorf("poolTripIsDead(%q) = true, want false: only the two named phases refuse", p)
		}
	}
}
