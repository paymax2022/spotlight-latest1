# Traceability Matrix

The coverage ledger for the whole suite. Rows are at **module granularity** (the per-module
files hold the individual ~1,900 case rows; reproducing them here would duplicate, not add).
Each row shows risk tier, whether it touches money, how many cases the module file defines,
whether it has a state machine, and its **automation status today** — the anchor for closing
gaps. Update the Status column as automated specs land.

- **Automation status:** `PARTIAL` = some behaviors have committed Go/Vitest tests (cited in the
  module file's §3); `TODO` = no automated tests in-package yet, all cases manual until specs
  from §7 land. (No *doc-derived* module is fully `AUTOMATED` end-to-end — the legacy money
  path lacks live-DB integration; see global gaps G5–G7 in `TEST_PLAN.md`.) **Exception:** the
  **AI-Trading (§16/§12)** cluster, built tests-first this session, uses two stronger statuses —
  `AUTOMATED` (pure deterministic, fully unit-tested) and `LIVE-DB` (unit + gated live-DB
  integration) — see its own section under Tier 0.
- **Case IDs** live in each `modules/<slug>.md`. Prefixes match the slug uppercased, except
  **marketplace → `MKT`** and **p2pmarket → `P2P`**.

## Totals

| Bucket | Files | Case IDs |
|---|---|---|
| Module files | 73 | ~1,738 |
| Cross-cutting + frontend | 12 | ~168 |
| **Total (doc-derived)** | **85** | **~1,906** |
| AI-Trading (§16/§12) — code-first packages | 13 | ~113 committed Go tests |

## Cross-cutting (apply to every relevant module)

| Doc | Focus | Tier | Key case families |
|---|---|---|---|
| `cross-cutting/authentication.md` | Bearer/Supabase, suspended/locked, session revoke | 0 | AUTH-UNIT/SEC/INT/E2E |
| `cross-cutting/rbac-and-permissions.md` | deny-by-default, scope isolation, critical-perm, last-super-admin | 0 | RBAC-AUTHZ/UNIT/SEC/INV/E2E |
| `cross-cutting/session-and-tokens.md` | session revoke, service-token 503, admin-key | 0 | SESS/SVC/ADMIN-SEC |
| `cross-cutting/money-invariants.md` | I1–I12 (kobo, double-entry, idempotency, reversal, split) | 0 | MONEY-INV |
| `cross-cutting/webhooks-and-providers.md` | HMAC verify, replay-idempotent, adapter contracts | 0 | WH-SEC/INT, PROV-CON |
| `cross-cutting/kyc-and-tiers.md` | tier fail-closed, KYC FSM | 0 | TIERS-UNIT/SEC, KYC-FSM/SEC |
| `cross-cutting/feature-flags-and-audit.md` | flag-off gating, audit-on-mutation | 0/1 | FLAG-SEC, AUDIT-INT |

## Frontend surfaces

| Doc | Prefix | Tier | Notes |
|---|---|---|---|
| `frontend/web-api-routes.md` | WEB | 0 | auth, paystack webhook routing, wallet/utility, 3 voting engines, proxies |
| `frontend/admin-dashboard.md` | ADM | 0 | RBAC grants, KYC/withdrawal review, maker-checker, refund/override, audit |
| `frontend/extranet.md` | EXT | 1 | Stays supplier: go-live gating, overbooking, payout accrual |
| `frontend/mobile-app.md` | MOB | 0 | e2e money journeys, exactly-once, logout, role apps |
| `frontend/trading-backend.md` | TRADE | 0 | server-side re-pricing, idempotent trade/withdraw, AML, JWKS auth, recon |

## Tier 0 — critical path (red = do not ship)

| Module | Prefix | Money | Cases | FSM | Automation status |
|---|---|---|---|---|---|
| ledger | LEDGER | yes | 24 | – | PARTIAL |
| escrow | ESCROW | yes | 18 | Y | PARTIAL |
| settlement | SETTLEMENT | yes | 17 | Y | PARTIAL |
| wallet | WALLET | yes | 15 | – | PARTIAL |
| transfers | TRANSFERS | yes | 22 | Y | PARTIAL |
| va | VA | yes | 12 | – | PARTIAL |
| cards (maplerad WaaS) | CARDS | yes | 21 | Y | PARTIAL |
| fxlegacy | FXLEGACY | yes | 15 | – | PARTIAL |
| fxorch | FXORCH | yes | 22 | Y | PARTIAL |
| crypto | CRYPTO | yes | 36 | Y | PARTIAL |
| invest | INVEST | yes | 36 | Y | PARTIAL |
| savings | SAVINGS | yes | 41 | Y | PARTIAL |
| spotlightwealth | SPOTLIGHTWEALTH | yes | 22 | Y | TODO |
| edupay | EDUPAY | yes | 24 | Y | PARTIAL |
| fees (subtree) | FEES | yes | 33 | Y | PARTIAL |
| restaurant | RESTAURANT | yes | 31 | Y | PARTIAL |
| transport | TRANSPORT | yes | 39 | Y | PARTIAL |
| stays | STAYS | yes | 36 | Y | TODO |
| insurance | INSURANCE | yes | 44 | Y | TODO |
| crowdfunding | CROWDFUNDING | yes | 68 | Y | PARTIAL |
| estate | ESTATE | yes | 35 | Y | PARTIAL |
| association | ASSOCIATION | yes | 24 | Y | PARTIAL |
| social (Social Pay) | SOCIAL | yes | 33 | Y | TODO |
| spray | SPRAY | yes | 18 | – | PARTIAL |
| top5events | TOP5EVENTS | yes | 15 | Y | PARTIAL |
| groups | GROUPS | yes | 17 | – | PARTIAL |
| telemedicine | TELEMEDICINE | yes | 24 | Y | PARTIAL |
| votebridge | VOTEBRIDGE | yes | 24 | – | PARTIAL |

## Tier 0 — AI Trading (§16 / §12) — code-first

Built **tests-first** this session (`backend/internal/trading/*`). Unlike the doc-derived rows
above, these are **code-first**: the committed Go tests *are* the spec (no separate
`modules/*.md` case files), so the "Go tests" column is the committed test-function count.
Two automation statuses apply here, both stronger than `PARTIAL`:
- **`AUTOMATED`** — pure, deterministic package fully covered by in-package unit tests; no I/O
  to integrate. This is where the money-critical decision logic lives.
- **`LIVE-DB`** — unit-tested **plus** a gated live-DB integration test (`DATABASE_URL`),
  exercising persistence + separation-of-duties end to end against Postgres.

**Nothing in this cluster can place a real order.** `/trading/evaluate` returns `executed:false`
because no deployed route calls the bridge: `internal/trading/exec` has **0 importers** and
`internal/trading/paper` has exactly **2, both test files** (`exec/wire_test.go` and
`circuit_coverage_adapter_test.go`, which drives a filled paper venue through the admin projection). Of the two
adapters now in the build — the reject-all `NoopAdapter` and the in-memory paper venue that actually
fills — only `NoopAdapter` is wired to anything a request can reach. Both flags default OFF
(`FEATURE_TRADING_ENABLED`, `FEATURE_AI_TRADING_ENABLED`).

| Module | Package | Money | Go tests | FSM | Automation status |
|---|---|---|---|---|---|
| Evaluate surface (body guard, trading window, circuit + money limits and their wires, adapter-sourced breaker coverage) | `trading` | decision | 30 | – | LIVE-DB |
| Module-KYC (access gate) | `trading/kyc` | access | 14 | Y | LIVE-DB |
| Fund wallet (unitized NAV, HWM fees, integrity scan + sentinel, loss windows) | `trading/wallet` | **yes** | 75 | – | LIVE-DB |
| Risk engine (size + hard veto, breaker coverage) | `trading/quant/risk` | decision | 25 | – | AUTOMATED |
| Regime detector | `trading/quant/regime` | decision | 5 | – | AUTOMATED |
| Signals (rule-based candidates) | `trading/quant/signals` | decision | 6 | – | AUTOMATED |
| Backtester (conservative costs) | `trading/quant/backtest` | decision | 6 | – | AUTOMATED |
| Validation harness (deflated Sharpe) | `trading/quant/validate` | decision | 6 | – | AUTOMATED |
| Committee consensus + schema boundary | `trading/quant/committee` | decision | 9 | – | AUTOMATED |
| LLM reasoners + explanation narrator | `trading/quant/reasoner` | decision | 7 | – | AUTOMATED |
| End-to-end decision pipeline (incl. breaker coverage) | `trading/quant/pipeline` | decision | 25 | – | AUTOMATED |
| §12 promotion ladder (pure FSM) | `trading/ladder` | gate | 9 | Y | AUTOMATED |
| §12 promotion service (maker-checker) | `trading/promotion` | gate | 1 | Y | LIVE-DB |
| Venue-adapter contract + envelope | `trading/venue` | exec-boundary | 6 | – | AUTOMATED |
| Decision → transmit bridge (verbatim size/stop, refusal attribution, `Settles`) | `trading/exec` | exec-boundary | 14 | – | AUTOMATED |
| Paper venue adapter (fills, no money, measured realised slippage) | `trading/paper` | **no** | 18 | – | AUTOMATED |

> **How to re-measure the "Go tests" column** (dated 2026-12-19, because a table like this rots on
> every merge; re-run in full for the money-windows slice, which moved `wallet` 67→75, `risk`
> 13→18 and `pipeline` 15→21 and left every other row in this cluster correct). The breaker-coverage
> slice, same day, moved `risk` 18→25 (seven axis-table tests), `pipeline` 21→25 (four wiring tests)
> and `trading` 16→19 (three admin/handler pins); all fourteen rows were re-counted with the recipe
> below and the other eleven came back unchanged. `risk` read 24 mid-slice and 25 at commit, and the
> reason is worth keeping: the mutation census's first pass let three mutants survive. Two were holes
> in assertions, closed by naming the exact four-code list on the flat series and by measuring a
> sub-threshold case; the third is unreachable, and the new `risk` function — the exhaustive
> trips-versus-gaps grid — is what proves it. Run this from
> `backend/` for any row's package:
>
> ```sh
> p=internal/trading/wallet
> find "$p" -maxdepth 1 -name '*_test.go' -exec grep -c '^func Test' {} + | awk -F: '{s+=$NF} END{print s+0}'
> ```
>
> The column had drifted badly before that was written — the wallet row read 27 with 67 functions on
> disk, since three test-heavy slices landed without anyone re-reading this table. A stale count is
> worse than no count: it reads as coverage.
> The reverse caveat holds too: the `trading` row stayed **16** even though the money-windows slice
> added +188/−2 lines to `http_live_db_test.go`, because those assertions extended two existing
> `TestLiveDB_*` functions rather than declaring new ones. So a flat count here does not mean an
> unchanged suite — read the function names (`grep '^func Test' internal/trading/*_test.go`) and the
> diffstat before concluding that.
>
> The `exec` + `paper` slice (2026-12-19) added the two rows above and moved nothing else: all
> fourteen pre-existing rows were re-counted with the same recipe and came back identical (19, 14,
> 75, 25, 5, 6, 6, 6, 9, 7, 25, 9, 1, 6). Whole-tree figures on that tree, from
> `go test -v ./internal/trading/... ./internal/handlers/ -count=1 -p 1` with the local stack up:
> **18 packages `ok`, exit 0, 460 top-level tests, 115 subtests, 0 failures.** The two new packages
> were cross-checked by the executed counts, not just the grep: `exec` 14 top-level / 11 subtests,
> `paper` 18 / 0 — a function-name grep and a run agree only when nothing is skipped, so both are
> printed.
>
> Mutation census for the new sites: **24 probes, 23 killed by assertions, 1 survivor, 0 hollow
> compiler-kills**, both source files restored byte-identically (sha256 `6fb0dcdd3b33f761` bridge,
> `55bd244d0fa4ef00` venue, re-proved after every mutant). The survivor is the defensive
> `ErrBadOrder` arm in `Run` — flipping its verdict to `ReasonVenue` changes no test outcome because
> the grid test proves the bridge cannot emit an order the envelope calls malformed. That is the
> same shape as commit 6's unreachable-axis survivor: a survival that *is* the finding.
>
> Two traps on the way there, both worth recording because each produced a plausible wrong number:
> (1) the first probe for that arm added `ErrKilled` to the same `case`, so it was reachable and
> died — a kill for the wrong reason still reads as a pass unless the mutant isolates one thing;
> (2) `git grep -E` does not implement `\b`, so `git grep -lE '\brisk\.[A-Z]'` answers **0** for a
> pattern the same tree matches 27 times, and dropping `\b` from the venue search answers 12 files
> that are all `revenue.ID`. Anchor-sensitive greps need a positive control run through the *same*
> binary that prints a non-zero count.

> The adapter-sourced coverage slice (2026-12-19, commit 8) moved exactly one row: `trading` **19→30**
> (eleven functions in `circuit_coverage_adapter_test.go`); every other row was re-counted with the same
> recipe and came back identical, and the whole-tree run agrees with the grep — **18 packages `ok`, exit
> 0, 471 top-level tests (460 + 11), 115 subtests, 0 failures, 0 skips, 0 data races, 0 panics, 0
> `warning:` lines**, with the one `gofmt` hit being `internal/handlers/auth_login_error_classes_test.go`,
> byte-identical to `origin/main` (sha256 prefix `5a13666173b66d68` both), i.e. pre-existing.
> Mutation census for the new derivation: **11 probes, 0 survivors** — but seven killed by assertions and
> four killed only by the compiler, which is not the same evidence. Each of those four orphaned a local
> (`sr`, `w`, `in`, `reports` → `declared and not used`), so the mutant died before a single test ran. Re-
> probed in non-degenerate form, keeping every local live so only a test can object: **4/4 killed by
> assertions** (C3b credits an adapter for *having* `Settles`, C6b drops the two booleans from `wired`,
> C7b makes the row and the function derive from different inputs, C9b publishes `reports_inputs` from the
> settlement attestation). All three touched files were restored byte-identically and re-hashed after every
> mutant (`198003d011cc7226` circuit_coverage, `6e3ed484b414d7dc` handler, `55bd244d0fa4ef00` paper/venue —
> the last unchanged since the commit-7 census, which is itself the cross-check that the census did not
> leak). A count of "killed" that mixes those two kinds overstates the suite: report the split.
>
> Second trap from the same slice: the paper-venue importer count moved **1→2** with no production caller
> appearing, because the new importer is a *test* file. So an importer claim has to name its layer or it
> reads as "someone wired it" — the production counts for `paper` are still zero, and that is the sentence
> §8 of the runbook is about.

> Key invariants proven here (keep green): `committee` veto-absolute + malformed-abstains;
> `reasoner` compromised-LLM-can't-force-a-trade; `risk` veto/circuit — now including that the
> VOL_SPIKE breaker sits strictly inside the band `regime` leaves tradeable (a threshold at or above
> `CrisisVolRatioBps` is unreachable text) and that its codes reach the member wire while its
> thresholds never do; `ladder` gate matrix;
> `promotion` maker≠checker + Risk+legal-for-Live (live-DB); `venue` fail-closed Transmit +
> no-op-never-trades. The fund's own money windows are the newest invariant in this cluster: a
> realised loss the fund can measure must **name the window it breached** (`MAX_DAILY_LOSS` alone
> when only the day cap is over), member deposits and withdrawals must never read as a loss, a
> window with no observation at its opening must say `covered:false` rather than print a confident
> zero, and an unreadable fund state must refuse the evaluation instead of approving it — the veto
> (`risk.CheckLimits`), the scope report (`pipeline.Result.Blocked`) and the admin row all project
> the same `risk.LossWindowBreaches` call, which is what stops them drifting apart.
> Breaker coverage extends that rule from the fund's money to the guards themselves: the breakers a
> policy declares but nothing feeds must be **named** on both surfaces — `Result.Unmeasured` on the
> decision wire, `breaker_coverage` on the console — and the two answers must be identical because
> they project one `circuitAxes` walk in `quant/risk/circuit_coverage.go`, which `EvalCircuitBreakers`
> was moved onto so trips, gaps and the declared list are the same loop rather than three lists. The
> rule that makes adding the mask safe: a non-zero input always counts as measured, so coverage can
> only ever reveal a gap and never hide a trip. `TestBreakerCoverageDoesNotVeto` keeps the report a
> report; `TestAdminBreakerCoverageAgreesWithTheDeployedEvaluation` fails the day the console and a
> live evaluation disagree. The console half of that disagreement is now impossible by construction
> rather than by convention: `breakerUnmeasured` and `breakerCoverageRow` take the adapter as an
> argument and call one `creditedInputs`, and `TestCoverageRowAndFunctionAgreeForEveryAdapter` walks
> seven adapter shapes asserting the two surfaces say the same codes **and** that a gap moved only when
> the adapter both reported inputs and attested settlement — the iff, not either half alone. The
> adapter-layer counterpart to the non-zero rule above is the credit rule: `risk.SeriesOnly` is unioned
> in *after* the adapter's report, so a wired adapter can only add coverage, and an adapter that cannot
> answer is reported (`wired: {venue, settles, reports_inputs}`) rather than guessed away.
> Counts above are top-level `func Test` declarations; the suite that actually ran at 2026-12-19
> 20:11Z was **428 top-level tests + 104 subtests, 0 failures, 0 skips, 16 packages `ok`** under
> `go test -v ./internal/trading/... ./internal/handlers/ -count=1 -p 1` against the local stack.
> Admin console, mobile transparency, and the go-live runbook +
> venue-adapter spec are tracked in the frontend/docs rows and `docs/ops/AI_TRADING_*`.

## Tier 1 — user-money-adjacent / sensitive

| Module | Prefix | Money | Cases | FSM | Automation status |
|---|---|---|---|---|---|
| academycommerce | ACADEMYCOMMERCE | yes | 27 | Y | PARTIAL |
| academyrewards | ACADEMYREWARDS | yes | 19 | – | PARTIAL |
| academyplatform | ACADEMYPLATFORM | no | 15 | – | TODO |
| schools | SCHOOLS | yes | 18 | Y | PARTIAL |
| tutor | TUTOR | yes | 16 | Y | PARTIAL |
| business (CAC) | BUSINESS | yes | 29 | Y | TODO |
| commission | COMMISSION | yes | 22 | – | TODO |
| disputes | DISPUTES | no | 14 | Y | PARTIAL |
| ratings | RATINGS | no | 13 | – | PARTIAL |
| referral | REFERRAL | yes | 42 | Y | PARTIAL |
| referralsfin | REFERRALSFIN | yes | 22 | Y | PARTIAL |
| fractionalre | FRACTIONALRE | yes | 34 | Y | PARTIAL |
| marketplace | MKT | yes | 34 | Y | PARTIAL |
| p2pmarket | P2P | yes | 17 | Y | TODO |
| placement | PLACEMENT | yes | 36 | Y | PARTIAL |
| loyalty | LOYALTY | no | 20 | – | PARTIAL |
| creators | CREATORS | yes | 12 | – | TODO |
| doctor | DOCTOR | yes | 17 | Y | PARTIAL |
| health | HEALTH | partial | 18 | Y | PARTIAL |
| nutrition | NUTRITION | no | 20 | Y | PARTIAL |
| property | PROPERTY | no | 17 | – | TODO |
| realtor | REALTOR | no | 24 | – | TODO |
| aicare | AICARE | no | 19 | Y | PARTIAL |
| contest (brownfield) | CONTEST | no | 32 | Y | PARTIAL |

## Tier 2 — content / non-money

| Module | Prefix | Money | Cases | FSM | Automation status |
|---|---|---|---|---|---|
| connect | CONNECT | partial | 18 | Y | PARTIAL |
| arena | ARENA | yes | 52 | Y | PARTIAL |
| academyidentity | ACADEMYIDENTITY | no | 16 | Y | PARTIAL |
| curriculum | CURRICULUM | no | 13 | Y | PARTIAL |
| content | CONTENT | no | 23 | Y | PARTIAL |
| progression | PROGRESSION | no | 15 | Y | PARTIAL |
| assessment | ASSESSMENT | no | 13 | – | TODO |
| exam | EXAM | no | 19 | Y | PARTIAL |
| credentials (academy) | CREDENTIALS | no | 15 | Y | PARTIAL |
| academylive | ACADEMYLIVE | no | 17 | Y | PARTIAL |
| parent | PARENT | no | 15 | Y | PARTIAL |
| trade | TRADE | no | 17 | Y | PARTIAL |
| learn | LEARN | no | 23 | – | PARTIAL |
| maps | MAPS | no | 29 | – | PARTIAL |
| cashtag | CASHTAG | no | 19 | – | TODO |
| onboarding | ONBOARDING | no | 42 | Y | TODO |
| notifications | NOTIFICATIONS | no | 26 | Y | PARTIAL |
| credential (primitive) | CREDENTIAL | no | 17 | Y | TODO |
| points | POINTS | no | 16 | – | TODO |
| investai | INVESTAI | no | 16 | – | TODO |
| pharmacy | PHARMACY | no | 14 | – | PARTIAL |

## How to drive this to green

1. Execute all **P0** cases in Tier-0 module files + the cross-cutting suites on staging.
2. For `TODO` modules, land the specs listed in each file's §7 — priority order:
   `commission`, `creators`, `spotlightwealth` (nil audit sink), `stays`/`insurance`
   (settlement integration), `p2pmarket`, `business`.
3. Close global gaps **G1–G10** (`TEST_PLAN.md` §13): add `test:regression`, extend
   `contract:check`, add money-path live-DB integration + concurrency, add auth/RBAC e2e.
4. Flip Status → `PARTIAL`/`AUTOMATED` as specs land; keep this matrix current.

## Findings surfaced during authoring (real, code-grounded — route to engineering)

These emerged while grounding cases in code. They are **potential defects**, captured as
security/regression cases in the relevant module files — not fixed here (docs-only deliverable).

| Area | Finding | Where captured |
|---|---|---|
| crowdfunding | `/api/crowdfunding/admin` (payouts, refunds, KYC, freeze) gated by `requireUserID()` only — no RBAC | CROWDFUNDING-SEC-003 |
| wallet / disputes | Admin routes mounted with `requireUserID()` only, no `RequirePermission` | WALLET-AUTHZ-003, DISPUTES-AUTHZ-003 |
| contest (STEM) | Public `/api/v1/<feature>` generation allows unauthenticated high-impact mutations; no feature flag | CONTEST-SEC-001/003 |
| spotlightwealth / savings / learn | Wired with **nil audit sink** — money/privileged mutations emit no audit event | *-SEC-002 / LEARN-SEC-004 |
| crypto | No KYC/tier gate; address "screening" is a length check; client-supplied `fee_kobo` | CRYPTO-SEC-* |
| invest | `FEATURE_INVEST_PIN_DEV_BYPASS` accepts any PIN when on — must be off in prod | INVEST-SEC-002 |
| restaurant | `PlaceOrder` has no KYC/tier gate and order-row not deduped on Idempotency-Key | RESTAURANT-SEC-003 |
| referral / arena / crypto | `Idempotency-Key` presence-checked but **not** length-enforced (≥8, I10) | respective SEC cases |
| notifications | `in_app` channel maps to a push task (no in-app consumer); tasks have no dedupe id → possible double-send | NOTIFICATIONS-INV-001 |
| maps | rate limiter **fails open** on Redis error; metrics/usage guarded only in-handler | MAPS-SEC-* |

> Recommend spinning each confirmed item into its own engineering task; several are Tier-0
> authorization gaps.
