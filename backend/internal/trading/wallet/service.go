package wallet

import (
	"context"
	"errors"
	"fmt"
	"log"
	"math/big"
	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/tiers"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Service is the trading fund's money-path orchestrator. ALL cash moves through
// the finance ledger (Debit/Credit/PostJournal); this service only decides units
// and NAV and keeps the projection consistent. Ordering is fail-closed: on
// deposit the cash leg posts FIRST (insufficient funds rejects before any unit is
// minted); on redemption the unit leg burns FIRST (the units>=0 CHECK blocks an
// over-redeem before cash leaves). Replays re-drive to consistency via the
// idempotency-keyed order/fee journals + the ledger's own idempotency.
type Service struct {
	pool *pgxpool.Pool
	repo *Repository
	led  *ledger.Service
	gate AccessGate
	// ceiling is the exposure half of the KYC answer (nil = no ceiling modelled). Wired by
	// Register from the same kyc.Service that satisfies gate.
	ceiling   ExposureCeiling
	feeBps    int64
	hurdleBps int64
	tiers     walletDebitLimiter
	// now is the fund sweep's instant (indirected so the scan floor and the NAV
	// idempotency key are testable without sleeping). nil falls back to time.Now.
	now timeNow
	// healthMu guards the sentinel's last verdict, which Subscribe reads on every call.
	healthMu sync.RWMutex
	health   *FundHealth
	// store mirrors each verdict into public.trading_fund_health so the halt survives the
	// process and reaches the operations console. Nil means "no database to echo to".
	store fundHealthWriter
	// healthWriteBudget overrides fundHealthWriteTimeout for tests only (see
	// withFundHealthBudget). Zero means "use the production bound".
	healthWriteBudget time.Duration
}

// timeNow is the clock seam.
type timeNow func() time.Time

// AccessGate is the Module-KYC access check (§16B.1). Deposits are refused unless
// the user has trading access. Injected so this package doesn't depend on the kyc
// package; the real gate is wired at Register time. A nil gate denies all deposits
// (fail-closed).
type AccessGate interface {
	HasTradingAccess(ctx context.Context, userID string) (bool, error)
}

// ExposureCeiling is the second, narrower question the money path asks the same injected
// service: not "may this account use the module" (AccessGate) but "how much of the fund may it
// hold". The bool was the whole problem — the bypass transition records a reduced exposure cap
// in two tables and the admin console prints it as a control, and no comparison against an
// amount existed anywhere in the tree (see TestLiveDB_BypassExposureCapGatesSubscribes).
//
// Kept as a seam rather than folded into AccessGate so this package still does not import kyc,
// and so an existing gate fake stays compiling. nil means "no ceiling modelled", which is what
// every mount did before Register started injecting kyc.Service — WithExposureCeiling is
// therefore wired at the ONE production call site and pinned there by the live-DB suite, which
// reaches Subscribe through the router rather than a hand-built Service.
type ExposureCeiling interface {
	ExposureCapKobo(ctx context.Context, userID string) (*int64, error)
}

// walletDebitLimiter is the minimal seam the Subscribe money path depends on
// for the fail-closed KYC-tier / daily-debit gate (E2E-FIN-046). *tiers.Service
// satisfies it in production; unit tests inject a fake via WithTiers. The
// AccessGate above only answers "may this account use the trading module" — it
// does NOT bound how much cash may leave the wallet per day. A subscribe debit
// moves cash out of the wallet into the fund clearing account, so the STRICT
// gate is used: it is not a checkout purchase, so the Tier-0 checkout
// allowance (ADR-043) does NOT apply here.
type walletDebitLimiter interface {
	EnforceWalletDebitLimit(ctx context.Context, userID string, amountKobo int64) error
}

// NewService builds the trading fund wallet service. The tier-limit gate is
// constructed from the same pool (tiers.NewService needs only the DB), so no
// extra wiring is required at the call site — same convention as
// social.NewService. A nil pool leaves the gate nil, and the subscribe debit
// then fails closed via ErrTierGateUnwired.
func NewService(pool *pgxpool.Pool, led *ledger.Service, gate AccessGate, feeBps, hurdleBps int64) *Service {
	s := &Service{pool: pool, repo: NewRepository(pool), led: led, gate: gate, feeBps: feeBps, hurdleBps: hurdleBps, now: time.Now}
	if pool != nil {
		s.tiers = tiers.NewService(pool)
		// NewRepository hands back a struct even for a nil pool, so the durable echo is
		// bound here rather than by a nil check on s.repo: an unwired service must stay
		// exactly as inert as it was before this table existed.
		s.store = s.repo
	}
	return s
}

// withHealthWriter overrides the durable echo (in-package tests). A nil argument is ignored,
// mirroring WithTiers: an unwired injection can never strip a wired control.
func (s *Service) withHealthWriter(w fundHealthWriter) *Service {
	if w != nil {
		s.store = w
	}
	return s
}

// withFundHealthBudget shortens the durable echo's bound for a test (in-package only).
//
// It exists so the budget can be MEASURED without touching fundHealthWriteTimeout — which is
// why that constant is a const: a test that rewrote the shared value would prove only that
// its own number is honoured, and a bound quietly widened to "forever" would pass it. Zero
// here keeps the real production bound, which is the case
// TestDurableWriteAppliesTheProductionBudget measures.
func (s *Service) withFundHealthBudget(d time.Duration) *Service {
	s.healthWriteBudget = d
	return s
}

// WithTiers injects a pre-configured tier gate (app-wiring / tests). A nil
// argument is ignored so an unwired injection can never strip the gate.
func (s *Service) WithTiers(t walletDebitLimiter) *Service {
	if t != nil {
		s.tiers = t
	}
	return s
}

// enforceDebitLimit is the fail-closed guard applied before the subscribe
// wallet debit (E2E-FIN-046): the same EnforceWalletDebitLimit the canonical
// transfer rail (finance/transfers) runs. Tier 0 → ErrWalletDisabled, over
// daily cap → ErrDailyLimitExceeded, gate/db errors refuse, and a missing gate
// refuses via ErrTierGateUnwired. The error is propagated UNWRAPPED so the
// handler maps the tier sentinels to 403 via errors.Is.
func (s *Service) enforceDebitLimit(ctx context.Context, userID string, amountKobo int64) error {
	if s.tiers == nil {
		return ErrTierGateUnwired
	}
	return s.tiers.EnforceWalletDebitLimit(ctx, userID, amountKobo)
}

// WithExposureCeiling injects the KYC exposure ceiling (app wiring / tests). A nil argument is
// ignored, mirroring WithTiers: an unwired injection can never strip a wired control.
func (s *Service) WithExposureCeiling(c ExposureCeiling) *Service {
	if c != nil {
		s.ceiling = c
	}
	return s
}

// enforceExposureCap is the money-IN compliance guard: a member bypassed with a recorded cap may
// not hold more of the fund than that cap, measured as the mark-to-market value of their units
// at the current NAV — the same figure GET /wallet reports, so the number the member is refused
// against is the number they can see.
//
// Rules, and why each is what it is:
//   - nil ceiling seam = no ceiling modelled. Unwired is NOT ErrTierGateUnwired-style fatal,
//     because that would change the behaviour of every existing mount and fake for a control
//     that only exists for bypassed members; Register wires it, and the live-DB suite proves the
//     wire by driving Subscribe through the router.
//   - a wired seam that cannot answer REFUSES (fail closed). "Could not read the cap" must never
//     be read as "unlimited" — that is the same direction the sentinel sweeps a failed scan into
//     a halt.
//   - the comparison is `held + cash > cap`, so a deposit that lands exactly ON the cap is
//     accepted. NULL means unbounded (DDL), and a recorded 0 means "may hold nothing", which is
//     why zero is not special-cased away.
//   - it binds cash IN only. Redeem stays open: the fund's standing doctrine is that freezing
//     payouts traps a member's own money, and a cap that liquidated a position would be a margin
//     call the migration never asked for.
//
// It runs inside reserveSubscribe, after the replay check and before the row is written, so a
// refusal is inert — no reserved order, no minted units, no ledger leg — which the live-DB case
// asserts by counting trading_fund_orders rows for the refused idempotency key.
func (s *Service) enforceExposureCap(ctx context.Context, userID string, cashKobo, navKobo int64) error {
	if s.ceiling == nil {
		return nil
	}
	capKobo, err := s.ceiling.ExposureCapKobo(ctx, userID)
	if err != nil {
		return fmt.Errorf("trading: exposure cap unreadable (deposit refused): %w", err)
	}
	if capKobo == nil {
		return nil
	}
	held, err := s.repo.UserUnits(ctx, userID)
	if err != nil {
		return fmt.Errorf("trading: holding unreadable (deposit refused): %w", err)
	}
	exposure := ValueOfUnits(held, navKobo)
	if exposure+cashKobo > *capKobo {
		// The kobo detail goes to the log, not to the wire: the member gets a legible sentence
		// from the sentinel, and whoever triages the complaint reads the run.
		log.Printf("[trading] exposure cap refused user=%s cap=%dk held=%dk deposit=%dk", userID, *capKobo, exposure, cashKobo)
		return ErrExposureCapExceeded
	}
	return nil
}

// Sentinel errors (mapped to HTTP by the handler).
var (
	ErrNoAccess = errors.New("trading: module KYC not cleared")
	// ErrExposureCapExceeded refuses a deposit that would push a BYPASSED member's fund
	// holding past the cap recorded with the two-person bypass. Distinct from ErrNoAccess on
	// purpose: the account IS cleared to trade, it has simply used the room it was granted, and
	// a client that conflates the two tells the member to go do KYC they already did.
	ErrExposureCapExceeded = errors.New("trading: this deposit would exceed the exposure limit on your account")
	ErrIdemRequired        = errors.New("trading: idempotency key required")
	ErrBadAmount           = errors.New("trading: amount must be positive")
	ErrInsufficientCash    = errors.New("trading: insufficient wallet balance")
	ErrInsufficientUnit    = errors.New("trading: insufficient units to redeem")
	ErrDust                = errors.New("trading: amount too small to mint a unit at current NAV")
	ErrIdemConflict        = errors.New("trading: idempotency key already used for a different operation")
	// Retryable: the ledger's Redis idempotency lock returned duplicate but the
	// durable entry is not (yet) present — the cash leg is unconfirmed. The caller
	// retries after the lock TTL; state stays consistent (no units minted / burned
	// units awaiting an idempotent re-drive of the payout).
	ErrDebitPending  = errors.New("trading: deposit cash leg pending confirmation, retry")
	ErrCreditPending = errors.New("trading: redemption payout pending confirmation, retry")
	// ErrTierGateUnwired is returned when the service has no tier gate — a nil
	// gate must fail CLOSED, never debit ungated (mirrors
	// social.ErrTierGateUnwired; E2E-FIN-046).
	ErrTierGateUnwired = errors.New("trading: money path requires a tier gate (not wired)")
)

// clearing returns the fund clearing standing account id.
func (s *Service) clearing(ctx context.Context) (string, error) {
	a, err := s.led.GetOrCreateStandingAccount(ctx, ledger.AccountTradingFundClearing)
	if err != nil {
		return "", err
	}
	return a.ID, nil
}

// currentNAV computes NAV per whole unit from the ledger clearing balance (the
// fund's cash — paper mode has no positions) and units outstanding.
func (s *Service) currentNAV(ctx context.Context, clearingAcct string) (navKobo, totalUnits, aumKobo int64, err error) {
	totalUnits, err = s.repo.TotalUnits(ctx)
	if err != nil {
		return 0, 0, 0, err
	}
	aumKobo, err = s.led.GetAccountBalance(ctx, clearingAcct)
	if err != nil {
		return 0, 0, 0, err
	}
	return NAVPerUnitKobo(aumKobo, totalUnits), totalUnits, aumKobo, nil
}

// Subscribe deposits cashKobo from the user's Paymax wallet into the fund, minting
// units at the pre-deposit NAV. Access-gated. Idempotent on idemKey.
func (s *Service) Subscribe(ctx context.Context, userID, idemKey string, cashKobo int64) (*FundOrder, error) {
	if idemKey == "" {
		return nil, ErrIdemRequired
	}
	if cashKobo <= 0 {
		return nil, ErrBadAmount
	}
	// Fund integrity (sentinel.go): while the last sweep reports drift, NEW cash is
	// refused. This sits before the access gate and before any ledger call, so a halted
	// fund reserves nothing and moves nothing — a refusal that left a reservation behind
	// would mint units the moment the fund reopened. Redeem is deliberately NOT gated:
	// the fund's integrity is the platform's problem, and freezing payouts would trap a
	// member's own money behind it.
	if h, halted := s.halted(); halted {
		return nil, fmt.Errorf("%w: %s", ErrFundHalted, h.Reason)
	}
	// Access gate (fail-closed): a nil gate or no access blocks the deposit.
	if s.gate == nil {
		return nil, ErrNoAccess
	}
	if ok, err := s.gate.HasTradingAccess(ctx, userID); err != nil {
		return nil, err
	} else if !ok {
		return nil, ErrNoAccess
	}
	clearingAcct, err := s.clearing(ctx)
	if err != nil {
		return nil, err
	}

	// Obtain the order for this idem: either an existing reservation/settled order,
	// or a fresh reservation priced at the PRE-deposit NAV. Units are pinned here
	// and NEVER recomputed on replay.
	order, err := s.reserveSubscribe(ctx, userID, idemKey, cashKobo, clearingAcct)
	if err != nil {
		return nil, err
	}

	// CRITICAL money-path invariant: units are minted ONLY after the wallet→clearing
	// debit is DURABLY posted — confirmed via led.Posted, never inferred from
	// replay-existence or the ledger's (Redis-lock) ErrDuplicate, which is not proof
	// of a durable post. This closes every phantom-mint window (crash-between-
	// reserve-and-debit, concurrent double-submit, poisoned-lock ErrDuplicate).
	if err := s.ensureSubscribeDebit(ctx, userID, order, clearingAcct); err != nil {
		return nil, err
	}
	if _, err := s.repo.SettleOrder(ctx, idemKey); err != nil {
		return nil, fmt.Errorf("subscribe settle: %w", err)
	}
	// Seed the HWM at the SUBSCRIBE NAV (cost basis) on first entry so the fee
	// applies to gains above what the holder paid. Idempotent. NOTE: a single
	// per-user HWM does not do series/equalisation for top-ups at different NAVs.
	_ = s.repo.SeedHWM(ctx, userID, order.NAVPerUnitKobo)
	return order, nil
}

// reserveSubscribe returns the order for idemKey — an existing subscribe (replay),
// or a fresh reservation priced at the pre-deposit NAV. A prior order under this
// key that is NOT a subscribe is an idempotency-key collision (never pays out).
func (s *Service) reserveSubscribe(ctx context.Context, userID, idemKey string, cashKobo int64, clearingAcct string) (*FundOrder, error) {
	if prior, err := s.repo.GetOrderByIdem(ctx, idemKey); err != nil {
		return nil, err
	} else if prior != nil {
		if prior.Kind != "subscribe" {
			return nil, ErrIdemConflict
		}
		return prior, nil
	}
	nav, _, _, err := s.currentNAV(ctx, clearingAcct)
	if err != nil {
		return nil, err
	}
	// Exposure ceiling (compliance). Placed AFTER the replay branch on purpose: the cap prices
	// the money arriving now, it does not re-judge a deposit that was already accepted. Refusing
	// a replay would turn a client's retry after a dropped response into a 403 for an order the
	// ledger already paid for, and this suite's own replay case pins that behaviour.
	if err := s.enforceExposureCap(ctx, userID, cashKobo, nav); err != nil {
		return nil, err
	}
	units := UnitsForCash(cashKobo, nav)
	if units <= 0 {
		return nil, ErrDust
	}
	order := FundOrder{UserID: userID, Kind: "subscribe", CashKobo: cashKobo, UnitsDelta: units, NAVPerUnitKobo: nav, IdempotencyKey: idemKey, LedgerRef: "trading:subscribe:" + idemKey}
	if dup, err := s.repo.ReserveOrder(ctx, order); err != nil {
		return nil, fmt.Errorf("subscribe reserve: %w", err)
	} else if dup {
		// A concurrent call reserved first — use its pinned units.
		prior, gerr := s.repo.GetOrderByIdem(ctx, idemKey)
		if gerr != nil {
			return nil, gerr
		}
		if prior == nil {
			return nil, errors.New("subscribe reserve race: reservation vanished")
		}
		return prior, nil
	}
	return &order, nil
}

// ensureSubscribeDebit guarantees the wallet→clearing cash leg is DURABLY posted
// exactly once. It returns nil ONLY when led.Posted confirms the debit is on the
// ledger; otherwise it fails closed (never lets the caller settle units). This is
// the single gate all Subscribe paths funnel through.
func (s *Service) ensureSubscribeDebit(ctx context.Context, userID string, order *FundOrder, clearingAcct string) error {
	walletKey := order.IdempotencyKey + ":wallet"
	if posted, err := s.led.Posted(ctx, walletKey); err != nil {
		return err
	} else if posted {
		return nil // cash already durably moved on a prior attempt
	}
	// Tier gate (fail-closed, E2E-FIN-046): a subscribe debits the wallet into
	// the fund clearing account, so the same EnforceWalletDebitLimit the
	// transfer rail applies runs BEFORE money moves — a refused attempt posts
	// zero ledger legs and mints no units. Replays whose leg already posted
	// returned above, so a completed deposit never reaches this gate.
	if err := s.enforceDebitLimit(ctx, userID, order.CashKobo); err != nil {
		return err
	}
	err := s.led.DebitGated(ctx, userID, order.LedgerRef, walletKey, clearingAcct, order.CashKobo)
	if err == nil {
		return nil
	}
	switch {
	case errors.Is(err, ledger.ErrInsufficientFunds):
		// DebitWithBalanceCheck posted nothing → safe to cancel the reservation.
		_ = s.repo.CancelReservation(ctx, order.IdempotencyKey)
		return ErrInsufficientCash
	case errors.Is(err, ledger.ErrDuplicate):
		// ErrDuplicate is only the Redis fast-path (a 10s lock held even after a
		// FAILED debit) — NOT proof of a durable post. Confirm via Posted; if the
		// entry isn't there, the cash did not move: fail closed and let the caller
		// retry after the lock TTL. Never settle on an unconfirmed debit.
		if posted, perr := s.led.Posted(ctx, walletKey); perr != nil {
			return perr
		} else if posted {
			return nil
		}
		return ErrDebitPending
	default:
		return fmt.Errorf("subscribe debit: %w", err)
	}
}

// Redeem burns `units` from the holder and pays out cash at the current NAV to the
// user's Paymax wallet. NOT access-gated — a user can always withdraw their own
// capital. Idempotent on idemKey.
func (s *Service) Redeem(ctx context.Context, userID, idemKey string, units int64) (*FundOrder, error) {
	if idemKey == "" {
		return nil, ErrIdemRequired
	}
	if units <= 0 {
		return nil, ErrBadAmount
	}
	clearingAcct, err := s.clearing(ctx)
	if err != nil {
		return nil, err
	}
	// Replay: if the burn already happened, ensure the cash credit is posted
	// (idempotent) and return — this completes a crash between the two legs. A
	// prior order under this key that is NOT a redeem is an idempotency-key
	// collision → reject, NEVER pay out (guards "reused key = free cash-out").
	if prior, err := s.repo.GetOrderByIdem(ctx, idemKey); err != nil {
		return nil, err
	} else if prior != nil {
		if prior.Kind != "redeem" {
			return nil, ErrIdemConflict
		}
		if err := s.creditRedeem(ctx, userID, idemKey, prior.CashKobo, clearingAcct); err != nil {
			return nil, err
		}
		return prior, nil
	}

	held, err := s.repo.UserUnits(ctx, userID)
	if err != nil {
		return nil, err
	}
	if units > held {
		return nil, ErrInsufficientUnit
	}
	nav, _, _, err := s.currentNAV(ctx, clearingAcct)
	if err != nil {
		return nil, err
	}
	cash := CashForUnits(units, nav)

	// Unit leg FIRST: burn units (units>=0 CHECK blocks over-redeem at the DB).
	order := FundOrder{UserID: userID, Kind: "redeem", CashKobo: cash, UnitsDelta: -units, NAVPerUnitKobo: nav, IdempotencyKey: idemKey}
	if _, err := s.repo.RecordRedeem(ctx, order); err != nil {
		return nil, fmt.Errorf("redeem record: %w", err)
	}
	// Cash leg: fund clearing → wallet.
	if err := s.creditRedeem(ctx, userID, idemKey, cash, clearingAcct); err != nil {
		return nil, err
	}
	return &order, nil
}

func (s *Service) creditRedeem(ctx context.Context, userID, idemKey string, cash int64, clearingAcct string) error {
	if cash <= 0 {
		return nil
	}
	redeemKey := idemKey + ":redeem"
	if posted, err := s.led.Posted(ctx, redeemKey); err != nil {
		return err
	} else if posted {
		return nil // payout already durably credited
	}
	err := s.led.Credit(ctx, userID, "trading:redeem:"+idemKey, redeemKey, clearingAcct, cash)
	if err == nil {
		return nil
	}
	if errors.Is(err, ledger.ErrDuplicate) {
		// ErrDuplicate (Redis lock) is not proof of a durable credit — confirm.
		// If not posted, the payout is still pending: the units are already burned
		// and the order is durable, so a retry re-drives this credit to completion.
		if posted, perr := s.led.Posted(ctx, redeemKey); perr != nil {
			return perr
		} else if posted {
			return nil
		}
		return ErrCreditPending
	}
	return fmt.Errorf("redeem credit: %w", err)
}

// AssessPerformanceFee crystallizes a holder's high-water-mark performance fee:
// it burns fee-worth units from the holder and moves that cash from the fund
// clearing account to fee income — leaving every OTHER holder's NAV unchanged.
// Idempotent on idemKey. Returns the fee charged (0 if none due).
func (s *Service) AssessPerformanceFee(ctx context.Context, userID, idemKey, period string) (int64, error) {
	if idemKey == "" {
		return 0, ErrIdemRequired
	}
	clearingAcct, err := s.clearing(ctx)
	if err != nil {
		return 0, err
	}
	// Replay: ensure the ledger leg is posted for an already-recorded accrual.
	if prior, err := s.repo.GetFeeByIdem(ctx, idemKey); err != nil {
		return 0, err
	} else if prior != nil {
		if err := s.postFeeLeg(ctx, idemKey, prior.FeeKobo, clearingAcct); err != nil {
			return 0, err
		}
		return prior.FeeKobo, nil
	}

	held, err := s.repo.UserUnits(ctx, userID)
	if err != nil {
		return 0, err
	}
	nav, _, _, err := s.currentNAV(ctx, clearingAcct)
	if err != nil {
		return 0, err
	}
	hwm, ok, err := s.repo.HWM(ctx, userID)
	if err != nil {
		return 0, err
	}
	if !ok {
		hwm = nav // first assessment: seed HWM at the current NAV → no retro fee
	}

	fee, newHWM := PerformanceFee(nav, hwm, held, s.feeBps, s.hurdleBps)
	if fee <= 0 {
		// Nothing to crystallize; persist the (possibly seeded) HWM so it exists.
		if !ok {
			_ = s.repo.SeedHWM(ctx, userID, newHWM)
		}
		return 0, nil
	}
	feeUnits := UnitsForCash(fee, nav) // units worth the fee (< held, since fee < holding value)
	profit := fee * 10_000 / max64(s.feeBps, 1)

	acc := FeeAccrual{
		UserID: userID, Period: period, NAVNowKobo: nav, HWMBefore: hwm, HWMAfter: newHWM,
		ProfitKobo: profit, FeeKobo: fee, UnitsBurned: feeUnits, IdempotencyKey: idemKey,
		LedgerRef: "trading:fee:" + idemKey,
	}
	if _, err := s.repo.RecordFeeAccrual(ctx, acc); err != nil {
		return 0, fmt.Errorf("fee record: %w", err)
	}
	if err := s.postFeeLeg(ctx, idemKey, fee, clearingAcct); err != nil {
		return 0, err
	}
	return fee, nil
}

// postFeeLeg moves the fee cash from the fund clearing account to fee income
// (both standing accounts) — idempotent.
func (s *Service) postFeeLeg(ctx context.Context, idemKey string, fee int64, clearingAcct string) error {
	if fee <= 0 {
		return nil
	}
	feeKey := idemKey + ":fee"
	if posted, err := s.led.Posted(ctx, feeKey); err != nil {
		return err
	} else if posted {
		return nil // fee cash already durably moved
	}
	feeAcct, err := s.led.GetOrCreateStandingAccount(ctx, ledger.AccountTradingFeeIncome)
	if err != nil {
		return err
	}
	j := ledger.JournalEntry{
		Reference: "trading:fee:" + idemKey, IdempotencyKey: feeKey, AmountKobo: fee,
		DebitAccountID: clearingAcct, CreditAccountID: feeAcct.ID, Description: "trading performance fee",
	}
	if err := s.led.PostJournal(ctx, j); err != nil {
		if errors.Is(err, ledger.ErrDuplicate) {
			// Not proof of a durable post — confirm; if unposted, still pending.
			if posted, perr := s.led.Posted(ctx, feeKey); perr != nil {
				return perr
			} else if posted {
				return nil
			}
			return ErrCreditPending
		}
		return fmt.Errorf("fee ledger: %w", err)
	}
	return nil
}

// Position returns a holder's current units, the current NAV per unit, and the
// mark-to-market value of their holding (units × NAV). Read-only.
func (s *Service) Position(ctx context.Context, userID string) (units, navKobo, valueKobo int64, err error) {
	clearingAcct, err := s.clearing(ctx)
	if err != nil {
		return 0, 0, 0, err
	}
	nav, _, _, err := s.currentNAV(ctx, clearingAcct)
	if err != nil {
		return 0, 0, 0, err
	}
	units, err = s.repo.UserUnits(ctx, userID)
	if err != nil {
		return 0, 0, 0, err
	}
	return units, nav, ValueOfUnits(units, nav), nil
}

// SnapshotNAV records an immutable NAV snapshot and returns it.
func (s *Service) SnapshotNAV(ctx context.Context, idem string) (navKobo, totalUnits int64, err error) {
	clearingAcct, err := s.clearing(ctx)
	if err != nil {
		return 0, 0, err
	}
	nav, total, aum, err := s.currentNAV(ctx, clearingAcct)
	if err != nil {
		return 0, 0, err
	}
	if _, err := s.repo.InsertNAVSnapshot(ctx, nav, total, aum, aum, idem); err != nil {
		return 0, 0, err
	}
	return nav, total, nil
}

// FundRiskState is the fund's own account of what it holds, what it held at its best, and what it
// has lost in each of the three money windows — in the units the risk engine works in (kobo).
//
// This exists because POST /trading/evaluate sized every order against a constant
// paperEquityKobo instead of the fund. MaxPositionFracBps, MaxPositionKobo and the
// drawdown ladder are all defined against real equity, so with a constant the endpoint
// reported a clean "approved" for a position that could be many times the fund's actual
// size — and a venue adapter built on this pipeline would inherit the fiction.
type FundRiskState struct {
	EquityKobo     int64 // cash the fund actually holds (the clearing balance)
	PeakEquityKobo int64 // current units at the highest recorded NAV, never below EquityKobo
	TotalUnits     int64
	Observations   int         // recorded NAV marks the peak was drawn from (0 = no history yet)
	Losses         LossWindows // the fund's own kobo over the three windows the limits are declared on
}

// HasCapital distinguishes "the fund holds nothing" from "the fund is at ₦X". A caller
// must not size against zero: every order would floor to SIZED_TO_ZERO and the PAPER
// stage — which the go-live runbook says a strategy enters with no capital at all — could
// never be evaluated.
func (f FundRiskState) HasCapital() bool { return f.TotalUnits > 0 && f.EquityKobo > 0 }

// FundRiskState reads fund equity + high-water equity. It never mutates, so it is safe on
// a read-only member route; an error means the fund state is unknown and the caller must
// fail closed rather than fall back to a number it made up.
func (s *Service) FundRiskState(ctx context.Context) (FundRiskState, error) {
	now := s.clock()
	clearingAcct, err := s.clearing(ctx)
	if err != nil {
		return FundRiskState{}, err
	}
	_, totalUnits, aumKobo, err := s.currentNAV(ctx, clearingAcct)
	if err != nil {
		return FundRiskState{}, err
	}
	peakNav, marks, err := s.repo.PeakObservedNav(ctx)
	if err != nil {
		return FundRiskState{}, err
	}
	out := FundRiskState{EquityKobo: aumKobo, TotalUnits: totalUnits, Observations: marks}
	// The money windows are measured from the same read as the equity above, so the balance they
	// compare against is the balance this call just took. `since` is computed from the service clock
	// for the same reason: the pure builder windowed at that instant must be handed marks filtered by
	// that instant, not by the database's.
	fundMarks, memberFlows, err := s.repo.FundLossInputs(ctx, now.Add(-(LossWindowMonth + LossWindowSlack)))
	if err != nil {
		return FundRiskState{}, err
	}
	out.Losses = LossWindowsFor(now, aumKobo, fundMarks, memberFlows)
	// Peak is today's units valued at the best NAV ever recorded. Clamped up to equity so
	// a fund at a new high reports a zero drawdown rather than a negative one — and so
	// risk.CurrentDrawdownBps never sees PeakEquityKobo <= 0, which it reads as 100%.
	out.PeakEquityKobo = CashForUnits(totalUnits, peakNav)
	if out.PeakEquityKobo < out.EquityKobo {
		out.PeakEquityKobo = out.EquityKobo
	}
	return out, nil
}

// Reconcile runs the fund-integrity scan: unit-projection consistency, the AUM/cash
// axis, and the journal↔leg pairing. A torn write shows up as drift and the caller
// HALTS the fund (§3.4/§7.7).
//
// grace is how long an unposted payout or fee leg may be in flight before it counts as
// drift (the rail's own ErrCreditPending recovery is what grace tolerates); since floors
// the pairing scan by created_at (zero = all history) and must sit BEFORE the previous
// sweep ended, so a torn write cannot fall between two runs.
func (s *Service) Reconcile(ctx context.Context, toleranceKobo int64, grace time.Duration, since time.Time) (ReconcileResult, error) {
	clearingAcct, err := s.clearing(ctx)
	if err != nil {
		return ReconcileResult{}, err
	}
	clearingBal, err := s.led.GetAccountBalance(ctx, clearingAcct)
	if err != nil {
		return ReconcileResult{}, err
	}
	sumUnits, err := s.repo.TotalUnits(ctx)
	if err != nil {
		return ReconcileResult{}, err
	}
	jt, err := s.repo.JournalTotals(ctx)
	if err != nil {
		return ReconcileResult{}, err
	}
	pairing, err := s.repo.JournalPairing(ctx, clearingAcct, grace, since)
	if err != nil {
		return ReconcileResult{}, err
	}
	// The AUM axis is deliberately still a self-comparison: with no venue positions the
	// fund's mark-to-market AUM IS its clearing balance, so it reports drift only once
	// positions exist and add to it. The live cash integrity control is the pairing
	// axis, which needs no positions and no P&L assumption — it asks whether each
	// journal has its leg and each leg its journal. jt.ExpectedClearingKobo stays
	// reserved for the day a venue adapter makes AUM ≠ cash.
	return Reconcile(sumUnits, jt.ExpectedUnits, clearingBal, clearingBal, toleranceKobo, pairing), nil
}

func max64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

const (
	// UnitScale is the number of integer fund units that represent ONE whole
	// unit — i.e. fractional-unit precision (6 dp). A holding of UnitScale units
	UnitScale int64 = 1_000_000

	// ParNAVKobo is the NAV of ONE WHOLE unit at fund inception (before any P&L),
	// used to bootstrap the very first deposit when no units exist yet. ₦10,000.
	ParNAVKobo int64 = 1_000_000
)

// NAVPerUnitKobo returns the mark-to-market NAV of ONE WHOLE unit, in kobo:
// When no units are outstanding the fund is at inception, so NAV is par. A fund
// whose AUM has gone to zero while units remain has NAV 0 (correctly worthless);
// the deposit path guards against minting at NAV 0.
func NAVPerUnitKobo(aumKobo, totalUnits int64) int64 {
	if totalUnits <= 0 {
		return ParNAVKobo
	}
	if aumKobo <= 0 {
		return 0
	}
	r := new(big.Int).Mul(big.NewInt(aumKobo), big.NewInt(UnitScale))
	r.Quo(r, big.NewInt(totalUnits))
	if !r.IsInt64() {
		return 0
	}
	nav := r.Int64()
	if nav <= 0 {
		// AUM is positive but tiny relative to units, so the truncated division
		// floored to 0. Returning 0 here would make BOTH mint and redeem refuse
		// (they reject NAV 0), freezing the pool — a griefable DoS. A fund that
		// still holds value floors NAV at 1 kobo/unit so mint/redeem stay
		// operable. (A near-zero NAV should also trip defensive-mode at the
		// service layer per the brief; this floor only stops the pure math from
		// bricking the fund.)
		return 1
	}
	return nav
}

// UnitsForCash returns the fund units minted for a cash deposit at a given NAV:
//
//	units = cashKobo * UnitScale / navPerUnitKobo   (truncated DOWN)
//
// Truncating down means a depositor never receives units worth more than their
// cash — the residual accrues to the pool, never diluting existing holders. Mint
// is refused (0) at non-positive NAV or cash, or on overflow.
func UnitsForCash(cashKobo, navPerUnitKobo int64) int64 {
	if cashKobo <= 0 || navPerUnitKobo <= 0 {
		return 0
	}
	r := new(big.Int).Mul(big.NewInt(cashKobo), big.NewInt(UnitScale))
	r.Quo(r, big.NewInt(navPerUnitKobo))
	if !r.IsInt64() {
		return 0
	}
	return r.Int64()
}

// CashForUnits returns the cash (kobo) a holding of units is worth at a given NAV
// — used both for redemption payout and mark-to-market valuation:
//
//	cash = units * navPerUnitKobo / UnitScale   (truncated DOWN)
//
// Truncating down means a redeemer is never paid more than their units are worth;
// the residual stays in the pool. Returns 0 on non-positive inputs or overflow.
func CashForUnits(units, navPerUnitKobo int64) int64 {
	if units <= 0 || navPerUnitKobo <= 0 {
		return 0
	}
	r := new(big.Int).Mul(big.NewInt(units), big.NewInt(navPerUnitKobo))
	r.Quo(r, big.NewInt(UnitScale))
	if !r.IsInt64() {
		return 0
	}
	return r.Int64()
}

// ValueOfUnits is CashForUnits — the mark-to-market kobo value of a unit holding.
// Named separately so valuation call sites read clearly vs redemption payout.
func ValueOfUnits(units, navPerUnitKobo int64) int64 { return CashForUnits(units, navPerUnitKobo) }

// High-water-mark performance fee — pure integer math (§3.5).
// A performance fee is charged ONLY on new net profit above the holder's previous
// peak NAV (the high-water mark), so a user who loses and then recovers is never
// charged twice for the same gains. An optional hurdle raises the threshold NAV
// the fund must clear before ANY fee applies. All arithmetic is integer kobo with
// big.Int intermediates; the fee always rounds DOWN (never over-charges the user).

// PerformanceFee computes the performance fee (kobo) on a unit holding at
// assessment time, and the new high-water mark to persist.
//
//	navNowKobo   – current NAV per whole unit
//	hwmKobo      – holder's previous high-water mark (NAV per whole unit); at
//	               inception this is the par NAV
//	units        – holder's units (scaled by UnitScale)
//	feeBps       – performance fee rate in basis points (e.g. 2000 = 20%)
//	hurdleBps    – optional hurdle in bps applied to the HWM (0 = pure HWM);
//	               fee accrues only on NAV above hwm*(1+hurdle)
//
// Returns feeKobo (>= 0) and newHWMKobo. The high-water mark advances to the new
// peak ONLY when a fee is actually crystallized (navNow clears the hurdle
// threshold); on a no-fee period the HWM is left UNCHANGED. Advancing on an
// un-charged peak would inflate the next period's hurdle base and permanently
// exempt the intermediate gains from a legitimate fee — so the mark tracks the
// level up to which fees have been PAID, never merely the highest NAV touched.
// The HWM never ratchets down, so recovering a drawdown pays no fee until the
// prior fee-paid peak is exceeded.
func PerformanceFee(navNowKobo, hwmKobo, units, feeBps, hurdleBps int64) (int64, int64) {
	var newHWMKobo = hwmKobo // default: unchanged unless a fee crystallizes below
	// feeBps must be a sane rate in (0, 10000]; a misconfigured rate fails closed
	// (no fee, no HWM move) rather than over-charging the client.
	if units <= 0 || feeBps <= 0 || feeBps > 10_000 || hurdleBps < 0 || navNowKobo <= 0 || hwmKobo < 0 {
		return 0, newHWMKobo
	}

	// thresholdNav = hwm + hwm*hurdleBps/10000 (the NAV that must be cleared).
	threshold := new(big.Int).Set(big.NewInt(hwmKobo))
	if hurdleBps > 0 {
		h := new(big.Int).Mul(big.NewInt(hwmKobo), big.NewInt(hurdleBps))
		h.Quo(h, big.NewInt(10_000))
		threshold.Add(threshold, h)
	}

	navNow := big.NewInt(navNowKobo)
	if navNow.Cmp(threshold) <= 0 {
		return 0, hwmKobo // at/below threshold → no fee, HWM UNCHANGED
	}

	// gainPerWholeUnit = navNow - threshold   (kobo per whole unit)
	gainPerUnit := new(big.Int).Sub(navNow, threshold)
	// profitKobo = gainPerUnit * units / UnitScale   (holder's kobo profit above threshold)
	profit := new(big.Int).Mul(gainPerUnit, big.NewInt(units))
	profit.Quo(profit, big.NewInt(UnitScale))
	// feeKobo = profit * feeBps / 10000   (truncate down)
	fee := profit.Mul(profit, big.NewInt(feeBps))
	fee.Quo(fee, big.NewInt(10_000))

	if !fee.IsInt64() || fee.Sign() < 0 {
		return 0, hwmKobo // fail closed on overflow / degenerate — HWM unchanged
	}
	// Fee crystallized: advance the mark to the new fee-paid peak.
	return fee.Int64(), navNowKobo
}
