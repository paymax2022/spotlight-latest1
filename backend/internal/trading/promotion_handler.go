package trading

import (
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"spotlight/backend/go-common/ginutil"
	"spotlight/backend/internal/trading/ladder"
	"spotlight/backend/internal/trading/marketdata"
	"spotlight/backend/internal/trading/quant/committee"
	"spotlight/backend/internal/trading/quant/pipeline"
	"spotlight/backend/internal/trading/quant/regime"
	"spotlight/backend/internal/trading/quant/risk"
)

// tradingWindowNow is the handler's clock, and it is a variable only so the e2e can pin an
// instant. The window is NEVER taken from the request: a caller that supplies its own
// timestamp can declare any market open, which is the same reason the risk limits, quorum,
// and ladder above are server-fixed. Production reads the wall clock in UTC.
var tradingWindowNow = func() time.Time { return time.Now().UTC() }

// paperEquityKobo is the notional equity a paper evaluation is sized against
// (₦1,000,000). It is a display/sizing basis only — no real cash is involved.
const paperEquityKobo = 100_000_000

// serverPolicy returns the risk, ladder, circuit, and committee configuration for
// an evaluation. CRITICAL: this comes ENTIRELY from the server, never the request
// body — a caller must never be able to weaken its own risk limits, quorum, or
// drawdown ladder. The client supplies only market data.
func serverPolicy() (risk.Limits, risk.DrawdownLadderConfig, risk.CircuitConfig, committee.Config, risk.Bps) {
	limits := risk.Limits{
		MaxDailyLossKobo: 5_000_000, MaxWeeklyLossKobo: 12_000_000, MaxMonthlyLossKobo: 25_000_000,
		MaxDrawdownBps: 2000, MaxOpenPositions: 5, MaxPositionKobo: 30_000_000,
		MaxPositionFracBps: 2500, MaxGrossLeverageBps: 15_000, MaxCorrelatedFracBps: 6000,
		MinConfidenceBps: 6000, AllowedAssets: []string{"BTC", "ETH", "EURUSD", "GBPUSD"},
	}
	ldr := risk.DrawdownLadderConfig{ReduceAtBps: 500, HedgeAtBps: 1000, FlatAtBps: 1500, HaltAtBps: 2000}
	// MaxVolSpikeBps is 2.0x, and the number is placed rather than picked. regime.Classify
	// refuses a Crisis series (>=3.0x) before any candidate is screened, so a breaker at or above
	// that ratio can never be reached: it shipped at 30_000 — the crisis ratio itself — which
	// made the axis unreachable no matter who populated it. 2.0x sits strictly inside the band the
	// classifier leaves tradeable, above the 1.5x high_vol label so it is not a duplicate of it.
	// Measured on the deployed policy, a 2.18x series was previously labelled trending and
	// approved at the full 25,000,000-kobo size because the trend label outranks the vol band;
	// circuit_policy_test.go pins both edges so the threshold cannot drift back into the dead zone
	// or into the regime's own.
	circuit := risk.CircuitConfig{MaxConsecutiveLosses: 5, MaxLossRateBps: 6000, MaxSlippageBps: 50, MaxVolSpikeBps: 20_000}
	comm := committee.Config{QuorumBps: 6000, MinConfidenceBps: 6000, RequireSupervisor: true}
	return limits, ldr, circuit, comm, 1000 // target vol 10%
}

func returnsFrom(prices []float64) []float64 {
	if len(prices) < 2 {
		return nil
	}
	r := make([]float64, 0, len(prices)-1)
	for i := 1; i < len(prices); i++ {
		if prices[i-1] == 0 {
			r = append(r, 0)
			continue
		}
		r = append(r, (prices[i]-prices[i-1])/prices[i-1])
	}
	return r
}

// Evaluate runs the deterministic pipeline for a strategy on client-supplied market
// data and returns the decision + reasoning trace. It is gated by Module-KYC access
// AND the strategy's ladder stage (must be Paper or above). Risk/committee config is
// SERVER-fixed. It never places an order — the response is explicitly labelled
// executed:false because this build has no venue adapter.
func (h *Handler) Evaluate(c *gin.Context) {
	// Cap the body before it is decoded: prices is an unbounded array and every
	// strategy in the catalog scans it, so without this one authenticated member can
	// make the server allocate and loop for as long as they like.
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, evaluateMaxBodyBytes)
	var body struct {
		StrategyID        string    `json:"strategy_id"`
		Asset             string    `json:"asset"`
		Prices            []float64 `json:"prices"`
		LiquidityScoreBps int64     `json:"liquidity_score_bps"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{
				"success": false, "error": fmt.Sprintf("request body exceeds %d bytes", evaluateMaxBodyBytes),
				"code": "BODY_TOO_LARGE",
			})
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "invalid body"})
		return
	}
	if code, msg := evaluateGuard(body.StrategyID, body.Asset, body.Prices, body.LiquidityScoreBps); code != "" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": msg, "code": code})
		return
	}
	ctx := c.Request.Context()

	// Gate 1: the caller must hold Module-KYC trading access.
	access, err := h.kyc.HasTradingAccess(ctx, ginutil.UserID(c))
	if err != nil {
		httpErr(c, err)
		return
	}
	if !access {
		c.JSON(http.StatusForbidden, gin.H{"success": false, "error": "Module-KYC approval required", "code": "MODULE_KYC_REQUIRED"})
		return
	}
	// Gate 2: the strategy must be on the ladder at Paper or above.
	stage, ok, err := h.promo.Evaluable(ctx, body.StrategyID)
	if err != nil {
		httpErr(c, err)
		return
	}
	if !ok {
		c.JSON(http.StatusForbidden, gin.H{"success": false, "error": "strategy not eligible for evaluation (stage " + string(stage) + ")", "code": "STRATEGY_NOT_ELIGIBLE"})
		return
	}

	limits, ldr, circuit, comm, targetVol := serverPolicy()
	rets := returnsFrom(body.Prices)
	// Classify measures the most recent window against the longer history, which is
	// the only way a volatility spike can read as a spike. See volWindows.
	recentRets, baselineVol := volWindows(rets)

	// Size and de-risk against the FUND. Every cap below (MaxPositionFracBps,
	// MaxPositionKobo, the drawdown ladder) is defined against real equity, so the constant
	// this handler used to pass made them meaningless: a fund holding ₦25,000 was told a
	// ₦250,000 position was a clean risk approval.
	fs, err := h.wal.FundRiskState(ctx)
	if err != nil {
		// A fund the server cannot read is a DEPENDENCY failure, not bad input — the shared
		// error mapper's default here is 400, which would blame the caller for the database.
		// Falling back to the paper constant instead would be a guard that fails open, so the
		// answer is loud, retryable, and never a decision built on a number we invented.
		c.JSON(http.StatusServiceUnavailable, gin.H{
			"success": false, "error": "fund risk state unavailable",
			"code": "FUND_STATE_UNAVAILABLE", "retryable": true,
		})
		return
	}
	// A fund with no capital is the NORMAL state at the PAPER ladder stage (§12): sizing
	// against zero would floor every order to SIZED_TO_ZERO and no strategy could ever be
	// evaluated there. The fallback is deliberate, and it is reported to the caller as
	// equity_basis:"paper" so nobody mistakes it for the fund's own number.
	state := risk.PortfolioState{EquityKobo: paperEquityKobo, PeakEquityKobo: paperEquityKobo}
	basis := "paper"
	if fs.HasCapital() {
		state.EquityKobo = fs.EquityKobo
		state.PeakEquityKobo = fs.PeakEquityKobo
		basis = "fund"
	}
	// The fund's own realized-loss windows, written ONCE for both branches above. Until this line
	// no production path filled these three fields at all: the handler built the state with two
	// struct literals, neither of which mentioned them, so MaxDailyLossKobo / MaxWeeklyLossKobo /
	// MaxMonthlyLossKobo (₦50k, ₦120k, ₦250k in the deployed policy) were compared against a
	// permanent zero and could never fire. One literal plus one named projection is the structural
	// half of the fix — there is no second construction site to forget, and the admin health surface
	// reports through the SAME call, so the console and the gate cannot disagree about the figures.
	//
	// They are projected on the paper branch too. The caps are absolute kobo, so they belong to the
	// fund that exists, not to the equity fiction used to size an order at the PAPER ladder stage:
	// a fund that has already bled ₦50k must not gain a fresh allowance because it has no capital
	// to trade with yet.
	state = state.WithRealizedLosses(fs.Losses.Day.LossKobo, fs.Losses.Week.LossKobo, fs.Losses.Month.LossKobo)
	// Positions stays empty and OpenPositionCount stays 0 because this build places no
	// orders — that is the true state, not a stub. The per-position and correlated-position
	// caps become live with the venue adapter.
	res := pipeline.Evaluate(pipeline.Inputs{
		Asset: body.Asset, Prices: body.Prices, Returns: recentRets,
		BaselineVolBps: baselineVol, LiquidityScoreBps: regime.Bps(body.LiquidityScoreBps),
		RegimeConfig: regime.DefaultConfig(),
		State:        state,
		Limits:       limits, Ladder: ldr, CircuitConfig: circuit,
		WithinWindow: marketdata.WithinTradingWindow(body.Asset, tradingWindowNow()), TargetVolBps: targetVol, Committee: comm,
	})

	c.JSON(http.StatusOK, gin.H{
		"success":  true,
		"stage":    string(stage),
		"executed": false, // no venue adapter in this build — eligibility/paper only
		"note":     "decision only; no order was placed",
		"regime":   res.Regime.Regime,
		"approved": res.Approved,
		"reason":   res.Reason,
		"order":    res.Final,
		// Which equity the size was derived from. "paper" means the fund holds no capital
		// yet, which is the normal state at the PAPER ladder stage (§12).
		"equity_basis": basis,
		// A refusal has two very different causes a client must not conflate: the signal was
		// weak, or the market is dangerous. Without this pair, a member sees only
		// approved:false + a prose reason, and a breaker that protects the fund reads as a
		// strategy underperforming. circuit carries the machine codes ONLY — risk.Breach.Detail
		// embeds the server's own thresholds (that is what makes it useful in a log), so
		// projecting Codes is the sanitization boundary: the answer crosses, the policy
		// configuration does not. An authenticated member could otherwise bisect the platform's
		// risk limits through this endpoint.
		"circuit_tripped": len(res.CircuitTrips) > 0,
		"circuit":         risk.Codes(res.CircuitTrips),
		// The same scope-level treatment for the fund's own money: MAX_DAILY_LOSS and its two
		// siblings were invisible on this wire even after the gate began vetoing, because the only
		// place they surfaced was inside a per-candidate veto list this endpoint never returns.
		// Codes only, for the same reason as `circuit` — Detail carries the thresholds.
		"money_blocked": len(res.Blocked) > 0,
		"blocked":       risk.Codes(res.Blocked),
		// The same honesty for the breakers that could not be consulted. Codes only, as above: the
		// "why" text names internal dependencies and belongs on the admin row. A member reading
		// circuit:false now also reads which guards were awake to produce that false.
		"breaker_unmeasured": risk.Codes(res.Unmeasured),
	})
}

// Strategies returns the sanitized promotion ladder for member transparency (§12):
// which strategies run the fund and at what validated maturity. No governance
// internals (verdict/track-record/circuit/maker-checker/audit) are exposed.
func (h *Handler) Strategies(c *gin.Context) {
	rows, err := h.promo.PublicList(c.Request.Context())
	if err != nil {
		httpErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": rows})
}

func (h *Handler) AdminPromoteRegister(c *gin.Context) {
	if err := h.promo.Register(c.Request.Context(), c.Param("id")); err != nil {
		httpErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "stage": ladder.StageNotPromoted})
}

func (h *Handler) AdminPromoteList(c *gin.Context) {
	rows, err := h.promo.List(c.Request.Context())
	if err != nil {
		httpErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": rows})
}

func (h *Handler) AdminPromoteGet(c *gin.Context) {
	st, err := h.promo.Get(c.Request.Context(), c.Param("id"))
	if err != nil {
		httpErr(c, err)
		return
	}
	evs, err := h.promo.Events(c.Request.Context(), c.Param("id"), 50)
	if err != nil {
		httpErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "strategy": st, "events": evs})
}

// AdminPromote — the authenticated admin is the CHECKER; maker_id (body) must
// differ (two-person). Risk/legal sign-off flags are required for Canary→Live and
// enforced by the ladder gate. The validation verdict + track record come from the
// strategy record, not the request.
func (h *Handler) AdminPromote(c *gin.Context) {
	var body struct {
		ToStage        string `json:"to_stage"`
		MakerID        string `json:"maker_id"`
		RiskSignedOff  bool   `json:"risk_signed_off"`
		LegalSignedOff bool   `json:"legal_signed_off"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "invalid body"})
		return
	}
	st, err := h.promo.Promote(c.Request.Context(), ginutil.UserID(c), c.Param("id"), ladder.Stage(body.ToStage), body.MakerID, body.RiskSignedOff, body.LegalSignedOff)
	if err != nil {
		httpErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "stage": st.Stage})
}

func (h *Handler) AdminDemote(c *gin.Context) {
	var body struct {
		ToStage string `json:"to_stage"`
		Reason  string `json:"reason"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "invalid body"})
		return
	}
	st, err := h.promo.Demote(c.Request.Context(), ginutil.UserID(c), c.Param("id"), ladder.Stage(body.ToStage), body.Reason)
	if err != nil {
		httpErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "stage": st.Stage})
}

func (h *Handler) AdminHalt(c *gin.Context) {
	var body struct {
		Reason string `json:"reason"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "invalid body"})
		return
	}
	st, err := h.promo.Halt(c.Request.Context(), ginutil.UserID(c), c.Param("id"), body.Reason)
	if err != nil {
		httpErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "stage": st.Stage})
}

// AdminReadiness records the latest validation verdict + track-record days (and
// circuit state) — the inputs a promotion is judged on. Never changes the stage.
func (h *Handler) AdminReadiness(c *gin.Context) {
	var body struct {
		ValidationPassed bool `json:"validation_passed"`
		TrackRecordDays  int  `json:"track_record_days"`
		CircuitTripped   bool `json:"circuit_tripped"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "invalid body"})
		return
	}
	st, err := h.promo.SetReadiness(c.Request.Context(), ginutil.UserID(c), c.Param("id"), body.ValidationPassed, body.TrackRecordDays, body.CircuitTripped)
	if err != nil {
		httpErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "strategy": st})
}
