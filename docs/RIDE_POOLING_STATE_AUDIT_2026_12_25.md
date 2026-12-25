# Ride sharing (pooling) — module state audit, 2026-12-25

Scope: the shared-ride pooling module across all five surfaces — Go backend
(`backend/internal/transport`), rider app and driver app (`mobile-app/reactnative`), admin
console (`frontend-admin`), public invite page (`frontend-web`), and the live staging planes.

Method: eight read-only audit agents worked the module from different angles (lifecycle,
runtime, rider UX, driver UX, admin/contract, invite journey, live staging state), their
findings were re-checked against source before being acted on, the money logic was then
attacked with eight injected faults, and the fixes landed on
`fix/pooling-completion-rail` → **PR #1307** (stacked on **PR #1306**,
`fix/pooling-decide-and-handover` @ `149a69308`).

Raw working notes for this audit lived in `/tmp/ride/audit/` and are temporary; this file is
the record. `ids` below are the auditors' own labels.

## Verdict

The pooled-ride lifecycle is correct in code and covered by tests on the branch; it is **not
yet true on any deployed plane**, because nothing from #1306/#1307 has shipped (Actions on
this account is billing-locked, so the deploy pipelines that normally carry a branch to
staging do not run).

What a user can do today, live:

| Surface | Today, deployed | On this branch |
|---|---|---|
| Rider: find, quote, join, pay | works on the cash rail, but a joined passenger is never told the handover PIN the driver is asked to enter (F-5, rank 19) | unchanged, plus handover PIN fields stop offering a reveal toggle |
| Rider: open an invitation | dead end — staging mints a link to the production origin, which 404s; the app has no route for the link | web landing page + public BFF read + `ride-share/invite/[token]` screen |
| Driver: see and work a shared trip | no pooling surface at all | shared-ride card, pool detail route, lockout copy that reads the server's numbers |
| Admin: work the exception queue | one 50-row page, one 409 message for three different facts, no record of who voided | full cursor walk, per-cause refusal copy, audit card |
| Money: completed pool | commission captured, holds released | same, plus the expiry path no longer strands a hold |
| Money: wallet-funded commuter | pledge is never collected or refunded | still open (B1) |

## Findings, most consequential first

Severity is mine after re-reading the code; where an auditor's own rating differed it is noted.

Two rows are harder blockers than their rank suggests, and the ordering between them is a
judgement call rather than a measurement: **rank 4 (B1)** strands money on the wallet rail,
**rank 19 (F-5)** makes the handover step unwinnable for a pooled passenger. Everything ranked
between them degrades the experience or the audit trail without stopping a ride.

| Rank | id | Surface | Consequence a user or the ledger would feel | Status | Evidence |
|---|---|---|---|---|---|
| 1 | (completion sweep) | backend | A pool that expired with nobody aboard kept its driver commission locked in the hold account and booked no revenue; staging was carrying three such pools at 102 038 kobo each | FIXED `d2bd5a1dd`, `6f361bbf5` | `pool_settlement.go:561-592`, `:608` |
| 2 | (settlement capture) | backend | `captureCommission` existed but nothing called it, so a completed pool never moved its held commission to revenue | FIXED `d2bd5a1dd` | `pool_settlement.go:734`; at `149a69308` the only non-test occurrence was the definition |
| 3 | (admin capture read) | admin | The console counted both legs of a capture journal pair, showing twice the locked commission | FIXED `3f232b1dd` | `AND e.type='DEBIT'`; M5 caught the pre-fix read |
| 4 | B1 | backend | A commuter who pays from the wallet rail has their pledge recorded (`reserved_kobo`) but never collected at CONFIRM, and never returned when the pool dies — so escrow can be stranded and the seat's money is unreconciled | OPEN (code) — own PR | `pooling_service.go` join/confirm paths; `TestLiveDB_PoolCompletion_WalletPoolStillRefusesWithoutEscrow` documents the refusal rather than the funding |
| 5 | A-6 | backend | `poolAudit` swallows a failed audit write when `adminID` is not a UUID and the void still commits — a money mutation that can land unattributed | OPEN (code) | `admin_pooling.go` audit path |
| 6 | (invite leg) | backend + mobile + web | An invitation was a link with no destination: the resolve spent the token before the join could use it, the web host served no such page, and the app had no route for its own deep link | FIXED `7c05ba2bd`, `091d65482`, `282de1118` | `pooling_service.go:2492` (join spends, resolve does not), `inviteWhy` at `:2146-2158` |
| 7 | G-2 | env/ops | `poolInviteURL` and `config.go:1417` both default to `https://www.spotlightng.com`, and no workflow sets `WEB_APP_BASE_URL` on the backend — so staging invitations point a stranger at production | OPEN (ops) | probed live 2026-12-25: staging backend, staging web and production web all 404 on that path |
| 8 | B4 | backend | No code writes `IN_TRIP`. Any rule keyed on it — including the sweep leaving an in-trip pool alone (`pool_sweep_live_db_test.go:613`) and the admin console's IN_TRIP refusal — is unreachable, and the rider copy "the ride is already under way" can never be true | OPEN (code) | `grep StateInTrip` finds no writer; only tests seed it |
| 9 | (exception queue) | admin | A pool that was answered but never confirmed looked healthy, and every stuck pool showed the same line | FIXED `2ada827a6` | `poolExceptionRowsSQL` (kind + severity + sentence) |
| 10 | (queue paging) | admin | The queue rendered one 50-row page and let an operator believe it was the whole backlog | FIXED `23e594448` | cursor walk, `POOL_PAGE_LIMIT=200`, ceiling 25, `truncated` surfaced |
| 11 | (409 collapse) | admin | Three different facts (settled / already voided / in-trip) shared one code and one sentence, so operators were sent to the refund rail for a pool that was simply already voided | FIXED `23e594448` | `stateConflictKind` reads the server's own sentence |
| 12 | M5 | backend | Several `close_reason` values have no writer, `DRIVER_REPLACED` among them, so a replaced driver's pool closes with no stated cause | OPEN (code) | enum vs writers in `internal/transport` |
| 13 | M4 | backend | Discovery matches on position and can offer seats the commuter cannot actually take; radius is tight and unapproved seats are included | OPEN (code) | matching path in `pooling_service.go` |
| 14 | M3 / A-5 | backend | `Idempotency-Key` is accepted on decide and on the admin void but never deduped — the void only survives a replay because voiding is one-way | OPEN (code) | `admin_pooling.go:855` takes the key, `:903` records it, nothing looks it up; contrast `bus_manual_refund.go:173` |
| 15 | A-9 | contract | `commissionKobo`/`reservedKobo` descriptions are swapped in the OpenAPI file and a `commissionLockedKobo` field is documented that no view produces | OPEN (code) | `contracts/transport.openapi.yaml` |
| 16 | A-1 | backend | Two admin participant routes (`confirm-payment`, `report`) were never audited by this exercise; their money semantics are unproven | OPEN (code) | not covered by any test in this stack |
| 17 | A-10 / A-12 / A-2 | backend + contract | The console must infer "settled" and "PIN locked" from prose, and `pickupArea`/`dropoffArea` are declared without a serializer | OPEN (code) | workarounds pinned in `frontend-admin/src/types/poolingAdmin.ts` |
| 18 | (driver deps) | backend | The driver app cannot show which pool a request belongs to, what the uplift pays, or the real stop order, because those fields are not projected | OPEN (code) | `dispatch.go:70-121`; `PrimaryExcessKobo()` unserialised; `participantOrder` sorts by decision time |
| 19 | F-5 | backend + mobile | **The handover leg cannot be completed by a pooled passenger.** The join transaction generates a PIN (`pooling_service.go:2487`, `generatePin()` at `service.go:616`) and the driver's `POST /driver/trips/:id/pooling/participants/:pid/verify-pin` compares against it (`pool_driver_service.go:432-461`, route at `ride_pooling_routes.go:106`) — but nothing ever tells the commuter what it is. `PoolParticipantView` omits the field by design ("no read endpoint returns it", `pooling_service.go:817-819`) and the join `INSERT … RETURNING` scans only `participantID`. Solo rides solve this correctly: the trip response adds `tripPin` under `includePin && callerID == riderID` (`mobility_service.go:549-551`). The fix is that same caller-scoped one-time inclusion on the join answer, not a new reveal endpoint — and it must land together with the wire-layer privacy guard in `mobile-app/reactnative/src/features/mobility/utils/poolingWire.ts`, which strips PIN-shaped keys by name and would otherwise swallow it. | OPEN (code) | locators above, read 2026-12-25 |
| 20 | N4 / N5 | admin | A stranded pool has no owning surface until the exception queue sees it; cheaper wins than the projections above | OPEN (code) | audit reports 1b/5 |
| 21 | F-6 | env/ops | Staging has no QA pool with a free seat, so the join journey cannot be re-walked without seeding one | OPEN (ops) | `7-live-state` census |
| 22 | (PIN codes) | contract | `PIN_MISMATCH` / `PIN_LOCKED` are on the wire but outside the contract's 12-member `PoolErrorCode`; `INVALID_PIN` was a mobile-only fiction | FIXED `bdfca6f7e` (client) / OPEN (contract) | `model.go:72`, `pin_attempts.go:29` |

## User-friendliness, separate from defects

- The driver had no pooling journey at all; it now explains what it knows and what it does not — a lockout prints the server's `retry_after_s`, and a support lock (423) prints no countdown rather than a fake one (`bdfca6f7e`).
- Handover PIN entry no longer offers a show/hide toggle in verify mode, so a driver confirming a passenger's PIN is not handed a control that implies the field is theirs to reveal.
- The invite screens — web and app — refuse to print a location the projection does not carry, and say who can see the exact pickup ("only once you have joined") instead of rendering an empty label.
- Dead invitations now say which kind of dead: expired, withdrawn, or already used, because Go puts the reason in the sentence and the client keeps it verbatim.
- The admin console distinguishes "the backend is unreachable" from "there are no exceptions", which previously could render a reassuring empty table over a dead endpoint.

## Mutation evidence

Eight faults injected one at a time, all eight caught (`M1` sweep stops zeroing the locked
commission, `M2` sweep closes the pool without unwinding, `M3` unwind leaves `reserved_kobo`,
`M4` completion stops capturing, `M5` capture read counts the journal pair, `M6` confirm queue
ignores unanswered seats, `M7` registry row without its ledger line, `M8` answered-stale pool
downgraded to warn). The log was in `/tmp/ride/audit/mutations.txt`.

## Coverage honesty — what is not proven

- `VoidPoolDialog.test.tsx` cannot run on this machine: jsdom pulls undici 8.12.3, which needs Node ≥ 22.15, and only v22.14.0 is installed. Its assertions are **unverified**, not passing. A control file the pooling work never touched fails identically.
- GitHub Actions on this account is billing-locked — the run this branch's push fired reports `verify: steps=0` — so no gate above was executed by CI, and none will be until the lock is lifted.
- There is no Go test exercising `poolExceptionRowsSQL` severities; only the admin vitest drift guard pins them, so a Go-side severity change surfaces in the admin gate rather than in `go test`.
- The end-to-end authenticated walk (invite → join → handover → settle → void) has not been performed on a deployed plane, because no deployed plane carries this code. The URLs and routes were verified against Go source, pinned by tests, and probed read-only on staging.
- One auditor claimed a pool capture writes `paid_at`; that claim did not survive reading the code and is not carried above. The original report was not re-opened to record its locator, so it is filed as disproved-but-unlocated rather than cited.
- No design source was available to cross-check the new screens against: no Figma tool is connected in this session, so "matches the module's design intent" is unverified.

## Runbook to make the invite leg real on staging

1. Deploy the backend from `fix/pooling-completion-rail` to staging — it carries the public resolve mount (`ride_pooling_routes.go:94`, added in `7c05ba2bd`).
2. `railway variable set WEB_APP_BASE_URL=<staging frontend-web origin>` on the staging backend service. No workflow in `.github/workflows` sets this today; the admin console's separate `NEXT_PUBLIC_WEB_APP_BASE_URL` is unrelated.
3. Deploy `frontend-web` from the same branch to that origin so `/ride/pool/invite/<token>` exists.
4. Seed a QA pool with a free seat (F-6), send an invite, and open the resulting link in the app on the `paymaxrn` scheme.
5. Confirm the admin console names the operator after a void, and that the queue's `truncated` flag stays off for the seeded set.

## Decisions this needs from the owner

- Whether to purge the staging QA fixtures left behind (four `pool-qa-*@spotlightng.test` accounts, pools `7ef33af3…` and `c3de6eea…`, their invites and PIN-attempt rows, and 102 038 kobo held). This is destructive against a shared database and was deliberately not done.
- Whether the staging pooling flags stay enabled until #1306 and #1307 merge. They are on now, which is what makes the QA pools reachable.
- Whether the Node toolchain on this machine gets raised to ≥ 22.15 (or CI unlocked) so the jsdom gate can actually be counted as evidence.
