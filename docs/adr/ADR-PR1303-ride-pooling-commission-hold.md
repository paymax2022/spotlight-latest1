# ADR-PR1303: One trip, many passengers — pooling rows beside the live fare, with a rail-scoped commission hold

> **Numbered after the PR that carries it, per `docs/adr/ADR-000-template.md` and**
> `.github/workflows/adr-guard.yml:91`, which accepts only `^ADR-PR[0-9]+-` and `:111` rejects a
> file whose number is not the open PR's. `adr-assign.yml:1-35` may rewrite `ADR-PR1303` to a
> sequential `ADR-0NN` on merge; the token is unique precisely so that rewrite stays mechanical.

**Status:** Proposed (accepted in design; implementation landing) · **Date:** 2026-12-21 ·
**Area:** transport / finance ·
**Design:** `docs/superpowers/specs/2026-12-21-ride-sharing-pooling-design.md` ·
**Ops:** `docs/devops/ride-pooling-runbook.md` ·
**Evidence:** `docs/superpowers/specs/2026-12-21-ride-sharing-pooling-evidence.md`

This record covers the decisions that are expensive to undo: schema ownership, settlement
reference namespaces, where commission money moves, and what happens when money and seat
admission cannot share one transaction. It does not restate the design doc — the design says
*what* was decided, this says *why it could not have been otherwise*, and the runbook says
*how to operate it*.

Every section here has been read back against the merged code (`9af64ed9b` and the follow-up grant
`92ca6535d`); the earlier **as-designed — reconcile against the merged code** marks are retired, and
where a claim still describes work not done it says so in plain terms. Statements about test runs cite
the evidence ledger or a CI log rather than asserting a green badge.

## Context

The live ride path is old, money-bearing and single-passenger by construction:

| Fact | Where |
|---|---|
| A ride is one row in the **legacy** `trips` table, written by `Service.RequestRide` | `backend/internal/transport/mobility_service.go:203-208` (the INSERT, called at `:209-212` with its own `refundOnFailure` compensation at `:184-189`, applied at `:214`); mount at `backend/internal/app/finance_routes.go:2547`, `:2560` inside `if cfg.FeatureTransportEnabled` (`:2400`…`:2877`) |
| `trips.fare_kobo` is `BIGINT NOT NULL CHECK (fare_kobo >= 150000)` | `supabase/migrations/20260616290000_transport.sql:27` — released, in production |
| `trips` carries a two-dimensional status: `status` (`:28-29`, same file) and the later `phase` ladder | `supabase/migrations/20260623000000_transport_mobility.sql:28-30` |
| The driver's commission is carved from **escrow** on digital trips and debited from the **driver wallet** on cash trips | `backend/internal/finance/settlement/service.go:392-397` vs `backend/internal/transport/service.go:1227-1265` |
| Existing money sweeps match by reference prefix, not by id | six sites, see §D-13 |
| Every balance in the ledger is a projection of `ledger_entries`, never a column | `backend/internal/finance/ledger/repository.go:127-131` |
| Handover-secret tables hold zero client grants, by policy | `docs/adr/ADR-PR858-pin-tables-postgrest-lockdown.md`, enforced by `backend/internal/transport/pin_tables_postgrest_lockdown_live_db_test.go:65` |

Pooling has to be added without changing any row in that table for existing rides.

## Decision

### D-2 — One trip header, one driver; passengers are child rows

A pooled ride keeps exactly one `trips` row and exactly one `trips.driver_id`
(`20260616290000_transport.sql:24`). Each extra commuter is a
`trip_pool_participants` row, and the header's `fare_kobo` stays the original quoted fare F.

**Why the per-person share cannot live on the header.** The released CHECK
`CHECK (fare_kobo >= 150000)` (`:27`) means a ₦1,400 seat share (140000 kobo) is rejected by
Postgres on write. That is not hypothetical: it is the constraint that already produces the
orphaned-escrow shape pinned by
`backend/internal/transport/request_ride_orphan_escrow_live_db_test.go:51-55`
(`TestLiveDB_RequestRide_BelowDBFareFloorRefundsInsteadOfOrphaning`). Relaxing it would be an
`ALTER TABLE … DROP CONSTRAINT` on the column every fare in the module is measured in — which
the additive-only migration guard refuses outright
(`.github/workflows/_reusable-migration-guard.yml:125`).

Executed proof: applying the migration and inserting `fare_kobo = 140000` into `trips` in a
rolled-back transaction yields `rejected by constraint trips_fare_kobo_check` (evidence ledger
E10). So the child-table shape is forced by a constraint, not chosen for tidiness.

**Why "no pool row" is the whole backward-compatibility argument.** Absence of a
`trip_pools` row *is* "solo". No backfill, no default flip, no dual write: every existing
booking is solo by construction, and older clients that ignore the additive
`pooling: null` field are unaffected. `trip_pools.trip_id` is unique
(`20273000000000_transport_trip_pooling.sql:104-105`), so a trip can never acquire two pools.

### D-3 — Pool state is a separate column; `trips.status` and `trips.phase` are not widened

`trip_pools.state ∈ (OPEN, CONFIRMED, IN_TRIP, SETTLED, CANCELLED)`
(`…trip_pooling.sql:47-48`). Nothing was added to the two released CHECK ladders on `trips`.

**The cost this avoids.** Widening a released CHECK is a destructive edit under the CI guard,
and — more to the point — every existing reader would have to learn new branches at once.
Measured in this worktree: **25** lines branch on `trips.status`/`trips.phase` across the **6** non-test
files under `backend/internal/transport/` that touch `trips` — `service.go` 7
(`:342,:382,:394,:473,:475,:719,:1007`), `admin.go` 6 (`:49,:50,:95,:249,:284,:295`), `dispatch.go` 5
(`:82,:137,:220,:237,:238`), `mobility_service.go` 5 (`:277,:303,:304,:424,:589`),
`pooling_service.go` 1 (`:1732`), `ratings.go` 1 (`:24`). A site is a SQL predicate against a ladder
value (guarded conditional UPDATEs included) or a Go `==`/`!=`/`switch`/`canTransition` on one;
comments, unguarded writes, other tables' status columns (`fare_offers`, `bus_tickets`, `towing_jobs`,
scheduled bookings) and `_test.go` are excluded, because tests assert the ladders instead of depending
on them. Design §D-3 carries the same measurement. The conclusion it supports is unchanged, and the
direction of the error matters — a separate state column means the true number of affected readers is
irrelevant to correctness.

The two ladders do interact, and the mapping is part of the decision, reconciled against the merged
code: a pool row is created by `PoolConsent` (`pooling_service.go:1758`, pool INSERT at `:1861`) and the only
trip-ladder gate on that path refuses terminal phases — `switch t.Phase` at `:1732-1734` answers
`POOL_STATE_CONFLICT` for `completed`/`cancelled`/`no_show` — so consenting **before** a driver is
assigned is allowed, not forbidden. `CONFIRMED` has exactly two writers — the last-seat approval
(`pooling_service.go:3319`, inside `DecidePoolRequest`) and `confirmPoolTx` (`:3654`), reached only from
`ClosePool` (`:3599`) — while `CANCELLED` is written by `cancelPoolTx`
(`:3769`, `SET state='CANCELLED'` at `:3775` — called from `WithdrawFromPool` `:3462`, `ClosePool`
`:3601`, the driver's decline `pool_driver_service.go:409` and the admin void `admin_pooling.go:1082`)
and by the expiry sweep's own write (`pool_settlement.go:601`, inside `expireStalePools` at `:557`),
`SETTLED` by `settlePoolMirror` (`pool_settlement.go:526`, `SET state='SETTLED'` at `:529`). **`IN_TRIP`
acquired a writer after this decision was first written**: `VerifyParticipantPin`
(`pool_driver_service.go:455`) verifies the handover PIN through `checkPin` (`:495`) and then moves the
pool on `markPoolInTrip` (`:535`) → `casPoolInTrip` (`:566`, `SET state='IN_TRIP' … WHERE id=$1 AND
state='CONFIRMED'` at `:569-570`). It is still read rather than written by settlement —
`poolSettleOwns` (`pool_settlement.go:422`) against the list at `:416` — which is the point D-3 was
making: the pool's state column exists, is legal, and is now driven by a real edge, not by hand.

One operational consequence is worth stating here rather than only in the runbook: because
pool state is independent, **turning pooling off does not cancel anything in flight**. Live
pools drain to `SETTLED`/`CANCELLED` on their own terms (runbook §6 step 3).

### D-13 — `trip:` and `pool:` are settlement namespaces, and the boundary is correctness

The existing completion path does not settle one settlement by id; it sweeps by reference
prefix and settles every hit with a single driver/platform `Split`:

1. `backend/internal/transport/service.go:524` —
   `SELECT id FROM settlements WHERE reference LIKE $1 AND status='escrowed'` bound to
   `"trip:"+t.ID+"%"`, driven into `s.settlement.Settle` at `:538-542`;
2. `backend/internal/transport/mobility_service.go:367` and `:374` — the rider-facing "held"
   sum, so a prefix collision would start displaying other commuters' money;
3. `backend/internal/transport/mobility_service.go:457` — the refund sweep;
4. `backend/internal/transport/service.go:715-724` — `stuckTripSelect`, which joins
   `settlements s ON s.reference LIKE 'trip:' || t.id || '%'` for the reconciler;
5. `backend/internal/transport/dispatch.go:377-381` — driver earnings
   (`Earnings`, `:366`), joining
   `ON ('trip:'||t.id) = s.reference OR s.reference LIKE ('trip:'||t.id||':%')`, with the fee then
   re-derived in float at `:382` (`int64(math.Round(float64(gross) * comm.PlatformPct))`);
6. and the tip already lives inside the namespace: `ratings.go:70`
   `tipRef := "trip:" + tripID + ":tip"`.

Design §D-13 counts these same **six**; its first draft said four and undercounted the blast radius.
The count is recorded here because the fix is the same and the risk is larger than one sweep implies:
a pooled participant row written as `trip:<tripID>:p:<participantID>` would be swept by the *solo*
completion path and settled with A's driver split, charging one driver the platform's cut for
three commuters — and the earnings read at `dispatch.go:377-381` would report the pooled commuter's
fare twice.

Decision therefore:

* A's own fare keeps the untouched reference `trip:<tripID>`
  (`backend/internal/transport/service.go:308`), so a pool that never gains a joiner settles
  byte-identically to today;
* every participant settlement lives in `pool:<poolID>:p:<participantID>`
  (`contracts/transport.openapi.yaml:409`), outside the swept prefix by construction;
* the pooling completion path owns `pool:` with its own sweep and its own per-participant
  `Split`, and the two sweeps are asserted disjoint.

Namespace choice is cheap to make now and unrecoverable later: once a row is written under the
wrong prefix, the fix is a data migration over `settlements` — the one table money sweeps
against.

### D-16 — Eligibility and the hold are rail-scoped, because the two rails fail differently

The brief's model (passengers pay the driver, the platform bills the driver's wallet) matches
only the **cash** rail in this codebase.

* **Wallet / escrow pools.** The platform's cut is withheld from the escrowed gross *at
  settlement* as D-15's `ServiceFeeKobo` fixed leg
  (`settlement/service.go:392-397` posts escrow → revenue with key `idem+":commission"`).
  Demanding a driver wallet balance here would collect the fee twice, so
  `requiredKobo = 0` and `eligibility.holdRequired = false`. `trip_pools.reserved_kobo` on this
  rail is a **record** — a per-pool tally for the delta rule and for support
  (`…trip_pooling.sql:71-75`, `CHECK (reserved_kobo >= 0)`) — not a balance and not a ledger
  movement.
* **Cash pools.** `settleCashTrip` (`backend/internal/transport/service.go:1227-1265`) runs **after**
  completion and deliberately bypasses the gated debit: `:1257-1261`, whose own comment reads
  "Deliberately plain Debit (not DebitGated)". Its only pre-check,
  `driverCanCoverCashFee`, is a shim over the unified gate
  (`backend/internal/transport/pool_eligibility.go:338-349`), and the gate reads
  `s.ledger.GetBalance` with no lock (`pool_eligibility.go:230`). An
  insolvent driver therefore creates an **unsecured debt** — the platform's fee becomes a
  receivable nobody promised.

  Pooling on this rail moves
  `max(0, commission − reserved_kobo)` from the driver wallet into the commission-hold
  standing account **at approval**, through a guarded posting primitive that re-reads the
  balance inside the wallet advisory lock and inside the same transaction —
  `ledger.Service.PostJournalWithGuard` (`backend/internal/finance/ledger/service.go:269`,
  `Repository.PostJournalWithGuard` `ledger/repository.go:459`), called at
  `pool_commission_hold.go:151-158`; `Repository.DebitWithBalanceCheck`
  (`backend/internal/finance/ledger/repository.go:240`) is its single-debit sibling.
  `driverCanCoverCashFee` is not, and must never become, the acceptance authority — a guard test
  reddens any production call site it grows back (`pool_eligibility_test.go:324-330`).

**Why a real journal movement rather than a reservation column.** The repo's doctrine is that
a balance *is* the `ledger_entries` projection
(`ledger/repository.go:127-131`): `SUM(CASE WHEN type IN ('CREDIT','REVERSAL_DEBIT') THEN
amount_kobo ELSE -amount_kobo END)`. A `reserved` column would have to be subtracted by every
existing reader, including ones outside transport, or the numbers would be quietly wrong.
The in-repo precedent for "money parked, not earned" is
`AccountInsurancePremiumHold` (`backend/internal/finance/ledger/service.go:454-458`), which
also shows the mechanism — `GetOrCreateStandingAccount`, no seed row, the account type admitted
by an earlier CHECK widening.

The spelling is **`commission_hold`**, declared as `ledger.AccountCommissionHold`
(`backend/internal/finance/ledger/service.go:470`; its comment at `:459-469` states the same
parked-not-earned rule as the precedent above and names the migration that admits it), and admitted by
the CHECK widening in `supabase/migrations/20273000000002_ledger_commission_hold_type.sql`. The account
itself is never seeded: `GetOrCreateStandingAccount` creates it on first use
(`pool_commission_hold.go:146`). Standing-account types are durable data, which is exactly why the
constant and the widening landed in the same PR rather than one after the other; the design's second
spelling (`ride_commission_hold`, in its §5 code sketch) is retracted there.

Release is its own balanced journal with a fresh unique reference per (pool, operation) — not
a sign-flipped replay of the original debit: `ledger.PostReversal`
(`backend/internal/finance/ledger/service.go:292`) exists for the restore-shaped case, and an
idempotency-keyed pair of entries is what makes a retried release a no-op.

### D-15 — N participants settle through the existing `Split`; pooling gets no new arithmetic

`ComputeLegs` (`backend/internal/finance/settlement/service.go:745`) already mixes fixed kobo
legs with percentages:

* `base := totalKobo - s.TipKobo - s.ServiceFeeKobo - s.ProviderFeeKobo` (`:757`),
* `platformKobo := int64(float64(gross)*s.PlatformPct) + s.ServiceFeeKobo` (`:760`),
* `riderKobo` only when `s.RiderID != nil` (`:765-767`),
* `providerKobo := totalKobo - platformKobo - riderKobo` as the remainder (`:768`).

A pooled participant therefore settles with `ProviderPct = 1.0, PlatformPct = 0, RiderPct = 0`
and puts the real numbers in the two fixed fields: `ServiceFeeKobo` = that participant's
allocated commission, `TipKobo` = A's released excess (F − share). Both percentage terms
evaluate to 0 kobo, so every leg is integer-exact and `Σ provider legs = gross_kobo −
commission_locked_kobo` with no rounding residue. `Split.Validate` (`:788-822`) is what makes
this legal rather than a hack: it demands the percentages total 1.0 ± 1e-6 (`:815-821`) and
rejects `TipKobo > 0` without a `RiderID` (`:798-800`).

**Why not a second money function.** A pooling-specific leg calculator would be the third
definition of platform commission in the module — the live `Split`, the ledger-less
"earning-row only" recorder wired at `backend/internal/app/finance_routes.go:2482-2489`, and
`hail.Split`'s hardcoded 70/30 (`backend/internal/transport/hail/surge.go:22-27`) inside the
package no route mounts — and every divergence between them is a kobo bug that shows up as a
support ticket. `platformFeeKobo` (`backend/internal/transport/service.go:1172-1178`) stays the only
rate source, and the pooled rails call it instead of re-deriving a percentage
(`pool_eligibility.go:185`).

`settlement.Refund` is explicitly **not** the instrument: it takes no amount
(`backend/internal/finance/settlement/service.go:532 func (s *Service) Refund(ctx context.Context, settlementID, reason string)
error`), so it unwinds a whole escrow and cannot express one commuter's share.

Two hazards inside that same function are part of this decision, both read from the code:

1. **The silent skip.** The rider posting is conditional
   (`if riderWallet != nil && legs.RiderKobo > 0`, `:490-495`) while the row flip is
   unconditional (`:497-498`
   `UPDATE settlements SET status='settled', settled_at=$2, provider_kobo=$3, fee_kobo=$4 WHERE id=$1`).
   A participant with no resolved wallet row leaves money parked in escrow with **no error
   returned**. Pooling must resolve each participant's wallet before calling `Settle` and fail
   closed — no status change, an exception raised, an Operations → Needs-attention row — rather
   than inherit the silence. This is the one place where this feature deliberately adds work to
   avoid a pre-existing bug rather than reproduce it.
2. **The wording.** That rail's ledger reference is `ref+":rider"` and the leg it carries is
   the one the engine calls a *tip*. Receipts, push copy and the admin pool detail must name A's
   amount a released share of the fare and never a tip; the ledger reference stays in the
   `pool:` namespace so no `trip:` sweep can claim it.

The same silent-skip habit used to appear in the reconciler that would be the fallback:
`ReconcileStuckSettlements` flipped a trip to settled with `_, _ = s.db.Exec(…)`, the error
discarded, and did so without asking the pool whether its commuters had been paid. Rank 15 of
the 2026-12-25 audit closed it: that site now calls `markPoolTripSettled` (the call at
`backend/internal/transport/service.go:781`, the guard's own contract at
`backend/internal/transport/pool_settlement.go:409-417`), so a pooled trip with an unpaid
participant keeps its old flag and the refusal is logged. A pool-aware branch still must not
copy the old shape.

### D-8 / ADR-PR858 — PIN-bearing tables carry zero client grants

Per-participant handover PINs are a new secret at
`trip_pool_participants.pin` (`…trip_pooling.sql:142-145`), which is why the table carries no
client-facing grant of any kind: RLS enabled, `REVOKE ALL … FROM PUBLIC, anon, authenticated`,
and exactly one `*_service` policy per table
(`:212-236`, and the same posture is why `service_role` is the only role the backend connects
as — `backend/internal/platform/db/db.go:87-90` `SET ROLE service_role`).

Verified against the live local schema: `client_acl_rows=0`, `col_priv_client=0`,
`rls … on=true` on all three tables, `service_acl_rows=24` (evidence ledger E12).

**That local check was not sufficient, and CI showed why.** It asserts the *revokes*; it never
asserted the other half of the ADR-PR858 doctrine, that `service_role` holds the privilege
explicitly. `20273000000000_transport_trip_pooling.sql:216-218` revoked `PUBLIC, anon,
authenticated` and never granted anything to `service_role`, and a developer's Supabase hides
that because its `ALTER DEFAULT PRIVILEGES` covers a table created by `postgres`. The CI live-DB
lane boots plain `postgis/postgis:17-3.4` (`scripts/ci/start-postgres-service.sh`) with
`scripts/ci/supabase-compat-prelude.sql`, which grants `service_role` schema USAGE and nothing
else — so on head `7eee59fef` the required lane failed with `permission denied for table
trip_pool_participants (SQLSTATE 42501)`, and the same 42501 surfaced as a sanitized 500 in
`transport: pooling: select trip_pools`. On any database without the ambient default, every
pooling read is a 500. `20273000000003_transport_pooling_service_role_grants.sql` adds the grant
(revoke, then explicit `GRANT … TO service_role`, the completion
`20271073000000_pin_tables_postgrest_lockdown.sql:49-52` already made for its own tables), and is
proven red→green on CI's own image (ledger E30–E31). A census over all 776 migrations found 37
table-level client revokes and exactly one — this one — without a same-file grant, and zero uses
of `ALTER DEFAULT PRIVILEGES` (E33).

**Lockdown watch: closed.** The ADR-PR858 lockdown test enumerates its subjects as data —
`pinTables` at
`backend/internal/transport/pin_tables_postgrest_lockdown_live_db_test.go:65` now carries six
entries, and both pooling secret tables are among them: `trip_pool_participants` at `:135`,
`trip_pool_invites` at `:163`. Each subject is exercised by six subtests
(`:301-339`), including `<table>/service_role keeps full access` at `:339` — the assertion that
would have failed here had it been run against CI's image instead of a local Supabase.

The design choice behind the column: one trip-level PIN lets a driver verify one rider and
claim everyone aboard, so verification is per participant, and throttling reuses
`transport_pin_attempts` with `entity_type='trip_participant'` because `entity_type` carries no
CHECK (ADR-PR858-adjacent, `20271052000000_transport_pin_attempts.sql`). No new table.

### D-17 — The seat ceiling is `min(server class default, client-declared capacity)`, and it is soft

`vehicles.capacity` is not a server-side fact. `AddVehicle` stores the client's number
verbatim, with only `capacity := req.Capacity; if capacity <= 0 { capacity = 4 }`
(`backend/internal/transport/onboarding.go:75-78`) before the INSERT at `:95-97`. The column
CHECK is `capacity INTEGER NOT NULL DEFAULT 4 CHECK (capacity BETWEEN 1 AND 60)`
(`20260623000000_transport_mobility.sql:81`) — so a single onboarding form can declare 60
passenger seats for a sedan. Nothing in the fare or dispatch path reads it; the transport readers are
the admin display projection (`backend/internal/transport/admin.go:196-221`, column at `:198`) and the
one-time ceiling taken when the pool opens (`poolVehicleCapacity`, `pooling_service.go:1622-1641`,
`SELECT capacity::int` at `:1591`, called once from `PoolConsent` at `:1784`).

The design cites `admin.go:231` as a second writer ("also writes it from an admin form"). That
is **wrong**: `SetVehicleStatus` (`admin.go:223-242`) updates status, inspection status, insurance
status and `updated_at` at `:231-236` and never touches `capacity`. The correction strengthens
rather than weakens the rule, and it is recorded so nobody builds a "re-verify the seat count on
admin edit" flow on top of a code path that does not exist.

Resolved, and deliberately one-directional: `seats_total = min(class_default, capacity_raw)`,
`capacity_raw` stored verbatim and nullable to mean "no vehicle row"
(`…trip_pooling.sql:51-53,60`), `capacity_includes_driver` defaulting false
(`:61`, `seats_total` bounded `1..60` at `:54`). A client value may therefore **lower** a
ceiling but never raise one. The resolved value is snapshotted at open and never re-read, so
editing a vehicle mid-pool cannot move a seat count under a held reservation — the invariant
`trip_pools_seats_taken_ck` (`:57-59`) plus `CHECK (state='OPEN' OR locked totals are set)`
(`:95-98`) are what make a mid-pool widening impossible to express.

Say it plainly to anyone asking whether the vehicle was verified: **it was not.** This is a
soft ceiling over unverified self-reported data, not a vehicle-registry check, and per-class
defaults still need ops sign-off (design §11 item 2).

### D-18 — Phase 1 pool updates ride the existing poll; socket fan-out is a named follow-up

`backend/internal/transport/ws_tracking.go` already supports N recipients and never uses it:
`recipients := []string{rider}` then `append(recipients, driver)` at `:154-158` (trip events)
and again at `:174-178` (`trip.message`), feeding
`fanout(ctx, recipients []string, msg)` at `:183-193`, which publishes `{recipients, message}`
over Redis. So widening delivery is a **call-site** change, not a signature change.

What is missing is on the other side: neither app subscribes to a pool event type, and offer
delivery today is REST polling (`dispatch.go:70 OpenRequests`, consumed by
`mobile-app/reactnative/src/features/mobility/hooks/useMobility.ts:215-223` with
`refetchInterval: 5_000`, and 4_000 ms elsewhere at `:60`, `:70`, `:265`).

Phase 1 therefore refreshes the driver's admission queue and A's participant list on the
existing poll. The reason this is safe rather than merely cheap: **the last-seat race is decided
by `state_version`, not by who sees the list first**, so the worst case of a poll is a
`POOL_STALE_VERSION` a client retries. A push-first design would have put a correctness
guarantee on a transport that has no client subscription.

Follow-up, named so it does not become folklore: pass participant ids into `fanout` at both
call sites (`ws_tracking.go:154-158`, `:174-178`) and add pool event types to both clients.

### D-12 / §6 — The seat reservation and the money movement are two transactions, and the design's "one tx" claim is replaced by compensation

The design (§6) says a confirmation and an early close serialise on the pool lock, that ledger
writes happen "inside the same tx", and that a failed reservation rolls the membership change
back. **As written, that is not achievable against the code that exists.**
`settlement.Settle` opens its own transaction: it takes
`SELECT … FROM settlements WHERE id=$1 FOR UPDATE` and then calls `s.db.Begin`
(`backend/internal/finance/settlement/service.go:355-356`). So does the escrow checkout that
precedes booking — `mobility_service.go:166` runs `s.escrowCheckout` **before**
`mobility_service.go:197` `s.db.Begin`, with `refundOnFailure` (`:184-189`) as the compensation
and `:214` showing that same INSERT wrapped in it.

The live booking path has therefore been running a two-transaction boundary — money first,
rows second, compensation instead of rollback — since before pooling, and pooling inherits it.

What is genuinely one transaction is **seat admission**, and that is where the atomicity
matters:

```
pg_advisory_xact_lock(hashtext(poolID))
  → SELECT … FROM trip_pools FOR UPDATE
  → UPDATE trip_pools SET seats_taken = seats_taken + 1, reserved_kobo = reserved_kobo + $delta,
      state_version = state_version + 1
    WHERE id=$1 AND state='OPEN' AND seats_taken < seats_total AND state_version=$2
  → 0 rows ⇒ POOL_FULL / POOL_STALE_VERSION, and no charge was attempted
```

mirroring the in-repo precedent `backend/internal/transport/event_transport.go:24-27`
(conditional UPDATE) and its `SELECT … FOR UPDATE` + `CAPACITY_EXCEEDED` check at
`:213-227`. `FULL` is reachable here — unlike the reference implementation's dead
`requireRule(…, 'FULL')` — because admission is a conditional UPDATE on the locked row that a
losing racer can legitimately fail (409, retryable, distinct from `INVALID_STATE`).

**Consequence, stated as a decision rather than a caveat:** the money step can fail after the
seat is taken, and the seat step can fail after a hold is written. The response is
compensation plus an exception queue, not a promise of atomicity:

* a failed capture releases the seat and the reservation in the same operation, and refuses
  the join (`POOL_ELIGIBILITY_UNKNOWN` fails closed);
* anything that cannot be compensated becomes a **Needs-attention row** — the six detector
  queries in runbook §4, surfaced by `GET /api/finance/admin/transport/pools?exceptionOnly=true`
  (`contracts/transport.openapi.yaml:3479`) and the admin overview row that WP-D adds beside
  the existing `overviewSpecs` module list
  (`backend/internal/handlers/admin_overview.go:95`, shape per `:178-181`);
* the reconcile sweep runs inside the *existing* transport tick
  (`backend/internal/transport/service.go:821-918`, wired at
  `backend/internal/app/finance_routes.go:2872-2876`), which already carries a second sweep
  (`ReconcileParcelInsurance`, `service.go:841`) — the precedent for adding a sweep rather than
  a third goroutine. There is no cron framework in this repo; each module owns a ticker.

Choosing compensation over a distributed transaction is the expensive part of this decision:
the invariant moves from "these two writes either both happened or neither did" to "these two
writes are reconciled within one sweep interval, and a human sees the residue". That is the
same bargain the existing escrow path already made; pooling makes it visible in six places
instead of one.

## Consequences

**Bought.**

* Zero migration of existing money flows: no `trips` column changes, no backfill, no dual
  write, no new fare.
* Existing solo settlement is byte-identical, because A keeps `trip:<tripID>` and the sweeps
  keep matching what they match today.
* A double-charge becomes *detectable* rather than merely *unlikely*: `Σ provider legs =
  gross − commission_locked`, the two namespaces being disjoint, and one commission debit per
  rail are all checkable against `settlements` + `ledger_entries` with the queries in the
  runbook.
* Discovery cost is bounded and provable: `trip_pools_open_geog_ix` is partial on
  `state='OPEN'` (`…trip_pooling.sql:108-109`), and the `state` predicate is load-bearing —
  with it the planner uses a `Bitmap Index Scan` on 2,000 seeded pools, without it a `Seq Scan`
  (evidence ledger E11). One helper owns that SQL text so no caller can widen it by accident.
* Enabling and disabling are one flag on one service (runbook §2, §6).

**Paid.**

* Pool state lives in a table that 25 existing switch sites do not know about, so "what is the
  state of this ride?" now needs two reads. The join is cheap and unique-indexed; the mental
  model is not free.
* Money correctness depends on a **string prefix convention**. Nothing in Postgres enforces that
  a pooled settlement starts with `pool:`. It is enforced by review, by the disjointness test,
  and by the six sweep sites being in this file.
* Cash-rail holds create a standing-account balance the finance team must recognise. The type string
  is durable data, so it is fixed in code and in the schema at once: `ledger.AccountCommissionHold =
  "commission_hold"` (`backend/internal/finance/ledger/service.go:470`) admitted by
  `supabase/migrations/20273000000002_ledger_commission_hold_type.sql` (D-16).
* Some pool states are only reachable through compensation. A pool can exist with a hold and a
  seat and no capture for one sweep interval; that is by design and needs an operator queue, not
  a stricter transaction. (Revised by `1d50966b6`: `IN_TRIP` is no longer one of those states — the
  first verified handover writes it. The compensation-only shapes are the money half, not the state.)
* Drivers see stale candidate lists for up to one poll interval (D-18) until the socket work lands.

**Deliberately not changed.**

* `trips.fare_kobo`, its CHECK, `trips.status`, `trips.phase`, `trips.settlement_status`.
* `ComputeLegs`, `Split.Validate`, `platformFeeKobo`, the escrow carve, and the "plain Debit"
  cash-fee behaviour — pooling works around them; it does not edit them. (The cash debit's
  deliberate lack of gating is a separate, pre-existing hazard, not something this feature
  fixes.)
* The `hail` package and `transport_trips`: D-1 keeps pooling on `trips`, the table the live
  routes write. `backend/internal/transport/hail` is imported only by
  `backend/tests/transport_test.go` and `backend/tests/checkout_allowance_boundary_test.go`, and
  nothing under `backend/internal/app` or `backend/cmd` imports it — so no route reaches it.
  Design §1 line 30 now agrees (`imported by **two** test files`); the migration header at
  `20273000000000_transport_trip_pooling.sql:10-11` has said two since the migration was written
  in `654da6d45`, so the earlier "both say one" note here was itself the error, corrected 2026-12-21
  per WP-G D17. The conclusion — unmounted — is unchanged.)
* External-rail trips: a Paystack-funded checkout cannot be re-based (frozen intent quote,
  `adjustEscrow` → 409), so pooling refuses it with `POOL_PAYMENT_METHOD_UNSUPPORTED` rather
  than discovering the refusal at confirmation (design D-14, §11 item 6 — product sign-off
  still open).
* Float money helpers (`math.Round(float64(fare)*pct)`, `BalanceNaira`): the pooling package
  takes no float in its money API; every quantity is `int64` kobo or metres.

## Records amended

* `docs/adr/ADR-PR858-pin-tables-postgrest-lockdown.md` — its subject table (`:10-13`) is the one place
  still to catch up: it lists four tables, and the pooling pair belongs there. The enforcement half is
  done — the lockdown test's `pinTables` gained `trip_pool_participants` (`…live_db_test.go:135`) and
  `trip_pool_invites` (`:163`) in the same commit as the migration (D-8) — so the guarantee already
  covers the newest PIN columns in the repo even though that ADR's own prose does not name them yet.
* `docs/devops/deployment-matrix.md` — the `backend` service row should record
  `FEATURE_RIDE_POOLING_{ENABLED,SHADOW,DISCOVERY}` when they are first set in a real
  environment, with the measured `/api/v1/public/build` commit rather than a predicted one.
* `docs/devops/ride-pooling-runbook.md` — operator procedures; §3, §4.4's log patterns, §4.6,
  §6 steps 3–5 and §7's pooling counters are labelled **unverified — needs a staging run
  first**.
