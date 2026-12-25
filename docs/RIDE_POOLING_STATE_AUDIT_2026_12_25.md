# Ride sharing (pooling) — module state audit, 2026-12-25

Scope: the shared-ride pooling module across all five surfaces — Go backend
(`backend/internal/transport`), rider app and driver app (`mobile-app/reactnative`), admin
console (`frontend-admin`), public invite page (`frontend-web`), and the live staging planes.

Method: eight read-only audit agents worked the module from different angles (lifecycle — which
ran long enough to need its own continuation pass, `1b` — runtime, rider UX, driver UX,
admin/contract, invite journey, live staging state), their findings were re-checked against
source before being acted on, the money logic was then attacked with eight injected faults, and
the fixes landed on
`fix/pooling-completion-rail` → **PR #1307** (stacked on **PR #1306**,
`fix/pooling-decide-and-handover` @ `149a69308`).

Raw working notes for this audit lived in `/tmp/ride/audit/` and are temporary; this file is
the record. `ids` below are the auditors' own labels.

A second pass then reconciled a consolidated 106-row index of those notes (91 defects, 15 UX
observations, written to `/tmp/ride/CONSOLIDATED.md` — also temporary, which is why its
discrepancies are recorded here instead of left in a file that will vanish) against this file and
against source. Where the index and the code disagreed, the code won. The pass is also where
ranks 4, 6, 11, 14, 15 and 29 came from: they were found by reading this branch's own files, not
by the first eight agents.

One provenance fact the reconciliation made necessary. Two changes credited in that index —
`f428b8fd9` (decide vocabulary) and `7a323d3c8` (positional fare preview) — are **inside**
#1306's base `149a69308`, so they are outside the `149a69308..HEAD` range this branch owns, and
staging was never pointed at either commit. Anything whose proof depends on them is a branch
claim, not a deployed fact; the same applies to every row marked FIXED above, since no plane has
run them. Staging has been running `291f9798f` throughout, which is the commit cited wherever a
row says "live today".

## Verdict

The pooled-ride lifecycle is correct in code and covered by tests on the branch; it is **not
yet true on any deployed plane**, because nothing from #1306/#1307 has shipped (Actions on
this account is billing-locked, so the deploy pipelines that normally carry a branch to
staging do not run).

What a user can do today, live:

| Surface | Today, deployed | On this branch |
|---|---|---|
| Rider: want a seat, find, quote, join, pay | nothing in the app leads to shared rides — the module is reachable only from a friend's deep link — and a joined passenger is never told the handover PIN the driver is asked to enter (F-5, rank 7) | a "Share a ride" tile on the mobility hub, present only where pooling is mounted (`77dfd5e9d`), and handover PIN fields stop offering a reveal toggle; the PIN itself is still not delivered |
| Rider: open an invitation | dead end — staging mints a link to the production origin, which 404s; the app has no route for the link | web landing page + public BFF read + `ride-share/invite/[token]` screen |
| Driver: see and work a shared trip | no pooling surface at all | shared-ride card, pool detail route, lockout copy that reads the server's numbers |
| Admin: work the exception queue | one 50-row page, one 409 message for three different facts, no record of who voided | full cursor walk, per-cause refusal copy, audit card |
| Money: completed pool | commission captured, holds released | same, plus the expiry path no longer strands a hold |
| Money: cancelled ride | the cancel leaves its pool `CONFIRMED`, and the reconciler's selector has no trip-phase filter, so the next tick settles it — commission captured, receipts written (rank 4). Read from the code staging runs; never walked on staging | unchanged; still open |
| Money: wallet-funded commuter | pledge is never collected or refunded | still open (B1) |

## Findings, most consequential first

Severity is mine after re-reading the code; where an auditor's own rating differed it is noted.

Three rows are harder blockers than their rank suggests, and the ordering between them is a
judgement call rather than a measurement: **rank 4 (cancel then settle)** books revenue and moves
a stranger's escrow on a ride that was cancelled, **rank 5 (B1)** strands money on the wallet
rail, and **ranks 6 and 7 together** make the handover step unwinnable — the commuter is never
told the PIN (rank 7) and the fifteenth wrong guess by the driver is unrecoverable (rank 6).
Everything else degrades the experience or the audit trail without stopping a ride.

This table was re-ranked by a second pass over the consolidated index. Seven rows are new to it:
six verified defects (ranks 4, 6, 11, 14, 15 and the comment defect at 29) and one fix landed by
this branch (rank 10, the rider entry point). The rows that moved are named rather than silently
shuffled: old 19 (F-5) to 7, old 5 (A-6) to 8, old 4 (B1) to 5, and everything between by one.
The reason for moving F-5 up is not taste — ranks 6 and 7 are two halves of one failure, and the
earlier table, ordered partly by surface, had put fourteen rows between them.

| Rank | id | Surface | Consequence a user or the ledger would feel | Status | Evidence |
|---|---|---|---|---|---|
| 1 | (completion sweep) | backend | A pool that expired with nobody aboard kept its driver commission locked in the hold account and booked no revenue; staging was carrying three such pools at 102 038 kobo each | FIXED `d2bd5a1dd`, `6f361bbf5` | `pool_settlement.go:561-592`, `:608` |
| 2 | (settlement capture) | backend | `captureCommission` existed but nothing called it, so a completed pool never moved its held commission to revenue | FIXED `d2bd5a1dd` | `pool_settlement.go:734`; at `149a69308` the only non-test occurrence was the definition |
| 3 | (admin capture read) | admin | The console counted both legs of a capture journal pair, showing twice the locked commission | FIXED `3f232b1dd` | `AND e.type='DEBIT'`; M5 caught the pre-fix read |
| 4 | (cancelled ride keeps settling) | backend | **A ride the commuter cancels is still settled as though it ran.** `CancelRide` moves the trip to `cancelled`, refunds the escrows whose reference starts `trip:<id>` and bumps the driver's counter (`mobility_service.go:415-446`, `refundTrip` at `:456-483`) — and the string `Pool` does not occur anywhere in that file (0 hits). Nothing closes or even reads `trip_pools`, so the pool stays `CONFIRMED` with `APPROVED` seats and `paid_at IS NULL`, which is precisely what the stranded sweep selects: its WHERE clause filters pool state, participant state and `t.updated_at` staleness, never `t.phase` or `t.cancel_reason` (`pool_settlement.go:654-663`). On the **cash** rail `settlePool` then captures the commission hold into revenue (`:733-737`), writes each seat's receipt (`:749`), flips the pool (`:781`) and the trip mirror (`:793`) — revenue booked for a trip nobody took, and no register row can see it: `settlePoolMirror` zeroes `reserved_kobo` (`:444`), so `HOLD_WITHOUT_CAPTURE` is false, and receipts now exist, so `STRANDED_ESCROW` is false (`admin_pooling.go:211-231`). On the **wallet** rail it fails instead of quietly finishing: the primary's escrow has just been refunded, so `findPoolSettlement` matches neither `escrowed` nor `settled` (`:847-869`; exact-match SQL at `:129-130`) and `settlePool` refuses at `:772-774`, which the sweep logs and skips (`:683-688`) — forever, while every joiner's `pool:<poolID>:p:<participantID>` row (`:60-62`), untouched by `refundTrip`, does get carried to settlement. Live today, not branch-only: staging's deployed commit `291f9798f` has the same 0-hit `mobility_service.go`. The one place pooling consults a trip phase is on the way in — `PoolConsent` refuses to open a pool on a `cancelled` ride (`pooling_service.go:1595-1598`) — never on the way out. | OPEN (code) — the cancel transaction has to do what `cancelPoolTx` already does for a void (`:806-808`), or the sweep selector has to exclude a cancelled trip | locators above, read 2026-12-25 on `df03f21a5` and `291f9798f` |
| 5 | B1 | backend | A commuter who pays from the wallet rail has their pledge recorded (`reserved_kobo`) but never collected at CONFIRM, and never returned when the pool dies — so escrow can be stranded and the seat's money is unreconciled | OPEN (code) — own PR | `pooling_service.go` join/confirm paths; `TestLiveDB_PoolCompletion_WalletPoolStillRefusesWithoutEscrow` documents the refusal rather than the funding |
| 6 | (pooled handover lock has no exit) | backend + admin | **A hard PIN lock on a pooled hand-off cannot be cleared by support.** `VerifyParticipantPin` sends every wrong guess through the shared throttle under the key `("trip_participant", <participant id>, "handover")` (`pool_driver_service.go:461`); at 15 wrong attempts `hard_locked` is set and the answer is 423 "too many wrong PINs; contact support to continue" (`pin_attempts.go:24-30`, `:100-108`). The support rail exists — `POST /api/finance/admin/transport/pin-attempts/reset` (`finance_routes.go:2665`) — but `ResetPinAttempts` rejects any key outside its two allowlists (`pin_attempts.go:137-138`, rejection at `:148-149`: 400 `INVALID_PIN_ATTEMPT_KEY`), and pooling's namespace is in neither. Of the six `checkPin` call sites, five use allowlisted pairs; `pool_driver_service.go:461` is the only one that does not. So the sentence the driver is shown is a promise nobody can keep. Two aggravations: the console never calls that rail at all (0 references to `pin-attempts` anywhere in `frontend-admin`), and rank 7 makes wrong guesses the ordinary case, because the commuter was never told the PIN. The attempt rows themselves *are* written — the INSERT runs on every wrong PIN (`pin_attempts.go:89-98`) and the DDL has no value CHECK (`supabase/migrations/20271052000000_transport_pin_attempts.sql:12-14`); that file's comment merely documents a namespace pooling stopped using. Same code on `291f9798f`, so staging carries it. | OPEN (code) — add `trip_participant`/`handover` to both allowlists and put the reset behind a console button | locators above, read 2026-12-25 |
| 7 | F-5 | backend + mobile | **The handover leg cannot be completed by a pooled passenger.** The join transaction generates a PIN (`pooling_service.go:2487`, `generatePin()` at `service.go:616`) and the driver's `POST /driver/trips/:id/pooling/participants/:pid/verify-pin` compares against it (`pool_driver_service.go:432-461`, route at `ride_pooling_routes.go:106`) — but nothing ever tells the commuter what it is. `PoolParticipantView` omits the field by design ("no read endpoint returns it", `pooling_service.go:817-819`) and the join `INSERT … RETURNING` scans only `participantID`. Solo rides solve this correctly: the trip response adds `tripPin` under `includePin && callerID == riderID` (`mobility_service.go:549-551`). The fix is that same caller-scoped one-time inclusion on the join answer, not a new reveal endpoint — and it must land together with the wire-layer privacy guard in `mobile-app/reactnative/src/features/mobility/utils/poolingWire.ts`, which strips PIN-shaped keys by name and would otherwise swallow it. It compounds with rank 6: the commuter has nothing to say and the driver has a field to type into, so wrong guesses are the ordinary case — and the fifteenth one locks the hand-off in a namespace the only support rail refuses. | OPEN (code) | locators above, read 2026-12-25 |
| 8 | A-6 | backend | `poolAudit` swallows a failed audit write when `adminID` is not a UUID and the void still commits — a money mutation that can land unattributed | OPEN (code) | `admin_pooling.go` audit path |
| 9 | (invite leg) | backend + mobile + web | An invitation was a link with no destination: the resolve spent the token before the join could use it, the web host served no such page, and the app had no route for its own deep link | FIXED `7c05ba2bd`, `091d65482`, `282de1118` | `pooling_service.go:2492` (join spends, resolve does not), `inviteWhy` at `:2146-2158` |
| 10 | (rider entry point) | mobile | **Nothing in the rider app led to shared rides.** `mobility/ride-share` was referenced only from inside its own folder (plus the invite screen's own fallbacks), so the hub, the trip card and the mode registry never mentioned it: browse, quote, join and offer were reachable exactly one way — a friend's deep link, which answers "a seat was offered to me", not "I want a seat". | FIXED `77dfd5e9d` | `modes.constants.ts:73-79` (a `pool` tile spread in behind `POOLING_ENABLED`, not marked `enabled: false`, because a disabled tile renders "Soon" at `app/mobility/index.tsx:243` while the backend mounts nothing at all — `ride_pooling_routes.go:57-59`); pinned by 5 new source guards in `src/features/mobility/utils/__tests__/poolingEntryPoint.test.ts`, each of five injected faults caught (inert tile, unconditional tile, dead route, tile deleted, hub ignoring the registry); mobility suite 197/197, `tsc --noEmit` clean |
| 11 | (full legal name on the wire) | backend + mobile | A commuter who joins a pool hands their **legal full name** to strangers in the car. The roster SQL projects `COALESCE(NULLIF(up.full_name,''), up.display_name) AS display_name` (`pooling_service.go:305-313`) into `PoolParticipantView.DisplayName` (`:817-843`), and the first-name-plus-initial rule (DRV-09) is enforced only on the device: `poolParticipantName` clamps the string in `poolingWire.ts:378-383`, whose own comment at `:371-374` admits "the driver and roster projections carry a legal full name". The API answer, a proxy log, the admin roster, or a modified client all still see it. The server should project the form it intends to disclose, since the mobile clamp is a courtesy, not a boundary. | OPEN (code) | `pooling_service.go:305-313`; `mobile-app/reactnative/src/features/mobility/utils/poolingWire.ts:274,370-383` |
| 12 | G-2 | env/ops | `poolInviteURL` and `config.go:1417` both default to `https://www.spotlightng.com`, and no workflow sets `WEB_APP_BASE_URL` on the backend — so staging invitations point a stranger at production | OPEN (ops) | probed live 2026-12-25: staging backend, staging web and production web all 404 on that path |
| 13 | B4 | backend | No code writes `IN_TRIP`. Any rule keyed on it — including the sweep leaving an in-trip pool alone (`pool_sweep_live_db_test.go:613`) and the admin console's IN_TRIP refusal — is unreachable, and the rider copy "the ride is already under way" can never be true | OPEN (code) | `grep StateInTrip` finds no writer; only tests seed it |
| 14 | (flag off removes the exits) | backend + ops | Turning `FEATURE_RIDE_POOLING_ENABLED` off mid-incident stops the money unwinding it was meant to protect. `wireRidePooling` returns at `ride_pooling_routes.go:57-59`, *before* `SetPoolSweepCadence` (`:64`) — so both pooling sweeps (`ExpireStalePools`, `reconcileStrandedPoolSettlements`) are never opted in, and the admin void routes (`:113+`) are not mounted either. The function's own comment at `:46-48` states the opposite: "With the flag off this function sets the dials and mounts nothing … and why the sweep is the other exit for pools that already exist." Pools that already hold money have, in that state, neither an automated exit nor an operator one. | OPEN (code) — either hoist `SetPoolSweepCadence` above the return, or say in the comment that a flag-off freezes existing pools | `backend/internal/app/ride_pooling_routes.go:46-64` |
| 15 | (two writers, one unguarded) | backend | `trips.settlement_status` has two writers and only one of them checks the pool. The pooling path `markPoolTripSettled` refuses to flip the trip while any participant lacks a money record and propagates its error (`pool_settlement.go:379-395`). The ride reconciler's crash-safety mirror writes the same column unguarded and discards the failure: `_, _ = s.db.Exec(ctx, "UPDATE trips SET settlement_status='settled' …")` (`service.go:771`). The pooling file names that very line as the habit it exists not to copy (`pool_settlement.go:683-685`), and `SettlePooledTrip`'s contract says "errors are returned, never discarded" (`:811-813`). Consequence is an integrity gap rather than a leak, and it does not heal: if that write fails, the escrows are already settled so `stuckTripSelect` (`service.go:715-724`, which needs `s.status='escrowed'`) never offers the trip another pass, and `trips.settlement_status` stays wrong forever — which is what the admin console is reduced to inferring from prose (rank 24). | OPEN (code) — route the mirror through `markPoolTripSettled` or check its `tag` | locators above |
| 16 | (exception queue) | admin | A pool that was answered but never confirmed looked healthy, and every stuck pool showed the same line | FIXED `2ada827a6` | `poolExceptionRowsSQL` (kind + severity + sentence) |
| 17 | (queue paging) | admin | The queue rendered one 50-row page and let an operator believe it was the whole backlog | FIXED `23e594448` | cursor walk, `POOL_PAGE_LIMIT=200`, ceiling 25, `truncated` surfaced |
| 18 | (409 collapse) | admin | Three different facts (settled / already voided / in-trip) shared one code and one sentence, so operators were sent to the refund rail for a pool that was simply already voided | FIXED `23e594448` | `stateConflictKind` reads the server's own sentence |
| 19 | M5 | backend | Several `close_reason` values have no writer, `DRIVER_REPLACED` among them, so a replaced driver's pool closes with no stated cause | OPEN (code) | enum vs writers in `internal/transport` |
| 20 | M4 | backend | Discovery matches on position and can offer seats the commuter cannot actually take; radius is tight and unapproved seats are included | OPEN (code) | matching path in `pooling_service.go` |
| 21 | M3 / A-5 | backend | `Idempotency-Key` is accepted on decide and on the admin void but never deduped — the void only survives a replay because voiding is one-way | OPEN (code) | `admin_pooling.go:855` takes the key, `:903` records it, nothing looks it up; contrast `bus_manual_refund.go:173` |
| 22 | A-9 | contract | `commissionKobo`/`reservedKobo` descriptions are swapped in the OpenAPI file and a `commissionLockedKobo` field is documented that no view produces | OPEN (code) | `contracts/transport.openapi.yaml` |
| 23 | A-1 | backend | Two admin participant routes (`confirm-payment`, `report`) were never audited by this exercise; their money semantics are unproven | OPEN (code) | not covered by any test in this stack |
| 24 | A-10 / A-12 / A-2 | backend + contract | The console must infer "settled" and "PIN locked" from prose, and `pickupArea`/`dropoffArea` are declared without a serializer | OPEN (code) | workarounds pinned in `frontend-admin/src/types/poolingAdmin.ts` |
| 25 | (driver deps) | backend | The driver app cannot show which pool a request belongs to, what the uplift pays, or the real stop order, because those fields are not projected | OPEN (code) | `dispatch.go:70-121`; `PrimaryExcessKobo()` unserialised; `participantOrder` sorts by decision time |
| 26 | N4 / N5 | admin | A stranded pool has no owning surface until the exception queue sees it; cheaper wins than the projections above | OPEN (code) | audit reports 1b/5 |
| 27 | F-6 | env/ops | Staging has no QA pool with a free seat, so the join journey cannot be re-walked without seeding one | OPEN (ops) | `7-live-state` census |
| 28 | (PIN codes) | contract | `PIN_MISMATCH` / `PIN_LOCKED` are on the wire but outside the contract's 12-member `PoolErrorCode`; `INVALID_PIN` was a mobile-only fiction | FIXED `bdfca6f7e` (client) / OPEN (contract) | `model.go:72`, `pin_attempts.go:29` |
| 29 | (a kind no code emits) | backend | Two comments send an on-call reader to a Needs-attention kind that does not exist: `POOL_SETTLED_WITH_RESERVATION (admin_pooling.go:165)` (`pool_settlement.go:436`) and the same name in a test comment (`pool_completion_live_db_test.go:200`). The register emits exactly four kinds — `POOL_OPEN_PAST_JOIN_DEADLINE` (warn + critical), `HOLD_WITHOUT_CAPTURE`, `POOL_ARITHMETIC_MISMATCH`, `STRANDED_ESCROW` (`admin_pooling.go:183-231`) — and `:165` is above the block that emits anything. A debugging path that starts by grepping for a phantom kind loses time at the worst moment. | OPEN (code) — cosmetic, but it misleads the operator trail | a repo-wide grep (excluding `node_modules`/`.git`) finds the string in exactly those two comments and this file |

## User-friendliness, separate from defects

- The driver had no pooling journey at all; it now explains what it knows and what it does not — a lockout prints the server's `retry_after_s`, and a support lock (423) prints no countdown rather than a fake one (`bdfca6f7e`).
- Handover PIN entry no longer offers a show/hide toggle in verify mode, so a driver confirming a passenger's PIN is not handed a control that implies the field is theirs to reveal.
- The invite screens — web and app — refuse to print a location the projection does not carry, and say who can see the exact pickup ("only once you have joined") instead of rendering an empty label.
- Dead invitations now say which kind of dead: expired, withdrawn, or already used, because Go puts the reason in the sentence and the client keeps it verbatim.
- The admin console distinguishes "the backend is unreachable" from "there are no exceptions", which previously could render a reassuring empty table over a dead endpoint.
- A commuter who wants a shared ride now has somewhere to tap (`77dfd5e9d`): the mobility hub carries a "Share a ride" tile whose copy describes the journey ("Split the fare with someone going your way") and never a price, because the manifest prices the seat. It is spread in behind the client mirror instead of being marked disabled — a disabled tile renders "Soon" (`app/mobility/index.tsx:243`), which would advertise a module that 404s on a plane where `FEATURE_RIDE_POOLING_ENABLED` is off. Its honest limit: a tile gets a commuter *to* the flow; rank 7 still stops them at the kerb.

## Mutation evidence

Eight faults injected one at a time, all eight caught (`M1` sweep stops zeroing the locked
commission, `M2` sweep closes the pool without unwinding, `M3` unwind leaves `reserved_kobo`,
`M4` completion stops capturing, `M5` capture read counts the journal pair, `M6` confirm queue
ignores unanswered seats, `M7` registry row without its ledger line, `M8` answered-stale pool
downgraded to warn). The log was in `/tmp/ride/audit/mutations.txt`.

The entry point added later (`77dfd5e9d`) was proved the same way, on its own guards: five faults
injected one at a time — tile made inert (`enabled: false`), spread removed so the tile shows
regardless of the flag, route pointed at a screen that does not exist, tile deleted, and the hub
switched to a hard-coded list that ignores the registry — five caught, baseline restored to 0
fails before committing.

## Coverage honesty — what is not proven

- `VoidPoolDialog.test.tsx` cannot run on this machine: jsdom pulls undici 8.12.3, which needs Node ≥ 22.15, and only v22.14.0 is installed. Its assertions are **unverified**, not passing. A control file the pooling work never touched fails identically.
- GitHub Actions on this account is billing-locked — the run this branch's push fired reports `verify: steps=0` — so no gate above was executed by CI, and none will be until the lock is lifted.
- There is no Go test exercising `poolExceptionRowsSQL` severities; only the admin vitest drift guard pins them, so a Go-side severity change surfaces in the admin gate rather than in `go test`.
- Nothing in the suite has ever cancelled a ride that had a pool: no `pool*_test.go` file contains the string `cancelled` in any spelling, and `CancelRide` appears in exactly one test file (`paystackfunded_live_db_test.go`), which skips offline. That is why rank 4 survived eight auditors and a mutation pass — the completion rails are well covered, and the interaction between the solo cancel path and the pooling sweep is not covered at all. A regression test for it needs a database.
- The end-to-end authenticated walk (invite → join → handover → settle → void) has not been performed on a deployed plane, because no deployed plane carries this code. The URLs and routes were verified against Go source, pinned by tests, and probed read-only on staging.
- One auditor claimed a pool capture writes `paid_at`. **NOT VERIFIED as stated, and the wording is wrong rather than the instinct.** `captureCommission` (`pool_commission_hold.go:201`, called at `pool_settlement.go:733-737`) writes a ledger journal pair, not a participant column; `paid_at` is set by two receipt UPDATEs — `poolReceiptSQL` (`:131`) and `poolCashReceiptSQL` (`:137`), reached from `recordPoolReceipt` (`:402`) and `recordPoolCashReceipt` (`:414`). The audit file was not re-opened for its locator, so it is neither carried above nor filed as disproved.
- The Go pooling coverage numbers, measured on this branch with no `TEST_DATABASE_URL` (so every live-DB suite skips): `-run Pool` → **31 top-level PASS, 12 top-level SKIP, 0 FAIL**; `-run 'Pool|Pin'` → **33 PASS, 29 top-level SKIP, plus 37 subtest SKIPs inside `TestPinTablesPostgRESTLockdown_Integration`, 0 FAIL** — and the package still reports `ok` in both runs. Read that as: 12 of 43 top-level pooling tests, and 29 of 62 once the PIN suites are included, never executed here — plus all 37 subtests of the PostgREST lockdown table. They need a database this machine is not permitted to migrate against (the shared local `supabase_db_spotlight`), which is the same reason rank 4's wallet-half is reasoned from the key shapes rather than walked.
- Numbers from the consolidated index that this pass **did not adopt**, so nobody re-imports them from `/tmp`: "20 of the 94 pooling tests skip", "TestPinTablesPostgRESTLockdown_Integration contributes 45 of the offline skips" (measured: 37), "56/56 suites" (measured grouping: 53 admin vitest + 8 gate + 197 mobile + 33 web), and "no test has ever driven a pooling HTTP handler" (`pool_handler_test.go:232,257,287,302,329,346,352` call `r.ServeHTTP`; the accurate claim is that those handlers are exercised offline, never against a database).
- Scope of that reconciliation, stated plainly: the second pass re-checked the index's own flagged weaknesses and every claim this file quotes (its rows 15, 24, 26, 27, 28, 42, 91), and read the six defects and the one fix it added against source. It did **not** independently re-verify all 106 index rows, so the rows still marked OPEN carry the first pass's evidence, not this pass's.
- No design source was available to cross-check the new screens against: no Figma tool is connected in this session, so "matches the module's design intent" is unverified.

## Runbook to make the invite leg real on staging

1. Deploy the backend from `fix/pooling-completion-rail` to staging — it carries the public resolve mount (`ride_pooling_routes.go:94`, added in `7c05ba2bd`).
2. `railway variable set WEB_APP_BASE_URL=<staging frontend-web origin>` on the staging backend service. No workflow in `.github/workflows` sets this today; the admin console's separate `NEXT_PUBLIC_WEB_APP_BASE_URL` is unrelated.
3. Deploy `frontend-web` from the same branch to that origin so `/ride/pool/invite/<token>` exists.
4. Seed a QA pool with a free seat (F-6), send an invite, and open the resulting link in the app on the `paymaxrn` scheme.
5. Confirm the admin console names the operator after a void, and that the queue's `truncated` flag stays off for the seeded set.
6. With the rider app built against the staging backend, open the mobility hub with `EXPO_PUBLIC_POOLING_ENABLED` unset and then set: the "Share a ride" tile must be absent, not greyed, in the first case (`77dfd5e9d`).
7. Rank 4 has never been observed, only read. Confirming it on staging means cancelling a QA ride whose pool is `CONFIRMED`, which posts a capture journal and receipts to the shared database — so it is deliberately not part of this runbook until the owner answers the question below. The read-only version: `SELECT q.state, t.phase, count(*) FILTER (WHERE m.paid_at IS NOT NULL) FROM trip_pools q JOIN trips t ON t.id=q.trip_id JOIN trip_pool_participants m ON m.pool_id=q.id WHERE t.phase='cancelled' GROUP BY 1,2` — any row with a `SETTLED` pool and a paid seat is rank 4 already having happened.

## Decisions this needs from the owner

- Whether to purge the staging QA fixtures left behind (four `pool-qa-*@spotlightng.test` accounts, pools `7ef33af3…` and `c3de6eea…`, their invites and PIN-attempt rows, and 102 038 kobo held). This is destructive against a shared database and was deliberately not done.
- Whether the staging pooling flags stay enabled until #1306 and #1307 merge. They are on now, which is what makes the QA pools reachable.
- Whether the Node toolchain on this machine gets raised to ≥ 22.15 (or CI unlocked) so the jsdom gate can actually be counted as evidence.
- What a cancelled ride with a live pool is *supposed* to do (rank 4). Two defensible answers, and they cost different money: void the pool inside the cancel transaction the way an admin void does — releasing the commission hold and refunding each seat — or keep the ride's money path and pay the seats that were already aboard. Picking one is a product call; the code currently makes it by accident, and it is the accident described at rank 4.
- Whether a pooled handover lock is support's to lift (rank 6). The cheap fix is adding `trip_participant`/`handover` to `pinEntityTypes`/`pinPurposes` and a console button; the alternative is a pooling-specific release rail with its own audit verb. Either way it needs a decision before a real commuter's fifteenth wrong PIN, because today the app tells the driver to contact support and support has nothing to call.
