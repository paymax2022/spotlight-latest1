package wallet

import (
	"context"
	"errors"
	"fmt"
	"time"

	"spotlight/backend/go-common/dbutil"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Repository is the pgx data layer for the trading fund's unit/NAV/fee PROJECTION.
// It NEVER moves cash — cash lives in the finance ledger. It records the unit
// holdings, the immutable order/fee journals (idempotency-keyed), and NAV
// snapshots, and it computes the journal-vs-projection reconciliation numbers.
type Repository struct{ db *pgxpool.Pool }

func NewRepository(db *pgxpool.Pool) *Repository { return &Repository{db: db} }

// UserUnits returns a user's current unit holding (0 if none).
func (r *Repository) UserUnits(ctx context.Context, userID string) (int64, error) {
	var u int64
	err := r.db.QueryRow(ctx, `SELECT COALESCE(units,0) FROM public.trading_fund_units WHERE user_id=$1`, userID).Scan(&u)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil
	}
	return u, err
}

// TotalUnits returns the total units outstanding (Σ over all holders).
func (r *Repository) TotalUnits(ctx context.Context) (int64, error) {
	var u int64
	err := r.db.QueryRow(ctx, `SELECT COALESCE(SUM(units),0) FROM public.trading_fund_units`).Scan(&u)
	return u, err
}

// PeakObservedNav returns the highest fund NAV-per-unit the database has ever recorded,
// and how many observations it drew that from.
//
// It reads BOTH tables on purpose. trading_nav_snapshots is the intended history and the fund
// sentinel now writes one row per sweep (and at boot, so a restart cannot reopen a blind gap),
// but the snapshots table is only as deep as the sentinel has been running: the settled
// subscribe/redeem journal in trading_fund_orders records the NAV each order saw, so it carries
// the marks that predate the sweeper. Reading only snapshots would report zero observations on a
// fund that has been taking money for months, which is the defect class this fixes.
//
// The peak is on NAV PER UNIT, not AUM: AUM rises with inflows and falls with redemptions,
// so measuring drawdown against it would read a member withdrawing money as a trading loss
// and de-risk the fund for no reason.
func (r *Repository) PeakObservedNav(ctx context.Context) (navKobo int64, marks int, err error) {
	err = r.db.QueryRow(ctx, `
		SELECT COALESCE(MAX(nav), 0), COUNT(nav) FROM (
			SELECT nav_per_unit_kobo AS nav FROM public.trading_nav_snapshots
			UNION ALL
			SELECT nav_per_unit_kobo FROM public.trading_fund_orders
		) observed`).Scan(&navKobo, &marks)
	return navKobo, marks, err
}

// FundLossInputs reads the two series the money windows are measured over: the fund's own balance
// marks, and the member cash movements that must be netted off them. Both are bounded below by
// `since`, which the caller derives from the SAME clock it hands to lossWindows — a query that
// floored at the database's now() while Go windowed at its own would let the two disagree about
// which marks exist in a window, and that disagreement is the whole content of the figure.
//
// `since` is deliberately the start of the WIDEST window (LossWindowMonth), so every read is
// bounded: a fallback baseline can never measure further back than the longest limit asks about.
// Enforcing a 30-day loss limit against a fund's whole life would halt a fund for ₦30k of drift
// spread over a year, which is not what the policy declares.
//
// Marks come from trading_nav_snapshots.aum_kobo only. The order journal records the NAV each order
// saw — which is why PeakObservedNav reads both tables for the drawdown ladder — but it records no
// total balance, and an AUM invented from an order row would be a guess in a money path.
//
// Flows include EVERY order row, settled or not. Subscribe posts the wallet→clearing leg before
// SettleOrder, so an unsettled reservation's cash is already in the fund and must be credited; a
// reservation whose leg was refused is deleted (CancelReservation), so no phantom inflow survives.
// The kind CHECK limits the column to subscribe/redeem, hence the two-way sign.
func (r *Repository) FundLossInputs(ctx context.Context, since time.Time) ([]fundMark, []fundFlow, error) {
	markRows, err := r.db.Query(ctx, `
		SELECT as_of, aum_kobo FROM public.trading_nav_snapshots
		 WHERE as_of >= $1 ORDER BY as_of`, since)
	if err != nil {
		return nil, nil, fmt.Errorf("wallet: fund marks: %w", err)
	}
	defer markRows.Close()
	var marks []fundMark
	for markRows.Next() {
		var m fundMark
		if err := markRows.Scan(&m.AsOf, &m.AUMKobo); err != nil {
			return nil, nil, fmt.Errorf("wallet: fund mark scan: %w", err)
		}
		marks = append(marks, m)
	}
	if err := markRows.Err(); err != nil {
		return nil, nil, fmt.Errorf("wallet: fund marks: %w", err)
	}

	flowRows, err := r.db.Query(ctx, `
		SELECT created_at,
		       CASE kind WHEN 'subscribe' THEN cash_kobo ELSE -cash_kobo END
		  FROM public.trading_fund_orders
		 WHERE created_at >= $1 ORDER BY created_at`, since)
	if err != nil {
		return nil, nil, fmt.Errorf("wallet: fund flows: %w", err)
	}
	defer flowRows.Close()
	var flows []fundFlow
	for flowRows.Next() {
		var f fundFlow
		if err := flowRows.Scan(&f.AsOf, &f.CashKobo); err != nil {
			return nil, nil, fmt.Errorf("wallet: fund flow scan: %w", err)
		}
		flows = append(flows, f)
	}
	if err := flowRows.Err(); err != nil {
		return nil, nil, fmt.Errorf("wallet: fund flows: %w", err)
	}
	return marks, flows, nil
}

// HWM returns a user's stored high-water mark (NAV/whole-unit). ok=false means no
// row yet — the caller seeds it at the current NAV (or par) on first assessment.
func (r *Repository) HWM(ctx context.Context, userID string) (hwmKobo int64, ok bool, err error) {
	err = r.db.QueryRow(ctx, `SELECT high_water_nav_kobo FROM public.trading_hwm_watermarks WHERE user_id=$1`, userID).Scan(&hwmKobo)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, nil
	}
	return hwmKobo, err == nil, err
}

// FundOrder is a subscribe/redeem journal row.
type FundOrder struct {
	ID, UserID, Kind string
	CashKobo         int64
	UnitsDelta       int64 // + on subscribe, − on redeem
	NAVPerUnitKobo   int64
	IdempotencyKey   string
	LedgerRef        string
}

// GetOrderByIdem returns a previously-recorded order for replay, or nil.
func (r *Repository) GetOrderByIdem(ctx context.Context, idem string) (*FundOrder, error) {
	var o FundOrder
	err := r.db.QueryRow(ctx, `SELECT id,user_id,kind,cash_kobo,units_delta,nav_per_unit_kobo,idempotency_key,COALESCE(ledger_ref,'')
		FROM public.trading_fund_orders WHERE idempotency_key=$1`, idem).
		Scan(&o.ID, &o.UserID, &o.Kind, &o.CashKobo, &o.UnitsDelta, &o.NAVPerUnitKobo, &o.IdempotencyKey, &o.LedgerRef)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &o, nil
}

// ReserveOrder inserts a subscribe order as an UNSETTLED reservation (units/NAV
// pinned, no balance change yet), idempotency-keyed. On a crash-retry the caller
// re-reads this reservation and settles it against the SAME reserved units,
// instead of recomputing NAV against a post-deposit balance. dup=true means the
// reservation already exists.
func (r *Repository) ReserveOrder(ctx context.Context, o FundOrder) (dup bool, err error) {
	ct, err := r.db.Exec(ctx, `
		INSERT INTO public.trading_fund_orders
			(user_id,kind,cash_kobo,units_delta,nav_per_unit_kobo,ledger_ref,idempotency_key,settled)
		VALUES ($1,$2,$3,$4,$5,$6,$7,false)
		ON CONFLICT (idempotency_key) DO NOTHING`,
		o.UserID, o.Kind, o.CashKobo, o.UnitsDelta, o.NAVPerUnitKobo, dbutil.NullStr(o.LedgerRef), o.IdempotencyKey)
	if err != nil {
		return false, err
	}
	return ct.RowsAffected() == 0, nil
}

// SettleOrder finalizes a reserved order: it flips settled→true and applies the
// (already-pinned) unit delta to the holder, in one transaction, ONCE. A replay
// after the balance was already applied is a no-op (alreadySettled=true).
func (r *Repository) SettleOrder(ctx context.Context, idem string) (alreadySettled bool, err error) {
	tx, err := r.db.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userID string
	var delta int64
	var settled bool
	if err = tx.QueryRow(ctx, `SELECT user_id, units_delta, settled FROM public.trading_fund_orders WHERE idempotency_key=$1 FOR UPDATE`, idem).
		Scan(&userID, &delta, &settled); err != nil {
		return false, err
	}
	if settled {
		return true, nil // already applied — idempotent no-op
	}
	if _, err = tx.Exec(ctx, `UPDATE public.trading_fund_orders SET settled=true WHERE idempotency_key=$1`, idem); err != nil {
		return false, err
	}
	// Ensure-row then plain UPDATE so the units>=0 CHECK is evaluated on the final
	// value (not a speculative negative insert tuple).
	if _, err = tx.Exec(ctx, `INSERT INTO public.trading_fund_units (user_id, units) VALUES ($1,0) ON CONFLICT (user_id) DO NOTHING`, userID); err != nil {
		return false, err
	}
	if _, err = tx.Exec(ctx, `UPDATE public.trading_fund_units SET units = units + $2, updated_at = now() WHERE user_id=$1`, userID, delta); err != nil {
		return false, err
	}
	return false, tx.Commit(ctx)
}

// CancelReservation deletes an UNSETTLED order (used when the cash leg is refused,
// e.g. insufficient funds, so the reservation never becomes real).
func (r *Repository) CancelReservation(ctx context.Context, idem string) error {
	_, err := r.db.Exec(ctx, `DELETE FROM public.trading_fund_orders WHERE idempotency_key=$1 AND settled=false`, idem)
	return err
}

// RecordRedeem atomically inserts a redeem order (settled immediately — units are
// an input, not NAV-derived) and burns the units in ONE transaction. The units>=0
// CHECK blocks any over-redeem. dup=true means already recorded.
func (r *Repository) RecordRedeem(ctx context.Context, o FundOrder) (dup bool, err error) {
	tx, err := r.db.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	ct, err := tx.Exec(ctx, `
		INSERT INTO public.trading_fund_orders
			(user_id,kind,cash_kobo,units_delta,nav_per_unit_kobo,ledger_ref,idempotency_key,settled)
		VALUES ($1,$2,$3,$4,$5,$6,$7,true)
		ON CONFLICT (idempotency_key) DO NOTHING`,
		o.UserID, o.Kind, o.CashKobo, o.UnitsDelta, o.NAVPerUnitKobo, dbutil.NullStr(o.LedgerRef), o.IdempotencyKey)
	if err != nil {
		return false, err
	}
	if ct.RowsAffected() == 0 {
		return true, nil
	}
	if _, err = tx.Exec(ctx, `INSERT INTO public.trading_fund_units (user_id, units) VALUES ($1,0) ON CONFLICT (user_id) DO NOTHING`, o.UserID); err != nil {
		return false, err
	}
	if _, err = tx.Exec(ctx, `UPDATE public.trading_fund_units SET units = units + $2, updated_at = now() WHERE user_id=$1`, o.UserID, o.UnitsDelta); err != nil {
		return false, err
	}
	return false, tx.Commit(ctx)
}

// FeeAccrual is a performance-fee journal row.
type FeeAccrual struct {
	UserID                           string
	Period                           string
	NAVNowKobo, HWMBefore, HWMAfter  int64
	ProfitKobo, FeeKobo, UnitsBurned int64
	IdempotencyKey, LedgerRef        string
}

// GetFeeByIdem returns a previously-recorded fee accrual for replay, or nil.
func (r *Repository) GetFeeByIdem(ctx context.Context, idem string) (*FeeAccrual, error) {
	var a FeeAccrual
	err := r.db.QueryRow(ctx, `SELECT user_id,COALESCE(period,''),nav_now_kobo,hwm_before_kobo,hwm_after_kobo,profit_kobo,fee_kobo,units_burned,idempotency_key,COALESCE(ledger_ref,'')
		FROM public.trading_fee_accruals WHERE idempotency_key=$1`, idem).
		Scan(&a.UserID, &a.Period, &a.NAVNowKobo, &a.HWMBefore, &a.HWMAfter, &a.ProfitKobo, &a.FeeKobo, &a.UnitsBurned, &a.IdempotencyKey, &a.LedgerRef)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &a, nil
}

// RecordFeeAccrual atomically inserts the accrual (idempotency-keyed), burns the
// fee units from the holder, and advances the high-water mark — in ONE tx. Returns
// dup=true if already recorded (no re-burn).
func (r *Repository) RecordFeeAccrual(ctx context.Context, a FeeAccrual) (dup bool, err error) {
	tx, err := r.db.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	ct, err := tx.Exec(ctx, `
		INSERT INTO public.trading_fee_accruals
			(user_id,period,nav_now_kobo,hwm_before_kobo,hwm_after_kobo,profit_kobo,fee_kobo,units_burned,ledger_ref,idempotency_key)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
		ON CONFLICT (idempotency_key) DO NOTHING`,
		a.UserID, dbutil.NullStr(a.Period), a.NAVNowKobo, a.HWMBefore, a.HWMAfter, a.ProfitKobo, a.FeeKobo, a.UnitsBurned, dbutil.NullStr(a.LedgerRef), a.IdempotencyKey)
	if err != nil {
		return false, err
	}
	if ct.RowsAffected() == 0 {
		return true, nil
	}

	if a.UnitsBurned > 0 {
		if _, err = tx.Exec(ctx, `
			UPDATE public.trading_fund_units SET units = units - $2, updated_at = now() WHERE user_id = $1`,
			a.UserID, a.UnitsBurned); err != nil {
			return false, err
		}
	}
	if _, err = tx.Exec(ctx, `
		INSERT INTO public.trading_hwm_watermarks (user_id, high_water_nav_kobo, last_assessed_at, updated_at)
		VALUES ($1, $2, now(), now())
		ON CONFLICT (user_id) DO UPDATE SET high_water_nav_kobo = $2, last_assessed_at = now(), updated_at = now()`,
		a.UserID, a.HWMAfter); err != nil {
		return false, err
	}
	return false, tx.Commit(ctx)
}

// SeedHWM sets a holder's initial high-water mark if absent (first assessment).
func (r *Repository) SeedHWM(ctx context.Context, userID string, navKobo int64) error {
	_, err := r.db.Exec(ctx, `
		INSERT INTO public.trading_hwm_watermarks (user_id, high_water_nav_kobo, updated_at)
		VALUES ($1,$2,now()) ON CONFLICT (user_id) DO NOTHING`, userID, navKobo)
	return err
}

// InsertNAVSnapshot records an immutable NAV snapshot.
func (r *Repository) InsertNAVSnapshot(ctx context.Context, navPerUnit, totalUnits, aumKobo, clearingKobo int64, idem string) (string, error) {
	var id string
	err := r.db.QueryRow(ctx, `
		INSERT INTO public.trading_nav_snapshots (nav_per_unit_kobo,total_units,aum_kobo,clearing_kobo,idempotency_key)
		VALUES ($1,$2,$3,$4,$5)
		ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO UPDATE SET nav_per_unit_kobo=EXCLUDED.nav_per_unit_kobo
		RETURNING id`, navPerUnit, totalUnits, aumKobo, clearingKobo, dbutil.NullStr(idem)).Scan(&id)
	return id, err
}

// Pairing is the journal↔ledger-leg cross-check for one scan of the fund: does every
// money movement the journals claim have a clearing leg, and does every clearing leg
// have a journal that explains it. Unlike a Σ of order amounts, this is independent of
// trading P&L, so it is a valid oracle while the fund still holds only cash.
//
// The ZERO VALUE IS NOT A PASS. Scanned distinguishes "the fund is clean" from "nobody
// looked", and Reconcile treats the latter as drift. That rule exists because this
// module's first defect of the kind was risk.Inputs.Circuit — a struct field no
// production caller ever populated, which made the price-anomaly breaker structurally
// unreachable while its unit test stayed green.
type Pairing struct {
	Scanned             bool  // set by the repository; false means no scan ran
	MintsUnbacked       int   // settled subscribes with no credit leg on the clearing account
	UnpostedObligations int   // settled redeems / non-zero fee accruals past grace with no debit leg
	OrphanLegs          int   // clearing legs no order or fee row explains
	OrphanKobo          int64 // their signed sum (+ = cash entered the fund unrecorded)
}

// OK is the pairing verdict: an unrun scan fails closed.
func (p Pairing) OK() bool {
	return p.Scanned && p.MintsUnbacked == 0 && p.UnpostedObligations == 0 && p.OrphanLegs == 0
}

// StoreFundHealth writes the sentinel's verdict to its singleton row, replacing whatever was
// there. Replaced rather than appended on purpose: this row answers "what is the fund's
// state NOW", and a row per sweep would turn the dashboard's count into a count of history —
// a resolved halt would keep paging. swept_at is the sweep's own instant (the value the next
// sweep uses as its floor), not now(), so the dashboard's staleness predicate measures the
// scan the verdict came from.
func (r *Repository) StoreFundHealth(ctx context.Context, h FundHealth) error {
	snapshotErr := ""
	if h.SnapshotErr != nil {
		snapshotErr = h.SnapshotErr.Error()
	}
	_, err := r.db.Exec(ctx, `
		INSERT INTO public.trading_fund_health
			(id, state, swept_at, reason, unit_drift, aum_drift_kobo, mints_unbacked,
			 unposted_obligations, orphan_legs, orphan_kobo, snapshot_error)
		VALUES (true, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		ON CONFLICT (id) DO UPDATE SET
			state              = EXCLUDED.state,
			swept_at           = EXCLUDED.swept_at,
			reason             = EXCLUDED.reason,
			unit_drift         = EXCLUDED.unit_drift,
			aum_drift_kobo     = EXCLUDED.aum_drift_kobo,
			mints_unbacked     = EXCLUDED.mints_unbacked,
			unposted_obligations = EXCLUDED.unposted_obligations,
			orphan_legs        = EXCLUDED.orphan_legs,
			orphan_kobo        = EXCLUDED.orphan_kobo,
			snapshot_error     = EXCLUDED.snapshot_error`,
		fundHealthState(h), h.SweptAt.UTC(), h.Reason, h.Pairing.UnitDrift, h.Pairing.AUMDriftKobo,
		int64(h.Pairing.MintsUnbacked), int64(h.Pairing.UnpostedObligations), int64(h.Pairing.OrphanLegs),
		h.Pairing.OrphanKobo, snapshotErr)
	return err
}

// JournalPairing cross-checks the fund's immutable order/fee journals against the legs
// on its clearing ledger account. grace is how long an unposted payout or fee leg may be
// in flight before it counts as drift (the rail's own ErrCreditPending recovery is what
// grace tolerates). since floors the scan by created_at — zero means all history. The
// floor is not cosmetic: ledger_entries is immutable and shared, and a live suite's
// resetFund TRUNCATEs the journals that explain its own legs, so an unbounded scan reads
// that residue as unrecorded money. A periodic caller must floor at "before the last
// sweep ended" so a torn write can never fall between two runs.
func (r *Repository) JournalPairing(ctx context.Context, clearingAcct string, grace time.Duration, since time.Time) (Pairing, error) {
	var p Pairing
	// One statement, three counts, so the axes cannot disagree about the snapshot they
	// were read from. The join keys are the rails' own leg suffixes, which are the ONLY
	// durable identity linking a journal row to money: ledger_ref is written for a
	// subscribe and left NULL for a redeem (see Subscribe vs. Redeem in service.go), so
	// matching on it would make every real payout look like an unexplained leg.
	//
	// "enforce" is false only for an unsettled subscribe reservation: Subscribe posts the
	// cash leg BEFORE SettleOrder, so between those two transactions the leg exists with no
	// settled order behind it. Such a reservation still EXPLAINS its leg (it must not read
	// as an orphan), it just cannot be an unbacked mint — units are only applied at settle.
	//
	// Legs are scoped to reference LIKE 'trading:%' because the clearing account is a
	// shared standing account: P&L injections, test drains, and any operator correction
	// post there under other references. Those are movements the FUND's journals were never
	// meant to explain; treating them as orphans would make the sentinel cry on normal
	// traffic (and the live suite proves the filter by reconciling after a test:pnl leg).
	err := r.db.QueryRow(ctx, `
		with legs as (
			select idempotency_key as leg,
			       case when type in ('CREDIT','REVERSAL_DEBIT') then amount_kobo else -amount_kobo end as signed_kobo
			  from public.ledger_entries
			 where account_id = $1::uuid
			   and reference like 'trading:%'
			   and created_at >= $3
		),
		wants as (
			select idempotency_key || ':wallet:credit' as leg, 'mint' as axis, created_at, settled as enforce
			  from public.trading_fund_orders
			 where kind = 'subscribe' and cash_kobo > 0 and created_at >= $3
			union all
			select idempotency_key || ':redeem:debit', 'payout', created_at, settled
			  from public.trading_fund_orders
			 where kind = 'redeem' and cash_kobo > 0 and created_at >= $3
			union all
			select idempotency_key || ':fee:debit', 'fee', created_at, true
			  from public.trading_fee_accruals
			 where fee_kobo > 0 and created_at >= $3
		)
		select
			(select count(*) from wants w
			  where w.axis = 'mint' and w.enforce
			    and not exists (select 1 from legs l where l.leg = w.leg)),
			(select count(*) from wants w
			  where w.axis <> 'mint' and w.enforce
			    and not exists (select 1 from legs l where l.leg = w.leg)
			    and w.created_at < now() - ($2::bigint * interval '1 microsecond')),
			(select count(*) from legs l
			  where not exists (select 1 from wants w where w.leg = l.leg)),
			(select coalesce(sum(l.signed_kobo), 0) from legs l
			  where not exists (select 1 from wants w where w.leg = l.leg))
	`, clearingAcct, grace.Microseconds(), since).
		Scan(&p.MintsUnbacked, &p.UnpostedObligations, &p.OrphanLegs, &p.OrphanKobo)
	if err != nil {
		// Leave Scanned false: an unreadable scan must fail closed, so a caller cannot
		// report the fund as reconciled on the strength of a query that never ran.
		return Pairing{}, err
	}
	p.Scanned = true
	return p, nil
}

// JournalTotals are the cash/unit totals implied by the immutable order + fee
// journals — the independent oracle the ledger balance and unit projection must
// match. A torn write (order recorded but ledger leg lost, or vice-versa) shows
// up as a divergence here.
type JournalTotals struct {
	ExpectedClearingKobo int64 // Σ subscribe cash − Σ redeem cash − Σ fees
	ExpectedUnits        int64 // Σ order unit deltas − Σ fee units burned
}

func (r *Repository) JournalTotals(ctx context.Context) (JournalTotals, error) {
	var jt JournalTotals
	// Only SETTLED orders count — an in-flight (unsettled) reservation has not
	// applied its unit delta and its cash leg may not have posted.
	err := r.db.QueryRow(ctx, `
		SELECT
			COALESCE((SELECT SUM(CASE WHEN kind='subscribe' THEN cash_kobo ELSE -cash_kobo END) FROM public.trading_fund_orders WHERE settled),0)
			  - COALESCE((SELECT SUM(fee_kobo) FROM public.trading_fee_accruals),0),
			COALESCE((SELECT SUM(units_delta) FROM public.trading_fund_orders WHERE settled),0)
			  - COALESCE((SELECT SUM(units_burned) FROM public.trading_fee_accruals),0)
	`).Scan(&jt.ExpectedClearingKobo, &jt.ExpectedUnits)
	return jt, err
}

// Reconciliation — the fund-integrity invariant the brief makes a first-class
// control (§3.4, §7.7): internal state must match the ledger, and any divergence
// beyond tolerance halts trading. Pure check; the caller supplies the numbers
// (sum of per-user unit rows, recorded total units, mark-to-market AUM, and the
// cash balance of the fund clearing ledger account).
// In this paper/accounting foundation the fund holds only cash in the clearing
// account (no venue positions), so mark-to-market AUM must equal that cash
// balance exactly (tolerance covers rounding dust only). Once real positions
// exist, AUM becomes cash + MTM(positions) and this check is extended — never
// relaxed.

// ReconcileResult reports the outcome of a fund-integrity check.
type ReconcileResult struct {
	OK           bool  // all three axes hold
	UnitsOK      bool  // Σ per-user units == recorded total units
	AUMOK        bool  // |AUM − clearing balance| ≤ tolerance
	CashOK       bool  // the journal↔leg pairing ran and held
	UnitDrift    int64 // sumUserUnits − totalUnits (0 when consistent)
	AUMDriftKobo int64 // aumKobo − clearingBalanceKobo
	// Pairing detail, so a halt can be triaged without re-running the scan by hand.
	MintsUnbacked       int   // settled subscribes whose cash leg is missing
	UnpostedObligations int   // settled redeems / fees past grace whose cash leg is missing
	OrphanLegs          int   // clearing legs no journal row explains
	OrphanKobo          int64 // their signed sum
}

// Reconcile checks the three fund invariants. Units must match EXACTLY (units are
// integer and every mint/redeem writes both the per-user row and the total in one
// transaction — any drift is a bug, not rounding). AUM may differ from the
// clearing balance by at most toleranceKobo (sub-unit valuation dust). Cash is the
// pairing axis: an unrun scan (Pairing{}.Scanned == false) FAILS, so a caller that
// forgets the cross-check cannot report the fund as reconciled.
func Reconcile(sumUserUnits, totalUnits, aumKobo, clearingBalanceKobo, toleranceKobo int64, p Pairing) ReconcileResult {
	unitDrift := sumUserUnits - totalUnits
	aumDrift := aumKobo - clearingBalanceKobo

	tol := toleranceKobo
	if tol < 0 {
		tol = -tol
	}
	absAUM := aumDrift
	if absAUM < 0 {
		absAUM = -absAUM
	}

	unitsOK := unitDrift == 0
	aumOK := absAUM <= tol
	cashOK := p.OK()
	return ReconcileResult{
		OK:                  unitsOK && aumOK && cashOK,
		UnitsOK:             unitsOK,
		AUMOK:               aumOK,
		CashOK:              cashOK,
		UnitDrift:           unitDrift,
		AUMDriftKobo:        aumDrift,
		MintsUnbacked:       p.MintsUnbacked,
		UnpostedObligations: p.UnpostedObligations,
		OrphanLegs:          p.OrphanLegs,
		OrphanKobo:          p.OrphanKobo,
	}
}
