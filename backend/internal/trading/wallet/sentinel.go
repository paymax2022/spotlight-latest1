package wallet

// The fund sentinel: the production caller of Reconcile and SnapshotNAV.
//
// Commit 1 of this arc replaced the cash axis's self-comparison with a real
// journal↔ledger pairing scan. A scan nobody runs is the SAME defect it was written to
// fix — risk.Inputs.Circuit was a circuit-breaker field no caller ever populated, and its
// unit test stayed green because the guard was unreachable rather than satisfied. So this
// file owns the run loop, the verdict, and the consequence:
//
//   - every FundSentinelInterval, snapshot the NAV (immutable history the ladder and the
//     drawdown gate read) and run the integrity scan;
//   - drift, or a scan that could not run, HALTS the fund: Subscribe refuses new cash.
//     Redeem stays open — the fund's integrity is the platform's problem, and freezing
//     payouts would trap a member's own money behind it;
//   - a clean sweep releases the halt by itself. Nothing is one-way: the moment the
//     missing leg is posted, deposits resume on the next pass;
//   - every verdict is ALSO written to public.trading_fund_health, because the in-memory
//     copy dies with the process and cannot be read by an operator or by the Operations
//     console. The write is an echo, never a gate: a database that cannot store the verdict
//     must not reopen a torn fund.
//
// The scan window is floored at the PREVIOUS SWEEP'S START, never its end. ledger_entries
// is append-only here (the no_update_delete / no_truncate triggers raise 23001), so drift
// is always a leg that was never written, and the only way to be sure a torn write cannot
// fall between two runs is to let the windows overlap and re-report. Re-reporting is
// harmless because the halt is idempotent and the reason string carries the counts.

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"
)

const (
	// FundSentinelInterval is how often the sweep runs. One hour matches the other
	// financial house-keeping loops (fractionalre's auto-invest runner) and is short enough
	// that a halt lands within a working hour of the tear it is reacting to.
	FundSentinelInterval = time.Hour

	// fundSweepGrace tolerates an in-flight rail, not a broken one. Redeem writes the
	// settled order and posts the payout in separate transactions, so a seconds-old gap is
	// normal traffic; ten minutes is far past any retry a client can make, so a gap that
	// outlives it is the crash this control exists to see. The mint axis ignores grace
	// entirely — an unbacked unit is corruption at any age.
	fundSweepGrace = 10 * time.Minute

	// fundSweepToleranceKobo is zero on purpose. The AUM axis is still a self-comparison
	// (paper mode has no positions), so any nonzero tolerance here would only learn to
	// mask a future venue's real disagreement.
	fundSweepToleranceKobo int64 = 0

	// fundSweepTimeout bounds one pass, so a stalled database cannot pin the goroutine and
	// silently stop every later sweep.
	fundSweepTimeout = 5 * time.Minute

	// fundHealthWriteTimeout bounds only the durable echo of a verdict. It is short because
	// the write is not the point of the sweep — losing the row is a dashboard gap, and the
	// next pass rewrites it. Without a bound, one stalled write would hold the sweep goroutine
	// and silently stop every later pass: the failure this sentinel exists to catch.
	//
	// A const on purpose. The budget a test shortens lives on the Service
	// (withFundHealthBudget), so rewriting the shared value is not even possible: a test that
	// overrode THIS would prove only that its own number is honoured, and a constant quietly
	// widened to "forever" would sail through it.
	fundHealthWriteTimeout = 10 * time.Second
)

// The stored vocabulary of public.trading_fund_health (migration
// 20272700000000_trading_fund_health.sql). FundStateNeverSwept is written ONLY by that
// migration's seed row: a sweep that ran has always looked at something, so no Go path
// produces it. Keeping it here (rather than inline in the SQL) is what lets the operations
// registry and this module agree on what the three states mean.
const (
	FundStateClean      = "clean"
	FundStateHalted     = "halted"
	FundStateNeverSwept = "never_swept"
)

// ErrFundHalted is returned when the fund's last sentinel verdict is drift. It carries the
// verdict reason so the wire response is triageable, not just the log.
var ErrFundHalted = errors.New("trading: fund halted by the integrity sentinel — new deposits suspended")

// FundHealth is one sweep's verdict, kept on the service so the money path can act on it.
//
// The zero value means "no sweep has run", which is NOT a halt: the sentinel is an
// addition to the money path, and a service that has not swept yet must behave exactly as
// it did before. A sweep that ERRORED is stored as OK=false, so "we could not look" halts
// the fund rather than reporting it clean.
type FundHealth struct {
	OK      bool
	Reason  string
	SweptAt time.Time
	Pairing ReconcileResult
	// SnapshotErr records a NAV-history write failure without halting the fund: a lost
	// history row is a bookkeeping miss, and member deposits do not stop for one. It is
	// carried so the admin health surface can show it and an operator can alert on it.
	SnapshotErr error
}

// fundSweepDeps is the sweep's seam (same shape as fractionalre's autoInvestRunnerDeps):
// the judgement below is testable without a database, which is how the halt-vs-error rules
// get pinned precisely.
type fundSweepDeps struct {
	snapshot func(ctx context.Context, idem string) (navKobo, totalUnits int64, err error)
	// reconcile is the integrity scan, called with the knobs the sweep owns.
	reconcile func(ctx context.Context, toleranceKobo int64, grace time.Duration, since time.Time) (ReconcileResult, error)
}

// navSnapshotIdem is deterministic to the MINUTE, so two API instances sweeping at the
// same time re-drive one row (trading_nav_snapshots has a unique idempotency index with
// ON CONFLICT DO UPDATE) instead of duplicating history.
func navSnapshotIdem(start time.Time) string {
	return "fund:nav:" + start.UTC().Format("200601021504")
}

// runFundSweep is the sentinel's whole judgement, and the returned time is the floor the
// NEXT sweep must use — this sweep's start, so the windows overlap.
func runFundSweep(ctx context.Context, d fundSweepDeps, start, prevFloor time.Time, grace time.Duration, toleranceKobo int64) (FundHealth, time.Time) {
	h := FundHealth{SweptAt: start}
	if _, _, err := d.snapshot(ctx, navSnapshotIdem(start)); err != nil {
		h.SnapshotErr = err
	}
	res, err := d.reconcile(ctx, toleranceKobo, grace, prevFloor)
	if err != nil {
		h.Reason = fmt.Sprintf("integrity scan failed: %v", err)
		return h, start
	}
	h.Pairing = res
	if res.OK {
		h.OK = true
		return h, start
	}
	h.Reason = fundDriftReason(res)
	return h, start
}

// fundDriftReason names every failed axis WITH its count, so a halt can be triaged from
// the log line or the admin response without re-running the scan by hand.
func fundDriftReason(r ReconcileResult) string {
	var axes []string
	if !r.UnitsOK {
		axes = append(axes, fmt.Sprintf("units drift=%d", r.UnitDrift))
	}
	if !r.AUMOK {
		axes = append(axes, fmt.Sprintf("aum drift=%dkobo", r.AUMDriftKobo))
	}
	if !r.CashOK {
		axes = append(axes, fmt.Sprintf("unbacked mints=%d unposted obligations=%d orphan legs=%d orphan kobo=%d",
			r.MintsUnbacked, r.UnpostedObligations, r.OrphanLegs, r.OrphanKobo))
	}
	if len(axes) == 0 {
		// OK was false with every axis green: an unrun scan. Say so, because the difference
		// between "clean" and "never checked" is the whole point of the Scanned flag.
		axes = append(axes, "integrity scan did not run")
	}
	return "fund integrity: " + strings.Join(axes, "; ")
}

// fundHealthState maps a verdict onto the stored vocabulary.
func fundHealthState(h FundHealth) string {
	if h.OK {
		return FundStateClean
	}
	return FundStateHalted
}

// fundHealthWriter is the durable half of the verdict. *Repository satisfies it; a Service
// with no usable database leaves it nil, and then the sentinel behaves exactly as it did
// before this table existed.
type fundHealthWriter interface {
	StoreFundHealth(ctx context.Context, h FundHealth) error
}

// storeFundHealth writes the verdict on its own short budget, detached from the caller's
// cancellation. That detachment is deliberate and load-bearing: the verdict most worth
// storing is the one produced by a TIMED-OUT scan ("we could not look"), and by then the
// sweep's context is already done. Writing on it would drop exactly the row an operator needs.
func (s *Service) storeFundHealth(ctx context.Context, h FundHealth) error {
	if s.store == nil {
		return nil
	}
	budget := fundHealthWriteTimeout
	if s.healthWriteBudget > 0 {
		budget = s.healthWriteBudget
	}
	wctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), budget)
	defer cancel()
	return s.store.StoreFundHealth(wctx, h)
}

// recordHealth stores a verdict and announces it — in memory (which Subscribe enforces with)
// and durably (which the operations console reads). Logging happens here rather than at the
// call site so every path that changes the fund's state — the ticker, an operator-triggered
// sweep, a test — says the same thing in the same shape. A failed durable write is reported
// and NEVER changes the halt: the echo must not become the gate.
func (s *Service) recordHealth(ctx context.Context, h FundHealth) {
	s.healthMu.Lock()
	s.health = &h
	s.healthMu.Unlock()
	// The budget comes from the Service, defaulting to fundHealthWriteTimeout, so a test can
	// shorten the wait it measures. The package value is a const for exactly that reason: an
	// override of the shared number would prove only that the test's own value is honoured.
	if err := s.storeFundHealth(ctx, h); err != nil {
		log.Printf("[trading] fund verdict NOT stored (this process still enforces it): %v", err)
	}
	if h.OK {
		log.Printf("[trading] fund sweep ok at %s (unit drift=%d aum drift=%dkobo mints=%d obligations=%d orphans=%d)",
			h.SweptAt.Format(time.RFC3339), h.Pairing.UnitDrift, h.Pairing.AUMDriftKobo,
			h.Pairing.MintsUnbacked, h.Pairing.UnpostedObligations, h.Pairing.OrphanLegs)
		return
	}
	if h.SnapshotErr != nil {
		log.Printf("[trading] fund sweep NAV snapshot failed: %v", h.SnapshotErr)
	}
	log.Printf("[trading] FUND HALTED: %s", h.Reason)
}

// RunFundSweep runs one pass and records the verdict. prevFloor is the instant the
// PREVIOUS sweep started (zero for the first pass, which then scans all history — a torn
// write that predates the process is exactly what a boot-time scan should find).
func (s *Service) RunFundSweep(ctx context.Context, prevFloor time.Time) FundHealth {
	start := s.clock()
	h, _ := runFundSweep(ctx, fundSweepDeps{
		snapshot: func(ctx context.Context, idem string) (int64, int64, error) {
			return s.SnapshotNAV(ctx, idem)
		},
		reconcile: func(ctx context.Context, toleranceKobo int64, grace time.Duration, since time.Time) (ReconcileResult, error) {
			return s.Reconcile(ctx, toleranceKobo, grace, since)
		},
	}, start, prevFloor, fundSweepGrace, fundSweepToleranceKobo)
	s.recordHealth(ctx, h)
	return h
}

// FundStatus returns the last verdict and whether one exists at all. "No verdict" and
// "clean" are different answers and the admin surface must not conflate them.
func (s *Service) FundStatus() (FundHealth, bool) {
	s.healthMu.RLock()
	defer s.healthMu.RUnlock()
	if s.health == nil {
		return FundHealth{}, false
	}
	return *s.health, true
}

// clock is the sweep's instant, nil-safe so a Service built as a literal (tests, and the
// unwired-mount guard) cannot panic on a sweep.
func (s *Service) clock() time.Time {
	if s.now == nil {
		return time.Now()
	}
	return s.now()
}

// halted returns the active halt, if any.
func (s *Service) halted() (FundHealth, bool) {
	h, ok := s.FundStatus()
	if !ok || h.OK {
		return FundHealth{}, false
	}
	return h, true
}

// tickerLoop is the runner's clock: one pass IMMEDIATELY — a fund torn while the process
// was down must halt at boot, not an hour after it — then one per tick, returning as soon
// as the context ends. Extracted from the goroutine so the contract is testable: "wired but
// never runs" is the failure mode this file exists to prevent.
func tickerLoop(ctx context.Context, interval time.Duration, every func()) {
	every()
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			every()
		}
	}
}

// sentinelInterval resolves the runner's clock. time.NewTicker panics on a non-positive
// interval, and the mount point passes this value from route registration, so the default
// is applied here rather than trusted upstream.
func sentinelInterval(d time.Duration) time.Duration {
	if d <= 0 {
		return FundSentinelInterval
	}
	return d
}

// startSentinelLoop owns the one piece of state the sentinel has: the floor. Each pass
// returns the instant it swept at and the next pass receives it, so consecutive windows
// OVERLAP instead of gapping. Extracted from StartFundSentinel because that threading is
// invisible from the outside — and "the runner lost the floor" looks identical to "the
// runner never started" in a log that only prints verdicts.
func startSentinelLoop(ctx context.Context, interval time.Duration, pass func(prevFloor time.Time) time.Time) {
	var floor time.Time // zero until the first pass ends: the first sweep is unbounded
	tickerLoop(ctx, interval, func() { floor = pass(floor) })
}

// StartFundSentinel runs the fund sweep on a ticker (default FundSentinelInterval) until
// ctx ends, mirroring fractionalre.StartAutoInvestRunner. Wired from route registration
// behind FEATURE_TRADING_ENABLED.
//
// Multi-instance safe by construction rather than by coordination: two pods racing in the
// same minute re-drive the same idempotency-keyed snapshot row, and the scan only READS,
// so a halt is a redundant verdict, not a doubled effect.
func StartFundSentinel(ctx context.Context, svc *Service, interval time.Duration) {
	if svc == nil || svc.repo == nil {
		return
	}
	interval = sentinelInterval(interval)
	go func() {
		startSentinelLoop(ctx, interval, func(prev time.Time) time.Time {
			cctx, cancel := context.WithTimeout(ctx, fundSweepTimeout)
			defer cancel()
			return svc.RunFundSweep(cctx, prev).SweptAt
		})
	}()
	log.Printf("[trading] fund sentinel started (interval %s, grace %s)", interval, fundSweepGrace)
}
