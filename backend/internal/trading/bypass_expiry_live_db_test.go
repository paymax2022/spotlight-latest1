package trading

// §16B.1 gives a Module-KYC bypass a time-box. The rule, the state and the sweep all existed in
// this build with nobody to run them: `kyc.Service.ExpireDue` has exactly one call in the whole
// tree — internal/trading/kyc/service_live_db_test.go:158 — and no production caller. Its own doc
// comment says "Meant to be run by the trading cron"; there is no trading cron (cmd/ ships
// marketplace-cron, marketplace-indexer, notification-worker, transport-scheduler, server,
// fxsmoke, voting-test-server), and robfig/cron is an indirect dependency of nothing here.
//
// The mount already names this exact class of defect three lines above where it wires the wallet
// sentinel: "The fund-integrity scan is worthless without a caller — Reconcile and SnapshotNAV
// both existed with none, the same defect class as risk.Inputs.Circuit"
// (internal/app/finance_routes.go:633-636). The expiry sweep is the sibling that was left unwired,
// and trading.Register already returns the kyc.Service that the mount then discards.
//
// Severity, stated precisely rather than maximally: the money control does NOT leak. Access is
// decided at read time by the pure rule HasTradingAccess(status, bypassExpiresAt, now), so a
// member whose box has closed cannot deposit whether or not the row was swept. What lies is the
// record and everything downstream of it — trading_kyc.status stays 'BYPASSED' forever, the
// EXPIRED state that the migration's CHECK and the FSM's transition table declare is unreachable
// in live data, no 'expire' audit row is ever written, and any surface that reads status (the
// §5.4 cap census's `status='BYPASSED'`, the admin queue) counts a closed box as an open one.
//
// So this file pins three things: the mount sweeps (the defect), the sweep goes through the
// audited transition rather than a raw UPDATE (the compliance claim), and the mount threads its own
// ctx into the sweeper so shutdown stops the work. The loop-return contract itself is pinned in
// internal/trading/kyc/sweep_test.go, where a cancelled context is observable.

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/testsupport"
	"spotlight/backend/internal/trading/kyc"
)

// mountWithKYC builds the module exactly as finance_routes.go does and hands back the two
// services the mount owns, because the claim under test is about what the mount STARTS, not about
// what a hand-assembled Service can do. ctx flows into Register so a test can stop the sweepers
// the mount spawns.
func mountWithKYC(t *testing.T, ctx context.Context, pool *pgxpool.Pool) (*gin.Engine, *kyc.Service) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	member := r.Group("/api/v1/trading")
	member.Use(injectUser("member"))
	admin := r.Group("/api/v1/admin/trading")
	admin.Use(injectUser("admin", "super-admin"))
	led := ledger.NewService(ledger.NewRepository(pool), nil)
	_, kycSvc := Register(ctx, member, admin, pool, denyRBAC{}, led, 2000, 0, true)
	if kycSvc == nil {
		t.Fatal("Register returned no KYC service — the mount refused to build")
	}
	return r, kycSvc
}

// bypassedMember seeds a member on an unexpired BYPASSED record, then pushes the box into the
// past so the record is genuinely due. The bypass is taken through the service rather than
// hand-written SQL so the fixture starts from a state production can actually produce.
func bypassedMember(t *testing.T, ctx context.Context, pool *pgxpool.Pool, svc *kyc.Service) string {
	t.Helper()
	u := uuid.NewString()
	maker := uuid.NewString()
	checker := uuid.NewString()
	for _, id := range []string{u, maker, checker} {
		if _, err := pool.Exec(ctx, `INSERT INTO auth.users (id, email) VALUES ($1,$2) ON CONFLICT DO NOTHING`, id, id+"@seed.test"); err != nil {
			t.Fatalf("seed user: %v", err)
		}
	}
	testsupport.CleanupUsers(t, pool, u, maker, checker)
	// trading_kyc / trading_kyc_bypass have no FK to auth.users, so the shared unwind cannot
	// reach them; they are removed explicitly.
	t.Cleanup(func() {
		for _, id := range []string{u, maker, checker} {
			_, _ = pool.Exec(context.Background(), `DELETE FROM public.trading_kyc_bypass WHERE user_id=$1 OR maker_id=$1 OR checker_id=$1`, id)
		}
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.trading_kyc WHERE user_id=$1`, u)
	})
	if err := svc.Submit(ctx, u); err != nil {
		t.Fatalf("submit: %v", err)
	}
	if err := svc.StartReview(ctx, maker, u); err != nil {
		t.Fatalf("start review: %v", err)
	}
	if err := svc.Bypass(ctx, maker, checker, u, "institutional client — docs verified offline", 14*24*time.Hour, nil); err != nil {
		t.Fatalf("bypass: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE public.trading_kyc SET bypass_expires_at = now() - interval '1 hour' WHERE user_id=$1`, u); err != nil {
		t.Fatalf("age the bypass box: %v", err)
	}
	return u
}

func TestLiveDB_MountExpiresDueBypasses(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL — skipping trading bypass-expiry mount test")
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)

	// The mount reads its cadence from this seam; production gets kyc.BypassSweepInterval.
	prev := bypassSweepInterval
	bypassSweepInterval = 25 * time.Millisecond
	t.Cleanup(func() { bypassSweepInterval = prev })

	_, svc := mountWithKYC(t, ctx, pool)
	u := bypassedMember(t, ctx, pool, svc)

	// Before the sweep, the box is closed but the record still says BYPASSED — the lie this fix
	// removes. Access is already refused at read time, which is why this is a state defect and not
	// an open gate; asserting both halves keeps the distinction honest for the next reader.
	rec, err := svc.GetStatus(ctx, u)
	if err != nil {
		t.Fatalf("status: %v", err)
	}
	if rec.Status != kyc.StatusBypassed {
		t.Fatalf("fixture status = %s, want BYPASSED (a due-but-unswept record)", rec.Status)
	}
	if access, err := svc.HasTradingAccess(ctx, u); err != nil || access {
		t.Fatalf("read-time gate on a closed box = %v (err %v), want false — the pure rule must already refuse", access, err)
	}

	deadline := time.Now().Add(5 * time.Second)
	var last kyc.Status
	for time.Now().Before(deadline) {
		rec, err := svc.GetStatus(ctx, u)
		if err != nil {
			t.Fatalf("status during sweep: %v", err)
		}
		last = rec.Status
		if last == kyc.StatusExpired {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if last != kyc.StatusExpired {
		// Prove the fixture WAS due, so a timeout can only mean "nothing swept it" and not
		// "wrong fixture". A hand-run sweep is the control that makes the red meaningful.
		n, serr := svc.ExpireDue(ctx)
		t.Fatalf("the mount never expired a due bypass: status stayed %s over %s; a direct ExpireDue swept %d record(s) (err %v) — the fixture is due, so nothing was running it",
			last, time.Since(deadline.Add(-5*time.Second)).Truncate(time.Millisecond), n, serr)
	}

	// The sweep must go through the audited transition, not a raw UPDATE: §16B.1's whole point is
	// that the compliance trail shows when a box closed.
	var events int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM public.trading_kyc_events WHERE user_id=$1 AND event_type='expire' AND new_status='EXPIRED'`, u).Scan(&events); err != nil {
		t.Fatalf("count expire events: %v", err)
	}
	if events != 1 {
		t.Errorf("audit trail for the expiry = %d 'expire' event(s), want exactly 1 — a sweep that UPDATEs the row directly leaves the register unexplained", events)
	}
	// The window and the ceiling both retire with the record: kyc/repository.go's Apply writes NULL
	// over bypass_expires_at and exposure_cap_kobo on every non-bypass transition, and
	// kyc.Service.ExposureCapKobo documents that expiry is one of them. Pinned here so the sweep
	// cannot become a way to leave a dead compliance decision enforcing a member's deposits.
	var window, capNull bool
	if err := pool.QueryRow(ctx, `SELECT bypass_expires_at IS NULL, exposure_cap_kobo IS NULL FROM public.trading_kyc WHERE user_id=$1`, u).Scan(&window, &capNull); err != nil {
		t.Fatalf("read cleared columns: %v", err)
	}
	if !window || !capNull {
		t.Errorf("after expiry bypass_expires_at IS NULL = %v, exposure_cap_kobo IS NULL = %v, want both true", window, capNull)
	}
}

// TestLiveDB_BypassSweeperStopsWithItsContext pins the half of the shutdown that lives in the
// mount: Register must thread ITS ctx into the sweeper. A mount that passed context.Background()
// would sweep on through shutdown, and this case goes red for that. It deliberately does not claim
// to see whether the loop itself returns — under a loop that ignored ctx, the pass derives its
// context from the same cancelled one, so the sweep fails and the row stays BYPASSED here either
// way. That contract is pinned where it is observable, in kyc.TestBypassSweepLoopReturnsOnCancel.
func TestLiveDB_BypassSweeperStopsWithItsContext(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL — skipping trading sweeper shutdown test")
	}
	ctx, cancel := context.WithCancel(context.Background())
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)

	prev := bypassSweepInterval
	bypassSweepInterval = 25 * time.Millisecond
	t.Cleanup(func() { bypassSweepInterval = prev })

	_, svc := mountWithKYC(t, ctx, pool)
	u := bypassedMember(t, ctx, pool, svc)

	cancel()
	time.Sleep(500 * time.Millisecond)
	rec, err := svc.GetStatus(ctx, u)
	if err != nil {
		// The pool is still open, but ctx is cancelled; read with a fresh context instead so the
		// assertion is about the goroutine, not about the caller's dead context.
		rec, err = svc.GetStatus(context.Background(), u)
		if err != nil {
			t.Fatalf("status after cancel: %v", err)
		}
	}
	if rec.Status == kyc.StatusExpired {
		t.Errorf("a cancelled mount still swept the record to EXPIRED — Register is not threading its ctx into the sweeper, so the ticker outlives shutdown")
	}
}
