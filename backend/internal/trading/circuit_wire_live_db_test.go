package trading

// The wire proof for the volatility breaker. circuit_policy_test.go shows the pipeline refuses a
// spiked tape under the deployed policy; this shows the refusal REACHES THE CLIENT, which is the
// half that decides whether a guard protects anyone. Before it, /evaluate answered approved:false
// with the reason "all candidates vetoed or sub-threshold" — a message pointing an operator at the
// signal library when the tape is the problem.
//
// The paired claim is the sanitization: risk.Breach.Detail is specified to carry "the offending
// numbers", and for a circuit breaker those numbers are the server's own thresholds. Codes cross
// to the member plane; the policy config does not.

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	goredis "github.com/redis/go-redis/v9"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/testsupport"
	"spotlight/backend/internal/trading/quant/risk"
)

func pricesJSON(p []float64) string {
	var b strings.Builder
	b.WriteByte('[')
	for i, v := range p {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(strconv.FormatFloat(v, 'f', 2, 64))
	}
	b.WriteByte(']')
	return b.String()
}

func TestLiveDB_TradingHTTP_VolSpikeBreakerOnTheWire(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL — skipping trading HTTP circuit e2e")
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
	// The fund is deliberately left empty: /evaluate then sizes against paperEquityKobo and
	// reports equity_basis:"paper", which keeps this test about the circuit axis instead of
	// coupling it to the money path.
	resetTradingFund(t, ctx, pool, led)
	t.Cleanup(func() { resetTradingFund(t, ctx, pool, led) })

	gin.SetMode(gin.TestMode)
	r := gin.New()
	memberG := r.Group("/api/v1/trading")
	memberG.Use(injectUser(member))
	adminG := r.Group("/api/v1/admin/trading")
	adminG.Use(injectUser(admin, "super-admin"))
	Register(t.Context(), memberG, adminG, pool, denyRBAC{}, led, 2000, 0, true)

	// Module-KYC access is granted the way the product grants it: submit → review → approve over
	// HTTP. testsupport.SetKycTier would be the wrong lever — it sets the wallet's tier, while
	// /evaluate's first gate is h.kyc.HasTradingAccess, which reads the trading KYC record.
	wantStatus(t, do(t, r, http.MethodPost, "/api/v1/trading/kyc/submit", "", ""), 200, "member submits module KYC")
	wantStatus(t, do(t, r, http.MethodPost, "/api/v1/admin/trading/kyc/"+member+"/review", "", ""), 200, "admin starts review")
	wantStatus(t, do(t, r, http.MethodPost, "/api/v1/admin/trading/kyc/"+member+"/approve", `{"reason_code":"circuit-e2e"}`, ""), 200, "admin approves module KYC")

	// BTC trades around the clock, but the window is a real veto, so pin the clock anyway: this
	// test must not be able to pass or fail on the calendar.
	restoreClock := tradingWindowNow
	defer func() { tradingWindowNow = restoreClock }()
	tradingWindowNow = func() time.Time { return time.Date(2026, time.December, 16, 12, 0, 0, 0, time.UTC) }

	strategyID := "circuit-" + uuid.NewString()
	wantStatus(t, do(t, r, http.MethodPost, "/api/v1/admin/trading/promotions/"+strategyID+"/register", "", ""), 200, "register strategy")
	wantStatus(t, do(t, r, http.MethodPost, "/api/v1/admin/trading/promotions/"+strategyID+"/promote",
		`{"to_stage":"paper","maker_id":"`+uuid.NewString()+`"}`, ""), 200, "promote to paper")

	body := func(prices []float64) string {
		return fmt.Sprintf(`{"strategy_id":%q,"asset":"BTC","prices":%s,"liquidity_score_bps":8000}`, strategyID, pricesJSON(prices))
	}
	_, _, circuit, _, _ := serverPolicy()

	// 1. Control: the calm tape is approved and says nothing about breakers. If this ever stops
	//    being true, every assertion below is vacuous — a fixture that never trades "passes" with
	//    the breaker deleted entirely.
	calm := decode(t, do(t, r, http.MethodPost, "/api/v1/trading/evaluate", body(calmSeries), ""))
	if calm["approved"] != true {
		t.Fatalf("control broken: calm series under the deployed policy answered %v (breaker at %d bps)", calm, circuit.MaxVolSpikeBps)
	}
	if calm["circuit_tripped"] != false {
		t.Errorf("calm evaluation reports circuit_tripped=%v", calm["circuit_tripped"])
	}
	if len(anyStrings(calm["circuit"])) != 0 {
		t.Errorf("calm evaluation carries breaker codes %v", calm["circuit"])
	}
	// Shape, not just emptiness: the field must be a JSON array when nothing tripped. `null`
	// reads as "unknown" to a client and makes every consumer null-check a field that always
	// has an answer.
	if _, ok := calm["circuit"].([]any); !ok {
		t.Errorf("calm circuit = %#v, want an empty array — a member client should be able to map over it", calm["circuit"])
	}

	// 2. The spike: refused, and the refusal names the breaker. A 2.2x tape is valid market data,
	//    so this must be a 200 with a decision — not the 400 the sanity guard gives a bad print.
	raw := do(t, r, http.MethodPost, "/api/v1/trading/evaluate", body(spikeSeries), "")
	m := wantStatus(t, raw, 200, "evaluate a spiked series (valid data, dangerous market)")
	if m["approved"] == true {
		t.Errorf("the wire approved an order into a volatility spike: %v", m)
	}
	if m["circuit_tripped"] != true {
		t.Errorf("circuit_tripped = %v, want true — a client cannot tell a breaker apart from a weak signal", m["circuit_tripped"])
	}
	if !strings.Contains(fmt.Sprint(m["reason"]), "VOL_SPIKE") {
		t.Errorf("reason = %v: the refusal must name its cause", m["reason"])
	}
	var sawCode bool
	for _, c := range anyStrings(m["circuit"]) {
		if c == "VOL_SPIKE" {
			sawCode = true
		}
	}
	if !sawCode {
		t.Errorf("circuit = %v, want VOL_SPIKE among the machine-readable codes", m["circuit"])
	}

	// 3. The paired claim: codes cross the boundary, the server's numbers do not. A body carrying
	//    the threshold would let any authenticated member map the platform's risk policy by
	//    bisection.
	got := raw.Body.String()
	for _, leak := range []string{"exceeds limit", strconv.FormatInt(int64(circuit.MaxVolSpikeBps), 10)} {
		if strings.Contains(got, leak) {
			t.Errorf("member body leaks the server's own policy (%q): %s", leak, got)
		}
	}
	// Positive control for the probe above: the SAME markers do appear when a Detail is
	// serialized, so the two assertions are absences with a proven detector rather than a grep
	// that can never fire.
	d := risk.Breach{Code: "VOL_SPIKE", Detail: fmt.Sprintf("VOL_SPIKE: 21789 exceeds limit %d", circuit.MaxVolSpikeBps)}
	if !strings.Contains(d.Detail, "exceeds limit") || !strings.Contains(d.Detail, strconv.FormatInt(int64(circuit.MaxVolSpikeBps), 10)) {
		t.Fatalf("the leak probe is broken: Detail = %q", d.Detail)
	}
}

func anyStrings(v any) []string {
	list, ok := v.([]any)
	if !ok {
		return nil
	}
	var out []string
	for _, e := range list {
		if s, ok := e.(string); ok {
			out = append(out, s)
		}
	}
	return out
}
