package wallet

// The sentinel's decision layer, offline. Commit 1 of this arc gave the fund a real
// cash-integrity scan; a scan nobody runs is the SAME defect it was written to fix
// (risk.Inputs.Circuit: a guard field no caller populated, with a green unit test). So
// these tests pin the runner's judgement before its wiring:
//
//   - a drift verdict, and a FAILED scan, both halt; a healthy verdict does not;
//   - the scan window OVERLAPS the previous sweep (floor = the previous sweep's start,
//     never its end) so a torn write cannot land in the gap between two runs;
//   - a halted fund refuses NEW money IN, and the refusal needs no database at all,
//     which is what proves the check sits on the money path rather than beside it;
//   - no verdict yet means no halt, so a service that never swept behaves exactly as
//     it did before this control existed.
//
// The NAV snapshot axis is deliberately separate: a snapshot failure is a lost history
// row, not corruption, so it is recorded and reported but must NOT halt the fund — a
// halt would take member deposits down for a bookkeeping miss.

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

// sweepFakes drives runFundSweep's pure core. It records what the scan was ASKED, which
// is the only way to pin the floor and the idempotency key without a database.
type sweepFakes struct {
	snapIdems   []string
	snapCalls   int
	scanSince   []time.Time
	scanGrace   []time.Duration
	scanTol     []int64
	reconcileOK ReconcileResult
	reconcileEr error
	snapshotEr  error
}

func (f *sweepFakes) deps() fundSweepDeps {
	return fundSweepDeps{
		snapshot: func(ctx context.Context, idem string) (int64, int64, error) {
			f.snapCalls++
			f.snapIdems = append(f.snapIdems, idem)
			if f.snapshotEr != nil {
				return 0, 0, f.snapshotEr
			}
			return ParNAVKobo, UnitScale, nil
		},
		reconcile: func(ctx context.Context, toleranceKobo int64, grace time.Duration, since time.Time) (ReconcileResult, error) {
			f.scanTol = append(f.scanTol, toleranceKobo)
			f.scanGrace = append(f.scanGrace, grace)
			f.scanSince = append(f.scanSince, since)
			if f.reconcileEr != nil {
				return ReconcileResult{}, f.reconcileEr
			}
			return f.reconcileOK, nil
		},
	}
}

func TestRunFundSweepHealthyFundIsNotHalted(t *testing.T) {
	start := time.Date(2026, 12, 19, 9, 0, 0, 0, time.UTC)
	f := &sweepFakes{reconcileOK: ReconcileResult{OK: true, UnitsOK: true, AUMOK: true, CashOK: true}}
	h, floor := runFundSweep(context.Background(), f.deps(), start, start.Add(-time.Hour), fundSweepGrace, fundSweepToleranceKobo)
	if !h.OK {
		t.Fatalf("a clean scan halted the fund: %+v", h)
	}
	if !floor.Equal(start) {
		t.Fatalf("new floor = %s, want this sweep's start %s", floor, start)
	}
	if f.snapCalls != 1 {
		t.Fatalf("snapshot calls = %d, want 1 — the sweep is what finally gives SnapshotNAV a caller", f.snapCalls)
	}
	if h.Reason != "" {
		t.Errorf("healthy verdict carried a reason: %q", h.Reason)
	}
}

// The scan window must OVERLAP the previous sweep: flooring at the previous sweep's END
// would leave a gap wide enough for a crash-between-transactions to fall in unnoticed —
// the exact fault the pairing axis exists to catch.
func TestRunFundSweepFloorIsThePreviousSweepStart(t *testing.T) {
	prev := time.Date(2026, 12, 19, 8, 0, 0, 0, time.UTC)
	start := prev.Add(45 * time.Minute)
	f := &sweepFakes{reconcileOK: ReconcileResult{OK: true, UnitsOK: true, AUMOK: true, CashOK: true}}
	runFundSweep(context.Background(), f.deps(), start, prev, fundSweepGrace, fundSweepToleranceKobo)
	if len(f.scanSince) != 1 || !f.scanSince[0].Equal(prev) {
		t.Fatalf("scan since = %v, want exactly the previous sweep start %s", f.scanSince, prev)
	}
	if len(f.scanGrace) != 1 || f.scanGrace[0] != fundSweepGrace {
		t.Fatalf("scan grace = %v, want %s", f.scanGrace, fundSweepGrace)
	}
	// The tolerance the caller asked for is the tolerance the scan runs with. It is ZERO
	// here, which is the point: nothing may silently widen it later.
	if len(f.scanTol) != 1 || f.scanTol[0] != fundSweepToleranceKobo {
		t.Fatalf("scan tolerance = %v, want %d", f.scanTol, fundSweepToleranceKobo)
	}
}

// The very first sweep has no previous sweep, and inventing one (e.g. "start minus an
// hour") would quietly excuse every torn write older than that window on a boot.
func TestRunFundSweepFirstRunScansAllHistory(t *testing.T) {
	start := time.Date(2026, 12, 19, 8, 0, 0, 0, time.UTC)
	f := &sweepFakes{reconcileOK: ReconcileResult{OK: true, UnitsOK: true, AUMOK: true, CashOK: true}}
	if _, floor := runFundSweep(context.Background(), f.deps(), start, time.Time{}, fundSweepGrace, fundSweepToleranceKobo); !floor.Equal(start) {
		t.Fatalf("floor after first run = %s, want %s", floor, start)
	}
	if got := f.scanSince[0]; !got.IsZero() {
		t.Fatalf("first-run scan since = %s, want the zero time (unbounded)", got)
	}
}

// Reconcile can report !OK with every axis green — that is an UNRUN scan (Pairing.Scanned
// false), the same fail-closed rule the oracle suite pins at the SQL layer. The reason must
// say so, because "drift" and "nobody looked" send an operator in opposite directions.
func TestRunFundSweepNamesAnUnrunScan(t *testing.T) {
	start := time.Date(2026, 12, 19, 9, 0, 0, 0, time.UTC)
	f := &sweepFakes{reconcileOK: ReconcileResult{OK: false, UnitsOK: true, AUMOK: true, CashOK: true}}
	h, _ := runFundSweep(context.Background(), f.deps(), start, time.Time{}, fundSweepGrace, fundSweepToleranceKobo)
	if h.OK {
		t.Fatalf("an unrun scan reported the fund healthy: %+v", h)
	}
	if !strings.Contains(h.Reason, "did not run") {
		t.Errorf("reason %q hides that no scan actually ran", h.Reason)
	}
}

func TestRunFundSweepHaltsOnPairingDrift(t *testing.T) {
	start := time.Date(2026, 12, 19, 9, 0, 0, 0, time.UTC)
	f := &sweepFakes{reconcileOK: ReconcileResult{
		OK: false, UnitsOK: true, AUMOK: true, CashOK: false,
		MintsUnbacked: 1, OrphanLegs: 2, OrphanKobo: 1_500_000,
	}}
	h, _ := runFundSweep(context.Background(), f.deps(), start, time.Time{}, fundSweepGrace, fundSweepToleranceKobo)
	if h.OK {
		t.Fatalf("drift reported as healthy: %+v", h)
	}
	// The reason must be triage-ready: an on-call reader should see WHICH axis and HOW
	// MANY without re-running the scan.
	for _, want := range []string{"unbacked mints=1", "orphan legs=2", "orphan kobo=1500000"} {
		if !strings.Contains(h.Reason, want) {
			t.Errorf("reason %q missing %q", h.Reason, want)
		}
	}
	if h.Pairing.MintsUnbacked != 1 {
		t.Errorf("verdict dropped the pairing detail: %+v", h)
	}
}

// A scan that could not run is drift, not a pass — the same rule Pairing{}.Scanned
// enforces inside Reconcile, applied one level up.
func TestRunFundSweepHaltsClosedWhenTheScanFails(t *testing.T) {
	start := time.Date(2026, 12, 19, 9, 0, 0, 0, time.UTC)
	f := &sweepFakes{reconcileEr: errors.New("boom")}
	h, _ := runFundSweep(context.Background(), f.deps(), start, time.Time{}, fundSweepGrace, fundSweepToleranceKobo)
	if h.OK {
		t.Fatalf("an unreadable scan reported the fund healthy: %+v", h)
	}
	if !strings.Contains(h.Reason, "boom") || !strings.Contains(h.Reason, "scan") {
		t.Errorf("reason %q does not name the failed scan", h.Reason)
	}
}

func TestRunFundSweepRecordsEveryFailedAxis(t *testing.T) {
	start := time.Date(2026, 12, 19, 9, 0, 0, 0, time.UTC)
	f := &sweepFakes{reconcileOK: ReconcileResult{
		OK: false, UnitsOK: false, AUMOK: false, CashOK: true, UnitDrift: 7, AUMDriftKobo: 900,
	}}
	h, _ := runFundSweep(context.Background(), f.deps(), start, time.Time{}, fundSweepGrace, fundSweepToleranceKobo)
	for _, want := range []string{"units", "aum", "7", "900"} {
		if !strings.Contains(strings.ToLower(h.Reason), strings.ToLower(want)) {
			t.Errorf("reason %q does not report the %s axis", h.Reason, want)
		}
	}
}

// SnapshotNAV is bookkeeping; the fund must not stop taking deposits because a history
// row failed to write. The failure still reaches the verdict so it can be alerted on.
func TestRunFundSweepSnapshotFailureDoesNotHalt(t *testing.T) {
	start := time.Date(2026, 12, 19, 9, 0, 0, 0, time.UTC)
	f := &sweepFakes{
		snapshotEr:  errors.New("snapshot rejected"),
		reconcileOK: ReconcileResult{OK: true, UnitsOK: true, AUMOK: true, CashOK: true},
	}
	h, _ := runFundSweep(context.Background(), f.deps(), start, time.Time{}, fundSweepGrace, fundSweepToleranceKobo)
	if !h.OK {
		t.Fatalf("a NAV snapshot failure halted the fund: %+v — bookkeeping must not trap member money", h)
	}
	if !errors.Is(h.SnapshotErr, f.snapshotEr) {
		t.Errorf("snapshot failure lost from the verdict: %+v", h)
	}
}

// The snapshot key is deterministic per minute so two API instances sweeping at once
// write ONE row (the same multi-instance rule StartAutoInvestRunner states): the sweep
// must be safe to run more than once, not additive.
func TestRunFundSweepSnapshotKeyIsDeterministicPerMinute(t *testing.T) {
	f := &sweepFakes{reconcileOK: ReconcileResult{OK: true, UnitsOK: true, AUMOK: true, CashOK: true}}
	base := time.Date(2026, 12, 19, 9, 0, 0, 0, time.UTC)
	runFundSweep(context.Background(), f.deps(), base, time.Time{}, fundSweepGrace, fundSweepToleranceKobo)
	runFundSweep(context.Background(), f.deps(), base.Add(40*time.Second), time.Time{}, fundSweepGrace, fundSweepToleranceKobo)
	runFundSweep(context.Background(), f.deps(), base.Add(2*time.Minute), time.Time{}, fundSweepGrace, fundSweepToleranceKobo)
	if f.snapIdems[0] != f.snapIdems[1] {
		t.Errorf("two sweeps inside the same minute produced different keys %q / %q — concurrent instances would double-write the snapshot", f.snapIdems[0], f.snapIdems[1])
	}
	if f.snapIdems[0] == f.snapIdems[2] {
		t.Errorf("sweeps two minutes apart share a key %q — NAV history would be overwritten instead of appended", f.snapIdems[0])
	}
}

// Enforcement, offline. The halt is checked BEFORE the access gate and BEFORE any
// ledger call, so with gate=false the refusal still surfaces as ErrFundHalted rather
// than ErrNoAccess, and with a nil ledger a guard placed after the money path would
// panic instead of returning. Fund integrity outranks per-user eligibility: a torn fund
// refuses new cash from anyone.
func TestSubscribeRefusedWhileTheFundIsHalted(t *testing.T) {
	svc := NewService(nil, nil, allowGate{allow: false}, 0, 0)
	svc.recordHealth(FundHealth{OK: false, Reason: "unbacked mints=1", SweptAt: time.Now()})
	_, err := svc.Subscribe(context.Background(), "user-1", "idem-1", 1_000_000)
	if !errors.Is(err, ErrFundHalted) {
		t.Fatalf("Subscribe on a halted fund = %v, want ErrFundHalted", err)
	}
	// The halt must be triage-ready on the wire, not just in the log.
	if !strings.Contains(err.Error(), "unbacked mints=1") {
		t.Fatalf("halt reason did not reach the caller: %v", err)
	}
	// Input validation still precedes fund state: a malformed request must not be
	// reported as an integrity problem.
	if _, err := svc.Subscribe(context.Background(), "user-1", "", 1_000_000); !errors.Is(err, ErrIdemRequired) {
		t.Fatalf("halted fund hid a validation error: %v", err)
	}
	if _, err := svc.Subscribe(context.Background(), "user-1", "i", 0); !errors.Is(err, ErrBadAmount) {
		t.Fatalf("halted fund hid a bad-amount error: %v", err)
	}
}

// Integrity outranks ELIGIBILITY, including the "this deployment never wired a gate"
// answer. S22 in the mutation census survived with the halt check moved past only the
// nil-gate guard, which is how this test got written: the ordering the comment claims
// ("before the access gate") must be true for a nil gate too, or an unwired module hides a
// torn fund behind ErrNoAccess and the operator sees the wrong problem.
func TestHaltOutranksAnUnwiredGate(t *testing.T) {
	svc := NewService(nil, nil, nil, 0, 0)
	svc.recordHealth(FundHealth{OK: false, Reason: "orphan legs=1", SweptAt: time.Now()})
	_, err := svc.Subscribe(context.Background(), "user-1", "idem-1", 1_000_000)
	if !errors.Is(err, ErrFundHalted) {
		t.Fatalf("Subscribe with a nil gate on a halted fund = %v, want ErrFundHalted ahead of the access decision", err)
	}
	// Same ordering for a member the gate ALREADY refuses: eligibility never shadows integrity.
	svc2 := NewService(nil, nil, allowGate{allow: false}, 0, 0)
	svc2.recordHealth(FundHealth{OK: false, Reason: "orphan legs=1", SweptAt: time.Now()})
	if _, err := svc2.Subscribe(context.Background(), "user-1", "idem-1", 1_000_000); !errors.Is(err, ErrFundHalted) {
		t.Fatalf("a denied member on a torn fund got %v, want ErrFundHalted", err)
	}
}

// A service that has never swept must NOT refuse money: otherwise the sentinel's own
// absence becomes an outage, and every existing caller of Subscribe changes behaviour
// for a reason unrelated to fund integrity.
func TestNoVerdictYetDoesNotHalt(t *testing.T) {
	svc := NewService(nil, nil, allowGate{allow: false}, 0, 0)
	if _, ok := svc.FundStatus(); ok {
		t.Fatalf("FundStatus reported a verdict before any sweep ran")
	}
	_, err := svc.Subscribe(context.Background(), "user-1", "idem-1", 1_000_000)
	if errors.Is(err, ErrFundHalted) {
		t.Fatalf("Subscribe refused with ErrFundHalted on a never-swept fund: %v", err)
	}
	if !errors.Is(err, ErrNoAccess) {
		t.Fatalf("Subscribe = %v, want the access gate to be what refuses", err)
	}
}

// Two promises, because only the second one is visible at a short interval:
//
//   - BOOT: with an hour-long interval the first pass must happen NOW, not an hour after
//     deploy. Otherwise a fund torn while the process was down stays open to deposits for
//     a full hour after every restart, which is precisely how a stopped sentinel becomes a
//     theoretical control again.
//   - REPETITION and SHUTDOWN: it keeps ticking, and it returns when the context ends.
func TestTickerLoopSweepsAtBoot(t *testing.T) {
	var mu sync.Mutex
	calls := 0
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		tickerLoop(ctx, time.Hour, func() {
			mu.Lock()
			calls++
			mu.Unlock()
		})
	}()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		n := calls
		mu.Unlock()
		if n >= 1 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	mu.Lock()
	ran := calls
	mu.Unlock()
	t.Fatalf("interval=1h produced %d passes in 2s — the sentinel would not run for an hour after deploy", ran)
}

func TestTickerLoopRepeatsAndStopsWithContext(t *testing.T) {
	var mu sync.Mutex
	calls := 0
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		tickerLoop(ctx, 5*time.Millisecond, func() {
			mu.Lock()
			calls++
			n := calls
			mu.Unlock()
			if n >= 3 {
				cancel()
			}
		})
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatalf("tickerLoop kept running after the context was cancelled")
	}
	mu.Lock()
	ran := calls
	mu.Unlock()
	if ran < 3 {
		t.Fatalf("tickerLoop ran %d times, want the boot pass plus repeated ticks", ran)
	}
	time.Sleep(60 * time.Millisecond)
	mu.Lock()
	later := calls
	mu.Unlock()
	if later != ran {
		t.Errorf("passes kept happening after cancel: %d -> %d", ran, later)
	}
}

// time.NewTicker PANICS on a non-positive interval, and the mount point hands this value
// straight through from registration. The default has to be resolved, not trusted — a boot
// panic in the money module is worse than the drift the sentinel watches for.
func TestSentinelIntervalDefaultsNonPositive(t *testing.T) {
	for _, d := range []time.Duration{0, -time.Second} {
		if got := sentinelInterval(d); got != FundSentinelInterval {
			t.Errorf("sentinelInterval(%v) = %v, want the house default %v", d, got, FundSentinelInterval)
		}
	}
	if got := sentinelInterval(7 * time.Minute); got != 7*time.Minute {
		t.Errorf("sentinelInterval(7m) = %v — an explicit interval was overridden", got)
	}
}

// The runner is STATEFUL across passes: each sweep's start becomes the next sweep's floor.
// Drop that value and every pass re-scans all history (so the log can no longer say which
// sweep found the drift); advance it past the start and the windows gap. Neither is
// observable from runFundSweep alone, so the loop owns a test of its own.
func TestSentinelLoopThreadsTheFloor(t *testing.T) {
	base := time.Date(2026, 12, 19, 9, 0, 0, 0, time.UTC)
	var mu sync.Mutex
	var seen []time.Time
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() {
		startSentinelLoop(ctx, 5*time.Millisecond, func(prev time.Time) time.Time {
			mu.Lock()
			seen = append(seen, prev)
			n := len(seen)
			mu.Unlock()
			if n >= 3 {
				cancel()
			}
			return base.Add(time.Duration(n) * time.Hour)
		})
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatalf("startSentinelLoop never returned on context cancel")
	}
	mu.Lock()
	defer mu.Unlock()
	if len(seen) < 3 {
		t.Fatalf("passes = %d, want at least 3", len(seen))
	}
	if !seen[0].IsZero() {
		t.Errorf("pass 1 floor = %s, want the zero time so the first sweep is unbounded", seen[0])
	}
	for i, want := range []time.Time{base.Add(time.Hour), base.Add(2 * time.Hour)} {
		if i+1 >= len(seen) {
			break
		}
		if !seen[i+1].Equal(want) {
			t.Errorf("pass %d floor = %s, want pass %d's own instant %s", i+2, seen[i+1], i+1, want)
		}
	}
}

// A Service built as a literal (the unwired-mount guard, and any future test seam) must
// still be able to sweep; the instant is the one thing the sweep needs that no DB provides.
func TestServiceClockIsNilSafe(t *testing.T) {
	if (&Service{}).clock().IsZero() {
		t.Fatal("a literal Service has no sweep instant")
	}
	if got := NewService(nil, nil, nil, 0, 0).clock(); got.IsZero() {
		t.Fatal("NewService left the clock unset")
	}
}

// The mount point calls this unconditionally, so a nil service must be inert rather than
// a boot-time panic (same guard shape as fractionalre.StartAutoInvestRunner).
func TestStartFundSentinelIsInertWithoutAService(t *testing.T) {
	StartFundSentinel(context.Background(), nil, time.Millisecond)
	StartFundSentinel(context.Background(), &Service{}, time.Millisecond)
}

// A healthy verdict must release a fund that was previously halted — otherwise the
// control is a one-way door and the fund stays closed after the money is fixed.
func TestHealthyVerdictReleasesTheHalt(t *testing.T) {
	svc := NewService(nil, nil, allowGate{allow: false}, 0, 0)
	svc.recordHealth(FundHealth{OK: false, Reason: "orphan legs=1"})
	if _, err := svc.Subscribe(context.Background(), "u", "i", 1); !errors.Is(err, ErrFundHalted) {
		t.Fatalf("want ErrFundHalted while halted, got %v", err)
	}
	svc.recordHealth(FundHealth{OK: true, SweptAt: time.Now()})
	if _, err := svc.Subscribe(context.Background(), "u", "i", 1); errors.Is(err, ErrFundHalted) {
		t.Fatalf("fund still halted after a clean verdict: %v", err)
	} else if !errors.Is(err, ErrNoAccess) {
		t.Fatalf("release changed the refusal identity: %v", err)
	}
	if h, ok := svc.FundStatus(); !ok || !h.OK {
		t.Fatalf("FundStatus = %+v/%v after a clean sweep", h, ok)
	}
}
