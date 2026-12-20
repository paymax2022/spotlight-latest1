package kyc

import (
	"context"
	"sync"
	"testing"
	"time"
)

// TestBypassSweepLoopReturnsOnCancel is the only place the shutdown contract of the expiry sweeper
// is observable. A database-level assertion cannot make this claim: if the loop ignored ctx and
// kept ticking, the sweep it ran would still fail, because the pass derives its own context from
// the same cancelled one — so the row stays BYPASSED and a DB assertion is green either way. Here
// the "work" is a counter with no context of its own, so a loop that does not return is caught by
// the counter still climbing (and by the goroutine never finishing).
func TestBypassSweepLoopReturnsOnCancel(t *testing.T) {
	const every = 10 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())

	var mu sync.Mutex
	calls := 0
	done := make(chan struct{})
	go func() {
		bypassSweepLoop(ctx, every, func() {
			mu.Lock()
			calls++
			mu.Unlock()
		})
		close(done)
	}()

	// Wait until the ticker has actually fired, so a green run cannot rest on the loop simply
	// never having started.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		n := calls
		mu.Unlock()
		if n > 0 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	mu.Lock()
	before := calls
	mu.Unlock()
	if before == 0 {
		t.Fatalf("the loop never ran a pass in %s — the ticker is not firing", 2*time.Second)
	}

	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("bypassSweepLoop did not return after its context was cancelled — the mount leaks a goroutine (and a pool handle) for the life of the process")
	}

	time.Sleep(10 * every)
	mu.Lock()
	after := calls
	mu.Unlock()
	if after != before {
		t.Errorf("passes after cancel = %d, want the frozen %d — the loop kept sweeping", after, before)
	}
}

// TestBypassSweepIntervalGuard pins the two degenerate clocks: time.NewTicker panics on a
// non-positive interval, and the mount reads a package seam that a test shortens — so a zero or
// negative value must resolve to the shipped cadence rather than panic the process at boot.
func TestBypassSweepIntervalGuard(t *testing.T) {
	if got := sweepInterval(0); got != BypassSweepInterval {
		t.Errorf("sweepInterval(0) = %s, want the shipped %s", got, BypassSweepInterval)
	}
	if got := sweepInterval(-time.Second); got != BypassSweepInterval {
		t.Errorf("sweepInterval(-1s) = %s, want %s", got, BypassSweepInterval)
	}
	if got := sweepInterval(25 * time.Millisecond); got != 25*time.Millisecond {
		t.Errorf("sweepInterval(25ms) = %s, want 25ms — a test seam that overrides the default cannot be shortened", got)
	}
}

// TestStartBypassSweeperIsInertWithoutAService mirrors wallet.TestStartFundSentinelIsInertWithoutA
// Service: the mount calls this on every boot, so a nil service must be a no-op rather than a
// panic taken down the whole API process.
func TestStartBypassSweeperIsInertWithoutAService(t *testing.T) {
	StartBypassSweeper(context.Background(), nil, time.Millisecond)
	StartBypassSweeper(context.Background(), &Service{}, time.Millisecond)
}
