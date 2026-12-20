package kyc

import (
	"context"
	"log"
	"time"
)

// bypassSweepTimeout bounds one expiry pass. ExpireDue reads at most 500 due records and drives
// one audited transition each, so a pass that outruns its budget means the database is unhealthy,
// not that there is work to do; letting the pass continue would hold a connection and pile up
// behind the ticker.
const bypassSweepTimeout = 60 * time.Second

// StartBypassSweeper runs ExpireDue every `every` until ctx is cancelled, mirroring the module's
// own fund sentinel (wallet.StartFundSentinel) and the in-process sweepers the finance mount
// already starts for restaurant, referral and fractionalre. The first pass fires one interval
// after boot so it never competes with startup.
//
// This is the caller §16B.1's time-box was written for and did not have: ExpireDue existed with a
// doc comment pointing at "the trading cron", and no trading cron exists. The gate itself was
// never open because HasTradingAccess decides from bypass_expires_at at read time, so what leaked
// was the record — status pinned at BYPASSED forever, the EXPIRED state unreachable, and no
// 'expire' audit row. Wiring the sweep here, inside the mount that production uses, is what keeps
// "declared but never run" from coming back: TestLiveDB_MountExpiresDueBypasses reaches the
// sweeper only through Register.
//
// Multi-instance safe by construction: ExpireDue transitions through the version-checked FSM, so
// two pods racing over the same record leave one winner and one ErrVersionConflict, which the
// loop treats as "someone else closed it" rather than as a fault.
func StartBypassSweeper(ctx context.Context, svc *Service, every time.Duration) {
	if svc == nil || svc.repo == nil {
		return
	}
	every = sweepInterval(every)
	go bypassSweepLoop(ctx, every, func() {
		sctx, cancel := context.WithTimeout(ctx, bypassSweepTimeout)
		n, err := svc.ExpireDue(sctx)
		cancel()
		if err != nil {
			log.Printf("[trading/kyc] bypass expiry sweep error: %v", err)
			return
		}
		if n > 0 {
			log.Printf("[trading/kyc] bypass expiry sweep: expired=%d", n)
		}
	})
	log.Printf("[trading/kyc] bypass expiry sweeper started (interval %s)", every)
}

// sweepInterval resolves the sweeper's clock, mirroring wallet.sentinelInterval: time.NewTicker
// panics on a non-positive interval and the mount reads a package seam that tests shorten, so the
// default is applied here rather than trusted upstream.
func sweepInterval(d time.Duration) time.Duration {
	if d <= 0 {
		return BypassSweepInterval
	}
	return d
}

// bypassSweepLoop is the ticker alone, with the work handed in. Split out of StartBypassSweeper
// for the same reason wallet.startSentinelLoop is: the shutdown contract is invisible from the
// outside, and a loop that ignores ctx.Done looks identical — in a DB test — to a loop that
// stopped, because the pass it runs is itself refused by the dead context. A test can count calls
// into a plain function; that is the only way to see whether the goroutine returns.
func bypassSweepLoop(ctx context.Context, every time.Duration, pass func()) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			pass()
		}
	}
}
