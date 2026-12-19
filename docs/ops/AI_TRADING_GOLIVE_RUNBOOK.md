# AI Trading — Go-Live Runbook (§12)

**Status:** the platform is built to **paper / eligibility only**. There is **no venue
adapter** in this codebase, and no code path can place a real order. This runbook is the
procedure to take the AI-trading system from that state toward live capital, one
reversible step at a time. Do not skip a section.

> Owner: Head of Trading + Risk Officer (jointly). Review cadence: before every stage
> promotion, and after any incident. This document is version-controlled; changes are PRs.

---

## 1. Absolute invariants (never violated, no exceptions)

These come from the build brief and are enforced in code + tests. Any change that weakens
one is a **stop-ship**.

1. **No LLM emits a number that moves money.** Sizes, prices, and risk figures are computed
   by deterministic Go (`internal/trading/quant/{risk,regime,signals,backtest,validate}`).
   The LLM committee only *selects among / vetoes / explains* pre-sized, risk-screened
   candidates, behind a schema that discards any out-of-range value
   (`quant/committee.Validate`, `quant/reasoner`). Proven by
   `TestVote_CompromisedLLMCannotForceTrade`.
2. **Risk & Safety hold absolute vetoes.** A hard veto (Risk / Portfolio / Safety) or a
   tripped circuit breaker kills a trade regardless of every other vote or consensus
   (`quant/risk.Screen`, `quant/committee.Decide`). Proven by `TestDecide_VetoIsAbsolute`.
3. **Money is integer kobo, double-entry, idempotent.** All cash moves through the finance
   ledger via the fund wallet (`internal/trading/wallet`); balances are ledger projections;
   every mutation carries an `Idempotency-Key`.
4. **Client funds are segregated** and never used for operating expenses.
5. **Venue API keys, when they exist, are trade-only with withdrawals disabled.** (Not yet
   present — see §8.)
6. **No guaranteed-return language** anywhere, member-facing or internal.
7. **Live trading is gated behind the §12 ladder AND legal sign-off.** Reaching "Live" on the
   ladder is *eligibility*, not execution.
8. **Module KYC is decoupled** from the app's Tier 0–3 (`internal/trading/kyc`); trading
   access is granted only by an `APPROVED` (or unexpired `BYPASSED`) Module-KYC record.
9. **A missing measurement never reads as a passing one.** Where the policy asks for a number that
   nothing in this build computes, the surface reports the gap instead of the zero: an unreadable fund
   is `FUND_STATE_UNAVAILABLE`, not an empty portfolio; a window the fund is too young to see is
   `covered:false`, not a clean `loss_kobo`; a breaker with no feed is a row in `breaker_coverage.unmeasured`
   / `Result.Unmeasured`, not a silent `circuit:false`. Adding an input may shrink those lists; a
   refactor may not turn a gap into a guarantee. Proven by `TestBreakerCoverageDoesNotVeto`,
   `TestCoverageSurvivesEveryEarlyReturn` and their loss-window siblings.

---

## 2. What is built vs. what is NOT

| Layer | State | Location |
|---|---|---|
| Module-KYC (access gate) + admin console | ✅ built, tested | `internal/trading/kyc`, admin `/admin/trading/kyc` |
| Unitized-NAV fund wallet (subscribe/redeem, HWM fees) | ✅ built, twice-audited | `internal/trading/wallet` |
| Deterministic quant core (risk, regime, signals, backtester, validation) | ✅ built, tested | `internal/trading/quant/*` |
| Committee consensus + LLM reasoner/narrator (schema-bounded) | ✅ built, tested | `internal/trading/quant/{committee,reasoner}` |
| End-to-end decision pipeline | ✅ built, tested | `internal/trading/quant/pipeline` |
| §12 promotion ladder (FSM + service + admin + member transparency) | ✅ built, live-DB verified | `internal/trading/ladder`, `internal/trading/promotion` |
| `POST /trading/evaluate` (records nothing, `executed:false`) | ✅ built | `internal/trading/promotion_handler.go` |
| Fund-integrity admin console — money windows + breaker census on screen | ✅ built, 34 spec cases (30 render + 4 on the wire); **no CI lane runs this package's tests** (§10) | admin `/admin/trading/fund` (`frontend-admin/app/admin/trading/fund/`) |
| Venue-adapter **contract** (interface + fail-closed envelope + reject-all no-op) | ✅ built, tested | `internal/trading/venue`, `docs/ops/AI_TRADING_VENUE_ADAPTER_SPEC.md` |
| **Venue adapter — paper implementation (fills, moves no money)** | ✅ built, tested — **nothing calls it** | `internal/trading/paper` — see §8 |
| **Decision → transmit bridge** (approved `pipeline.Result` → `venue.Order` → `Transmit`) | ✅ built, tested — **nothing calls it** | `internal/trading/exec` — see §8 |
| **Venue adapter — real implementation (order execution)** | ❌ **NOT built** | — see §8 |
| **Live market-data feed (validated, point-in-time)** | ❌ **NOT built** | — see §8 |
| **Inputs for four of the six circuit breakers** | ❌ **NOT available on the wire** | no fills ⇒ no loss streak / loss rate / slippage; no timestamped quote ⇒ no feed age. Surfaced as `breaker_coverage` (§6, §10), never as a silent zero. Realised slippage is now *measurable* — `internal/trading/paper` computes it from stored fills (§8) — and the projection reads the adapter actually wired (§8, commit 8) rather than a constant, but the only adapter any deployed path holds is the reject-all `NoopAdapter`, which answers nothing, so the on-wire array is still four long: now by derivation rather than by coincidence. |
| **Legal sign-off** | ❌ external | — see §7 |

**Consequence:** the earliest a real order could be placed is *after* §8 (venue adapter) is
built, reviewed, and itself promoted through this same ladder. Everything before that is
paper.

The same dependency shows up one level down in the safety story, and it is worth stating plainly:
`serverPolicy()` declares six circuit breakers, and the two missing components above are why only
two of them can currently fire on server-side data. A clean `circuit:false` therefore means "the
volatility and price-sanity guards saw nothing", not "six guards saw nothing". The code says which
one it means — see §6 and §10.

The `exec` + `paper` slice (2026-12-19) changes the *supply* side of that sentence, not the deployed
side. A paper adapter can now produce a third input — realised slippage, measured from fills it
stored — and the bridge can carry an approved decision to it. Nothing deployed calls either, so the
paragraph above still describes exactly what `/trading/evaluate` and the health row report. §8 keeps
both halves of that distinction, because "a breaker is reachable" and "a breaker is wired" are
different claims and this runbook has been wrong about that boundary before.

---

## 3. Roles & separation of duties (RBAC)

Seeded in migrations `20261029000200` (KYC) and `20261029000300` (promotion). No single
person can move a strategy toward capital.

| Role (slug) | Permissions | Can |
|---|---|---|
| `trading-kyc-reviewer` | `trading.kyc.review`, `trading.audit.read` | Approve/reject Module-KYC |
| `trading-compliance` | `trading.kyc.bypass.approve`, `trading.audit.read`, `trading.kyc.review` | Second-approve KYC bypass |
| `trading-risk` | `trading.promotion.halt`, `trading.promotion.risk`, `trading.promotion.read` | Provide Risk sign-off; halt/de-risk any strategy |
| `super-admin` / `system-admin` | all `trading.*` | Everything (break-glass) |

**Two-person rules (enforced in the DB, the service, and the pure FSM):**
- **KYC bypass:** maker (`trading.kyc.bypass`) ≠ checker (`trading.kyc.bypass.approve`).
- **Promotion:** the acting admin is the **checker** (`trading.promotion.approve`) and passes
  the **maker** id; they must differ. Enforced by `ladder.CanTransition` + a DB `CHECK`.
- **Canary → Live** additionally requires a **Risk sign-off** and a **legal sign-off** flag.

---

## 4. Feature flags & activation sequence

Two independent, default-OFF flags. Turn them on in order, never together as a first move.

| Flag | Env | Gates | Default |
|---|---|---|---|
| Paper fund | `FEATURE_TRADING_ENABLED` | Module-KYC + fund wallet routes | `false` |
| AI decision surface | `FEATURE_AI_TRADING_ENABLED` | `/trading/evaluate`, `/trading/promotions*`, `/trading/strategies` | `false` |

**Activation order:**
1. `FEATURE_TRADING_ENABLED=true` → members can KYC and hold the paper fund. Observe for a
   soak period. Watch ledger invariants (§10).
2. `FEATURE_AI_TRADING_ENABLED=true` → the decision pipeline + promotion ladder become
   reachable. **Still executes nothing** (`executed:false`). This is when Risk/Trading begin
   walking strategies up the ladder.
3. (Future) venue-execution flag — does not exist yet; introduced only with §8, default OFF,
   and itself gated on a strategy being at `canary`/`live` **and** the operator turning it on
   per-venue.

Rollback is always: set the flag `false` and redeploy — the routes go dark; no data is lost.

---

## 5. The §12 promotion ladder — operational procedure

```
NOT_PROMOTED → PAPER → SHADOW → CANARY → LIVE          (+ HALTED from any active stage)
```

Forward is one rung at a time through gates; **demotion / halt is always allowed**. A tripped
circuit blocks all promotion but never blocks halting. Admin surface:
`/admin/trading/promotions` (console) → backend `/api/v1/admin/trading/promotions/*`.

### Per-stage procedure

**Register** (`trading.promotion.propose`) — add the strategy id → enters `NOT_PROMOTED`.

**→ PAPER** — enter freely (no capital, no track record). The pipeline runs on paper data;
decisions are recorded/observed. **Exit criteria before proposing SHADOW:** the strategy has
a clean paper run and a *passing* validation verdict recorded via **Readiness**
(`trading.promotion.risk`): set `validation_passed=true`, `track_record_days ≥ 30`.

As of 2026-12-19 this rung has, for the first time, an adapter that can actually be run against:
`internal/trading/paper` fills what the `internal/trading/exec` bridge hands it and keeps a book that
`Reconcile` reads back in submission order. What it does **not** have is a caller — the promotion
service records a ladder stage, and no code drives a strategy's decisions through this adapter on a
schedule — so a "clean paper run" is still something an operator arranges by hand, not something the
build produces. Do not read the existence of a paper venue as a paper run having happened.

**→ SHADOW** (checker + maker) — gate: passing verdict + ≥ 30 track-record days. The strategy
runs alongside a benchmark; still no money. **Exit before CANARY:** verdict still passing,
`track_record_days ≥ 60`, no unresolved incidents.

**→ CANARY** (checker + maker, maker ≠ checker) — gate: passing verdict + ≥ 60 days +
two-person. Canary is a *tiny capped allocation* — **but execution is stubbed until §8**.
Treat Canary today as "cleared to be first when execution exists." **Exit before LIVE:**
verdict passing, `track_record_days ≥ 90`, Risk sign-off obtained, legal sign-off obtained.

**→ LIVE** (checker + maker + Risk + legal) — gate: passing verdict + ≥ 90 days + two-person +
`risk_signed_off=true` + `legal_signed_off=true`. Full-allocation eligibility. Still
risk/committee-gated on every trade.

**HALT / DE-RISK** (`trading.promotion.halt`) — any admin with the halt permission can drop a
strategy to a lower rung (with a reason) or straight to `HALTED` at any time. A breaker trip is
visible on the decision surface (`/trading/evaluate` → `circuit_tripped` + `circuit` codes) but
does **not** move the ladder by itself — record `circuit_tripped=true` via Readiness to block all
promotion (§9.2 explains why that stays human).
`HALTED` re-enters only at `PAPER` — a halted strategy must re-prove the whole ladder.

Every transition writes an immutable `trading_promotion_events` row (maker, checker, sign-off
flags, reason). Members see a **sanitized** maturity view (`GET /trading/strategies` →
mobile "How your fund is managed") — stage + eligibility only, never governance internals.

---

## 6. Pre-live gate checklist (must ALL be true before any real capital)

- [ ] Venue adapter built, security-reviewed, and itself promoted through this ladder (§8).
- [ ] Venue keys are **trade-only, withdrawals disabled**, stored per `SECRETS_MANAGEMENT.md`,
      rotation tested.
- [ ] Live, validated, point-in-time market-data feed in place (no look-ahead; stale/anomaly
      data trips the Safety breaker → `DATA_STALE` / `PRICE_ANOMALY`).
- [ ] Strategy at `LIVE` on the ladder with recorded Risk **and** legal sign-off.
- [ ] Segregated client-funds account reconciled; operating funds physically separate.
- [ ] Kill-switch drill rehearsed (§9) with a measured time-to-halt.
- [ ] Monitoring + alerting live (§10) and paging a real on-call rotation.
- [ ] Incident runbook (§11) reviewed by Risk + Eng on-call.
- [ ] Position/loss limits (`serverPolicy()` in `promotion_handler.go`) reviewed by Risk and
      set to conservative go-live values — **server-side only; never client-supplied.**
- [ ] Loss caps are **measured, not declared**: `MaxDailyLossKobo` / `MaxWeeklyLossKobo` /
      `MaxMonthlyLossKobo` are compared against the fund's own books. The loss is the balance
      recorded at or before each window's opening, plus member subscribe/redeem cash netted over the
      window, minus the live clearing balance (§10) — so member money moving in and out is never
      itself a loss. They are **rolling** (24h / 7d / 30d), not calendar, so
      midnight does not hand a losing fund a fresh allowance. Review the three numbers together with
      the sentinel's sweep density: a fund younger than the window it is judged on cannot see its own
      start, and the health row reports that as `covered:false` rather than as a clean window.
      Confirm `GET /admin/trading/fund/health` answers `loss_windows_available:true` before go-live —
      an unreadable fund state refuses every evaluation (`FUND_STATE_UNAVAILABLE`, 503) instead of
      approving against a zero.
- [ ] Every declared circuit breaker is **fed, not just configured**. `serverPolicy()` declares six;
      `GET /admin/trading/fund/health` → `breaker_coverage` splits them into `configured`, `measured`
      and `unmeasured`, each `unmeasured` row names its missing input in `why`, and a fourth block
      `wired` names the adapter the whole row was derived from plus two booleans — whether it answers
      the inputs question and whether it settles money. Measured on the
      wire 2026-12-19 that list is four long: `CONSECUTIVE_LOSSES`, `LOSS_RATE` and
      `ABNORMAL_SLIPPAGE` need venue fills that no deployed path produces — an adapter that fills now
      exists (`internal/trading/paper`, §8) but nothing calls it, and the adapter the deployed handler
      does hold (`NoopAdapter`) answers nothing, so the row reads `venue:"noop"
      reports_inputs:false settles:false` and still says four — and `DATA_STALE` needs the point-in-time market-data feed required earlier in this
      checklist. `POST /trading/evaluate` carries the same four codes as `breaker_unmeasured` on **every**
      response, approved included. The request cannot shorten the list today — it carries
      `strategy_id`, `asset`, `prices` and `liquidity_score_bps` and nothing else, so there is no age
      for a client to declare; keep it that way, because a caller-supplied timestamp is an off-switch
      for the `DATA_STALE` breaker. Do not sign off while the array is non-empty: an approval with
      asleep guards is the dangerous reading, and it is exactly what a bare `circuit:false` hides.
- [ ] Go/No-Go sheet (§13) signed by Head of Trading, Risk Officer, and Legal.

If any box is unchecked, the answer is **no-go**.

---

## 7. Legal & compliance sign-off (external gate)

Reaching `LIVE` on the ladder **records** a legal-sign-off flag, but the flag is an
attestation, not the work. Before it is set, Legal/Compliance must independently confirm:
the licensing/registration required to manage third-party funds in-jurisdiction; client
disclosures and risk warnings (no guaranteed returns); the segregation-of-funds arrangement;
data-retention and audit obligations; and the AML/KYC posture of the Module-KYC gate. This is
outside engineering and blocks go-live regardless of technical readiness.

---

## 8. Venue adapter — contract (built) + real implementation (still to build)

The one component that turns "Live eligibility" into execution. The **contract** now
exists in code and is tested — `internal/trading/venue` — but there is **no real venue
implementation**, so nothing can transmit. Full spec: `AI_TRADING_VENUE_ADAPTER_SPEC.md`.

**What exists (`internal/trading/venue`, 6 test functions — measured 2026-12-19 with the recipe in
`docs/qa/traceability-matrix.md`):**
- `Adapter` interface — `Name/Enabled/WithdrawalsDisabled/Killed/Kill/Submit/Cancel/Reconcile`.
- `Guard` — the pre-trade re-check run at the edge.
- `Transmit` — the **one** safe entry point. Fail-closed checks IN ORDER: order well-formed →
  `Enabled()` → `!Killed()` → `WithdrawalsDisabled()` → `Guard.PreTradeApprove` → `Submit`.
  Any failure returns a rejected `Fill` and transmits nothing. Trading code must never call
  `Adapter.Submit` directly — always go through `Transmit`.
- `NoopAdapter` — the ONLY adapter that ships: permanently disabled, rejects every order, so
  "executes nothing" is structural.

**What must still be built** — a real adapter, as a **new, separately-reviewed,
ladder-promoted** module satisfying the interface above. Non-negotiable properties (enforced
by `Transmit`, verified in the adapter's own review):
- **Trade-only credentials.** `WithdrawalsDisabled()` must verify the key's scopes at the
  venue, not merely report that the code never calls withdraw.
- **Idempotent `Submit`** on `ClientOrderID`; a retry never double-submits. Reconcile fills
  against the ledger via `Reconcile`.
- **Never sizes or decides** — receives an already-sized, already-approved `Order` from
  `pipeline.Evaluate` → `committee.Decide`; no access to raise a size or bypass a veto.
- **Pre-trade `Guard`** wired to live `risk.Screen` / `committee.Decide` against fresh state.
- **Per-venue kill switch** (`Kill()`/`Killed()`), independent of the ladder and flags.
- **Full audit; no secret in logs.**
- **Its own feature flag**, default OFF, and it must itself climb this ladder (paper → shadow
  → canary → live) before full allocation.

Until a real adapter exists, is reviewed, and is promoted, `NoopAdapter` remains the only one
wired, `executed:false` is the only correct response from `/trading/evaluate`, and no go-live
is possible.

**Measured 2026-12-19 at `c80e037ad`, not merely asserted:** the package had no importer outside
itself — **0 files** under `backend/` imported `spotlight/backend/internal/trading/venue`, and 0
references to any `venue.<Exported>` identifier existed outside the package, across 2,685 Go files.
Re-check with `grep -rln '"spotlight/backend/internal/trading/venue"' --include='*.go' backend`,
cross-checked by
`grep -rln '\bvenue\.[A-Z]' --include='*.go' backend/internal | grep -v '/trading/venue/'`.
**The `\b` is load-bearing, and two traps sit on it.** Without the anchor the same search answers
12 files on that tree, and every hit is `revenue.ID` or `s.revenue.RevenueAccountID` — the substring
`venue.` inside `revenue`, not a venue reference. `git grep -E` is worse in the opposite direction:
it does not support `\b` at all, so `git grep -lE '\brisk\.[A-Z]' c80e037ad -- backend/internal`
answers **0** for a pattern whose anchored equivalent — spell the boundary as a character class,
`git grep -lE '(^|[^A-Za-z0-9_])risk\.[A-Z]'` — answers 26 files. A control written with either
mistake reports a false negative as a finding, so the venue claim above was re-proved with the
package-path form (unambiguous) *and* the class form (0 files), with the risk pattern as the positive
control that the recipe can find something.

**That finding is closed one layer down, and commit 7 is why.** The bridge now exists:

- `internal/trading/exec/bridge.go` turns an approved `pipeline.Result` into a `venue.Order` —
  verbatim on size and stop, with the caller's `ClientOrderID` as the idempotency key — and hands it
  to `venue.Transmit`. It never sizes and never re-decides; a refusal by this layer is reported as
  `reason:"policy"` *before* the venue is consulted, so "the committee said no" and "the venue said
  no" stay separable.
- `internal/trading/paper` is an in-memory adapter for the §5 `PAPER` rung: it fills what it is
  handed, derives execution prices deterministically (no clock, no random), slips both sides
  adversely, refuses an order with no quote instead of inventing a print, stores exactly one fill
  per `ClientOrderID`, and answers `Settles() == false` so no caller can book a ledger leg from a
  simulation. Its `CircuitInputs()` is the first place in the build that reports realised slippage
  *measured from a stored fill* rather than echoed from a configuration value.

Measured on the commit-7 tree: 2,690 Go files under `backend/` (+5 — these files), `venue` now has
**5 importing files, 2 of them production** (`exec/bridge.go`, `paper/venue.go`), `exec` has
**0 importers at all**, and `paper` has **1 importer, which is a test file**
(`exec/wire_test.go`). So the claim narrows without disappearing: a code path from an approved
decision to a `Transmit` call exists and is exercised — that test runs a decision through the bridge
into a real fill and asserts the receipt still says the fill is not money — **but no deployed route
reaches it**. `handler.go` never calls `exec.Run`, so `/trading/evaluate` still answers
`executed:false`, and `internal/trading/circuit_coverage.go` still projected the hardcoded
`risk.SeriesOnly` rather than any adapter's book. The two next slices named there were: a caller, and
a coverage projection that reads an adapter. **The second one landed as commit 8, described below; the
first is still open** — so until a caller exists §6's four-entry `breaker_unmeasured` array is
unchanged on the wire, and `NoopAdapter` remains the only adapter any deployed path can reach.

**Commit 8: the coverage row reads an adapter instead of reciting a constant.** The defect was not the
answer — four gaps is correct today — it was that the answer was *copied*: `breakerUnmeasured` passed
`risk.SeriesOnly` into `risk.CircuitUnmeasured`, so the moment someone wired a filling adapter the row
would have kept reporting four asleep guards while the measurements sat in the object next to it. Now
`creditedInputs(adapter)` is the single authority for both surfaces (the gap list *and* the row that
explains it), and an adapter's numbers are credited only when it implements `CircuitInputs()` **and**
`Settles()` returns true; `risk.SeriesOnly` is unioned in afterwards as a floor, so a wired adapter can
only ever *add* coverage. A nil adapter renders as `venue:"none"`, distinguishable from the shipped
`venue:"noop"`; `handler.go` holds the reject-all `NoopAdapter` explicitly, and the live-DB suite asserts
that block on the deployed JSON rather than on a helper.

Measured on the commit-8 tree: 2,691 Go files under `backend/` (+1 — the new adapter-census spec file),
`venue` has **9 importing files, 4 of them production** (adding `internal/trading/circuit_coverage.go`
and `internal/trading/handler.go` to `exec/bridge.go` and `paper/venue.go`), `exec` still has
**0 importers**, and `paper` has **2 importers, both test files**. What the deployed answer changed to:
**nothing** — `/evaluate`'s `breaker_unmeasured` and the health row's `unmeasured` both still list
`DATA_STALE CONSECUTIVE_LOSSES LOSS_RATE ABNORMAL_SLIPPAGE`, because the adapter in the build answers
neither question. The row gained the `wired` block, which is additive JSON and is not yet rendered by the
admin console (commit 9). The behaviour is unchanged and the derivation is no longer a coincidence.

**This is not a real adapter and must not be reviewed as one.** A paper venue has no credentials to
scope-check, so its `WithdrawalsDisabled()` is a vacuous attestation of the same kind
`NoopAdapter` makes, and the rung cannot be passed: it can be promoted to `PAPER` and by
construction no further.

---

## 9. Kill switches & halt procedures

From fastest/narrowest to broadest:

1. **Per-strategy halt** — `POST /admin/trading/promotions/{id}/halt` (or the console "Halt"
   button), `trading.promotion.halt`. Drops the strategy to `HALTED`; it can no longer be
   evaluated. Reason mandatory, audited.
2. **Circuit breaker (automatic in the engine, manual in the ladder)** — stale data, price
   anomaly, abnormal loss rate/slippage, or vol spike trips `quant/risk` breakers, which force
   the risk `Screen` to veto and (once §8 exists) abort transmission. `/trading/evaluate`
   reports the answer as `circuit_tripped:true` plus `circuit:["VOL_SPIKE", …]` — codes only,
   never the thresholds, so a member can be told *that* the tape was stopped without being able
   to map the risk policy. **Halting the promotion ladder is still a human step:** set
   `circuit_tripped=true` via Readiness (admin-only, audited). That asymmetry is deliberate —
   `/evaluate` is callable by any Module-KYC member with market data they supply themselves, so
   deriving ladder state from it would let one caller freeze a strategy's promotions.
3. **Venue kill switch** (future, §8) — stops all transmission to a venue while leaving the
   rest of the platform up.
4. **Flag off** — `FEATURE_AI_TRADING_ENABLED=false` (decision surface dark) or
   `FEATURE_TRADING_ENABLED=false` (whole module dark). Redeploy. Nuclear option; use for a
   platform-wide incident.

**Target time-to-halt:** rehearse until a single strategy can be halted in < 60s and the
whole module flagged off in < 5 min.

---

## 10. Monitoring & observability

Watch continuously once `FEATURE_TRADING_ENABLED` is on:

- **Ledger invariants** — double-entry balanced; wallet balance == ledger projection; no
  negative units; NAV continuity. Alert on any drift (this is the money-safety tripwire).
- **Promotion events** — every `trading_promotion_events` insert; alert on any `→ live`, any
  `halt`, and any promotion where maker/checker look automated.
- **KYC bypass register** — every bypass; alert on volume spikes.
- **Circuit trips & vetoes** — rate of hard vetoes / circuit trips per strategy. The codes are
  on the wire (`/trading/evaluate` → `circuit: ["VOL_SPIKE", …]`), so this is countable, not a
  guess; the thresholds themselves are deliberately absent from every member-facing body.
- **Breaker coverage** — `breaker_coverage.unmeasured` on the health row, and the identical
  `breaker_unmeasured` array on each evaluation. Alert when it is non-empty (that is the honest
  baseline until a venue adapter exists) and when its **contents** change: the list growing means a
  wired input was lost, and the list shrinking to `[]` is a go-live signal rather than noise. Like
  the money windows, this surface exists so a zero is never read as a measurement.
  **One caveat on reading a shrink:** the health row no longer recites a constant — `creditedInputs`
  in `internal/trading/circuit_coverage.go` derives it from the adapter `handler.go` actually holds,
  and the row's `wired` block names that adapter and its two answers. So this array describes what a
  *deployed evaluation* can see, not what the codebase is capable of computing: the build ships
  `NoopAdapter`, which answers neither question, and an adapter's numbers are credited only when it
  both reports inputs and attests `Settles() == true`. A paper venue can already measure realised
  slippage (§8) and it closes nothing on this row, because its fills settle no money. So
  `ABNORMAL_SLIPPAGE` disappearing from this surface is proof a **settling** adapter was wired —
  never proof an adapter was merely written.
- **Decision pipeline** — `/trading/evaluate` outcomes distribution (approved vs. blocked and
  why, split by `circuit_tripped` so a market event never reads as a strategy regression, and by
  `money_blocked` so a fund that has spent its allowance never reads as a strategy regression
  either); a sudden shift is a signal.
- **Fund money windows** — `GET /admin/trading/fund/health` reports the three loss windows the
  gate enforces against: `loss_windows.{day,week,month}` with the measured figure, the baseline it
  was taken from and when, the flows netted out, and `covered`. `money_breaches` carries the same
  codes `/evaluate` returns (`["MAX_DAILY_LOSS", …]`) and `money_limits_kobo` the caps they are
  compared to, so the console and the gate cannot disagree about why the fund is not trading.
  **Read the flags, not the zero:** `loss_windows_available:false` means the number could not be
  computed at all (the same call is what `/evaluate` sizes against, so the gate fails closed and
  answers 503), and `covered:false` means the window fell back to the oldest mark the fund has
  because its history starts after the window opened. An alert written as
  `loss_windows.day.loss_kobo == 0 → inside the daily cap` is therefore wrong in both of those
  states: zero here can mean "no loss" or "we could not see far enough back", and the flags are
  what tell them apart. That distinction is the failure mode this whole surface exists to close.
  The screen now applies the same rule to its own rendering. `frontend-admin/app/admin/trading/fund`
  gives each money cell one of five states — `unreported` (the API build predates the surface),
  `unreadable` (the read failed: the card says NO VERDICT and prints no amount at all), `breached`,
  `unobserved`, `within` — so an operator can never mistake the empty `money_breaches` of a fund
  nobody could read for a compliant fund. The coverage card names a missing `wired` block as a
  deploy skew instead of defaulting it, keeps `venue:"none"` distinct from `venue:"noop"`, and
  credits the census only under the two-attestation rule above. `fund-health.test.tsx` holds 30
  cases for it, mutation-censused against the page: of 22 distinct mutants all 22 are killed, and
  the two that first survived are why the suite also calls `windowCell` directly — one printed
  ₦0.00 for a never-marked fund while a coincidental substring kept the render test green, the other
  sat on a branch no render path reaches. One point of honesty about the guarantee: **no CI lane
  runs this package's vitest.** `frontend-admin` is gated on `type-check` + `check:mock-flags` and a
  build, and only `frontend-web` has a test lane, so those 30 cases are local unless someone runs
  them — recorded here rather than inferred from a green check list.
  **The request itself is pinned by a second spec, `fund-wire.test.tsx` (4 cases, no service mock).**
  `fund-health.test.tsx` stubs `getFundHealth`, so it can never notice a wrong URL — and this package
  has the scar: `tradingAdminBase()` used to rebuild the host by hand, drop `/api`, and invert
  `admin/trading`, which 404'd every admin call once the routes went live. The wire spec renders the
  real page against the real service with a URL-aware `fetch` stub, so it asserts the call the console
  actually makes (`<origin>/api/admin-proxy/api/v1/admin/trading/fund/health`, `cache:'no-store'`),
  that a handler-shaped body survives into `cap-day`/`window-day`/`coverage-summary` rather than being
  narrowed away in the types, that an unset flag leaves the tab in fixture mode with **zero** network
  calls, and that a 403 body becomes the backend's own refusal with no rows of zeros behind it. Five
  mutants, five killed: the pre-fix base path reddens three of the four cases, a dropped `no-store`
  the first, a swallowed `!res.ok` the fourth, a serialiser that forgets the commit-5/8 keys the
  second, and a fail-open `resolveUseMock` the third. The stub is still a stub — this is the client
  half of the wire, not a browser against a running backend; `http_live_db_test.go` owns the server
  half, and (per the paragraph above) neither of these specs runs in CI.
- **Fees** — HWM performance-fee accruals reconcile to the ledger.

---

## 11. Incident response (abridged)

1. **Detect** — an alert fires (ledger drift, unexpected `→ live`, circuit storm, money-window
   breach, venue error).
2. **Contain** — halt the affected strategy (§9.1); if platform-wide, flag off (§9.4).
3. **Preserve** — do **not** delete or edit ledger entries or audit events; corrections are
   *reversing entries only*. Snapshot `trading_promotion_events` and relevant ledger refs.
4. **Diagnose** — with Risk + Eng on-call; use the audit trail and the pipeline's recorded
   reasoning (`Result.Evals`, committee `Deliberation`). For a refusal, read the two scope-level
   answers first — `Result.CircuitTrips` (the tape) and `Result.Blocked` (the fund's own money).
   Both describe the portfolio rather than a candidate, so they are reported even when nothing was
   screened; without them the only trace of either cause is the sentence "all candidates vetoed or
   sub-threshold", which names no limit and so teaches nobody what stopped the fund. For a decision
   that came back **clean**, read the third field with them: `Result.Unmeasured` names the breakers
   the policy declared but nothing fed, which is the difference between "the loss-streak breaker
   watched and saw nothing" and "there was no loss-streak breaker".
5. **Recover** — a halted strategy re-enters at `PAPER` and re-proves the ladder. Never
   re-promote around a gate.
6. **Post-mortem** — blameless; update this runbook and the server-side limits/thresholds if
   warranted.

---

## 12. Rollback

- **Route rollback:** set the relevant feature flag `false` + redeploy. Instant, lossless.
- **Strategy rollback:** halt or de-risk via the ladder (audited).
- **Data:** migrations are additive-only; there is nothing to "roll back" schema-wise. Never
  drop or mutate ledger/audit tables.

---

## 13. Go / No-Go sign-off sheet

| Gate | Owner | Signed | Date |
|---|---|---|---|
| Technical pre-live checklist (§6) complete | Eng on-call | ☐ | |
| Venue adapter built + security-reviewed + ladder-promoted (§8) | Eng + Security | ☐ | |
| Risk limits reviewed & set conservatively (`serverPolicy`) | Risk Officer | ☐ | |
| Strategy at LIVE with Risk sign-off | Risk Officer | ☐ | |
| Legal / compliance sign-off (§7) | Legal | ☐ | |
| Kill-switch drill passed (< 60s / < 5 min) | Eng + Risk | ☐ | |
| Final Go decision | Head of Trading | ☐ | |

**No box unchecked. Any single "no" is a no-go.**

---

## Appendix — reference

**Endpoints** (member `/api/v1/trading`, admin `/api/v1/admin/trading`):
- Member: `GET /kyc/status`, `POST /kyc/submit`, `GET /wallet`, `POST /wallet/subscribe`,
  `POST /wallet/redeem`, `POST /evaluate` *(flag2)*, `GET /strategies` *(flag2)*.
- Admin KYC: `GET /kyc/queue`, `GET /kyc/:id`, `POST /kyc/:id/{review,approve,reject,bypass}`,
  `GET /kyc/bypass-register`.
- Admin ladder *(flag2)*: `GET /promotions`, `GET /promotions/:id`,
  `POST /promotions/:id/{register,readiness,promote,demote,halt}`.

**RBAC slugs:** `trading.kyc.review`, `trading.kyc.bypass`, `trading.kyc.bypass.approve`,
`trading.audit.read`, `trading.promotion.{read,propose,approve,halt,risk}`.

**Migrations:** `20261029000000` ledger accounts · `…000100` wallet · `…000200` KYC ·
`…000300` promotions. All additive-only.

**Env:** `FEATURE_TRADING_ENABLED`, `FEATURE_AI_TRADING_ENABLED`, `TRADING_FEE_BPS`,
`TRADING_HURDLE_BPS`. (Venue-execution env introduced with §8.)

**Key tests to keep green:** `quant/committee` (veto absolute, malformed abstains),
`quant/risk` (veto/circuit), `quant/reasoner` (compromised LLM can't force a trade),
`ladder` (gate matrix), `promotion` live-DB (maker≠checker, Risk+legal for Live), `venue`
(fail-closed Transmit envelope, no-op never trades), and the finance ledger invariant suites.
