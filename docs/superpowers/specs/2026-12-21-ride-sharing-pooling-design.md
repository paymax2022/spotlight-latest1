# Shared rides and driver commission — design

**Branch:** `feat/ride-sharing-pooling` (worktree `.worktrees/ride-sharing-pooling`, base `origin/main` @ `c21444432`)
**Brief:** `/Users/paymax/Downloads/RideSharingPackage/RideSharingScope.md`
**Oracle:** `RideSharing.mjs` (23/23 of its own tests pass) → machine-generated fixture `contracts/fixtures/ride-pooling-golden.json`
**Status:** design frozen for implementation. New pooling stays flag-off until §11 is answered by product.

Every claim below is `path:line` evidence from this checkout, not from the brief. The brief's
"transportation source was unavailable for inspection" caveat does not apply here: a large
transport vertical exists and is live, so §1 of the brief (trace a solo booking) was executed
first. Findings that contradict the brief or the reference model are recorded as decisions, not
silently reconciled.

The sections below cite a companion plan pack — `04-mobile.md` (§4.1, §6.4, §8.4, §10) and
`00-oracle-findings.md` (§1) — that was **never committed to this repository** (`git ls-files` finds no
such path). They are provenance for how this design was reached, not readable evidence: every claim
this spec attributes to them has been re-derived from this checkout, and where the two disagreed the
code won and is cited instead.

A third family of cites is dangling in the same way, except that its target has since been deleted.
The **Brief** path on line 4 — `/Users/paymax/Downloads/RideSharingPackage/RideSharingScope.md`, cited
below ten times as `brief §13`, `§14`, `§64`, `§65`, `§86`, `§116`, `§117`, `§118`, `§123` — and the
**Oracle** `RideSharing.mjs` beside it are gone: `ls` reports no such directory on this host as of this
pass, and no `RideSharing.mjs` exists anywhere in this checkout. So every sentence this spec attributes to the brief is a record of a document
nobody reading it can open, which is why line 8's rule (evidence from this checkout, not from the brief)
is the load-bearing one rather than a courtesy. The same is true, but less finally, of the generators §8
and §3.1 ran: `/tmp/ride/gen-golden.mjs`, `/tmp/ride/gen-sweep.mjs`, `/tmp/ride/ddl-validate.sql`,
`/tmp/ride/geo-proof.sql` and the log `/tmp/ride/admin-pooling-6files-node2224.log` are all present on
this machine right now and none of them is in the repository, so they outlive this branch only until the
temp directory is cleared. What *is* committed is their output — `contracts/fixtures/ride-pooling-golden.json`
and `contracts/fixtures/ride-pooling-sweep.json`, both tracked — and the lanes that read it:
`backend/internal/transport/pooling/quote_test.go:20-21` names both by path,
`frontend-admin/src/lib/poolMath.golden.test.ts:38` loads the golden file, and
`mobile-app/reactnative/src/features/mobility/utils/__tests__/poolingGolden.ts:16,63` reads the golden
file for the rider-side replay suite. The consequence for a reader: the arithmetic can be re-verified by
anyone, the derivation that produced the tables cannot be re-run by anyone, and if the fixtures ever have
to be regenerated the generator has to be rebuilt from the contract's own `PoolQuote` description rather
than copied from a script.

## 1. Evidence — what the live ride path actually is

| Step | Location | Fact |
|---|---|---|
| Rider app call | `mobile-app/reactnative/src/features/mobility/api/mobility.api.ts:64` (`BASE='/api/v1'`), `:197` | `POST /api/v1/mobility/rides/request` |
| BFF proxy | `frontend-web/app/api/v1/mobility/[...path]/route.ts:10,14` (driver twin: `app/api/v1/driver/[...path]/route.ts:10,14`) | rewrites `/api/v1/mobility/*` → Go `/api/finance/mobility/*`; gated only on `featureFlags.transport()`; **no per-route allowlist**. The previously cited `app/api/v1/[...path]/route.ts` is the *generic* catch-all (`:28-31`) — no flag gate, no rewrite — so pooling inherits `FEATURE_TRANSPORT_ENABLED`'s 503 and gets **no** pooling-specific BFF gate |
| Route mount | `backend/internal/app/finance_routes.go:2547` (`mob := finance.Group("/mobility")`), `:2560` | `mob.POST("/rides/request", transportHandler.RequestRide)` |
| Handler → service | `backend/internal/transport/customer_handler.go:53` → `internal/transport/mobility_service.go:242` (`Service.RequestRide`) | |
| Table written | `mobility_service.go` `INSERT INTO trips` | **`trips`**, the legacy table |
| Commission | `backend/internal/transport/dispatch.go:105-112` (feed filter) + `:166-176` (accept re-check), both through the single gate `poolEligibility` (`pool_eligibility.go:151`) → `service.go:1227 settleCashTrip` → `ledger.Debit(driver, "trip:<id>:cash_fee", "cash_fee:<id>", paymaxRevenue, fee)` at `:1261` | driver wallet is debited **only for cash trips**; for digital trips the fee is carved from escrow at `settlement.Settle` (`internal/finance/settlement/service.go:323`, `:392-396`, key `idem+":commission"`) |
| Trip shape | `supabase/migrations/20260616290000_transport.sql:23-45` | `trips`: `rider_id NOT NULL`, `driver_id NULL`, `fare_kobo BIGINT CHECK (fare_kobo >= 150000)`, `UNIQUE (idempotency_key)`, `status ∈ requested/accepted/picked_up/completed/cancelled`; +19 later columns incl. `phase`, `payment_method`, `trip_pin`, `settlement_status` |
| Phase ladder | `internal/transport/model.go:33-42` | `requested → fare_negotiating → driver_assigned → driver_arriving → pin_verified → in_progress → completed` (+`no_show`, `safety_hold`) |
| Geo | `20260710000000_transport_dispatch_geo_and_shares.sql`, `dispatch.go:39-46` | PostGIS is enabled; `drivers.geog geography` + GiST index; search = `ST_DWithin` + `ORDER BY ST_Distance` |
| Atomic seat booking precedent | `internal/transport/event_transport.go:25` | "incremented with a conditional UPDATE (`booked_count + seats <= capacity`)" — the in-repo answer to the brief's seat race |
| Hold precedent | `ledger.AccountInsurancePremiumHold`, `parcel_insurance_prepaid_live_db_test.go:246,332,535` | reserve = wallet → hold standing account; capture = journal hold → clearing; release = `PostReversal(restore, release, …)` (`ledger/service.go:292`) |
| PIN secrecy | `20271052000000_transport_pin_attempts.sql`, `internal/transport/pin_tables_postgrest_lockdown_live_db_test.go` (ADR-PR858) | handover-secret tables hold **zero** grants for `PUBLIC/anon/authenticated`; `transport_pin_attempts` keys `(entity_type, entity_id, purpose)` with `entity_type` unconstrained by CHECK |
| Unwired twin | `internal/transport/hail/repository.go` writes `transport_trips`; `transport/hail` is imported by **two** test files — `backend/tests/transport_test.go` **and** `backend/tests/checkout_allowance_boundary_test.go` — and by nothing under `internal/app` or `cmd`. Its hardcoded 70/30 is `hail/surge.go:22-27` | no `internal/app` route reaches it, **but it is not dead weight in CI**: `checkout_allowance_boundary_test.go` walks `internal/**/*.go` and asserts call-site counts, so do not delete or rewrite it casually |
| Client reality | `04-mobile.md` §6.4 | "share" today means safety trip-sharing only; `ride_share` is a label plus a hardcoded mock fare (`scheduled.api.ts:196-206` → `case 'ride_share': return 220_000`) |

## 2. Decisions

**D-1 — Pooling extends the legacy `trips` table, not `transport_trips`.**
`trips` is what the live request/accept/settle path writes; `transport_trips` is unreachable from
any mounted route. Pooling the dead table would ship a feature no client can use.
*Rejected:* porting `trips` onto `transport_trips` first — a migration of released money flows,
out of scope and against "additive, backward-compatible" (brief §13).

**D-2 — One `trips` header per pooled ride; passengers are child rows.**
Header keeps `fare_kobo` = the original quoted fare F. Per-passenger shares go to
`trip_pool_participants`, never into `trips.fare_kobo`, because the released
`CHECK (fare_kobo >= 150000)` (₦1,500) rejects a seat share such as ₦1,400 — a live, already-tested
hazard (`request_ride_orphan_escrow_live_db_test.go:55`). `trips.driver_id` stays the single
assigned driver (brief §14 "Keep one trip and one assigned driver").

**D-3 — Pool state lives on `trip_pools.state`; `trips.status`/`trips.phase` are not widened.**
**25** switch sites across the **6** non-test files in `backend/internal/transport/` that touch
`trips`: `service.go` 7 (`:342,:382,:394,:473,:475,:719,:1007`), `admin.go` 6
(`:49,:50,:95,:249,:284,:295`), `dispatch.go` 5 (`:82,:137,:220,:237,:238`), `mobility_service.go` 5
(`:277,:303,:304,:424,:589`), `pooling_service.go` 1 (`:1732`), `ratings.go` 1 (`:24`). Counting rule,
measured 2026-12-21: a line that branches on or guards against a `trips` status/phase value — SQL
`=`, `<>`, `IN`, `NOT IN` (including guarded conditional UPDATEs) and Go `==`, `!=`, `switch`,
`canTransition` — excluding comments, unguarded writes, other tables' status columns
(`fare_offers`, `bus_tickets`, `towing_jobs`, scheduled bookings) and `_test.go`, which asserts the
ladders instead of depending on them. The number is not load-bearing for the decision, but a
reproducible one survives the next refactor.
Pool states: `OPEN, CONFIRMED, IN_TRIP, SETTLED, CANCELLED`.
Mapping (as built): a pool may open while the ride is anywhere short of `completed`/`cancelled`/`no_show` — `PoolConsent` refuses those three phases (`pooling_service.go:1769-1771`) and nothing else, so consenting before a driver is assigned is allowed; `CONFIRMED` precedes `pin_verified`; `IN_TRIP` comes from the first verified handover, which since `1d50966b6` is a real edge (`pool_driver_service.go:566-570`) rather than a hand-written row.

**D-4 — Commission is held only where the driver actually owes it; the gate is unified for all channels.**
The brief assumes passengers pay the driver directly and the platform bills the driver's wallet.
This repo carves the fee from escrow for digital trips, so a wallet hold there would double-collect
(forbidden by T09). Therefore: one server-side `poolEligibility()` returns
`{requiredKobo, availableKobo, eligible, reason}` where `requiredKobo = max(0, commission(gross) −
reservedForThisPool)` **for cash-funded participants**, and `requiredKobo = 0` for escrow-funded
trips (fee pre-funded by escrow). Every channel — `OpenRequests`, `Home`, `/driver/requests`
polling, the trip WebSocket, push fan-out, scheduled dispatch and any direct accept — calls the same
function. A `FEATURE_RIDE_POOLING_SHADOW` mode logs would-have-hidden decisions without hiding
them, satisfying the brief's shadow-then-enforce release sequence (§144).
*Rejected:* holding from the driver for every trip and teaching `settlement.Settle` to skip its
escrow carve — that changes money flow for every existing solo digital ride to satisfy a model that
does not match this codebase.

**D-5 — Reserve/capture/release reuse the ledger primitives; no balance columns.**
`reserved_kobo` on `trip_pools` is a *reservation record* (per pool, for the delta rule and audit),
not a wallet balance. Spendable balance remains a `ledger_entries` projection, per repo doctrine.

**D-6 — `FULL` is a real, reachable error here.**
In the reference, `#confirm()` fires at `riders.length+1 === capacity`, so `requireRule(…, 'FULL')`
is dead code (`00-oracle-findings.md` §1). Our admission is a conditional UPDATE on the locked pool
row, so a losing racer gets retryable `POOL_FULL` (409), distinct from `INVALID_STATE`.

**D-7 — Post-confirmation withdrawal is allowed (brief §86 over reference `INVALID_STATE`).**
Measured: `leave_after_confirm → INVALID_STATE`. The prose is the product requirement; the .mjs is
a sketch. Withdrawal while `CONFIRMED` and not yet `IN_TRIP`: removes the fare, releases excess
commission, requires consent for revised fares before re-confirming. The withdrawal ladder is pinned
by `TestGoldenWithdrawal` (`internal/transport/pooling/rejections_test.go`) against the fixture's
`withdrawal` block (`after_accept 50000, after_B 55000, after_C 58000, after_C_leaves 55000,
available 45000`), so the hold arithmetic is deliberate and tested. The consent half is NOT: no test
refuses a re-confirm without consent. `driver_consented_at` is written by the single seat-freeze
statement at `pool_driver_service.go:214-226`, and `pool_handler_test.go:189/211` only mount and call
the consent route. Recorded as residual gap G-1 below rather than claimed as pinned.

**D-8 — Per-participant PIN, under the ADR-PR858 lockdown.**
Brief §69 requires pickup/drop-off verification *per passenger*; one trip-level PIN lets a driver
verify one rider and claim all aboard. `trip_pool_participants.pin` is exposed only to its own
participant via server-side object authz, the table gets **no** authenticated SELECT policy, and
`trip_pool_participants` is added to `pinTables` in
`pin_tables_postgrest_lockdown_live_db_test.go`. Throttling reuses
`transport_pin_attempts` with `entity_type='trip_participant'`, `purpose='handover'` — the only value any rail passes (`pool_driver_service.go:495`); there is no drop-off PIN verification anywhere, so `{pickup, dropoff}` was never the set. (No new table; neither column has a CHECK, so nothing constrains a future value either.)

**D-9 — Vehicle seats.** `seats_total` is **never** a live read of `vehicles.capacity`, and never a
client's number: it is resolved once at pool open as `min(server class default, capacity_raw)` with
`capacity_raw` recorded verbatim, then stored on the pool (D-17 has the evidence and the exception
rules). `capacity_includes_driver` defaults **false** because the app's `SERVICE_TYPES` treat a sedan
as 4 *rider* seats, and both raw and resolved values are kept so a corrected rule needs no data
migration. §11 item 2 stays a product sign-off before enablement.

**D-10 — Invitations reuse the staff-invite token shape, not a new token system.**
`20270171000000_stays_staff_invite.sql:21-36`: `status ∈ PENDING/ACCEPTED/REVOKED/EXPIRED`,
`token_hash text NOT NULL`, `expires_at`, `accepted_at`. Opaque URL-safe token is never stored; the
SHA-256 hash is. Revocation flips `status`, it does not delete the row.

**D-11 — Money math lives in one Go package, proven against the fixture.**
`internal/transport/pooling` holds `Quote()` (pure) and the golden fixture is loaded by Go, Vitest
(admin) and the Node test runner (mobile). `RideSharing.mjs` produced the fixture, so a divergence
anywhere is a red test rather than a silent kobo bug. The reference's rounding invariants were
reproduced: 1,000 seeded cases, 0 share/gross violations, checksum `1488749885` — the Go test must
reproduce that checksum, because a per-case assert alone would miss a systematic tie-break error.

**D-12 — Contracts first, in both files, with the gates each one actually has.**
`contracts/transport.openapi.yaml` (paths relative to `/api/finance`) is the readable detail spec;
`contracts/openapi.yaml` is the umbrella. Both carry the 20 pooling paths — verified mirror, not an
intention. The two files are gated *differently*, and getting this wrong hides a whole class of CI
failure:

* `redocly.yaml:9-23` `ignore:` lists `contracts/transport.openapi.yaml`, and
  `.github/workflows/_reusable-openapi-validate.yml:75-82` lints exactly six files (umbrella, voting,
  estate, restaurant, doctor, associations). So the transport fragment is checked only for **YAML
  well-formedness** (workflow `:33-45`, every `contracts/*.yaml`) — Redocly cannot fail on it, and its
  correctness rests on structural audits (parse, duplicate mapping keys, `$ref` resolution, tag
  consistency), all of which were run against it here.
* The **umbrella** is Redocly-linted, so its pooling block must satisfy `spec`,
  `operation-operationId-unique`, `operation-operationId-url-safe`, `path-parameters-defined` and
  `no-unresolved-refs` (all `error`). It has no root `tags:` list, so a new tag needs no declaration;
  `#/components/parameters/IdempotencyKey` is the file's only component param and is what the money
  mutations `$ref`.

Two further CI obligations the implementers cannot discover from a diff review:
`backend/tests/checkout_allowance_boundary_test.go` keeps the ADR-043 boundary by reading production
source — `cashOutPaths` (`:23-32`) must never call the relaxed gate, `checkoutPaths` (`:36-46`, which
already registers `internal/transport/service.go` as "rider fare escrow") must still call it, and
`TestCheckoutAllowanceCallSitesAreEnumerated` (`:103-137`) walks `internal/**/*.go` and fails both when a
caller is unregistered and when the call-site **count** differs from the map. So a new
`internal/transport/pooling` file that gates a rider fare needs a deliberate `checkoutPaths` row, and a
file that only releases/holds a *driver* commission must not call it at all. Next, the Go transport suite
runs `-p 1` (`cd backend && go test ./internal/transport/ -p 1 -count=1`) because the live-DB specs share
containers, and the migration guard is additive-only (DROP / RENAME / type narrowing / `ALTER PUBLICATION`
are red).

**D-13 — Settlement reference namespaces are a correctness boundary, not a naming taste.**
**Six** live sites sweep `settlements WHERE reference LIKE 'trip:'||<tripID>||'%'` and settle every
hit with **one** driver/platform `Split` — measured 2026-12-21, WP-G drift D4; the first draft said
four and undercounted the blast radius:
`service.go:524`, `mobility_service.go:367,374,457`, `service.go:715-724` (`stuckTripSelect`, which
joins `settlements s ON s.reference LIKE 'trip:' || t.id || '%' AND s.status='escrowed'`), and
`dispatch.go:377-381` (`Earnings`, `:366`; driver earnings: `ON ('trip:'||t.id) = s.reference OR
s.reference LIKE ('trip:'||t.id||':%')`, then the float `int64(math.Round(float64(gross) *
comm.PlatformPct))` at `:382`). A prefix
mistake therefore does not merely mis-settle a pool — it **double-counts a pooled commuter in an
earnings report**. (`:tip` already lives inside the same namespace, `ratings.go:70`.) Tests must
enumerate all six, not four. Therefore:

* joiner/pooled rows live **outside** that prefix — `pool:<poolID>:p:<participantID>` — so the
  existing sweep can never double-settle them and the rider-facing "held" sum
  (`mobility_service.go:367`) cannot silently start counting other commuters' money;
* the pooling completion path owns the `pool:` namespace with its own sweep and its own
  per-participant `Split`, and T09b asserts the two sweeps are disjoint and that the union of
  platform-side amounts equals `commission_locked_kobo` exactly once per pool. Shipped: the reference
  is built by `poolSettlementReference` (`pool_settlement.go:60-61`) and A's stays `poolTripReference`
  (`:67-69`), while the pooling sweep selects *pools* (`reconcileStrandedPoolSettlements`,
  `:523-536`, driven into `settlePool` `:571`) instead of matching `settlements.reference LIKE
  'pool:%'` — so no seventh prefix reader exists, and disjointness is structural rather than a second
  LIKE to get wrong;
* A's own fare keeps reference `trip:<tripID>` (`service.go:308`), so a pool that never gains a
  joiner is byte-identical to today's solo settlement.

**D-14 — Phase 1 pools only wallet/escrow-funded and cash trips.** A's committed amount changes
when a joiner is approved, so the pool needs a fare the server may still re-base. An
external-rail (Paystack) checkout has a frozen intent quote and its `adjustEscrow` path returns
409, so opening a pool on such a trip fails closed with `POOL_PAYMENT_METHOD_UNSUPPORTED` rather
than discovering the refusal at confirmation. Product sign-off is §11 item 6.

**D-15 — N passengers settle through the live `Split` engine; pooling gets no new arithmetic.**
`ComputeLegs` (`internal/finance/settlement/service.go:745`) already carries fixed kobo legs beside
percentages: `base = total − tip − serviceFee − providerFee` (`:757`),
`platform = int64(gross × PlatformPct) + ServiceFeeKobo` (`:760`),
`rider = int64(gross × RiderPct) + TipKobo` **only when `RiderID != nil`** (`:765-767`), and
`provider = total − platform − rider` as the remainder (`:768`). A pooled participant therefore settles
with `ProviderPct = 1.0, PlatformPct = 0, RiderPct = 0` and the two fixed fields holding the exact
amounts: `ServiceFeeKobo` = that participant's allocated commission, `TipKobo` = the released excess
`F − share_A` (A only). The percentage terms evaluate to 0 kobo, so every leg is integer-exact and
`Σ provider legs = gross_kobo − commission_locked_kobo` with no rounding residue — that identity is the
proof T09 asserts, and it is why WP-D must **not** write a pooling-specific leg function (a second
definition of money math is the failure mode D-11 exists to prevent). `Split.Validate`
(`:788-822`) requires `ProviderPct + PlatformPct (+RiderPct when RiderID)` = 1.0 ± 1e-6 and
`TipKobo > 0 ⇒ RiderID != nil`, which is precisely why A's release rides the rider leg instead of a
fourth account. `settlement.Refund` is not the instrument — it takes no amount and unwinds the whole
escrow, so it cannot express one participant's share.

Two hazards inside that same function are WP-D's to guard, both read from the code rather than assumed:

* **Stranded escrow.** The rider posting is conditional — `if riderWallet != nil && legs.RiderKobo > 0`
  (`:489-495`) — yet the settlement row is still flipped to `settled` right after (`:497-498`). A rider
  with no wallet row would leave `TipKobo` parked in the escrow account with **no error returned**.
  Pooling must resolve each participant's wallet before calling settle and fail closed (no status
  change, exception raised, Operations → Needs attention row) rather than inherit that silence.
* **Wording.** The rider leg is posted on the rail the ledger calls a tip (`ref+":rider"`). Receipts,
  push copy and the admin pool detail must name A's amount a released share of the fare, never a tip,
  while the ledger reference keeps D-13's `pool:<poolID>:p:<participantID>` namespace so no existing
  `trip:` sweep can claim it.

**D-16 — Commission eligibility and the hold are rail-scoped, so §5.1's "real journal movement" rule
applies to the cash rail only.** Two different failure shapes hide behind one phrase:

* **Wallet / escrow pools** — the platform's cut is withheld from the escrowed gross at settlement
  (D-15's `ServiceFeeKobo`). No driver balance is demanded, and `trip_pools.reserved_kobo` is a
  reservation **record** and a pledge for the delta rule and support traceability, not a ledger
  movement. `eligibility.holdRequired` is `false`; the server still reports the tier so the client can
  show why.
* **Cash pools** — today `settleCashTrip` (`internal/transport/service.go:1227-1265`) runs **after**
  completion as a plain `ledger.Debit` (deliberately not `DebitGated`, `:1261`), and the only pre-check is
  `driverCanCoverCashFee` (`pool_eligibility.go:338-349`) over an unlocked `GetBalance`. An insolvent driver therefore
  creates an unsecured debt. Pooling must move `max(0, commission − reserved_kobo)` from the driver
  wallet into `AccountCommissionHold` **at approval**, through a guarded posting primitive that
  re-reads the balance inside the lock and the same tx — `PostJournalWithGuard`
  (`ledger/repository.go:459`) as shipped at `pool_commission_hold.go:151-158`, the journal sibling of
  `Repository.DebitWithBalanceCheck` (`ledger/repository.go:240`) — so the delta is funded before the
  ride rather than discovered after it. Capture releases the held amount into the split; release is its
  own balanced journal with a fresh unique reference per (pool, operation) — never a reversed sign on
  the original debit.

**D-17 — `seats_total` must not be derived from `vehicles.capacity` as it exists today.** Verified:
`AddVehicle` (`internal/transport/onboarding.go:66-103`) stores `req.Capacity` verbatim, with only
`capacity <= 0 → 4` as a default (`:75-78`), the column's own CHECK allows `1..60`, and the **sole writer
is that onboarding INSERT** (`onboarding.go:95-99`) — corrected 2026-12-21 per WP-G D2: the earlier "an admin
form also writes it" was false. `SetVehicleStatus` (`admin.go:223-242`) UPDATEs `status`,
`inspection_status`, `insurance_status` and `updated_at` alone (`:231-236`). Its only readers are a display
SELECT (`ListVehicles`, `admin.go:196-221`, `:198`) and the one-time soft ceiling taken at pool open
(`poolVehicleCapacity`, `pooling_service.go:1622-1641`, `SELECT capacity::int` at `:1591`). So
`vehicles.capacity` is a **client-declared number with no server-side verification** — deriving a pool
ceiling from it would let one onboarding form declare 60 passenger seats for a sedan. The rule WP-C
implements:

1. class default from the **trip's** `service_type`, server-side (the clients' `SERVICE_TYPES` map is
   economy/comfort/premium 4, xl 6 — a client constant, so the Go side owns its own table and a test
   pins both against the fixture);
2. `seats_total = min(class_default, capacity_raw)` when a vehicle row exists, else the class default,
   with `capacity_raw` left NULL to record "no vehicle row";
3. the resolved value is snapshotted at open and **never re-read**, so editing a vehicle mid-pool cannot
   move a seat count under a held reservation;
4. a driver whose vehicle declares fewer seats than the riders already approved is a refusal at
   accept-sharing, not a silent over-allocation.

This is a soft ceiling, not a VRS-verified one — say so in the ADR and §9 rather than implying the
vehicle was checked. §11 item 2 is the sign-off it needs.

**D-18 — Phase 1 pool updates ride the existing poll; pool events on the socket are a named follow-up.**
`internal/transport/ws_tracking.go` builds its recipient list as at most one rider plus one driver —
`recipients := []string{rider}` then an append of `driver` at `:154-158` (trip events) and again at
`:174-178` (`trip.message`) — while `fanout(ctx, recipients []string, …)` (`:183-196`) already takes a
slice and publishes `{recipients, message}` over Redis. So an N-passenger push is a **call-site** change,
not a signature change; what is missing is client handling, because neither app subscribes to a pool event
type, and offer delivery today is a REST poll (`dispatch.go:70` consumed by `useMobility.ts`). Phase 1
therefore refreshes the driver's admission queue and A's participant list on that existing poll: no new WS
message type, and the worst-case staleness equals the poll interval — acceptable because the last-seat race
is decided server-side by `state_version`, not by who sees the list first. The follow-up is named in the
ADR: pass participant ids into `fanout` at both call sites and add pool event types to both clients.

## 3. Data model — `supabase/migrations/20273000000000_transport_trip_pooling.sql`

Version `20273000000000` verified free (current max `20272900000000_trading_fund_health.sql`; zero
files match `202730*`). Template: `trip_messages` migration for shape, `bus_booking*` for
multiplicity. Additive-only: no DROP, no RENAME, no type narrowing, no `ALTER PUBLICATION` (no
transport table is published today).

```sql
CREATE TABLE IF NOT EXISTS public.trip_pools (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trip_id                UUID NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
    driver_id              UUID REFERENCES public.drivers(id),
    state                  TEXT NOT NULL DEFAULT 'OPEN'
                           CHECK (state IN ('OPEN','CONFIRMED','IN_TRIP','SETTLED','CANCELLED')),
    close_reason           TEXT CHECK (close_reason IS NULL OR close_reason IN
                           ('LAST_SEAT','OWNER_CLOSED','ALL_DECLINED','EXPIRED','CANCELLED','DRIVER_REPLACED')),
    seats_total            SMALLINT NOT NULL CHECK (seats_total BETWEEN 1 AND 60),
    seats_taken            SMALLINT NOT NULL DEFAULT 1 CHECK (seats_taken >= 1 AND seats_taken <= seats_total),
    capacity_raw           SMALLINT,
    capacity_includes_driver BOOLEAN NOT NULL DEFAULT false,
    fare_kobo              BIGINT NOT NULL CHECK (fare_kobo > 0),      -- F, snapshot
    route_length_m         INTEGER NOT NULL CHECK (route_length_m > 0),-- D, snapshot
    bonus_bps              INTEGER NOT NULL DEFAULT 2000 CHECK (bonus_bps = 2000),
    commission_bps         INTEGER NOT NULL CHECK (commission_bps BETWEEN 0 AND 10000),
    commission_tier        TEXT,
    pricing_config_id      UUID,
    reserved_kobo          BIGINT NOT NULL DEFAULT 0 CHECK (reserved_kobo >= 0),
    gross_kobo             BIGINT,  -- locked at CONFIRMED
    commission_locked_kobo BIGINT,
    net_kobo               BIGINT,
    geog                   GEOGRAPHY(POINT,4326),   -- pickup, for discovery
    pickup_area            TEXT,    -- approximate area for public listings, never the address
    join_deadline_at       TIMESTAMPTZ,
    max_detour_m           INTEGER NOT NULL DEFAULT 500,
    max_detour_s           INTEGER NOT NULL DEFAULT 300,
    consented_at           TIMESTAMPTZ,             -- A's consent to share (brief §64)
    driver_consented_at    TIMESTAMPTZ,             -- driver's accept-sharing (brief §65)
    confirmed_at           TIMESTAMPTZ,
    state_version          BIGINT NOT NULL DEFAULT 0,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT trip_pools_locked_totals_ck CHECK (
        state = 'OPEN' OR (gross_kobo IS NOT NULL AND commission_locked_kobo IS NOT NULL AND net_kobo IS NOT NULL)
    ),
    CONSTRAINT trip_pools_gross_ck CHECK (gross_kobo IS NULL OR gross_kobo >= fare_kobo)
);
CREATE UNIQUE INDEX IF NOT EXISTS trip_pools_trip_ux ON public.trip_pools(trip_id);
CREATE INDEX IF NOT EXISTS trip_pools_open_geog_ix ON public.trip_pools USING GIST (geog) WHERE state = 'OPEN';
CREATE INDEX IF NOT EXISTS trip_pools_open_deadline_ix ON public.trip_pools(join_deadline_at) WHERE state = 'OPEN';

CREATE TABLE IF NOT EXISTS public.trip_pool_participants (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pool_id          UUID NOT NULL REFERENCES public.trip_pools(id) ON DELETE CASCADE,
    rider_id         UUID NOT NULL REFERENCES auth.users(id),
    role             TEXT NOT NULL CHECK (role IN ('primary','joiner')),
    state            TEXT NOT NULL DEFAULT 'APPROVED'
                     CHECK (state IN ('PENDING','APPROVED','DECLINED','WITHDRAWN','VOIDED')),
    pickup_m         INTEGER,  -- projection onto the directed route
    dropoff_m        INTEGER,
    travelled_m      INTEGER,
    initial_kobo     BIGINT,   -- F*d/D, half-up; reference for the bonus, never collected alone
    share_kobo       BIGINT,   -- F*d/S allocation
    bonus_kobo       BIGINT,   -- 2000 bps of initial_kobo; 0 for role='primary'
    due_kobo         BIGINT,   -- share + bonus, locked at CONFIRMED
    authorised_max_kobo BIGINT, -- consent ceiling; a revision above it needs new consent
    decision         TEXT CHECK (decision IS NULL OR decision IN ('approved','declined')),
    decided_by       TEXT CHECK (decided_by IS NULL OR decided_by IN ('driver','system','rider')),
    decided_at       TIMESTAMPTZ,
    invite_id        UUID,
    pin              TEXT,      -- per-participant handover secret (ADR-PR858 lockdown)
    settlement_id    UUID,
    payment_ref      TEXT,
    paid_at          TIMESTAMPTZ,
    receipt_ref      TEXT,
    joined_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    left_at          TIMESTAMPTZ,
    state_version    BIGINT NOT NULL DEFAULT 0,
    request_idem_key TEXT,
    CONSTRAINT trip_pool_participants_leg_ck CHECK (
        role = 'primary' OR (pickup_m IS NOT NULL AND dropoff_m IS NOT NULL AND pickup_m < dropoff_m)
    ),
    CONSTRAINT trip_pool_participants_positive_ck CHECK (due_kobo IS NULL OR due_kobo > 0),
    CONSTRAINT trip_pool_participants_bonus_ck CHECK (
        (role = 'primary' AND COALESCE(bonus_kobo,0) = 0) OR role = 'joiner'
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS trip_pool_participants_one_active_ux
    ON public.trip_pool_participants(pool_id, rider_id)
    WHERE state IN ('PENDING','APPROVED');           -- brief §116 "one active membership per ride and account"
CREATE UNIQUE INDEX IF NOT EXISTS trip_pool_participants_req_idem_ux
    ON public.trip_pool_participants(request_idem_key) WHERE request_idem_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS trip_pool_participants_primary_ux
    ON public.trip_pool_participants(pool_id) WHERE role = 'primary';
CREATE INDEX IF NOT EXISTS trip_pool_participants_pending_ix
    ON public.trip_pool_participants(pool_id, joined_at) WHERE state = 'PENDING';

CREATE TABLE IF NOT EXISTS public.trip_pool_invites (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pool_id      UUID NOT NULL REFERENCES public.trip_pools(id) ON DELETE CASCADE,
    created_by   UUID NOT NULL REFERENCES auth.users(id),
    token_hash   TEXT NOT NULL UNIQUE,
    status       TEXT NOT NULL DEFAULT 'PENDING'
                 CHECK (status IN ('PENDING','ACCEPTED','REVOKED','EXPIRED')),
    expires_at   TIMESTAMPTZ NOT NULL,
    accepted_at  TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trip_pool_invites_pool_ix ON public.trip_pool_invites(pool_id, status);
```

Then, following `trip_messages` + ADR-PR858: `ENABLE ROW LEVEL SECURITY` on all three, one
`*_service` policy each (`TO service_role USING (TRUE) WITH CHECK (TRUE)`), and explicit
`REVOKE ALL … FROM anon, authenticated, PUBLIC` because these tables carry a PIN and payment
references. No `authenticated` SELECT policy: every read goes through Go (the backend runs
`SET ROLE service_role`, `internal/platform/db/db.go:75-105`).

`20273000000001_transport_pooling_rbac.sql` seeds admin slugs `mobility.pooling.view` and
`mobility.pooling.manage` next to `mobility.view` / `mobility[.area].manage`
(pattern: `20260621090000_mobility_rbac.sql`).

### 3.1 DDL is validated against a real Postgres, not by eye

Applied and rolled back in `supabase_db_spotlight` (Postgres 17.6, PostGIS present) inside
`BEGIN; … ROLLBACK;` — `/tmp/ride/ddl-validate.sql`, exit code 0, 20 negative and 8 positive
assertions, post-rollback census 0 tables / 0 trips rows. Every negative probe asserts the
**constraint name** in `MESSAGE_TEXT`, because two earlier drafts produced the right SQLSTATE from
the wrong rule: the `due_kobo = 0` and duplicate-membership probes both fired
`trip_pool_participants_leg_ck` before reaching the constraint under test, and a class-only handler
would have printed "ok". Proven behaviours:

| Probe | Result |
|---|---|
| N0 — `trips.fare_kobo = 140000` rejected by `trips_fare_kobo_check` (`fare_kobo >= 150000`) | **D-2's premise is real**, not assumed |
| N1/N12 — `trip_pools_trip_id_fkey`, `trip_pool_participants_pool_id_fkey` enforced | FKs live |
| N2/N3/N4/N23 — `trip_pools_seats_taken_ck`, `trip_pools_locked_totals_ck`, `trip_pools_net_ck`, `trip_pools_gross_ck` | header money ladder holds |
| N5/N20/N21/N8/N9 — `trip_pools_trip_ux`, `…_req_idem_ux`, `trip_pool_invites_token_hash_key`, `…_one_active_ux`, `…_primary_ux` | one pool/trip, idempotent joins, unique tokens, one active seat, one A |
| N6/N7/N10/N11/N24 — leg, positive, primary-bonus-zero, invite-expiry, `bonus_bps = 2000` | fare and consent ceilings unwritable |
| P2 — a `WITHDRAWN` row frees the partial-unique slot so the same account can rejoin | the index `WHERE` clause works, not just its column list |
| P4/P5 — cascade clears pool + participants + invites; zero `anon`/`authenticated` table **or** `pin` column grants; exactly one `*_service` policy per table; `service_role` keeps read/write as the control that the grant probe can see a grant at all | ADR-PR858 lockdown satisfied |
| P7 — `relrowsecurity` true on all three | RLS on |

Two schema changes came out of running it. `seats_taken`'s two-column CHECK was auto-named
`trip_pools_check`, which says nothing in a log or a later `ALTER`, so it is now explicitly
`trip_pools_seats_taken_ck`. And the discovery index needs scale to prove itself: at 1 row the
planner seq-scans, so `/tmp/ride/geo-proof.sql` seeds 2,000 pools, `ANALYZE`s, and reads the plan —
with `state='OPEN'` it is `Bitmap Index Scan on trip_pools_open_geog_ix` (the load-bearing observations
are that the one `CONFIRMED` pool inside the same radius is **excluded** and the feed returns 20 rows
with 0 non-OPEN; the raw count varies per seeding run — the first read said 85, the 2026-12-21 re-run
said **82**, so do not treat either number as a regression test); **without** the `state='OPEN'`
predicate it falls back to `Seq Scan`. That makes the predicate load-bearing: see §6.

## 4. API surface (`contracts/transport.openapi.yaml`, paths under `/api/finance`)

All writes: Bearer JWT, `Idempotency-Key` required, `expected_version` required where a pool row is
mutated (optimistic concurrency, brief §117). Never trust client fares, roles or capacity.

| Method + path | Actor | Purpose |
|---|---|---|
| `POST /mobility/rides/{id}/pooling/consent` | A | opt an existing solo trip into sharing; requires fresh consent if a driver is assigned (§64) |
| `POST /mobility/rides/{id}/pooling/share` | A | open the pool: freezes `seats_total`, detour limits and the rate terms for this trip (`403 POOL_CONSENT_REQUIRED` if consent is missing) |
| `POST /driver/trips/{id}/accept-sharing` | driver | explicit accept **and** atomic commission reservation in one operation; refusal leaves solo intact (§65) |
| `POST /driver/trips/{id}/decline-sharing` | driver | leave solo trip intact, release any hold |
| `GET  /mobility/pools/nearby` | rider | nearby compatible open pools: approximate area, departure window, seats left — never addresses (§79) |
| `POST /mobility/pools/{id}/invites` | A | create an expiring, revocable, pool-bound opaque invite (only its SHA-256 hash is stored) |
| `DELETE /mobility/pools/{id}/invites/{inviteId}` | A | revoke an outstanding invite (row kept, token stops working) |
| `GET  /mobility/pool-invites/{token}` | rider | resolve an invite to a quote preview (no seat allocated); `410 POOL_INVITE_INVALID` |
| `GET  /mobility/pools/{id}/preview` | rider | server-computed share/initial/bonus/due + cumulative detour check; moves no money |
| `POST /mobility/pools/{id}/join` | rider | atomic seat admission then the commission reservation. The vocabulary is `PoolErrorCode` and nothing else (`transport.openapi.yaml:343-357`; status map `pooling/errors.go:50-66`): `402 POOL_COMMISSION_UNFUNDED` (cash rail; the compensation voids the participant row and returns the seat), `409 POOL_FULL`/`POOL_STALE_VERSION`/`POOL_EXPIRED`/`POOL_STATE_CONFLICT`, `410` for an invite whose pool has closed, `422 POOL_ROUTE_INFEASIBLE`/`POOL_ELIGIBILITY_UNKNOWN`/`POOL_PAYMENT_METHOD_UNSUPPORTED`, `429` rate limited, plus `404 POOL_NOT_FOUND`/`403 POOL_NOT_AUTHORIZED` (responses `contracts/transport.openapi.yaml:3151-3169`). **Those last two are emitted by the code, and as of `66667349c` they are declared by that block too**: `JoinPool` answers `CodeNotAuthorized` when the flag is off (`pooling_service.go:2525`, the gate at `:1457-1461`) and `CodeNotFound` for an unknown or malformed id (`:2492` → `loadPoolByID:353-361`), and `pooling/errors.go:52-55` maps them to 403/404. Rank 43 filed the gap for six passes because closing it moves line numbers; pass twenty-four did both in one commit, and the citations it shifted are mapped in the audit's coordinate section |
| `GET  /mobility/pools/{id}/requests` | driver, A | pending requests with route impact, fare, incremental commission (§67) |
| `POST /mobility/pools/{id}/requests/{participantId}/decide` | driver | approve/decline one person; approve = seat + manifest + hold updated per D-16 (escrow: pledge only; cash: the `max(0, commission − reserved_kobo)` move). Responses (`:3291-3298`): `402 POOL_COMMISSION_UNFUNDED` on the cash rail only — a wallet/escrow pool never answers 402 here because `eligibility.holdRequired` is false — `403` for a caller who may not decide, `409 POOL_STALE_VERSION`/`POOL_FULL`/`POOL_STATE_CONFLICT`, `422 POOL_CONSENT_REQUIRED` when the recomputed due exceeds `authorisedMaxKobo` |
| `POST /mobility/pools/{id}/withdraw` | rider | leave while OPEN, or while CONFIRMED before departure (D-7) |
| `POST /mobility/pools/{id}/close` | A | early close with zero joiners after acknowledging solo price; expires pending + invites |
| `POST /driver/trips/{id}/pooling/participants/{participantId}/verify-pin` | driver | per-participant handover PIN, throttled through `transport_pin_attempts`; refusals reuse live `PIN_MISMATCH`/`PIN_LOCKED`, no pool code |
| `GET  /mobility/rides/{id}/pooling` | A, driver, any approved participant | pool view: manifest, per-person share/bonus/due, occupancy, hold, gross/fee/net |
| `GET  /driver/pools/{id}` | driver | the driver's own pool projection. There is **no** separate pooled-offers route: the feed stays the existing offers rail, filtered server-side by `poolEligibility` (WP-B) |
| `GET  /admin/transport/pools` | admin (`mobility.pooling.view`) | pool list for the console |
| `GET  /admin/transport/pools/{id}` | admin (`mobility.pooling.view`) | one pool with manifest and money |
| `POST /admin/transport/pools/{id}/void` | admin (`mobility.pooling.manage`) | void a pool, releasing its hold |

The error vocabulary is closed: `PoolErrorCode` has 12 members (`transport.openapi.yaml:343-357`), and
`pooling.ErrorCodes()` (`errors.go:32-38`) returns them in contract order so
`TestErrorCodesMatchTheContract` (`rejections_test.go:780-798`) reddens on any divergence. Two members
legitimately carry two statuses — `POOL_CONSENT_REQUIRED` is 403 on the share route (A never consented)
and 422 on decide (the recomputed due needs fresh consent), `POOL_EXPIRED` is 409 on join and 410 once
the pool row is gone — which is what the status map at `errors.go:40-66` documents. Nothing in the
pooling API answers `ROUTE_MISMATCH` or `INSUFFICIENT_FUNDS`; the nearest real codes are
`POOL_ROUTE_INFEASIBLE` (422) and `POOL_COMMISSION_UNFUNDED` (402).

There is deliberately **no** `POST /admin/transport/pools/{id}/reconcile`: an earlier draft of this
table promised a hand-run reconcile button. Reconciliation is automatic — the sweep in §7 releases
stranded holds on its own tick, and anything it cannot settle becomes an Operations → Needs attention
row rather than an operator action. One fewer way to move money by hand.

Response shape is additive: today's solo ride payloads gain `pooling: null` so older clients ignore
it (brief §13 "Keep existing bookings solo by default").

## 5. Money rails

`platformFeeKobo(ctx, tier, kobo)` (`backend/internal/transport/service.go:1172-1178`) stays the only
commission calculator; pooling never invents a rate. `Quote()` computes shares; commission is applied
**once** to `gross = F + Σ bonuses`. The shipped pool rails call it rather than re-deriving a rate
(`pool_eligibility.go:185`, `service.go:1244` inside `settleCashTrip` `:1227-1265`).

Reserve (per participant, driver wallet, cash-funded pools only — D-4):

```go
// One spelling (WP-G D15): AccountCommissionHold = "commission_hold". The earlier
// "ride_commission_hold" in this block is RETRACTED — `commission` is already an admitted
// AccountType (ledger/service.go:422), so a second name for the same concept is a liability.
// A new type is NOT just a Go const: ledger_accounts.type carries a CHECK, so the value must be
// admitted by a migration BEFORE the first journal or GetOrCreateStandingAccount's INSERT fails.
hold, _ := ledger.GetOrCreateStandingAccount(ctx, ledger.AccountCommissionHold)
ledger.PostJournalWithGuard(ctx, ledger.JournalEntry{
    Reference: "trip:"+tripID+":pool:"+poolID+":hold", IdempotencyKey: "hold:pool:"+poolID+":delta:"+itoa(seq),
    AmountKobo: delta, DebitAccountID: driverWallet.ID, CreditAccountID: hold.ID,
}, driverUserID, tierGuard)   // advisory lock + in-tx guard, mirrors escrowCheckout (service.go:174-180)
```

**The widening migration was required, and it had to not re-list values. It now exists:**
`supabase/migrations/20273000000002_ledger_commission_hold_type.sql`. Measured against the
local DB, the live `ledger_accounts_type_check` is a *hybrid*: 22 values inside
`type = ANY (ARRAY[...])` **plus** a separately `OR`'d `type = 'insurance_premium_hold'`. An author
who copies the oldest `ADD CONSTRAINT … ARRAY[...]` block and appends a value silently **drops**
whatever a later branch admitted. Copy `20271068000000_parcel_insurance_prepaid.sql:28-40` instead:
read `pg_get_constraintdef(oid)` from `pg_constraint`, strip a trailing ` NOT VALID`, no-op if the
string already contains the new value, else `DROP CONSTRAINT` and re-`ADD` as
`(EXISTING expr) OR type = 'commission_hold'`. `AccountInsurancePremiumHold`'s own comment
(`ledger/service.go:454-458`) — *"Admitted by 20271068000000"* — is the in-repo statement of that
requirement. `commission_hold` **was** absent from the CHECK, which made this a hard blocker for
any wallet→hold movement rather than a nicety. The migration is applied and proved on the local
dev database: 629 B / 23 values → 665 B / 24 values with `LOST=none`; a second apply leaves it at
665 B with the value occurring once, so the no-op guard holds; and a rolled-back differential
insert shows `commission_hold` and `insurance_premium_hold` both reaching the FK (CHECK accepted
them) while an invented type still violates `ledger_accounts_type_check` (the constraint did not
get widened into a no-op). `bash scripts/ci/check-migration-versions.sh` passes at 775 unique
versions. It is **not** applied to any remote database — see §9 Rollout and rollback.

Capture at completion (once per pool): journal `hold → AccountPaymaxRevenue`, key
`"commission:pool:"+poolID` — the sibling of `settleCashTrip`'s `"cash_fee:<trip>"`, and a pool must
**never** also hit `settleCashTrip`; the completion path chooses one, asserted by T09.
Release (withdrawal, decline, expiry, cancellation, driver replacement):
`ledger.PostReversal(ctx, driverWallet.ID, hold.ID, delta, "trip:"+tripID+":release:"+seq, "release:pool:"+poolID+":seq:"+seq)`.
Participants' fares ride the existing settlement rail: one settlement per participant, driver
destination, `payment_method` preserved; cash records direct collection with **no** digital credit
(brief §118). Every reference is unique per (pool, operation); retries return the existing result
(`ledger.EntryByKey`).

### 5.1 Rules the ledger survey forced into the design

* **No existing balance reader nets a hold.** The authoritative projection
  (`ledger/repository.go:127`) is `SUM(CASE WHEN type IN ('CREDIT','REVERSAL_DEBIT') THEN +amount
  ELSE -amount END)` over `ledger_entries`; `GetBalanceAcrossUserPots` (`:602`) and
  `public.wallet_balance.available_kobo` are reporting-only and
  `GetBalanceAcrossPots` is documented as "must never gate a debit". So a reservation must be a
  **real journal movement** into a hold account, which is what makes the balance correct by
  construction instead of requiring every reader to learn a new subtraction. New standing account
  `AccountCommissionHold AccountType = "commission_hold"`, declared beside
  `AccountInsurancePremiumHold` (`ledger/service.go:454-458`), whose comment is the in-repo
  precedent for "money parked, not earned".
  **Scope (D-16):** that requirement is the **cash** rail's, where the commission is collected from the
  driver and the hold must exist before the ride. On the wallet/escrow rail the platform's cut is
  withheld from the escrowed gross at settlement, so `trip_pools.reserved_kobo` stays a reservation
  record and a pledge and no hold journal is written at approval. Both rails obey the invariant that
  makes the sentence true in the first place: a balance is never computed by subtracting a reservation
  column from a read — money moves, or the ledger projection is the answer.
* **The acceptance authority is an in-tx balance re-check, not the feed's read.**
  `driverCanCoverCashFee` (`pool_eligibility.go:338-349`) survives only as a shim over the unified gate,
  and a guard test reddens any production call site it grows back (`pool_eligibility_test.go:324-330`).
  The live pre-filter is `poolEligibility` (`pool_eligibility.go:151`), whose `GetBalance` (`:230`) is
  unlocked — fine for hiding a card, wrong as the thing that commits money. The reservation therefore
  goes through `Service.PostJournalWithGuard` (`ledger/service.go:269`,
  `Repository.PostJournalWithGuard` `ledger/repository.go:459`) with the same tier/debit-cap guard the
  escrow checkout uses, so the balance is re-read inside the advisory lock and the same tx
  (`pool_commission_hold.go:151-158`); `Repository.DebitWithBalanceCheck` (`ledger/repository.go:240`)
  is its single-debit sibling.
* **Never reuse the float helpers.** `math.Round(float64(fare)*pct)` and `BalanceNaira float64`
  exist in neighbouring rails; the pooling package takes no `float` in its money API at all —
  every quantity is `int64` kobo or metres (repo doctrine), which the golden fixture pins because it
  stores integers only.
* **Commission has three existing accounting surfaces** — real Split, a ledger-NIL "earning row"
  recorder (`finance_routes.go:2485`), and a hardcoded 70/30 inside the unmounted `hail` package —
  so pooling writes exactly one capture journal and the recorder stays a *projection* of it. T09
  counts platform-side rows for a trip, not just calls.
* **`ref` discipline:** every pooling ledger reference carries the pool id, never a bare
  `trip:<id>` that the D-13 sweeps would claim.

## 6. Concurrency

One transaction per admission, ordered lock: `pg_advisory_xact_lock(hashtext(poolID))` →
read the pool row inside that lock → conditional UPDATE
`SET seats_taken = seats_taken + 1, state_version = state_version + 1, updated_at = NOW()
  WHERE id=$1 AND state='OPEN' AND seats_taken < seats_total AND state_version = $2` —
0 rows ⇒ `POOL_FULL` / `STALE_VERSION`, no charge. Mirrors `event_transport.go:25`. The advisory lock is
the whole serialisation; no `SELECT … FOR UPDATE` is used (none exists in `pooling_service.go`), because
the CAS repeats every guard and therefore leaves no read-then-write window.
Confirmation (last seat) and A's early close serialise on the same lock, so exactly one transition
confirms (brief §123).

**Corrected 2026-12-21 (WP-G D7): there is no single transaction spanning rows and money, and the
design no longer promises one.** The earlier sentence — "Ledger writes happen inside the same tx …
a failed reservation rolls the membership change back" — is unachievable with the existing money API,
and **no settle-in-existing-tx primitive exists or was added** for the sake of it: `settlement.Settle`
opens its **own** transaction (`settlement/service.go:355-356`, a `SELECT … FOR UPDATE` then
`s.db.Begin(ctx)`) and takes no `pgx.Tx` — the only tx-taking helpers in that package are unexported
(`postPairTx` `:508`, `flipRefunded` `:589`) — and the ledger exports no entry point that accepts a
caller's transaction either (`ledger/service.go:269`). The live booking path already separates the two —
`mobility_service.go:166` calls `s.escrowCheckout` **before** `mobility_service.go:197` `s.db.Begin`,
with `refundOnFailure` (`:184-189`) as compensation and the trip INSERT wrapped by it (`:213-214`).
So the rule is: **one transaction for admission; compensation plus the exception queue across the
money boundary** — which is what shipped. `poolTx` (`pooling_service.go:1507-1523`) takes
`pg_advisory_xact_lock(hashtext(key))` at `:1476` before it reads anything, and `JoinPool` (`:2487`) does
the seat CAS (`:2562-2570`), the `reserved_kobo` record (`writePoolReservation` `:2811-2820`), the PENDING
participant row, the invite spend and both audit writes inside that one tx. Only the journal sits outside
it: `applyPoolReservation` (`:3374`) → `reserveCommission` (`pool_commission_hold.go:95`) →
`PostJournalWithGuard` (`:151-158`). When anything after the journal fails, the tx rolls back and
`undoPoolHold` (`pooling_service.go:2919`, called at `:2672` and `:3307`) reverses the hold through `releaseCommission`'s
`PostReversal` key path (`pool_commission_hold.go:261,284`) — one key per reversal, so a retried undo
converges on one effect; a failed undo is marked, not swallowed
(`markPoolCompensationFailed` `pooling_service.go:2951`, which writes the `pool.compensation_failed` row that becomes the
Operations → Needs attention item) rather than being reconciled by a route (see §4 — deliberately no
`POST /admin/transport/pools/{id}/reconcile`). This is what ADR-PR1303 records and what the contract's
402 responses describe (a refusal voids the participant row and returns the seat). Wallet-change
invalidation bumps `state_version`
through the existing React Query refetch pattern (never `setQueryData` on money).

**Discovery must carry `state='OPEN'` in the query text.** Proven in §3.1: without that predicate the
planner abandons `trip_pools_open_geog_ix` and seq-scans the table. A single `ListNearbyPools`
helper owns the SQL so no caller can accidentally widen it, and WP-C's test asserts the helper's
`EXPLAIN` names the index after seeding (the same recipe as `/tmp/ride/geo-proof.sql`, so a future
index edit that breaks the predicate shows up as a red test rather than a slow query in prod).

## 7. Flags

Backend `FEATURE_RIDE_POOLING_ENABLED` (default false, gates route mounting **and** the driver
accept-sharing action), `FEATURE_RIDE_POOLING_SHADOW` (log-only eligibility),
`FEATURE_RIDE_POOLING_DISCOVERY` (nearby search). Mobile `EXPO_PUBLIC_POOLING_USE_MOCK` — must be
explicitly `false` in `.env.production` or `npm run check:env-mocks` fails (04-mobile §4.1 trap:
`mockPolicy.ts:26-32` makes every mock flag inert when `EXPO_PUBLIC_APP_ENV` is staging/prod).
Admin: `featureFlags` entry mirroring `transport()`. Per-plane parity is checked by **two guards that
exist in this repo** (corrected 2026-12-21 per WP-G D8 — the "per-service contract guard from PR #1274"
is not in this tree; only `design.md` itself mentioned it):
`scripts/ci/check-prod-flag-parity.sh:19-20`, which compares
`frontend-web/config/production-module-flags.env` against `frontend-web/src/lib/feature-flags.ts`, and
`backend/internal/modules/envflag_contract_test.go:1-11` (AUD-OPS-001), which requires every
`platform_modules.env_flag` to name a flag the backend actually reads — its `envReadRe` is at `:27`,
and six rows already drift, so a new flag must be *read* somewhere in Go or it reddens this test.
The conclusion stands: these names go to the **Go backend** service, not the BFF, and vice versa.

Registry facts (verified offline by the contracts survey): the DB-side registry is
`platform_modules`, seeded in `supabase/migrations/20261210000000_platform_module_registry.sql:96`
with the transport row already present (`'transport', 'Transport', 'mobility',
'FEATURE_TRANSPORT_ENABLED', …`), the Go mount reads flags from `backend/internal/config/config.go`,
the BFF mirror is `frontend-web/src/lib/feature-flags.ts`, and the ops kill switch is a raw
`os.Getenv(envFlag) == "true"` (`prod-module-flags.yml:16`). A new `env_flag` value must be a flag
the backend actually reads — `backend/internal/modules/envflag_contract_test.go` fails otherwise, so
`FEATURE_RIDE_POOLING_ENABLED` needs a `config.go` field **in the same PR** as any
`platform_modules` row. Adding pooling to the registry is not required for phase 1 (it rides the
`transport` module); it is required before any admin screen lists it as its own module.

Offline gates that must pass in the worktree (each verified runnable):
`bash scripts/ci/check-migration-versions.sh`,
`python3 scripts/ci/check-sql-param-order.py supabase/migrations`,
`bash scripts/ci/check-prod-flag-parity.sh`, `bash scripts/check-client-secrets.sh`,
`bash scripts/ci/check-live-db-gate.sh`, `python3 scripts/ci/check-simulated-writes.py`,
`node scripts/ci/check-rn-env-plane.mjs`, and from `backend/`:
`GOPROXY=off go build ./... && GOPROXY=off go vet ./...` plus
`go test ./internal/handlers -run 'TestOverviewSpecs|TestAdminOverview' -count=1`.
`frontend-admin` and `frontend-web` have **no `node_modules` in this worktree**, so their gates need
the symlink recipe from the main checkout before anyone claims a type-check ran.

## 8. Tests

Fixture: `contracts/fixtures/ride-pooling-golden.json` (generated by
`node /tmp/ride/gen-golden.mjs`, cross-validated against prose §2 and §4 — all rows MATCH).

Second fixture, added because "reproduce the checksum" was not yet executable: the checksum
`1488749885` came from a `mulberry32(20261221)` stream *inside the generator*, so a Go test could not
reproduce it without re-implementing a JS PRNG and the generator's skip semantics. `node
/tmp/ride/gen-sweep.mjs` therefore emits `contracts/fixtures/ride-pooling-sweep.json` — all 1,000 cases
with their inputs and expected `primary` / per-joiner `base,bonus,due` / `shareSum` / `dueSum` / `fee` /
`gross` / `net`, plus the checksum formula in `meta`. Its own self-check passed on generation:
`ok=1000 err=0 empty=0 checksum=1488749885`, i.e. the per-case rows reproduce the aggregate already
recorded in `ride-pooling-golden.json:sweep.checksum`. WP-A replays the rows (per-case equality, not an
aggregate alone, because two wrong tie-breaks can cancel in a sum) and recomputes the aggregate.

The "Concrete test" column was written before the implementation existed, so several identifiers in it
are planning names. Every merged name below was taken from `grep -h '^func Test' <file>` and
`grep -oE 't.Run\("[^"]+"' <file>` on this branch; the mapping from planning name to merged reality
follows the table, and the three cases with no merged counterpart are named instead of approximated.

| Brief ID | Concrete test | Where |
|---|---|---|
| — | `TestQuote_GoldenFixture` replays every `quotes[]`/`matrix[]` case incl. `primary+Σbase === solo`, `gross === primary+Σdue`, `net === gross-fee`, A bonus 0 | `internal/transport/pooling/quote_test.go` (pure, offline) |
| — | `TestQuote_RoundingChecksum` asserts `1488749885` over the 1,000 seeded cases | same |
| T01 | `TestLiveDB_SoloLifecycleUnchanged` + older-client payload has `pooling:null` | `internal/transport` live-DB suite |
| T02 | `TestLiveDB_EligibilityBoundary_OneKoboShort`, `_Exact`, `_AfterTopUp`, `_UnknownBalanceFailsClosed` across **every** channel (feed, home, offers, ws, direct accept) | `pooling_eligibility_live_db_test.go` |
| T03 | `TestLiveDB_ConcurrentAcceptances_SingleHoldWins` (two txs, one wallet, funds for one) | `pooling_hold_live_db_test.go` |
| T04 | `TestPoolRejections` table test: invite-before-consent, expired, duplicate request, wrong driver, unauthorised close — assert zero ledger rows and zero membership rows | unit + live |
| T05 | `TestRouteCompatibility`: reversed, zero-length, outside-span, 500 m offset boundary, cumulative-detour breach, re-evaluate after another join | `pooling_route_test.go` |
| T06 | `TestLiveDB_LastSeatVsEarlyClose` — exactly one `CONFIRMED`, one bill | live |
| T07 | `TestGoldenPoolTrace` replays `poolTrace` + `withdrawal` steps (holds 50000→55000→58000→**55000**) | pure |
| T07w | `TestWithdrawAfterConfirmReleasesExcessAndRequiresConsent` — the D-7 divergence | live |
| T08 | `TestLiveDB_FailedReservationLeavesStateConsistent`, driver replacement releases old hold then re-gates | live |
| T09 | `TestLiveDB_CashAndDigitalSettlement_OneCommissionDebitEach`, replay of duplicate callbacks is a no-op | live |
| T09b | `TestLiveDB_SettlementNamespacesDisjoint` — after a 3-joiner pool completes, the `trip:<id>%` sweep sees only A's row and the `pool:<id>%` sweep sees only the joiners; Σ platform amounts == `trip_pools.commission_locked_kobo`; re-running the completion path adds no row. **Per D-13's six sites, also assert the earnings read specifically:** the `dispatch.go:377-381` driver-earnings query (which matches `('trip:'\|\|t.id) = s.reference OR s.reference LIKE ('trip:'\|\|t.id\|\|':%')`) must report the pooled commuter's fare **zero** times in A's earnings, and `stuckTripSelect` (`service.go:715-724`) must not see a `pool:` row. A prefix mistake there silently inflates a driver's paid total, which no other test catches | `pooling_settlement_live_db_test.go` |
| T10 | `TestFlagOffMidFlight` + WS reconnect dedupe | live + `test:modules` |
| Mobile | `poolingShare.test.ts` asserts shares equal server values and forbids client arithmetic; a guard test greps `app/mobility/**` for `/`, `*`, `reduce` over `*Kobo` outside `*.mock.ts` | `npm run test:mobility` |
| Admin | Vitest over the same fixture for the pool review screen | `frontend-admin` |
| Grant | `pinTables` (`internal/transport/pin_tables_postgrest_lockdown_live_db_test.go:65`) watches both pooling tables — `trip_pool_participants` at `:135`, `trip_pool_invites` at `:163`, added with the feature commit `9af64ed9b` | live |
### 8.1 Planned name -> merged reality (measured on this branch)

| Planned in the table above | Merged identifier and file | Status |
|---|---|---|
| `TestQuote_RoundingChecksum` | `TestSweep_RoundingChecksum` and `TestChecksumRound_MatchesTheRecordedFold`, `internal/transport/pooling/sweep_test.go` — the constant `1488749885` occurs there | renamed, exists |
| T01 `TestLiveDB_SoloLifecycleUnchanged` | no test of that name; the invariant rides on `TestPoolRoutesRefuseWhilePoolingIsOff` and `TestRidePoolingViewStaysMountedWhenOff` (`pool_handler_test.go:180`), `TestRidePoolingDiscoveryFlagIsIndependent` (`app/ride_pooling_routes_test.go`), `TestEligibilityMode_ShadowNeverRelaxesASoloChannel` (`pool_eligibility_test.go`), and the pre-existing transport suites untouched (whole-backend rc 0, ledger E48) | covered by other means |
| T02 `TestLiveDB_EligibilityBoundary_*` (one kobo short / exact / top-up / unknown) | `TestCommissionRequirement_DeltaRule`, `TestDecideCommission_BalanceEqualityIsEnough` (the exact case), `TestDecideCommission_NegativeWalletFailsClosed`, `TestDecideCommission_FailsClosedOnUnknownBalance`, `TestDecideCommission_ReservedCoversTheCommission`, `TestPoolEligibility_FailClosedWithoutLedger`, all in `pool_eligibility_test.go` | renamed, exists |
| T03 `TestLiveDB_ConcurrentAcceptances_SingleHoldWins` (two txs, one wallet) | no two-transaction race test. Nearest: `TestLiveDB_PoolCommissionHoldRail` subtests `cash rail holds, replays, releases and captures` (replay idempotence, not concurrency) and the one-statement seat freeze at `pool_driver_service.go:214-226` | **G-2 gap** |
| T04 `TestPoolRejections` | `internal/transport/pooling/rejections_test.go`: `TestRejections_GoldenMapping`, `TestRejections_HarnessRefusals` with subtests `accept_by_wrong_actor`, `join_before_driver_agrees`, `self_join_and_duplicate`, `fifth_passenger_seats4`, `insufficient_commission_on_accept`, `depart_while_open_and_close_by_driver`, `leave_after_confirm`, `cancel_twice_is_idempotent` | renamed, exists |
| T05 in `pooling_route_test.go` | `internal/transport/pooling/route_test.go`: `TestRoute_Geometry`, `TestRoute_GeometryRefusesTheQuoteToo`, `TestRoute_OffsetBoundary`, `TestRoute_CumulativeDetourBreach`, `TestRoute_StopOrder`, `TestRoute_AssessRouteRefusesBadManifest`, `TestRoute_JoinWindow` | file renamed, exists |
| T06 `TestLiveDB_LastSeatVsEarlyClose` | split: pure `checkLastSeat` (`pooling/rejections_test.go:221-234`, `INVALID_STATE` note at `:595`) and live `TestPoolExpirySweep_LiveDB` / `TestPoolReceiptWrittenOnce_LiveDB` (`pool_sweep_live_db_test.go`) | renamed, exists |
| T07 `TestGoldenPoolTrace` | `TestGoldenPoolTrace` in `internal/transport/pooling/rejections_test.go` | exists |
| T07w `TestWithdrawAfterConfirmReleasesExcessAndRequiresConsent` | withdrawal half exists as `TestGoldenWithdrawal`; the consent-before-re-confirm requirement has no test (see D-7 / G-1) | **partly missing** |
| T08 `TestLiveDB_FailedReservationLeavesStateConsistent` | `TestStrandedEscrowGuard_LiveDB`, `TestStrandedSweepKeepsGoingAndScopesByAge`, `TestPoolSettlementRefusesWithoutEscrow` (`pool_sweep_live_db_test.go`) | renamed, exists |
| T09 `TestLiveDB_CashAndDigitalSettlement_OneCommissionDebitEach` | `TestLiveDB_PoolCommissionHoldRail` subtests `escrow rail moves nothing` and `capture books the hold to revenue once`; `TestPoolingLegsAreExactlyTheFixedLegs` (`internal/finance/settlement/pooling_split_test.go`) | renamed, exists |
| T09b `TestLiveDB_SettlementNamespacesDisjoint`, incl. "the dispatch earnings query reports the pooled fare zero times" | `TestPoolLegReferencesStayOutOfTheTripNamespace` and `TestPoolLegsIdentity_OverReferenceSweep` (`pool_settlement_test.go`), `TestPoolLegs_NeverEnterTheSettlementsTable` (`pool_eligibility_test.go`). The SQL-level earnings-read assertion the row demanded was NOT written; the merged guard reads source instead — `pool_eligibility_test.go:317-340` fails if `dispatch.go` loses an eligibility tag or its `s.poolEligibility(` count moves off 2 | mechanism differs, recorded |
| T10 `TestFlagOffMidFlight` + WS reconnect dedupe | flag-off: `TestPoolRoutesRefuseWhilePoolingIsOff`, `TestPoolEligibility_PoolChannelRefusesWhileFeatureOff`, `TestAdminUserModulesRoute_AbsentWhenPoolNil`. **No reconnect-dedupe test exists** — the logic lives untested in `useTripRealtime.ts` / `useTripTracking.ts` | **G-3 gap** |
| Mobile `poolingShare.test.ts` | `poolingShares.test.ts` (plural) plus `poolingNoClientMath.test.ts` as the client-arithmetic guard | typo corrected |
| Admin "Vitest over the same fixture for the pool review screen" | six specs, and all six now execute here: with official Node v22.24.0 installed in a user prefix, `feature-flags` 4 + `poolMath.golden` 8 + `poolingAdmin.drift` 7 + `poolingAdminService` 9 + `poolingFlag` 5 + `VoidPoolDialog` 7 = **40 tests / 40 pass** (`/tmp/ride/admin-pooling-6files-node2224.log`), and the whole package runs too — **1,174 passed of 1,180 across 116 files**, whose six failures reproduce identically on `origin/main 0492c6352` (ledger E59). The earlier "cannot run on this machine at all" was this host's v22.14.0 reporting `process.versions.zstd: null`, which is what kills undici 8.12.3 at require time — an environment floor, not a property of the specs. `VoidPoolDialog.test.tsx` is additionally mutation-proved: a 7-mutant census kills 6 (the reason guard, both SETTLED paths, the 409 branch, the `stateVersion` argument behind the `Idempotency-Key`, the released-kobo display) and the survivor is a guard unreachable from the DOM while the button is disabled (E60). **No CI lane executes any of them on `main`** until open PR #1298 (E50) | exists, unenforced by CI, all six measured locally and the dialog guards proven non-vacuous |
| Grant `pinTables` | `pinTables` at `internal/transport/pin_tables_postgrest_lockdown_live_db_test.go:65`, watching `trip_pool_participants` at `:135` and `trip_pool_invites` at `:163` | exists |

Three gaps therefore survive on this branch and are stated rather than smoothed: **G-1** consent-gated
re-confirm is untested, **G-2** there is no two-transaction concurrent-acceptance test, **G-3** the
mobile WS reconnect dedupe is untested. None of them is user-visible while `FEATURE_RIDE_POOLING_ENABLED`
is off, and all three belong to whoever turns it on.


Minimum honest mobile gate: `typecheck` + `test:mobility` + `test:modules` + `check:env-mocks`, then
`CI=1 npx playwright test tests/e2e/modules/mobility.spec.ts` (the `CI=1` prevents attaching to a
sibling worktree's Metro — 04-mobile §8.4). What CI actually runs today, from
`grep -n typecheck-command .github/workflows/ci.yml`: `npx tsc --noEmit -p tsconfig.json` at `:127`,
`npm run test:modules` at `:144`, and — added in this PR — `npm run test:mobility` at `:216`, which
went `COMPLETED/SUCCESS` on head `5d19e538b`. So steps 1–3 of the gate are enforced. Step 4 is not:
`grep -rn "check:env-mocks" .github/workflows/` finds nothing, and locally that script exits 1 in a
worktree simply because `.env.production` is git-ignored. The Playwright mobility spec likewise runs
only where someone invokes it.

The backend lane's own anti-skip guard is narrower than its name suggests, and this PR must not be
read as if pooling were covered by it (ledger E58). Step 10, "Prove the live-DB suites actually ran",
runs `go test ./tests/fx/... ./tests/marketplace/... ./internal/savings/... -v -run 'TestLiveDB_'`,
so it certifies three packages and prints `live-DB canaries executed: 58 passed` — the same 58 that
`main` prints, on a commit that touches none of them. What actually carries the pooling live-DB claim
is the combination of: step 6 applying all four of `20273000000000`–`20273000000003`, step 9's non-verbose
`go test ./... -p 1 -count=1` going green with `TEST_DATABASE_URL` set in that job, the fact that the
13 pooling test files contain only five `t.Skip` sites and exactly one of them is the empty-env check,
and a local run against the same image that yields 1,219 PASS / 0 SKIP with the env set and 48 SKIP
lines across 12 tests without it. Widening step 10 to `./internal/transport/... ./internal/handlers/...`
would make the guard say what it claims — deliberately left out of this PR, since changing a shared
gate belongs in the hygiene lane that owns it.

## 9. Rollout and rollback

Backfill: none needed — absence of a `trip_pools` row *is* "solo", so every existing ride is solo by
construction. Sequence: (1) merge migration + pure math + fixture with flags off; (2) shadow mode on
staging, reconcile hidden-offer reasons against current dispatch; (3) enforce eligibility (cash) in
staging; (4) pilot pooling for supported vehicles/client versions; (5) enable pooling in prod with
monitoring on approval time, hidden offers by reason, hold failures, outstanding holds, settlement
discrepancies. Stop new shared bookings on discrepancy, finish or cancel active trips, reconcile.
Rollback = flip `FEATURE_RIDE_POOLING_ENABLED=false` (routes unmount, live pools drain through
`SETTLED`/`CANCELLED`, holds release via the reconcile job); the migration is never dropped — it is
additive and forward-only. Wallet enforcement stays on.

## 10. Work packages (file ownership for the swarm)

Owner = the only agent allowed to write the path. Shared artifacts (design, migration,
`transport.openapi.yaml`, fixture, flags list, ADR) are mine; implementers open tickets in
`/tmp/ride/requests/*.md` instead of editing them.

| WP | Surface | Files | Depends on |
|---|---|---|---|
| A | backend: pure `pooling` package — quote math, route checks, error codes, replay harness | `backend/internal/transport/pooling/**` only | design |
| B | backend: unified eligibility + reservation/capture/release, solo cash first | `service.go` (`driverCanCoverCashFee`→`poolEligibility`), `dispatch.go`, `ws_tracking.go`, `home` | A |
| C | backend: pool lifecycle + invites + route checks + concurrency | new `pooling_service.go`, `pooling_handler.go`, routes in `finance_routes.go` | A, B |
| D | backend: settlement/receipts per participant + admin overview row + reconcile job | `settlement` call sites, `admin.go`, `overviewSpecs` | C |
| E | mobile: `pooling.api.ts`, `usePooling`, rider share screens, driver admission | files listed in 04-mobile §10 | A contract |
| F | admin portal: pool monitoring + Needs-attention row + fare-rule review | `frontend-admin/**` per 05 report | A, D |
| G | docs: ADR (numbered at PR time), runbook, rollout notes | `docs/adr/ADR-PR<n>-ride-pooling-commission-hold.md` | — |

PR size discipline: A+B are the gate-breaking pair and stay under 400 lines each by splitting the
migration (A1) from the math package (A2) if needed.

## 11. Product questions — resolved with working defaults, or still blocking

Q1, Q3 and Q4 were blocking the build, so they now carry an implemented default instead of an
answer in the future tense. Each default is a *config* or a *stored column*, so changing the verdict
after launch is a flag flip or a row update, not a migration.

1. **Cash-only hold (D-4) — resolved, kept.** Commission for escrow-funded participants is already
   carved by the existing settlement `Split`, so holding the driver's wallet for those trips would
   collect twice (a T09 violation). Pooling reserves the driver's wallet only where the driver
   really bears the fee: cash-funded participants. `FEATURE_RIDE_POOLING_SHADOW` exists precisely so
   the alternative can be measured on production traffic before anyone commits to the bigger change
   of re-basing every solo ride's settlement.
2. **Seat meaning (D-9 / D-17) — the code answered the question, ops still owns the number.** The
   first draft of this item assumed `vehicles.capacity` was a trustworthy server value. It is not:
   `AddVehicle` stores the client's `req.Capacity` verbatim (`onboarding.go:75-78`, only `<=0 → 4`),
   the column CHECK allows `1..60`, and no fare or dispatch code reads it: its only readers are the
   admin display SELECT (`admin.go:196-221`, `:198`) and the one-time seat ceiling taken when the pool
   opens (`poolVehicleCapacity` `pooling_service.go:1622-1641`, called once from `PoolConsent` `:1784`) —
   there is **no** admin write path for it; `SetVehicleStatus` (`backend/internal/transport/admin.go:223-242`) touches status, inspection and
   insurance alone (`admin.go:231-236`, WP-G D2). So the built rule is D-17's `min(server class default, capacity_raw)`, which
   makes a client value able to *lower* a ceiling but never raise one. What remains open is only the
   per-category default itself (is an "xl" 6 passenger seats or 6 including the driver?), and
   `capacity_raw` / `capacity_includes_driver` on every pool exist so a corrected answer can be
   replayed against history rather than guessed at. Nothing ships enabled until ops signs the table.
3. **The full-pool cost inversion — resolved as a disclosure rule.** `all_equal_full_route` is
   correct per the brief (A's share shrinks with S; joiners pay initial + 20%), but a commuter can
   pay more pooled than the arithmetic suggests. Every pool quote response therefore carries
   `soloReferenceKobo` — the same-route solo price the rider would pay without the pool — and the
   join screen must render it next to `dueKobo`. The server owns both numbers; the client never
   computes either.
4. **Detour limits — resolved as defaults, per pool.** 500 m per-stop offset and 300 s cumulative
   (the brief's fallbacks) are the column defaults `max_detour_m` / `max_detour_s`, so a dispatcher
   or a later routing adapter can set them per pool without a migration. Confirm against the live
   maps adapter's own limits before enablement.
5. **Wait timeout — still open, working default.** `join_deadline_at` defaults to
   `min(10 min, driver ETA to A's pickup − 3 min)` so a pool cannot stay OPEN past the moment the
   driver must leave. Needs a product value; the cap lives in one `pooling` constant.
6. **External-payment trips (D-14) — needs a yes/no.** Phase 1 refuses to pool a trip whose checkout
   already went to Paystack, because that fare cannot be re-based server-side (frozen intent quote,
   `adjustEscrow` → 409). Wallet/escrow and cash trips pool normally. Accept the narrower launch, or
   fund a re-quote flow on the external rail.
