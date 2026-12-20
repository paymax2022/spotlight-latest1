package trading

// The bypass register's exposure cap was a paper control, and this file is the proof of it
// and the pin that keeps it that way no longer.
//
// Census before this fix — `git grep -c -E 'exposure_cap|ExposureCap'` on the pre-fix tree:
// 43 matching lines over 12 code files (docs excluded), classified: kyc/repository.go's 13
// (INSERT/UPDATE/SELECT), kyc/service.go's 4 (the two wire structs and the Bypass write),
// handler.go's 2 (the admin request bind), the admin console's 19 (types, the
// queue/case/register cells, one modal's advice text, and two specs), the wire test's 3, and
// the migration DDL's 2. NOT ONE comparison against an amount. The seam the money path consults is
// wallet.AccessGate — `HasTradingAccess(ctx, userID) (bool, error)` — which cannot carry a
// number, and the pure rule `HasTradingAccess(status, bypassExpiresAt, now)` takes no cap
// argument either. So "reduced exposure cap while bypassed"
// (supabase/migrations/20261029000200_trading_kyc.sql:16) was recorded in two tables, printed
// in the console as a control, and enforced nowhere.
//
// The bound that DOES fire is a different one: the platform KYC tier's DAILY wallet-debit cap
// (finance/tiers.EnforceWalletDebitLimit, reached from ensureSubscribeDebit). Trading Module-KYC
// is deliberately decoupled from those tiers (same migration, line 4), so a Tier-3 member is
// unlimited and a Tier-2 member gets ₦200,000 *per day forever* — cumulative exposure never
// meets the number the compliance officer typed. This test therefore seeds every member at
// KycTierUnlimited: the ONLY thing allowed to refuse the deposit is the cap under test.
//
// Semantics chosen, and why: exposure = the mark-to-market kobo value of the member's held
// units (ValueOfUnits at the current NAV — the same figure /wallet reports), and the ceiling
// binds on cash IN. Redeem is never gated, because the fund's own doctrine is that freezing
// payouts traps a member's money behind the platform's problem (wallet/sentinel.go:13-15), and
// a cap that liquidates positions would be a margin call nobody asked for. NULL cap = unbounded,
// per the DDL comment, which is why the uncapped bypass below is a control case rather than an
// afterthought: it is what keeps this from being a blanket ban on bypassed members.

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"testing"

	goredis "github.com/redis/go-redis/v9"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/testsupport"
)

// position is what GET /api/v1/trading/wallet answers for the member bound to the router.
func position(t *testing.T, h http.Handler) (units, valueKobo float64) {
	t.Helper()
	m := wantStatus(t, do(t, h, http.MethodGet, "/api/v1/trading/wallet", "", ""), 200, "member position")
	u, _ := m["units"].(float64)
	v, _ := m["value_kobo"].(float64)
	return u, v
}

// orderRows counts trading_fund_orders rows under an idempotency key. A refusal that leaves one
// behind reserves units for money that never moved — the same "refusal that is not inert" test the
// halted-fund suite applies (TestLiveDB_TradingHTTP_FundHealthAndHalt).
func orderRows(t *testing.T, pool *pgxpool.Pool, idem string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM public.trading_fund_orders WHERE idempotency_key=$1`, idem).Scan(&n); err != nil {
		t.Fatalf("count orders for %s: %v", idem, err)
	}
	return n
}

func TestLiveDB_BypassExposureCapGatesSubscribes(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL — skipping trading exposure-cap e2e")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	led := ledger.NewService(ledger.NewRepository(pool), (*goredis.Client)(nil))

	capped := uuid.NewString()   // bypassed WITH a cap
	uncapped := uuid.NewString() // bypassed with exposure_cap_kobo omitted → NULL
	maker := uuid.NewString()
	checker := uuid.NewString()
	for _, u := range []string{capped, uncapped, maker, checker} {
		if _, err := pool.Exec(ctx, `INSERT INTO auth.users (id, email) VALUES ($1,$2) ON CONFLICT DO NOTHING`, u, u+"@seed.test"); err != nil {
			t.Fatalf("seed user: %v", err)
		}
	}
	// Everything that keys on the user goes through the shared helper: its catalog-driven unwind
	// removes the trading_fund_orders and ledger rows that block a user's deletion. A hand-written
	// DELETE list here leaked all four seeded users on this case's first run — silent, because
	// teardown errors are (correctly) not allowed to bury the real failure.
	testsupport.CleanupUsers(t, pool, capped, uncapped, maker, checker)
	// trading_kyc / trading_kyc_bypass have no FK to auth.users (migration 20261029000200), so the
	// helper cannot reach them and they are removed explicitly.
	t.Cleanup(func() {
		for _, id := range []string{capped, uncapped, maker, checker} {
			_, _ = pool.Exec(ctx, `DELETE FROM public.trading_kyc_bypass WHERE user_id=$1 OR maker_id=$1 OR checker_id=$1`, id)
		}
		_, _ = pool.Exec(ctx, `DELETE FROM public.trading_kyc WHERE user_id = ANY($1)`, []string{capped, uncapped})
	})
	// Unlimited tier on both members: the daily tier cap must not be what refuses these deposits.
	testsupport.SetKycTier(t, ctx, pool, capped, testsupport.KycTierUnlimited)
	testsupport.SetKycTier(t, ctx, pool, uncapped, testsupport.KycTierUnlimited)

	src, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountProviderClearing)
	if err != nil {
		t.Fatalf("sink account: %v", err)
	}
	if err := led.Credit(ctx, capped, "seed", "seed:cap:"+uuid.NewString(), src.ID, 20_000_000); err != nil {
		t.Fatalf("fund capped wallet: %v", err)
	}
	if err := led.Credit(ctx, uncapped, "seed", "seed:nocap:"+uuid.NewString(), src.ID, 20_000_000); err != nil {
		t.Fatalf("fund uncapped wallet: %v", err)
	}

	// Own the fund projection: with the clearing account drained and no units, NAV is exactly
	// ParNAVKobo, and a deposit priced at par mints units whose mark-to-market value equals the
	// cash in. That identity (value == Σ deposits) is what lets the boundary case below assert a
	// number instead of a range. Deposits and redemptions at par leave NAV at par, so the two
	// members can share the one fund without the second phase inheriting a drifted price.
	resetTradingFund(t, ctx, pool, led)

	const capKobo = 5_000_000 // ₦50,000
	submit := func(r http.Handler, who string) {
		wantStatus(t, do(t, r, http.MethodPost, "/api/v1/trading/kyc/submit", "", ""), 200, who+" submits module KYC")
	}
	bypass := func(r http.Handler, subject, body string) map[string]any {
		return wantStatus(t, do(t, r, http.MethodPost, "/api/v1/admin/trading/kyc/"+subject+"/bypass", body, ""), 200, "bypass "+subject)
	}

	// ── A. the capped member ──────────────────────────────────────────────────────────────
	capRouter := tradingRouter(t, pool, led, capped, maker)
	submit(capRouter, "capped member")
	ack := bypass(capRouter, capped, fmt.Sprintf(`{"checker_id":%q,"reason":"institutional client — docs verified offline","ttl_days":14,"exposure_cap_kobo":%d}`, checker, capKobo))
	if ack["status"] != "BYPASSED" {
		t.Fatalf("bypass ack = %v, want BYPASSED", ack)
	}

	first := "cap:one:" + uuid.NewString()
	m := wantStatus(t, do(t, capRouter, http.MethodPost, "/api/v1/trading/wallet/subscribe", `{"amount_kobo":4000000}`, first), 200, "deposit under the cap")
	if _, val := position(t, capRouter); val != 4_000_000 {
		t.Fatalf("value after the first deposit = %v, want 4000000 (par NAV, so value == cash in)", val)
	}
	if _, ok := m["units_minted"]; !ok {
		t.Fatalf("accepted deposit returned no units_minted: %v", m)
	}

	// The defect: this request reaches 6,000,000 kobo of exposure against a 5,000,000 cap, and
	// before the fix the server minted it happily.
	over := "cap:over:" + uuid.NewString()
	ref := wantStatus(t, do(t, capRouter, http.MethodPost, "/api/v1/trading/wallet/subscribe", `{"amount_kobo":2000000}`, over), http.StatusForbidden, "deposit past the cap")
	if ref["code"] != "EXPOSURE_CAP_EXCEEDED" {
		t.Errorf("cap refusal envelope = %v, want code EXPOSURE_CAP_EXCEEDED so a client can distinguish it from MODULE_KYC_REQUIRED", ref)
	}
	if msg, _ := ref["error"].(string); msg == "" {
		t.Errorf("cap refusal carries no reason an operator or member can act on: %v", ref)
	}
	// A refusal must be inert: no reserved order, no minted units, no moved cash.
	if n := orderRows(t, pool, over); n != 0 {
		t.Errorf("the refused subscribe left %d order row(s) behind", n)
	}
	if _, val := position(t, capRouter); val != 4_000_000 {
		t.Errorf("position after the refusal = %v kobo, want the untouched 4000000", val)
	}

	// Boundary: the cap is a ceiling, not an early refusal — reaching it exactly is allowed.
	// Flipping `>` to `>=` in the guard turns THIS case red, which is what makes the previous two
	// assertions about the number rather than about a symptom.
	at := "cap:exact:" + uuid.NewString()
	wantStatus(t, do(t, capRouter, http.MethodPost, "/api/v1/trading/wallet/subscribe", fmt.Sprintf(`{"amount_kobo":%d}`, capKobo-4_000_000), at), 200, "deposit up to the cap")
	if _, val := position(t, capRouter); val != capKobo {
		t.Fatalf("position at the ceiling = %v, want %d", val, capKobo)
	}
	// Replay of the deposit that filled the ceiling must still be ACCEPTED. This case is why the
	// guard sits after the replay branch inside reserveSubscribe: the cash already moved, so a
	// cap check placed first would answer 403 to a client retrying after a dropped response — a
	// refusal on an order the ledger has paid for. Moving the guard above that branch reddens this.
	replay := wantStatus(t, do(t, capRouter, http.MethodPost, "/api/v1/trading/wallet/subscribe", fmt.Sprintf(`{"amount_kobo":%d}`, capKobo-4_000_000), at), 200, "replay of the deposit that filled the ceiling")
	if replay["units_minted"].(float64) != float64(capKobo-4_000_000) {
		t.Errorf("replayed subscribe minted %v, want the pinned %d", replay["units_minted"], capKobo-4_000_000)
	}
	if _, val := position(t, capRouter); val != capKobo {
		t.Errorf("position after the replay = %v, want the unchanged %d — a replay must not double-mint", val, capKobo)
	}
	// One kobo more, with a funded wallet and open access: only the cap can be refusing this.
	one := "cap:kobo:" + uuid.NewString()
	if rec := do(t, capRouter, http.MethodPost, "/api/v1/trading/wallet/subscribe", `{"amount_kobo":1}`, one); rec.Code != http.StatusForbidden {
		t.Errorf("deposit of 1 kobo past the ceiling = %d (%s), want 403", rec.Code, rec.Body.String())
	}

	// The cap binds cash IN; it never traps money already in. This is the fund's standing
	// doctrine for every halt, and a cap that liquidated or froze a position would be a margin
	// call the migration never asked for.
	held, _ := position(t, capRouter)
	redeem := wantStatus(t, do(t, capRouter, http.MethodPost, "/api/v1/trading/wallet/redeem", fmt.Sprintf(`{"units":%d}`, int64(held)), "cap:redeem:"+uuid.NewString()), 200, "redeem everything while capped")
	if redeem["success"] != true {
		t.Fatalf("capped member could not exit: %v", redeem)
	}
	if after, val := position(t, capRouter); after != 0 || val != 0 {
		t.Errorf("after a full redeem position = %v units / %v kobo, want 0/0", after, val)
	}
	// And with the position back to zero, the ceiling is available again — the cap is a
	// standing limit on exposure, not a one-shot spend allowance.
	wantStatus(t, do(t, capRouter, http.MethodPost, "/api/v1/trading/wallet/subscribe", `{"amount_kobo":3000000}`, "cap:again:"+uuid.NewString()), 200, "re-deposit after exiting")

	// ── B. control: a bypass with NO recorded cap stays unbounded ─────────────────────────
	noCapRouter := tradingRouter(t, pool, led, uncapped, maker)
	submit(noCapRouter, "uncapped member")
	if ack := bypass(noCapRouter, uncapped, fmt.Sprintf(`{"checker_id":%q,"reason":"pilot cohort — full KYC in progress","ttl_days":14}`, checker)); ack["status"] != "BYPASSED" {
		t.Fatalf("uncapped bypass ack = %v", ack)
	}
	wantStatus(t, do(t, noCapRouter, http.MethodPost, "/api/v1/trading/wallet/subscribe", `{"amount_kobo":12000000}`, "nocap:one:"+uuid.NewString()), 200, "deposits for a cap-less bypass")
	if _, val := position(t, noCapRouter); val != 12_000_000 {
		t.Errorf("uncapped member position = %v, want 12000000 — NULL means no ceiling (DDL: 'NULL = none')", val)
	}

	// ── C. the ceiling belongs to the BYPASSED record, not to the register's history ──────
	// Every non-bypass transition writes NULL over bypass_expires_at/exposure_cap_kobo
	// (kyc/repository.go Apply: capExpr is "NULL" unless KeepBypassFields), and the FSM forbids
	// BYPASSED→APPROVED (transitions table: Bypassed → {Expired, UnderReview}). So the honest
	// path out of a bypass is review → approve, and afterwards the register row still carries
	// 5,000,000 while the live record carries nothing. If enforcement ever read the REGISTER
	// instead of the record, an approved — fully verified — member would stay capped by a
	// decision that no longer applies to them. That is the mirror image of the stale-badge
	// defect step 5b removed from the console, so this case pins the direction deliberately.
	approveRouter := tradingRouter(t, pool, led, capped, maker)
	wantStatus(t, do(t, approveRouter, http.MethodPost, "/api/v1/admin/trading/kyc/"+capped+"/review", "", ""), 200, "take the bypassed member into review")
	if _, val := position(t, approveRouter); val != 3_000_000 {
		t.Fatalf("position during review = %v, want the 3000000 still held — review must not liquidate", val)
	}
	wantStatus(t, do(t, approveRouter, http.MethodPost, "/api/v1/admin/trading/kyc/"+capped+"/approve", `{"reason_code":"id_verified"}`, ""), 200, "approve the member")
	wantStatus(t, do(t, approveRouter, http.MethodPost, "/api/v1/trading/wallet/subscribe", `{"amount_kobo":9000000}`, "cap:cleared:"+uuid.NewString()), 200, "an approved member is not bound by a bypass cap that no longer applies")
	if _, val := position(t, approveRouter); val != 12_000_000 {
		t.Errorf("approved member position = %v, want 12000000 (3,000,000 held + 9,000,000 deposited)", val)
	}
}
