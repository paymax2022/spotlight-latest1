# Shared-rides pooling — verification ledger

**Status:** living record — written 2026-12-21 by WP-G, while WP-A…F are still landing ·
**Owner:** Architecture/Docs (WP-G) ·
**Scope:** what was **executed** against this repo/database for the pooling +
commission-hold feature (`docs/superpowers/specs/2026-12-21-ride-sharing-pooling-design.md`),
versus what is only **asserted** in prose.

This file exists because a design doc that cites `file:line` and a checksum is only as
good as the person who re-ran them. Every row in §1 has a command and that command's
output. §2 lists design claims WP-G checked by **reading code only** — those are real
citations, not executed proofs. §3 lists what nobody has run. §4 is the table the
implementing packages fill in with their own output; it is deliberately empty.

Reading rule: a claim in `docs/adr/ADR-PR1303-ride-pooling-commission-hold.md` or
`docs/devops/ride-pooling-runbook.md` is backed by this file, or it is labelled
unverified there. Nothing in this feature is described as tested unless it appears in §1.

---

## 1. Executed — commands and their output

All commands run from `/Users/paymax/Documents/spotlight/main/.worktrees/ride-sharing-pooling`
on 2026-12-21 unless a row says otherwise.

| # | Claim | Command | Output (verbatim, truncated where marked) | Verdict |
|---|---|---|---|---|
| E1 | Migration versions are unique, so `20273000000000/01` can be applied at all | `bash scripts/ci/check-migration-versions.sh` | `migration version guard passed — 774 migrations, all versions unique.` RC=0 | **executed, holds** |
| E2 | Prod flag declarations are in parity across planes before any pooling flag is added | `bash scripts/ci/check-prod-flag-parity.sh` | `prod-flag-parity ✓ — 48 flags declared (38 on, 10 off)` RC=0 | **executed, holds** — note this is the *baseline*; it must be re-run after WP-B/C declare the three pooling flags |
| E3 | The umbrella contract parses and passes the **real** Redocly CI gate | `npx --yes @redocly/cli@1.34.24 lint contracts/openapi.yaml` | `Woohoo! Your API description is valid. 🎉 You have 1593 warnings.` RC=0 — `/tmp/ride/redocly-umbrella2.log` | **executed, holds** |
| E4 | …and it did **not** pass on the first attempt, so E3 is not a rubber stamp | same command, earlier run | `❌ Validation failed with 1 error and 1594 warnings.` RC=1, rule `no-identical-paths` (`/tmp/ride/redocly-umbrella.log`) | **executed** — the collision was `/mobility/pool-invites/{token}` GET vs `/mobility/pool-invites/{inviteId}` DELETE; invite revocation is nested under the pool in both files now |
| E5 | The transport fragment is structurally sound, since Redocly **cannot** fail on it | `python3 /tmp/ride/wpG-struct-audit.py contracts/transport.openapi.yaml contracts/openapi.yaml` | fragment: 208 paths / 30 schemas / 3 component params / 251 `$ref` occurrences (28 unique) / **0 unresolved**; umbrella: 737 paths / 340 schemas / 1 component param / 1073 refs (317 unique) / **0 unresolved** — `/tmp/ride/wpG-struct-audit.log` | **executed, holds** |
| E6 | The 20 pooling operations are mirrored in both contract files | same script as E5 (it prints every path containing `pool`, plus the two `*-sharing` paths, with verbs) | fragment: 18 `pool`-named paths + `/driver/trips/{id}/accept-sharing` + `…/decline-sharing` = 20; umbrella carries the same 20 (`contracts/openapi.yaml:20360`, `:20385` for the sharing pair) **and** two unrelated pre-existing social paths — `/api/finance/social/pools/{id}/balance`, `/api/social/admin/pools/{id}` | **executed, holds** — with the caveat in §2 C9 |
| E7 | The fragment owns the payload shapes; the umbrella owns only the surface | same script as E5, `Pool* schemas declared` line | fragment declares 10: `Pool`, `PoolCloseReason`, `PoolEligibility`, `PoolErrorCode`, `PoolInvite`, `PoolParticipant`, `PoolPlace`, `PoolQuote`, `PoolState`, `PoolingError`. Umbrella declares **0** | **executed** — consequence: an umbrella-only reader sees paths and status codes but no schema |
| E8 | The 1,000-case sweep fixture is self-consistent and reproduces the quoted checksum | `node /tmp/ride/gen-sweep.mjs` | `SELF-CHECK OK checksum=1488749885 ok=1000 err=0 empty=0 cases=1000` (`/tmp/ride/sweep-gen.log:1`); generator's own suite `# tests 23 # pass 23 # fail 0` | **executed, holds** |
| E9 | …so the fixture in the repo really carries those numbers | `python3 -c` read of `contracts/fixtures/ride-pooling-sweep.json` and `…-golden.json` | sweep `meta`: `seed 20261221, iterations 1000, ok 1000, errorCases 0, noValidLeg 0, checksum 1488749885`; golden `sweep`: `counted 1000, shareInvariantViolations 0, grossInvariantViolations 0, maxNetDelta 0, checksum 1488749885` | **executed, holds** |
| E10 | The DDL applies cleanly on a real Postgres 17.6 + PostGIS and every CHECK fires with the **named** constraint | `cat /tmp/ride/wpG-combined.sql \| docker exec -i supabase_db_spotlight psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -` | includes `NOTICE: ok N0 rejected by constraint trips_fare_kobo_check` — i.e. `INSERT INTO trips(fare_kobo) VALUES (140000)` is refused by the **released** CHECK, which is D-2's whole premise | **executed, holds** |
| E11 | 2,000 seeded OPEN pools make `trip_pools_open_geog_ix` load-bearing, and a CONFIRMED pool inside the radius never appears in the feed | same psql run as E10 (`/tmp/ride/wpG-combined.sql` = the repo migration + the probes from `/tmp/ride/geo-proof.sql`) | `census: pools=2000 open=1999`; **PLAN A** (`state='OPEN'` + `ST_DWithin(...,5000)`) → `Bitmap Heap Scan on trip_pools` / `Recheck Cond: (state = 'OPEN')` / **`Bitmap Index Scan on trip_pools_open_geog_ix`** / `Index Cond: (geog && _st_expand(..., 5000))`; **PLAN B** (identical query, no `state` predicate) → **`Seq Scan on trip_pools`**; `NOTICE: ok G1/G3 OPEN inside radius=82, feed rows=20, non-OPEN rows in feed=0`; then `tables_now=0`, `trips_rows_now=0` | **executed, holds** — design §3.1/§6 are correct, including that the LIMIT-20 feed excluded the one non-OPEN pool. The radius count is 82 here versus the 85 recorded in design §3.1: both runs seed 2,000 pools from a fixed generator but the run is not byte-identical, and neither number is the point — index-used vs seq-scan is |
| E12 | No client role can read the pin-bearing table, and RLS is on | `cat /tmp/ride/wpG-grants.sql \| docker exec -i supabase_db_spotlight psql -U postgres -d postgres -tA -F'\|' -f -` | `client_acl_rows=0`, `col_priv_client=0`, `service_acl_rows=24` (kinds `DELETE,INSERT,MAINTAIN,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE`), `rls … on=true` for all three tables, exactly one `*_service` policy per table with `roles={service_role}` | **executed, holds** — ADR-PR858 posture met by the DDL |
| E13 | The RBAC seed is idempotent and its fail-closed guard is live | `/tmp/ride/rbac-proof.sh` (coordinator-run, same container) | `ok R2 …`, `R3 super-admin=2`, `INSERT 0 0 (×5 on the second apply)`, `ok R4 re-applied: still 2 permissions / 6 grants`, `ROLLBACK`, `R5 post-rollback pooling permissions=0`, `psql rc=0` — `/tmp/ride/coordinator-evidence.md` §2 | **executed by the coordinator**, adopted here rather than re-run |
| E14 | The pooling migration pair applies **in order** and the RBAC asserts pass on a fresh schema | `bash /tmp/ride/schema-proof.sh` (apply both files in one tx, census, rollback) | coordinator §2 census plus my E10–E12 chain; the RBAC file's own `DO` blocks raised no exception, and a deliberately broken grant made it abort | **executed** |
| E15 | The three pooling tables are in the shared local dev database right now | `psql -c "select count(*) …"` against `supabase_db_spotlight` | `tables=3`, `rows pools=0`, `client_acl_rows=0`, `rls trip_pools=true / trip_pool_participants=true / trip_pool_invites=true` | **executed** — supersedes `coordinator-evidence.md` §7 line "The pooling migration has **not** been applied to any database", which was true at 11:48 and is not true now |
| E16 | …but the run that created them did **not** book the versions | `psql -c "select count(*) from supabase_migrations.schema_migrations"` / `… where version like '202730%'` / top-6 by version | `762` rows booked; `0` rows for `202730%`; highest booked = `20272800000000` (then `202727…`), so **`20272900000000_trading_fund_health.sql` and both `202730*` files are unbooked while `202730*`'s objects exist** | **executed — a real operator hazard.** The DDL is idempotent (`CREATE TABLE IF NOT EXISTS`, `ON CONFLICT DO NOTHING`), so `supabase db push` re-applying it is harmless, but "tables exist" is not evidence of "migration applied". §1 of the runbook turns this into a check |
| E17 | `202729/202730` are not applied to any **remote** database | `coordinator-evidence.md` §7 + the staging Supabase incident | staging project `wnicsubiznmishkmunsv` is down (open incident); `202727/28/29` applied to no remote | **asserted by the coordinator, not re-checked by WP-G** — I have no staging credentials path that works while that incident is open, so the runbook's recovery sections stay unverified |
| E18 | The transport suite's serialisation requirement | `design §D-12` line 136; `backend/Makefile` / package test files | `-p 1` for `./internal/transport/` because live-DB specs share containers | **executed as a read**, not as a test run — no live-DB pooling test has run |
| E19 | Go compiles and vets with the pooling artifacts present | `cd backend && GOPROXY=off go build ./... && GOPROXY=off go vet ./...` | run by the coordinator (`coordinator-evidence.md` §3 area); **WP-G did not re-run it** | **not executed by WP-G** — do not cite this row as a green build |

## 2. Asserted by reading, not executed

These are citations WP-G opened and confirmed line-by-line. They support the ADR's
reasoning. None of them is a test.

| # | Design claim | What the code actually says | Status |
|---|---|---|---|
| C1 | §1 line 19: the BFF catch-all rewrites `/api/v1/mobility/*` → `/api/finance/mobility/*`, gated only on `featureFlags.transport()`, no per-route allowlist | `frontend-web/app/api/v1/mobility/[...path]/route.ts:10` `if (!featureFlags.transport()) return errorResponse('Transport is not available.', 503);` and `:14` `proxyToGoBackend(request, \`/api/finance/mobility/\${sub}\`)`; the driver twin is `app/api/v1/driver/[...path]/route.ts:10,14`. `src/lib/feature-flags.ts:224` maps `transport` to `envFlag('FEATURE_TRANSPORT_ENABLED')`. The **file named in the design is the wrong one**: `app/api/v1/[...path]/route.ts:28-31` is a generic forwarder with no flag gate and no rewrite | **behaviour confirmed, citation wrong** → drift item D14 |
| C2 | §1 line 20: routes mount under `FeatureTransportEnabled` | `backend/internal/app/finance_routes.go:2400` opens the block that contains `mob := finance.Group("/mobility")` at `:2547`, `mob.POST("/rides/request", …)` at `:2560`, the admin transport group at `:2640-2666`, and the reconciler at `:2872-2876`; the block closes at `:2877` | **confirmed** |
| C3 | D-3: "~30 readers switch on those columns" | `grep` over `backend/internal/transport/*.go` for switches on `trips.status`/`phase`: 25 switching lines across 11 files including tests, 18 excluding tests | **directionally right, number overstated** → drift item D9 |
| C4 | D-13: "four live sites sweep `reference LIKE 'trip:'||…||'%'`" | six: `backend/internal/transport/service.go:509`, `mobility_service.go:367`, `:374`, `:457`, `service.go:699-708` (`stuckTripSelect`), `dispatch.go:359-363` (driver-earnings join) | **undercounted, conclusion strengthened** → drift item D4 |
| C5 | D-15: `ComputeLegs` fixed-leg arithmetic | `backend/internal/finance/settlement/service.go:745` signature, `:757` `base := totalKobo - s.TipKobo - s.ServiceFeeKobo - s.ProviderFeeKobo`, `:760` `platformKobo := int64(float64(gross)*s.PlatformPct) + s.ServiceFeeKobo`, `:765-767` rider leg gated on `s.RiderID != nil`, `:768` provider as remainder, `:815-821` `Validate` requiring the percentages to total 1.0 ± 1e-6 | **confirmed** |
| C6 | D-15 hazard 1: a skipped rider leg still flips the row to settled | `settlement/service.go:490-495` the conditional `postPairTx(... escrowAcc.ID, riderWallet.ID, legs.RiderKobo, ref+":rider", idem+":rider")` is inside `if riderWallet != nil && legs.RiderKobo > 0`, and `:497-498` sets `status='settled'` with no dependency on that branch | **confirmed, and it is silent** |
| C7 | D-16: cash settlement creates an unsecured debt | `backend/internal/transport/service.go:1143-1180` `settleCashTrip`, `:1171` `ref := "trip:" + t.ID + ":cash_fee"`, `:1173-1176` comment "Deliberately plain Debit (not DebitGated)", `:1177` `s.ledger.Debit(...)`; pre-check `driverCanCoverCashFee` at `:1083` reads `s.ledger.GetBalance` at `:1098` with no lock | **confirmed** |
| C8 | §5.1: `Refund` cannot express one participant's share | `settlement/service.go:532` `func (s *Service) Refund(ctx context.Context, settlementID, reason string) error` — no amount parameter | **confirmed** |
| C9 | D-17: `vehicles.capacity` is client-declared and never verified | `backend/internal/transport/onboarding.go:75-78` `capacity := req.Capacity; if capacity <= 0 { capacity = 4 }` → `:94-98` INSERT; released CHECK `capacity BETWEEN 1 AND 60` at `supabase/migrations/20260623000000_transport_mobility.sql:81`; the only transport readers are display: `admin.go:196-215`. `SetVehicleStatus` (`admin.go:223-242`, UPDATE at `:230-236`) does **not** write `capacity` | **confirmed, with one design citation false** → drift item D2 |
| C10 | D-18: fan-out is a call-site change, not a signature change | `backend/internal/transport/ws_tracking.go:154-158` and `:174-178` build `recipients := []string{rider}` then append the driver; `:183-193 fanout(ctx, recipients []string, msg)` publishes `{recipients, message}` over Redis; `dispatch.go:70 OpenRequests` is the poll the mobile app uses (`mobile-app/reactnative/src/features/mobility/hooks/useMobility.ts:215-223`, `refetchInterval: 5_000`) | **confirmed** |
| C11 | D-12/§6: the promised single transaction is not achievable as written | `settlement/service.go:355-356` — `Settle` takes its own `SELECT … FROM settlements WHERE id=$1 FOR UPDATE` and then calls `s.db.Begin(ctx)`; `mobility_service.go:166` runs `s.escrowCheckout` **before** `:197 s.db.Begin`. So a caller cannot hold `Settle` inside the seat-admission transaction | **confirmed — the design's §6 sentence over-promises** → drift item D7 |
| C12 | §1 line 29 / D-8: the ADR-PR858 test is where the table name must be added | `backend/internal/transport/pin_tables_postgrest_lockdown_live_db_test.go:42 var pinTables = []pinTable{` with exactly four entries (`parcels:44`, `towing_jobs:59`, `trips:70`, `business_deliveries:83`) — `trip_pool_participants` is **not** among them | **confirmed — the grant test does not yet cover the new table** → drift item D11 |
| C13 | §5.1: the ledger projection is the only authoritative balance | `backend/internal/finance/ledger/repository.go:127-131` `balanceProjectionSQL` = `SUM(CASE WHEN type IN ('CREDIT','REVERSAL_DEBIT') THEN amount_kobo ELSE -amount_kobo END)`; `:240 DebitWithBalanceCheck(ctx, walletLockKey, j, amountKobo, guard)` | **confirmed** |
| C14 | §5.1: there is an in-repo precedent for "money parked, not earned" | `backend/internal/finance/ledger/service.go:454-458 AccountInsurancePremiumHold AccountType = "insurance_premium_hold"` with its doc comment; the enum ends at `:459`. `AccountCommissionHold` **does not exist anywhere in `backend/`** (Grep for `commission_hold|AccountCommissionHold` → no matches) | **precedent confirmed; the new account is still unimplemented** |
| C15 | §7: flag-reading discipline differs per plane | `backend/internal/config/config.go:375` `FeatureTransportEnabled bool` fed by `:1177 getEnvBool("FEATURE_TRANSPORT_ENABLED", false)`, while the ops kill switch is a raw comparison — `.github/workflows/prod-module-flags.yml:15-20` states that `"1"`/`"yes"`/`"True"` leave a module **disabled**; only `"true"` enables | **confirmed** |
| C16 | §7: "per-service contract guard from PR #1274" | no such guard exists in this repo. The two real gates are `scripts/ci/check-prod-flag-parity.sh` (targets `frontend-web/config/production-module-flags.env` + `frontend-web/src/lib/feature-flags.ts`, lines `:19-20`) and `backend/internal/modules/envflag_contract_test.go:1-11` (AUD-OPS-001: every `platform_modules.env_flag` must name a flag the backend actually reads; six rows already drift) | **citation unsupported** → drift item D8 |
| C17 | ADR naming is machine-enforced | `.github/workflows/adr-guard.yml:91` requires `^ADR-PR[0-9]+-`, `:111` rejects a placeholder/number mismatch, `:119-127` allows a concrete number, `:130` errors `Unrecognised ADR filename`. `.github/workflows/adr-assign.yml:1-35` assigns the number at merge | **confirmed, and closed on 2026-12-21: renamed to `ADR-PR1303-…` with all four references** → drift item D12 |
| C18 | The fragment's error vocabulary is the API's error vocabulary | `contracts/transport.openapi.yaml:343-364 PoolErrorCode` = POOL_NOT_FOUND, POOL_NOT_AUTHORIZED, POOL_FULL, POOL_STALE_VERSION, POOL_STATE_CONFLICT, POOL_EXPIRED, POOL_ROUTE_INFEASIBLE, POOL_PAYMENT_METHOD_UNSUPPORTED, POOL_CONSENT_REQUIRED, POOL_ELIGIBILITY_UNKNOWN, POOL_INVITE_INVALID; PIN refusals reuse the live `PIN_MISMATCH`/`PIN_LOCKED` (`:361-362`) | **confirmed** — and `422 ROUTE_MISMATCH` / `402 INSUFFICIENT_FUNDS` from design §4 appear in **neither** file → drift item D6 |

## 3. Not verified — nobody ran this

1. **Any live-DB pooling test.** `backend/internal/transport/pooling/` does not exist;
   no Go file in the repo mentions `trip_pools`; the only `FEATURE_RIDE_POOLING*`
   occurrences are inside `contracts/transport.openapi.yaml` (`:61`, `:458`, `:2825`,
   `:2877`). T01–T10, T07w, T09b and the grant row of design §8's table are unwritten or unrun.
2. **Any shadow-mode measurement.** Nothing emits or compares an eligibility decision, so
   design §9 step (2) ("shadow mode on staging, reconcile hidden-offer reasons against
   current dispatch") has no data behind it, and it cannot have while staging Supabase is down.
3. **Any hold/capture/release journal.** `AccountCommissionHold` is unimplemented (C14), so
   the runbook's hold queries are written against the schema as designed and labelled as such.
4. **The admin pooling endpoints.** No handler is mounted; the 403/409 semantics come from
   `contracts/transport.openapi.yaml:3208-3251` and the RBAC seed, not from a request.
5. **A staging or production apply of `202730*`.** E16 shows even the local booking is missing.
6. **Client-side behaviour.** `frontend-admin` and `frontend-web` have no `node_modules` in
   this worktree, so no type-check, no Vitest, no Playwright was run by WP-G. Design §7's
   symlink recipe is a prerequisite for anyone claiming those gates.
7. **The mobile flag trap.** `mobile-app/reactnative/src/config/mockPolicy.ts:10`
   `MOCKLESS_ENVIRONMENTS = new Set(['staging','production','prod'])` and `:26-32 mockAllowed`
   were read, not executed; `npm run check:env-mocks` (`package.json:68`) was not run.

## 4. Fill this in — one row per work package

WP-G has no authority to complete these. Whoever runs the command pastes its **actual**
output, including failures, and adds the date. A row that was not run stays empty; it does
not get a prediction.

| WP | Gate | Command | Date run | Output |
|---|---|---|---|---|
| A | `pooling.Quote` replays all 1,000 fixture rows and the aggregate | `cd backend && GOPROXY=off go test ./internal/transport/pooling -run 'TestQuote' -count=1 -v` | | |
| A | checksum reproduced in Go | `cd backend && go test ./internal/transport/pooling -run TestQuote_RoundingChecksum -count=1` | | |
| A | `202730*` booked, not just present | `psql "$SUPABASE_DB_URL" -tAc "select version from supabase_migrations.schema_migrations where version like '202730%' order by version"` | | |
| B | every channel calls the one eligibility function | `cd backend && go test ./internal/transport -run TestLiveDB_EligibilityBoundary -count=1 -p 1` | | |
| B | shadow comparison against the live dispatcher | run `FEATURE_RIDE_POOLING_SHADOW=true` against a live feed and paste the `[pool-elig]` reason histogram | | |
| C | last-seat vs early-close | `cd backend && go test ./internal/transport -run TestLiveDB_LastSeatVsEarlyClose -count=1 -p 1` | | |
| C | discovery `EXPLAIN` names the index after seeding | run the WP-G recipe: `cat /tmp/ride/wpG-combined.sql \| docker exec -i supabase_db_spotlight psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -` | | |
| C | `trip_pool_participants` added to `pinTables` and the lockdown test passes | `cd backend && go test ./internal/transport -run TestPinTables -count=1 -p 1` | | |
| D | the two settlement namespaces stay disjoint | `cd backend && go test ./internal/transport -run TestLiveDB_SettlementNamespacesDisjoint -count=1 -p 1` | | |
| D | one commission debit per rail | `cd backend && go test ./internal/transport -run TestLiveDB_CashAndDigitalSettlement -count=1 -p 1` | | |
| D | admin overview row renders + ADR-043 call-site map still agrees | `cd backend && go test ./internal/handlers -run 'TestOverviewSpecs\|TestAdminOverview' -count=1 && go test ./tests -run TestCheckoutAllowance -count=1` | | |
| E | mobile gates | `cd mobile-app/reactnative && npm run typecheck && npm run test:mobility && npm run test:modules && npm run check:env-mocks` | | |
| F | admin vitest over the same fixture | `cd frontend-admin && npx vitest run <pool screen test>` | | |
| all | contract gate after the final edit | `npx --yes @redocly/cli@1.34.24 lint contracts/openapi.yaml` | | |
| all | flag parity after pooling flags are declared | `bash scripts/ci/check-prod-flag-parity.sh && cd backend && go test ./internal/modules -run EnvFlag -count=1` | | |

## 5. How this file was produced

WP-G re-ran E1, E2, E5–E12, E15 and E16 personally. E13 comes from the coordinator's
`/tmp/ride/coordinator-evidence.md` and is attributed rather than adopted silently. E4, E8
and E9 come from artifacts that were on disk from earlier in the same day's work and were
re-read, not re-generated (`/tmp/ride/redocly-umbrella.log`, `/tmp/ride/sweep-gen.log`).
Every §2 row was opened with a line-range read of the file cited, on 2026-12-21, in this
worktree. Where a design claim was checked and found false or imprecise, it is recorded
here **and** in `/tmp/ride/requests/wpG-drift.md` rather than quietly corrected in the
design doc, which WP-G does not own.
