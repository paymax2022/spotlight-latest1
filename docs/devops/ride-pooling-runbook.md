# Ride pooling & commission hold — operations runbook

**Status:** UNREHEARSED — written 2026-12-21 against the design, the contract and the
migrations, then read back against the merged implementation (`9af64ed9b`, plus the
`service_role` grant fix `92ca6535d`). **No part of this has been executed against staging or
production.** Sections that need a
real environment say **unverified — needs a staging run first**. ·
**Owner:** Backend/Mobility + DevOps ·
**Scope:** `FEATURE_RIDE_POOLING_*` flags, `trip_pools` / `trip_pool_participants` /
`trip_pool_invites`, the driver-commission hold journal, and the admin pooling endpoints on
the Railway service `backend` (`backend-production-1b33d.up.railway.app`,
`backend-staging-new.up.railway.app` — `docs/devops/deployment-matrix.md:16`).

> ⚠️ Read this before touching money: the pooling feature's whole safety argument is that
> **one settlement reference namespace can silently claim another pool's money**
> (`docs/adr/ADR-PR1303-ride-pooling-commission-hold.md` §D-13). Six live queries sweep
> `settlements.reference LIKE 'trip:'||<id>||'%'`. Any manual repair you run must never
> insert a pooled row under a `trip:` prefix, and must never `UPDATE settlements SET
> status='settled'` by hand — that is the exact shape of the bug the ADR records
> (`backend/internal/finance/settlement/service.go:490-498`).

Design source: `docs/superpowers/specs/2026-12-21-ride-sharing-pooling-design.md`.
Executed-versus-asserted ledger: `docs/superpowers/specs/2026-12-21-ride-sharing-pooling-evidence.md`.

---

## 1. Before you do anything: is the schema actually there?

A migration booking and a schema are different facts. On the shared local database during
development, the three pooling tables **existed while `supabase_migrations.schema_migrations`
carried no `202730%` row at all** (evidence ledger E15/E16). "The tables are there" therefore
proves nothing about whether `supabase db push` still intends to run them.

```sql
-- (a) booked?
SELECT version FROM supabase_migrations.schema_migrations
WHERE  version LIKE '202730%' ORDER BY version;

-- (b) present?
SELECT c.relname, c.relrowsecurity
FROM   pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE  n.nspname = 'public'
  AND  c.relname IN ('trip_pools','trip_pool_participants','trip_pool_invites');

-- (c) client-untouchable? must return 0 on all three
SELECT c.relname, count(*) AS client_acl_rows
FROM   pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,'{}'::aclitem[])) a
WHERE  n.nspname = 'public'
  AND  c.relname IN ('trip_pools','trip_pool_participants','trip_pool_invites')
  AND  a.grantee::regrole::text IN ('anon','authenticated','PUBLIC')
GROUP  BY c.relname;
```

Expected: (a) two rows `20273000000000_transport_trip_pooling.sql` and
`20273000000001_transport_pooling_rbac.sql`; (b) three rows, `relrowsecurity = true`; (c) **no
rows at all**, because zero grants for client roles is the requirement (ADR-PR858,
`supabase/migrations/20273000000000_transport_trip_pooling.sql:204-210`).

The RBAC seed is verified idempotent (two applies leave 2 permissions / 6 grants) and its
fail-closed guard does abort, so a partially-applied seed cannot book as applied
(evidence ledger E13). Confirm the grants landed rather than trusting the booking:

```bash
bash scripts/db/probe-rbac-grants.sh --db-url "$SUPABASE_DB_URL" --mode apply \
  --expect 'mobility.pooling.view=super-admin' \
  --expect 'mobility.pooling.manage=super-admin'
```

(`--db-url` is required and the probe never reads `DATABASE_URL` —
`scripts/db/probe-rbac-grants.sh:46-47,68`. Exit 3 means "could not read the database", not
"grants are wrong".)

## 2. The three flags — and which service reads them

**All three are read by the Go backend, Railway service `backend`. Not the BFF.** The
backend is the only process that consults them; the Next.js proxy never sees a pooling flag
because `frontend-web/app/api/v1/mobility/[...path]/route.ts:10` gates solely on
`featureFlags.transport()` and then forwards the whole sub-path (`:14`). Consequence you
must expect: with pooling off, a pooling request is still **forwarded** by the BFF and
answered **404 by Go** (route unmounted), not 503 by the web tier.

| Flag | Read by | Default | Gates |
|---|---|---|---|
| `FEATURE_RIDE_POOLING_ENABLED` | Go backend (`backend/internal/config`, mounted in `backend/internal/app/finance_routes.go`) | false | the `/mobility/pools/*`, `/driver/pools/*`, `/driver/trips/:id/{accept,decline}-sharing` and `/api/finance/admin/transport/pools*` mounts **and** the driver accept-sharing action |
| `FEATURE_RIDE_POOLING_SHADOW` | Go backend | false | eligibility is computed and logged, never enforced — nothing is hidden from the feed |
| `FEATURE_RIDE_POOLING_DISCOVERY` | Go backend | false | the nearby-pool feed only; consenting/joining an existing pool keeps working with it off |

Three properties of this flag layer are load-bearing and verified:

1. **Only the literal string `true` turns anything on.** The ops kill switch compares raw
   environment text: `1`, `yes`, `True` and `on` all leave the module **disabled**
   (`.github/workflows/prod-module-flags.yml:15-20`). Do not "fix" this by hand; the strict
   comparison is the kill switch.
2. **Setting a variable does not change the running process.** The workflow's own `redeploy`
   input says "the running process only sees env at boot"
   (`prod-module-flags.yml:63-66`), and the job prints the same warning at `:214-215`. A flag
   flip without a restart is a no-op that looks like a failure of the feature.
3. **`mirror_to_frontend_web` defaults to `true`** (`prod-module-flags.yml:55-58`). For
   pooling flags that mirror is inert — no Next route reads them — but it does put an unused
   variable on the web service. Either accept it or set the input to `false`; do not assume
   the web tier is enforcing anything.

Set them the sanctioned way — `workflow_dispatch` on **`prod-module-flags.yml`** with
`confirm=PRODUCTION-SET`, `flags=FEATURE_RIDE_POOLING_ENABLED=true`, `redeploy=true`, and the
current production commit in `expected_build_commit` (the job refuses to proceed if
`/api/v1/public/build` reports a different commit — `prod-module-flags.yml:336-344`). Never
edit the flag in the Railway dashboard: the workflow is the audited path and it never prints
flag values other than the one you typed (`:37-41`).

**No plane has `FEATURE_RIDE_POOLING_ENABLED` yet, and that is not a blocker — enabling is a
create, not a flip.** The name is absent from `backend/.env.example` (measured 2026-12-21:
`grep -c FEATURE_RIDE_POOLING backend/.env.example` → `0`), which is this repo's norm rather than a
pooling quirk: `backend/internal` reads **142** `FEATURE_*` names through `getEnvBool` and the
template declares **62**, so **81** readable flags are undeclared — the three pooling names among
them. Nothing enforces the template, so absence is safe only because the Go default is false at
`backend/internal/config/config.go:1196-1198`. The workflow's validator accepts any name
matching `^FEATURE_[A-Z0-9_]+$` whose value is the literal `true` or `false`
(`prod-module-flags.yml:117-122`); it does not cross-check `.env.example` or the module registry,
and `railway variable set` upserts (`:152-162`). Two consequences to expect in the log: every write
carries `--skip-deploys`, so the value reaches a process only at the restart the `redeploy` input
performs (the file states the same rule at `:32`), and the readback step (`:171-174`) is the proof
the variable was created rather than assumed. Adding it cannot turn the `prod-flag-parity` lane red:
that guard compares only `frontend-web`'s `envFlag()` reads against
`frontend-web/config/production-module-flags.env` (`scripts/ci/check-prod-flag-parity.sh:19-20`),
and neither file mentions a pooling flag (`grep -n RIDE_POOLING` → no match in either).

Adding a flag to `platform_modules.env_flag` requires the backend to read it **in the same
PR**, or `backend/internal/modules/envflag_contract_test.go:1-11` fails (AUD-OPS-001).
Pooling rides the existing `transport` registry row
(`supabase/migrations/20261210000000_platform_module_registry.sql:96`); it needs no new row
until an admin screen lists pooling as its own module.

## 3. Shadow mode — the step, and what you compare it against

**unverified — needs a staging run first.** Nothing emitted an eligibility decision when this
was written; the procedure below is the sequence the design commits to (§9 step 2, §D-4), not
a rehearsal.

Purpose: measure what pooling **would** hide, before it hides anything. With
`FEATURE_RIDE_POOLING_ENABLED=true` and `FEATURE_RIDE_POOLING_SHADOW=true`, the backend logs
would-have-hidden decisions and shows every pool anyway.

1. Apply to staging only, through the standard release path (`release.yml`; note that it
   deliberately does **not** run migrations — `docs/devops/deployment-matrix.md`, migrations
   go first per environment).
2. Confirm the flag reached the boot environment of the *backend* service, not the web one.
3. Drive real traffic: book a solo ride, opt it into pooling, have a driver accept-sharing,
   request a join from a second account across both rails (wallet-funded and cash-funded).
4. Collect the reason histogram from the backend logs and compare it against the **live
   dispatcher's own gate**, which is the comparison target:
   `poolEligibility` (`backend/internal/transport/pool_eligibility.go:151`, reached from
   `backend/internal/transport/dispatch.go:105-112` for the feed and `:166-176` on accept) over an unlocked
   `s.ledger.GetBalance` (`pool_eligibility.go:230`). `driverCanCoverCashFee`
   (`pool_eligibility.go:338-349`) is a bool shim over the same predicate and has no production
   caller left, so the comparison target is the gate, not the shim.

   Record, per reason, how many pools shadow mode would have hidden that the current
   dispatcher already hides, how many it would have hidden that the dispatcher shows, and how
   many it would show that the dispatcher hides. The second and third numbers are the risk.
5. Exit criterion: `POOL_ELIGIBILITY_UNKNOWN` (a balance the server could not read) must be
   ~0 for real traffic, and no cash-rail pool may be hidden for a driver whose wallet
   balance demonstrably covers the commission.

The eligibility payload's `mode` field is what you read on the client side:
`poolEligibility.mode ∈ {enforce, shadow}` (`contracts/transport.openapi.yaml:563`).

## 4. Exception catalogue

Six states mean "a pool is wrong", and the console now names six kinds per pool (`PoolException.kind.enum`: `POOL_OPEN_PAST_JOIN_DEADLINE`, `HOLD_WITHOUT_CAPTURE`, `POOL_ARITHMETIC_MISMATCH`, `STRANDED_ESCROW`, `POOL_TRIP_NOT_RIDDEN`, `POOL_JOINER_WITHOUT_ESCROW`) — §4.3 splits across `STRANDED_ESCROW` and the newest of them, `POOL_JOINER_WITHOUT_ESCROW`, because they are the same missing row seen from either side of the pool's life. The admin list carries an `exceptionOnly=true` filter
(`contracts/transport.openapi.yaml:3470`, described as "Holds that do not reconcile against
`ledger_entries` — the Needs-attention rows"), and `GET /api/finance/admin/transport/pools/{id}`
returns `PoolAdminDetail`: `{pool, quote, participants, invites, settlementSummary, journalEntries,
exceptions, exceptionCount}` (`:3503-3504`, typed at `:506-526`; the Go view is
`backend/internal/transport/admin_pooling.go:102-111`). Both endpoints are live code — mounted at
`backend/internal/app/ride_pooling_routes.go:134-136` behind the `mobility.pooling.view` /
`.manage` slugs — but they unmount with the flag, so the SQL below is still what an operator runs
mid-incident on a pooled-down backend. They read the same rows these queries read.

Connection: the same direct-DSN discipline as `docs/devops/backup-restore-runbook.md` — an
operator with the `spotlight-prod` database password, and nothing else. Every query here is
`SELECT`-only. Replace `:since` with an interval.

### 4.1 Pool still OPEN past `join_deadline_at`

```sql
SELECT p.id, p.trip_id, p.join_deadline_at,
       round(extract(epoch FROM now() - p.join_deadline_at)) AS overdue_seconds,
       p.seats_taken, p.seats_total, p.reserved_kobo, p.state_version,
       t.phase AS trip_phase, t.status AS trip_status, t.settlement_status
FROM   trip_pools p
JOIN   trips t ON t.id = p.trip_id
WHERE  p.state = 'OPEN'
  AND  p.join_deadline_at < now() - interval '2 minutes'
ORDER  BY p.join_deadline_at
LIMIT  50;
```

This is indexed for exactly that predicate (`trip_pools_open_deadline_ix … WHERE state='OPEN'`,
migration `:111-112`) — a query that drops the `state` predicate seq-scans, which is proven in
the evidence ledger (E11) and is why the helper must own the SQL.

Meaning: the expiry sweep is not running, or the process restarted and its ticker missed a
window. A stale OPEN pool is a **user-visible lie**: riders see seats that no longer exist and
a driver whose commission is reserved. Action: confirm the backend process is alive and the
sweep's own log lines appear at its cadence; the safe repair is the void in §5, not an
`UPDATE trip_pools SET state='CANCELLED'` — a hand-flip releases nothing and leaves the
reservation stranded (see 4.2).

### 4.2 Hold without capture (a reservation that never became money)

```sql
-- total parked in the standing hold account, using the authoritative projection
SELECT a.id, a.type,
       SUM(CASE WHEN e.type IN ('CREDIT','REVERSAL_DEBIT') THEN e.amount_kobo
                ELSE -e.amount_kobo END) AS kobo_held
FROM   ledger_accounts a
JOIN   ledger_entries e ON e.account_id = a.id
WHERE  a.type = 'commission_hold'
GROUP  BY a.id, a.type;
```

The projection formula is copied from `backend/internal/finance/ledger/repository.go:127-131`;
that is what every balance reader in the system sees, which is the reason the hold is a real
journal movement and not a subtraction. **The account type string is `commission_hold`**, declared as
`ledger.AccountCommissionHold` (`backend/internal/finance/ledger/service.go:470`) and admitted to the
`ledger_accounts` CHECK by `supabase/migrations/20273000000002_ledger_commission_hold_type.sql` — the
design's other spelling (`ride_commission_hold`) is retracted, so a query keyed on anything else reads
an empty set rather than an error. Confirm the value the running database accepts with
`SELECT DISTINCT type FROM ledger_accounts WHERE type LIKE '%hold%'` before trusting 4.2.

```sql
-- which pools contributed, and which of them are already terminal
SELECT p.id, p.trip_id, p.state, p.reserved_kobo, p.updated_at,
       t.payment_method, t.phase
FROM   trip_pools p JOIN trips t ON t.id = p.trip_id
WHERE  p.reserved_kobo > 0
  AND  p.state IN ('SETTLED','CANCELLED')
ORDER  BY p.updated_at;
```

A terminal pool with `reserved_kobo > 0` is a driver's money still parked, and the two states in
that predicate have opposite answers. **`CANCELLED` with a hold left** is the void's own case — use
§5, which writes the release journal with its reference rather than asking you to author a balanced
pair by hand, the one thing this runbook will not script. **`SETTLED` with a hold left** is not:
`VoidPool` refuses a settled pool on purpose (`admin_pooling.go:946-947`), because the commission has
already become revenue and a void would take back money the ride earned. That row is a settlement-owner
escalation, and the refund rail that answers it takes **no amount** — it unwinds the whole escrow, not
one participant's share. Neither row covers a pool still marked `IN_TRIP` or `CONFIRMED` on a ride that
was called off: that money is parked too, and it is `pooling-dead-ride` (§4) whose exit is the void.

### 4.3 Participant `APPROVED` with no settlement row

```sql
SELECT pp.id AS participant_id, pp.pool_id, pp.rider_id, pp.role, pp.state,
       pp.due_kobo, pp.settlement_id, pp.receipt_ref, pp.paid_at,
       p.state AS pool_state, p.trip_id,
       CASE WHEN pp.settlement_id IS NULL THEN 'no fk set'
            WHEN s.id IS NULL THEN 'fk dangling' END AS shape
FROM   trip_pool_participants pp
JOIN   trip_pools p ON p.id = pp.pool_id
LEFT   JOIN settlements s ON s.id = pp.settlement_id
WHERE  pp.state = 'APPROVED'
  AND  p.state IN ('SETTLED','CANCELLED')
  AND  (pp.settlement_id IS NULL OR s.id IS NULL)
ORDER  BY p.updated_at;
```

Columns are the real ones: `trip_pool_participants.settlement_id` / `receipt_ref` /
`due_kobo` (migration `:146`, `:149`, `:134`) and `settlements(id, reference, module_type,
payer_id, total_kobo, fee_kobo, provider_kobo, status, escrowed_at, settled_at,
idempotency_key, funding_source)` (read from `information_schema.columns` on the live local
schema). A billable, approved commuter with no settlement row was never charged, or was
charged and unrecorded — both are revenue and rider-trust incidents. Escalate; do not
manufacture the settlement row.

**This section has two halves, and only one of them was in the console until now.** The query above
selects `p.state IN ('SETTLED','CANCELLED')`: a pool that ended, which is what `STRANDED_ESCROW` names.
The other half is a pool that *cannot* end. On the wallet rail a joiner's seat is approved with no
escrow row ever opened — `poolSettlementReference` has no production INSERT caller — so `settlePool`
refuses with "money was never reserved for it" (`backend/internal/transport/pool_settlement.go:911`),
`CompleteTrip` fails, and `reconcileStrandedPoolSettlements` (`:748`) retries every tick and logs (`:785`). The pool stays
`CONFIRMED` — or, since the handover rail began writing it (`1d50966b6`), **`IN_TRIP`** if somebody's PIN
was verified first — so nothing keyed on a closed pool surfaced it: until `1ca87af2b` this state reported
as healthy. The two halves need different patience, and §5 now says which.

```sql
-- The live-pool half: CONFIRMED/IN_TRIP, a ride that was actually taken, a non-cash rail,
-- an approved unpaid joiner, and no escrow row under the reference settlement looks for.
SELECT q.id AS pool_id, q.state AS pool_state, t.id AS trip_id, t.phase, t.payment_method,
       m.id AS participant_id, m.rider_id, m.due_kobo, m.decided_at
FROM   trip_pools q
JOIN   trips t ON t.id = q.trip_id
JOIN   trip_pool_participants m ON m.pool_id = q.id
WHERE  q.state IN ('CONFIRMED','IN_TRIP')
  AND  t.phase NOT IN ('cancelled','no_show')
  AND  t.payment_method <> 'cash'
  AND  m.role = 'joiner' AND m.state = 'APPROVED' AND m.paid_at IS NULL
  AND  NOT EXISTS (SELECT 1 FROM settlements se
                   WHERE se.reference = 'pool:' || q.id::text || ':p:' || m.id::text)
ORDER  BY m.decided_at;
```

That is the console's sixth kind verbatim — `POOL_JOINER_WITHOUT_ESCROW` on the detail endpoint,
`pooling-escrow-gap` in Needs attention, critical — so an operator with a reachable console reads it
there and runs this only to confirm, or to work a pooled-down backend. Both directions of it were
executed: against a scratch cluster holding a mirror schema, this exact text returned the one seeded
pool with an approved unpaid joiner and no `pool:…:p:…` row, and returned **0 rows** once that
settlement row was inserted, so the query discriminates rather than fires on everything. Cash is excluded on purpose: a
cash seat is settled by a receipt (`pool_settlement.go:881-889`, SQL `poolCashReceiptSQL` at `:141`, `cashFunded()` at `:116`) and opens no
settlement row by design, so a predicate without that clause floods the queue with working pools. Dead
rides are excluded because they belong to `pooling-dead-ride`, not here.

What to do with a row depends on the `phase` column the query returns, and the console says the same
thing per row for exactly this reason. A ride that was **cancelled or a no-show** (rows this predicate
excludes — they belong to `pooling-dead-ride`) is voided, and the void is the exit. A ride that is
**still live or already completed** cannot be voided: `poolVoidGate` refuses it (§5), because a void would
unpick a commission the ride earned while the reconciler is still trying to settle it. For that half the
honest action is to say so in the ticket, because a critical severity makes it look collectable and it is
not — voiding releases the driver's commission hold, refunds nothing that was never taken, and the
commuter's `due_kobo` is simply never collected. Do not manufacture the
settlement row here either: an `INSERT` into `settlements` under that reference would make
`findPoolSettlement` match a row whose money never moved, which turns a visible dead end into a ledger
lie. The defect is WP-C (per-seat escrow at approval), rank 5 of
`docs/RIDE_POOLING_STATE_AUDIT_2026_12_25.md`; this queue exists to count how many rides are waiting on it.

### 4.4 Stranded escrow rider leg (the silent one)

The hazard is that the rider-side posting is **conditional** and the status flip is **not**:
`if riderWallet != nil && legs.RiderKobo > 0 { … postPairTx(… escrowAcc.ID, riderWallet.ID,
legs.RiderKobo, ref+":rider", idem+":rider") }` at
`backend/internal/finance/settlement/service.go:490-495`, immediately followed by
`UPDATE settlements SET status='settled' …` at `:497-498`. No error is returned.

```sql
-- A's settlement flipped to settled with no rider leg written
SELECT s.id, s.reference, s.settled_at, s.total_kobo, s.fee_kobo, s.provider_kobo,
       pp.rider_id, pp.due_kobo
FROM   trip_pool_participants pp
JOIN   trip_pools s_pool ON s_pool.id = pp.pool_id
JOIN   settlements s ON s.id = pp.settlement_id
WHERE  pp.role = 'primary'
  AND  s.status = 'settled'
  AND  NOT EXISTS (SELECT 1 FROM ledger_entries e
                   WHERE e.reference = s.reference || ':rider');
```

Then find where the kobo is still sitting — the escrow account for that settlement:

```sql
SELECT a.type, SUM(CASE WHEN e.type IN ('CREDIT','REVERSAL_DEBIT') THEN e.amount_kobo
                        ELSE -e.amount_kobo END) AS kobo
FROM   ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
WHERE  e.reference LIKE 'pool:' || :pool_id || '%'
GROUP  BY a.type ORDER BY a.type;
```

If a `pool:` reference does not appear at all, the rail took the `trip:` prefix instead —
that is the D-13 namespace breach, and it means the existing solo sweep
(`backend/internal/transport/service.go:524`, `stuckTripSelect` at `:715-724`,
`backend/internal/transport/mobility_service.go:367,374,457`,
`backend/internal/transport/dispatch.go:377-381`) can settle a joiner's escrow with
A's driver `Split`. Treat a `trip:`-prefixed participant settlement as a P1, not a data
cleanup. Action: post the missing leg through the ledger primitives with a fresh idempotency
key; never re-run `Settle` on the same settlement id hoping it catches up.

### 4.5 `seats_taken` ≠ count of reserved (`PENDING` + `APPROVED`) participant rows

```sql
SELECT p.id, p.trip_id, p.state, p.seats_taken, p.seats_total, p.capacity_raw,
       p.capacity_includes_driver,
       count(pp.id) FILTER (WHERE pp.state = 'APPROVED') AS approved_rows,
       count(pp.id) FILTER (WHERE pp.state = 'PENDING')  AS pending_rows,
       count(pp.id) FILTER (WHERE pp.state IN ('PENDING','APPROVED')) AS reserved_rows
FROM   trip_pools p
LEFT   JOIN trip_pool_participants pp ON pp.pool_id = p.id
GROUP  BY p.id
-- Only an OPEN pool carries the invariant. Past OPEN the count is deliberately frozen:
-- cancelPoolTx (backend/internal/transport/pooling_service.go:3769-3778) writes no
-- seats_taken at all, so a CANCELLED row legitimately reads reserved_rows < seats_taken.
HAVING  p.state = 'OPEN'
    AND p.seats_taken <> count(pp.id) FILTER (WHERE pp.state IN ('PENDING','APPROVED'))
ORDER  BY p.updated_at DESC
LIMIT  50;
```

The invariant follows from the contract's own definition — `Pool.seatsTaken` counts
"RESERVED active seats — PENDING plus APPROVED, NOT approved members only"
(`contracts/transport.openapi.yaml:536`) — from the admission CAS that increments it once per
reserved seat (`backend/internal/transport/pooling_service.go:2562-2570`), and from A's own row
being `APPROVED` while `seats_taken` defaults to 1 (migration `:57-59`; the participants column
defaults to `state = 'APPROVED'` at `:121-122`). The three release sites clamp with
`GREATEST(1, …)` — `DecidePoolRequest` (`pooling_service.go:3268`), `WithdrawFromPool`
(`:3482`) and `confirmPoolTx` (`:3689`) — so the count never drops below the organiser's seat,
and `confirmPoolTx:3684-3686` states in the code that a `PENDING` request is precisely what the
number is holding. **An `OPEN` pool where `seats_taken` is too high is overselling nobody's seat
but is refusing joins it should allow; too low means two riders can be admitted to one seat**,
which is the failure the seat ceiling exists to prevent. The CHECK
`seats_taken >= 1 AND seats_taken <= seats_total` (migration `:57-59`) makes an over-*total*
state impossible; a mismatch against rows is not covered by it, and its `>= 1` floor is also why
a closed pool cannot simply be tidied down to 0 — relaxing that CHECK is an owner decision, not
a runbook action.

### 4.6 `state_version` collision storms

Every pool mutation carries `expected_version` and a loser gets `POOL_STALE_VERSION` (409)
with the server's `currentVersion` in the error body
(`contracts/transport.openapi.yaml:369-370`, `currentVersion` declared at `:378`). A storm means clients are polling a stale
manifest and retrying blind.

There is no metric for it yet, so this is a log query plus a churn proxy — **unverified —
needs a staging run first** for the log pattern:

```bash
curl -s https://backend-production-1b33d.up.railway.app/api/v1/public/build   # which commit is answering
railway logs --service backend | grep -c POOL_STALE_VERSION
```

```sql
-- a healthy pool moves a handful of times; look for outliers in the last hour
SELECT p.id, p.state, p.state_version, p.trip_id, p.created_at, p.updated_at,
       (p.updated_at - p.created_at) AS age
FROM   trip_pools p
WHERE  p.updated_at > now() - interval '1 hour'
  AND  p.state_version > 12
ORDER  BY p.state_version DESC
LIMIT  25;
```

Also worth checking in the same pass, because a collision storm is often one client in a
retry loop against a pool that is already terminal:

```sql
SELECT state, count(*) FROM trip_pools
WHERE created_at > now() - interval '1 hour' GROUP BY state;
```

If `state_version` churn concentrates on one `pool_id`, suspect the participant-list poll, not
Postgres: the optimistic check is a single conditional UPDATE inside an advisory-locked
transaction (`pg_advisory_xact_lock(hashtext(poolID))` → `SELECT … FOR UPDATE` →
conditional UPDATE mirroring `backend/internal/transport/event_transport.go:24-27`), so it
cannot lose races it should win — it can only be handed stale numbers.

## 5. Voiding a pool, and what each failure code means

Voiding is the **only** supported operator write. It sets members to `VOIDED`, releases every
outstanding hold with balanced reversal entries, and records actor + reason as an audit event
(`contracts/transport.openapi.yaml:3514-3518`; "never deletes money history" is the summary's own words). It never deletes money history.

```bash
BASE=https://backend-production-1b33d.up.railway.app   # staging: backend-staging-new.up.railway.app
curl -sS -X POST "$BASE/api/finance/admin/transport/pools/$POOL_ID/void" \
  -H "x-admin-api-key: $ADMIN_API_KEY" \
  -H "Authorization: Bearer $ADMIN_SESSION_JWT" \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: pool-void:$POOL_ID:1" \
  -d '{"reason":"driver replaced after consent; releasing both reservations"}'
```

`reason` is required, 3–500 characters, written verbatim into the audit event, and a void
with no reason is refused rather than defaulted (`:3530`). `Idempotency-Key` is required
on every money mutation (`contracts/transport.openapi.yaml:14-19`); reuse it if you retry, and
change it if you mean a second operation.

**`IN_TRIP` is neither a blanket refusal nor a free pass.** Since `1d50966b6` a pool can genuinely be
riding, and a ride can be called off *after* a commuter boards — lawful from `driver_arriving` and
`pin_verified` (`backend/internal/transport/model.go:51-52`). The void now asks the same question the
settlement asks, through one predicate (`poolTripIsDead`, `pool_settlement.go:438`) behind one gate (`admin_pooling.go:937-969`): a riding pool on a
`cancelled` or `no_show` trip **is** voidable and releases every hold, which is what §4's
`POOL_TRIP_NOT_RIDDEN` tells you to do; a riding pool whose trip is live, on safety hold, or completed is
refused, each with the sentence that says which. Nothing else releases that money — the expiry sweep only
touches `OPEN`, and `CancelRide` refunds the organiser's `trip:` escrow and never the pool
(`mobility_service.go:441`) — so a refusal here is a routing instruction, not a dead end. The phase is read
inside the pool's advisory lock, and because `cancelled` and `no_show` have no outgoing edges
(`model.go:47-55`) there is no window in which a void revives a dead ride.

Read the failure codes in this order — each one means a different next step, and three of
them are `backend/internal/middleware/admin_auth.go` behaviour that is live today:

| HTTP | Meaning | What to do |
|---|---|---|
| 503 `admin API is not configured` | `ADMIN_API_KEY` is unset on the backend service and `APP_ENV` is not `development` — the gate **fails closed** rather than allowing the request (`admin_auth.go:36-49`) | Fix the service variable; do not retry with a different key |
| 401 `unauthorized` | the header value does not match, constant-time (`admin_auth.go:51-53`) | Wrong key, wrong service, or the key was rotated without restarting |
| 403 `Missing mobility.pooling.view` / `mobility.pooling.manage` | session is fine, RBAC is not (`contracts/transport.openapi.yaml:3494,:3509,:3533`; seeds `20273000000001_transport_pooling_rbac.sql:30-31`) | Run §1's `probe-rbac-grants.sh`; a booked migration with no grants is the known failure mode |
| 404 | route not mounted → `FEATURE_RIDE_POOLING_ENABLED` is off for this deployment (`ride_pooling_routes.go:80-82` returns before any mount; the wiring itself is called at `finance_routes.go:2672`), **or** the whole transport block is off (`finance_routes.go:2400` opens it, `:2882` closes it, and the admin transport group at `:2640` lives inside it) | Check the flag on **`backend`**, then whether a restart happened after it was set (§2) |
| 409 `this pool is settled — a captured commission goes back through the refund rail, not a void` | the pool is `SETTLED`; the money has already moved (`admin_pooling.go:962-963`, and the void-409 enumeration at `contracts/transport.openapi.yaml:3534`) | Stop. `settlement.Refund` takes **no amount** (`backend/internal/finance/settlement/service.go:532`), so it unwinds the whole escrow, not one participant's share. Escalate to a settlement-owner decision; do not void-and-recreate |
| 409 `this pool was already voided` | the pool is `CANCELLED` — this attempt is a replay, not a failure (`admin_pooling.go:964-965`) | Read the pool. The audit row already carries actor, verbatim reason and released kobo; do not issue a second void under a new `Idempotency-Key` |
| 409 `this ride is still on the road, so a void is not the way out — the pool settles when the trip completes` | `IN_TRIP` with the trip at `requested`/`driver_assigned`/`driver_arriving`/`pin_verified`/`in_progress`, **or** on `safety_hold` (`admin_pooling.go:959-960`) | Wait for the ride. A hold is not a dead ride — it can still become a cancellation (`model.go:54`), and if it does, reload the pool and the void works then |
| 409 `the trip has finished, so this pool settles with it — … the reconciliation sweep owns this step` | `IN_TRIP` on a `completed` trip whose settlement has not landed — the `POOL_JOINER_WITHOUT_ESCROW` shape at §4.3 (`admin_pooling.go:955-956`) | Run §4.3's query against the pool. This is the one refusal with **no operator exit** until WP-C ships a collect rail; it is an owner decision about forgiving a commission, and the gate will not make it for them |
| 409 `this pool's state (X) is not one a void can act on` | a state the gate has never been told about (`admin_pooling.go:966-967`) | Report it. This is the only refusal that prints the state token, deliberately: the known states all have words, and an unknown one has to be seen to be filed |
| 409 `the ride behind this pool could not be read, so nothing is being voided` | the pool is `IN_TRIP` and the single `trips.phase` read the gate needs failed (`admin_pooling.go:981-987`, mapped at `:1059-1061`) | **Nothing was voided and no hold moved.** Open the ride on `/admin/mobility/dispatch` and read its phase there; if the ride row is missing, file it as a data bug — retrying the void cannot work while the read fails |

| 409 `POOL_STALE_VERSION` (body carries `currentVersion`) | someone else mutated the pool | Re-read the pool, then decide again; do not force the version |

The sixth answer is the one that used to be a 500. A pool at `IN_TRIP` is the only state whose void
decision needs the ride, so it needs one read: `trips.phase` (`loadTripPhase`,
`backend/internal/transport/admin_pooling.go:981-987`). When that read fails, the operator now gets
`the ride behind this pool could not be read, so nothing is being voided` — one constant
(`:919`) returned by the gate for an empty phase (`:957-958`) and by `VoidPool` for a failed read
(`:1059-1061`). Before `c271348b9` the same failure reached `respondPoolErr`
(`pool_handler.go:56-67`) as a plain error and answered **500 with a generic sentence plus a "try
again" button**, on the one rail where a retry can be wrong. Nothing moved in either case: the void
refuses before `cancelPoolTx`, so a read failure never leaves a half-released pool. The refusal
carries no trip id and no state token on purpose (rank 13); `POOL_VOID_RIDE_UNREADABLE` (`:1060`) is
where the id and the pgx cause are printed, for an engineer.

## 6. Rollback

Design §9 commits to this sequence. Steps 1–2 are reversible today, and step 4's sweeper is
already in the binary and keeps running with the flag off, so a rollback does drain holds rather
than merely stranding them. What a rollback does **not** do is unwind money that has moved past a
sweep's reach: a pool that ends terminal still holding `reserved_kobo` is a hand void (§5), and
§4.2 is how you find the list.

1. `workflow_dispatch` on `prod-module-flags.yml` with
   `flags=FEATURE_RIDE_POOLING_ENABLED=false`, `redeploy=true`,
   `confirm=PRODUCTION-SET`. Nothing else: leave `FEATURE_TRANSPORT_ENABLED` alone or you
   take down every solo ride too.
2. Verify the routes are gone, not merely unhappy:
   `curl -o /dev/null -w '%{http_code}\n' $BASE/api/finance/admin/transport/pools` → **404**
   while a known-live admin path (`/api/finance/admin/transport/dashboard`) still returns 200.
   The mobile apps stop offering pooling on their own poll because the BFF never gated it — Go
   does.
3. **Live pools drain; they are not cancelled.** Pools in `OPEN`/`CONFIRMED`/`IN_TRIP` keep
   their existing state machine and must reach `SETTLED` or `CANCELLED`. `trips.status`/`trips.phase`
   and `trip_pools.state` are deliberately independent columns, so an existing trip completes
   normally (ADR §D-3). Expect the drain to take at most the longest remaining trip.
4. Reconcile outstanding holds: the job exists and shares the existing transport reconciler
   goroutine (`backend/internal/transport/service.go:821-918`) — `runPools` at `:851-879` runs
   `ExpireStalePools` then `ReconcileStrandedPoolSettlements` on its own ticker, next to
   `ReconcileParcelInsurance` at `:841`. The pooling tick only exists once wiring opts in:
   `SetPoolSweepCadence` (`backend/internal/transport/pool_settlement.go:1086`) **is** the opt-in,
   and it is called from `backend/internal/app/ride_pooling_routes.go:76-79`, deliberately
   **above** the `FEATURE_RIDE_POOLING_ENABLED` return at `:80-82`. So a rolled-back deployment
   keeps sweeping: the flag closes the routes, not the exits, and `poolSweepEnabled()`
   (`pool_settlement.go:1098-1104`) consults only the cadence, never the flag. The nil-channel
   branch (`service.go:884-897`) applies to a process whose wiring never reached that call —
   and a database with no `trip_pools` schema retires the branch at `:858-860` rather than
   logging forever. §4.2's SQL is therefore the backstop for a pod that is down, not the only
   way out; void by hand anything that ends terminal with `reserved_kobo > 0` **while it is still
   `CANCELLED`** — a `SETTLED` one is the refund rail's problem and §5 refuses the void, deliberately.
5. **The migration is never dropped.** It is additive and forward-only; the CI guard rejects
   `DROP TABLE|COLUMN|TYPE|SCHEMA|DATABASE`, `ALTER … DROP`, and `RENAME COLUMN|TO`
   (`.github/workflows/_reusable-migration-guard.yml:125`). Rolling forward is the only
   direction. `trips.fare_kobo`, `trips.status` and `trips.phase` were never touched, so no
   data repair is implied by a rollback.

Rollback does **not** switch wallet enforcement off. That is a separate, larger surface
(design §9 last line).

## 7. Metrics to watch after enablement

Everything in this section's first block exists today; the pooling-specific counters do not,
and naming them here is a request, not a report — **unverified — needs a staging run first**.

Live instruments on the meter `paymax-backend`
(`backend/internal/platform/metrics/metrics.go:23`, exported to Cloud Monitoring):

- `paymax.money.movement` (`:33-44`) — watch for a step change in transport-tagged movement
  volume the day pooling goes on. A pooled participant's settlement is a money movement, so
  a pool that double-settles shows here before anywhere else.
- `paymax.ledger.invariant_breach` (`:33-44`) — must stay **flat at its pre-enable baseline**.
  Any new breach after enablement is treated as a pooling regression until disproven, because
  the hold path is the only new writer into a standing account.
- `paymax.payment.result` and `paymax.notification.enqueue` (`:33-44`) — a rise in payment
  failures concentrated on pool joins is the D-16 cash-rail gate rejecting drivers.

Gauges you must read from the database, because nothing publishes them yet:

1. outstanding holds and terminal pools still holding kobo (§4.2),
2. `APPROVED` participants with no settlement (§4.3),
3. `seats_taken` drift (§4.5),
4. `POOL_STALE_VERSION` rate (§4.6),
5. the four design-§9 enablement measures: approval time, hidden offers by reason, hold
   failures, settlement discrepancies.

Cadence context for the reconciler you are watching: the ride tick is 5 minutes with a 10-minute
grace, overridable via `TRANSPORT_RECONCILE_INTERVAL_MINUTES` / `TRANSPORT_SETTLE_GRACE_MINUTES`
(`backend/internal/app/finance_routes.go:2879-2880`), and a non-positive value falls back to 5m/10m in
code (`backend/internal/transport/service.go:825-830`). The pooling tick has its own two dials, read
once at wiring with those same defaults: `POOL_EXPIRY_SWEEP_INTERVAL_SECONDS` (default 60) and
`POOL_SETTLE_GRACE_MINUTES` (default 10), at
`backend/internal/app/ride_pooling_routes.go:76-79`. They take effect whether or not
`FEATURE_RIDE_POOLING_ENABLED` is on — the cadence call sits above the flag return at `:80-82`, so a
flag-off instance still expires stranded pools and drains stranded holds. The pool ticker is nil only
when wiring never reached that call (`service.go:884-897`).

## 8. What this runbook does **not** cover

1. **No restore, and no rehearsed recovery.** The *object* state stopped being the gap on
   2026-12-22: `202727/28/29` and all four `202730*` are booked on the new staging project
   `whstexijbuwqzweumvix` — `supabase migration list --linked` reports **776** rows in the Remote
   column, highest version `20273000000003`, and **0** local-only rows, so there is no unapplied
   migration. The old project `wnicsubiznmishkmunsv` is retired (incident closed by replacement,
   `docs/runbook/incidents/2026-12-20-staging-supabase-522.md`), which is why coordinator note §7's
   "applied to no remote" no longer holds. What is still genuinely missing is a rehearsed *restore*:
   `docs/devops/backup-restore-runbook.md` opens "**Status:** UNREHEARSED — no restore test evidence
   yet", and the objects on the local dev database were last measured (spec E15/E16) to exist
   **without a booked version** (§1), not re-measured here. Any pooling recovery procedure beyond
   "flag off, drain, reconcile" would be invented here.
2. **No manual money repair.** This file deliberately contains no `UPDATE ledger_entries`,
   no `UPDATE settlements`, and no `DELETE`. The ledger is append-only and balances are a
   projection (`ledger/repository.go:127-131`); a correction is a new balanced journal, which
   needs a settlement owner, not a runbook.
3. **Not one command has been executed against staging or production.** §3, §4.4's log
   patterns, §4.6, §6 steps 3–5 and all of §7's pooling counters are labelled accordingly.
4. **Admin console behaviour** — the pooling screen belongs to WP-F, and the console proxy at
   `frontend-admin/app/api/admin-proxy/[...path]/route.ts` attaches `x-admin-api-key` server-side
   (`:106`) and forwards whatever path you spell (`:102`). It **does** filter the pooling path:
   `POOLING_PATH` (`:48`) and `poolingDisabledForPath` (`:50-51`) answer 503 `FEATURE_DISABLED` for
   `api/finance/admin/transport/pools*` when the console's own flag is off (`:75-84`) — ahead of the
   session check and ahead of any key being attached. So the console refuses its own data path, but
   it is a copy of the gate rather than the gate: the authority stays the Go RBAC and the backend's
   own `FEATURE_RIDE_POOLING_ENABLED`, and a flag disagreeing between the two surfaces fails closed
   on both.
5. **External-payment trips.** Paystack-funded trips refuse pooling with
   `POOL_PAYMENT_METHOD_UNSUPPORTED` (`contracts/transport.openapi.yaml:353`, design D-14) and
   product sign-off on that narrower launch is still open (design §11 item 6).
6. **Seat meaning.** `seats_total` is a soft ceiling derived from a client-declared
   `vehicles.capacity` (`backend/internal/transport/onboarding.go:75-78`); it is not a
   vehicle-registry check, and ops has not signed the per-class default table (design §11
   item 2). Nothing should be enabled until that sign-off exists.
7. **Three behaviours named in the design are not tested anywhere.** After the design's §8 table was
   reconciled to merged identifiers (design 8.1), three rows had no counterpart to map to:
   **G-1** consent-gated re-confirm after a post-confirmation withdrawal (D-7 says the rider must
   consent to a revised fare before re-confirming; `driver_consented_at` is written at
   `backend/internal/transport/pool_driver_service.go:214-226`, and no test refuses a re-confirm
   without it); **G-2** two simultaneous acceptances against one wallet (the merged hold rail tests
   replay idempotence — `TestLiveDB_PoolCommissionHoldRail` subtest "cash rail holds, replays,
   releases and captures" — not a race); **G-3** the mobile WS reconnect dedupe, which lives untested
   in `mobile-app/reactnative/src/features/mobility/hooks/useTripRealtime.ts` and `useTripTracking.ts`.
   Everything else in the pooling surface does have an executing gate now: the nine mobile pooling
   suites got a CI lane in this PR (`mobile (mobility pooling tests)`, `COMPLETED/SUCCESS` on
   GitHub's runner at head `5d19e538b`), and the Go suites run inside `backend (go build + vet) /
   verify`'s `go test ./... -p 1 -count=1` — not inside the lane's "anti-skip canary" step, which
   greps only `./tests/fx`, `./tests/marketplace` and `./internal/savings` and therefore prints the
   same count on `main` as here (E58). What
   the three gaps mean operationally is that §4.2's "hold without capture" and §4.5's
   "seats_taken mismatch" are the only defences those paths have, which is another reason design §11's
   sign-offs gate the first enablement.
