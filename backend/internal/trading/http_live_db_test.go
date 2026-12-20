package trading

// HTTP-level e2e for the AI-trading module. The service suites (gate_live_db_test.go
// and friends) call the services directly, so they never prove the mounted routes
// actually respond — the flag-gated path in finance_routes.go was unexercised from
// the wire. This drives the REAL gin routes over httptest: Module-KYC lifecycle,
// access-gated subscribe (idempotent), redeem, the /evaluate pipeline gate, and the
// §12 promotion ladder — same ordering and status codes the running API produces.
//
// Skipped unless TEST_DATABASE_URL is set — deliberately with NO fallback to
// DATABASE_URL, which the root .env points at the PRODUCTION Supabase pooler.
//
// Like every live-DB suite in this repo this needs `-p 1` in multi-package runs:
// internal/trading/wallet's resetFund TRUNCATEs the shared fund projection at
// suite start, so only the documented runner (`go test ./... -p 1`, Makefile
// `test`, CI go-verify) is safe — same constraint the standing-account suites
// already carry (see Makefile test target).

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	goredis "github.com/redis/go-redis/v9"

	"github.com/gin-gonic/gin"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/domain"
	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/middleware"
	"spotlight/backend/internal/services"
	"spotlight/backend/internal/testsupport"
	"spotlight/backend/internal/trading/quant/risk"
)

// denyRBAC denies every CheckPermission — admin requests in this suite pass via
// the injected super-admin role (the local fast-path in RequirePermission), so a
// member hitting an admin route exercises exactly the production denial path.
type denyRBAC struct{ services.RBACService }

func (denyRBAC) CheckPermission(string, string, string, string) (bool, error) {
	return false, nil
}

// injectUser stands in for RequireAuthContext: it mirrors the id into "user_id"
// (what ginutil.UserID/requireUserID read) and sets the authUser context value
// (what RequirePermission reads) — same two keys the real middleware sets.
func injectUser(id string, roles ...string) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Set("user_id", id)
		c.Set(middleware.AuthUserContextKey, domain.AuthenticatedUser{ID: id, Roles: roles})
		c.Next()
	}
}

// tradingRouter mounts the module exactly as finance_routes.go does (member +
// admin groups behind auth + user_id), with aiEnabled=true so /evaluate and the
// promotion-ladder routes exist.
func tradingRouter(t *testing.T, pool *pgxpool.Pool, led *ledger.Service, memberID, adminID string) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	member := r.Group("/api/v1/trading")
	member.Use(injectUser(memberID))
	admin := r.Group("/api/v1/admin/trading")
	admin.Use(injectUser(adminID, "super-admin"))
	Register(t.Context(), member, admin, pool, denyRBAC{}, led, 2000, 0, true)
	return r
}

func do(t *testing.T, h http.Handler, method, path, body, idemKey string) *httptest.ResponseRecorder {
	t.Helper()
	var rdr *strings.Reader
	if body == "" {
		rdr = strings.NewReader("")
	} else {
		rdr = strings.NewReader(body)
	}
	req := httptest.NewRequestWithContext(t.Context(), method, path, rdr)
	req.Header.Set("Content-Type", "application/json")
	if idemKey != "" {
		req.Header.Set("Idempotency-Key", idemKey)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func decode(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatalf("response not JSON: %v\nbody: %s", err, rec.Body.String())
	}
	return m
}

func wantStatus(t *testing.T, rec *httptest.ResponseRecorder, want int, what string) map[string]any {
	t.Helper()
	if rec.Code != want {
		t.Fatalf("%s = %d, want %d\nbody: %s", what, rec.Code, want, rec.Body.String())
	}
	return decode(t, rec)
}

// resetTradingFund empties the shared fund projection and drains the trading clearing
// account, so the fund the /evaluate assertions reason about is exactly the one this test
// builds. Mirrors internal/trading/wallet's resetFund (unexported there).
func resetTradingFund(t *testing.T, ctx context.Context, pool *pgxpool.Pool, led *ledger.Service) {
	t.Helper()
	if _, err := pool.Exec(ctx, `TRUNCATE public.trading_fund_units, public.trading_fund_orders, public.trading_fee_accruals, public.trading_hwm_watermarks, public.trading_nav_snapshots`); err != nil {
		t.Fatalf("truncate fund: %v", err)
	}
	clearing, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountTradingFundClearing)
	if err != nil {
		t.Fatalf("clearing account: %v", err)
	}
	sink, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountProviderClearing)
	if err != nil {
		t.Fatalf("sink account: %v", err)
	}
	bal, err := led.GetAccountBalance(ctx, clearing.ID)
	if err != nil {
		t.Fatalf("clearing balance: %v", err)
	}
	if bal > 0 {
		if err := led.PostJournal(ctx, ledger.JournalEntry{
			Reference: "test:trading-http-reset", IdempotencyKey: "test:trading-http-reset:" + uuid.NewString(),
			AmountKobo: bal, DebitAccountID: clearing.ID, CreditAccountID: sink.ID,
		}); err != nil {
			t.Fatalf("drain clearing: %v", err)
		}
	}
}

// evalPrices builds a "prices" JSON array of n bars for the /evaluate e2e, sized
// against the handler's own constants instead of a literal. The fixture used to post
// exactly 30 identical bars, which passed only because the route had no length policy
// at all; once the floor became honest (regimeMinSamples+1 = 31) that body correctly
// stopped being accepted.
//
// The SHAPE matters as much as the count, and that was measured rather than assumed.
// A linear ramp (100, 101, 102 …) is valid data but scores ~2,096 bps of confidence,
// under serverPolicy's MinConfidenceBps = 6000 floor, so risk.SizeVolTarget scales it
// to zero and every evaluation answers approved:false for CONFIDENCE reasons. A
// weekend-vs-midweek assertion built on that body would pass even with the calendar
// wiring deleted — the exact structurally-dead-guard class this branch is fixing.
// The series below (0.5%/bar drift plus a sine jitter) is the smallest perturbation
// that clears the floor: midweek it approves a 25,000,000-kobo order and with the
// window shut it refuses, so the differential can only come from the calendar.
//
// When poison is set the last bar is 0 — a price that cannot exist in any market.
func evalPrices(n int, poison bool) string {
	var b strings.Builder
	b.WriteByte('[')
	p := 100.0
	for i := 0; i < n; i++ {
		if i > 0 {
			b.WriteByte(',')
			p *= 1 + 0.005 + 0.015*math.Sin(float64(i)*1.7)
		}
		v := p
		if poison && i == n-1 {
			v = 0
		}
		b.WriteString(strconv.FormatFloat(v, 'f', 2, 64))
	}
	b.WriteByte(']')
	return b.String()
}

func TestLiveDB_TradingHTTP_EndToEnd(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL — skipping trading HTTP e2e")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)

	led := ledger.NewService(ledger.NewRepository(pool), (*goredis.Client)(nil))

	// A member fixture (tier 3: wallet-enabled, no daily cap) and an admin.
	member := uuid.NewString()
	admin := uuid.NewString()
	for _, u := range []string{member, admin} {
		if _, err := pool.Exec(ctx, `INSERT INTO auth.users (id, email) VALUES ($1,$2) ON CONFLICT DO NOTHING`, u, u+"@seed.test"); err != nil {
			t.Fatalf("seed user: %v", err)
		}
	}
	testsupport.CleanupUsers(t, pool, member, admin)
	testsupport.SetKycTier(t, ctx, pool, member, testsupport.KycTierUnlimited)

	// Fund the member wallet through the ledger (provider_clearing → user_wallet).
	src, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountProviderClearing)
	if err != nil {
		t.Fatalf("clearing account: %v", err)
	}
	if err := led.Credit(ctx, member, "seed", "seed:trading-http:"+uuid.NewString(), src.ID, 5_000_000); err != nil {
		t.Fatalf("fund wallet: %v", err)
	}

	router := tradingRouter(t, pool, led, member, admin)
	strategyID := "e2e-" + uuid.NewString()
	prices := evalPrices(minEvaluateBars+1, false)
	// Own the fund state. /evaluate now sizes and de-risks against the FUND, so ambient
	// rows from an earlier run (leftover clearing cash changes NAV-per-unit; a leftover
	// snapshot creates a real drawdown) would silently flip approved:true↔false here. The
	// wallet suites already TRUNCATE the same projection at their start, which is why this
	// file documents `-p 1` in multi-package runs.
	resetTradingFund(t, ctx, pool, led)

	// 1. Member starts at NOT_STARTED and has no access.
	m := wantStatus(t, do(t, router, http.MethodGet, "/api/v1/trading/kyc/status", "", ""), 200, "kyc status")
	if m["status"] != "NOT_STARTED" || m["has_access"] != false {
		t.Fatalf("fresh member status = %v", m)
	}

	// 2. Money path is access-gated BEFORE module-KYC approval.
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/wallet/subscribe", `{"amount_kobo":1000000}`, "gated:"+uuid.NewString()), 403, "subscribe without module KYC")
	if m["code"] != "MODULE_KYC_REQUIRED" {
		t.Fatalf("gate code = %v", m)
	}

	// 3. Module-KYC lifecycle over HTTP: submit → queue → review → approve.
	wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/kyc/submit", "", ""), 200, "kyc submit")
	q := wantStatus(t, do(t, router, http.MethodGet, "/api/v1/admin/trading/kyc/queue", "", ""), 200, "admin queue")
	found := false
	for _, r := range q["data"].([]any) {
		if r.(map[string]any)["user_id"] == member {
			found = true
		}
	}
	if !found {
		t.Fatalf("submitted member missing from review queue: %v", q["data"])
	}
	wantStatus(t, do(t, router, http.MethodPost, "/api/v1/admin/trading/kyc/"+member+"/review", "", ""), 200, "admin start review")
	wantStatus(t, do(t, router, http.MethodPost, "/api/v1/admin/trading/kyc/"+member+"/approve", `{"reason_code":"e2e"}`, ""), 200, "admin approve")
	m = wantStatus(t, do(t, router, http.MethodGet, "/api/v1/trading/kyc/status", "", ""), 200, "kyc status after approve")
	if m["has_access"] != true {
		t.Fatalf("member approved but has_access=false")
	}

	// 4. Idempotency-Key is required on money mutations.
	wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/wallet/subscribe", `{"amount_kobo":1000000}`, ""), 400, "subscribe without idem key")

	// 5. Subscribe mints units at par NAV and the ledger wallet leg debits cash.
	subKey := "e2e-http-sub:" + uuid.NewString()
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/wallet/subscribe", `{"amount_kobo":2000000}`, subKey), 200, "subscribe")
	if m["units_minted"].(float64) <= 0 {
		t.Fatalf("subscribe minted %v units", m["units_minted"])
	}
	// Replay: same key returns the pinned result, never double-mints.
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/wallet/subscribe", `{"amount_kobo":2000000}`, subKey), 200, "subscribe replay")
	if m["units_minted"].(float64) != 2000000 {
		t.Fatalf("replayed subscribe minted %v", m["units_minted"])
	}
	if bal, err := led.GetBalance(ctx, member); err != nil || bal != 3_000_000 {
		t.Fatalf("wallet balance after subscribe = %v err=%v, want 3000000", bal, err)
	}
	m = wantStatus(t, do(t, router, http.MethodGet, "/api/v1/trading/wallet", "", ""), 200, "position")
	if m["units"].(float64) != 2000000 {
		t.Fatalf("position units = %v", m["units"])
	}

	// 6. Redeem burns units → cash; over-redeem and key-collision both fail closed.
	redKey := "e2e-http-red:" + uuid.NewString()
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/wallet/redeem", `{"units":1000000}`, redKey), 200, "redeem")
	if m["cash_kobo"].(float64) != 1000000 {
		t.Fatalf("redeem cash = %v", m["cash_kobo"])
	}
	wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/wallet/redeem", `{"units":99999999}`, "over:"+uuid.NewString()), 409, "over-redeem")
	wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/wallet/redeem", `{"units":1}`, subKey), 409, "idem key reuse across kinds")
	if bal, err := led.GetBalance(ctx, member); err != nil || bal != 4_000_000 {
		t.Fatalf("wallet balance after redeem = %v err=%v, want 4000000", bal, err)
	}

	// 7. The member surface never reaches the admin routes: same user id on the
	// admin group, but no permission — RequirePermission + denyRBAC fail closed.
	memberSide := gin.New()
	mem2 := memberSide.Group("/api/v1/trading")
	mem2.Use(injectUser(member))
	adm2 := memberSide.Group("/api/v1/admin/trading")
	adm2.Use(injectUser(member))
	Register(t.Context(), mem2, adm2, pool, denyRBAC{}, led, 2000, 0, true)
	wantStatus(t, do(t, memberSide, http.MethodGet, "/api/v1/admin/trading/kyc/queue", "", ""), 403, "member on admin route")

	// 8. /evaluate is strategy-stage gated: unregistered → 403; paper → 200.
	evalBody := fmt.Sprintf(`{"strategy_id":%q,"asset":"BTC","prices":%s,"liquidity_score_bps":8000}`, strategyID, prices)
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate", evalBody, ""), 403, "evaluate unregistered strategy")
	if m["code"] != "STRATEGY_NOT_ELIGIBLE" {
		t.Fatalf("evaluate gate code = %v", m)
	}
	wantStatus(t, do(t, router, http.MethodPost, "/api/v1/admin/trading/promotions/"+strategyID+"/register", "", ""), 200, "register strategy")
	wantStatus(t, do(t, router, http.MethodPost, "/api/v1/admin/trading/promotions/"+strategyID+"/promote", `{"to_stage":"paper","maker_id":"`+uuid.NewString()+`"}`, ""), 200, "promote to paper")
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate", evalBody, ""), 200, "evaluate paper strategy")
	if m["executed"] != false || m["stage"] != "paper" {
		t.Fatalf("evaluate response = %v", m)
	}

	// 8b. The same mounted route refuses suspect market data instead of scoring it.
	// Before this guard, a body with a zero price reached pipeline.Evaluate and the
	// unit reported approved:true with a maximum-size order — and an out-of-range
	// liquidity score silently disabled the illiquidity veto. These are the wire-level
	// proofs of evaluateGuard; the unit tests only exercise the pure function.
	evalOf := func(ps string) string {
		return fmt.Sprintf(`{"strategy_id":%q,"asset":"BTC","prices":%s,"liquidity_score_bps":8000}`, strategyID, ps)
	}
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate", evalOf(evalPrices(minEvaluateBars+1, true)), ""),
		400, "evaluate with a zero-priced bar")
	if m["code"] != "INVALID_MARKET_DATA" {
		t.Fatalf("impossible price code = %v, want INVALID_MARKET_DATA", m)
	}
	// The DoS bound: every strategy in the catalog scans the array, so the length cap
	// is policy, not a hint.
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate", evalOf(evalPrices(maxEvaluateBars+1, false)), ""),
		400, "evaluate with an oversized series")
	if m["code"] != "SERIES_TOO_LONG" {
		t.Fatalf("oversized series code = %v, want SERIES_TOO_LONG", m)
	}
	// An out-of-range bps score must be refused, not silently read as "liquid".
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate",
		fmt.Sprintf(`{"strategy_id":%q,"asset":"BTC","prices":%s,"liquidity_score_bps":99999}`, strategyID, evalPrices(minEvaluateBars+1, false)), ""),
		400, "evaluate with liquidity above 10000 bps")
	if m["code"] != "LIQUIDITY_OUT_OF_RANGE" {
		t.Fatalf("liquidity code = %v, want LIQUIDITY_OUT_OF_RANGE", m)
	}
	// The body cap is enforced before decode, so an oversized request is a 413 from
	// MaxBytesReader rather than an allocation followed by a 400.
	hugePrices := strings.Repeat("100.00,", evaluateMaxBodyBytes/6+1) // 7 bytes per entry
	if len(hugePrices) <= evaluateMaxBodyBytes {
		t.Fatalf("e2e premise is wrong: padded array is %d bytes, want it to exceed the %d-byte cap",
			len(hugePrices), evaluateMaxBodyBytes)
	}
	huge := fmt.Sprintf(`{"strategy_id":%q,"asset":"BTC","prices":[%s0],"liquidity_score_bps":8000}`,
		strategyID, hugePrices)
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate", huge, ""), 413, "evaluate with a >1MB body")
	if m["code"] != "BODY_TOO_LARGE" {
		t.Fatalf("oversized body code = %v, want BODY_TOO_LARGE", m)
	}

	// 8a. Sizing must come from the FUND, not from a constant the handler invented. The
	// endpoint used to evaluate every strategy against paperEquityKobo (₦1,000,000), so
	// MaxPositionFracBps / MaxPositionKobo were checked against a fiction and the answer
	// could be a multiple of what the fund actually holds. The bound is derived from the
	// clearing balance this test just funded, so it cannot drift with the policy.
	limits, _, _, _, _ := serverPolicy()

	// 8a-i. An empty fund must still evaluate. §12 says a strategy enters the PAPER ladder
	// with no capital in the fund, so "the fund holds nothing" is a normal state, not a
	// refusal and not a silent zero-size. Resetting here also proves the fallback is
	// decided from live fund state: had the handler kept its constant, this response would be
	// indistinguishable from the funded one.
	resetTradingFund(t, ctx, pool, led)
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate", evalBody, ""), 200, "evaluate with no fund capital")
	if m["equity_basis"] != "paper" {
		t.Fatalf("equity_basis = %v on an empty fund, want \"paper\"", m["equity_basis"])
	}

	// 8a-ii. Now give the fund capital through the real money path and require the answer to
	// move onto the fund basis.
	subFundKey := "e2e-http-sub2:" + uuid.NewString()
	wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/wallet/subscribe", `{"amount_kobo":2000000}`, subFundKey), 200, "subscribe after reset")
	clearingAcct, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountTradingFundClearing)
	if err != nil {
		t.Fatalf("clearing account: %v", err)
	}
	fundCash, err := led.GetAccountBalance(ctx, clearingAcct.ID)
	if err != nil {
		t.Fatalf("clearing balance: %v", err)
	}
	if fundCash <= 0 {
		t.Fatalf("e2e premise is wrong: the fund holds %d kobo, so the sizing bound would prove nothing", fundCash)
	}
	capKobo := fundCash * int64(limits.MaxPositionFracBps) / 10_000
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate", evalBody, ""), 200, "evaluate fund-sized")
	if m["equity_basis"] != "fund" {
		t.Fatalf("equity_basis = %v, want \"fund\" for a fund holding %d kobo", m["equity_basis"], fundCash)
	}
	gotOrder, _ := m["order"].(map[string]any)
	if gotOrder == nil {
		t.Fatalf("e2e premise is wrong: no order to bound: %v", m)
	}
	notional := gotOrder["NotionalKobo"].(float64)
	if notional <= 0 {
		t.Fatalf("e2e premise is wrong: sized order is %v kobo, so the cap check below would pass vacuously", notional)
	}
	if notional > float64(capKobo) {
		t.Errorf("order of %.0f kobo exceeds the fund's own %d-bps cap of %d kobo on %d kobo of capital", notional, limits.MaxPositionFracBps, capKobo, fundCash)
	}
	// The fund cap is tighter than the paper-constant cap by construction here, which is
	// what makes this an assertion about the FUND rather than about either number. Under the
	// old basis the same 25% rule allowed paperEquityKobo×25% of position against a fund
	// holding a few thousand naira.
	if constCap := float64(paperEquityKobo) * float64(limits.MaxPositionFracBps) / 10_000; capKobo >= int64(constCap) {
		t.Fatalf("e2e premise is wrong: fund cap %d is not below the constant-basis cap %.0f, so this test cannot tell the two bases apart", capKobo, constCap)
	}

	// 8a-iii. A fund the server cannot read must refuse loudly. The request cannot supply its
	// own equity — that is the point of the guard — so the fault has to come from the database.
	// trading_nav_snapshots is written only by the fund sentinel, one row per sweep, which no HTTP
	// test starts; that makes it the least invasive way to break exactly the fund query, as the money-path
	// gates above read different tables, so a 503 here can only come from FundRiskState.
	const probeName = "trading_nav_snapshots_fundprobe"
	restored := false
	restoreSnaps := func() {
		if restored {
			return
		}
		if _, err := pool.Exec(ctx, `ALTER TABLE public.`+probeName+` RENAME TO trading_nav_snapshots`); err != nil {
			t.Errorf("restore trading_nav_snapshots: %v", err)
		}
		restored = true
	}
	t.Cleanup(restoreSnaps)
	if _, err := pool.Exec(ctx, `ALTER TABLE public.trading_nav_snapshots RENAME TO `+probeName); err != nil {
		t.Fatalf("hide the snapshots table: %v", err)
	}
	rec := do(t, router, http.MethodPost, "/api/v1/trading/evaluate", evalBody, "")
	if rec.Code != http.StatusServiceUnavailable {
		t.Errorf("evaluate with an unreadable fund = %d, want 503 (body %s)", rec.Code, rec.Body.String())
	} else if code := decode(t, rec)["code"]; code != "FUND_STATE_UNAVAILABLE" {
		t.Errorf("503 code = %v, want FUND_STATE_UNAVAILABLE", code)
	}
	restoreSnaps()
	// The route works again, which also proves the refusal above came from that table and not
	// from a broken fixture: same bytes, same clock, 200.
	if back := decode(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate", evalBody, "")); back["equity_basis"] != "fund" {
		t.Fatalf("after restoring the fund history the basis is %v, want \"fund\"", back["equity_basis"])
	}

	// 8c. The trading calendar must reach the live route. risk.CheckLimits vetoes
	// OUTSIDE_TRADING_HOURS and veto_test.go proves it fires, but the handler passed
	// WithinWindow:true unconditionally, so on the deployed endpoint the calendar never
	// applied — the same structurally-dead-guard class as the PriceAnomaly breaker. The
	// window comes from the SERVER clock, never the request: a caller that declares its own
	// opening hours has switched the guard off.
	restoreClock := tradingWindowNow
	defer func() { tradingWindowNow = restoreClock }()
	fxBody := fmt.Sprintf(`{"strategy_id":%q,"asset":"EURUSD","prices":%s,"liquidity_score_bps":8000}`,
		strategyID, evalPrices(minEvaluateBars+1, false))

	// Midweek control first: if FX is not tradeable on a Wednesday, the weekend assertion
	// below would prove nothing. The control asserts an ORDER, not merely approved:true —
	// an earlier version of this fixture asserted the boolean on a series the confidence
	// floor sized to zero, so it stayed false with the calendar wired and with it deleted.
	tradingWindowNow = func() time.Time { return time.Date(2026, time.December, 16, 12, 0, 0, 0, time.UTC) }
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate", fxBody, ""), 200, "evaluate FX midweek")
	if m["approved"] != true {
		t.Fatalf("e2e premise is wrong: FX not approved on a Wednesday, want a tradeable baseline to differ against: %v", m)
	}
	order, _ := m["order"].(map[string]any)
	if order == nil || order["NotionalKobo"].(float64) <= 0 {
		t.Fatalf("e2e premise is wrong: midweek FX approved without sizing an order: %v", m)
	}

	// Same strategy, same bytes, one second after the Friday New York close.
	tradingWindowNow = func() time.Time { return time.Date(2026, time.December, 18, 21, 0, 0, 0, time.UTC) }
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate", fxBody, ""), 200, "evaluate FX after the Friday close")
	if m["approved"] != false {
		t.Errorf("FX was scored as tradeable while the market is shut: %v", m)
	}
	if m["order"] != nil {
		t.Errorf("outside the window must produce no order at all, got %v", m["order"])
	}
	// And the veto must be per-instrument, not a blanket stop: crypto trades continuously,
	// so the identical instant has to produce the identical answer.
	tradingWindowNow = func() time.Time { return time.Date(2026, time.December, 18, 21, 0, 0, 0, time.UTC) }
	satBTC := decode(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate", evalBody, ""))
	tradingWindowNow = func() time.Time { return time.Date(2026, time.December, 16, 12, 0, 0, 0, time.UTC) }
	wedBTC := decode(t, do(t, router, http.MethodPost, "/api/v1/trading/evaluate", evalBody, ""))
	if satBTC["approved"] != wedBTC["approved"] || satBTC["reason"] != wedBTC["reason"] {
		t.Errorf("crypto must ignore the FX calendar: saturday=%v wednesday=%v", satBTC, wedBTC)
	}

	// 8d. The fund's own money limits must reach the WIRE. risk.CheckLimits has always vetoed
	// MAX_DAILY_LOSS, but nothing in production wrote PortfolioState.RealizedTodayKobo, so the
	// comparison ran against a permanent zero and could never fire — and even with a live figure the
	// route had no field naming it, so the refusal was only ever the prose "all candidates vetoed".
	// This asserts both halves on the live endpoint: the handler supplying the windows, and the
	// response surfacing the code.
	//
	// The fixture makes the measured loss EXACTLY the drain: order rows are re-stamped ahead of the
	// baseline mark (so the netted-flow term is zero) and the mark records the balance the fund held
	// before money left. 6,000,000 kobo breaches the ₦50k daily cap alone — the ₦120k weekly and
	// ₦250k monthly caps stay clear — so a list of exactly one code also proves on the wire that the
	// three windows are separate measurements rather than one number copied three times.
	if err := led.PostJournal(ctx, ledger.JournalEntry{
		Reference: "test:money-topup", IdempotencyKey: "e2e-money-topup:" + uuid.NewString(),
		AmountKobo: 20_000_000, DebitAccountID: src.ID, CreditAccountID: clearingAcct.ID,
	}); err != nil {
		t.Fatalf("capitalise the fund past its daily cap: %v", err)
	}
	stamp, err := pool.Exec(ctx, `UPDATE public.trading_fund_orders SET created_at = $1`, time.Now().Add(-30*time.Hour))
	if err != nil {
		t.Fatalf("re-stamp fund orders: %v", err)
	}
	if stamp.RowsAffected() == 0 {
		t.Fatalf("no fund order rows to re-stamp — the fund is not in the state this fixture assumes")
	}
	balBefore, err := led.GetAccountBalance(ctx, clearingAcct.ID)
	if err != nil {
		t.Fatalf("clearing balance before the drain: %v", err)
	}
	if balBefore <= 6_000_000 {
		t.Fatalf("e2e premise is wrong: the fund holds %d kobo, so a 6,000,000 drain would empty it and NO_EQUITY would answer instead of the money limit", balBefore)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.trading_nav_snapshots (nav_per_unit_kobo,total_units,aum_kobo,clearing_kobo,as_of)
		VALUES ($1,$2,$3,$3,$4)`, 1_000_000, 0, balBefore, time.Now().Add(-26*time.Hour)); err != nil {
		t.Fatalf("seed the baseline mark: %v", err)
	}
	t.Cleanup(func() { resetTradingFund(t, ctx, pool, led) })

	// Control first, and it must be an APPROVAL: otherwise "the drain caused this refusal" is not a
	// differential, it is a coincidence. A calm fund sees an empty list — non-null, because a null
	// here would let a client read "no field" and "no breach" as the same answer.
	ctrlRec := do(t, router, http.MethodPost, "/api/v1/trading/evaluate", evalBody, "")
	ctrl := wantStatus(t, ctrlRec, 200, "evaluate a funded fund inside its money limits")
	if ctrl["money_blocked"] != false {
		t.Fatalf("money_blocked = %v with the mark equal to the balance: %v", ctrl["money_blocked"], ctrl)
	}
	if calm, isList := ctrl["blocked"].([]any); !isList || len(calm) != 0 {
		t.Fatalf("blocked = %#v on a calm fund, want an empty array (not null, not a breach)", ctrl["blocked"])
	}
	if ctrl["approved"] != true {
		t.Fatalf("e2e premise is wrong: the calm fund did not approve, so a refusal below cannot be attributed to the money limit: %v", ctrl)
	}

	if err := led.PostJournal(ctx, ledger.JournalEntry{
		Reference: "test:money-drain", IdempotencyKey: "e2e-money-drain:" + uuid.NewString(),
		AmountKobo: 6_000_000, DebitAccountID: clearingAcct.ID, CreditAccountID: src.ID,
	}); err != nil {
		t.Fatalf("drain the fund past its daily allowance: %v", err)
	}
	hurtRec := do(t, router, http.MethodPost, "/api/v1/trading/evaluate", evalBody, "")
	hurt := wantStatus(t, hurtRec, 200, "evaluate a fund over its daily money limit")
	if hurt["money_blocked"] != true {
		t.Fatalf("money_blocked = %v after an unexplained 6,000,000-kobo drain: %v", hurt["money_blocked"], hurt)
	}
	codes, isList := hurt["blocked"].([]any)
	if !isList || len(codes) != 1 || codes[0] != "MAX_DAILY_LOSS" {
		t.Fatalf("blocked = %#v, want exactly [MAX_DAILY_LOSS]: 6,000,000 is over the ₦50k daily cap and under the ₦120k and ₦250k ones", hurt["blocked"])
	}
	if hurt["approved"] != false || hurt["order"] != nil {
		t.Errorf("a fund over its daily loss cap was still allowed to take risk: approved=%v order=%v", hurt["approved"], hurt["order"])
	}
	// The refusal must NAME the limit. "all candidates vetoed or sub-threshold" is the sentence that
	// hides why a halted fund halted, and a scope-level field nobody can see is a second answer to
	// the same question that no operator ever reads.
	reason, _ := hurt["reason"].(string)
	if !strings.Contains(reason, "MAX_DAILY_LOSS") {
		t.Errorf("reason = %q does not name the money limit that stopped the trade", reason)
	}
	// Sanitization boundary, checked three ways: codes carry no figures, the reason is prose+codes
	// only, and the deployed threshold string appears nowhere in the body. risk.Breach.Detail embeds
	// the server's own caps (that is what makes it useful in a log), so projecting risk.Codes is the
	// member-plane boundary — an authenticated member could otherwise bisect the platform's limits.
	if strings.ContainsAny(reason, "0123456789") {
		t.Errorf("reason leaked figures: %q", reason)
	}
	for _, code := range codes {
		if s, _ := code.(string); strings.ContainsAny(s, "0123456789") {
			t.Errorf("blocked entry %v is not a bare code", code)
		}
	}
	if strings.Contains(ctrlRec.Body.String(), "5000000") || strings.Contains(hurtRec.Body.String(), "5000000") {
		t.Errorf("a money threshold reached the member plane: control=%s breach=%s", ctrlRec.Body.String(), hurtRec.Body.String())
	}

	// Breaker coverage rides the member wire too, and with the same sanitization: the admin row
	// explains every gap in prose ("no fill outcomes exist", "no point-in-time feed"), a member gets
	// names only. Those sentences describe internal dependencies — what the platform has not built
	// yet — and this route is callable by any Module-KYC member. Codes also must arrive as an array,
	// never null, exactly like `circuit` and `blocked`.
	for _, pair := range []struct {
		name string
		m    map[string]any
		body string
	}{
		{"control", ctrl, ctrlRec.Body.String()},
		{"breach", hurt, hurtRec.Body.String()},
	} {
		gapList, isList := pair.m["breaker_unmeasured"].([]any)
		if !isList {
			t.Fatalf("%s: breaker_unmeasured = %#v, want an array (never null)", pair.name, pair.m["breaker_unmeasured"])
		}
		if len(gapList) != 4 {
			t.Errorf("%s: breaker_unmeasured = %v, want the four axes this build cannot observe", pair.name, gapList)
		}
		for _, e := range gapList {
			code, _ := e.(string)
			if code == "" || strings.ContainsAny(code, "0123456789 ") {
				t.Errorf("%s: coverage entry %v is not a bare code", pair.name, e)
			}
		}
		if strings.Contains(pair.body, "no venue fills") || strings.Contains(pair.body, "point-in-time") {
			t.Errorf("%s: an internal dependency description reached the member plane: %s", pair.name, pair.body)
		}
	}

	// 9. Ladder gate: paper→shadow without a validation verdict is denied 403.
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/admin/trading/promotions/"+strategyID+"/promote", `{"to_stage":"shadow","maker_id":"`+uuid.NewString()+`"}`, ""), 403, "promote without readiness")
	if m["code"] != "LADDER_DENIED" {
		t.Fatalf("ladder denial code = %v", m)
	}
	wantStatus(t, do(t, router, http.MethodPost, "/api/v1/admin/trading/promotions/"+strategyID+"/readiness", `{"validation_passed":true,"track_record_days":30}`, ""), 200, "set readiness")
	m = wantStatus(t, do(t, router, http.MethodPost, "/api/v1/admin/trading/promotions/"+strategyID+"/halt", `{"reason":"e2e"}`, ""), 200, "halt")
	if m["stage"] != "halted" {
		t.Fatalf("halt stage = %v", m)
	}
}

// wantBreakerCoverage asserts the admin census on any state of the health row. It runs three
// times in this test — unobserved fund, measured fund, unreadable fund — because the census
// describes the POLICY, not a measurement: a fund whose books cannot be read still has asleep
// guards, and that is exactly the case an operator is most likely to misread as "nothing found".
func wantBreakerCoverage(t *testing.T, body map[string]any, where string) {
	t.Helper()
	cov, _ := body["breaker_coverage"].(map[string]any)
	if cov == nil {
		t.Fatalf("breaker_coverage missing on %s: %v", where, body["breaker_coverage"])
	}
	declared, _ := cov["configured"].([]any)
	un, _ := cov["unmeasured"].([]any)
	live, _ := cov["measured"].([]any)
	// Six axes are declared by the deployed policy; the split must always add up, or the row is
	// showing a reader a list that does not describe the same table twice.
	if len(declared) != len(live)+len(un) {
		t.Errorf("%s: configured=%d but measured=%d + unmeasured=%d", where, len(declared), len(live), len(un))
	}
	got := map[string]bool{}
	for _, e := range live {
		if c, _ := e.(string); c != "" {
			got[c] = true
		}
	}
	for _, want := range []string{"VOL_SPIKE", "PRICE_ANOMALY"} {
		if !got[want] {
			t.Errorf("%s: %s is not in measured=%v, but pipeline.Evaluate derives it from the series", where, want, live)
		}
	}
	// Every gap names itself and its missing input; a bare code list would be the same silence the
	// member wire is allowed to have, on a surface whose whole job is explanation.
	seen := map[string]bool{}
	for _, e := range un {
		row, _ := e.(map[string]any)
		if row == nil {
			t.Errorf("%s: unmeasured entry %#v is not an object with code+why", where, e)
			continue
		}
		code, _ := row["code"].(string)
		why, _ := row["why"].(string)
		if code == "" || why == "" {
			t.Errorf("%s: unmeasured row %v carries no explanation", where, row)
		}
		seen[code] = true
	}
	for _, want := range []string{"DATA_STALE", "CONSECUTIVE_LOSSES", "LOSS_RATE", "ABNORMAL_SLIPPAGE"} {
		if !seen[want] {
			t.Errorf("%s: %s not reported unmeasured, though this build has no fills and no point-in-time feed: %v", where, want, un)
		}
	}
	// And the row must say which object it derived all of that from. Before the adapter was wired into
	// the projection this list came from a constant, so "the census has a source" was a claim about a
	// comment; these fields make it a claim about the response, and they fail if the deployed path ever
	// reports coverage it cannot defend — a wired venue that settles money must be visible here.
	wired, _ := cov["wired"].(map[string]any)
	if wired == nil {
		t.Fatalf("%s: breaker_coverage carries no `wired` block: %v", where, cov)
	}
	if wired["venue"] != "noop" {
		t.Errorf("%s: census derived from venue=%v, want the reject-all noop adapter that Register wires", where, wired["venue"])
	}
	if wired["settles"] != false || wired["reports_inputs"] != false {
		t.Errorf("%s: wired=%v, want settles:false reports_inputs:false — the shipped adapter neither moves money nor claims to have measured anything", where, wired)
	}
}

// The sentinel must be legible from the wire, not only in the process log: an operator
// needs to tell "clean", "halted, and why", and "nobody has swept yet" apart, and a
// deposit refused by the halt must read as a retryable 503 with a code, never as a 400.
func TestLiveDB_TradingHTTP_FundHealthAndHalt(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL — skipping trading HTTP fund-health e2e")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	led := ledger.NewService(ledger.NewRepository(pool), (*goredis.Client)(nil))
	member := uuid.NewString()
	admin := uuid.NewString()
	for _, u := range []string{member, admin} {
		if _, err := pool.Exec(ctx, `INSERT INTO auth.users (id, email) VALUES ($1,$2) ON CONFLICT DO NOTHING`, u, u+"@seed.test"); err != nil {
			t.Fatalf("seed user: %v", err)
		}
	}
	testsupport.CleanupUsers(t, pool, member, admin)
	testsupport.SetKycTier(t, ctx, pool, member, testsupport.KycTierUnlimited)
	floor := time.Now()
	resetTradingFund(t, ctx, pool, led)
	t.Cleanup(func() { resetTradingFund(t, ctx, pool, led) })

	gin.SetMode(gin.TestMode)
	r := gin.New()
	memberG := r.Group("/api/v1/trading")
	memberG.Use(injectUser(member))
	adminG := r.Group("/api/v1/admin/trading")
	adminG.Use(injectUser(admin, "super-admin"))
	walSvc, _ := Register(t.Context(), memberG, adminG, pool, denyRBAC{}, led, 2000, 0, true)
	if walSvc == nil {
		t.Fatalf("Register returned no wallet service — nothing to sweep")
	}

	// Before any sweep: reachable, and explicitly NOT a clean bill of health.
	m := wantStatus(t, do(t, r, http.MethodGet, "/api/v1/admin/trading/fund/health", "", ""), 200, "fund health before any sweep")
	if m["halted"] != false || m["has_verdict"] != false {
		t.Fatalf("un-swept fund health = %v, want halted=false has_verdict=false", m)
	}

	// A settled subscribe with no cash leg: the phantom mint the pairing axis exists to
	// see. units_delta stays 0 so only the money axis can fire (same construction as the
	// wallet suite's insertOrder).
	key := "http-halt:" + uuid.NewString()
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.trading_fund_orders
			(user_id,kind,cash_kobo,units_delta,nav_per_unit_kobo,ledger_ref,idempotency_key,settled)
		VALUES ($1,'subscribe',900000,0,10000000,$2,$3,true)`, member, "trading:subscribe:"+key, key); err != nil {
		t.Fatalf("insert torn subscribe: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM public.trading_fund_orders WHERE idempotency_key=$1`, key)
	})
	if h := walSvc.RunFundSweep(ctx, floor); h.OK {
		t.Fatalf("the sweep reported a torn fund healthy: %+v", h)
	}

	m = wantStatus(t, do(t, r, http.MethodGet, "/api/v1/admin/trading/fund/health", "", ""), 200, "halted fund health")
	if m["halted"] != true || m["has_verdict"] != true {
		t.Fatalf("halted fund health = %v", m)
	}
	if reason, _ := m["reason"].(string); !strings.Contains(reason, "unbacked mints=1") {
		t.Fatalf("health reason = %q, want the unbacked-mint count", reason)
	}
	// The wire refusal: 503 + a code the clients can branch on. The scan's REASON is
	// deliberately NOT disclosed to a member — httperr sanitizes every 5xx body to a
	// generic string, and the counts describing the fund's damage are exactly the kind of
	// internal detail that belongs on the admin surface instead. The assertion is paired:
	// the same string must appear for an admin above and must NOT appear here.
	m = wantStatus(t, do(t, r, http.MethodPost, "/api/v1/trading/wallet/subscribe", `{"amount_kobo":500000}`, "halted:"+uuid.NewString()), 503, "subscribe on a halted fund")
	if m["code"] != "FUND_HALTED" {
		t.Fatalf("halt response = %v, want code FUND_HALTED", m)
	}
	if m["retryable"] != true {
		t.Errorf("halt response = %v, want retryable=true so the client can back off instead of failing the deposit", m)
	}
	if errMsg, _ := m["error"].(string); errMsg == "" {
		t.Errorf("halt response carried no error message at all: %v", m)
	} else if strings.Contains(errMsg, "unbacked mints") {
		t.Errorf("member-facing halt body leaked the scan detail: %q", errMsg)
	}
	// Nothing was reserved by the refusal.
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM public.trading_fund_orders WHERE idempotency_key LIKE 'halted:%'`).Scan(&n); err != nil {
		t.Fatalf("count reserved orders: %v", err)
	}
	if n != 0 {
		t.Fatalf("the refused subscribe left %d order row(s) behind", n)
	}

	// 8. The fund's money windows belong on the ADMIN surface, and the three states must be told
	// apart there: "measured, clean", "not measured yet", and "could not be read". A row of zeros is
	// what let the limits read as satisfied for the whole life of the feature, so an unobserved or
	// unreadable window has to say so rather than render as healthy.
	//
	// No mark exists yet (resetTradingFund truncated the series and nothing here starts the
	// sentinel), so the honest answer is: available, unobserved, no figure.
	lim, _, _, _, _ := serverPolicy()
	win := wantStatus(t, do(t, r, http.MethodGet, "/api/v1/admin/trading/fund/health", "", ""), 200, "fund health with no history")
	if win["loss_windows_available"] != true {
		t.Fatalf("loss_windows_available = %v on a readable fund with no marks: %v", win["loss_windows_available"], win)
	}
	if win["loss_windows_unobserved"] != true {
		t.Fatalf("a fund with no marks reported observed windows: %v", win["loss_windows_unobserved"])
	}
	if day, _ := win["loss_windows"].(map[string]any)["day"].(map[string]any); day == nil || day["covered"] != false || day["loss_kobo"].(float64) != 0 {
		t.Fatalf("unmeasured day window = %v, want covered=false with no invented figure", win["loss_windows"])
	}
	if br, isList := win["money_breaches"].([]any); !isList || len(br) != 0 {
		t.Fatalf("money_breaches = %#v with nothing measured, want an empty array (never null, never a verdict)", win["money_breaches"])
	}
	wantBreakerCoverage(t, win, "a fund with no marks yet")

	// Now give the fund a history: a balance of ₦60k observed 26 hours ago, and a fund holding
	// nothing now. The torn subscribe row is re-stamped ahead of that mark so the netted-flow term is
	// zero and the measured loss is exactly the baseline — 6,000,000 kobo, which breaches the daily
	// cap only, so the response must name one limit and not the other two.
	if _, err := pool.Exec(ctx, `UPDATE public.trading_fund_orders SET created_at = $1 WHERE idempotency_key = $2`,
		time.Now().Add(-30*time.Hour), key); err != nil {
		t.Fatalf("re-stamp the order row: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.trading_nav_snapshots (nav_per_unit_kobo,total_units,aum_kobo,clearing_kobo,as_of)
		VALUES ($1,$2,$3,$3,$4)`, 1_000_000, 0, 6_000_000, time.Now().Add(-26*time.Hour)); err != nil {
		t.Fatalf("seed a back-dated mark: %v", err)
	}
	win = wantStatus(t, do(t, r, http.MethodGet, "/api/v1/admin/trading/fund/health", "", ""), 200, "fund health with a measured loss")
	if win["loss_windows_unobserved"] != false {
		t.Fatalf("a fund with a baseline mark still reports unobserved windows: %v", win["loss_windows_unobserved"])
	}
	days, _ := win["loss_windows"].(map[string]any)["day"].(map[string]any)
	if days == nil {
		t.Fatalf("loss_windows = %v, want a day/week/month object", win["loss_windows"])
	}
	if days["loss_kobo"].(float64) != -6_000_000 || days["baseline_kobo"].(float64) != 6_000_000 || days["net_flow_kobo"].(float64) != 0 || days["covered"] != true {
		t.Errorf("day window = %v, want loss -6000000 from a 6000000 baseline with no netted flow, covered", days)
	}
	// Marks counts observations strictly INSIDE the window, and the sweep from step 7 wrote one at
	// "now" — so the density figure is non-zero here, which is also the proof that the windows are
	// read from the series the sentinel maintains rather than a parallel one. baseline_as_of is the
	// other half of the disclosure: this "daily" figure spans 26 hours, and the row says so.
	if days["marks"].(float64) < 1 {
		t.Errorf("day window marks = %v, want the sentinel's own observation counted: %v", days["marks"], days)
	}
	if asOf, _ := days["baseline_as_of"].(string); asOf == "" {
		t.Errorf("day window has no baseline instant to disclose: %v", days)
	} else if _, perr := time.Parse(time.RFC3339, asOf); perr != nil {
		t.Errorf("baseline_as_of = %q, want an RFC3339 instant an operator can read: %v", asOf, perr)
	}
	if br, _ := win["money_breaches"].([]any); len(br) != 1 || br[0] != "MAX_DAILY_LOSS" {
		t.Errorf("money_breaches = %#v, want exactly [MAX_DAILY_LOSS] against the deployed caps", win["money_breaches"])
	}
	caps, _ := win["money_limits_kobo"].(map[string]any)
	if caps == nil || caps["day"].(float64) != float64(lim.MaxDailyLossKobo) || caps["month"].(float64) != float64(lim.MaxMonthlyLossKobo) {
		t.Errorf("money_limits_kobo = %v, want the caps the verdict was computed against", win["money_limits_kobo"])
	}
	wantBreakerCoverage(t, win, "a measured fund")
	// The census is policy, so it must agree with the same serverPolicy() the verdict used. A drift
	// here means the row describes some other configuration than the one enforcing trades.
	if _, _, circuit, _, _ := serverPolicy(); len(risk.CircuitDeclared(circuit)) != len(covDeclared(win)) {
		t.Errorf("breaker_coverage configured disagrees with serverPolicy: %v", win["breaker_coverage"])
	}

	// An unreadable series is a third state, and it must not reuse the zeros of a healthy fund. The
	// table rename is the same fault the evaluate route is tested with above.
	const healProbe = "trading_nav_snapshots_healthprobe"
	if _, err := pool.Exec(ctx, `ALTER TABLE public.trading_nav_snapshots RENAME TO `+healProbe); err != nil {
		t.Fatalf("hide the snapshots table: %v", err)
	}
	broken := wantStatus(t, do(t, r, http.MethodGet, "/api/v1/admin/trading/fund/health", "", ""), 200, "fund health with an unreadable history")
	if _, err := pool.Exec(ctx, `ALTER TABLE public.`+healProbe+` RENAME TO trading_nav_snapshots`); err != nil {
		t.Fatalf("restore the snapshots table: %v", err)
	}
	if broken["loss_windows_available"] != false {
		t.Fatalf("an unreadable fund claimed measured windows: %v", broken["loss_windows_available"])
	}
	if errMsg, _ := broken["loss_windows_error"].(string); errMsg == "" {
		t.Errorf("the unreadable case carried no error text: %v", broken)
	}
	if br, _ := broken["money_breaches"].([]any); len(br) != 0 {
		t.Errorf("money_breaches = %#v for a fund whose books could not be read, want no verdict", broken["money_breaches"])
	}
	// Third state: the money windows go silent when the books cannot be read, and the breaker
	// census must NOT — asleep guards are a fact about the build, not about the fund.
	wantBreakerCoverage(t, broken, "an unreadable fund")
	// The halt axis is unaffected: this endpoint reports the sentinel's cached verdict, and the
	// money windows are a live read layered beside it.
	if broken["halted"] != true {
		t.Errorf("the health row lost its verdict while the tables were swapped: %v", broken)
	}
}

// covDeclared reads the configured list back out of a rendered row, so the assertion compares the
// wire against serverPolicy() rather than against a number typed into this file.
func covDeclared(body map[string]any) []any {
	cov, _ := body["breaker_coverage"].(map[string]any)
	out, _ := cov["configured"].([]any)
	return out
}

// The KYC bypass rail, driven from the wire.
//
// Why this function exists: the console's `bypassKyc` threw "no backend endpoint exists yet" before it
// reached its own fetch, so this route was never exercised from either side — the service suites call
// kyc.Service.Bypass directly (which proves the state machine) and the HTTP suite skipped it entirely.
// A mounted-but-untested route and an unmounted route look identical to an operator, which is the whole
// reason the dead button survived.
//
// What only the wire can show: the route is registered behind `trading.kyc.bypass.approve`; a refused
// two-person rule returns 400 *without* transitioning the case; the ack body is exactly
// {success,status} (frontend-admin's TradingWriteAck, which the case page reads); and the register row
// the compliance tab lists is the row this call wrote, carrying the requested time-box and cap.
func TestLiveDB_TradingHTTP_KycBypassRoute(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL — skipping trading HTTP KYC-bypass e2e")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	led := ledger.NewService(ledger.NewRepository(pool), (*goredis.Client)(nil))

	member := uuid.NewString()
	maker := uuid.NewString()   // the acting admin; the handler takes the maker from the token
	checker := uuid.NewString() // named in the body — the second approver
	for _, u := range []string{member, maker, checker} {
		if _, err := pool.Exec(ctx, `INSERT INTO auth.users (id, email) VALUES ($1,$2) ON CONFLICT DO NOTHING`, u, u+"@seed.test"); err != nil {
			t.Fatalf("seed user: %v", err)
		}
	}
	// Neither trading_kyc nor trading_kyc_bypass declares an FK to auth.users (the DDL keeps them
	// standalone), so testsupport's CASCADE does not reach them. Delete them by hand or the register
	// accumulates rows no test owns and the census below stops being about this run.
	t.Cleanup(func() {
		clean := context.Background()
		for _, id := range []string{member, maker, checker} {
			_, _ = pool.Exec(clean, `DELETE FROM public.trading_kyc_bypass WHERE user_id=$1 OR maker_id=$1 OR checker_id=$1`, id)
		}
		_, _ = pool.Exec(clean, `DELETE FROM public.trading_kyc WHERE user_id=$1`, member)
		_, _ = pool.Exec(clean, `DELETE FROM public.user_profiles WHERE id = ANY($1)`, []string{member, maker, checker})
		_, _ = pool.Exec(clean, `DELETE FROM auth.users WHERE id = ANY($1)`, []string{member, maker, checker})
	})
	testsupport.SetKycTier(t, ctx, pool, member, testsupport.KycTierUnlimited)

	router := tradingRouter(t, pool, led, member, maker)
	bypassPath := "/api/v1/admin/trading/kyc/" + member + "/bypass"
	wantStatus(t, do(t, router, http.MethodPost, "/api/v1/trading/kyc/submit", "", ""), 200, "member submits module KYC")

	// 1. One approver is not a bypass. The service refuses before the transition, and the table has a
	//    CHECK for the same rule — so a 200 here would mean both layers are inert.
	self := wantStatus(t, do(t, router, http.MethodPost, bypassPath, `{"checker_id":"`+maker+`","reason":"self-approved","ttl_days":14}`, ""), 400, "bypass with maker == checker")
	if self["success"] != false {
		t.Errorf("single-approver bypass body = %v, want success:false", self)
	}
	if still := wantStatus(t, do(t, router, http.MethodGet, "/api/v1/trading/kyc/status", "", ""), 200, "status after the refusal"); still["status"] != "SUBMITTED" {
		t.Errorf("refused bypass left the case at %v, want SUBMITTED", still["status"])
	}

	// 2. No written justification, and a window past the ceiling, are both refusals on their own terms.
	//    MAX_BYPASS_DAYS in the admin client is 30, which is kyc.MaxBypassTTL restated; 31 days proves
	//    the two agree without this file importing either constant.
	noWhy := wantStatus(t, do(t, router, http.MethodPost, bypassPath, `{"checker_id":"`+checker+`","reason":"   ","ttl_days":14}`, ""), 400, "bypass without a reason")
	if noWhy["success"] != false {
		t.Errorf("blank-reason bypass body = %v", noWhy)
	}
	tooLong := wantStatus(t, do(t, router, http.MethodPost, bypassPath, `{"checker_id":"`+checker+`","reason":"loose window","ttl_days":31}`, ""), 400, "bypass past MaxBypassTTL")
	if tooLong["success"] != false {
		t.Errorf("31-day bypass body = %v", tooLong)
	}
	for _, refused := range []map[string]any{self, noWhy, tooLong} {
		if msg, _ := refused["error"].(string); msg == "" {
			t.Errorf("a bypass refusal reached the wire with no reason an operator can act on: %v", refused)
		}
	}

	// 3. The real thing: two people, a reason, a bounded window, a reduced cap.
	ack := wantStatus(t, do(t, router, http.MethodPost, bypassPath, `{"checker_id":"`+checker+`","reason":"institutional client — docs verified offline","ttl_days":14,"exposure_cap_kobo":5000000}`, ""), 200, "two-person bypass")
	if ack["success"] != true || ack["status"] != "BYPASSED" {
		t.Fatalf("bypass ack = %v, want {success:true, status:BYPASSED} — TradingWriteAck is this shape", ack)
	}
	if len(ack) != 2 {
		t.Errorf("bypass ack carries %d keys (%v); the client types exactly success+status and the case page reloads for the record", len(ack), ack)
	}

	// 4. Bypass grants access WITH a time-box — the member rail must agree, or the exception is
	//    invisible to the account it was granted to.
	got := wantStatus(t, do(t, router, http.MethodGet, "/api/v1/trading/kyc/status", "", ""), 200, "status after bypass")
	if got["status"] != "BYPASSED" || got["has_access"] != true {
		t.Errorf("post-bypass status = %v, want BYPASSED with has_access true", got)
	}
	exp, _ := got["bypass_expires_at"].(string)
	if exp == "" {
		t.Fatalf("bypass_expires_at = %v; an untimed bypass is the §16B.1 failure this control exists to prevent", got["bypass_expires_at"])
	}
	expiry, err := time.Parse(time.RFC3339, exp)
	if err != nil {
		t.Fatalf("bypass_expires_at %q is not RFC3339: %v", exp, err)
	}
	if d := time.Until(expiry); d < 13*24*time.Hour || d > 15*24*time.Hour {
		t.Errorf("time-box = %v from now, want ~14 days", d)
	}

	// 5. The compliance register the admin console lists.
	reg := wantStatus(t, do(t, router, http.MethodGet, "/api/v1/admin/trading/kyc/bypass-register", "", ""), 200, "bypass register")
	rows, _ := reg["data"].([]any)
	var mine []map[string]any
	for _, raw := range rows {
		if r, _ := raw.(map[string]any); r["user_id"] == member {
			mine = append(mine, r)
		}
	}
	if len(mine) != 1 {
		t.Fatalf("register rows for this member = %d, want exactly 1 (%v)", len(mine), mine)
	}
	row := mine[0]
	if row["maker_id"] != maker || row["checker_id"] != checker {
		t.Errorf("register two-person columns = maker %v / checker %v, want %s / %s", row["maker_id"], row["checker_id"], maker, checker)
	}
	if row["reason"] != "institutional client — docs verified offline" {
		t.Errorf("register reason = %v — the justification is the audit trail", row["reason"])
	}
	// JSON numbers arrive as float64; the column is bigint, so a nil here means the cap was dropped
	// between the handler's bind and the INSERT — a bypass with no reduced exposure.
	if capped, _ := row["exposure_cap_kobo"].(float64); capped != 5_000_000 {
		t.Errorf("register exposure_cap_kobo = %T %v, want 5000000", row["exposure_cap_kobo"], row["exposure_cap_kobo"])
	}
	if _, hasID := row["id"].(string); !hasID {
		t.Errorf("register row has no id an operator could revoke by: %v", row)
	}
}
