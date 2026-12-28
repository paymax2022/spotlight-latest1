# Ride sharing (pooling) — module state audit, 2026-12-25

Scope: the shared-ride pooling module across all five surfaces — Go backend
(`backend/internal/transport`), rider app and driver app (`mobile-app/reactnative`), admin
console (`frontend-admin`), public invite page (`frontend-web`), and the live staging planes.

Method: eight read-only audit agents worked the module from different angles (lifecycle — which
ran long enough to need its own continuation pass, `1b` — runtime, rider UX, driver UX,
admin/contract, invite journey, live staging state), their findings were re-checked against
source before being acted on, the money logic was then attacked with eight injected faults, the
fixes landed on
`fix/pooling-completion-rail` → **PR #1307** (stacked on **PR #1306**,
`fix/pooling-decide-and-handover` @ `149a69308`). A fourth pass then re-verified every rank row
against `7ac6eedd8` with four fresh read-only agents, because the fixes themselves move lines, and an
audit row written against an old head decays silently. It closed rank 23 as a phantom (the two admin
routes it complains about do not exist), reclassified rank 28 as FIXED and ranks 24, 25 and 26 as
PARTLY, narrowed ranks 19 and 20 to what the tree still supports, and refreshed roughly two dozen
file:line coordinates. No rank was downgraded by evidence of a fix that had not landed.

A fifth pass then proved the decay claim on the auditor itself. `a0f70ad76` added one field to
`poolViewer` and one helper — 33 lines net into `pooling_service.go`, every inserted line above
1002 (the one change below it is the `fullNames:` field on a `poolViewer` literal at old `:3038`),
which silently invalidated every citation into that file at or below line 1002 — measured at that
commit as **28 of the 35 numbered citations into it that live outside it**, spread over 18 files: the
contract, the ADR, both design docs, the ops matrix, three Go files and ten mobile-app modules. Each was
re-derived from a content mapping between `adb82d15b` and the new head rather than by arithmetic, so a
citation only moved where the text it names still exists. What that pass did not account for was its own
commit: the
remap landed as `de06673cd`, whose diff into that file is `+6/-5` with one of the additions inside
the comment block at 1003, so the shift it applied (33) was 34 by the time its own tree existed, and
every citation it moved below line 1003 landed one line short of the text it names.

Four that were imprecise before the shift were sharpened to the line
carrying the quoted SQL (`contracts/transport.openapi.yaml` twice, `pool_driver_service.go:126`,
`types/pooling.ts:369` all pointed at the CAS `UPDATE` while the clause they quote is three to
eight lines lower, inside `:2562-2570`). Re-reading rank 13's evidence in the same pass found it
understated itself: `trip_pools` has five `SET state=` writers, not four — the fifth is
`pooling_service.go:3319`, the last-seat approval inside `PoolDecideRequest` — and the other four
`SET state=` hits in these files write `trip_pool_participants`, which is why they were being
counted as pool transitions.

A sixth pass then re-opened every numbered citation in the rank table and checked it by reading the
cited lines, which is what found the fifth one's off-by-one. **58 locators moved onto `4bc9911be`**:
32 in `pooling_service.go` that owed the missing +1; 8 in that file whose number was wrong *before*
any shift — the `PoolConsent` phase refusal, the join's `generatePin()` argument, the invite spend,
`func MyPoolSeats`, `func previewOf`, `func inviteWhy`, `poolViewer`'s closing brace, and the
sentence that quoted "no read endpoint returns it" from a comment reading, at HEAD, "There is
deliberately no `pin` field" (`pooling_service.go:823-828`); 13 inside `pool_settlement.go`; and 5
across `admin_pooling.go` and `ride_pooling_routes.go`. The `pool_settlement.go` set is the one no
pass had tracked, and it was not caused by `a0f70ad76`: `git diff --numstat adb82d15b HEAD` lists no
entry for that file, so its numbers were still `df03f21a5`-era coordinates sitting 40 to 73 lines
low — `func findPoolSettlement` sits at `pool_settlement.go:920-943` and was cited at `:847-869`.
Three bare `:NNNN` tokens also inherited the wrong filename from the citation run they sat in and now
name their file. The rule this document already states of itself — anchor on a symbol, because a line
number in prose is a decay product — applies to the document in full, and the residue is recorded rather
than hidden. This file is not the only place a line number was written: **36 prefixed citations into
`pooling_service.go` still sit in 18 other files** at `4bc9911be` — ten mobile-app modules, three Go
files, the ADR, both design docs, the ops matrix and the contract — plus bare `:NNNN` runs that inherit
them. They sit at three vintages. The 28 the fifth pass followed owe it the identical +1. Others
predate
that clamp and were never re-derived, and the worst is 180 lines out —
`docs/superpowers/specs/2026-12-21-ride-sharing-pooling-design.md:592` names `markPoolCompensationFailed`
at `:2734`, where the function opens at `pooling_service.go:2951`. A few are deliberately historical,
quoting a coordinate as it stood in the commit being discussed. Which of the 36 is which gets settled
line by line in the commit immediately after this one, which fixes every one that names live code.
It did, and the same rule then had to be applied a second time: pass seven rewrote 60 tokens across
those 18 files, and pass eight went after the citations that name the *other* files this branch moved —
which a filter keyed on one filename cannot see — including three runbook claims that were simply false.
Both are measured in the gates section below rather than asserted here.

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
run them — until pass twenty-six. Staging served `291f9798f` for every row below that says "live
today"; since 2026-12-25T20:31:30Z it serves this branch's `2b882a644`. See *Coordinates move (pass twenty-six)*.

A third pass then closed what the first two had only written down, and each of its commits is
named where it lands below: `32216f915` (close honours the seats it promised, and settlement
refuses a ride nobody rode), `ff6235467` (the console labels the new exception), `6ac285786`
(the commuter finally learns their own handover code), `3ebc0b819` (comments and contract
prose that described guards which did not exist), `0e5084127` (this file's own rank-30 claim,
checked against the release paths and found wrong in both halves). That pass also turned up three
claims in *this file* that had outgrown their evidence — the coverage bullet about a cancelled ride
never being tested, the count of kinds the exception register emits, and the `seatsTaken` wording it
had quoted as divergent — all corrected here rather than left as a record of an older reading.

An eleventh pass read the rider's own share screen against the server's decide rule, instead of the
other way round, and turned up two things the ten before it had not: the organiser — whom
`DecidePoolRequest` accepts as a decider and records as one — had no request queue on the only screen
they ever use, and that screen was telling them a request "still needs the driver's approval"
(ranks 34 and 35, both found there and both fixed by `e0bfca6b3`). A twelfth pass did not look at
pooling at all. It asked a question this file had never asked — *is every prop this plane's shared
components declare actually rendered?* — and scanned each `src/components/*.tsx` for a name that
appears in a destructured props header and nowhere after it. One hit: `StateView` never rendered its
secondary action, so an invitation screen's "Try again" and a restaurant owner's "Feature my
restaurant" had been invisible since `0edc8e05b` introduced the prop. That is rank 36, fixed in
`f5895c330`, filed here because the pooling journey was leaning on it without knowing.

## Verdict

The pooled-ride lifecycle is correct in code and covered by tests on the branch. **Staging has run this
branch's backend since pass twenty-six** (`2b882a644`), and since pass twenty-seven staging's `frontend-web`
and `frontend-admin` run the same sha with `WEB_APP_BASE_URL` pointing at the staging web origin; **production
runs none of it**, and nothing from #1306/#1307 has shipped. Actions on this account is billing-locked, so the
deploy pipelines that normally carry a branch to staging do not run — every staging change named here was made
by an explicit sha mutation and reverses the same way. Rank 53 puts dates and a radius on that clause: since
2026-12-22T20:29:26Z no runner job belonging to this account has started at all — not a PR check on any of the
21 open PRs, not one leg of the release train — Dependabot's own service-side update runs excepted.

What a user can do today, live:

| Surface | Today, deployed | On this branch |
|---|---|---|
| Rider: want a seat, find, quote, join, pay | nothing in the app leads to shared rides — the module is reachable only from a friend's deep link — and a joined passenger is never told the handover PIN the driver is asked to enter (F-5, rank 7) | a "Share a ride" tile on the mobility hub, present only where pooling is mounted (`77dfd5e9d`), the join answer now carries the commuter's own `handoverPin` with a `no-store` response and a `/mobility/pools/mine` fallback for anyone who joins from another device (`6ac285786`), and handover PIN fields stop offering a reveal toggle; the organiser answers the requests their own invite produced from the trip's share screen rather than waiting for a driver to open theirs (`e0bfca6b3`) |
| Rider: open an invitation | dead end — staging minted a link to the production origin, which 404s, and the app has no route for the link. **Both halves closed on staging at pass twenty-seven:** `WEB_APP_BASE_URL` is live in the container and `/ride/pool/invite/<token>` answers 200; production is unchanged | web landing page + public BFF read + `ride-share/invite/[token]` screen, and the "Try again" that screen asks for is now actually on it (`f5895c330`) |
| Driver: see and work a shared trip | no pooling surface at all | shared-ride card, pool detail route, lockout copy that reads the server's numbers |
| Admin: work the exception queue | one 50-row page, one 409 message for three different facts, no record of who voided | full cursor walk, per-cause refusal copy, audit card, six per-pool exception kinds over seven `pooling-*` registry rows — the newest pair being the two halves of the same silence: a pool on a ride nobody took (`pooling-dead-ride`) and a pool on a ride somebody did take whose second fare was never reserved (`pooling-escrow-gap`) |
| Money: completed pool | commission captured, holds released | same, plus the expiry path no longer strands a hold |
| Money: cancelled ride | the cancel leaves its pool `CONFIRMED`, and the reconciler's selector has no trip-phase filter, so the next tick settles it — commission captured, receipts written (rank 4). Read from the code staging ran when the row was filed; pass twenty-six walked the close and confirm edges on this branch's build, but never a cancel-then-settle | the settlement sweep refuses instead (`ErrPoolTripNotRidden`, logged as `POOL_SETTLE_REFUSED_DEAD_TRIP`) and the refusal has a queue of its own (`pooling-dead-ride` / `POOL_TRIP_NOT_RIDDEN`), so no revenue is booked for a ride nobody rode and a human sees it. `CancelRide` still does not touch `trip_pools` — the pool waits for a void, which is the owner decision below |
| Money: wallet-funded commuter | assumed to be a hygiene gap — "the pledge is never collected or refunded", filed against `reserved_kobo`, which turned out to be the **driver's commission record**, not the commuter's | worse than assumed and now correctly described: **the ride cannot be completed at all.** No escrow row is ever opened for a joiner, `settlePool` refuses with "money was never reserved for it" (`pool_settlement.go:846-848`), the sweep retries it every 60 s and logs (`:734-745`). There was no console exception kind matching a `CONFIRMED` pool in that state; there is one now — `POOL_JOINER_WITHOUT_ESCROW` / `pooling-escrow-gap`, added at `1ca87af2b` (rank 37) — which makes these pools *findable*, not finishable: the operator's half is a queue, WP-C's half is the escrow row. The cash rail works; the default rail does not. Still open (B1 / WP-C), still its own PR, and the reason this branch should not be enabled on wallet traffic — which is the same decision as whether `POOL_PAYMENT_METHOD_UNSUPPORTED` should simply answer at join until WP-C lands, asked in the owner list below |

## Findings, most consequential first

Severity is mine after re-reading the code; where an auditor's own rating differed it is noted.

Three rows are harder blockers than their rank suggests, and the ordering between them is a
judgement call rather than a measurement: **rank 4 (cancel then settle)** books revenue and moves
a stranger's escrow on a ride that was cancelled, **rank 5 (B1)** stops a wallet-rail ride from ever
finishing, and **ranks 6 and 7 together** make the handover step unwinnable — the commuter is never
told the PIN (rank 7) and the fifteenth wrong guess by the driver is unrecoverable (rank 6).
Everything else degrades the experience or the audit trail without stopping a ride.

This table was re-ranked by a second pass over the consolidated index. Seven rows are new to it:
six verified defects (ranks 4, 6, 11, 14, 15 and the comment defect at 29) and one fix landed by
this branch (rank 10, the rider entry point). The rows that moved are named rather than silently
shuffled: old 19 (F-5) to 7, old 5 (A-6) to 8, old 4 (B1) to 5, and everything between by one.
The reason for moving F-5 up is not taste — ranks 6 and 7 are two halves of one failure, and the
earlier table, ordered partly by surface, had put fourteen rows between them.

The third pass appended four rows and rewrote one, so every id above stays citable: rank 29 was
corrected in place (the phantom kind, now fixed, with the count and the locator that had drifted
beside it), and ranks 30 to 33 are new — a compensation marker no predicate queries (found while
fixing 29, because the comment claiming one did was the claim under test), a display divergence
`pool_close_live_db_test.go` already logs, and the two contract-vs-server splits this branch was
opened to settle, written as rows so a reader can see what was closed rather than only what
remains. Nothing between 1 and 28 was renumbered.

Counted off this table on this branch's twenty-fourth-pass head, so the number can be re-derived rather than
trusted: of the 44 rows, **26 are FIXED**, **3 are HALF FIXED** (rank 4, where the money half is closed and the
cancel cascade is an owner decision; rank 14, where the sweeper survives a flag-off but the admin
rail does not; rank 40, where the dead-ride exit and all four surfaces that contradicted it are closed and the
missing collect rail for a riding pool is an owner decision), **3 are PARTLY** (24, 25, 26), **1 is CLOSED as a phantom** (23), and **11
remain OPEN**. Three of those are ops, not code — 12 (staging's `WEB_APP_BASE_URL`), 27 (the
deployed planes) and 38 (how much of the admin and web packages a green lane actually covered) —
and the other eight are writable defects: 5 (B1, kept out of this PR on purpose),
6, 19, 20, 21, 30, 31, and 39 — the last filed at pass fifteen and the only one of the eight whose
fix lives mostly in the *app*: the rider client mints a fresh `Idempotency-Key` inside every call, so the
two server paths that genuinely dedupe (rank 21) cannot be reached from the product at all. Rank 11 joined the FIXED column at `a0f70ad76`, rank 15 at
`85d198758`, rank 8 at `7144bd08b`, rank 22 at pass seventeen, rank 13 at `1d50966b6` and `ab715fc24`; rank 31 gained the reason its obvious fix is wrong. Rank 40 arrived the least comfortable way: pass twenty-one wrote the state that made it reachable, and the row is filed against that commit rather than against chance. Ranks 34 and
35 are new — the rider-screen pass found them and the fix landed in the commit whose subject
names them (`e0bfca6b3`), which is worth stating outright, because a table that only ever grows the
OPEN column is no more checkable than one that only ever grows FIXED. Rank 36 arrived a different
way: it is not a pooling finding at all but a component defect the pooling invite screen was leaning
on, found by scanning every `src/components/*.tsx` for props that are declared and never rendered, and
it is closed at `f5895c330` with the pre-fix failure count recorded rather than the post-fix green
one. Precision about the filing, because this document's premise is that its numbers can be
re-derived: 34, 35 and 36 were *filed* in `dde69a5f6`, one commit after their fixes, since a row that
cites a sha cannot be committed inside it — the same two-commit shape rank 37 follows here
(`1ca87af2b` then this document). Rank 37 is the first row filed *against* a rank that stays open: it is
the console half of rank 5, closed at `1ca87af2b`, and it is counted FIXED because an operator can
now see the pools — while the money defect that creates them is rank 5's to carry. It is also the
first row here verified by executing the SQL rather than reading it: a throwaway Postgres cluster
on a mirror schema classified all eight seeded pools as intended, which is what the skipped
live-DB tests could not say. Half a row's remainder is a decision rather than a diff in each of
4, 14 and 31, and those are named in the owner list below rather than counted as work. Rank 39 is
counted as work and *not* taken: holding a key per intent is a change to how the money rails retry, and
because `PoolConsent` answers a matching key with the original stored result, a key rotated too slowly
converts a genuine second request into a stale success. That is a worse bug than the one it removes, and
it cannot be walked here for a new reason: staging now *does* run this branch, but the rotation was never
written, so there is no second behaviour to execute — only the header's live ignore, measured at rank 39.

Recounted off the same table on the twenty-fifth-pass head, because three rows arrived since: **47 rows,
29 FIXED, 3 HALF FIXED, 3 PARTLY, 1 CLOSED as a phantom, 11 OPEN** — and those eleven are the identical set
named above (5, 6, 12, 19, 20, 21, 27, 30, 31, 38, 39). That is the check worth publishing on a pass that
only adds rows: nothing left the OPEN column, because this pass closed the defects it came to report rather
than working the backlog, so the queue that needs an owner's decision is unchanged and rank 47 in particular
is a finding *against* this pass's own first attempt, not against the product.

### Coordinates move (pass twenty-three, 2026-12-25)

Every rank row above quotes the line numbers of the commit named in its own evidence cell, and five
commits after the last full re-derivation moved them. Measured against the pushed tip `f0e03b3f8`:
`admin_pooling.go` 1162 → 1197 lines (+35, from `c271348b9` and `4e1b0ca38`), `pool_settlement.go`
1047 → 1130 (+83, from `589b1a00f`), `pool_driver_service.go` 576 → 577. `pooling_service.go` (3823)
and both contract files (3534 / 20502) are unchanged in length, so a citation into either of those
still lands where it did. Rather than renumber the locators scattered through the prose — the decay
this section exists to record, and the reason rank 29 anchors by symbol instead — the current map for
the moved files is stated once here, every line re-derived from this tree:

| What | Now | Cited as, before the move |
|---|---|---|
| `poolVoidGate`, six operator answers | `admin_pooling.go:937-969`; `case "IN_TRIP"` at `:941` | `:900-909`, "the `default:` arm" |
| unreadable-ride refusal | const `:919`, sentinel `:926`, gate answer `:957-958`, `loadTripPhase` `:981-987`, mapping `:1059-1061` | — (the case answered 500) |
| `func (a *AdminService) VoidPool` / its `poolAudit` / after-image | `:1028` / `:1087` / `:1107` | `:882` / `:927` / `:947` |
| the void's two `NewError` sites | `:1061` (unreadable), `:1068` (gate refusal) | `:949-954` |
| void `idempotency_key` write / rollback note | `:1090` / `:1021-1027` | `:930` / `:875-881` |
| CANCELLED-as-`close_reason` writer in the void | `:1082` | `:922` |
| console detail read (`fullNames: true`) | `:640` | `:587` |
| `SettlementState` field / set / documented | `:65` / `:892` / `:508` | `:64` / `:839` / `:455` |
| exception register | `poolExceptionSQL` `:171-204`, `poolExceptionRowsSQL` `:208-315`; `POOL_JOINER_WITHOUT_ESCROW` at `:195-203` and `:295-309` | `:170-307`, `:194-202`, `:294-307` |
| `settlePool` / dead-ride refusal / voided refusal / escrow-gap refusal | `pool_settlement.go:810`, `:829`, `:936`, `:911` | `:733-737`, `:845-848` |
| `findPoolSettlement` / primary-rider fallback / cash receipt branch | `:1003-1026`, gate `:1018-1024`, `:881` | `:920-943`, `:935-941`, `:812` |
| `settlePoolMirror` / `poolSettleOwns` / `poolSettleMirrorStates` | `:526`, `:422`, `:416` | `:485`, — (added by `589b1a00f`) |
| `expireStalePools` and its own write / sweep / completion edge | `:557` + `:601` / `:748` (state list `:757`) / `:970` (state list `:978`) | `:548-561` + `:596` / `:708-717` / `:895` |
| console client seam | `poolFailureKind` `poolingAdminService.ts:92`, dispatch `:106`, `stateConflictKind` `:135`; `poolingAdmin.ts:48-60`, `:241`, `:429` | `:98-99` and `:103`; `poolingAdmin.ts:47-59`, `:427` |

Two facts changed, as opposed to numbers. The void no longer answers an unreadable ride with a 500
(`c271348b9`, console card `4e1b0ca38`), and settlement no longer walks a voided pool back to SETTLED
(`589b1a00f`). Both are rank rows of their own now — 41 and 42 — and rank 43 is the contract gap this
pass found and deliberately did not patch mid-sweep. **That last clause is pass twenty-three's state,
not this file's:** pass twenty-four closed 43 and 44 in `66667349c` and wrote the two contract files
longer on purpose, which is what the section below is for. Rows 41 to 43 are counted in the census above;
the pass narratives below them are left in the tense they were written, because they record what was
measured when the lane ran, and a pass narrative that is quietly updated stops being evidence.

### Coordinates move (pass twenty-four, 2026-12-25)

Pass twenty-three's map closes with the claim that "both contract files (3534 / 20502) are
unchanged in length, so a citation into either of those still lands where it did". `66667349c` made that
false on purpose: rank 43 and rank 44 could only be closed by writing response rows, and a rail
filed to avoid a line shift is still a rail nobody can generate a client for. `contracts/transport.openapi.yaml`
is 3534 → 3549 lines (210 paths, unchanged) and `contracts/openapi.yaml` is 20502 → 20578
(737 → 739 paths, because two rails the router mounts had never been published); the documented
operation count `contract-check` reports moves 2377 → 2379 with them.

Every insertion sits at or below `transport:3147` / `aggregate:20219`, so the schema-region
citations this ledger leans on — `:14`, `:334`, `:336`, `:343`, `:353`, `:367-368`, `:378`, `:400`,
`:409`, `:423-424`, `:529`, `:534`, `:556`, `:563` — still land where they did, which is why the
shift is expressed as a table instead of a rewrite of every row above. Each row was derived by
matching a six-line window of the pre-edit file against this tree, then walking it back; a citation
whose window contains an insertion was resolved from its enclosing path key instead.

| Cited before | Now | The line today |
|---|---|---|
| `transport.openapi.yaml:3147-3162` | `:3147-3165` | the join operation's `responses:` block, now 10 codes |
| `transport.openapi.yaml:3323` | `:3329` | close's `summary:` — the promise rank 20 calls unread |
| `transport.openapi.yaml:3467` | `:3475` | `/admin/transport/pools:` |
| `transport.openapi.yaml:3474` | `:3482` | its `exceptionOnly` parameter |
| `transport.openapi.yaml:3498`, `:3509`, `:3533` | `:3507`, `:3522`, `:3547` | the three `Missing mobility.pooling.…` 403s |
| `transport.openapi.yaml:3518-3522` | `:3527-3531` | the void's summary block |
| `transport.openapi.yaml:3531`, `:3534` | `:3540`, `:3548` | the void's 409 enumeration (the runbook and two evidence rows cite both) |
| `openapi.yaml:20223-20228` | `:20250-20259` | the aggregate's copy of join's refusals |
| `openapi.yaml:20377`, `:20401` | `:20440`, `:20468` | the accept-/decline-sharing path keys |
| `openapi.yaml:20504` | `:20577` | the aggregate's void 409 |

Three citations in these documents were **already** wrong before this commit, which the re-derivation
found rather than the shift: the design spec's decide responses were given as `:3168-3174`, which is
the close operation's request body (the block is `:3291-3298`); rank 28's verify-pin pair was given as
`:3334`, `:3364-3367`, seven lines above the statuses it describes (they are `:3382-3385`); and
evidence row D-6's three `'402':` hits were recorded seven stale (they are `:3159`, `:3296`, `:3421`).
Those three were re-derived from the file rather than shifted by the table, and the runbook, the ADR,
the design spec and the two reproducible evidence rows now carry the corrected numbers. Rank rows and
pass narratives above keep the coordinates of the commit their own evidence cell names — the convention
stated at the head of the previous map — and this table is what translates them.

### Coordinates move (pass twenty-five, 2026-12-25)

Both maps above publish a translation table and leave the rows alone, on the argument stated at rank 29:
numeric citations are the decay and symbol anchors are the cure. This pass did it the other way anyway.
The reason is not that the argument stopped being right — it is that a table which has to be consulted in
order to check one claim is a claim nobody checks, and the shift was no longer twenty rows a reader can
hold in their head: `0485d9249` moves 96 citations into `pooling_service.go` alone.

`pooling_service.go` 3823 → 3860 (`callerHostsPool` at `:1204-1216`, the discovery skip and its comment at
`:1341-1354`, and two rewritten comment blocks on the nearby SQL), `poolingWire.ts` 701 → 733,
`pooling.mock.ts` 534 → 546, `app/mobility/ride-share/seat/[tripId].tsx` 292 → 384,
`transport.openapi.yaml` 3548 → 3552, `openapi.yaml` 20577 → 20579. Of the 239 citations in this tree that
name those six files, 140 sit below an inserted line and were rewritten; the other 99 are above every hunk
and keep their numbers, which is why rank rows 1 to 17 barely move and rows 18 to 44 move a lot.
Ranks 45 to 47 below are new here, so their coordinates are written against the tree as it stands and carry
no translation.

The rewrite is mechanical, and it is proven rather than asserted. Each file's `git diff -U0` was turned into
a piecewise old→new line map, and a citation whose target falls *inside* an edited hunk was never
renumbered — the text it named no longer exists in that shape, so it needs a reader. None of the 140 needed
one. Then, in this order:

- **before** the write: for all 140, HEAD's old range compared byte for byte against the tree's new
  range — 140 identical, 0 mismatched, 0 landing inside rewritten text;
- **after** the write: every changed line of every touched file compared against its own HEAD self,
    requiring that only a citation's digits moved — 125 re-anchored citations re-checked, 0 wrong targets,
    0 damaged lines, 0 files whose line count changed. Exactly one target now reads differently by more
    than its numbers (`transport.openapi.yaml:3151-3169`), and the cause is legitimate: that 403
    description carries a citation of its own which this same sweep moved.

Two bugs came out of building that map, and both were the kind that produce a plausible wrong number
instead of an error — which is the only reason the two checks above exist before any trust:

- `@@ -1203,0 +1204,14 @@` is an insertion *after* old line 1203, not an edit *of* it. Reading the anchor
    as edited made a citation that ends exactly at an insertion look like it pointed at rewritten text, and
    moved that line one too far.
- applying each hunk's delta to the already-shifted value, instead of deciding from the original line,
    lets a citation walk clear of a later hunk's old window and escape the inside-edited-text test. That is
    how rank 20's `pooling_service.go:1228-1238` — the eleven lines of the `poolNearbySQL` constant — first
    came out as `1245-1261`, a seventeen-line range that swallows the comment above the next constant. The
    answer is `1245-1255`.

One file changed after this proof and needs none of it: `pool_discovery_test.go` grew 195 → 206 in
`d713407b6`, and rank 47 explains why that commit exists — the battery written for rank 45 found a hole
in a guard this pass had just published. Nothing cites that file by line number, in it or out of it.

Where the tool lives is part of the record: `/tmp`, not `scripts/ci`. The sweep is reproducible against this
diff only, so the durable rule stays rank 29's — anchor a claim by symbol, keep the number as a convenience
— and this section exists so that a reader of the rows above can tell which of their coordinates were
derived by hand (pass twenty-three, pass twenty-four) and which by machine with the round-trip proof (here).

**The same sweep then ran over PR #1307's body**, because a summary that cites the old coordinates while the
record beside it cites the new ones puts the two documents in contradiction, and the body is the artefact most
people will actually read. `pr_reanchor2.py` — the ledger's tool, widened to also own bare `` `:NNN` `` cites,
whose file is inherited from the nearest preceding named citation — proposed 48 rewrites across 20 lines and
refused to guess the rest on the record: 23 cites sit above every hunk, 143 name files the sweep never opens,
0 fall inside rewritten text, 0 have an ambiguous owner, 17 bare cites have no resolvable owner, and the arrow
guard held 20 more back as history, because rewriting the left half of a published `old → new` pair destroys
the thing that pair exists to say. Applied once, then retired. What was *written* is checked differently from
what was proposed: line by line, every one of the 20 swept lines differs from its pre-sweep self inside runs
of digits and nowhere else, no old coordinate survives anywhere in the body as a locator, and the six lines
that changed by prose are six sentences named in evidence row E75 rather than an unexplained remainder. Two
numbers in this section's own first draft were wrong and E75 carries why: "48 moves" and "20 lines" had never
been tied to each other, and a proof script that stripped citations before comparing missed path-qualified and
symbol-qualified cites, so three correct moves reported as text damage. The tool is also **not idempotent** —
a second application over an already-migrated body still reports `moved=32`, because a uniform +37 shift makes
the old text match the new text at the shifted offset too, which is exactly the arithmetic the text check is
supposed to catch. A re-anchoring pass iterated to a fixed point would double-shift the document, so this one
ran once and convergence was proven by the diff instead.

### The premise dies (pass twenty-six, 2026-12-25)

Every "Not proven" above ends with the same sentence, and for twenty-five passes it was true: staging ran
`origin/main`, so nothing this branch changed had ever answered a request. That sentence is retired here.
Staging now runs `2b882a644`, this branch's tip, and four live walks have driven the whole pooled-ride
journey against it — booking, consent, share, a driver accepting with seats, an invite opened by a stranger
with no session, a join, a decide, a wrong PIN, a right PIN, a withdrawal and a close. What follows is what
that changed in this file, including three claims of my own that did not survive being measured.

**How it got there.** GitHub Actions stayed locked under the account's billing limit, so CI could not deploy
anything; the owner authorised the fallback in terms — "push the tip's backend to staging directly so we can
verify pooling while CI stays locked". The Railway deploy-by-mutation was executed against project
`e7dca861-3667-4d9a-8090-6d2f4d179ec2`, environment `6b5f27a3-a290-4574-a977-363eb21d43ad`, backend service
`70de07d8-c058-4221-b645-61c4f1ac7aa5` at commit `2b882a64402d9524de7778ffe3b31f284534a7f6`; the API answered
`{"data":{"serviceInstanceDeploy":true}}` (`/tmp/ride/stg-mutate.json`) at 20:28:39Z and the watcher this repo
owns classified the new Deployment row `23afb8fb-e4f4-46ec-b4c9-4a889126d632` as SUCCESS. Proof it stuck is not
the mutation's return value: six consecutive reads of `/api/v1/public/build` return that full sha with
`source:"env"`, `started_at 2026-12-25T20:31:30Z` and rising uptime, which is what distinguishes a deploy from
a deploy that rolled back. Migration parity was read before booking anything — 776 rows in
`supabase_migrations.schema_migrations` on staging including `20273000000003`, and this branch adds zero
migrations on top of main, so no DDL was run against the shared database to make this walk possible.

Two harness faults came out of it, both mine, both worth naming because each nearly produced a wrong conclusion.
The watcher's first report was `no-new-row`, a false red: its `--since` cutoff was stamped *after* the deploy
call had already returned, so the row it was looking for fell outside its own window. And a baseline file
timestamped 21:21 local appeared to prove staging still answered `291f9798f` an hour after the deploy landed —
this machine is UTC+1, and 21:21 local is 20:21 UTC, ten minutes *before* the mutation. Clocks and cutoffs are
why the build rail is read rather than inferred.

**The hold lifted, and it was never one outage.** `/tmp/ride/hold7.log` samples `/readyz` six times per host at
20:23Z across three planes: staging-new is `db=up redis=up`, 6/6 HTTP 200; production-1b33d is 6/6 HTTP 200 with
`db=up`; development-502c is 6/6 **HTTP 503** with `db=down redis=degraded`. E62 read a single sampling as a
staging outage and held the merge on it. The truth is plane-asymmetric — the sick plane is *development*, and
staging was healthy throughout. That does not authorise a merge (nobody has), but the stated reason for the hold
changed, and a reader of E62 should know the reason was wrong rather than merely stale.

**What the walks proved, defect by defect.** The four findings this file carried as FIXED-by-reading were
re-asked against a server instead of a source file:

| audited defect | main (`291f9798f`), walk-9 | this build, walk-26/27 |
|---|---|---|
| organiser decides a request | **500** SQLSTATE 23514 | **200** approved, **200** declined, and a replay answers **409** rather than a second 500 |
| preview/join with a PENDING request aboard | **409** "not allocated a seat" | **200** both, twice — after a decline too (`5b`, `6e`, `6g`) |
| driver verifies a joiner's PIN | **409** "no primary rider" | **200** on the right code, **422** on a wrong one (×2, same copy) |
| `GET /mobility/pools/mine`, `GET /mobility/public/pool-invites/:token` | **404** No API route matches | **200** — and the public resolve answers with no session at all |

Money was measured in both directions rather than argued. A pool that confirms with riders aboard keeps its
hold and converts it: wallet 91848 → 61848 when the driver accepts (a 30 000 hold) → 55848 when the ride
finishes (6 000 more captured), and those two legs are exactly the `commission_locked_kobo 36000` the pool row
reports against its `gross_kobo 180000` — 20%, agreeing on both sides of the ledger. The pool ends
`CONFIRMED / OWNER_CLOSED`, seats 2/3. A pool that closes with **nobody** aboard gives all of it
back: 55848 → 25848 → 55848, posted as a `DEBIT 30000` and a `REVERSAL_DEBIT 30000`, pool row `CANCELLED` with
`commission_locked_kobo=0`, `reserved_kobo=0`, `state_version` 7 (walk-28, re-checked in walk-28c). D-16 is no
longer a design intent; it is two measured ledger pairs.

**Three of my own claims died in the process, and they are the reason this section is not just a victory lap.**

1. *"The driver app has no accept-sharing surface."* It has one: `app/mobility/driver/pool/[id].tsx:186-187`
   calls `accept.mutate({expected_version, seats_offered: pool.seatsTotal})`. I nearly filed that as a rank
   after grepping the wrong directory. The screen exists; what the walks then showed is that its own copy is
   arithmetic-fragile (rank 50).
2. *"The resolve payload leaks names to strangers."* It does not: `displayNames` come back masked for every
   caller who is not the row's rider, and the three resolvers (anonymous, non-member, host) returned
   byte-identical pool projections. What was wrong was the *reason* published for it — rank 49.
3. *"The commission hold is not released when a pool dies."* My classifier searched `ledger_entries` for
   `type='CREDIT'` and reported NOT-RELEASED; the rail posts a `REVERSAL_DEBIT`, and the wallet had already
   returned to its starting balance. Matrix row 4 of walk-28 is wrong in the artefact and correct here; the
   correction belongs to the script, not the rail.

Two more script faults, recorded so a later reader reuses the fix and not the bug: walk-28's body writer used a
BSD-sed backreference (`\4` in a three-group pattern), so every raw file it saved was 0 bytes — status codes
survived, sentences did not, and for a workflow judged on user-friendliness the sentences *are* the finding
(walk-28b/28c replaced it with a `python3 -I` redactor). And walk-28b's fixture sent `seats_offered:1` on the
theory that one offered seat means one joinable seat; the server freezes that value straight into
`seats_total`, which is **host-inclusive**, so the pool had zero joinable seats and every invite died on
`POOL_FULL` before a revoke could be attempted. That trap is rank 50.

**What the walks newly found** is filed below as ranks 48, 49 and 50, and one of them is live money on the
shared database right now: pool `c3de6eea-341b-4062-81ad-baf9d8786769` sits `OPEN` with its join window 49.7
hours past, one `APPROVED` joiner aboard on a trip still in phase `requested`, and 102 038 kobo reserved —
skipped forever by `expireStalePools` precisely *because* a commuter was approved (`pool_settlement.go:564-565`),
while the organiser's own list still calls it OPEN with no hint that the window shut two days ago. The exit
works — I measured it: an organiser close reverses the hold in full — but nothing routes anyone to it.

**What is still not proven, after four live walks.** No device rendered any screen, so every sentence quoted
here is what the server answered, not what a phone shows; no browser was used on the admin console or the web
invite page. The flag-off refusal path is still unmeasured — staging has pooling flags on, and a rollback state
has never been asked. The wallet rail (WP-C) was never reached: every ride booked here was cash, so the escrow
half of settlement remains CI-lane prose. Nothing was written to production, no credential was minted, and no
merge was performed; the staging change is externally visible and reverses with the same mutation against
`291f9798fb713a67fb645c2c23117eec0a68c252`. Staging QA fixtures now exist that did not before this pass
(four accounts, several dead pools, one live held pool at rank 48), and their purge is an owner decision on a
shared plane, not mine to take. **The owner took it at pass twenty-seven:** the fixtures are gone, the ledger was
left alone, and the plane now holds zero pooling rows.

**The cross-device PIN claim is the one thing measured on the stuck pool itself, read-only.** The row at rank 48
was deliberately not mutated, but its two participants are QA accounts, so the trip rail could be asked as each
of them. As the approved **joiner** (`82fe1650…`), `GET /mobility/rides/{trip}/pooling` answered 200 with top-level
keys `handoverPin` and `pooling` — the sibling present (length 4, value not recorded here), `Cache-Control: no-store`,
and no PIN-shaped key anywhere inside the pool object. As the **organiser** (`3542b19a…`) the same call answered 200
with `pooling` only, because her participant row has `pin IS NULL`: the host boards with the trip's own PIN, which is
what `pool_driver_service.go:490-494` refuses a handover check for. Two consequences, both corrections to prose in
this file. The re-answer that the seat screen depends on (`seat/[tripId].tsx:119`, rendered at `:296-297`) is now a
measured server behaviour rather than a handler test. And the projection that carries it is the *trip* rail: `GET
/mobility/pools/mine` was captured too and its `seat` objects are `id, joinedAt, role, state` — no code — so any
sentence that implies `/pools/mine` returns a handover PIN is wrong about which rail the app reads, and the app is
right. Nothing in this paragraph required a write, a join, or a decision about the held 102 038 kobo.

**Rank 4's safe query was run, and the answer is emptier than the row assumed.** The `SELECT … WHERE t.phase='cancelled'`
this file's own runbook offers (step 7) returns **0 rows** on staging as this pass writes: no pool has ever sat behind a
cancelled trip, so the harm rank 4 describes has not happened there. Widening it explains why — `select t.phase,
count(distinct q.id), count(*), count(*) filter (where m.paid_at is not null), coalesce(sum(m.due_kobo),0)` over
`trip_pools q join trips t on t.id=q.trip_id left join trip_pool_participants m on m.pool_id=q.id` gives exactly one
group: phase **`requested`**, **12 pools**, **23 seats**, **0 paid seats**, **7 501 459 kobo** of per-seat `due_kobo`.
Every pooling row on the plane, including this pass's walks and rank 48's stuck pool, is a booking that never moved. That
is the strongest available argument for the branch's dead-ride gate being a *backstop* rather than a hot path — and the
strongest argument that the module has never been exercised past boarding anywhere outside a test.

Census after this pass, recounted off the table's status column rather than carried over: **50 rows =
30 FIXED + 3 HALF FIXED + 3 PARTLY + 13 OPEN + 1 CLOSED**. Two of the three new rows are OPEN because measuring
the workflow on a real server found things reading it had not; the third (rank 49) is a published sentence that
a live response disproved, corrected in the same pass it was filed.


| Rank | id | Surface | Consequence a user or the ledger would feel | Status | Evidence |
|---|---|---|---|---|---|
| 1 | (completion sweep) | backend | A pool that expired with nobody aboard kept its driver commission locked in the hold account and booked no revenue; staging was carrying three such pools at 102 038 kobo each | FIXED `d2bd5a1dd`, `6f361bbf5` | `pool_settlement.go:548-561`, `:596` |
| 2 | (settlement capture) | backend | `captureCommission` existed but nothing called it, so a completed pool never moved its held commission to revenue | FIXED `d2bd5a1dd` | `pool_settlement.go:806-809`; at `149a69308` the only non-test occurrence was the definition |
| 3 | (admin capture read) | admin | The console counted both legs of a capture journal pair, showing twice the locked commission | FIXED `3f232b1dd` | `AND e.type='DEBIT'`; M5 caught the pre-fix read |
| 4 | (cancelled ride keeps settling) | backend | **A ride the commuter cancels is still settled as though it ran.** `CancelRide` moves the trip to `cancelled`, refunds the escrows whose reference starts `trip:<id>` and bumps the driver's counter (`mobility_service.go:415-446`, `refundTrip` at `:456-483`) — and the string `Pool` does not occur anywhere in that file (0 hits). Nothing closes or even reads `trip_pools`, so the pool stays `CONFIRMED` with `APPROVED` seats and `paid_at IS NULL`, which is precisely what the stranded sweep selects: its WHERE clause filters pool state, participant state and `t.updated_at` staleness, never `t.phase` or `t.cancel_reason` (`pool_settlement.go:708-717`). On the **cash** rail `settlePool` then captures the commission hold into revenue (`:733-737`), writes each seat's receipt (`:849`), flips the pool (`:854`) and the trip mirror (`:866`) — revenue booked for a trip nobody took, and no register row can see it: `settlePoolMirror` zeroes `reserved_kobo` (`:486`), so `HOLD_WITHOUT_CAPTURE` is false, and receipts now exist, so `STRANDED_ESCROW` is false (`admin_pooling.go:236-244`). On the **wallet** rail it fails instead of quietly finishing: the primary's escrow has just been refunded, so `findPoolSettlement` matches neither `escrowed` nor `settled` (`pool_settlement.go:920-943`; exact-match SQL at `:133-134`) and `settlePool` refuses at `:845-848`, which the sweep logs and skips (`:737-742`) — forever, while every joiner's `pool:<poolID>:p:<participantID>` row (`:60-62`), untouched by `refundTrip`, does get carried to settlement. Live today, not branch-only: the commit staging ran when this row was filed, `291f9798f`, has the same 0-hit `mobility_service.go` — and so does `2b882a644`, which replaced it on the staging backend at pass twenty-six, so the file is now read from a deployed plane rather than only from a branch. The one place pooling consults a trip phase is on the way in — `PoolConsent` refuses to open a pool on a `cancelled` ride (`pooling_service.go:1769-1771`) — never on the way out. **On this branch the way out answers too**: `poolTripIsDead` + a refusal at the head of `settlePool` (`ErrPoolTripNotRidden`, logged `POOL_SETTLE_REFUSED_DEAD_TRIP`) stop the capture, the receipts and the flip for any pool whose trip is `cancelled` or `no_show`, the sweep's per-pool failure comment says so out loud, `poolExceptionSQL`/`poolExceptionRowsSQL` name the shape `POOL_TRIP_NOT_RIDDEN` (critical) and it is registered as `pooling-dead-ride`, so the platform no longer books revenue for a journey nobody took and an operator has a queue to work rather than a log to read. What is *unchanged* is that the cancel itself still mints the state: the pool sits `CONFIRMED` with its pledges held until a human voids it, because `CancelRide` still does not touch `trip_pools`. | HALF FIXED `32216f915` (money half) / OPEN (the cancel cascade, an owner decision) — the sweep selector no longer needs a trip-phase filter because `settlePool` refuses, but the transaction that cancels a ride still has to do what `cancelPoolTx` does for a void (`pool_settlement.go:879-881`), or say in product terms why it does not | locators above, read 2026-12-25 on `df03f21a5` and `291f9798f`; regression `TestLiveDB_OverviewPoolingDeadRideQueue` seeds both phases, two decoys and a voided-pool handoff, and **skips without `TEST_DATABASE_URL`** |
| 5 | B1 | backend + web + admin | **A pooled ride booked on the wallet rail cannot be completed.** Rewritten 2026-12-25 after a column attribution error in this row: the old text said the commuter's "pledge recorded (`reserved_kobo`) but never collected", and `reserved_kobo` is not the commuter's money. It is a per-**pool** column on `trip_pools` (`supabase/migrations/20273000000000_transport_trip_pooling.sql:75`, comment at `:71-74` calls it "a per-pool reservation RECORD for the delta rule … NOT a wallet balance") and it tracks the **driver's commission** hold. The commuter's number is `trip_pool_participants.due_kobo` (`:134`), and their money record is `paid_at`/`receipt_ref`/`settlement_id` (`:146-149`). What actually happens is harsher than a stranded pledge: nothing ever opens the escrow row settlement needs. `findPoolSettlement` looks for `pool:<poolID>:p:<participantID>` (`pool_settlement.go:920-933`), and its only fallback — `trip:<tripID>` — is gated to A (`riderID == primaryRiderID`, `:935-941`), so a joiner's key matches no row, the switch's default branch returns "has no escrow settlement … money was never reserved for it" (`:846-848`), `settlePool` fails, and `CompleteTrip` fails with it. The cash rail is the one that works: `m.cashFunded()` writes a receipt and moves no settlement row at all (`:816-824`, `poolCashReceiptSQL` `:141`). The code says the missing piece by name — the comment at `:835` calls a joiner's escrow "the pool-namespaced escrow WP-C opened at approval", and WP-C never shipped: `poolSettlementReference` has **no production INSERT caller** (used only for lookup at `:308`; every other hit is a test), and `grep` for `EscrowWithGuard(`/`EscrowGated(`/`escrowCheckout(` finds them in restaurant, fractionalre, telemedicine, stays, crowdfunding and 14 transport sites — bus, solo ride, fare delta, car-hire, parcel, towing, movers, logistics, event transport, tips — with **none in the pooling rail**. `trips.payment_method` is `NOT NULL DEFAULT 'wallet'` (`20260623000000_transport_mobility.sql:34`), so the default booking lands on the broken rail and the break is exactly "one commuter took a seat": an empty pool settles through A's own trip escrow. Failure mode is silent-retry, not error: `reconcileStrandedPoolSettlements` re-drives every tick, logs `reconcile pool=… failed`, and `continue`s (`:734-745`), so the pool stays `CONFIRMED` forever with the driver's app unable to end the ride. The console used to be silent about it too, and that half is closed: `STRANDED_ESCROW` does require `q.state IN ('SETTLED','CANCELLED')` (`admin_pooling.go:176-179`, `:257`), which no CONFIRMED pool can ever satisfy, and the comment that dismissed the shape — "a healthy CONFIRMED pool has intact totals, no receipt gaps and is not OPEN" (`:181`) — is true of the older kinds and beside the point for a pool that can *never* settle. `POOL_JOINER_WITHOUT_ESCROW` names it now (`:195-203`, `:295-309`, registered as `pooling-escrow-gap`), filed and fixed at rank 37 (`1ca87af2b`). | OPEN (code, the money) — build WP-C (per-seat escrow at approval, refund on every exit that kills a CONFIRMED pool, per-seat refund on withdraw-after-CONFIRM), own PR; its *visibility* half is FIXED `1ca87af2b` and lives at rank 37, so an operator can find these pools before a driver calls | The refusal is pinned, not inferred: `TestLiveDB_PoolCompletion_WalletPoolStillRefusesWithoutEscrow` (`pool_completion_live_db_test.go:376`) asserts `CompleteTrip` **errors** with "no escrow settlement" (`:389-394`), the pool stays `CONFIRMED` (`:396`), `trips.settlement_status` is not `settled` (`:403`), and there are zero receipts, zero capture legs, zero `cash_fee` (`:411-420`) — a live-DB case, so it SKIPPED on this machine and this row rests on the source, not on a run — and the scratch-cluster run at rank 37 does not stand in for it: that executed the console's six predicates in SQL, not `settlePool`'s refusal in Go. Its doc block at `:364-375` states outright that nothing creates the `pool:…:p:…` row. Untestable here and the reason this stays its own PR rather than joining this branch: `s.settlement` and `s.ledger` are concrete types (`service.go:55`, `:60`), `poolExecutor` (`pool_settlement.go:53-57`) is Postgres-backed, there is no sqlmock in the repo, and the six `pool_*_live_db_test.go` files are the only ones that would exercise a settlement change — so escrow code written here would ship with zero executed coverage on the exact path that moves kobo. The guards a correct WP-C must not defeat: `settlements.idempotency_key NOT NULL UNIQUE` (`20260616220000_fx_conversions.sql:44`) is the sole double-collect protection because `reference` is indexed but **not** unique (`:54`); `settlements.total_kobo CHECK (> 0)` (`:37`) and `trip_pool_participants_positive_ck` (`20273000000000…sql:158`) reject a zero-share leg; `escrowCheckout`'s in-transaction `EnforceCheckoutDebitLimitTx` (`service.go:178-180`) is what closes the F7 TOCTOU, so a raw `ledger.Debit` would reintroduce it; and the refund idiom to copy is one key per (pool, seq) with `ErrDuplicate` tolerated (`pool_commission_hold.go:279-289`) |
| 6 | (pooled handover lock has no exit) | backend + admin | **A hard PIN lock on a pooled hand-off cannot be cleared by support.** `VerifyParticipantPin` sends every wrong guess through the shared throttle under the key `("trip_participant", <participant id>, "handover")` (`pool_driver_service.go:495`); at 15 wrong attempts `hard_locked` is set and the answer is 423 "too many wrong PINs; contact support to continue" (`pin_attempts.go:24-30`, `:102-107`). The support rail exists — `POST /api/finance/admin/transport/pin-attempts/reset` (`finance_routes.go:2665`) — but `ResetPinAttempts` rejects any key outside its two allowlists (`pin_attempts.go:137-138`, rejection at `:148-149`: 400 `INVALID_PIN_ATTEMPT_KEY`), and pooling's namespace is in neither. Of the six `checkPin` call sites, five use allowlisted pairs; `pool_driver_service.go:495` is the only one that does not. So the sentence the driver is shown is a promise nobody can keep. Two aggravations: the console never calls that rail at all (0 references to `pin-attempts` anywhere in `frontend-admin`), and rank 7 makes wrong guesses the ordinary case, because the commuter was never told the PIN. The attempt rows themselves *are* written — the INSERT runs on every wrong PIN (`pin_attempts.go:89-98`) and the DDL has no value CHECK (`supabase/migrations/20271052000000_transport_pin_attempts.sql:12-14`); that file's comment merely documents a namespace pooling stopped using. Same code on `291f9798f`, so the plane carried it when filed; pass twenty-six moved the staging backend to `2b882a644` and this branch adds zero migrations, so the two allowlists are byte-identical and the gap is still live. | OPEN (code) — add `trip_participant`/`handover` to both allowlists and put the reset behind a console button | locators above, read 2026-12-25 |
| 7 | F-5 | backend + mobile | **The handover leg cannot be completed by a pooled passenger.** The join transaction generates a PIN (`pooling_service.go:2669`, `generatePin()` at `service.go:616`) and the driver's `POST /driver/trips/:id/pooling/participants/:pid/verify-pin` compares against it (`pool_driver_service.go:432-461`, route at `ride_pooling_routes.go:126`) — but nothing ever tells the commuter what it is. `PoolParticipantView` omits the field by design ("There is deliberately no `pin` field", `pooling_service.go:823-828`) and the join `INSERT … RETURNING` scans only `participantID`. Solo rides solve this correctly: the trip response adds `tripPin` under `includePin && callerID == riderID` (`mobility_service.go:549-551`). The fix is that same caller-scoped one-time inclusion on the join answer, not a new reveal endpoint — and it must land together with the wire-layer privacy guard in `mobile-app/reactnative/src/features/mobility/utils/poolingWire.ts`, which strips PIN-shaped keys by name and would otherwise swallow it. It compounds with rank 6: the commuter has nothing to say and the driver has a field to type into, so wrong guesses are the ordinary case — and the fifteenth one locks the hand-off in a namespace the only support rail refuses. **Fixed as this row prescribed** — no reveal endpoint: `handoverPin` is a top-level sibling of the envelope on `POST /mobility/pools/{id}/join` and on `GET /mobility/rides/{id}/pooling`, present only when the caller owns that seat, with `Cache-Control: no-store` because the body now carries a live credential (`pool_handler.go:75-103`, `:214-254`). Because a code minted at join is lost the moment the commuter reads their seats from another device, `GET /mobility/rides/{tripId}/pooling` re-answers it to its owner as the sibling `handoverPin` — measured live at pass twenty-six, 200 with `handoverPin` (4) plus `pooling` for an approved joiner, and `pooling` alone for the organiser, whose `trip_pool_participants.pin` is NULL by design — while `GET /mobility/pools/mine` (`pooling_service.go:1439`, mounted at `ride_pooling_routes.go:98`) is the caller-keyed list that gets her *to* that read: its seat objects are `id, joinedAt, role, state`, and the app's seat screen (`app/mobility/ride-share/seat/[tripId].tsx:119`, rendered at `:296-297`) takes the code from `usePoolSeat`, never from the list. The wire guard moved with it: `poolingWire.ts` still strips PIN-shaped keys from every *projection*, and `pool_pin_disclosure_test.go` pins that the one allowed key is the exact sibling `handoverPin` and that no roster, feed or admin view carries a PIN-shaped field at all. | FIXED `6ac285786` | locators above; `pool_pin_disclosure_test.go` (runs offline), `poolingPrivacy.test.ts` and `poolingJourney.test.ts` (15/15) on the app side |
| 8 | A-6 | backend | `poolAudit` **used to** answer "not my problem" when `uuid.Parse(actorID)` failed: it returned `nil` before `writeAudit` (`pooling_service.go:1530`, doc block `:1488-1492`) and its caller `poolTx` commits unconditionally on a nil callback error (`:1482-1484`), so the pool state and the ledger moved while `transport_audit_log` — the table Operations reads for "who moved this kobo" — got no row. `admin_id` is `UUID NOT NULL` with no foreign key (`20260623000000_transport_mobility.sql:237`, constraints verified live), which is why that write cannot succeed, not why it may be skipped. The void reached it at `admin_pooling.go:927` from `VoidPool` (`:882`) with the actor supplied by `admin_pooling_handler.go:91`. **Fixed:** the parse failure now returns a wrapped error naming the action, `poolTx`'s `if err := fn(tx); err != nil { return err }` rolls the whole mutation back, and the edit is line-neutral so every coordinate in this row still points where it did. Reachability was measured before it was claimed: `finance.Use(requireUserID())` (`internal/app/finance_routes.go:339`) supplies a uuid for every pooling route, and the only anonymous one — `ride_pooling_routes.go:114`, the invite resolve — calls `poolAudit` 0 times, so this closes the hazard a future write-mounted-without-the-chain walks into rather than a leak live today. The comment's alibi that a system actor `"system"` must be skipped "because the trip_events row is that record" did not survive the schema either: `trip_events.actor_id` is `UUID` (same migration, `:177`), so `recordEventTx` fails one statement before this branch is reached, and after this fix `grep -rn '"system"' --include='*.go'` over `backend/internal/transport` excluding tests is 0 hits — so no sentinel exception was added to replace it, and a sweep that wants an audit row in future needs a real actor uuid, which is what the column already demands. | FIXED `7144bd08b` | `pool_audit_actor_test.go`, offline and needing no `TEST_DATABASE_URL` because `poolAudit` takes an `auditExecer`: the uuid branch writes exactly one statement with `admin_id` = the actor and `entity_type` = `trip_pool`; six unattributable actors (empty, whitespace, `system`, an off-by-one uuid, a truncated uuid, a bare label) each return an error naming the action and saying `uuid`, and write nothing; a source guard that none of the three pooling files discards the answer (`_ = poolAudit` → 0 hits). Red on all six before the edit, green after, full backend suites pass; `grep -rln poolAudit backend/internal/transport/*_test.go` now names 1 file where the row's old evidence counted 0 |
| 9 | (invite leg) | backend + mobile + web | An invitation was a link with no destination: the resolve spent the token before the join could use it, the web host served no such page, and the app had no route for its own deep link | FIXED `7c05ba2bd`, `091d65482`, `282de1118` | `pooling_service.go:2678-2689` (join spends, resolve does not), `inviteWhy` at `:2283-2295` |
| 10 | (rider entry point) | mobile | **Nothing in the rider app led to shared rides.** `mobility/ride-share` was referenced only from inside its own folder (plus the invite screen's own fallbacks), so the hub, the trip card and the mode registry never mentioned it: browse, quote, join and offer were reachable exactly one way — a friend's deep link, which answers "a seat was offered to me", not "I want a seat". | FIXED `77dfd5e9d` | `modes.constants.ts:73-79` (a `pool` tile spread in behind `POOLING_ENABLED`, not marked `enabled: false`, because a disabled tile renders "Soon" at `app/mobility/index.tsx:243` while the backend mounts nothing at all — `ride_pooling_routes.go:80-82`); pinned by 5 new source guards in `src/features/mobility/utils/__tests__/poolingEntryPoint.test.ts`, each of five injected faults caught (inert tile, unconditional tile, dead route, tile deleted, hub ignoring the registry); mobility suite 197/197, `tsc --noEmit` clean |
| 11 | (full legal name on the wire) | backend + mobile | A commuter who joined a pool handed their **legal full name** to strangers in the car. The roster SQL projects `COALESCE(NULLIF(up.full_name,''), up.display_name) AS display_name` (`pooling_service.go:307-317`) onto `PoolParticipantView.DisplayName` (`:830-832`) for **every** viewer, and the first-name-plus-initial rule (DRV-09) lived only on the device (`poolParticipantName`, `poolingWire.ts:436-441`), whose comment before this commit said the projections carry a legal full name — the block at `:389-403` now records the split instead. So the API answer, a proxy log, a screen-reader cache or a modified client disclosed the whole name: the privacy rule was a courtesy of the shipped app, not a boundary. | FIXED `a0f70ad76` | `poolViewer` grows a second axis, `fullNames` (`pooling_service.go:950-962`), deliberately narrower than `identified` — a driver who must match a hand-off to a person needs the rider id but not the surname. `participantRow.view` runs any name that is not the caller's own through `poolPublicName` (`:976-986`, helper `:1009-1019`) unless the viewer sets it, and `fullNames: true` appears in exactly three rails — `admin_pooling.go:587` (console detail), `admin_pooling.go:947` (void after-image), `pooling_service.go:3109` (support read of a pool's requests) — because identifying a passenger is what a void, a dispute, or rank 6's PIN lock needs. "Chinedu Obi Wang" → "Chinedu W."; one word returns whole; nothing is invented for an empty name. `Initials` now derives from the projected name, which also closes the pair that shipped "CO" beside "Chinedu W.". Pinned by `pool_displayname_test.go` — three tests, no `TEST_DATABASE_URL`, so they run here instead of skipping. Residual, deliberately: the device clamp stays as the second rail for a backend that predates this. The two agree on every non-empty name because `poolPublicName` is a fixed point of `poolParticipantName` (`poolingWire.ts:437-440`), so re-rendering a clamped value cannot degrade it; they differ only when the name is empty, where the wire answers nothing and the app alone invents the word "Passenger" (`:406`) |
| 12 | G-2 | env/ops | `poolInviteURL` and `config.go:1417` both default to `https://www.spotlightng.com`, and no workflow sets `WEB_APP_BASE_URL` on the backend — so staging invitations point a stranger at production | CLOSED on staging (pass twenty-seven), still open for production | `WEB_APP_BASE_URL=https://frontend-web-staging-new.up.railway.app` was set on the staging backend and proven inside the restarted container by its own `[connect-voting] contest media base` line; the invite path that 404ed on all three planes answers **200** on staging web, and the same host's proxied resolve answers **410** `POOL_INVITE_INVALID` |
| 13 | B4 | backend | No code writes `IN_TRIP`. Any rule keyed on it — including the sweep leaving an in-trip pool alone (`pool_sweep_live_db_test.go:613`) and the admin console's IN_TRIP refusal — is unreachable, and the rider copy "the ride is already under way" can never be true | FIXED `1d50966b6`, `ab715fc24` | was no writer: the five `SET state=` sites over `trip_pools` name CONFIRMED (`pooling_service.go:3319`, `:3654`), CANCELLED (`:3759`, `pool_settlement.go:557`) and SETTLED (`pool_settlement.go:485`) — the other `SET state=` hits (`pooling_service.go:3487`, `:3674`, `:3772`, `:3779`, `pool_settlement.go:573`) write `trip_pool_participants`, not the pool; `grep -rn IN_TRIP backend/` is reads only (`admin_pooling.go:184`, `pool_settlement.go:713`, `pooling_service.go:1415`, `handlers/admin_overview.go:361`). DDL allows it (`20273000000000_transport_trip_pooling.sql:48`), no `20273*` migration creates a trigger, the state machine still advertises it (`pooling_service.go:23`), the void refuses it from a dedicated `case "IN_TRIP"` arm (`admin_pooling.go:941-961`) whose answer depends on the ride's phase, since `c271348b9` and `4e1b0ca38` and the rider copy is `poolRideMovedWords` (`poolingWire.ts:529-534`), rendered from `app/mobility/ride-share/invite/[token].tsx:310` since `a7af6df58`. Tests seed it (`pool_sweep_live_db_test.go:613`, live-DB only). Closed by writing the edge where it is already lawful to write it: `markPoolInTrip` runs from `VerifyParticipantPin` after `s.checkPin` succeeds (never before, so a guessed PIN cannot open a ride), and `casPoolInTrip` is one guarded statement whose `WHERE id=$1 AND state='CONFIRMED'` is the arbiter, so the second commuter boarding the same run replays instead of double-writing, and a lost write is returned rather than swallowed — a pool stranded in CONFIRMED is a pool an operator may void and the unwind sweep may dismantle. Offline coverage is `pool_in_trip_test.go` (4 tests, includes a source guard that the rail reaches the edge after the PIN check); `pool_in_trip_live_db_test.go` is the live twin and **was not executed here** — it skips without `TEST_DATABASE_URL`, and no booking against the shared local `supabase_db_spotlight` was made, so the legality of the statement against the real CHECK constraints stays a CI-lane claim, not a measured one. The state then reached six print sites that had never been asked to render it — five in the app (`driver/pool/[id].tsx` three, `trip/[id]/share.tsx` two, `driver/trip/[id].tsx` one, `seat/[tripId].tsx` one) and one in the console (`StateBadge` printing `In_trip` inside a `capitalize` span) — all closed at `ab715fc24` behind `poolStateLabel` and `poolBadgeParts`, with a census guard so no file under `app/mobility` may call `.state.toLowerCase()` again. The remainder is an owner decision, not a diff: `trip_pool_participants` still has no boarding column, so no client can say whether *this* reader is aboard |
| 14 | (flag off removes the exits) | backend + ops | Turning `FEATURE_RIDE_POOLING_ENABLED` off mid-incident stopped half of the money unwinding it was meant to protect. `wireRidePooling` used to return *before* `SetPoolSweepCadence`, so both pooling sweeps (`ExpireStalePools`, `reconcileStrandedPoolSettlements`) were never opted in while the function's own comment claimed the sweep was "the other exit for pools that already exist". **The automated half is closed on this branch** by `32216f915`: the cadence call now sits above the flag return (`ride_pooling_routes.go:76-79`, the check at `:80-82`) with the reason written into the block above it, and `TestRidePoolingSweepsSurviveTheFlagRollback` pins that the dial is still published — and positive, because a zero interval is the same freeze by another name — with the flag off. Measured, not assumed: all four `RidePooling` wiring tests pass on `543ec4cb2` (`internal/app` ok, 4.839s), including the 21-route mount table in both flag positions. What remains is the operator half, unchanged by this branch: the admin trio (`:134-136`) is mounted only under the flag, so in a rolled-back deployment support has the sweeper and nothing else — no queue to read, no void to press. That is not a comment that decayed or a locator that moved, it is the rollback semantics the suite argues for in as many words ("the rollback must unmount the rail, not leave a live money path reachable behind a flag nobody audited", `ride_pooling_routes_test.go:107-108`) while `admin_pooling.go:875-881` reaches the same truth from the money side ("an operator on an instance *where the rail is mounted* must be able to reach a pool that predates the rollout"). Two defensible readings, and the difference between them is what an on-call person is allowed to do during an incident — so the mounts were left alone and the question is filed below rather than answered by whoever last touched the file. | HALF FIXED `32216f915` (cadence hoisted above the flag return, pinned by a wiring test that runs offline) / OPEN (whether a flag-off instance keeps the admin void rail) — an owner decision about incident procedure, deliberately not made here | `backend/internal/app/ride_pooling_routes.go:76-82` (cadence, then the flag return), `:131-136` (admin trio under it), `backend/internal/app/ride_pooling_routes_test.go:105-110`, `:224-262` — read 2026-12-25 on `543ec4cb2` |
| 15 | (two writers, one unguarded) | backend | `trips.settlement_status` has two writers and only one of them checks the pool. The pooling path `markPoolTripSettled` refuses to flip the trip while any participant lacks a money record and propagates its error (`pool_settlement.go:418-434`). The ride reconciler's crash-safety mirror used to write the same column unguarded and discard the failure: `_, _ = s.db.Exec(ctx, "UPDATE trips SET settlement_status='settled' …")` sat at `service.go:771` until `85d198758` deleted it. The pooling file names that habit as the thing it exists not to be. Its two comments used to name the wrong line (`service.go:755`); `adb82d15b` re-pointed `pool_settlement.go:410` and `:739` at the real discard (`:771`, `:781` for the guarded call since `85d198758`), and `SettlePooledTrip`'s contract says "errors are returned, never discarded" in its doc block (`pool_settlement.go:872-886`, func `:887`). `service.go:612` is a third writer with the same `_, _ =` shape. Consequence is an integrity gap rather than a leak, and it does not heal: if that write fails, the escrows are already settled so `stuckTripSelect` (`service.go:715-724`, which needs `t.phase='completed'` and `s.status='escrowed'`) never offers the trip another pass, and `trips.settlement_status` stays wrong forever — which is what the admin console is reduced to inferring from prose (rank 24). | FIXED `85d198758` — the reconciler's mirror write calls `markPoolTripSettled` now (`service.go:781`), a refusal is logged at ERROR and the trip is not counted as reconciled; the `_, _ =` it replaced is gone rather than tag-checked, so there is one guard left. | `backend/internal/transport/pool_reconcile_mirror_test.go` → `TestRideReconcilerRoutesTheSettledMirrorThroughThePoolGuard` (runs offline, failed four ways before the fix); the behavioural half stays with `pool_sweep_live_db_test.go`, which needs `TEST_DATABASE_URL` |
| 16 | (exception queue) | admin | A pool that was answered but never confirmed looked healthy, and every stuck pool showed the same line | FIXED `2ada827a6` | `poolExceptionRowsSQL` (kind + severity + sentence) |
| 17 | (queue paging) | admin | The queue rendered one 50-row page and let an operator believe it was the whole backlog | FIXED `23e594448` | cursor walk, `POOL_PAGE_LIMIT=200`, ceiling 25, `truncated` surfaced |
| 18 | (409 collapse) | admin | Three different facts (settled / already voided / in-trip) shared one code and one sentence, so operators were sent to the refund rail for a pool that was simply already voided | FIXED `23e594448` | `stateConflictKind` reads the server's own sentence |
| 19 | M5 | backend | One of the six `close_reason` values — `DRIVER_REPLACED` — has no writer, and no code path replaces a pooled driver at all, so the admin overview arm that counts it is unreachable (same shape as rank 13) | OPEN (code) | enum at `20273000000000_transport_trip_pooling.sql:50` and `contracts/transport.openapi.yaml:336`; writers exist for the other five — LAST_SEAT `pooling_service.go:3499`, OWNER_CLOSED defaults at `:3558` and reaches the row at `:3759`, ALL_DECLINED `pool_driver_service.go:409`, EXPIRED `pool_settlement.go:557`, CANCELLED `admin_pooling.go:922`; `DRIVER_REPLACED` appears only in reads (`handlers/admin_overview.go:337`, `frontend-admin/src/types/poolingAdmin.ts:28`, `mobile-app/.../driver/pool/[id].tsx:61`) and in a hand-seeded live-DB test (`handlers/pool_overview_live_db_test.go:305,336`); as of pass sixteen the census is also stated at the two points of use — the field description on `Pool.closeReason` (`contracts/transport.openapi.yaml:534`) and the import comment in `frontend-admin/src/types/poolingAdmin.ts:21` — both written line-neutral, so no contract citation below them moved |
| 20 | M4 | backend | Discovery matches on position only, so it can offer a seat on a pool whose route cannot carry the caller; the feed's sole refusal is a seat count. (An earlier draft of this row also blamed "unapproved seats are included" — that is deliberate: `seats_taken` counts RESERVED active seats by design (`pooling_service.go:31-32`) while pricing excludes non-approving rows (`pooling/quote.go:160-161`), so occupancy and money already disagree on purpose) | OPEN (code) | `poolNearbySQL` `pooling_service.go:1245-1255` (ST_DWithin + `seats_taken < seats_total`, nothing about the caller's leg), eligibility `:1334-1337`, `ListNearbyPools` `:1251-1341`, radius default `:1256-1257`; geometry is only enforced at quote time (`pooling/quote.go:163` `ValidateLeg`). Offline coverage is mount-only (`internal/app/ride_pooling_routes_test.go:46,159`) |
| 21 | M3 / A-5 | backend | `Idempotency-Key` is declared on ten pooling mutations — the eight whose paths contain `pool` (consent, share, invites, join, decide, withdraw, close, admin void) plus `accept-sharing` and `decline-sharing`, whose paths do not — and honoured as a replay guard on two of them. Re-counted at pass fourteen, this row's own headline — "never deduped" — was too wide: **consent and join do dedupe.** `PoolConsent` answers a repeat with the original result when the stored `request_idem_key` on the primary seat matches it (`pooling_service.go:1805-1812`) and refuses a key another pool has already used (`:1848-1856`), and `JoinPool` probes *before any write*, unwinds the transaction on `errPoolReplayed` (declared `:2433`, probe `:2525-2540`) and re-reads outside it through `poolJoinReplay` (`:2991`). The gap is the other six: decide, withdraw, accept-sharing and the admin void read the header and file it as audit metadata only, and close and invite-create never read it at all. See rank 39 for why the header cannot dedupe anything from the shipped app even on the two paths that read it. | OPEN (code, narrower than it read) | `grep -n` for `request_idem_key` and for `replay` across `internal/transport/*.go` returns twelve sites, every one of them inside consent, join or `poolJoinReplay`: none in `DecidePoolRequest`, none in `WithdrawFromPool` (`:3493` writes `idempotency_key` into the audit detail and stops there), none in `pool_driver_service.go:257`, none in `admin_pooling.go:930`, none in `ClosePool`, none in `CreatePoolInvite`. Handler side: `pool_handler.go:127`, `:245`, `:358`, `:381`, `:469` all pass `ginutil.IdempotencyKey(c)`; `PoolClose` (`:405-417`) and `PoolCreateInvite` (`:271-282`) do not, and `PoolCloseRequest` (`pooling_service.go:3562-3565`) has no field to receive one, so what the contract promises at `contracts/transport.openapi.yaml:3323` is unread rather than unhonoured. `bus_manual_refund.go:174` is the contrast that shows what an actual guard looks like. Census per `1bd5416dd`: 44 transport operations declare the component. Replays of the four metadata-only sites are safe today for a *different* reason — CAS on `state_version`, the one-active-seat index, and the fact that deciding and voiding are one-way — which is why this stays a code row rather than a money emergency. Closing the last two sites means adding a field to `PoolCloseRequest` and a parameter to `CreatePoolInvite`, and every citation in this file below `pooling_service.go:3562` moves with the insertion; it is left undone deliberately, because a fix that silently invalidates forty line references is worse than a narrower open row. |
| 22 | A-9 | contract | `commissionKobo`/`reservedKobo` descriptions are swapped in the OpenAPI file (`:423-424`, unchanged since `2d6acffb1`) and a `commissionLockedKobo` field is spoken of that no view produces | FIXED — both halves. The transposed descriptions are rewritten in place at `:423-424` against the DDL and D-16, the phantom camelCase name no longer appears (`PoolAdminDetail`'s description cites `quote.commissionKobo`, which the view produces), and the console comment was the correct side of the disagreement all along — its only fault was a stale migration anchor | Truth taken from `20273000000000_transport_trip_pooling.sql:71-79,99-101`, the projection itself at `pooling_service.go:1108` (`CommissionKobo: q.CommissionKobo, ReservedKobo: p.ReservedKobo`), design §78 and `admin_pooling.go:613-617`; the corrected wording round-trips through a YAML parser, `contract:check` 46 files / 2377 operations, admin `tsc` exit 0, `poolMath.golden` 8 + drift 7 green, web `vitest run pool` 33 green. Still true that no test compares field descriptions — which is why this sat since `2d6acffb1` |
| 23 | A-1 | backend | Two admin participant routes (`confirm-payment`, `report`) were reported as never audited | CLOSED — no such routes exist. `ride_pooling_routes.go:134-136` mounts exactly three admin routes (`GET /pools`, `GET /pools/:id`, `POST /pools/:id/void`, logged as "admin 3" at `:138`), `AdminService` exposes no payment-confirm or report method, and the contract declares only those three. The row inherited a claim it had not read; re-checked against `7ac6eedd8`. | `grep -rn "confirm-payment" backend/` → 0 code hits |
| 24 | A-10 / A-12 / A-2 | backend + contract | The console must infer "PIN locked" from prose, still infers "settled" from prose on the void-refusal path, and `pickupArea`/`dropoffArea` are declared without a serializer | PARTLY — "settled" on a read is machine-readable now: `SettlementState *string` (`admin_pooling.go:64`, set at `:839`, documented `:455` alongside `outstandingKobo`). Prose inference survives where the server only refuses in words: `poolingAdminService.ts:98-99` matches `includes('already voided')` / `includes('settled')` before falling back to state at `:103`. `PIN_LOCKED` is absent from the console's error union (`poolingAdmin.ts:47-59`, 0 hits repo-wide in `frontend-admin`), and the two areas are declared (`contracts/transport.openapi.yaml:400-401`, mirrored `poolingAdmin.ts:78-79`) with no field on `PoolParticipantView` (`pooling_service.go:829-852`). Pass eighteen found *why* the prose branch survives, and it is not console laziness: `Error.Body()` (`pooling/errors.go:139-143`) puts only `{error, code, currentVersion}` on the wire and drops `Rule`, even though `Error()` prints it at `:129-134`, and every void refusal is built by `NewError` (`:171`) — the constructor that leaves `Rule` empty (`errCode` at `:156-157`) — at two sites (`admin_pooling.go:1061` for an unreadable ride, `:1068` for the gate's own answer), so the gate's six sentences (`:955`/`:958`/`:960`/`:963`/`:965`/`:967`) are still distinguishable **only** by their message. `4e1b0ca38` narrowed what that message may prove: `poolFailureKind` (`poolingAdminService.ts:92`) hands the 409 to `stateConflictKind` at `:106`, terminal states are keyed on the pool as subject (comment `:127`, regex `:133`) so a sentence about the *ride* can no longer read as a voided pool, and the sixth answer has its own card. No client can do better without a new field | `frontend-admin/src/types/poolingAdmin.ts`, `src/services/poolingAdminService.ts:98-103`; `poolingAdmin.drift.test.ts` guards codes/kinds only, never field parity. Note the screens live at `frontend-admin/app/admin/transport/pools/`, not `src/app/` |
| 25 | (driver deps) | backend | The driver app cannot tell which pool an *open request* belongs to, nor what the uplift pays, because neither is projected. Two halves of this row were overtaken by the client: on an assigned trip the driver screen resolves the pool itself via `GET /mobility/rides/{tripId}/pooling` (`app/mobility/driver/trip/[id].tsx:41-48`, link at `:172`), and stop order is recomputed from route positions on the device (`driver/pool/[id].tsx:277` via `poolStopOrder`, `poolingWire.ts:452`) | PARTLY — feed field and uplift figure still missing | `backend/internal/transport/dispatch.go:70,114-120` (`OpenRequests` projection has no pool key); `PrimaryExcessKobo()` (`pooling/quote.go:277`) reaches `sp.TipKobo` at `pool_settlement.go:279,296-298` but serialises nothing on `PoolQuoteView` (`pooling_service.go:857-873`; `PoolingMoneyCard.tsx:17` concedes the gap); `participantOrder` still sorts by decision time (`pooling_service.go:329`). Offline client coverage: `poolingShares.test.ts:101-110`, `poolingFlow.test.ts:244`, `poolingNoClientMath.test.ts:116,195`, `poolingJourney.test.ts:148` |
| 26 | N4 / N5 | admin | Cheaper operator wins than the projections above; an earlier draft said a stranded pool has "no owning surface", which the tree now contradicts | PARTLY — the surface exists on this branch: `frontend-admin/app/admin/transport/pools/page.tsx:58` (`exceptionOnly`), the detail route beside it, `VoidPoolDialog.tsx`, seven operator queues (`handlers/admin_overview.go:283,306,311,320,360,390,395` — the last two are `pooling-dead-ride` and `pooling-escrow-gap`) with client labels for all kinds (`src/types/poolingAdmin.ts:241` for `POOL_EXCEPTION_KINDS`, `:427` for `POOL_EXCEPTION_ROWS`), and the two spec invariants are DDL-enforced (`20273000000000_transport_trip_pooling.sql:58` seats CK, `:105` one pool per trip). What remains unproven is whether a *deployed* console carries it: the fallback at pass twenty-six mutated one service id, the backend, so staging's `frontend-admin` still runs its previous build, and the admin pooling rails were only ever probed with a rider token, which is the refusal path — no operator session was minted | previously cited `/tmp/ride/audit/1b…`, a report this doc declares temporary; re-verified in-repo on `7ac6eedd8` |
| 27 | F-6 | env/ops | Staging has no QA pool with a free seat, so the join journey cannot be re-walked without seeding one | OPEN (ops) | `7-live-state` census |
| 28 | (PIN codes) | contract | `PIN_MISMATCH` / `PIN_LOCKED` are on the wire but were outside the contract's 12-member `PoolErrorCode`; `INVALID_PIN` was a mobile-only fiction | FIXED `bdfca6f7e` (client) / FIXED in prose (contract) — rather than minting pool codes for a PIN refusal, `contracts/transport.openapi.yaml:367-368` now states that handover PIN refusals reuse the live `PIN_MISMATCH`/`PIN_LOCKED` shape, and the verify-pin operation declares them per status (`:3334`, `:3364-3367`: 409 / 422 / 429 / 423). Residual: `PoolingError` (`:373`) types `code` as `PoolErrorCode` with no content schema on those statuses, and the client test hardcodes the pair (`poolingWireCodes.test.ts:56-66`), so deleting the contract lines would not fail it | `backend/internal/transport/model.go:72`, `pin_attempts.go:29`; offline guards `poolingWireCodes.test.ts:56-82`, `pool_eligibility_test.go:463-469` |
| 29 | (a kind no code emits) | backend | Two comments sent an on-call reader to a Needs-attention kind that does not exist: `POOL_SETTLED_WITH_RESERVATION (admin_pooling.go:165)` (on `settlePoolMirror`, `pool_settlement.go:475`) and the same name in a test comment (`pool_completion_live_db_test.go:200`). The register then emitted four kinds — `POOL_OPEN_PAST_JOIN_DEADLINE` (warn + critical), `HOLD_WITHOUT_CAPTURE`, `POOL_ARITHMETIC_MISMATCH`, `STRANDED_ESCROW` (`admin_pooling.go:183-231` at that time) — and `:165` is above the block that emits anything. A debugging path that starts by grepping for a phantom kind loses time at the worst moment. | FIXED `3ebc0b819` — both comments name `HOLD_WITHOUT_CAPTURE` with its predicate, and the register emitted **five** kinds there, across `:191-262` at that commit, the fifth being `POOL_TRIP_NOT_RIDDEN`; it emits **six** on this head, across `:171-204` (`poolExceptionSQL`) plus `:208-315` (`poolExceptionRowsSQL`), the sixth being `POOL_JOINER_WITHOUT_ESCROW` at rank 37 — and that row exists because pass fourteen checked this sentence rather than inheriting it. Two further phantom claims went the same way in the same commit: the file header and `markPoolCompensationFailed` said the admin exception predicate counts a `pool.compensation_failed` marker, which no disjunct does (see rank 30), and `admin_pooling.go:845-857` / `pooling_service.go:2489` were cited for text that sits at `admin_pooling.go:875-881` (`VoidPool`'s rollback note) and `pooling_service.go:2336-2340` (`previewOf`) — those locators are anchored by symbol now, because a line number in prose is a decay product | a repo-wide grep (excluding `node_modules`/`.git`) for the string returns only this file |
| 30 | (a marker nothing queries) | backend | The compensation trail promises a queue it never joined. When `undoPoolHold` cannot release a commission hold (`pooling_service.go:2919`) or the sweep's release fails (`pool_settlement.go:641`, `:651`, `:665`), `markPoolCompensationFailed` (`pooling_service.go:2951`) writes an ERROR log, a `trip_events` row and a `transport_audit_log` row under `entity_type='trip_pool'`, and both it and the file header said "the admin exception predicate counts these" / "so it surfaces in Operations → Needs attention". No disjunct of `poolExceptionSQL` reads `transport_audit_log` (a repo-wide grep for `compensation_failed` finds only the producer and the design spec). What *is* covered, site by site: the sweep's failed release (`pool_settlement.go:651`) leaves `reserved_kobo` set, because the zeroing UPDATE at `:661-663` is ordered after the release and guarded on the amount read, so `HOLD_WITHOUT_CAPTURE` names it once the pool is CANCELLED. `cancelPoolTx` moves the money inside its own transaction (`reconcilePoolReservation`, `pooling_service.go:3839`), so a failure rolls the zeroing back and no divergence is left. What is **not** covered is the `undoPoolHold` case (`pooling_service.go:2709`, `:3307`): the failed transaction reverts `reserved_kobo` to its pre-tx value while the ledger keeps the extra hold leg, and while the pool is still OPEN/CONFIRMED no disjunct compares those two numbers — the only way to it is an operator who already knows the pool id and opens its audit card. The design spec (`docs/superpowers/specs/2026-12-21-ride-sharing-pooling-design.md:592`) says the marker "becomes the Operations → Needs attention item", so this is a spec promise with no implementation behind it. Confirmed on `7ac6eedd8`: no disjunct of `poolExceptionSQL` (`admin_pooling.go:170-187`) reads `transport_audit_log` at all — it is five conditions over `q.state`, `reserved_kobo`, totals, `receipt_ref` and `trips.phase`. Worse, the marker itself is the unreliable half: `recordModeEvent` routes through `writeAudit` (`backend/internal/transport/service.go:686-699`), which binds the actor to `admin_id`, and that column is `UUID NOT NULL` (`20260623000000_transport_mobility.sql:237`) — so the one call that passes an empty actor, `pool_settlement.go:641` (an expired cash pool with no driver recorded), loses its audit row and keeps only the log line and the `trip_events` row, whose `actor_id` is nullable. | OPEN (code) — deliberately not answered here. A release *does* leave a clearing signal in the same table (`pool.commission_released`, `pool_commission_hold.go:291`; `pool.commission_captured`, `:243`), so a sixth kind is writable; what stops it from being a cleanup is cost and coverage. The honest predicate is ledger truth — a pool whose hold legs exceed its `reserved_kobo` — and `poolCommissionHeldKobo` (`pool_commission_hold.go:311-323`) computes it as one SUM over **three** idempotency-key prefixes — `hold:pool:<id>:%`, `release:pool:<id>:%`, `commission:pool:<id>:%` — against one global hold account, and refuses a non-UUID pool id first (`:312-314`), while `ledger_entries` carries plain btree text indexes (`20260613030000_ledger_entries.sql:30-39`), no `text_pattern_ops`. In a detail query that is tolerable; in the list FILTER, which runs per pool on a page the console polls, it is a cost nobody has agreed to. The marker-keyed alternative is cheap (`transport_audit_entity_idx`) but inherits the no-actor hole above | locators above |
| 31 | (a closed pool keeps its seat count) | backend | `cancelPoolTx`'s guarded UPDATE sets state, close_reason, the three totals and `reserved_kobo`, and never touches `seats_taken` (`pooling_service.go:3794-3799`), so a CANCELLED pool reports the count it died with while every joiner row on it has just become VOIDED. Nothing money-facing depends on it — the CHECK only demands `1 ≤ seats_taken ≤ seats_total`, and the organiser's seat is what keeps the floor honest — but any client that renders "2 of 3 seats taken" on a dead pool contradicts the roster two lines below it. `pool_close_live_db_test.go:356-359` observes it and logs it rather than asserting it, so it is a recorded divergence and not a passing expectation. | OPEN (code, display) — and the fix is not "set it to zero": `trip_pools_seats_taken_ck` (`20273000000000_transport_trip_pooling.sql:59`) forbids 0, which is why the three sites that *do* decrement clamp instead (`pooling_service.go:3305`, `:3482`, `:3689` all use `GREATEST(1, seats_taken - n)`, with the reason written out at `:3478` and `:3684`). `cancelPoolTx` has no decrement to clamp, so the honest options are the same clamp in its UPDATE or projecting the count from live roster rows in the view | locators above |
| 32 | (close vs the contract) | backend + contract | The two documents disagreed about what an early close does to seats that were already approved: the contract described `close` as ending the pool, the code had `close` run `cancelPoolTx` on **both** outcomes, so a commuter whose seat had been approved was silently voided by A tapping "stop new joins". | FIXED `32216f915` — close now branches on whether an approved joiner is aboard: `confirmPoolTx` honours the promised seats, `cancelPoolTx` is the nobody-aboard case, non-OPEN or a caller-supplied `LAST_SEAT` is `POOL_STATE_CONFLICT`, and only A may close. Pinned by `pool_close_live_db_test.go` (four cases, skips without a database) and reflected in the contract's close summary ("existing seats and holds are honoured") | `pooling_service.go:3572-3631`, `pool_close_live_db_test.go` |
| 33 | (`seatsTaken` prose) | contract | `Pool.seatsTaken` was documented as counting "APPROVED members only" while the admission CAS (`state = OPEN AND seats_taken < seats_total`) and the one-active-row-per-rider index count **reserved** seats, PENDING plus APPROVED. The service header knew, and filed the split as a divergence with code winning over prose — which is the correct tiebreaker but leaves the next reader of the contract designing a queue that cannot exist. | FIXED `3ebc0b819` — the description states the reservation rule, the CAS and `trip_pools_seats_taken_ck`, and the header comment that reported the split now says the two agree | `contracts/transport.openapi.yaml:529`, `pooling_service.go:31-41` |
| 34 | (organiser queue) | mobile (rider) | **A rider who opened their trip to strangers could not see or answer what those strangers asked.** The queue read and the decide POST are mounted on the rider rail (`ride_pooling_routes.go:117-118`) and `DecidePoolRequest` accepts the organiser as a decider, recording which one answered (`pooling_service.go:3182-3187`) — but `app/mobility/trip/[id]/share.tsx` imported neither hook, so a seat stayed PENDING until a driver happened to open their own app, and the same screen told A the request "still needs the driver's approval". The invite leg had a human gate with no door on the organiser's side. | FIXED `e0bfca6b3` | `poolingOrganiserQueue.test.ts` (7 guards: the hooks mounted on the pool id, the poll tied to OPEN because a decide past OPEN is a 409 at `pooling_service.go:3189-3191`, the held `stateVersion` sent with the decision, per-row pending keying so one tap does not spin every card, the answered list surviving the close, decide-context copy); the row fallback mirrors `app/mobility/driver/pool/[id].tsx:151-168` |
| 35 | (promises and refusal voice) | mobile | Two sentences on the rider screen described a product that does not exist, and the shared refusal table spoke about money in the wrong person's voice. The pre-consent card promised "you approve the number before it is charged", but pre-consent there is no pool and no quote to approve (`pooling_service.go:1153-1155`) and the consent checksum gate only runs on a checksum the client has no way to hold (`:1824-1835`); `poolErrorMessage` told an approver "your new share is above the amount you agreed to" when the ceiling being exceeded is the joiner's (`:3193-3197`), "top up, then accept" when the commission hold debits the **driver's** wallet (`:2744-2748`), and "you are not a passenger on this shared ride" to the organiser. | FIXED `e0bfca6b3` | `poolDecideErrorMessage` at `mobile-app/reactnative/src/features/mobility/utils/poolingWire.ts:214-228`, with `poolingDecideCopy.test.ts` (4 behavioural cases: those four codes re-voiced, no case names the driver or a balance to a rider, every other code byte-identical to `poolErrorMessage`, an unmapped code still shows the server's own message); the replaced sentences are pinned out of the *rendered* copy by `poolingOrganiserQueue.test.ts`, which strips comments first because the corrections quote what they removed |
| 36 | (a second action nothing rendered) | mobile | **Both secondary actions the app declares were invisible**, on a component 1002 files in the plane import (`grep -rl "from '@/components/StateView'" app src`). `StateView` declares `secondaryActionLabel` / `onSecondaryAction`, its own prop comment says they render "under the primary one as a quieter link", and it ships `styles.secondaryAction` and `styles.secondaryActionLabel` — but no JSX ever read those props, so each call site wired an action into a void and nothing could tell: the props exist, so the call site typechecks and the screen simply looks finished. On the pooling plane that is the commuter whose invitation failed to resolve — shown "This invitation is gone" with one exit, leave and browse other people's rides — while the retry the screen asked for (`onSecondaryAction={() => void q.refetch()}`, `app/mobility/ride-share/invite/[token].tsx:117-118`) never appeared. The other silent victim is a restaurant owner's "Feature my restaurant" (`app/food/restaurant/index.tsx:93`). Cause traced: `0edc8e05b` added the two props, the destructure and both style keys, and no render; `091d65482` later wired the invite screen against the contract that comment described. | FIXED `f5895c330` | `stateViewSecondaryAction.test.ts` (6 guards; **4 fail on the pre-fix tree** — verified by restoring `git show HEAD:mobile-app/reactnative/src/components/StateView.tsx` over the file and running that one file: 4 failed / 2 passed, then 6/6 once the render was back). The two that pass unprompted pin invariants that were already true: a loading state offers nothing to press, and both call sites still pass their actions. The defect *class* was measured rather than assumed — every `src/components/*.tsx` with a destructured props header was scanned for prop names that appear nowhere after the header, and `StateView` was the only hit (`SearchBar`'s `payments` is a false positive: a word inside a default placeholder string, not a prop). Naming note: this is rank 36. Earlier passes of this work labelled it `M8` internally, and `M8` in the *Mutation evidence* section below is an unrelated injected fault (an answered-stale-pool severity downgrade), so the label is deliberately not carried into this table |
| 37 | (a refusal that only reaches a log) | admin + backend | **The screen Operations works from reported "Needs attention: 0" for the exact ride a driver cannot end.** Rank 5's dead end has a second half that is a defect in its own right: `settlePool` refuses with a named error, `reconcileStrandedPoolSettlements` logs `reconcile pool=… failed` and `continue`s (`pool_settlement.go:734-745`), and no predicate on the pools screen matched the result — `STRANDED_ESCROW` and `HOLD_WITHOUT_CAPTURE` want a `SETTLED`/`CANCELLED` pool, `POOL_ARITHMETIC_MISMATCH` wants broken totals (these are intact), `POOL_OPEN_PAST_JOIN_DEADLINE` wants `OPEN`, `POOL_TRIP_NOT_RIDDEN` wants a ride that was called off (this one was taken). The pools stay `CONFIRMED`, get retried every tick, and the only exit is the void dialog on the very screen that cannot list them. Fixed by naming the refusal where it lives: `POOL_JOINER_WITHOUT_ESCROW` (critical) written **twice as one condition** — `admin_pooling.go:195-203` (the boolean `poolExceptionSQL` that filters `poolAdminListSQL`) and `:295-309` (the labelled `poolExceptionRowsSQL`; the `1ca87af2b` commit message quotes the pair as `:194-203`/`:294-308`, which run one line longer because they count the Go string's closing delimiter) — because a filter wider than its labels would put every wallet pool into the exception-only list with no exception named under it, which is the drift that pair exists to prevent. Registered as `pooling-escrow-gap` (`admin_overview.go:390`), ledged in `docs/ops/admin-needs-attention-standard.md`, mirrored in `PoolException.kind.enum` and `POOL_EXCEPTION_ROWS`, and its detail sentence quotes the reference it looked for (`pool:<pool>:p:<participant>`) so an operator can confirm the diagnosis with one query instead of reading Go. Two exclusions are deliberate, for explainability rather than coverage: cash, because `cashFunded()` (== `payment_method = 'cash'`, `pool_settlement.go:116`) records a receipt and opens no settlement row by design; and dead rides, because `POOL_TRIP_NOT_RIDDEN` already names that pool and one pool must not become two lines of work for the same ride. | FIXED `1ca87af2b` — **visibility only**. Nothing here makes a wallet-rail pool completable; that is rank 5 / WP-C, unowned and its own PR. The honest reading of this row is that it is the work-list WP-C's absence creates, and it will drain when the escrow exists. | `TestLiveDB_OverviewPoolingEscrowGapQueue` seeds the target, an escrow-row insert that clears it, and four decoys (cash, PENDING request, paid joiner, cancelled phase) — **skips without `TEST_DATABASE_URL`**, so the same shape was then EXECUTED rather than parsed: a throwaway Postgres 16.13 cluster (`/tmp/pgcheck`, a mirror schema carrying the real `state`/`role`/`decision` CHECKs and `idx_settlements_reference`) with eight seeded pools. Only the wallet · CONFIRMED · APPROVED · unpaid seed produced the new kind; the cancelled seed produced `POOL_TRIP_NOT_RIDDEN` and not this; the SETTLED seed produced the two closed-pool kinds and not this; the approved-then-withdrawn seed produced nothing, which is the executed proof that this row's surrogate seat filter `m.decision='approved' AND m.left_at IS NULL` — forced on the registry by the single-table guard in `admin_overview_test.go`, which forbids a participant-state literal inside a `trip_pools`-outer query — agrees with the console's `m.state='APPROVED'`. Counts: `pooling-escrow-gap` attention 1, volume 5 (the decoys that still hold a live approved seat), `pooling-dead-ride` attention unchanged at 1. Pinned vectors now 6 kinds / 7 registry keys, `vitest` 23/23, `go test ./internal/handlers ./internal/transport` ok. Not proven by any of it: `settlePool`'s Go refusal (needs a real database) and anything about the staging schema beyond these four statements. |
| 38 | (a lane that could not run) | admin + web | **The console gates were reported green on a package where most of its tests had never executed.** Unlocking the jsdom workers turns `frontend-admin` from the 40 files that boot into 118 and `frontend-web` into 352, and the extra reach found **11 red assertions that no pooling file owns** — pass twenty re-measured that census on a zstd-capable runtime, and the number that survives is **7** (evidence cell): `src/services/tradingAdminRoutesSync.test.ts` (3 failures, one root cause — `e85b3b258` gave trading's `Register` a `ctx context.Context` first parameter, so the test's own regex now parses `["Context","member","admin"]` and refuses to continue), `src/services/adminApiClient.test.ts` (still expects a 403 to read `unauthorized` although `51ae53508` deliberately split it into `forbidden`, and documents the split at `adminApiClient.ts:27-39`), `src/services/analyticsService.test.ts` (2), `tests/admin/openmic/submission-window-editor.test.tsx` (1), and in the web plane `tests/unit/contests/contest-routes.spec.ts`, `tests/unit/openmic/beat-download-origin.spec.ts`, `tests/unit/wallet/bank.spec.ts` (4). What pooling owes is not the fixes but the claim: every "admin lane green" in this file before pass fourteen described a runnable subset, and this branch's own `VoidPoolDialog.test.tsx` sat in the blocked half — so it failed the moment it could run (fixed at `18d29b94b`, 10/10). | OPEN (ops; pass twenty measures the durable set at 6 admin plus 1 web, none of it this branch's code) — the red that reproduces belongs to trading and analytics, the rest was my own harness; what is fixed here is the reporting, which now says how much of the package a lane actually covers | `/tmp/ride/admin-full-shim.txt` and `/tmp/ride/web-full-shim.txt`, both with the default reporter under `NODE_OPTIONS=--require=/tmp/ride/zstd-shim.cjs`: admin **4 failed / 114 passed files, 7 failed / 1216 passed tests**, web **3 failed / 348 passed / 1 skipped files, 4 failed / 3786 passed / 4 skipped / 1 todo tests**. Attribution is measured, not assumed: `git diff --name-only origin/main...HEAD` shares no path with any failing file (its 11 admin and 6 web entries are all `transport/pools`, `poolingAdmin*`, `pool-invite*`), the failing suites import only `../config/env`, `./analyticsService`, `./usersService`, and `git merge-base --is-ancestor e85b3b258 origin/main` returns true. **Re-measured 2026-12-25 on the runtime E59 installed — `~/.local/nodejs/v22.24.0`, v22.24.0, `process.versions.zstd` 1.6.0, `createZstdDecompress` a function — with no preload at all:** admin `Test Files 3 failed / 115 passed (118)` and `Tests 6 failed / 1217 passed (1223)`; web `Test Files 1 failed / 350 passed / 1 skipped (352)` and `Tests 1 failed / 3789 passed / 4 skipped / 1 todo (3795)` in 93.85s. Four of the eleven do not survive: `tests/admin/openmic/submission-window-editor.test.tsx` (1), `tests/unit/openmic/beat-download-origin.spec.ts` (1) and `tests/unit/wallet/bank.spec.ts` (2) — three read `Test timed out in 5000ms` and one `TypeError: Cannot read properties of undefined`, all green or absent on an idle worker, and that openmic file alone runs 6/6 in 1915ms where the shim run needed 13442ms. The web red that does survive is not a code defect either: `tests/unit/contests/contest-routes.spec.ts:177` fixes a contest's `end_date` at `2026-12-24T23:59:59.999Z` and asserts `isLive` true, while `app/api/v1/contests/route.ts:70` computes `Date.parse(endsAt) > now` — that instant was 50,077,989 ms in the past when this ran, so the assertion inverts by the calendar and not by any code change. Nothing this branch added has that shape: `frontend-admin/src/types/poolingAdmin.test.ts:117` and `mobile-app/.../__tests__/poolingPrivacy.test.ts:38` carry date literals only as pass-through strings and neither reads the clock. |
| 39 | (pass fifteen) | mobile + admin + backend | **The two clients and the server disagree about `Idempotency-Key` in opposite directions, so the guard that exists is fed nothing and the client that sends a real key is talking to a path that ignores it.** The rider app mints a *fresh random* value inside every call — `newIdempotencyKey` is `${prefix}-${Date.now()}-${Math.random()…}` (`mobilityFormatters.ts:51-53`), invoked inline at nine sites in `pooling.api.ts` (`:153` consent, `:165` share, `:175` invite, `:270` join, `:302` withdraw, `:318` close, `:332` accept, `:347` decline, `:398` decide) — and nothing below it repeats a request: `src/api/client.ts` sets a 60 s timeout (`:27`) and two interceptors (`:31`, `:59`), neither of which re-sends a failed POST. So consent's stored-key match (`pooling_service.go:1805-1812`) and join's pre-write probe (`:2525-2540`), the two guards rank 21 credits this rail with, are correct code the shipped app cannot reach. The console does the opposite: `voidPool` derives its key from the operation itself, `operationKey('pool:void', id, stateVersion)` (`poolingAdminService.ts:342`, the function at `idempotency.ts:14-21`), so one operator intent really does produce one key across retries — and `POST /admin/transport/pools/{id}/void` is a path that only files the header into the audit row (`admin_pooling.go:930`). What a rider actually has today against double-submit is `PrimaryButton.tsx:26` disabling the button while the mutation is pending, plus the pool's state machine: a second close is refused at `pooling_service.go:3615`, a second join by the one-active-seat index. UI disabling is not a distributed guarantee, and the 60 s timeout is precisely the case where the first write committed while the screen reported failure. | OPEN (design, three surfaces) — the client half is a key held per logical intent and rotated on success and on `POOL_STATE_CONFLICT`/`POOL_STALE_VERSION`; the server half is rank 21; neither is safe to take without the other | Read on both sides rather than inferred, and the reason this is not filed as a simple `wire the key through` task is a hazard the census exposed: the console's derived key ends in the state_version *the operator was looking at*, with `?? 'unknown'` as the fallback (`poolingAdminService.ts:342`), so two voids issued from a detail row whose version the UI never loaded would share one key — honour that key and the second, genuinely different void is swallowed as a replay of the first. The same rule that protects a retry becomes a lost write. Contract side, re-counted by parsing paths and method blocks rather than grepping: of 20 pooling operations, **10** declare the component (consent, share, invites, join, decide, withdraw, close, accept-sharing, decline-sharing, admin void) and `DELETE …/invites/{inviteId}` and `verify-pin` do not — which widens rank 21's headline "eight" by the two driver mutations, since `pool` never appears in their paths. The server half is no longer a read: against `2b882a644` on staging, `POST /pools/{id}/invites` sent the same `Idempotency-Key` with the same body and answered 201 twice, two rows, two ids — the header is ignored, which is the direction this row feared (walk-28). The two client surfaces stay a read of what they send. |
| 40 | (pass twenty-two) | backend + admin + app + web | **A ride called off after somebody boarded left the money in the holds with no exit, and this file's own critical exception named the exit that refused.** A commuter boards, the organiser then cancels the ride — lawful from `driver_arriving` and `pin_verified` (`model.go:51-52`) — and the pool sits `IN_TRIP` on a trip that can never settle: `settlePool` refuses a dead ride with `ErrPoolTripNotRidden` (`pool_settlement.go:400-407`), `expireStalePools` touches only OPEN, `CancelRide` refunds the organiser's `trip:` escrow and never the pool (`mobility_service.go:441`, whose `refundTrip` at `:456-457` selects `trip:<id>%` and nothing else), and `VoidPool` refused every IN_TRIP pool on one line. Meanwhile `POOL_TRIP_NOT_RIDDEN` selects `state IN ('CONFIRMED','IN_TRIP')` and prints *void the pool to return the holds*: two console surfaces in contradiction, with the commuter holding the difference. Three more faces came from the same commit — the seat screen kept a Leave button whose call `pooling_service.go:3458-3460` always refuses (behind the OPEN/CONFIRMED guard at `:3418`), and `frontend-web`'s invitation page turned every 200 resolve into a join CTA for a ride that `joinable()` (`:263`) answers 409 to and `PoolPreview` (`:2389`) answers 404, because `ResolvePoolInvite` validates the token and not the ride (`:2254`, `:2262`). | HALF FIXED `97a10d40b` (backend), `e3e633c33` (rider seat screen), `8016bc8af` + `f56a4a317` (console), `0243dd273` (public invite page), `a7af6df58` (the four rider/driver screens that printed the enum, plus the organiser's structurally dead Leave button), `39face50c` (the invite page's fifth card: a mangled link is named as one), `c271348b9` + `4e1b0ca38` (an unreadable ride answers the void's own refusal, and the console has a card for it) — the residue is WP-C, not a diff | Design: instead of a second list of phases to drift, the void asks the question settlement already answers — `poolVoidGate(state, tripPhase)` admits IN_TRIP exactly when `poolTripIsDead` is true, so the two rails cannot disagree about what a dead ride is. The mandate is an explicit per-caller argument (`poolPreRideStates` at the LAST_SEAT withdraw `pooling_service.go:3499`, the organiser close `:3601` and the driver decline-all `pool_driver_service.go:409`; only the admin rail is handed `poolDeadRideStates`) and the CAS `WHERE id=$1 AND state = ANY($4::text[])` stays the arbiter. The phase is read inside the pool's advisory lock and no revival race exists: `cancelled` and `no_show` are terminal (`model.go:47-55`). Widening the void to IN_TRIP + `completed` was refused deliberately — an operator could cancel a commission seconds before the sweep captures it — so the refusal is honest per phase: *still on the road*, *the reconciliation sweep owns this step*, *the ride behind this pool could not be read*. The two sentences that promised a void ends such a ride were corrected, and `POOL_JOINER_WITHOUT_ESCROW` now interpolates its detail per state, because for a riding pool a void does not stop a ride that was never called off. The same contradiction was then found in four operator-facing documents, not one: `ride-pooling-runbook.md` §5's 409 table listed a single refusal whose quoted sentence (`Pool already SETTLED`) is the contract's, at a citation eight lines stale; §4.2 told an operator to void every terminal pool its own SELECT returns, `SETTLED` included, which the gate refuses deliberately; §4.3 said *void the pool* for the escrow gap without saying half its rows are unvoidable; §6 step 4 repeated it for a rollback. All four route by state now, and `transport.openapi.yaml:3538` plus `openapi.yaml:20504` describe the gate instead of one case — one line each, line-neutral, `contract:check` re-run green at 46 files / 2377 operations. Offline: `go build ./...`, `go vet ./internal/transport/...`, `go test ./internal/transport/...` green with the new `pool_void_gate_test.go` (13 gate cases, rank 13's no-wire-token sweep over 5 states x 8 phases, source guards that the three pre-ride sites pass the narrow list and that VoidPool hands `cancelPoolTx` the gate's answer); `npm run test:mobility` 236/236 with a guard that the seat screen's `LEAVE_STATES` is exactly `CONFIRMED,OPEN` and that its note names the driver or support rather than a token; console 88 tests over 8 files, four refusal fixtures copied verbatim from the Go strings plus a guard that all four still exist in `admin_pooling.go`, so rewording a sentence fails a test instead of silently degrading an operator's advice; web 48 tests over the two invite files and `tests/unit` 3802 passed, 3 inherited reds re-attributed at rank 38. **Not proven:** no database was touched. The dead-ride shape needs a live booking (stage a ride, board one commuter, cancel the trip), the shared local `supabase_db_spotlight` is out of bounds by instruction, and when this row was filed staging ran `origin/main` tip `291f9798f`. Pass twenty-six changed that for the rider legs: `cancelPoolTx`'s `ANY($4::text[])` guard was executed live on `2b882a644` — a close with one joiner aboard and a close with none both answered 200/409-on-replay, `state='CANCELLED'`, `commission_locked_kobo=0` and the driver hold returned in full (`55848 → 25848 → 55848`, a `DEBIT`/`REVERSAL_DEBIT` pair) — so the statement and the client sentences that depend on it are measured ones. The admin void leg and the board-then-cancel shape are still not: no operator session exists, and the local shared database stays out of bounds by instruction. |
| 41 | (two rails, one pool, neither asking the other's question) | backend | **An operator's void could be undone by the sweeper, and the ledger ended with both legs of one fare.** `reconcileStrandedPoolSettlements` lists a `CONFIRMED` pool; `VoidPool` then releases the holds and journals the REVERSALs; `settlePool` re-reads the manifest, sees a live trip phase — `m.State` is loaded (`pool_settlement.go:161`) and was never consulted — captures the commission as revenue and flips the pool back to `SETTLED`, because `settlePoolMirror` guarded its UPDATE with `state <> 'SETTLED'`, which admits CANCELLED. The void's own refusal was never the guard: it refuses a SETTLED pool. Each rail asked its own question, and the pool's answer to "whose money is this" was read, discarded, and then overwritten underneath the release journals. | FIXED `589b1a00f` — one list answers the question and both halves read it: `poolSettleMirrorStates` (`:416` — OPEN, CONFIRMED, IN_TRIP, the three live states settlement may write from) plus the already-SETTLED convergence case, exposed as `poolSettleOwns` (`:422`), checked at the head of `settlePool` (`:839`) before `captureCommission` (`:872`) and before any receipt, and passed into `settlePoolMirror` (`:526`) as the `state = ANY($n::text[])` argument, so the read and the write cannot drift into agreeing about different sets. The mirror's 0-row answer is no longer discarded: re-reading the column separates "a crash landed after the flip" (converge, because the sweep must not fail forever) from "something else moved this row" (`:936`). Filed rather than fixed: the void gate still authorises a void of an OPEN or CONFIRMED pool whose trip is live, which is the ordering that makes this race reachable at all — narrowing it would remove the only exit for a CONFIRMED pool on a completed trip with no escrow row, the `POOL_JOINER_WITHOUT_ESCROW` shape runbook §4.3 documents, so that is the money owner's decision, not this diff's | `pool_settle_guard_test.go` (5 tests, offline): the predicate table over six inputs including an empty state and a state the switch has never been told about; the ordering guard that no money statement precedes the refusal; the SQL guard that the negation is gone and the shared list is passed; and rank 13's sweep over the refusal's words, which must name the situation in prose and keep the token in the log line (`POOL_SETTLE_REFUSED_VOIDED`, `POOL_SETTLE_RACED_VOID`). **Not executed against a database**: the `ANY($n)` binding and the interleaving itself still need a live booking, the same gap rank 40 records |
| 42 | (a refusal written and unreachable) | backend + admin | **The void had the right sentence for this case and no way to say it.** `poolVoidGate` returns "the ride behind this pool could not be read, so nothing is being voided" for an empty phase, but `VoidPool` never handed the gate an empty phase after asking — it asked, and on a failed read returned the error, so `respondPoolErr` (`pool_handler.go:56-67`), which renders a `*pooling.Error` in its own words and everything else as httperr's generic 500, answered an operator voiding a riding pool with "something went wrong": no id, no cause, nothing to act on, and a retry button on the one rail where a retry cannot work. Three more faces came from the same dialog: a bare `includes('settled')` read prose about the *ride* ("this pool has not settled yet", a waiting case) as a terminal pool, and a terminal refusal is `retry: 'never'` — it deletes the only button the operator has; `\bcancelled\b` inferred a voided pool from a sentence about a cancelled ride, which since `1d50966b6` is the case the void is supposed to **accept**; and `unknown` promised a blind retry of a money rail it could not read, when `VoidPool` releases the holds inside one transaction and then re-reads the pool to build the response (`admin_pooling.go:1095-1104`), so a read that fails after the commit answers 500 over a void that landed. | FIXED `c271348b9` (backend), `4e1b0ca38` (console) — `loadTripPhase` (`:981-987`) joins `errPoolTripUnreadable` (`:926`) around the pgx cause and `VoidPool` maps that sentinel onto the gate's own constant (`:919`) as a **409** (`:1059-1061`): one const, two callers, so the gate and the handler cannot answer one question twice, and a 409 rather than a 500 because the two send the operator to different places. The console gained `pool-trip-unreadable` (`poolingAdmin.ts:502`), sorted before the phase tests because it asserts nothing about the pool — otherwise `knownState` answers IN_TRIP and hands out "wait for the ride" for a trip row that cannot be read — and sends them to `/admin/mobility/dispatch` to read the ride. Terminal states are now keyed on the pool as subject (comment `poolingAdminService.ts:127`, regex `:133`), `retry` for `unknown` became `after-refresh` with the sentence to match, and only flag-off plus the two terminal pool states may remove the affordance, which a test pins. The refusal block got `role="alert"`: a refused void leaves the dialog open with focus where it was, so without a live region a screen-reader operator learns the money did not move by reading below the fold | `pool_void_gate_test.go` → `TestUnreadableRideIsAVoidRefusalIsTheOneAnswer`, including a mutation run that moves the bare `return err` ahead of the mapping and fails the ordering assertion, so the guard is not vacuous, and `TestUnreadableRideSentenceIsSafeToPrint` (rank 13 holds: no state token, no format verb, and deliberately no trip id — `respondPoolErr` prints `Reason` straight into the body and an operator cannot resolve a uuid; `POOL_VOID_RIDE_UNREADABLE` at `:1060` is where the id and the cause go). `VoidPoolDialog.gate.test.ts` and `poolingAdminService.test.ts` read the five copied sentences back out of `admin_pooling.go`, so rewording one fails a test instead of silently degrading an operator's advice; admin lane 75 tests over the pooling files, full package 1233 passed / 6 failed (all six at rank 38), `type-check` silent, and two `/tmp/ride/requests/*.md` paths that a commit had put on-screen are now rejected by test. **Not proven:** no browser review of the dialog, no live void against staging, and an *unmapped* read failure — a cause the sentinel does not wrap — is still only exercised through the joined-error assertion, not against pgx |
| 43 | (rails that refuse in codes the contract did not declare) | contract | `POST /mobility/pools/{id}/join` declares its refusals, and the rail answers two the file did not: `poolFeatureEnabled()` (`pooling_service.go:1494-1498`, called at `:2488`) returns `CodeNotAuthorized` when `FEATURE_RIDE_POOLING_ENABLED` is off and an unknown or malformed id returns `CodeNotFound` at `:2492` → `loadPoolByID` (`:353-361`); `pooling/errors.go:52-55` maps those to **403** and **404**, and neither appeared in the operation's `responses:` block. Filed as one rail, measured as a class: the gate covers sixteen service methods across **seventeen** URL rails (ResolvePoolInvite is mounted twice — `ride_pooling_routes.go:114` puts it on the unauthenticated group as well), and **four** of them declared no 403 at all: join, preview, `/mobility/pool-invites/{token}` and `/mobility/public/pool-invites/{token}`. On the invite rails the ordering is what a commuter feels — the gate runs *before* the token lookup, so a flag-off deployment silently re-labels a live invitation as the 410 `that invitation is gone`. Seven handler-literal 400s were declared nowhere (preview's absent stop coordinate `pool_handler.go:542-556`, nearby's lat/lng `:161`, the unparseable bodies at `:120`, `:229`, `:233`, `:237`, `:345`, `:350`, `:431`, accept-sharing's `seats_offered` range `:457-461`, and the admin guards at `admin_pooling_handler.go:38` and `:88`), and `POST .../invites` published **200** while the handler writes `StatusCreated` (`pool_handler.go:282`) — so a generated client had no branch for the flag-off state rank 14 says a rollback lands in, and no branch for a request shape the server refuses before it reads a pool. | FIXED `66667349c` | Widened by execution rather than argument: `TestPoolRoutesRefuseWhilePoolingIsOff` (`pool_handler_test.go:180-243`) went from sixteen rails to eighteen — adding `/mobility/pools/mine` and the unauthenticated `/mobility/public/pool-invites/{token}`, the two the router mounts and no contract carried — and asserts on every one **403** + `POOL_NOT_AUTHORIZED` + a reason naming the flag, with the flag off and no database behind it. Both specs now declare each status the code writes; the 400s were checked against the file's own conventions first (the code is already published elsewhere in the same document), and the admin rails deliberately keep no 401 because none of that file's 58 operations declares one. `ListNearbyPools` keeps its 403 as the *discovery dial* refusal (`pooling_service.go:1274-1278`), distinct from the gate, and `RidePooling` stays ungated because it reads a ride, not a pool. Contracts on this head: PyYAML 210 paths, join at 10 codes in both files, Redocly 0 errors, `contract:check` 46 files / 2379 operations. **Not proven:** no flag-off instance has been asked — staging's flags are on and pass twenty-six mutated only the backend build, which does not move a dial — so the off-flag refusals here stay handler-test claims, while the on-flag answers of the two rails it was filed from are measured on `2b882a644` (join 200/410/409, preview 200) |
| 44 | (the published umbrella contradicted the file it is built from) | contract | `contracts/openapi.yaml` is what an integrator downloads; `contracts/transport.openapi.yaml` is the domain fragment it is aggregated from — by hand. Nothing compared them, and `frontend-web/scripts/contract-check.mjs` parses every file and checks one domain's route table, so a contradiction between two valid documents reads as green. Measured by parsing both: of the **22** pooling rails the Go router mounts, **16** declared a different status set in the two files, **13** authenticated rider and driver rails were missing `401` in the umbrella, the aggregate omitted the service's own 404/409/429 on join, on `DELETE …/invites/{inviteId}`, on verify-pin and on decline-sharing, and **two wired rails existed in the router and the fragment but not in the published aggregate at all** — `GET /mobility/pools/mine` (rank 34's recovery read) and `GET /mobility/public/pool-invites/{token}` (rank 32's no-session invite resolve). A client written from the umbrella alone could not survive the pairing flow: the rail that admits a commuter declared no rate limit, no unknown-pool, and no pooling-is-off. | FIXED `66667349c` | The aggregate was synced in the direction authority runs — transport ← the Go handlers and `pooling/errors.go`, then aggregate ← transport — and the class closed mechanically rather than by care: `scripts/ci/check-contract-pooling-sync.py` reads the group prefixes out of `finance_routes.go` and the registrations out of `ride_pooling_routes.go`, then fails when a wired rail is absent from either spec, when the two declare different status sets, when a pooling operation hides behind a `default` response, or when an authenticated `/mobility/` rail declares no 401. Wired into `.github/workflows/ci.yml` (`secret-hygiene`, beside the parse check that cannot ask the question) and into `make contract-check`. Mutation-checked twice: deleting one declared `401` and deleting one operation each turn it red and name the rail. Green on this head: `✓ pooling contract sync: 22 wired rails agree across transport.openapi.yaml, openapi.yaml and the Go router (22 aggregate pooling ops, 2 outside the transport file)`. **Out of scope on purpose:** the guard reports, and does not fail on, non-pooling aggregate drift — the umbrella is hand-maintained for the other domains, and a pooling PR does not inherit that debt |
| 45 | (a host met her own ride as a stranger's offer, in a screen with no exit) | backend + mobile | **Discovery listed a rider's own shared ride among "rides already booked by someone else", and the screen it sent her to promised two things that never arrive.** Each nearby row is marked `me.joined = containsRider(members, callerID)` — true of the `primary` seat exactly as of an approved joiner — and `PoolCard` routes on that flag (`app/mobility/ride-share/index.tsx:255`, `:268-273`), so tapping her own booking landed the organiser on `/mobility/ride-share/seat/[tripId]`. That screen is built for a commuter, and it answers her because `GetPoolingForTrip` authorises the trip's rider (`pooling_service.go:1139`): it told her to wait for a handover PIN the server does not mint for a primary — `ShareRide` INSERTs her row with no `pin` column, because her handover *is* the trip PIN (D-8, note and INSERT at `pooling_service.go:1922-1931`) — and offered "Leave this ride", which `WithdrawFromPool` refuses an organiser with in every state (`:3458-3460`). So her one visible exit spent a two-tap confirmation and returned a 409, while `IN_TRIP`, unwritable until rank 13 gave it a writer at `pool_driver_service.go:570`, means a driver starting the ride moves her out of a state that can still be left. | FIXED `0485d9249` | Closed on both sides of the wire, deliberately without either side depending on the other, because a deep link, a push or a cached feed reproduces the dead end once discovery is fixed. Server: `callerHostsPool` (`pooling_service.go:1204-1216`) and a skip before the pool is priced (`:1341-1354`) — her ride stays reachable through `GET /mobility/pools/mine`, whose `seat.role` is what `SeatCard` already routes a host from (`app/mobility/ride-share/index.tsx:206-209`). Client: `poolReaderHosts` (`poolingWire.ts:320-348`), a pure predicate over the only two caller-specific facts the wire carries — this read's own seat role, and this trip id against the caller-keyed seat list — consulted at `app/mobility/ride-share/seat/[tripId].tsx:201` and branched at `:203`, with a host's own sentence per pool state (`HOST_COPY` `:101-107`), the code she actually hands over (`:220-226`), no leave affordance (`:234-237`), and three buttons whose routes are all registered — `trip/[id]/share` (`_layout.tsx:29`), the trip-PIN modal (`_layout.tsx:25`), which nothing in the app used to route to and now has its only door at `:249`, and back to the feed. Detection asks about the caller's row and never the roster, because every pool has exactly one `primary` and "is anyone hosting this" always answers yes — a guard mutation that asks the roster instead is caught. The offline mock mirrors the skip (`pooling.mock.ts:252`, `:318`) so the journey `poolingFlow.test.ts` rehearses stays faithful to the server it stands in for. Guards: `pool_discovery_test.go` (206 lines, needs no `TEST_DATABASE_URL`) and `poolingReaderRole.test.ts` (12 cases, 3 of them negative-evidence shapes — no seat id, another ride's host row, a half-built seat list). Ten injected faults now redden a guard each: the skip disabled, the skip inverted, roster instead of caller, a client predicate that ignores which ride is hosted, the mock listing a hosted ride, the seat screen not branching, a host sentence duplicated across two states, and the three SQL shapes rank 46 lists. Two of the ten survived the battery's first run — see rank 47, which is that story. Both contracts state the skip in the `nearby` description, since `me.joined` is the field a third-party client will route on. **Not proven:** no device has rendered either branch. The server half moved from claim to measurement at pass twenty-six: on `2b882a644` the organiser's own `GET /pools/nearby` answered `matches=0` while a stranger on the same pool got one `OPEN` row (walk-27 4b and 4a), which is the skip working on a deployed plane |
| 46 | (a citation to a test that was never written) | backend | `ListNearbyPools`'s own doc block asserted that the partial-index plan was "proven by `TestListNearbyPoolsUsesOpenGeoIndex`'s EXPLAIN" (`405196979`, `pooling_service.go:1248-1250`). No such test exists anywhere in this repository, at that commit or before it: the name occurred in exactly one place — the sentence citing it — so the claim that CI would catch a widened nearby predicate was false wherever a reader met it, including in this pass's own line of sight (rank 20 leans on the SQL constant at `:1245-1255`, which the comment told them was gated). Worse than a stale coordinate, which is what rank 29 warns about: a citation to an artefact that never existed trains the reader to take this ledger's evidence cells on trust — and the claim it was backing (the plan was read, not assumed) is *true*, so it deserved a real guard rather than a borrowed one. | FIXED `0485d9249` | Two edits, not one, in that order. The comment now says what is the case (`pooling_service.go:1261-1273`): the plan was read and is recorded in design §3.1 against 2,000 seeded pools (`Bitmap Index Scan on trip_pools_open_geog_ix` with the predicate, `Seq Scan` without), one helper owns the query text so no caller can widen it, and no test proved it — "if the index claim is ever wanted as a gate, the test has to be written, not cited." So it was written: `TestPoolNearbySQLKeepsThePartialIndexPredicate` in `pool_discovery_test.go` slices the concatenated constant up to its blank line and requires `q.state = 'OPEN'`, `q.geog IS NOT NULL`, `ST_DWithin(`, `q.geog <-> ST_SetSRID(` as the ordering key, OPEN positioned before `ORDER BY`, and exactly four `$n` binds. Three mutations each turn it red: dropping the predicate, moving it below the `ORDER BY`, adding a fifth bind. It runs offline, so it executes here and on CI instead of skipping behind `TEST_DATABASE_URL` |
| 47 | (a guard that passed while the bug it guards was back) | backend test | The mutation battery written for rank 45 injected `if false && callerHostsPool(members, callerID) { continue }` into `ListNearbyPools` — the host guard short-circuited away, her own ride back in her feed, the exact defect rank 45 exists to keep out — and `TestDiscoverySkipsTheHostOwnRideInCode` stayed green. It located the call with `strings.Index(body, "callerHostsPool(members, callerID)")` and then looked for a `continue` after it, so every word it wanted was still present and none of it was load-bearing. `if !callerHostsPool(...)` passed too, and that shape is worse than the bug: it empties the feed for everyone except the host. Neither fault was hypothetical; both are what a well-meaning refactor looks like in a file whose loop cannot be exercised without a database, which is why the guard is textual at all. | FIXED `d713407b6` | The guard now requires the call to stand alone as the condition: it takes the text between the nearest preceding `if ` and the call and fails if anything but whitespace is there, reporting what it found (`pool_discovery_test.go:122-132`). That rejects the short-circuit, the negation and an `if v := call; v` form without enumerating spellings — the failure mode of a textual guard is that it matches the author's phrasing rather than the invariant, so the assertion is placed on the *shape* the skip has to keep. Both faults re-injected, both red; the other eight mutations from the battery still redden, and the clean tree passes: `go test -count=1 ./internal/transport/` ok 3.017s. Recorded here rather than folded into rank 45 because the ledger's credibility is the thing at stake: a pass that reports ten green guards should also report that one of them was green for the wrong reason until the battery caught it |
| 48 | (pass twenty-six) | backend + ops + app (rider) | **A commuter was approved onto a ride that then never happened, and nothing routes anyone to the exit.** Live on staging as that pass wrote (the row no longer exists — pass twenty-seven purged the fixture family): `c3de6eea-341b-4062-81ad-baf9d8786769` was `OPEN`, seats 2/2, carrying one `APPROVED` joiner row (`due_kobo 357133`) and one `APPROVED` primary, its `join_deadline_at` 2026-12-23T19:05:59Z — 49.7 hours past — on a trip still in phase `requested`, with `reserved_kobo 102038` sitting in the hold account. This is not a sweep that failed to run: `expireStalePools` selects `state='OPEN' AND join_deadline_at < NOW() - grace` **and** `NOT EXISTS (… m.state='APPROVED' AND m.role='joiner')` (`pool_settlement.go:557-567`), so an approved commuter is precisely the reason the pool is left to *settlement* — and settlement needs the ride to have run. Rank 1's fix therefore has a sibling shape it does not cover, and the same 102 038 figure rank 1 reports as "three pools nobody joined" turns out to be this one, with a joiner aboard. No money is wrong yet; what is wrong is that the only rails that release it (the organiser's close, an admin void) are invisible from the screen that still calls the pool OPEN, and `nearby` hides it because it is full. | OPEN (ops + display — the release itself is measured working) — either the expiry sweep grows a dead-trip branch, or `/pools/mine` has to say *your joining window shut, close this* | Measured, not read: `select count(*) from trip_pools where state='OPEN' and join_deadline_at < now()` = **1** on staging, and its two participant rows read `APPROVED`/`APPROVED`, `updated_at 2026-12-23T19:02:18Z`. The release was then proven on a fixture this pass created rather than by touching this row: wallet 55848 → 25848 → 55848 with a `DEBIT 30000` / `REVERSAL_DEBIT 30000` pair, pool written `CANCELLED`, `commission_locked_kobo=0`, `reserved_kobo=0`, `state_version=7` (walk-28, re-checked at walk-28c step 5). Artefacts: `/tmp/ride/audit/walk-27-matrix.tsv`, `/tmp/ride/audit/walk-28c-matrix.tsv`, `/tmp/ride/audit/walk-28c-raw/`. **Not touched by that walk:** this pool — no UPDATE, no void, no close — because it is not that run's fixture and cancelling a ride with a live pool is the owner decision rank 4 already records. Pass twenty-seven deleted it with the rest of the fixture family on the owner's instruction, so rank 48's exemption is now a reading of `pool_settlement.go:557-625` rather than a row anyone can open on staging. |
| 49 | (a field the docs promise and the wire never carries) | contract + backend prose | **Two contract descriptions and a route comment named a response field the server does not send.** All three said the unauthenticated invite resolve answers `identified: false`. The live 200 has exactly two top-level members — `pool` and `invite` — no `identified` appears anywhere in the body, and nothing tags it: `grep -rn 'json:"identified"' backend/` returns 0 hits (the repo's only such match is an unrelated analytics column). The claim's conclusion was right, a stranger really does see a strict subset, but the mechanism it pointed at is not on the wire, so a client written from the contract branches on a key that never arrives — and `Pool`'s schema offers no such property to branch on. | FIXED this pass, line-neutral in all three places: `contracts/transport.openapi.yaml:3238-3240`, `contracts/openapi.yaml:20311-20313` and `backend/internal/app/ride_pooling_routes.go:112-114` now describe the gate that exists — `poolViewer{identified:false}` is a server-side projection switch (`pooling_service.go:947-962`), another rider's id is not emitted at `:987`, and names are clamped through `poolPublicName` at `:976-981` — and say outright that no `identified` key is serialised. Verified on the deployed build by resolving one token three ways (anonymous, non-member, host): three 200s, identical pool projection, no such key | `node scripts/contract-check.mjs` → 46 files / **2379** operations (unchanged), `python3 -I scripts/ci/check-contract-pooling-sync.py` → "22 wired rails agree", PyYAML parse 210 / 739 paths, `wc -l` still 3552 / 20579 so no citation below either line moved; three resolvers in `/tmp/ride/audit/walk-27-raw/03b-resolve-*`, `03c-*`, `03d-*`. **Not proven:** no generated client exists to be broken by it, which is why this is a prose rank and not a schema change |
| 50 | (the seat a driver offers is the seat a driver sits in) | contract + app + mobile | **Offer one seat and the pool has none to give.** `poolOfferedSeats` freezes the driver's `seats_offered` straight into `trip_pools.seats_total` (`pool_driver_service.go:297-320`), while `seats_taken` counts the host's own `primary` row, so joinable is `seats_total − seats_taken` and an offer of `1` yields `maxSeatsOffered 0`: the pool advertises, every invite is refused `POOL_FULL`, and the driver's own screen reads "1 of 1 seats taken · 0 still offered". Measured live in both directions — walk-28b sent `1` and could not get a single invitation minted; walk-28c sent the opened `seats_total`, the value the driver app sends, and joins worked. The contract calls the field "fewer **passenger** seats than the vehicle could hold … the value frozen into `trip_pools.seats_total` (D-17)" at `contracts/transport.openapi.yaml:3417`, which is the opposite reading of the arithmetic the server runs. Two wordings of the same refusal also surfaced: "every seat on this pool is already reserved" (join) against "every seat on this pool is reserved" (preview). | OPEN (owner decision — rename the field's meaning in the contract, or change the arithmetic) — **not introduced here**: the host-inclusive rule is `resolvePoolSeats` on main via #1303 (D-17), and the mobile accept path mirrors the opened total, so a driver using the app is safe today. The trap is for a third-party integrator, or for any future client that lets a driver type a number | Live: `/tmp/ride/audit/walk-28b.log` (the `POOL_FULL` pair, and `seats_offered:1` → `seats_total=1`), walk-28c steps 1d–2 with `seats_total` and `(seats_total - seats_taken) as joinable` read back from the row after each accept. Code: `pooling_service.go:150-180` (`seats_total = min(class_default, capacity_raw)`, minus one when `capacity_includes_driver`, clamped to `[1, MaxJoiners+1]`), `contracts/transport.openapi.yaml:3417`, `mobile-app/reactnative/app/mobility/driver/pool/[id].tsx:133-136`, `:186-187`, `:300-308` |
| 51 | (the door, not the rail) | ops + web + app (dev surface) | **Nobody on a laptop can sign in to staging, so no screen built on this branch has ever been rendered in a browser.** `frontend-web/src/middleware.ts:38-41` reflects a localhost origin *only* when `NODE_ENV !== 'production'` — the comment at `:34` says so outright ("dev only — never reflected in production") — and the staging gateway is a production `next build`, so `corsHeaders` (`:48-59`) returns an empty set and `OPTIONS /api/auth/login` from `http://localhost:8085` answers **204 with security headers and no `Access-Control-Allow-Origin` at all**. The browser then kills the call as `net::ERR_FAILED` before the route handler runs. Same verdict for `:8083`, `:8081` and the staging origin against itself, so changing the port fixes nothing and this is a config decision rather than a dev-server bug. Native clients send no `Origin`, so iOS and Android are untouched, which is why the hole has never produced a user report. | OPEN (owner config on a shared plane; no code is owed) — one variable plus a redeploy, and it must not be left set on production | measured 2026-12-26 against `https://frontend-web-staging-new.up.railway.app`: four origins × `OPTIONS /api/auth/login` → 204, zero `access-control-*` headers on any of them. The middleware is *provably alive*, which is what makes the verdict an origin-list one: a credentialed `POST` to the same path comes back 401 **with** `cache-control: no-store`, a header only `handleApiCors` sets (`:95`, gated on `isCredentialedApiRequest`), and the unauthenticated twin comes back 401 without it — the silent-CORS shape `frontend-web/tests/unit/config/middleware-placement.spec.ts` exists to prevent. Recorded with the row because it will otherwise cost someone an hour: the gateway reads `CORS_ALLOWED_ORIGINS` (`:41`) and the Go backend reads `CORS_ALLOW_ORIGINS` (`backend/internal/config/config.go:1058`, default `http://localhost:3000,http://localhost:4030,http://localhost:8081`), and Go's own loopback/LAN reflection is production-gated too (`backend/internal/middleware/middleware.go:84-136`) |
| 52 | (the gate that makes rank 51 cost a demo) | app (rider) + docs | **Mocks cannot produce a browser screenshot of the rail, so runbook item 6 needs a device rather than a flag.** `app/_layout.tsx:135-151` redirects *any* module route to `/(auth)/login` while `!user`, before a query is consulted: on a build with `POOLING_ENABLED=true`, `POOLING_USE_MOCK=true` and `EXPO_PUBLIC_APP_ENV=development`, `/mobility` lands on `/login?returnTo=%2Fmobility` and the deep link `/mobility/ride-share` on `/login?returnTo=%2Fmobility%2Fride-share`, so the mocked feed never draws. The interceptor is the second path to the same wall and it needs a real status code — `src/api/client.ts:67` fires only on `status === 401`, while a CORS-blocked call surfaces as `new Error('Network Error')`, which `src/lib/authError.ts:13-17` reports as *not* unauthorized (its own test pins exactly that at `src/lib/__tests__/authError.test.ts:32`). | OPEN — correct behaviour for a rider with no session, and the reason item 6 and rank 51 are one sequence rather than two tasks | the two redirects above, measured on port 8086; `src/config/mockPolicy.ts:10` is what makes mocks legal there (`staging`, `production`, `prod` are the mockless set), so the same build on the deployed plane would show real emptiness rather than invented pools; no device has drawn either branch of the tile list, so this stays a source-and-server row |
| 53 | (the channel, not the rail) | ops (CI + release lane) | **Every verification channel on the repository is shut, and the production release train has not executed a job since 2026-12-22T20:29:26Z.** All 21 open PRs are caught, in two different ways: six (#1310, #1309, #1308, #1289, #1306, #1307) carry rollups that were re-run *after* the lock, so every job reads `steps=0` and finishes in 6–31 s with the annotation *"The job was not started because your account is locked due to a billing issue"*; the other fifteen were last run before it, so their checks are genuine history (jobs of up to 52 minutes, real assertions) that no merge argument can rest on — GitHub re-runs nothing until a push or a manual re-run happens, and the moment one does the PR joins the first group. `pending=0` on all 21: nothing is queued and nothing is in progress. `mergeStateStatus` is BLOCKED on five, UNSTABLE on #1307, UNKNOWN or UNSTABLE on the rest. The train is not red, it is unreachable: the last four attempts — push `51153061053` and hand dispatches `51162996218`, `51171445107`, `51171767031`, all at tip `291f9798f` — have **every** job at `steps=0`, starting with `release gate`. The brakes are not the cause: `gh api …/actions/variables` answers `RAILWAY_DEPLOY_ENABLED=true`, `DB_MIGRATE_ENABLED=true`, `DB_MIGRATE_STAGING_ENABLED=true`, `PROD_BACKEND_AUTO_DEPLOY_ENABLED=true`, and an `if:` that evaluated false yields *skipped*, not *failure* | OPEN (owner-only: account spend limit / payment; no repo change is owed, and re-dispatching inherits the lock) — filed because it silently converts **every CI claim in this document** into an unexecutable one, including #1307's ten red checks, none of which are pooling's | run census 2026-12-24→26 (`gh api …/actions/runs`, 197 rows): 120 `pull_request` all failure, 39 `workflow_dispatch` all failure, 18 `schedule` skipped, and 20 Dependabot `dynamic` runs **all success with real steps** (`51857985203` → `steps=6`), which bounds the freeze to runner jobs this account owns rather than to GitHub's own service jobs. Onset reconfirmed as the window 19:46:53Z → 20:29:26Z on 2026-12-22 — last job *started* before (`gitleaks`, run `51153061049`) and first refusal (`release outcome`, job `158009910764`, inside train `51043022143`) — with no run scheduled in between to narrow it, which is itself a symptom. Per-PR step counts verified individually rather than by rollup colour: run `51858352579` (dependabot, all five jobs `steps=0`) and job `158895367203` (#1306). Pass twenty-nine carries the timeline, the armed tripwire left pointing at the unlock, and the reason a lift is necessary but not sufficient |


### The fixtures go, the ledger stays (pass twenty-seven, 2026-12-26)

Three owner decisions were open at the end of pass twenty-six. The owner answered the first one in a single
sentence — clean up the staging QA accounts and pools, set `WEB_APP_BASE_URL`, deploy the staging web and
admin frontends — and all three parts were executed. Production was not touched, neither PR was merged, and
nothing outside the `spotlightng.test` fixture family was deleted. Two facts came out of doing it that change
how this file should be read, and one of them is the best news in it.

**The append-only ledger is enforced by the database, not by convention.** The first purge draft deleted the
fixture's `ledger_entries` legs and was refused: `ledger_entries is append-only: DELETE is not permitted on a
posted entry`, ERRCODE `restrict_violation`, HINT pointing the caller at `ledger.PostReversalPair`. `pg_trigger`
says why, and says it twice — `ledger_entries_no_update_delete` (`BEFORE DELETE OR UPDATE … FOR EACH ROW`) and
`ledger_entries_no_truncate` (`BEFORE TRUNCATE … FOR EACH STATEMENT`), both executing
`public.ledger_entries_immutable()`. So WP-A's rule survives a person with a psql session and a `TRUNCATE`:
the guarantee holds below the repository layer, which is what rank 30's compensation-marker argument and the
runbook's "post a reversal pair, never edit" instruction have been assuming. The purge was rewritten *around*
that rather than through it — no trigger was dropped, no `ledger_accounts` row was removed — so the script
that ran adds and removes **zero** ledger rows. `ledger_entries` counts 894 on the plane and the balances on
those accounts are the pre-purge figures by construction: nothing that feeds a sum was touched.

**What actually went, and in what order.** A generated UNION-ALL scan over every non-cascade FK referencing
`auth.users` in `public` and `auth`, filtered to non-zero counts, returned exactly five sites —
`drivers.user_id` 1, `referral_engine_events.user_id` 4, `trip_pool_invites.created_by` 23,
`trip_pool_participants.rider_id` 23, `trips.rider_id` 13 — so the sets were derived from those joins rather
than pattern-guessed, and the deletes were ordered against them inside one transaction with
`\set ON_ERROR_STOP on`. Four `pool-qa-*@spotlightng.test` accounts, their 13 trips, 12 pools, 23
participants, 23 invites, driver/vehicle/document rows, per-participant PIN-attempt rows and referral events
were removed, plus every `auth.identities`, `sessions`, `refresh_tokens`, `one_time_tokens` and `mfa_*` row
for those accounts. The plane now holds **0** pools, **0** participants, **0** invites, **0** trips and **0**
pooling PIN-attempt rows: the fixtures were the entire pooling corpus, which is the same reading pass
twenty-six's phase census gave from the other side. `auth.users` is 127.

**One account could not be deleted, and that is the ledger working.** `ledger_accounts.user_id → auth.users`
is `ON DELETE CASCADE`, but `ledger_entries.account_id → ledger_accounts` is not, so a wallet with posted legs
pins its owner in place. Three of the four accounts owned no wallet and were hard-deleted;
`pool-qa-drv-20261223@spotlightng.test` owns one `user_wallet` carrying 24 legs and a **55 848 kobo** balance —
walk-27's ₦360 of earned commission is inside that figure — so it was tombstoned with GoTrue's own columns
instead: `deleted_at = now()`, `banned_until = now() + 100 years`, `encrypted_password = null`, both tokens
cleared, `email_confirmed_at` nulled. Writing that UPDATE taught two small things: `confirmed_at` is a
GENERATED column and refuses anything but DEFAULT — GoTrue's own answer to hand-editing verification state —
and the count of `ledger_accounts` whose `user_id` matches no `auth.users` row is **0**, which is the check
that the cascade did not quietly eat anybody else's wallet. What the tombstone buys is that no QA credential
survives: the backend keeps answering 410 `POOL_INVITE_INVALID` for any token an app might still be holding,
and `/readyz` reports `db: up, redis: up`.

**What this leaves behind, said plainly.** The money history is now the only record of those rides. All **88**
legs whose reference matches `trip:%pool:%` name a pool uuid that resolves to no `trip_pools` row — 44 on the
single platform `commission_hold` account, 3 on `paymax_revenue`, and 41 across 10 `user_wallet` accounts (1 of
them the tombstoned driver with 23 of those legs; the rest belong to `pooldecide.test` and `cashride.test`,
which were not this purge's to touch). Whether any given reference was orphaned by this purge or by an earlier
sweep is not distinguished here; what is certain is that with `trip_pools` at zero rows none of them resolves,
so `ledger_entries.reference` is now the surviving evidence trail and the entity tables are not. Reversibility
is asymmetric and worth stating before anyone asks: the three deploys reverse with the same mutation against
`291f9798fb713a67fb645c2c23117eec0a68c252`, and the purge does not reverse at all — those accounts and rows were
not backed up. `spotlightng.test` was the authorized family; `buswallet.test` (73 users), `pfride.test` (21),
`cashride.test` (10), `pooldecide.test` (8) and `example.invalid` (12) are other suites' residue and stay,
including two `drivers` rows that read `on_trip` on a plane with no trips.

**`WEB_APP_BASE_URL` is set, and the proof is inside the container.**
`railway variable set WEB_APP_BASE_URL=https://frontend-web-staging-new.up.railway.app --service backend
--environment staging --project e7dca861-3667-4d9a-8090-6d2f4d179ec2 --skip-deploys` read back with the value
exact across 151 variables. `--skip-deploys` means the running process would not have it, so the proof had to
be a restart plus a log line, and the wiring gives one unconditionally at `connect_routes.go:1029`:
`2026/12/26 01:47:42 [connect-voting] contest media base = "https://frontend-web-staging-new.up.railway.app"
(WEB_APP_BASE_URL)`. The same log block carries `[finance] ride pooling routes registered (rider 14 + 1 public
resolve, driver 4, admin 3)` and `[transport] stuck-settlement reconciler started (interval 5m0s, grace 10m0s)`,
so the restart came up whole on a database it had just been emptied against.

**Three services now run `2b882a64402d9524de7778ffe3b31f284534a7f6`, by sha and not by branch.** Backend row
`24bc856f` (was `23afb8fb`), `frontend-web` row `dfcead3e` (was `f8555062`, created 2026-12-22T11:50),
`frontend-admin` row `e51ab4c3` (was `d1b59180`, 2026-12-22T11:49) — all SUCCESS, all with
`meta.commitHash = 2b882a644…` and their own `rootDirectory` respected. Both frontends were four days stale,
and neither had an invite screen to serve: `/ride/pool/invite/[token]` exists on this branch and not on
`origin/main`, which is the reason the deploy is a sha mutation rather than an update. One label to distrust:
each row's `meta.branch` reads `main`, because that is the service's connected-branch setting — the sha in
`meta.commitHash` is the authority, and `isUpdatable` was `false` on all three, so the UI would have offered
nothing.

**Verified on the wire after the deploys.** `GET https://frontend-web-staging-new.up.railway.app/ride/pool/invite/NOT-A-REAL-TOKEN-1234`
→ **200**, a 27 698-byte document whose RSC payload carries the `pool` segment and the shell's
"Checking your invitation…" text; pass twenty-six recorded this same URL as 404 on three planes. The same
host's proxy `GET /api/v1/mobility/public/pool-invites/NOT-A-REAL-TOKEN-1234` → **410**
`{"code":"POOL_INVITE_INVALID",…}`, which proves the runtime-read handler (`app/api/v1/[...path]/route.ts`,
`GO_BACKEND_URL = http://backend.railway.internal:8080`) reaches the backend from the new build — no rewrite
involved, per `next.config.mjs:108-128`. `https://frontend-admin-staging-new.up.railway.app/` → **200**.

**What pass twenty-seven does not prove.** Rank 12's production half is untouched: nothing was set on
`backend-production-1b33d`, and `config.go:1417` still defaults every environment that omits the variable to
the marketing origin. No device opened the deployed link, and no invite has been minted since the restart, so
the *content* of a live invite URL on staging is inferred from `poolInviteURL` reading the same config field
(`pooling_service.go:2073-2079`), not observed. No operator session exists and none was minted, so the void
rail, the queue's `truncated` flag and every admin screen remain unmeasured — the console is now merely
current. `frontend-web`'s 101 variables contain neither `NEXT_PUBLIC_IOS_APP_STORE_URL` nor
`NEXT_PUBLIC_ANDROID_PLAY_STORE_URL`, and `PoolInviteClient.tsx:88-89` defaults both to `''` and renders
nothing when empty, so the page is honest rather than dead-linked; setting them is a rebuild, not a restart,
because `NEXT_PUBLIC_*` is inlined at build time. `frontend-admin`'s `NEXT_PUBLIC_WEB_APP_BASE_URL` was already
the staging web origin and is a different dial from the backend's variable, exactly as runbook item 2 says.

**Census after this pass, recounted off the table rather than carried over:** `python3 -I /tmp/ride/tabcheck.py`
→ `data rows: 50`, `rows with wrong pipe count: []`, `rank range: 1 50 dups: []`, status census
`FIXED 30, HALF 3, OPEN 12, CLOSED 2, PARTLY 3`, sum 50 — one row left the OPEN column (rank 12, staging half)
and no row arrived, because this pass executed rather than inspected. `python3 -I /tmp/ride/md-census.py` over
all five pooling documents → `CENSUS_BAD_BLOCKS= 0`, with each file's scanned line count printed. One trap worth
naming because it nearly produced a false green here: `md-census.py` defaults its `root` to the old
`ride-sharing-pooling` worktree when called with no arguments, so a bare run from this tree reported
`scanned 264 lines` for the evidence file — 28 short of the copy on disk — and never opened the audit file at
all. The paths have to be passed as arguments, which is the same vacuous-pass class E46 records.

### The browser path closes on CORS, and a 401 proved less than I read into it (pass twenty-eight, 2026-12-26)

Nothing in the rail moved this pass; the *door* is what got measured. A reader asked why
`http://localhost:8083/mobility/ride-share` shows Expo Router's "Unmatched Route / Page could not be found."
screen, and the answer turned out to be two things this file did not carry (ranks 51, 52) plus a claim of mine
that a control probe killed. No staging or production variable was set, no deploy was fired, no merge happened.

**The fallback is itself evidence, and no flag explains it away.** That server (`:8083`) is `expo start --web`
off `feat/mobile-menu-visibility` @ `cd21127df` — merge-base with `origin/main` is `032f74736` (2026-05-20),
3,867 commits behind — and `app/mobility/` in that tree is
`bus business carhire destination.tsx driver estimate.tsx events history.tsx index.tsx movers parcel paystack
safety scheduled searching.tsx settings.tsx towing trip`: there is no `ride-share/` to register, so the router
falls through to `node_modules/expo-router/build/views/Unmatched.js:52-58`. On this branch's tree the same path
mounts and *then* redirects to `/login`. Unmatched fallback versus mount-then-redirect is the route-registration
differential, which also retires a wording I used earlier in the same investigation: the page does not render
"nothing at all", and I sampled `#root` mid-`lazy=true` compile to say so.

**What the gateway answers, measured rather than inferred** (all against
`https://frontend-web-staging-new.up.railway.app`, the origin `EXPO_PUBLIC_API_BASE_URL` points the app at):

| probe | result |
|---|---|
| `OPTIONS /api/auth/login` with `Origin: http://localhost:8085` | **204**, security headers, **no `access-control-*`** |
| same with `Origin: http://localhost:8083` / `:8081` / the staging origin itself | identical — four origins, zero CORS headers |
| `POST /api/auth/login`, `Origin: :8085`, `Authorization: Bearer junk` | 401 **and** `cache-control: no-store` |
| same POST with no `Authorization` | 401, **no** `cache-control` |
| `GET /api/v1/mobility/pools/nearby`, no session | 401 `{"success":false,"error":"Unauthorized"}` |
| `GET /api/v1/mobility/definitely-not-a-rail`, no session | **401, byte-identical body** |

Rows 3 and 4 are the fingerprint that decides the diagnosis: `cache-control: no-store` is written only inside
`handleApiCors` (`frontend-web/src/middleware.ts:95`), so the middleware demonstrably ran, and a missing
`Access-Control-Allow-Origin` is therefore an origin-list verdict, not a dead handler. The list rule is `:38-41`
plus the `corsHeaders` gate at `:48-59`, and because staging is a production build the localhost branch cannot
fire — so the observation says these four origins are absent from `CORS_ALLOWED_ORIGINS`, not that the variable
is unset. Rank 51 carries the fix; rank 52 carries the reason the fix would still not be enough in a browser.

**A claim that died: "the gateway's 401 on `/api/v1/mobility/pools/nearby` proves staging mounts the pooling
rail."** It proves nothing of the kind, and the last row of the table is the control that says so — a path that
cannot exist, under the same prefix, answers the identical 401 with the identical body. Now here is the reason,
read out of the file rather than guessed: `frontend-web/app/api/v1/mobility/[...path]/route.ts` is a catch-all that
calls `await requireRequestUser(request)` at `:12` **before** it joins the sub-path and forwards anything, and
`src/lib/auth/request.ts:11-18` throws `Error('UNAUTHORIZED')` purely from the `Authorization` header — it never
looks at the path, which is exactly why `pools/nearby` and `definitely-not-a-rail` are indistinguishable. The
throw becomes the observed body at `src/lib/api/responses.ts:49-50` (`'UNAUTHORIZED'` → `errorResponse('Unauthorized',
401)`), and only a passing guard reaches `:14`, which forwards `/api/finance/mobility/<sub>` to Go. So the 401 came
from the gateway, upstream of every question about mounting. The rule, stated so a later pass applies it without
re-deriving it: **a status code used as a mount signal must be probed against a nonsense path on the same layer** —
401-versus-404 separates an auth guard from *nothing*, and never separates a mounted route from an invented one.
The same file adds two readings worth keeping. `:10` answers **503 "Transport is not available."** for the whole
mobility proxy when `featureFlags.transport()` is off — `FEATURE_TRANSPORT_ENABLED`, read with strict `=== 'true'`
(`src/lib/feature-flags.ts:22` and `:224`), a *third* flag name alongside Go's `FEATURE_RIDE_POOLING_ENABLED` and the
app's `EXPO_PUBLIC_POOLING_ENABLED` — and because that branch is evaluated before the auth guard, the observed 401
proves the gateway flag is on while proving nothing whatever about pooling being mounted. A 503 from that prefix is now
a named, distinguishable state rather than an outage. The claim was mine in an out-of-tree report,
not a row in this file; it is recorded here because the inference class is one a reader of rank 45 or pass twenty-six's
404→200 row could repeat, and because this file is where the correction has to live to be found.

**What that does *not* change about mount state.** This document's own evidence is of the better class and stands,
and now with the reason spelled out: pass twenty-six recorded `GET /mobility/pools/mine` and
`GET /mobility/public/pool-invites/:token` going **404 → 200** on a deployed plane, and the invite leg rides
`app/api/v1/mobility/public/pool-invites/[token]/route.ts`, which deliberately has **no** session guard — its own
comment (`:7-9`) says the sibling catch-all's `requireRequestUser` was the thing answering 401 on a link meant for a
stranger. So that response came from Go, not from the guard, and it is a mount signal of the right kind; rank 45's
host-versus-stranger `nearby` result is a *payload*, not a status, and it too survives. Neither needed the gateway's
401. And the gateway is not a usable oracle in either direction: it reaches Go through
`GO_BACKEND_URL = http://backend.railway.internal:8080`, a private Railway host, so no outside probe can settle
mount state through it. One host is now formally ruled out as a probe target so nobody files a rank from it:
`backend-staging-new.up.railway.app` answers 404 "No API route matches" for every `/api/v1/*` — `/api/v1/auth/login`
included — while its own `/readyz` reports `{"db":"up","redis":"up"}`. That is a live Go process on a different
route surface than the one the clients use, not a pooling rollback and not an outage. Production's reading is
unchanged and clean: `backend-production-1b33d.up.railway.app` → 404 on `/api/v1/mobility/pools/nearby` with
`/readyz` up, which is `FEATURE_RIDE_POOLING_ENABLED`, not a fault — and the train that would carry code there,
`51043022143`, which this paragraph said "still sits `waiting`" on the production environment approval, was in fact
closed as `completed / cancelled` at 2026-12-22T20:29:35Z; pass twenty-nine found it, and rank 53 is what
retires both that sentence and the one at `docs/devops/staging-environment-setup.md:145` it was copied from.

**How a human actually sees the tile**, cheapest first, with nothing on a shared plane executed here: (a) a native
build from this worktree — iOS and Android send no `Origin`, so rank 51 does not apply, and a real sign-in clears
rank 52 (`EXPO_PUBLIC_POOLING_ENABLED=true npx expo start --port 8087`, then `i`); (b) the owner adds a dev-only
origin to `CORS_ALLOWED_ORIGINS` on the staging `frontend-web` service and redeploys, after which the `OPTIONS`
probe above must echo that origin before a browser login works; (c) a locally-run `next dev` gateway, which reflects
any localhost port because `NODE_ENV=development`, but then needs a local Go that mounts the rail *and* a local
database, since the staging backend is private. (b) is the only one worth an explicit decision: it opens a shared
plane's CORS to a laptop, and this audit does not make that call.

**Side effect on this tree, disclosed because it affects reproducibility:** `.env` was copied into
`mobile-app/reactnative/` so the two dev builds could boot. It is gitignored at that path, nothing from it is
quoted in this file, and `rm` removes the side effect. Both builds were later stopped; the reporter's own `:8083`
server was never touched.

**Census after this pass, recounted off the table rather than carried over:**
`python3 -I /tmp/ride/tabcheck.py docs/RIDE_POOLING_STATE_AUDIT_2026_12_25.md` → `data rows: 52`,
`rows with wrong pipe count: []`, `rank range: 1 52 dups: []`, status census
`FIXED 30, HALF 3, OPEN 14, CLOSED 2, PARTLY 3`, sum 52 — two rows arrived, both OPEN, and no existing row moved,
because this pass measured a door instead of the rail. Neither new row is a pooling defect; both are reasons a
pooling defect cannot yet be *shown* to a person.

### The freeze is the account's, and the release train is inside it (pass twenty-nine, 2026-12-26)

No code moved this pass and no plane was touched. The question was narrower than rank 53's row suggests: *is #1307's
red rollup this branch's problem, or is everything red?* The answer is that the billing lock this file has mentioned in
passing since pass twenty-six is the whole repository's condition, and reading it properly cost one sentence this
document carries.

**Twenty-one open PRs, two different diseases.** The distinction matters because the two look identical in the UI and
mean opposite things to a reviewer.

| group | PRs | what their checks actually are |
|---|---|---|
| re-run inside the lock | #1310, #1309, #1308, #1289 (12-25 22:34–22:36Z), #1306 (12-23 19:47Z), #1307 (12-26 10:29Z) | every job `steps=0`, done in 6–31 s, billing annotation on the check-run — verified per job rather than inferred from the rollup colour (`51858352579`, all five jobs zero; `158895367203` likewise) |
| last run before the lock | #1299, #1298, #1297, #1296, #1295, #1282, #1281, #1280, #1274, #1273, #1272, #1271, #1270, #1269, #1268 | real executions, durations up to 3,137 s, failures that are real assertions (3–4 each) — accurate about their head SHA at the time and **worthless as current evidence**, because nothing re-runs until a push or a manual re-run, and either one now produces group one |

`pending=0` across all 21 and no run anywhere is `queued` or `in_progress`: the account is not slow, it is refused.
Merge state follows — BLOCKED on #1310/#1309/#1308/#1289/#1306, UNSTABLE on #1307, UNKNOWN or UNSTABLE on the rest.

**The release train, dated rather than assumed.** Every timestamp below is 2026-12-22 UTC, read out of
`actions/runs/<id>/jobs`:

| when | what | steps |
|---|---|---|
| 11:13:33 | push → train `51043022143` | dev and staging legs **execute**: 7–16 steps each, 11:15:15 → 11:53:39 |
| 11:53:40 | its `migrate production database` job appears | parks for 8 h 36 m, never starts |
| 12:02:37 | push → train `51052422499` | `pending`, *no job rows at all* — `concurrency.group: release-main` with `cancel-in-progress: false` means a parked run holds the group |
| 19:46:29 | main tip becomes `291f9798f` (#1305) | push → train `51153061053`, also `pending`; that push's CI jobs *start* 19:46:40–19:46:53 |
| 20:29:25 | the parked train is cancelled (with #1305's merge, on the owner's instruction) | `51043022143` → `completed / cancelled` |
| 20:29:26 | `release outcome`, job `158009910764`, tries to start | **`steps=0`** with the billing annotation — the lock's first bite, inside the train itself |
| 20:29:35 | the queued train finally runs | `release gate` fails at `steps=0`; every leg downstream reports skipped |
| 20:33:25, 21:13:46, 21:15:19 | three hand dispatches of `release.yml` at tip | dead in 16 s, 19 s, 16 s — all jobs `steps=0` |

Nothing has been dispatched since, and nothing has been pushed to main since 19:46:29Z, so there is no live train to
approve: **the audit's own claim that `51043022143` "still sits `waiting`" is false as of this pass**, which is why the
pass-twenty-eight paragraph that made it now says so instead of repeating it.
`docs/devops/staging-environment-setup.md:145` carries the same stale sentence; this pass left that file alone rather
than editing another lane's document, and notes it here so the next reader of it is not misled.

**A claim that died: "fix the billing and main ships."** Necessary, not sufficient, for three measured reasons.
(1) The brakes are already off — `RAILWAY_DEPLOY_ENABLED`, `DB_MIGRATE_ENABLED`, `DB_MIGRATE_STAGING_ENABLED` and
`PROD_BACKEND_AUTO_DEPLOY_ENABLED` all read `true` in `actions/variables` — so the lock is the *only* thing standing
between main's tip and production, which is the opposite of the comfortable reading of "everything is red anyway".
(2) Once jobs execute again, the same train parks again at `environment: production` (`release.yml:515`), and a parked
run holds the concurrency group so every later release queues behind it; that approval is not a formality, it is the
thing that froze two trains on 12-22. (3) The gate will not go green by waiting: both 12-22 evening trains target a
**docs-only** tip, `release-gates.py` accepts `noop_docs_only` for a push and not for a dispatch, and the last real
`security` run on main (started 19:46:40Z) failed four live assertions — `npm audit (frontend-web)`,
`npm audit (mobile-app/reactnative)`, `trivy`, `govulncheck (Go) (mobile-app/reactnative/backend)` — with
`govulncheck (Go) (backend)` cancelled in the cascade. The honest sentence is therefore: lifting the lock restores the
*ability* to release, and the first release after it still needs an explicit `skip_gates` decision by the owner. This
audit made that decision for nobody and fired no deploy, no dispatch and no DB push.

**An armed tripwire is pointed at the unlock, and it predates this pass.** `/tmp/ride/auto-release.sh` was still
running when read (PID `75839`, up 8 h 47 m at 10:45Z today); its log carries 745 lines since 21:29:49Z on 12-22 and
150 unique canary run ids recorded in them, every one `steps=0`. Cross-referencing those ids against this pass's run
census settled something the numbers had looked like: **all 39 `workflow_dispatch` runs since 12-24 are on the canary
list**, so that dispatch traffic is the script, not the owner probing by hand. Its detector
(`auto-release.sh:168-170`) execs `/tmp/ride/release-tip.sh` the first time any run shows even one executed step, and
that script dispatches `release.yml` at main's tip with
`skip_gates=true`, guarded only by a check that the tip adds no non-docs file — true today. This pass neither stopped
it, extended it, nor relied on it; it is recorded because a reader who asks "who releases when Actions comes back"
should know the answer may be a shell script four days old rather than a person. `kill 75839` is the owner's call, and
stopping it costs nothing, since it has never fired.

**What the lock does *not* cover, so nobody over-generalises it.** Dependabot's own `dynamic` update runs kept
succeeding throughout — 20 since 12-24, all `success`, sampled at `steps=6` (`51857985203`). Those are GitHub's
service-side jobs, not minutes drawn on the locked account. So "Actions is down" is the wrong summary: *jobs this
account is billed for* are refused, and a green Dependabot run is not evidence that the lock lifted. The only recovery
evidence is `steps > 0` on a run this account owns.

**Census after this pass, recounted off the table rather than carried over:**
`python3 -I /tmp/ride/tabcheck.py docs/RIDE_POOLING_STATE_AUDIT_2026_12_25.md` → `data rows: 53`,
`rows with wrong pipe count: []`, `rank range: 1 53 dups: []`, status census
`FIXED 30, HALF 3, OPEN 15, CLOSED 2, PARTLY 3`, sum 53, and `python3 -I /tmp/ride/md-census.py` on the same file
→ `CENSUS_BAD_BLOCKS= 0`. One row arrived (rank 53, OPEN) and no existing row moved, because nothing in the rail was
fixed here; the row is the third reason — after ranks 51 and 52 — that pooling findings cannot be closed by evidence a
third party can check, and unlike those two it is not this module's to repair.

## User-friendliness, separate from defects

- The driver had no pooling journey at all; it now explains what it knows and what it does not — a lockout prints the server's `retry_after_s`, and a support lock (423) prints no countdown rather than a fake one (`bdfca6f7e`).
- Sharing a ride now means somebody can answer. The organiser's own screen carries the request queue, with the same stop line and per-row buttons the driver has had (`e0bfca6b3`), so a commuter who joined from an invite link is not waiting on an app they cannot open. Its honest limit is a shipped build: on the deployed planes the rider app is still the version with no queue, because nothing from #1306/#1307 has shipped (rank 27).
- Handover PIN entry no longer offers a show/hide toggle in verify mode, so a driver confirming a passenger's PIN is not handed a control that implies the field is theirs to reveal.
- A screen that offers a second way out now shows it (`f5895c330`, rank 36). This is the one finding in this record that is not about pooling: `StateView` had never rendered the secondary action its props declare, so a commuter told their invitation was gone had exactly one button — leave — even when the failure was the kind that clears on a retry. Fixing the component repairs both call sites at once and 1000-odd screens that were not using the prop, which is the argument for fixing it in the component rather than around it. Its honest limit: the retry only helps a failure that was transient; a genuinely expired invite still needs a fresh link from the friend, which is what the sentence above the buttons says.
- The invite screens — web and app — refuse to print a location the projection does not carry, and say who can see the exact pickup ("only once you have joined") instead of rendering an empty label.
- Dead invitations now say which kind of dead: expired, withdrawn, or already used, because Go puts the reason in the sentence and the client keeps it verbatim.
- The admin console distinguishes "the backend is unreachable" from "there are no exceptions", which previously could render a reassuring empty table over a dead endpoint.
- The queue answers *why* a pool is stuck for the two shapes it used to miss (`1ca87af2b`, rank 37): a
  ride that was called off (`pooling-dead-ride` / `POOL_TRIP_NOT_RIDDEN`) and a ride that happened whose
  second fare was never reserved (`pooling-escrow-gap` / `POOL_JOINER_WITHOUT_ESCROW`). Each row carries
  the amount, the subject id, and a sentence that names the money and the exit — void the pool — and the
  new one quotes the exact settlement reference it looked for, so "is this the bug or that bug" is
  answered in the row instead of in `pool_settlement.go`. Its honest limit is in the row's own status:
  seeing the pool does not settle it. Until WP-C ships, this queue is a list of rides whose only ending
  is cancelling a commuter's seat, which is why the wallet-rail question sits in the owner list below
  rather than in the diff.
- A commuter who wants a shared ride now has somewhere to tap (`77dfd5e9d`): the mobility hub carries a "Share a ride" tile whose copy describes the journey ("Split the fare with someone going your way") and never a price, because the manifest prices the seat. It is spread in behind the client mirror instead of being marked disabled — a disabled tile renders "Soon" (`app/mobility/index.tsx:243`), which would advertise a module that 404s on a plane where `FEATURE_RIDE_POOLING_ENABLED` is off. Its honest limit: a tile gets a commuter *to* the flow and no further — which is the right division of labour, because the kerb stop that used to sit behind it was rank 7, and this branch closes that one by handing the commuter their own code (`6ac285786`). On the deployed planes rank 7 still stops them, since nothing from #1306/#1307 has shipped. What can still stop a commuter on the branch itself is rank 6: fifteen wrong guesses at a seat's code lock that handover (`pinHardLockAt`, `pin_attempts.go:27`) and there is no admin rail to lift it with.

- A pool state is now said in words wherever it is shown (`ab715fc24`, the client half of rank 13). This is not cosmetic polish: the backend had never written IN_TRIP, so six places that interpolate the state into a sentence had never been exercised for it, and the first honest handover would have printed "in_trip" to a driver in traffic and "In_trip" to an operator. Two of the six were worse than ugly. The seat screen answered IN_TRIP with "You are on board" — but a pool moves on the *first* verified handover and a run boards commuters one at a time, so the person waiting at the third kerb was told they were already aboard; the copy now describes the ride ("This ride is on the road") and the PIN sentence is conditional ("Still at the kerb? Read this PIN…"). And the admin badge's colour came from a palette with no `in_trip` key, so a riding pool rendered in the same muted grey as an unknown value. Honest limits: the app guard is a source census rather than a render, the console guard pins the palette keys literally because `STATUS_COLORS` is not exported, and `ride-share/index.tsx` deliberately keeps its own rider-facing wording ("Seats confirmed" for the person holding a seat, "Ready to start" for the person holding the wheel) — the invariant the guards hold is *never print the wire token*, not *one label per state*.
- A reader who follows an invitation to a ride that has already moved on now learns *what happened* instead of being handed a tap that ends in a refusal (`0243dd273`, rank 40). The web page derived its answer from the seat count alone, so a confirmed pool with three empty seats advertised three empty seats; the state now outranks the count, and the card says the organiser confirmed the ride / the ride is on the road / the ride finished / the ride was called off, plus the one fact that matters there: nothing was charged, because no join ever happened. The rider app already gated this through `isPoolJoinable` (`poolingWire.ts:462`), so the seat screen's Leave button was the remaining half (`e3e633c33`) — on a riding pool it became a sentence about the kerb and the driver instead of a control that can only fail. Neither prints the wire token.

- An organiser who opens her feed no longer meets her own ride as somebody else's offer, and the screen she
  used to land on now speaks to her (`0485d9249`, rank 45). Before this the nearby list marked her booking with
  the same `me.joined` flag as a commuter's, and tapping it put her on the commuter's seat screen: "Waiting for
  the host to admit you" for a decision she sits on the other side of, a handover PIN the server never mints for
  a primary, and a "Leave this ride" button whose only possible answer was a refusal — the one visible action on
  the page was guaranteed to fail, twice, because it asked her to confirm first. Her ride now leaves the feed,
  where it was never an offer, and it stays reachable on the list of her own pooled rides. If a link or a stale
  card still brings her to the seat screen, that screen has a host half now: her own sentence for the pool's
  state, the code she actually hands the driver, no leave affordance, and working doors to the two screens that
  can act — manage who's riding, and show my trip PIN, a route the app had registered but never linked to from
  anywhere in it.

## Gates executed on the third pass

Every one of these was run on a committed tree, not a working copy, and each is reported as it came
out: first on `3ebc0b819`, then re-run end to end on `0e5084127`. The second pass over them changed
no number except the contract's operation count (2376 → **2377**, because `contract:check` counts
documented operations and `3ebc0b819` corrected a description). The two commits after that pair
(`8d0c39951`, `794e48c47`) changed only this file's text, which is why no gate was ever quoted
against an unmeasured tree. `fdfc213fc` then added two live-DB tests and no production code, and the
Go rows were run again on it rather than inherited. The fourth pass touched only three comment
coordinates in code — `pool_settlement.go:410`, `:739` (both naming `service.go:755`, which is
`service.go:771` now) and `ride_pooling_routes.go:66` (naming `admin_pooling.go:845-857`, which is
`:875-881` now) — and both pooling suites were re-run on that tree: `go build ./...` and
`go vet ./internal/app/... ./internal/transport/...` clean, `gofmt -l` empty on the touched files, `go test ./internal/transport/...
./internal/handlers/... -count=1` → ok (`transport` 4.8s, `paystackcheckout` 2.3s, `pooling` 6.1s,
`handlers` 14.6s), `-run Pool` → **37 PASS / 24 SKIP**, `-run 'Pool|Pin'` → **39 PASS / 42 top-level
SKIP + 37 subtest SKIP**; on the comment-fix tree `go test ./internal/app/ ./internal/transport/
-run 'Pool|Pin|RidePooling' -count=1` → ok (`app` 7.8s, `transport` 3.5s). A fifth pass followed the shift `a0f70ad76` caused in `pooling_service.go` and then re-ran the
Go gates on the tree that contains it plus the comment remap: `go build ./...`, `go vet
./internal/transport/ ./internal/handlers/ ./internal/app/` and `gofmt -l` clean, `go test
./internal/transport/... ./internal/handlers/... ./internal/app/... -count=1` ok, and
`-run 'Pool|Pin'` over transport+handlers is now **42 top-level PASS** (was 39; the three from
`pool_displayname_test.go`) against the same **42 top-level and 37 subtest SKIP**, which are the
live-DB suites and are reported as not run. That paragraph's excuse no longer holds on this head, because the JS gates were
re-run here rather than inherited: `mobile-app/reactnative` `npm run test:mobility` → **212 pass /
0 fail** (node v22.14.0, which is the version this machine has; the `test:mobility` script drives
`node --experimental-strip-types --test`, so no newer runtime is needed) including
`poolingPrivacy.test.ts`'s DRV-09 case, `npm run test:delivery-onboarding` → **13 pass / 0 fail**;
`frontend-admin` `npx vitest run pooling` → **4 files / 53 pass**; `frontend-web` `npx vitest run
pool` → **2 files / 33 pass**; and `frontend-web` `node scripts/contract-check.mjs` → **46 contract
files valid, 2377 documented operations**, the count unchanged by the two citation edits this pass
made inside `contracts/transport.openapi.yaml`. Every mobile-app line this commit changed sits inside
a `//` or `{/* */}` comment — checked by diffing with `-U0` and grepping for a changed line that is
not a comment — which is why the JS numbers are identical in kind to the ones they replace.

A sixth pass changes this file and nothing else — `git show --stat` on the commit that carries it lists
`docs/RIDE_POOLING_STATE_AUDIT_2026_12_25.md` alone — so the numbers above are inherited from
`4bc9911be` rather than re-measured here. Inheriting them is the honest report, not a shortcut: a gate
runs over code, and moving a line number in prose cannot change what one reads. The residue that pass
named *is* code-adjacent — the 36 citations into `pooling_service.go` living in 18 other files — so the
commit after this one edits those files and re-runs the suites that own them, reporting those runs as
measured on its own tree.

That commit is the seventh pass, and it is measured here. **60 citation tokens rewritten across the 18
files** — 49 of them carry a filename (`git diff -U0` over those files removes 49 lines-matched
`\w+\.(go|yaml):[0-9]+` tokens) and 11 are the bare `:NNNN` that ran after them — which is every prefixed
token into `pooling_service.go` the sixth pass counted, plus the neighbouring locators in the same
sentences that had decayed with them. The off-file moves
are `service.go:509`→`:524` and `isPaystackFunded` `service.go:1120`→`:1145` (`:1164` since `85d198758`); `pool_settlement.go:403`,
`:473`, `:477`→`:482`, `:557`, `:548-561`; `pool_driver_service.go:432`→`:455`;
`ride_pooling_routes.go:86`→`:106`; the contract's requests-ordering promise `:3128`→`:3235`; and
`settleCashTrip`'s debit `service.go:1143-1180`→`:1236-1243` (`:1255-1262` since `85d198758`). Nothing was arithmetic: each target was
opened at HEAD and matched to the text its prose names — the seat CAS lands on `:2562-2570` because line
2569 is `AND (join_deadline_at IS NULL OR join_deadline_at > NOW())`, `poolVehicleCapacity` on
`:1585-1604` because `SELECT capacity::int` is at 1591, `undoPoolHold` on `:2882` with both of its call
sites (`:2672`, `:3307`) rather than the one the spec knew about. That is why no single offset could
have done this: the residue sat at three vintages, and two of its coordinates were wrong against the
tree they were written on — `…-design.md:585` cited "the seat CAS" at `:2398-2406`, which at
`df03f21a5` is the advisory-lock re-read and the already-a-member refusal, not the CAS.

Citations checked and found already exact, so left alone: `pool_commission_hold.go:95`, `:133`,
`:151-158`, `:261,284`; `pin_attempts.go:32-34`, `:70`; `pool_eligibility.go:118-138`, `:314`;
`pool_handler_test.go:80`; `mobility_service.go:367`, `:374`; `admin.go:196-221`, `:198`, `:231`;
`handler.go:322-327`; `dispatch.go:39-46`, `:152-154`; `settlement/service.go:355-356`, `:508`, `:589`;
`ledger/service.go:269`; and `poolingWire.ts`'s own `pooling_service.go:976-986`. One residue is
deliberately *not* fixed by a coordinate: `types/pooling.ts:216` and `poolingWire.ts:483` both say
`pool_handler.go:457` "serialises that as an absent `eligibility`", and at HEAD `pool_handler.go:475`
and `:510` build their responses with the key always present, so a nil check reaches the wire as JSON
`null`, not as a missing field. The claim is a behaviour claim, the difference matters to any client that
distinguishes the two, and it is filed under **Coverage honesty — what is not proven** as open rather
than papered over with a line number.

Gates re-run on this tree, not inherited: `gofmt -l` on the Go files touched → empty; `go build ./...`,
`go vet ./internal/app/... ./internal/transport/...` → clean; `go test ./internal/transport/...
./internal/handlers/... ./internal/app/... -count=1` → ok; `-run 'Pool|Pin'` over
`./internal/transport ./internal/handlers` → **42 top-level PASS, 42 top-level SKIP, 12 subtest PASS,
37 subtest SKIP, 0 FAIL** — the same shape the sixth pass inherited, now measured where it is published;
widening that run to `./internal/transport/...` adds the `pooling` package's own tests and gives 41 PASS
/ 36 SKIP top-level with 23 subtest PASS. `mobile-app/reactnative`: `npm run test:mobility` → **212 pass
/ 0 fail**, `npm run typecheck` → clean. `frontend-web`: `npx vitest run pool` → **2 files / 33 pass**,
`npm run contract:check` → **46 contract files valid, 2377 documented operations**, unchanged, because
the only edits in `contracts/transport.openapi.yaml` are description text. `frontend-admin`: `npx vitest
run pooling` → **4 files / 53 pass**, unchanged rather than inherited since the contract file it drift-
checks moved. Every changed line in `mobile-app/` is inside a `//` or `{/* */}` comment or a JSDoc block,
and the seven Go lines are all inside comments, which is what lets these numbers be compared to the ones
they replace.

An eighth pass followed the same logic into the files pass seven had not opened. Its scope was a
filename — everything quoting `pooling_service.go` — and decay is not scoped by filename: every file
this branch has commits in since 2026-12-21 can move a coordinate the prose quotes, and the four doc
surfaces quote ten more of them (`transport/service.go`, `transport/dispatch.go`,
`transport/admin_pooling.go`, `transport/model.go`, `finance/ledger/service.go`,
`finance/settlement/service.go`, `internal/config/config.go`, the released migration, the contract,
and `pin_tables_postgrest_lockdown_live_db_test.go`). Sweeping them (`/tmp/ride/pass9.py` under
`python3 -I`, because it parses files no gate in the repo owns) counts **499 `file:line` tokens** on
that surface, **345** of them into a file the pooling work moved, so 345 suspects and no offset that
fits any of them. **108 tokens rewritten across 10 files** — 115 went in, and the difference is
three runbook sections rewritten as prose rather than re-pointed, which is the only place the pass
added a line. Six of the ten files are outside `docs/`: two Go comment lines, two JSDoc lines in
`poolingAdminService.ts`, two `{/* */}` lines in `app/mobility/driver/pool/[id].tsx`, one test comment,
four contract description strings. No executable line changed anywhere, which is again what lets the
gate numbers below be compared to the ones they replace rather than having to be argued fresh.

Two of the corrections are worth naming because a sweep cannot see either failure mode. The contract's
`VerifyPinRequest.Pin` cite said `handler.go:322-327`; at HEAD the struct lives in
`transport/model.go:343-346`, and the resolver in the sweep matched `handler.go:322-327` against
`transport/hail/handler.go`, which is 79 lines long — a citation can be reported as the best available
match while pointing past the end of the file it names, so the ranking heuristic has to be treated as a candidate list and
never as an answer. And `transport/dispatch.go:152-154` was not wrong so much as uselessly narrow:
the prose describes `DriverAccept` re-checking the cash fee, which is the whole `isCashPayment` block
at `:158-179`, so the cite was widened rather than moved. Also moved: `service.go:509`→`:524` (`:509`
is inside `settleTrip`'s doc comment; the escrow sweep is the `reference LIKE $1` select at `:524`),
`stuckTripSelect` `service.go:699-708`→`:715-724` (`:699-708` is the comment *above* the const), the
seat freeze two files still called `pool_driver_service.go:195-200`→`:214-226` (`:195-200` is the
already-accepted early return), `admin_pooling.go:903`→`:930` for the `idempotency_key` the void
records, migration `:74`/`:93-97`→`:78`/`:100-101` for `commission_locked_kobo` and
`trip_pools_net_ck`, `pool_settlement.go`'s `(service.go:854)`→`:870` (`:889` since `85d198758`), and the ADR's re-run of design
§D-3's branch census: `service.go` `:703,:947`→`:719,:988` (`:719` never moved, `:1007` since `85d198758`) and `pooling_service.go` `:1576`→`:1732`.
Checked and left alone because they are exact: `config.go:1197` for the shadow default, and
`settlement/service.go:355-356` for `Settle`'s own `SELECT … FOR UPDATE`, in all three files that
quote it.

That is the citation half, and it is the cheap half. Three things in the runbook were **false**, not
stale, and they are why this pass was worth its lines:

1. **§4.5 told an operator `seats_taken` counts approved participants.** It counts *reserved* rows —
   `PENDING` plus `APPROVED` — which is what `3ebc0b819` made the contract say at
   `contracts/transport.openapi.yaml:529`, what the admission CAS does by incrementing once per
   reserved seat (`pooling_service.go:2599-2607`), and what `confirmPoolTx:3684-3686` states in the
   code: a `PENDING` request is precisely what the number is holding. `trip_pools_seats_taken_ck`
   (`migration:57-59`) is the reason the three release sites (`:3268`, `:3482`, `:3689`) all write
   `GREATEST(1, seats_taken - n)`, and `cancelPoolTx` (`:3757-3762`) writes no `seats_taken` at all,
   which is why the drift query now carries a `reserved_rows` column and a `HAVING p.state = 'OPEN'`
   instead of inviting someone to "repair" a frozen CANCELLED pool. Read under the old text, an OPEN
   pool looks like it has a seat the server will refuse to sell; read too low, two riders get one
   seat.
2. **§6's intro, §6 step 4 and §7 all said the pooling sweep dies with the flag** — "steps 3–5 depend
   on the reconcile job that WP-D has not shipped, so until it exists **rollback does not release
   outstanding holds**". The job shipped, and then `32216f915` moved its dial: `runPools`
   (`transport/service.go:851-879`) runs `ExpireStalePools` then `ReconcileStrandedPoolSettlements`
   inside the existing ride-reconciler goroutine (`:821-918`, beside `ReconcileParcelInsurance` at
   `:841`), `SetPoolSweepCadence` (`pool_settlement.go:1003`) is called from
   `ride_pooling_routes.go:76-79` **above** the `FEATURE_RIDE_POOLING_ENABLED` return at `:80-82`, and
   `poolSweepEnabled()` (`pool_settlement.go:1015-1021`) consults the cadence and never the flag. A
   rolled-back instance therefore keeps expiring and keeps draining; the nil-channel branch
   (`service.go:884-897`) is for a process whose wiring never reached the call, and a database with no
   pooling schema retires the tick at `:858-860` rather than logging 42P01 forever. The runbook now
   says that, and the three paragraphs that argued the opposite are gone — a rollback section is read
   by someone deciding whether to press the button, and it was telling them the exits close.
3. **§8 item 4 claimed the console proxy forwards pooling paths without filtering them.**
   `frontend-admin/app/api/admin-proxy/[...path]/route.ts` matches them (`:48`), refuses them with
   503 `FEATURE_DISABLED` before the session check and before any key is attached (`:50-51`,
   `:75-84`), then — and only then — builds the target from whatever path was spelled (`:102`) and
   attaches `x-admin-api-key` (`:106`). The claim inverted the one part of the rail that is
   deliberately a *server-side* copy of the Go gate.

Gates re-run on this tree rather than inherited: `gofmt -l` on the touched Go files → empty, `go build
./...` and `go vet ./internal/...` → clean, `go test ./internal/transport/... ./internal/handlers/...
./internal/app/... -count=1` → ok, `-run 'Pool|Pin'` over `./internal/transport ./internal/handlers` →
**42 top-level PASS / 42 SKIP / 0 FAIL, 12 subtest PASS / 37 SKIP / 0 FAIL**, widened to
`./internal/transport/...` → 41/36 top-level and 23 subtest PASS — identical in shape to the seventh
pass, as expected when no executable line moved. The whole `frontend-admin` suite was re-run on the
committed tree as well → **1 failed / 39 passed files (40), 3 failed / 533 passed tests (536),
`Errors 78`** — identical in shape to the run `de06673cd` carries in the PR body, which is what lets that
row stop saying which older tree it came from. `mobile-app/reactnative`: `npm run test:mobility` →
**212 / 212 pass / 0 fail**, `npm run typecheck` → clean. `frontend-web`: `npx vitest run pool` → **2
files / 33 pass**, `npm run contract:check` → **46 contract files valid, 2377 documented operations**
— unchanged, and that is the check that matters here, because four of the contract's *description
scalars* were edited and two of them sit inside single-quoted YAML. `frontend-admin`: `npx vitest run
pooling` → **4 files / 53 pass**, `npx tsc --noEmit` → clean.

One lane number improved by being re-measured at the right path. `gates.sh` had been running
`npx vitest run src/app/admin/transport/pools/`, which matches nothing in this package — the pooling
screens live at `app/admin/transport/pools/`, not under `src/` — so the lane was reporting
"No test files found, exiting with code 1" while the PR body described it as passing. Corrected, it
gives `VoidPoolDialog.gate.test.ts` **8 passed**, and the run still exits 1 on a single unhandled
error: a worker will not boot for `VoidPoolDialog.test.tsx`, which is `4bc9911be`'s jsdom finding
again and was re-verified rather than assumed — the chain is still
`frontend-admin/node_modules -> ../../admin-stale-tests/frontend-admin/node_modules`, realpath still
`/Users/paymax/Documents/spotlight/main/.worktrees/trading-reconcile/frontend-admin/node_modules`,
`undici` still 8.12.3 against `node` v22.14.0.

A tenth pass, and the first one a machine caught rather than a reader. `85d198758` closed rank 15 by
routing the reconciler's crash-safety mirror through `markPoolTripSettled` — written test-first, the
new guard failing four ways against the old shape before the edit — and it put nineteen lines into
`internal/transport/service.go` above its money helpers, so the pass-five accident (`a0f70ad76`)
reproduced itself on purpose and got paid for twice. The first sweep corrected the anchors it knew
about: the guard's own cite (`:870`→`:889`), the contract's cash-fee debit
(1236-1243→1255-1262), the ADR's reconciler span (802-899→821-918) and the runbook's `runPools`
range and cadence fallback. It missed a whole class: **bare continuation cites** — a table cell that
opens `backend/internal/transport/service.go:1208-1246` and then says `:1236`, `:1238`, `:1242`, or a
sentence that lands on "the comment is at `:1238`" two clauses after the named file. They carry no
filename, so any regex keyed on `file:line` is blind to them, and re-deriving the first coordinate of
a line feels like enough. The test that actually works is neither arithmetic nor the resolver's
ranking but a content diff at the cited coordinate: for every citation resolving to
`transport/service.go`, compare `git show 85d198758^` line N with HEAD line N, and treat a difference
as a moved cite. That found the twelve live citations this commit corrects across four docs — the runbook's
`ReconcileParcelInsurance` (`:822`→`:841`) and schema-retire branch (`:839-841`→`:858-860`), the
ADR's two `settleCashTrip` ranges, its gated-debit span (`:1238-1242`→`:1257-1261`), its
`platformFeeKobo` range, the §D-3 branch census in the ADR and the design doc (`:988`→`:1007`, the
`canTransition(t.Phase, PhaseSafetyHold)` guard), and the evidence doc's C7 row (`:1236`→`:1255`,
`:1238`→`:1257`, `:1242`→`:1261`) with the same comment cite in its E35 row — plus this doc's
rank-15 row,
which had to go past tense where it described the deleted line as current. It cleared two things that
needed no edit: `Split.Validate` at `settlement/service.go:788-822` is a different file with a
colliding number, and `service.go:612`, `:715-724` and every other cite below line 768 never
moved. Historical `X→Y` chains stay annotated rather than rewritten, so what each pass found remains
readable. The two comments in `pool_settlement.go` that had to describe the deleted line were written
*line-neutral* (7 insertions, 7 deletions) on purpose: an eighth line there would have decayed every
`pool_settlement.go` locator passes six, seven and eight settled.

- `go build ./...`, `go vet ./internal/transport/ ./internal/handlers/ ./internal/app/`,
  `go test ./internal/transport/ ./internal/handlers/ ./internal/app/` → all clean. `gofmt -l` on
  the files this branch touches → empty. It is worth recording that `gofmt -l internal/transport/
  internal/handlers/` on the branch is **not** empty upstream: `driver_identity.go`,
  `transport/handler.go` and `handlers/auth_login_error_classes_test.go` are unformatted and none
  of them is modified here, so a build step that runs `gofmt -l` across those packages fails on a
  green module. Left alone rather than folded into this PR's diff.
- `python3 -I` parse of `contracts/transport.openapi.yaml` → OpenAPI 3.1.0, 210 paths,
  `PoolException.kind.enum` has the six kinds (the sixth, `POOL_JOINER_WITHOUT_ESCROW`, added at `1ca87af2b`), `Pool.seatsTaken` parses with its backticked CAS
  and doubled apostrophe. The parse is the point: two of the three rewrites in this file's history
  sat inside a single-quoted YAML scalar, which is where a description quietly becomes a syntax
  error. `npm run contract:check` in `frontend-web` → ✓ 46 contract files valid, 2377 documented
  operations; `npx vitest run pool-invite` → 33 passed (route 12 + client 21).
- `frontend-admin`: `npx vitest run src/types/poolingAdmin.drift.test.ts src/types/poolingAdmin.test.ts`
  → 23/23. Full suite → **533 passed, 3 failed (40 files, 1 failing)** — re-measured on
  `de06673cd`, and the same run also reports `Errors 78 errors`, which is the number that decides
  how much the first clause is worth: vitest never booted a worker for 78 of the package's test
  files, so "533 passed" means "533 passed among the files that could start". The failing file is
  `src/services/tradingAdminRoutesSync.test.ts`, which is **pre-existing on `origin/main`**: its
  route-parameter regex starts matching on the last segment of `context.Context`, so for
  `func Register(ctx context.Context, member, admin *gin.RouterGroup, …)` it reads
  `["Context","member","admin"]` and reports 2 group params. Identical signature and identical
  guard upstream, so this branch neither caused nor can be blamed for it. The one-line fix is to
  anchor the capture group at a word boundary before the type —
  `/(^|[ (,])(\w+(?:\s*,\s*\w+)*)\s+\*gin\.RouterGroup/` — and read `params[2]`. It belongs to
  whoever owns that lane, not to #1307.
  `npx tsc --noEmit` → clean.
- `mobile-app/reactnative`: the mobility utils suite alone → **212 tests, 212 pass, 0 fail**. The
  whole suite (`node --test --experimental-strip-types` over every `*.test.ts(x)` in `src/` and
  `app/`) → **882 tests, 869 pass, 13 files fail**, and all thirteen fail to *load*, not to assert:
  `ERR_MODULE_NOT_FOUND` (36) and `ERR_UNSUPPORTED_DIR_IMPORT` (3) on the tsconfig `@/*` path
  aliases, which bare `node --test` does not resolve. None of the thirteen is a pooling file —
  `poolingJourney.test.ts` (15/15), `poolingPrivacy.test.ts` and the entry-point guards are in the
  869 — and the nearest miss, `mobility/__tests__/deliveryOnboarding.test.ts`, is a delivery suite
  in the same alias situation. `npx tsc --noEmit` → clean. The honest reading: the mobile numbers
  above are *type-checked and self-consistent*, not *browser- or device-verified*, and a suite that
  cannot resolve its own aliases offline will look green in a runner that can and red in one that
  cannot.
- Everything needing `TEST_DATABASE_URL` skipped, as recorded above, and `docker ps` on this
  machine hangs rather than listing containers, so the local Postgres on port 54322 could not be
  inspected either — the port is open (`com.docker.backend` owns it and a TCP connect to it
  succeeds), nothing on it answers a handshake: `psql` times out against both `127.0.0.1` and `::1`
  with a 5-second connect timeout, and `docker info` hangs exactly as `docker ps` does, which is
  the signature of a stale port forward with no server behind it. `psql` is installed, so the
  failure is not a missing client. The migration against the shared `supabase_db_spotlight` remains
  out of bounds by instruction, so this is reported as a gap rather than repaired: no executed
  database walk of the money paths has happened on this machine, and every claim in this document
  about behaviour inside a transaction is reasoning from the SQL plus unit tests over a fake
  executor.


A fourteenth pass, and the one that changed what a green lane is allowed to mean. `1ca87af2b` added
the sixth exception kind, and this pass measured it on that head: `go build ./...` → 0, `go vet` over
app/transport/handlers → 0, `gofmt -l` silent on the touched Go files, the full `go test` → ok
(`transport` 5.272s, `paystackcheckout` 2.843s, `pooling` 4.479s, `handlers` 13.710s, `app` 4.797s),
`-run 'Pool|Pin'` → **46 pass / 43 skip / 0 fail** at top level with **18 / 37 / 0** across subtests —
the skip count rose from 42 to 43 because the new guard ships with its own
`TestLiveDB_OverviewPoolingEscrowGapQueue`, which needs a database this branch is not permitted to
point at — and the widened transport sweep → **45 / 36** top, **29 / 37** sub. `mobile-app`:
`test:mobility` → **229 / 229 / 0**, `typecheck` clean. `frontend-web`: `vitest run pool` → **2 files /
33 pass**, `contract:check` → **46 contract files, 2377 documented operations**, `tsc --noEmit` clean.
`frontend-admin`: `vitest run pooling` → **4 files / 53 pass**, `tsc --noEmit` clean.

Then the two things only this pass did. **The new SQL was executed rather than read.** An isolated
Homebrew cluster — its own data directory, port 55432, its own socket directory, nothing to do with
the shared `supabase_db_spotlight` — was brought up against a hand-written mirror schema that carries
the real CHECK lists, and the console's six predicates ran over eight seeded pools. They returned the
shape rank 5 describes and no other: pool 1 `POOL_JOINER_WITHOUT_ESCROW` critical 380000 kobo, pool 7
both `HOLD_WITHOUT_CAPTURE` and `STRANDED_ESCROW`, pool 5 `POOL_TRIP_NOT_RIDDEN`, with the registry
rows reporting `pooling-escrow-gap` Volume 5, `pooling-escrow-gap` Needs attention 1, `pooling-dead-ride`
Needs attention 1, and the operator detail naming the pool and the missing reference. The runbook's new
§4.3 query was run the same way, both directions: **1 row** for the seeded approved-unpaid joiner with
no escrow, **0 rows** once that settlement row was inserted — so the documented query discriminates
instead of firing on everything. The cluster is stopped, and the locale fix it needed
(`LC_ALL`/`LANG` set to a valid value before `pg_ctl start`, or the postmaster dies with "became
multithreaded during startup") is the kind of thing worth writing down.

**And the jsdom lane was unblocked with a two-line preload instead of a toolchain upgrade**, which is
what filed rank 38. `VoidPoolDialog.test.tsx` went from "cannot run here" to a failure it had always
carried — `18d29b94b` anchors its one ambiguous query and the lane is now 2 files / **18 pass** — and
the same shim made the *whole* admin and web packages runnable for the first time: **118 admin files /
1223 tests (4 files, 7 tests red)** and **352 web files / 3795 tests (3 files, 4 tests red)**. Pass twenty
re-ran both on the installed v22.24.0 runtime with no preload and 4 of those 11 disappeared — three were
`Test timed out in 5000ms` on a loaded worker and one was an undefined-property TypeError — leaving
**6 admin + 1 web**. None of the 11 red assertions is pooling's, none of the 7 survivors is either, and
each sits in a module this branch never opens; the two with an
identifiable author are `e85b3b258` (trading's `Register` gained a `ctx context.Context` parameter and
the route-sync test's parser has been unable to read it since) and `51ae53508` (a 403 deliberately
became `forbidden` while the test still expects `unauthorized`). The tree carried only this document
and the runbook as dirt while the JS half ran, and the head the numbers belong to is `18d29b94b`.

**Pass fifteen read the client, not the server**, and that is where rank 39 came from. Every earlier pass
asked what `backend/internal/transport` does with `Idempotency-Key`; this one asked what the shipped app
*puts in the header*, and the answer is a new random value on every call — `mobilityFormatters.ts:51-53`
is `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, called inline at nine sites in
`pooling.api.ts` (`:153`, `:165`, `:175`, `:270`, `:302`, `:318`, `:332`, `:347`, `:398`), with no
transport-level replay behind it (`src/api/client.ts` sets a 60 s timeout at `:27` and two interceptors
at `:31` and `:59`, neither of which re-sends a failed POST). The consequence is worth stating flatly:
the replay guards this branch was praised for — consent at `pooling_service.go:1805-1812`, join at
`:2525-2540` — are correct code that the product never exercises, and what actually protects a rider
from double-submitting is `PrimaryButton.tsx:26` disabling the button while a mutation is pending, plus
the pool's own state machine. UI disabling is not a distributed guarantee: the 60-second timeout is
exactly the case where the first request committed and the user is told it failed. Recording that
instead of "the app sends idempotency keys" is the difference between a rail that reads as safe and one
that is; the row is filed OPEN with the fix sketched and its hazard named, and it is the reason rank 21's
row now points at it.

**The same pass closed one console gap that no rank had ever filed.** `POOL_EXCEPTION_ROWS` had carried a `why`
sentence for all six kinds since the copy map was written, and its own header comment admitted nothing rendered
it — "a badge title is its natural home. That is a UI follow-up." A badge title was never the right home: an
operator staring at *Seat with no escrow* on a ride that already ran needs the next action, and the sentence
holding it (`Void the pool to return the holds`) was one field away and unread. `4333f443f` renders it under
each badge through `exceptionWhy`, empty for a kind the console has never seen instead of the word
"undefined", and extends the drift guard so the two kinds that exist because the server *refuses* to move money
must keep the word "void" in their copy — which is the difference between a queue an operator can work and a
queue they learn to skip. Verified as far as this machine can: 7/7 on the drift file, `tsc --noEmit` exit 0,
pools lane 2 files / 18 green under the documented preload. Not verified: it has not been seen in a browser,
because that page sits behind the admin proxy and needs a real operator session — rank 27's deployed-plane walk
covers it.

**Pass sixteen annotated the enum nobody writes** rather than restating it for a sixth time. `Pool.closeReason` now carries the writer census as a field description in the contract and `poolingAdmin.ts:21` says the same thing where the console imports the union, so whoever reads `DRIVER_REPLACED` learns at the point of use that nothing writes it and that the admin overview arm counting it can only fire on a hand-seeded row. Both edits are line-neutral by design: a `description:` block under `PoolCloseReason` at `contracts/transport.openapi.yaml:334` would push every contract citation below it (`:343`, `:353`, `:369-370`, `:378`, `:409`, `:423-424`, `:529`, `:556`, `:3463`, `:3504-3511`) across five documents, which is the same trap that kept rank 39 from being wired in place. The mobile union is deliberately untouched for that reason — a comment there moves `types/pooling.ts:216` and `:369`, both cited above. `contract:check` is green (46 contract files, 2377 documented operations) and both files show zero line delta. The rank itself stays OPEN: an enum value with no writer is a decision, not a comment. Either a pooled ride's driver can be replaced, which means a state transition with a money question attached, or `DRIVER_REPLACED` comes out of the CHECK, which is a migration.

Then the whole gate set was re-measured rather than inherited. `/tmp/ride/gates.sh` recorded
`head=d405cd4ba tree_dirty=0` and walked it: `go build ./...`, `go vet ./internal/app/... ./internal/transport/...
./internal/handlers/...` and `gofmt -l` clean, full `go test ./internal/transport/... ./internal/handlers/...
./internal/app/... -count=1` ok (`transport` 4.1 s, `paystackcheckout` 6.5 s, `pooling` 8.3 s, `handlers` 16.7 s,
`app` 6.4 s), `-run 'Pool|Pin'` over transport+handlers **46 top-level PASS / 0 fail** with the same 43 top-level and
37 subtest SKIP (live-DB suites, reported as not run), the `./internal/transport/...` shape **45 / 29 subtests**,
mobile `test:mobility` **229 pass / 0 fail** with typecheck exit 0, web `vitest run pool` **2 files / 33 pass**,
`contract:check` **46 files / 2377 operations**, web tsc exit 0, and `vitest run pooling` in
`frontend-admin` **4 files / 53 pass** with admin tsc exit 0. One row is worth the
sentence it costs: the script's admin lane exited 1 with `Failed to start forks worker` reading `'bind'` of
undefined, because I wrote `gates.sh` before finding the preload and never gave those two steps the
`--require /tmp/ride/zstd-shim.cjs` the jsdom file needs on Node v22.14.0 — the undici 8.12.3 zstd destructure,
rank 38's environment problem, appearing as a false red in my own harness. That is fixed in the script now, and
with the preload on the head that carries this commit the three relevant admin files are **drift 7, gate 8,
VoidPoolDialog 10 = 25 passed, exit 0**. The run's admin steps happened to execute after `4891b276a` was
committed, so those are the new head's numbers; the Go, mobile and web rows belong to `d405cd4ba`, which is the
head the script recorded, and `4891b276a` changes one contract field description and one comment.

**Pass seventeen fixed the two lines that rank 22 had been carrying for eleven passes.** A swapped pair of field
descriptions looks cosmetic until you read what it teaches: the contract said `commissionKobo` was "reserved for
cash-funded participants, captured at completion" and `reservedKobo` was "currently held on the driver wallet". Neither
is what the columns are — `reserved_kobo` is a *record* the delta rule keeps (`required = max(0, revised commission -
reserved_kobo)`, migration `:71-73`) and the wallet hold lives in the journal — and the two sentences describe the
opposite fields, so anyone coding from the contract would treat a bookkeeping column as a balance and a commission
figure as a pledge. The console already had it right, which is the part worth saying out loud: `poolingAdmin.ts:105-116`
and `pools/[id]/page.tsx:338-356` state "record, not a balance" and label the platform's cut "the LOCKED COMMISSION",
so the audit's own finding was that the *spec* was wrong and the *product* was right. `:512` also named a wire field
nothing produces; it now names `quote.commissionKobo`. Three edits in the contract, one in the console comment, every
one in place on its own line — `wc -l` is 3534 before and after, so the ten contract citations below `:424` in
five documents did not move, and `poolingAdmin.ts` stayed at 741. The stale anchor `sql:91-93` became `:99-101`, which
is where `trip_pools_net_ck` actually is.

**Pass eighteen asked a question the row had implied but never answered: could the console have done better than
reading prose?** It could not. `poolFailureKind` looks like a shortcut — `m.includes('settled')`, a regex for
`this pool is X` — until you follow what the server actually sends. `pooling.Error` carries a `Rule` and prints it in
`Error()` (`errors.go:129-134`), but `Body()` (`:139-143`) serialises only `{error, code, currentVersion}`, and the
three admin void refusals (`admin_pooling.go:949-954`) are built by `NewError` (`:171`), whose `Rule` is empty by
construction. So settled / already-voided / in-trip share one code, one status, one body shape, and differ only in
sentence. The console's prose branch is the *only* signal available, which changes what rank 24 asks for: not "stop
matching strings" but "put the state on the wire" — one optional `PoolingError` field, and then both clients get a
branch instead of a regex. Filed as an owner decision rather than implemented, because that field is shared by every
pooling endpoint and this machine has no server running this code to prove it against.

**Pass nineteen left the pooling files to test whether this branch's own standard — a citation must land on the code
it names — holds elsewhere in `docs/`. It did not.** `docs/e2e/results/failure.md` was still publishing three findings
as open, two of them P2/P3 items that would send the next engineer to fix working code: `FR-2` ("`/readyz` does not
probe Redis") and `FR-3` ("notification enqueue failures are swallowed, no metric, no WARN log") are both closed —
`health.WithRedis` is wired at `router.go:514-518`, `writeReady` emits `components:{db,redis}` at
`admin_overview.go:906-918`, and `notifications.Service.Send` logs, meters and joins errors at
`notifications/service.go:124-138`. The cause is legible once you read the history: `c9d5f5281` added that report *and*
its fixes in one commit (`--stat` shows `docs/e2e/results/failure.md | 183 +` beside `admin_overview.go | 134`,
`auth_service.go | 71`, `notifications/service.go | 37`, `health_ready_test.go | 143`), so the run log described a
binary that had already been repaired when it was committed. `FR-1` is closed the same way, by the `ErrAuthUnavailable`
split at `auth_service.go:507-513` and `:538-546`, with the no-strike contract pinned four times in
`login_upstream_test.go` and the strike-preserving half pinned at `:161`. Verified by execution, not inference:
`go test ./internal/handlers/ -run TestReady -v` → **13 pass, 0 fail**. Anchor drift was measured too — `Ready` moved
from `:364` to `:804-868`, `probeDB` to `:871-876`, the Redis-is-optional comment from `router.go:482` to `:82`, and
route registration from `router.go:441-442` to `:502-503`; some of that predates this branch (`pool.Ping` was already at
`:797` on `origin/main`, `:875` here because the pooling queues grew the file). The report's *observations* were left
verbatim — it is a fault-injection log from 2026-10-03 and rewriting it would destroy the evidence — and only the status
and the pointers were corrected. Same treatment for `docs/audit/agent5-notes.md:11`, edited inside its own table row so
the file stayed at 91 lines. No pooling rank changed; nothing in the money path moved.

**Pass twenty re-measured rank 38 rather than inheriting it, and found the runtime E59 installed was still on this
machine**: `~/.local/nodejs/v22.24.0` answers v22.24.0 with `process.versions.zstd` 1.6.0 and
`zlib.createZstdDecompress` a function, which is the condition undici 8.12.3 needs at require time. With that runtime on
PATH and no preload, the two front ends report **admin 3 failed files / 6 failed tests out of 118 and 1223** and
**web 1 failed file / 1 failed test out of 352 and 3795**. Rank 38 had counted 11. Four of those were my harness, not
the rail: `submission-window-editor.test.tsx`, `beat-download-origin.spec.ts` and two `bank.spec.ts` cases were three
`Test timed out in 5000ms` and one `TypeError: Cannot read properties of undefined` on a loaded worker, and each is
green or absent when the same file runs alone (6/6 in 1915ms against 13442ms). The single surviving web red is a
different species of problem — `contest-routes.spec.ts:177` asserts `isLive` for a fixture whose `end_date` is
`2026-12-24T23:59:59.999Z`, and `route.ts:70` derives it as `Date.parse(endsAt) > now`, so the test was true when it was
written and is false forever after; the arithmetic was checked on the same clock (`Date.parse(...) > Date.now()` →
false, 50,077,989ms past). That is worth saying out loud because rank 38's open question was "who owns the 11 reds",
and the answer narrowed to *six admin assertions owned by trading and analytics, plus one web assertion that a future
date will keep re-breaking unless it freezes its clock*. The branch's own suites were checked for the same defect and
are clean: `poolingAdmin.test.ts:117` and `poolingPrivacy.test.ts:38` hold date literals as data, never as a bound.
No file in `frontend-admin/` or `frontend-web/` was edited — the vitest default 5s timeout and the calendar fixture are
other modules' calls to make, and rank 38's status stays OPEN with its evidence cell now carrying both measurements.

**Pass twenty-two closed the contradiction pass twenty-one created.** Writing `IN_TRIP` for real (rank 13, `1d50966b6`) made a pair of rules reachable that had never had to agree: the void refused every riding pool while the exception queue told an operator to void exactly that pool and had nowhere else to send the holds. The fix is one predicate shared with settlement instead of a second phase list, a per-caller CAS mandate so only the admin rail can acquire the riding state, and three refusal sentences where there was one — then the three client faces that had been leaning on the deleted line: a rider button the server can only refuse, a console classifier keyed on prose that no longer existed, and a public invitation page offering a seat on a ride that had left. Rank 40 is filed HALF FIXED because the honest answer to a *finished* ride whose joiner holds no escrow is not a void: it is the collect rail WP-C was meant to ship, and until then both surfaces say so rather than implying an exit. Verified offline: `go build`/`go vet`/`go test` in backend, `npm run test:mobility` 236/236, the console pooling lane 88/88 over 8 files, `frontend-web` `tests/unit` 3802 passed with 3 inherited reds. No database, network or deployed service was touched.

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

The dead-ride guard (`32216f915` with `ff6235467`) was proved the same way, three faults injected
one at a time on the committed tree and reverted between runs: **delete the `pooling-dead-ride`
row from `overviewSpecs`** → `TestLiveDB_OverviewPoolingRowsAreRegistered` and
`TestLiveDB_OverviewPoolingDeadRideQueue` both go red *offline* (worth knowing about these two:
they assert registration before they ask for a database, so a queue can be caught missing without
`TEST_DATABASE_URL`) and the console drift guard fails twice, on the "at least six registry keys"
volume check and on the key-equality list; **delete only its ledger line** from
`docs/ops/admin-needs-attention-standard.md` → `TestOverviewSpecs_AreLedgedInTheStandardDoc` fails;
**flip the console's own severity** for `POOL_TRIP_NOT_RIDDEN` from critical to warn → the drift
guard fails with `expected [ 'critical' ] to include 'warn'`, because the vector is pinned rather
than recomputed. Three injected, three caught, tree verified clean afterwards.

Rank 45's guards (`0485d9249`, hardened by `d713407b6`) were proved with ten faults injected one at a time
into the committed tree and restored byte for byte between runs — `python3 -I /tmp/ride/mutate.py` printed
`mutations caught: 10   uncaught: 0   restore failures: 0`. The faults: the server skip disabled by
`if false &&`, the skip inverted to `if !`, detection asked against the roster instead of the caller, the
`OPEN` predicate deleted from `poolNearbySQL`, `OPEN` kept but moved below the `ORDER BY`, a fifth `$n` bind
added, the offline mock's filter un-skipped, the seat screen's host branch short-circuited, the client
predicate asked without comparing trip ids, and two pool states given the same host sentence. The battery's
**first run came back green on the short-circuit**: `TestDiscoverySkipsTheHostOwnRideInCode` located
`callerHostsPool(members, callerID)` anywhere in the body and then looked for a `continue` after it, so a
guard with a dead condition still read as guarded. `d713407b6` requires the call to stand alone as the
condition, which reddens both that fault and the inverted one — the hole was in this pass's own test, and it
is filed as rank 47 rather than quietly patched.

## Coverage honesty — what is not proven



- Rank 40's whole chain is offline-verified, and the sentence matters more than usual here because the fix *moves money*. `poolVoidGate` is a pure function over two strings, so its 13 cases prove the decision and nothing else; they do not prove that `WHERE id=$1 AND state = ANY($4::text[])` satisfies the real CHECK constraints, and `pool_void_gate_test.go` never opens a connection. No new client sentence has been read by a person on a deployed plane either, because staging still runs `origin/main`.

- The pooling void dialog ships as two files, and only one of them ran on this machine until pass fourteen found the exact reason the other would not boot. `app/admin/transport/pools/VoidPoolDialog.gate.test.ts` — 8 tests, node environment, asserts the copy and the state transitions — **passes 8/8 here**. `VoidPoolDialog.test.tsx`, the jsdom render test, never starts: vitest reports `Failed to start forks worker`, caused by `TypeError: Cannot read properties of undefined (reading 'bind')` at `undici/lib/interceptor/decompress.js:78` — undici 8.12.3 needs Node ≥ 22.15 and v22.14.0 is installed. So the DOM-level assertions are **unverified, not passing**, and a report that quotes "VoidPoolDialog: 8 passed" without saying which file it means is misleading; that is exactly the mistake this bullet used to make in the other direction by naming only the .tsx. A control file the pooling work never touched fails identically — and the whole-suite log says how far that reaches, which corrected a claim this bullet used to make. It had said "every `.test.tsx` in the package (78 files)"; the 78 paths in that log are **49 `.test.tsx` plus 29 `.test.ts`**, so the extension is not the rule. The rule is the vitest *environment*: `vitest.config.ts` defaults to `environment: 'jsdom'`, and of the 38 files carrying `// @vitest-environment node` (grep for the annotation, then `comm` against the failure list) **none** is among the 78 — including the only four `.test.tsx` files that did run. Every file that boots jsdom fails here, every file pinned to node runs, which is why all four suites in the `pooling` filter and `VoidPoolDialog.gate.test.ts` are green while `VoidPoolDialog.test.tsx` is not. It is neither pool pressure nor a worker count: `npx vitest run src/lib/csv.test.ts` alone reproduces the identical `reading 'bind'` failure. Note where that undici comes from: `frontend-admin/node_modules` on this branch is a symlink to `../admin-stale-tests/frontend-admin/node_modules`, whose realpath is the sibling worktree `.worktrees/trading-reconcile/frontend-admin/node_modules` — so a dependency *that* worktree chose is what gates this one, and `node_modules/undici/package.json` there reads 8.12.3 against `node -v` = v22.14.0. All of that is measured here, not inferred, and none of it is this branch: it is treated as an environment limit rather than a defect — but "limit" is only honest while it holds, and pass fourteen broke it with a two-line preload instead of a toolchain upgrade. The name it needs is right there in the line it crashes on: `decompress.js:78` is `zstd: createZstdDecompress.bind(null, { … })`, and `node -e "typeof require('zlib').createZstdDecompress"` on v22.14.0 answers `undefined` (zlib gained zstd in 22.15). So a `--require` shim that defines that one export as a function which throws only if *called* lets the worker start, and no test in this repo decodes a zstd body. With `NODE_OPTIONS=--require=/tmp/ride/zstd-shim.cjs` the file ran for the first time ever: **10 tests, 9 passed, 1 failed**. The failure was in the test, not the product, and it was this branch's own (`23e594448`): the already-CANCELLED case asserts `findByText(/This pool was already voided/i)` while the panel deliberately repeats the server's sentence one line lower as evidence (`The service answered: this pool was already voided [POOL_STATE_CONFLICT]`), so two nodes matched and `findByText` threw. Anchoring the query to `/^This pool was already voided$/i` keeps the assertion's actual meaning — the *headline* is there, not merely the echo — and the file is now **10/10**, with the lane at 2 files / 18 tests. That is the argument for shimming rather than reporting the lane as blocked: a suite nobody can run does not fail loudly, it fails by looking like the four green lines above it.
- **The driver screens' third-state claim about `eligibility` is the one citation this file's seventh
  pass refused to repair with a coordinate.** `mobile-app/reactnative/src/features/mobility/types/pooling.ts:216-217`
  and `src/features/mobility/utils/poolingWire.ts:482-483` both state that a nil eligibility check
  "serialises as an absent `eligibility`" at `pool_handler.go:457`. Read the two handlers at HEAD:
  `DriverAcceptSharing` (`pool_handler.go:457`, response built at `:475`) and `DriverPoolDetail`
  (`:504`, response at `:510`) each write `gin.H{… "eligibility": …}` unconditionally, so the key is
  present on the wire and a nil check arrives as JSON `null`. `poolEligibilityCopy` takes
  `PoolEligibility | null | undefined` and branches on `if (!el)` (`poolingWire.ts:487-499`), so no
  screen is wrong today — but the comment teaches the next reader to test `'eligibility' in body`, which
  *would* be wrong. The fix is a wording change plus a
  decision about whether a nil check should be omitted from the payload at all, and that is an owner
  call about the contract's shape, not a line number. Filed open, with `contracts/transport.openapi.yaml`
  left as the arbiter of what the field is allowed to be.
- GitHub Actions on this account is billing-locked — the run this branch's push fired reports `verify: steps=0` — so no gate above was executed by CI, and none will be until the lock is lifted. Pass twenty-nine sized that sentence and found it understated: it is every open PR (rank 53), not this branch, and it reaches the release train as well, which has not scheduled a job since 2026-12-22T20:29:26Z.
- There is no Go test exercising `poolExceptionRowsSQL` severities; only the admin vitest drift guard pins them, so a Go-side severity change surfaces in the admin gate rather than in `go test`.
- **A bullet this file used to carry is now false, and correcting it is the honest part of the
  fix.** It claimed "nothing in the suite has ever cancelled a ride that had a pool: no
  `pool*_test.go` file contains the string `cancelled` in any spelling, and `CancelRide` appears
  in exactly one test file". As of `32216f915` that is wrong twice over: `cancelled` appears in
  `pool_close_live_db_test.go` (8 lines), `pool_settlement_test.go` (3) and
  `pool_overview_live_db_test.go` (13), and `CancelRide` is now discussed in
  `pool_settlement_test.go:677` as well as `paystackfunded_live_db_test.go`. What survives of the
  claim is the part that actually mattered, stated precisely: the coverage is of the *state* a
  cancelled ride leaves behind, seeded by direct `UPDATE trips SET phase=…`, not of the
  `CancelRide` transaction itself. `TestPoolTripIsDeadCoversEveryPhase` runs offline and walks
  every phase in `fsm.Table`, so the refusal predicate cannot silently miss a future phase; the
  queue's behaviour (`TestLiveDB_OverviewPoolingDeadRideQueue`) and the close edges
  (`pool_close_live_db_test.go`, four cases) both need `TEST_DATABASE_URL` and therefore
  **skipped on this machine — reported as not executed, never as passing**. Nobody has yet
  cancelled a ride through its own handler with a pool attached.
- **A fourth way to test SQL without a database, and its exact limits.** The pooling queue tests are live-DB cases and skip here, so at `1ca87af2b` the six exception predicates were run against a throwaway Postgres 16.13 cluster (`/usr/local/bin/initdb` into `/tmp/pgcheck/data`, port 55432, its own socket directory) rather than left unparsed — deliberately *not* the shared local `supabase_db_spotlight`, which this branch is not permitted to migrate against. `schema.sql` there is a hand-written mirror: four tables, the `state`/`role`/`decision` CHECK lists copied from `supabase/migrations/20273000000000_transport_trip_pooling.sql`, `settlements.reference` non-unique with `idx_settlements_reference` copied from `20260616220000_fx_conversions.sql:54`, and nothing else. Eight pools were seeded and the extracted statements executed: the new kind fired once, on the wallet · CONFIRMED · APPROVED · unpaid seed only; cash, escrow-present, PENDING, paid and withdrawn seeds produced nothing; the cancelled seed produced `POOL_TRIP_NOT_RIDDEN` and the SETTLED seed the two closed-pool kinds — neither producing this one, which is the disjointness claim tested instead of asserted. What this method *can* prove: a statement parses, runs, and classifies the shapes the predicates claim to separate. What it cannot: anything about a table this mirror does not have, about the Go that builds the query, about `settlePool` refusing in a transaction, or about the CHECKs it does not mirror — so it replaces neither `TestLiveDB_OverviewPoolingEscrowGapQueue` nor rank 5's skipped completion cases, and those stay reported as not executed. The cluster is stopped and its data directory is scratch; nothing outside `/tmp/pgcheck` was touched.
- **Superseded for the backend legs at pass twenty-six.** Until then the end-to-end authenticated walk had never been performed on a deployed plane, because none carried this code. It has now, short of two legs: request → consent → share → accept-sharing → invite → join → decide → withdraw → handover PIN → close, with the money edges read out of `ledger_entries`, ran against `2b882a644` on staging (walk-26/27/28b/28c). The trip-completion settle and the admin void did not — no operator session was minted — and no phone rendered any of it.
- One auditor claimed a pool capture writes `paid_at`. **NOT VERIFIED as stated, and the wording is wrong rather than the instinct.** `captureCommission` (`pool_commission_hold.go:201`, called at `pool_settlement.go:806-809`) writes a ledger journal pair, not a participant column; `paid_at` is set by two receipt UPDATEs — `poolReceiptSQL` (`:131`) and `poolCashReceiptSQL` (`:137`), reached from `recordPoolReceipt` (`:402`) and `recordPoolCashReceipt` (`:414`). The audit file was not re-opened for its locator, so it is neither carried above nor filed as disproved.
- The Go pooling coverage numbers, **re-measured on `3ebc0b819`** with no `TEST_DATABASE_URL` (so every live-DB suite skips) and re-run with `-count=1` on `3ebc0b819`, then again on the pushed head `fdfc213fc` after two more live-DB tests were added: `-run Pool` over `./internal/transport/ ./internal/handlers/` → **37 top-level PASS, 23 → 24 top-level SKIP, 0 FAIL**; `-run 'Pool|Pin'` over the same two packages → **39 top-level PASS, 40 → 42 top-level SKIP, plus the same 37 subtest SKIPs inside `TestPinTablesPostgRESTLockdown_Integration`, 0 FAIL** — and both packages still report `ok`. Read that as: 42 of 81 top-level pooling/PIN tests, and all 37 subtests of the PostgREST lockdown table, never executed here. They need a database this machine is not permitted to migrate against (the shared local `supabase_db_spotlight`), which is the same reason rank 4's wallet-half is reasoned from the key shapes rather than walked. The figures this bullet carried before (`-run Pool` 31/12, `-run 'Pool|Pin'` 33/29) were measured before the close, dead-ride and PIN-disclosure tests landed, so a count that moves with the branch is recorded as a count of a commit, not of the module.
- Numbers from the consolidated index that this pass **did not adopt**, so nobody re-imports them from `/tmp`: "20 of the 94 pooling tests skip", "TestPinTablesPostgRESTLockdown_Integration contributes 45 of the offline skips" (measured: 37), "56/56 suites" (measured grouping: 53 admin vitest + 8 gate + 197 mobile + 33 web), and "no test has ever driven a pooling HTTP handler" (`pool_handler_test.go:232,257,287,302,329,346,352` call `r.ServeHTTP`; the accurate claim is that those handlers are exercised offline, never against a database).
- Scope of that reconciliation, stated plainly: the second pass re-checked the index's own flagged weaknesses and every claim this file quotes (its rows 15, 24, 26, 27, 28, 42, 91), and read the six defects and the one fix it added against source. It did **not** independently re-verify all 106 index rows, so the rows still marked OPEN carry the first pass's evidence, not this pass's.
- No design source was available to cross-check the new screens against: no Figma tool is connected in this session, so "matches the module's design intent" is unverified.

- Rank 45's *tests* are offline on both sides of the wire. `pool_discovery_test.go` reads `pooling_service.go` and calls
  `callerHostsPool`; it never runs `ListNearbyPools` against a Postgres, and `poolingReaderRole.test.ts` reads
  `seat/[tripId].tsx` rather than rendering it. So "an organiser is not offered her own ride" is proven at the
  layer the fix lives in, and — until pass twenty-six — nowhere a person has experienced it. The live half moved:
  on `2b882a644` the host's own nearby call answered `matches=0` and a stranger's answered one OPEN row, so the
  skip is measured on a deployed plane; no device has drawn either branch of the seat screen.

- **Pass twenty-eight's CORS row is behavioural, not config-read.** The finding is that four origins are refused
  by a live production gateway; what is *not* proven is the contents of `CORS_ALLOWED_ORIGINS` on that service,
  because nobody dumped staging's variables — the origin-list conclusion comes from the middleware-alive
  fingerprint plus the `NODE_ENV` branch. And after that pass the sentence "no browser has rendered any pooling
  screen" is stronger than a caveat: it is now known to be unachievable against staging without an owner config
  change, so every screen claim in this file remains source- or test-backed until someone builds the app.

- **Pass twenty-nine measured refusals, not the billing account.** What rank 53 proves is that jobs are not being
  scheduled — annotations, `steps=0`, and a census of 197 runs — and what it does *not* prove is why: nobody re-read
  the spend limits or the payment state this pass, on either the personal account or the organisation's, and the two
  are separate. So the row must not be read as "the owner has not paid": a "fixed" claim recorded at ~21:12Z on 12-22
  was contradicted 45 minutes later by runs that still refused. Onset is bounded, not pinned: the last job *started*
  was 19:46:53Z and the first refusal 20:29:26Z on 2026-12-22, and no run was scheduled in that 42-minute gap, so no
  measurement made from this side can narrow it further. Likewise the fifteen stale rollups describe their head SHAs at
  pre-lock time — main has moved since — so this pass deliberately records them as *history* rather than converting
  them into current pass or fail claims.

## Runbook to make the invite leg real on staging

1. **Done at pass twenty-six.** Deploy the backend from `fix/pooling-completion-rail` to staging — it carries the public resolve mount (`ride_pooling_routes.go:114`, added in `7c05ba2bd`). Staging answers `2b882a644` and that resolve returns 200 anonymously.
2. **Done at pass twenty-seven.** `WEB_APP_BASE_URL=https://frontend-web-staging-new.up.railway.app` is set on the staging backend service and proven inside the restarted container by the wiring line at `connect_routes.go:1029`. Invites minted from here on are expected to carry the staging origin — `poolInviteURL` reads the same `cfg.WebAppBaseURL` (`pooling_service.go:2073-2079`) — but that leg was not re-measured, because no invite has been minted since the restart and the four this pass minted before it are gone with their pools. Note the trap for the next reader: the job in `.github/workflows/staging-module-flags.yml:628` is *named* `set-web-base-url` and sets `NEXT_PUBLIC_WEB_APP_BASE_URL` on **frontend-admin** — running it does not set this backend variable, which is why the audit could honestly say no workflow sets it.
3. **Done at pass twenty-seven.** `frontend-web` was mutated to `2b882a64402d9524de7778ffe3b31f284534a7f6` (row `dfcead3e`, SUCCESS) and `/ride/pool/invite/<token>` answers 200 on `frontend-web-staging-new.up.railway.app`.
4. **Half done, and the seeded corpus no longer exists.** Server legs of the link (resolve anonymous 200, join 200, replay/revoked/used tokens 409/410) were measured four times over on pass twenty-six; pass twenty-seven deleted every one of those pools, trips, invites and participants, so repeating the walk means seeding again. Still not measured: opening the resulting link in the app on the `paymaxrn` scheme, because no device was driven.
5. **One of two halves moved.** `frontend-admin` now runs `2b882a644` (row `e51ab4c3`, SUCCESS, root `frontend-admin`) and its `/` answers 200, so the console is no longer on a four-day-old build. Still not done: **no operator session exists and none was minted**, so the void rail and the queue's `truncated` flag remain unmeasured — and the "seeded set" those two checks needed is now empty by design, which is its own useful observation but not the one this item asked for.
6. **Not done:** needs a built app. With the rider app against the staging backend, open the mobility hub with `EXPO_PUBLIC_POOLING_ENABLED` unset and then set: the "Share a ride" tile must be absent, not greyed, in the first case (`77dfd5e9d`). Pass twenty-eight records *why* a laptop cannot close this item — rank 51 (staging's gateway sends no CORS headers for any localhost origin, so a browser session is unobtainable) and rank 52 (the root auth gate redirects a mocked build before the feed renders) — which leaves a device build as the honest path.
7. **The read half is answered: 0 rows** (pass twenty-six) — and the whole pooling corpus sits on `requested` trips, so rank 4 has not occurred on this plane. What is not safe, and stays out of this runbook, is *cancelling* a QA ride with a live pool against the shared database: it is a write to a shared plane the owner has not authorised, and until the decision below is made it is also unclear which outcome is the correct one to observe. Rank 4's mechanism has still never been *observed*, only read, and this branch changes what observing it would mean: on `291f9798f` the harm is a `SETTLED` pool with paid receipts behind a cancelled trip; on this branch it is a pool that stays `CONFIRMED` and shows up in `pooling-dead-ride`, which is a read, not a write. The query that proves the deployed half is `SELECT q.state, t.phase, count(*) FILTER (WHERE m.paid_at IS NOT NULL) FROM trip_pools q JOIN trips t ON t.id=q.trip_id JOIN trip_pool_participants m ON m.pool_id=q.id WHERE t.phase='cancelled' GROUP BY 1,2`.
8. **Precondition met, one leg measured, the rest still needs a device and a decision.** `6ac285786` is an ancestor of the `2b882a644` staging now serves, and the second-device read of the code is measured server-side — on the trip rail, not `GET /mobility/pools/mine`, as pass twenty-six found. A wrong guess was thrown on purpose and answered 422 `PIN_MISMATCH` with `attempts_before_cooldown` counting 4 → 3 (walk-27 7c). Not reached: rendering `TripPinDisplay`, the cooldown answer, and the fifteenth guess that produces the 423 whose support promise rank 6 says nobody can keep — getting there means spending 15 attempts on a shared row, which is exactly the write this branch has not been given leave to make.

## Decisions this needs from the owner

- **Answered and executed at pass twenty-seven:** purge the staging QA fixtures. Four `pool-qa-*@spotlightng.test` accounts, all 12 pools, 13 trips, 23 participants, 23 invites and the pooling PIN-attempt rows are gone; the driver wallet with 24 posted legs is tombstoned rather than deleted because the ledger refuses to let go of its history, and no ledger row was added, changed or removed. Irreversible and not backed up. Other suites' `.test` residue was deliberately left alone.
- Whether the staging pooling flags stay enabled until #1306 and #1307 merge. They are on now, which is what makes the QA pools reachable.
- Whether the Node toolchain gets raised to ≥ 22.15 — or undici pinned below 8.12 — so the jsdom lanes run *without* a local workaround. Pass fourteen settled the question the bullet used to ask: the gate CAN be counted on this machine, and a `/tmp` preload that defines the one `zlib` export undici needs makes 118 admin files and 352 web files run. Pass twenty found the better answer already sitting on disk — E59's `~/.local/nodejs/v22.24.0`, verified this session (`zstd` 1.6.0), runs both packages natively with nothing preloaded, so the open choice is only whether the machine's `PATH` adopts it, because `/usr/local/bin/node` still answers v22.14.0. What that does not fix is CI, which is still billing-locked, nor anyone else's checkout: the shim lives outside the repo, so the next reader on v22.14.0 inherits the blockage. Rank 38 is the cost of having left it alone.
- Who owns the red assertions rank 38 uncovered, as narrowed by pass twenty's native re-run: **6 admin** — trading's route-sync parser (3, from `e85b3b258`), the stale 403 expectation in `adminApiClient.test.ts` (1, from `51ae53508`), analytics (2) — and **1 web**, `contest-routes.spec.ts`, which is not a defect but a fixture: it asserts `isLive` against a hardcoded `end_date` of `2026-12-24T23:59:59.999Z` (`contest-routes.spec.ts:177`) while `app/api/v1/contests/route.ts:70` reads the wall clock, so it goes red on its own schedule and needs `vi.setSystemTime` rather than an owner hunt. The other four of the original 11 were artifacts of the zstd preload, and are green alone. None is pooling's, none is a pooling merge blocker, and editing another module's tests without its author is a worse trespass than reporting them.
- Whether the `Idempotency-Key` should mean anything on this rail at all (rank 39, rank 21). Three
  exits, cheapest first: hold one key per logical intent in `usePooling` and rotate it on success and
  on `POOL_STATE_CONFLICT`/`POOL_STALE_VERSION`, which makes consent's and join's existing guards live
  and needs no schema, no contract change and no server edit; or drop the header from the operations
  that cannot honour it — invite-create included, because its response is a bearer secret shown once
  (`pooling_service.go:2149` mints a new token per call) so a replay *cannot* return the original;
  or store the key on `trip_pools`/`trip_pool_invites` and dedupe properly, which is a migration and
  turns a code-only PR into a schema change. None was taken here: the first changes retry semantics on
  the money rails and cannot be walked against a server this branch has not deployed, and the third is
  the owner's call on the shared database, not mine.
- What a cancelled ride with a live pool is *supposed* to do (rank 4). This no longer has the money
  emergency it had: `32216f915` stops the platform capturing commission and writing receipts for a
  trip nobody took, and the pool now sits visibly in `pooling-dead-ride` instead of silently
  settling. What is still an owner call is the shape of the remaining choice, and it is a product
  question rather than a bug: void the pool inside the cancel transaction the way an admin void
  does — releasing the hold and refunding each seat automatically — or leave a human to decide per
  case, which is what the current queue-based answer does. The second is defensible (a driver's
  no-show may still owe a commuter a ride) and is what is shipped; the first is what
  `cancelPoolTx` already makes cheap.
- Whether a seat gets a boarding marker (rank 13's remainder). `trip_pool_participants` records `decided_at`, `joined_at`, `left_at` and `paid_at`, never a `boarded_at`, so the app cannot tell the commuter whose handover was verified from the one still at the kerb, and the copy in `ab715fc24` is worded to be true for both rather than precise about either. The fix is a column plus setting it in `VerifyParticipantPin`, which is an eighth `20273*` version that has to be booked against the shared staging project before it is written — un-booked migrations are this module's historic staging-500 failure mode (E62), so it is left as a decision rather than slipped into a copy fix.
- Whether a *finished* ride's unsettled pool may ever be voided (rank 40's remainder). The void now opens for `cancelled` and `no_show`, where settlement has already proved the money will not move, and refuses for `completed`, because voiding there takes back a commission the ride earned while the reconciler is seconds from capturing it. That leaves one shape with no exit at all: IN_TRIP on a completed trip whose joiner was approved without escrow (`pool_settlement.go:846`). Either WP-C ships the collect rail, or an operator is allowed to forgive the commission knowingly — money policy, not a bug fix — so the refusal says which of the two is missing on both surfaces and the row stays open.
- Whether a pooled handover lock is support's to lift (rank 6). The cheap fix is adding `trip_participant`/`handover` to `pinEntityTypes`/`pinPurposes` and a console button; the alternative is a pooling-specific release rail with its own audit verb. Either way it needs a decision before a real commuter's fifteenth wrong PIN, because today the app tells the driver to contact support and support has nothing to call. Rank 7 removing the ordinary cause of wrong guesses makes this rarer, not unnecessary: the commuter who loses their code still has nowhere to go.
- Whether a rolled-back instance keeps the admin void rail (rank 14). The automated half is already
  fixed here: `SetPoolSweepCadence` moved above the flag return, so expiry and stranded settlement
  still run with `FEATURE_RIDE_POOLING_ENABLED` off, and a wiring test pins it offline. The open half
  is whether an operator should still be able to *see and void* pools while the module is dark. The
  two readings in the tree disagree with each other — the mount test calls a live money path behind an
  off flag an audited-surface breach, `VoidPool`'s own comment calls an unreachable pre-rollout pool an
  operator trap — and the difference decides what on-call can do during an incident, which is a runbook
  question, not a diff. If the answer is "keep the admin trio up", the change is three `adminTr` lines
  moved above the return plus inverting the flag-off expectations for those three paths in
  `TestRidePoolingRoutesMount`; nothing in the admin service consults the flag, so no other code moves.
- Whether the compensation marker gets its own queue (rank 30). The design spec already promises
  one. It is not a cleanup, and the reason is not that the queue could never drain — a successful
  release does write a clearing row (`pool.commission_released`) into the same table. It is that the
  two candidate predicates each cost something the branch has not been authorised to spend: the
  marker-keyed one is cheap but inherits the `admin_id UUID NOT NULL` hole, so it is blind to the
  no-actor case that motivated it; the ledger-truth one is complete but needs a prefix-scan index
  (`text_pattern_ops` on `ledger_entries.idempotency_key`, or a per-pool hold column) before it can
  live in a list filter the console polls — which is a migration, and a migration against a shared
  database is an owner decision, not a fix.
- Whether a closed pool's seat count gets clamped, projected, or the CHECK relaxed (rank 31). The
  tally above counts 31 as half-a-decision and says it is named here; it was not named here until this
  line, which is the kind of error a self-checking document has to correct rather than explain. Three
  exits, none free: `GREATEST(1, seats_taken - n)` in `cancelPoolTx`'s UPDATE matches the three sites
  that already clamp (`pooling_service.go:3305`, `:3482`, `:3689`) and keeps the constraint, but a
  dead pool then claims one seat is taken when its roster says nobody is; projecting the count from
  live participant rows in the view is true and leaves `seats_taken` doing only its admission-CAS job,
  but changes what a client reads on every pool response; and `trip_pools_seats_taken_ck` forbidding 0
  (`20273000000000_transport_trip_pooling.sql:59`) is the reason the first two exist at all, so
  dropping or narrowing it for closed pools is a migration against the shared database — the same
  class of authorisation rank 30's index needs, and not mine to take.
- **Should a pooling error name the state it refused on?** (rank 24's remaining console half.) The admin
  screen parses `"this pool is %s and cannot be voided"` with a regex because nothing else arrives: the serialiser
  drops `Rule` (`pooling/errors.go:139-143`) and the constructor the void uses never sets it (`:171`). The fix is one
  optional field — `state`, or `rule`, on `PoolingError`, filled where the server already knows it — which makes
  `poolFailureKind` a code branch instead of prose matching on both front ends. It is not taken here on purpose: it
  changes the error shape every pooling endpoint and both clients share, and no server this machine can reach runs
  this code, so the change would ship unproven. Filed with its shape drawn so the decision is one line.
- Whether the wallet rail should stay open until WP-C ships (rank 5, made visible by rank 37). Today a
  commuter can join a wallet-rail pool, be approved, ride, and leave a pool that cannot be completed —
  the money was never reserved, and after `1ca87af2b` the console lists it as `pooling-escrow-gap`
  instead of hiding it. `POOL_PAYMENT_METHOD_UNSUPPORTED` already exists and already answers 400 on
  this branch, so the alternative is one eligibility check at join and at decide: pooling accepts cash
  and refuses to pretend about wallet until per-seat escrow exists. That is honest, it is cheap, and it
  is also a product scope decision — it means the feature is half-available on the default booking rail
  (`trips.payment_method` is `NOT NULL DEFAULT 'wallet'`) — which is why it is a question and not a
  commit. What is *not* defensible is the current middle: let the seat be approved, take the ride, and
  put the failure in a queue for a human to void.
- Whether hosting should be a fact the server states rather than one each client derives (rank 45's chosen
  shape). The fix as shipped keeps `me.joined` meaning the roster match it has always meant, drops a host's own
  pool from `nearby` server-side, and lets each client answer "is this *my* ride" from data it already holds —
  `mine.role` on the pool read, and this trip id against `GET /mobility/pools/mine`. That is deliberately
  redundant: a deep link, a push, or a cached feed reproduces the dead end if only one side is fixed, and neither
  side has to wait for the other to deploy. The alternative is one authoritative boolean on the projection
  (`hostedByCaller`), which is cheaper to read, impossible for a third-party client to get wrong, and a contract
  change on a rail whose shape both clients and the console already pin — so it is a question rather than a diff.
  It is also the version a *future* surface needs: any client that renders `nearby` without the app's seat cache
  has to invent this predicate a third time.
- Whether staging's gateway should reflect a localhost origin at all (rank 51). The mechanical answer is one
  variable on one service — add a dev-only origin to `CORS_ALLOWED_ORIGINS` on staging's `frontend-web`, redeploy,
  re-run the `OPTIONS` probe until it echoes the header, and remove the entry afterwards. The decision behind it is
  that a shared plane starts accepting a machine that is not in the fleet, and the audit does not take that on
  anyone's behalf. Two costs worth naming before it is answered: the variable's *name* is most of the failure risk,
  since the gateway wants `CORS_ALLOWED_ORIGINS` (`frontend-web/src/middleware.ts:41`) and the backend wants
  `CORS_ALLOW_ORIGINS` (`backend/internal/config/config.go:1058`), so an owner can set the wrong one and observe no
  change; and even with it set, a browser still needs a session (rank 52), so the outcome is a signable laptop, not
  a free screenshot. The no-infra-change path is a device build, which is also the only way to close runbook item 6.
- Whether the unlock is allowed to release by itself (rank 53). `/tmp/ride/auto-release.sh` (PID `75839` at 10:45Z
  today) has been polling since 12-22 on a 45-second loop, dispatching at most one read-only canary per 15 minutes when
  the account offers nothing to read; the first run whose jobs execute ≥1 step makes it exec
  `/tmp/ride/release-tip.sh`, which dispatches `release.yml` at main's tip with
  `skip_gates=true` — correct for a docs-only tip, refused by its own guard the moment the tip carries deployable files,
  and *still* a production-path release decided by a script rather than a person. Two owner calls sit here, and they are
  separate: leave the tripwire armed and treat the unlock as pre-authorised, or `kill 75839` and let the first train
  after billing is a deliberate act. Either way the release itself stays reserved: this audit fires nothing, and the
  evidence that the lock has lifted is `steps > 0` on a run this account owns, never a fresh run number and never a
  green Dependabot job.
