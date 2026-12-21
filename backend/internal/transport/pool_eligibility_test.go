package transport

// WP-B eligibility gate tests. DB-free and correct-by-construction, in the
// money_authz_test.go mould: the decision table, the fail-closed branches, the
// shadow policy, the ledger key/reference discipline and the anti-regression
// guards over the two call sites are all provable without Postgres. The live
// money effects are proven in pool_commission_hold_live_db_test.go.
//
// What these pin, in order of cost if they break:
//   - the delta rule (D-16): cash owes max(0, commission − reserved), escrow owes 0;
//   - fail-closed: an unknown balance is never eligible for a movement;
//   - solo parity: the refactor changed no arithmetic and no message channel;
//   - one predicate: no channel may go back to hand-rolled arithmetic.

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/tiers"
)

// ─── 1. the delta rule ───────────────────────────────────────────────────────

func TestCommissionRequirement_DeltaRule(t *testing.T) {
	cases := []struct {
		name         string
		cash         bool
		commission   int64
		reserved     int64
		wantRequired int64
		wantHold     bool
	}{
		{"cash full commission owed", true, 40_000, 0, 40_000, true},
		{"cash partly reserved", true, 40_000, 15_000, 25_000, true},
		{"cash fully reserved", true, 40_000, 40_000, 0, false},
		{"cash over-reserved clamps to zero", true, 40_000, 90_000, 0, false},
		{"cash negative reservation clamps", true, 40_000, -5_000, 40_000, true},
		{"cash zero-fee tier owes nothing", true, 0, 0, 0, false},
		{"escrow rail owes nothing up front", false, 40_000, 0, 0, false},
		{"escrow rail ignores a stale reservation", false, 40_000, 12_000, 0, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotRequired, gotHold := commissionRequirement(tc.cash, tc.commission, tc.reserved)
			if gotRequired != tc.wantRequired || gotHold != tc.wantHold {
				t.Fatalf("commissionRequirement(cash=%t, %d, reserved=%d) = (%d, hold=%t), want (%d, hold=%t)",
					tc.cash, tc.commission, tc.reserved, gotRequired, gotHold, tc.wantRequired, tc.wantHold)
			}
		})
	}
}

// The escrow rail must never demand a driver balance (D-16). A regression here is
// the double-collection T09 forbids, so it is pinned separately from the table.
func TestCommissionRequirement_EscrowRailNeverDemandsABalance(t *testing.T) {
	el := decideCommission(EligibilityQuery{CashFunded: false, GrossKobo: 500_000}, 100_000, 0, false)
	if !el.Eligible || el.HoldRequired || el.RequiredKobo != 0 {
		t.Fatalf("escrow rail with an UNKNOWABLE balance must be eligible and hold nothing, got %+v", el)
	}
	if el.Reason != ReasonSufficient {
		t.Errorf("escrow rail reason = %q, want %q", el.Reason, ReasonSufficient)
	}
	if el.AvailableKobo != nil {
		t.Errorf("escrow rail must not report a balance it never read, got %d", *el.AvailableKobo)
	}
}

// ─── 2. fail-closed decision table ───────────────────────────────────────────

func TestDecideCommission_FailsClosedOnUnknownBalance(t *testing.T) {
	// The contract's stated trap (PoolEligibility description): "an unknown wallet
	// balance is eligible: false, never a zero that happens to satisfy 0 >= 0".
	el := decideCommission(EligibilityQuery{CashFunded: true, GrossKobo: 200_000}, 40_000, 0, false)
	if el.Eligible {
		t.Fatalf("unknown balance with a 40000-kobo requirement must never be eligible: %+v", el)
	}
	if el.Reason != ReasonUnknownBalance {
		t.Errorf("reason = %q, want %q", el.Reason, ReasonUnknownBalance)
	}
	if el.AvailableKobo != nil {
		t.Errorf("an unread balance must not be reported, got %d", *el.AvailableKobo)
	}
}

func TestDecideCommission_BalanceEqualityIsEnough(t *testing.T) {
	// pooling.Funded: available == required passes (the top-up-to-the-kobo case).
	q := EligibilityQuery{CashFunded: true, GrossKobo: 200_000}
	if el := decideCommission(q, 40_000, 40_000, true); !el.Eligible || el.Reason != ReasonSufficient {
		t.Fatalf("equality must fund the hold exactly, got %+v", el)
	}
	if el := decideCommission(q, 40_000, 39_999, true); el.Eligible || el.Reason != ReasonInsufficientBalance {
		t.Fatalf("one kobo short must refuse, got %+v", el)
	}
}

func TestDecideCommission_NegativeWalletFailsClosed(t *testing.T) {
	// A wallet CAN go negative: settleCashTrip posts a plain (ungated) Debit, so a
	// driver who ran down between rides carries a debt. The gate must not read a
	// negative as "affords nothing but is not short".
	el := decideCommission(EligibilityQuery{CashFunded: true, GrossKobo: 200_000}, 40_000, -5_000, true)
	if el.Eligible || el.Reason != ReasonInsufficientBalance {
		t.Fatalf("a negative balance must refuse with a shortfall, got %+v", el)
	}
	if el.AvailableKobo == nil || *el.AvailableKobo != -5_000 {
		t.Errorf("the shortfall copy needs the real (negative) balance reported, got %v", el.AvailableKobo)
	}
}

func TestDecideCommission_ReservedCoversTheCommission(t *testing.T) {
	// A second join whose manifest grew less than the pool already holds must move
	// nothing and must not be refused for having an unread balance.
	q := EligibilityQuery{CashFunded: true, GrossKobo: 200_000, ReservedKobo: 40_000}
	el := decideCommission(q, 40_000, 0, false)
	if !el.Eligible || el.HoldRequired || el.RequiredKobo != 0 {
		t.Fatalf("already-reserved delta must be a no-op, got %+v", el)
	}
}

// ─── 3. solo parity ──────────────────────────────────────────────────────────

// The cash rail without a ledger must fail closed exactly as the hand-rolled gate
// did (that check was the first line of driverCanCoverCashFee). NewService wires no
// ledger, so this needs no database.
// The cash rail must fail closed on an unwired ledger BEFORE it reaches a tier
// SELECT. That ordering is also what makes this test possible with no database at
// all: NewService(nil, nil) has a nil pool, so any reordering that lets the SELECT
// run first turns this into a panic rather than a refusal.
func TestPoolEligibility_FailClosedWithoutLedger(t *testing.T) {
	s := NewService(nil, nil)
	_, err := s.poolEligibility(context.Background(), EligibilityQuery{
		DriverUserID: "driver-1", GrossKobo: 200_000, CashFunded: true, Channel: ChannelAccept,
	})
	if err == nil {
		t.Fatal("a cash eligibility question with no ledger must be an error, never a silent allow")
	}
	if !strings.Contains(err.Error(), "ledger not wired") {
		t.Errorf("error = %v, want the unwired-ledger failure", err)
	}

	// The shim keeps the same failure shape the two call sites used.
	ok, shimErr := s.driverCanCoverCashFee(context.Background(), "driver-1", 200_000)
	if ok || shimErr == nil {
		t.Fatalf("driverCanCoverCashFee must stay (false, error) on an unwired ledger, got (%t, %v)", ok, shimErr)
	}
}

// ─── 4. flags and shadow ─────────────────────────────────────────────────────

func TestPoolEligibility_PoolChannelRefusesWhileFeatureOff(t *testing.T) {
	s := NewService(nil, nil)
	el, err := s.poolEligibility(context.Background(), EligibilityQuery{
		DriverUserID: "driver-1", GrossKobo: 200_000, CashFunded: true, Channel: ChannelPool, PoolingEnabled: false,
	})
	if err != nil {
		t.Fatalf("feature_off is a decision, not a failure: %v", err)
	}
	if el.Eligible || el.Reason != ReasonFeatureOff {
		t.Fatalf("a pool question while the flag is off must refuse, got %+v", el)
	}
}

// The rollout dial may soften a POOL decision only. If this ever inverts, the live
// solo cash gate becomes a log line and the unsecured-debt hole D-16 closes reopens.
func TestEligibilityMode_ShadowNeverRelaxesASoloChannel(t *testing.T) {
	for _, ch := range []EligibilityChannel{ChannelFeed, ChannelAccept} {
		if got := (EligibilityQuery{Channel: ch, Shadow: true}).mode(); got != ModeEnforce {
			t.Errorf("solo channel %q under SHADOW = %q, want %q", ch, got, ModeEnforce)
		}
	}
	if got := (EligibilityQuery{Channel: ChannelPool, Shadow: true}).mode(); got != ModeShadow {
		t.Errorf("pool channel under SHADOW = %q, want %q", got, ModeShadow)
	}
	if got := (EligibilityQuery{Channel: ChannelPool, Shadow: false}).mode(); got != ModeEnforce {
		t.Errorf("pool channel with shadow off = %q, want %q", got, ModeEnforce)
	}
	// Proceeds() is what a caller acts on: an ineligible shadow decision proceeds,
	// the same decision in enforce mode does not.
	short := decideCommission(EligibilityQuery{CashFunded: true, Channel: ChannelPool, Shadow: true, GrossKobo: 200_000}, 40_000, 1, true)
	if !short.Proceeds() {
		t.Fatal("a shadow-mode pool decision must not hide or refuse")
	}
	hard := decideCommission(EligibilityQuery{CashFunded: true, Channel: ChannelPool, GrossKobo: 200_000}, 40_000, 1, true)
	if hard.Proceeds() {
		t.Fatal("the same shortfall in enforce mode must refuse")
	}
}

// ─── 5. ledger key and reference discipline (D-13) ───────────────────────────

func TestPoolCommissionKeys_StableAndDistinct(t *testing.T) {
	const poolA, poolB, tripA = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222", "33333333-3333-3333-3333-333333333333"

	// A replay of the same delta carries the same key (ledger no-ops on it).
	if poolHoldKey(poolA, 3) != poolHoldKey(poolA, 3) {
		t.Fatal("hold key must be deterministic for a retried (pool, seq)")
	}
	if poolHoldKey(poolA, 3) == poolHoldKey(poolB, 3) {
		t.Fatal("two pools must never share a hold key")
	}
	if poolHoldKey(poolA, 3) == poolHoldKey(poolA, 4) {
		t.Fatal("two different deltas of one pool must never share a hold key")
	}
	// Exactly one capture per pool: the key has no seq, so a completion retry
	// converges instead of double-booking revenue.
	if poolCaptureKey(poolA) != poolCaptureKey(poolA) || poolCaptureKey(poolA) == poolCaptureKey(poolB) {
		t.Fatal("capture key must be one-per-pool and pool-scoped")
	}
	// One key per reversal (the insurance lesson): a release is idempotent per
	// delta, and releasing delta 3 is not releasing delta 4.
	if poolReleaseKey(poolA, 3) != poolReleaseKey(poolA, 3) {
		t.Fatal("release key must be stable so a retried release cannot pay twice")
	}
	if poolReleaseKey(poolA, 3) == poolReleaseKey(poolA, 4) {
		t.Fatal("distinct deltas must have distinct reversal keys")
	}
	if poolReleaseKey(poolA, 3) == poolHoldKey(poolA, 3) {
		t.Fatal("a release must not collide with its own reservation")
	}

	// The references carry the POOL id so a per-pool reversal stays findable. That
	// is NOT what protects a pooling leg from a solo sweep: the hold/capture/release
	// references are deliberately built on the solo `trip:<tripID>` prefix, so a
	// `LIKE 'trip:<id>%'` pattern matches all three of them. The real protection is
	// table separation, which TestPoolLegs_NeverEnterTheSettlementsTable guards.
	for name, ref := range map[string]string{
		"hold":    poolHoldReference(tripA, poolA),
		"capture": poolCaptureReference(tripA, poolA),
		"release": poolReleaseReference(tripA, poolA, 1),
	} {
		if !strings.Contains(ref, poolA) {
			t.Errorf("%s reference %q does not carry the pool id", name, ref)
		}
		// Exact-equality only: these strings DO share the solo prefix by design, so
		// what must not happen is being the same key as the solo escrow/cash-fee row,
		// which `WHERE reference = $1` lookups (pool_settlement.go poolSettleSQL) would
		// then read as one and the same money.
		if ref == "trip:"+tripA || ref == "trip:"+tripA+":cash_fee" {
			t.Errorf("%s reference %q collides with the solo cash-fee namespace", name, ref)
		}
	}
	if poolHoldReference(tripA, poolA) == poolCaptureReference(tripA, poolA) {
		t.Fatal("hold and capture references must differ")
	}
}

func TestIsPoolID(t *testing.T) {
	if !isPoolID("11111111-1111-1111-1111-111111111111") {
		t.Fatal("a real uuid must be accepted")
	}
	// The LIKE patterns embed this value: a wildcard here would read, or release,
	// another pool's legs.
	for _, bad := range []string{"", "%", "11111111-1111-1111-1111-11111111111%", "not-a-uuid"} {
		if isPoolID(bad) {
			t.Errorf("isPoolID(%q) = true, want false", bad)
		}
	}
}

// TestPoolLegs_NeverEnterTheSettlementsTable is the load-bearing half of D-13.
//
// Every solo sweep in this package queries the `settlements` table with a
// `reference LIKE 'trip:<id>%'` pattern — six sites: service.go:509,
// mobility_service.go:367/374/457, service.go:702, dispatch.go:380 — and the
// pooling hold references are built ON that same prefix. So a pool leg is safe
// because it is journaled through the ledger, not because its string differs.
//
// The day someone writes a pool leg into `settlements`, those six sweeps start
// claiming pooling money as solo money, and no string-shape assertion above can
// see it. This one reads the write surface instead of the reference format.
func TestPoolLegs_NeverEnterTheSettlementsTable(t *testing.T) {
	hold := readTransportSource(t, "pool_commission_hold.go")
	settle := readTransportSource(t, "pool_settlement.go")

	writeRe := regexp.MustCompile(`(?i)\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:public\.)?settlements\b`)
	for name, src := range map[string]string{
		"pool_commission_hold.go": hold,
		"pool_settlement.go":      settle,
	} {
		for _, m := range writeRe.FindAllString(src, -1) {
			t.Errorf("%s writes %s — a pool leg in `settlements` is claimable by the six solo `trip:` sweeps", name, m)
		}
	}

	// The two `settlements` reads in pool_settlement.go are intentional: they look up
	// A's existing solo escrow row by reference so a one-person pool settles
	// byte-identically to a solo ride. If they disappear, that parity claim is dead.
	if !regexp.MustCompile(`(?i)SELECT[^;"]*\bFROM\s+public\.settlements`).MatchString(settle) {
		t.Error("pool_settlement.go no longer reads the solo escrow row — re-check the one-person-pool parity claim")
	}

	// And the hold rail's money must move only through the ledger service, under the
	// commission-hold account. A raw SQL insert beside these calls is how a leg ends
	// up in the wrong table.
	if !strings.Contains(hold, "ledger.AccountCommissionHold") {
		t.Error("pool_commission_hold.go no longer names the commission-hold account")
	}
	if n := strings.Count(hold, "s.ledger."); n < 3 {
		t.Errorf("pool_commission_hold.go makes %d ledger calls, want at least 3 (hold, capture, release)", n)
	}
}

// ─── 6. one predicate, no hand-rolled callers ────────────────────────────────

// TestEligibilityHasOneImplementation is the anti-regression guard the refactor
// exists for: both original call sites now go through poolEligibility, and nothing
// may compute a commission requirement anywhere else. A silent filter reappearing as
// an inline `balance >= fee` comparison is invisible to every other test here.
func TestEligibilityHasOneImplementation(t *testing.T) {
	sources := map[string]string{
		"dispatch.go":             readTransportSource(t, "dispatch.go"),
		"service.go":              readTransportSource(t, "service.go"),
		"admin.go":                readTransportSource(t, "admin.go"),
		"pool_eligibility.go":     readTransportSource(t, "pool_eligibility.go"),
		"pool_commission_hold.go": readTransportSource(t, "pool_commission_hold.go"),
	}
	// No call to the old gate survives outside the delegating shim itself.
	callRe := regexp.MustCompile(`\.driverCanCoverCashFee\(`)
	for name, src := range sources {
		if name == "pool_eligibility.go" {
			continue
		}
		if callRe.MatchString(src) {
			t.Errorf("%s still calls driverCanCoverCashFee — the gate must be reached through poolEligibility only", name)
		}
	}
	// The two channels are both wired to the shared predicate.
	for _, want := range []string{"ChannelFeed", "ChannelAccept"} {
		if !strings.Contains(sources["dispatch.go"], want) {
			t.Errorf("dispatch.go no longer tags its eligibility call %s", want)
		}
	}
	if n := strings.Count(sources["dispatch.go"], "s.poolEligibility("); n != 2 {
		t.Errorf("dispatch.go has %d poolEligibility call sites, want 2 (feed + accept)", n)
	}
	// The pool rail must go through the predicate, never recompute the delta.
	if !strings.Contains(sources["pool_commission_hold.go"], "s.poolEligibility(") {
		t.Error("reserveCommission does not call poolEligibility — a pool accept could bypass the gate")
	}
	if strings.Contains(sources["pool_commission_hold.go"], "s.platformFeeKobo(") {
		t.Error("pool_commission_hold.go computes a commission itself — platformFeeKobo stays the only calculator, via poolEligibility")
	}
	// And nothing may subtract a reservation column from a read (§5.1's invariant).
	if regexp.MustCompile(`balance\s*-\s*reserved|GetBalance\([^)]*\)\s*-`).MatchString(sources["pool_eligibility.go"]) {
		t.Error("eligibility nets a reservation off a balance read instead of moving money")
	}
	// admin.go is the writer this map used to omit, and the reason the suite reported
	// green while ManualAssign could bind an unfunded driver to a cash trip.
	if !strings.Contains(sources["admin.go"], "poolEligibility(") {
		t.Error("admin.go writes trips.driver_id without asking poolEligibility")
	}
}

// TestDriverIDWriters_AreAllGated is the durable version of the check above: it does not
// enumerate files, it discovers the writers and, for the ones that are not gated, proves
// every run that they are unreachable.
//
// The brief's requirement is "one server-side eligibility check for all channels", and a
// guard that lists four filenames silently stops covering the package the moment someone
// adds a fifth file — which is how admin.go escaped for a whole work package. This walks
// every non-test source in the package, finds each function that binds a driver in SQL,
// and demands one of exactly two answers:
//
//   - the function reached the shared predicate, or
//   - the function is not wired into internal/app, i.e. it is dead code.
//
// The second answer is conditional on a live read of the route table, so the day someone
// mounts a legacy path such as Service.AcceptTrip (its POST /trips/:id/accept was removed
// for having no object-level authz — see finance_routes.go:2532) the exemption lapses and
// this test goes red instead of quietly agreeing.
func TestDriverIDWriters_AreAllGated(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatalf("glob package sources: %v", err)
	}
	routes := readInternalAppRoutes(t)
	// Positive control on the probe itself, before any exemption uses it. Route
	// registrations pass the handler as a VALUE (`transportAdmin.ManualAssign`), with no
	// call parenthesis, so a pattern searching for `.Name(` matches nothing and every
	// writer becomes "exempt because unreachable" — a guard that goes green by proving the
	// opposite of what it means. If this line fails, the reachability test is blind.
	if !regexp.MustCompile(`\.ManualAssign\b`).MatchString(routes) {
		t.Fatal("the reachability probe cannot see a known-registered handler (ManualAssign) — fix the pattern before trusting any exemption")
	}

	// Assigning a parameter or literal, not clearing the column: a cancel writes
	// `driver_id = NULL`, which moves no money and must not need a balance.
	writerRe := regexp.MustCompile(`(?i)UPDATE\s+trips\s+SET[^;]*?driver_id\s*=\s*(?:\$|')`)
	funcRe := regexp.MustCompile(`(?m)^func (?:\([^)]*\) )?([A-Za-z0-9_]+)\(`)

	gated, deadUngated := 0, []string{}
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		b, err := os.ReadFile(file)
		if err != nil {
			t.Fatalf("read %s: %v", file, err)
		}
		src := string(b)
		if !writerRe.MatchString(src) {
			continue
		}
		starts := funcRe.FindAllStringSubmatchIndex(src, -1)
		for i, m := range starts {
			body := src[m[0]:]
			if i+1 < len(starts) {
				body = src[m[0]:starts[i+1][0]]
			}
			if !writerRe.MatchString(body) {
				continue
			}
			fn := src[m[2]:m[3]]
			switch {
			case strings.Contains(body, "poolEligibility("):
				gated++
			case regexp.MustCompile(`\.` + regexp.QuoteMeta(fn) + `\b`).MatchString(routes):
				t.Errorf("%s: %s writes trips.driver_id with no eligibility gate and IS registered in internal/app — "+
					"every channel that binds a driver to a cash trip must ask the shared predicate (design D-4 / D-16)", file, fn)
			default:
				deadUngated = append(deadUngated, file+":"+fn)
			}
		}
	}
	// Two gated writer functions is the known-good shape: the accept path in dispatch.go
	// (the feed calls the predicate too but writes no driver) and ManualAssign in admin.go.
	// A lower count means the guard has gone blind, which is worse than the bug it exists
	// to catch — an empty census reads exactly like a clean one.
	if gated < 2 {
		t.Errorf("only %d gated driver_id writers, want at least 2 — the writer regex has stopped matching reality", gated)
	}
	t.Logf("ungated but unrouted (exempt only while dead): %v", deadUngated)
}

// readInternalAppRoutes returns the backend's route registration source, which is the
// authority on whether a transport method is reachable over HTTP.
func readInternalAppRoutes(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "app", "finance_routes.go"))
	if err != nil {
		t.Skipf("route table unavailable, cannot prove reachability: %v", err)
	}
	if !strings.Contains(string(b), "transportHandler") {
		t.Fatal("finance_routes.go no longer registers the transport handler — the reachability proof would be meaningless")
	}
	return string(b)
}

// TestCommissionUnfundedCodeMatchesContract pins the refusal code against the
// contract enum, and pins that this package does not keep its own copy of the string.
// The compile-time identity (codePoolCommissionUnfunded = string(pooling.
// CodeCommissionUnfunded)) means a contract rename in WP-A's enum reaches this refusal
// on the next build; the source guard below is what stops a future edit from quietly
// re-introducing a duplicated literal that could drift.
func TestCommissionUnfundedCodeMatchesContract(t *testing.T) {
	src := readContractSource(t)
	block := contractBlock(src, "PoolErrorCode:")
	if block == "" {
		t.Fatal("PoolErrorCode enum not found in contracts/transport.openapi.yaml")
	}
	if !strings.Contains(block, codePoolCommissionUnfunded) {
		t.Fatalf("code %q is not a contract PoolErrorCode — the refusal would be unrecognisable to clients", codePoolCommissionUnfunded)
	}
	hold := readTransportSource(t, "pool_commission_hold.go")
	if regexp.MustCompile(`const\s+codePoolCommissionUnfunded\s*=\s*"`).MatchString(hold) {
		t.Error("pool_commission_hold.go re-declares the pool error code as its own literal instead of deriving it from pooling.CodeCommissionUnfunded")
	}
	if !strings.Contains(hold, "pooling.CodeCommissionUnfunded") {
		t.Error("pool_commission_hold.go no longer takes the unfunded code from WP-A's pooling enum")
	}
}

// TestTierGateRefusalIsNotATopUpMessage pins the money-step classification: a debit
// guard refusal must reach the driver as a KYC/limit sentence, and only a real
// shortfall may be dressed as "top up". An infrastructure error must stay an error —
// mapping it to a tidy refusal would tell a driver to verify their account when the
// database is down.
func TestTierGateRefusalIsNotATopUpMessage(t *testing.T) {
	for _, err := range []error{
		tiers.ErrWalletDisabled,
		tiers.ErrCheckoutAllowanceExceeded,
		tiers.ErrDailyLimitExceeded,
		fmt.Errorf("wrapped: %w", tiers.ErrWalletDisabled),
	} {
		if !isTierGateRefusal(err) {
			t.Errorf("isTierGateRefusal(%v) = false, want true", err)
		}
		if msg := tierGateCopy(err); !strings.Contains(msg, "KYC") && !strings.Contains(msg, "daily debit limit") {
			t.Errorf("tierGateCopy(%v) = %q — names neither KYC nor the limit", err, msg)
		}
		if msg := tierGateCopy(err); strings.Contains(strings.ToLower(msg), "top up") {
			t.Errorf("tierGateCopy(%v) = %q tells an unverified account to top up", err, msg)
		}
	}
	for _, err := range []error{
		ledger.ErrInsufficientFunds,
		ledger.ErrDuplicate,
		errors.New("pool: connection exhausted"),
	} {
		if isTierGateRefusal(err) {
			t.Errorf("isTierGateRefusal(%v) = true — a non-policy failure would be refused as a KYC problem", err)
		}
	}
}

func readTransportSource(t *testing.T, rel string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(".", rel))
	if err != nil {
		t.Fatalf("read %s: %v", rel, err)
	}
	return string(b)
}

func readContractSource(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "..", "contracts", "transport.openapi.yaml"))
	if err != nil {
		t.Skipf("contract file unavailable: %v", err)
	}
	return string(b)
}

// contractBlock returns the body of a components/schemas key: every line indented
// deeper than the key itself, stopping at the next sibling key.
func contractBlock(src, key string) string {
	idx := strings.Index(src, "\n    "+key+"\n")
	if idx < 0 {
		return ""
	}
	var out []string
	for _, ln := range strings.Split(src[idx+len("\n    "+key+"\n"):], "\n") {
		if strings.TrimSpace(ln) != "" && !strings.HasPrefix(ln, "      ") {
			break
		}
		out = append(out, ln)
	}
	return strings.Join(out, "\n")
}
