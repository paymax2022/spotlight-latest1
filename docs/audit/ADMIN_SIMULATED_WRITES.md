# Admin console — simulated writes

**Date:** 2026-08-19 · **Scope:** `frontend-admin/src/services/*.ts` · **Trigger:** the same defect found three times by accident (merchant onboarding `d9906930`, restaurant admin `fcfc72cb`, mobile merchant module `686a045b`).

## The shape

An admin service defaults to fixtures. Its **mutation** functions, in fixture mode, mutate an in-memory array (or nothing) and return a success value. The operator clicks Approve, sees success, and **nothing happens server-side**.

This is worse than a broken button. A broken button gets reported. A button that reports success trains people to trust it, and the divergence is discovered later — or never.

Concrete precedent, already fixed: the restaurant KYB console approved applications into an in-memory array while `payout.go` gates payouts on `kyb_status = 'approved'`. **709 outlets are currently trading and unpayable**, and a console reporting approvals it never performed is a plausible reason nobody noticed.

## Verified findings

Each read by hand, not pattern-matched.

### 1. `creatorsAdminService.decidePayout` — fabricated audit claim
```ts
return { id, status: 'approved', audit_id: aud(),
  message: `Creator ${id} payout approved. KYC gate (NL-10) passed. Recorded to immutable audit (NL-12).` };
```
Returns a message asserting a KYC gate passed and an immutable audit entry was written. **Neither happened.** It also simulates a `kyc_hold` branch, so the operator sees what looks like a working fail-closed control.
**Backend: not found for these paths.** Corrected later in this same file ("Found during step 2"): creators' admin
endpoints do exist, at `/creators/payouts/:payoutId/paid` and `/creators/content/:contentId/moderate` — different
semantics, so this is an integration pass, not a rename.

### 2. `escrowAdminService.decideEscrowFraud` — fabricated audit claim
```ts
return { id, status, audit_id: aud(),
  message: `Escrow fraud signal ${id}: ${action} applied. Recorded to immutable audit (NL-12).` };
```
Same fabricated "Recorded to immutable audit". Blocking or clearing an escrow fraud signal does nothing.
**Backend: not found** — re-checked 2026-12-20 and it holds: the only admin escrow decision route in the tree is
realtor's `POST /api/realtor/admin/escrow/:id/resolve`, a different module with different semantics, not this
control's missing endpoint.

### 3. `tradingAdminService.bypassKyc` — a KYC bypass that never happened
Enforces maker-checker rules client-side (written justification, second approver, TTL ≤ max), then in fixture mode returns a record with `status: 'BYPASSED'` and a computed expiry. The operator sees a bypass applied, with an expiry date, against a user who was never bypassed.

**Backend: EXISTS — this entry's "not found" was wrong** (corrected 2026-12-20, measured). `trading.Register`
mounts `POST /api/v1/admin/trading/kyc/:id/bypass` behind perm `trading.kyc.bypass.approve` in
`backend/internal/trading/handler.go` (checker perm; maker ≠ checker enforced in the service), and
`supabase/migrations/20261029000200_trading_kyc.sql` seeds both bypass slugs plus
`CONSTRAINT trading_kyc_bypass_two_person CHECK (maker_id <> checker_id)`. Two facts made the grep mislead:
the route was added 2026-07-29 (`3c0b9f3d1`) — *before* this audit's date — and the registration then lived
in `backend/internal/trading/routes.go`, which `25d45aed9` (2026-10-01) deleted in favour of `handler.go`, so
re-checking the audit's own citation today answers "no such file" and appears to confirm it.

Step 2 consequently made this control wrong in the *opposite* direction: a client-side "no backend" refusal on
a route that works, which disables a live compliance action and — worse — tells the operator nothing changed
while an expired bypass is still sitting in the register. Fixed on `fix/trading-*` (Progress step 5); the
refusal now applies to fixture mode only.

### 4. `referralAdminOpsService.approvePayout` — money mutation, no-op
```ts
if (USE_MOCK) { await delay(); return { ok: true }; }
// Money mutation: backend requires Idempotency-Key + audit event.
```
The comment states the requirements one line below the branch that skips all of them.

**Backend: EXISTS** — this entry's "not found" was wrong too. `internal/referral/finance/service.go` registers
`POST /payouts/:id/approve` and `POST /payouts/:id/reject` under `referral.payout.manage`. Pinned by
`referralEnvelopeUnwrap.test.ts`.

### 5. `investAdminService.runSettlement` — reports work it did not do
```ts
if (USE_MOCK) { await delay(); return 3; }
```
Returns `3`, rendered as "3 settlements processed".
**Backend: EXISTS** (`settlement/run`) — this one is a default away from working.

### 6. `cryptoAdminService.adminDecideWithdrawal` — approves crypto withdrawals
Mutates `MOCK_WITHDRAWALS` and returns the updated withdrawal. Approving sets `status: 'pending'`, i.e. "queued for payout".
**Backend: EXISTS** (`internal/crypto/admin_handler.go` → `POST /admin/crypto/withdrawals/:id/decision`) — also a default away from working.

## Candidate list (NOT verified)

A scan flagged **214 mutation functions across ~40 services** whose fixture branch returns without a network call. That number is an upper bound and **over-reports** — it caught read-only functions (`getCampaign`, `getAnalytics`) through imprecise function-body splitting. Treat it as a work list, not a finding count.

Money-touching services in that list, highest concern first:

| Service | Examples |
|---|---|
| `cryptoAdminService` | `adminDecideWithdrawal`, `adminDecideAddress` |
| `escrowAdminService` | `decideEscrowFraud` |
| `creatorsAdminService` | `decidePayout`, `decideCreatorFraud`, `updateFeeConfig` |
| `eventsAdminService` | `decideVendorPayout`, `resolveSettlementBreak` |
| `referralAdminOpsService` | `approvePayout`, `decideReview` |
| `investAdminService` | `runSettlement`, `createDividend`, `updateFees` |
| `fxAdminService` | `forceReverseTransaction`, `retryTransaction`, `rebalanceNow` |
| `healthLab/Pharmacy/VetAdminService` | `decidePayout` (each) |
| `staysAdminService` | `decideRefund`, `resolveBreak` |
| `insuranceAdminService` | `decideRefund`, `resolveBreak` |
| `commissionService` | `createConfig`, `updateConfig` |
| `marketplaceAdminService` | `approveListing`, `rejectListing` (27 total) |

## What NOT to do

**Do not flip the defaults in bulk.** Some verified findings have no backend reachable from the client, and for
those the fixture is load-bearing: flipping them live turns a silent no-op into a visible 404. That is better, but
it is a product decision (the console loses the control entirely), not a mechanical change.

This section used to say "four of six verified findings have no backend at all". That count is retracted rather
than re-measured: three of the four have since turned out to have real endpoints (§3 KYC bypass, §4 referral
payout approval, §1 creators at different paths), so only §2 escrow is confirmed backendless here. **Treat every
"Backend: not found" in this file as a claim to re-verify against the route registrations, not as a fact** — see
Confidence.

## Progress

- **Step 1 done** (`e4bbe2a5`) — 11 fabricated claims removed (the audit said 2), fake `audit_id` made self-evident.
- **Step 2 done** — the four backendless mutations now refuse instead of returning success, pinned by tests. (Three of those four turned out not to be backendless; see §3, §4 and Confidence. The refusals were correct for the moment — a live 404 is not a working control — but a refusal on a route that answers is its own bug, and §3's was removed in step 5.)
- **Step 3 done** — invest + crypto admin flipped live (every endpoint verified against the Go routes first), pinned by tests.
- **Step 4 done** — `scripts/ci/check-simulated-writes.py` runs in the hygiene lane. Fabricated claims are a hard failure (zero remain); simulated writes ratchet against a 263-entry baseline.

  **Baseline correction (measured 2026-12-20).** The line above still says what step 4 wrote; it is no longer the
  state of the tree. `scripts/ci/simulated-writes-baseline.txt` contains **zero entries** on `main` and on this
  branch — 12 lines, all comments — and the guard reports `0 known, 0 baselined, 0 new, 0 fabricated claims`. The
  reason is `9ef075bfc` (2026-09-04), "fix(admin): eliminate simulated-writes across all 39 admin services", the
  last commit to touch that file: the debt was cleared and the ratchet list emptied with it, so "263-entry
  baseline" describes step 4's day, not today's tree.
  Zero is a true negative, not a dead detector — proven by sensitivity, not by trust. A throwaway
  `frontend-admin/src/services/__guard-probe.ts` containing one fixture branch that returns success next to a
  live POST, and one that asserts `Recorded to immutable audit`, made the guard exit **1** naming both
  (`probeSimulatedWrite`, `probeClaim`); delete the probe and it exits **0** again. Anyone reading "0 baselined"
  as "no headroom needed" should run that probe themselves.

**Step 4 found the claims were far more widespread than step 1 fixed:** 31 more across 10 services
(events, health lab/pharmacy/vet/triage, loyalty, savings, social, black, pharmacySymptom) — 49 lines in total,
all now cleaned. The audit had recorded 2.

**Found during step 2:** creators' admin backend *does* exist, at different paths than the client calls
(`POST /creators/payouts/:payoutId/paid` and `POST /creators/content/:contentId/moderate`, versus the client's
`/payouts/:id/decide` and `/content/:id/moderate`). So content moderation and payout marking may be reachable
with an integration pass — different semantics, not a rename. Worth folding into step 3.

- **Step 5 done** (2026-12-20, `fix/trading-*`, PR #1294) — the trading console's client↔server contract is now
  *executed* against the Go registrations instead of grepped. `src/services/tradingAdminRoutesSync.test.ts`
  parses `trading.Register`'s body (plus `finance_routes.go`'s `.Group()` declarations, bound positionally to
  Register's two router params) and runs all 15 exported trading-admin calls through a stub `fetch`, so a path
  present on one side and absent on the other is a failure in either direction. Its first red was exactly §3:
  the button refused while the route answered. The fix is pinned twice more — `adminSimulatedWrites.test.ts`
  (fixture-mode refusal kept, plus "NOT in the backendless group") and, from the wire,
  `TestLiveDB_TradingHTTP_KycBypassRoute` in `backend/internal/trading/http_live_db_test.go`.
  `TradingWriteAck` now names what the four KYC write handlers actually answer, so the case page reads the ack
  instead of writing it into record state (that state write rendered `KYC — undefined`).
  Every guard was mutation-proved: three one-token client mutants each turned the sync spec red, and neutering
  the trim calls in `kyc.Service.Bypass` turned the Go wire test red; all restores were hash-compared, and a
  mutant that breaks the build counts as a broken probe, not a pass.
  **The wire test found a server defect on its first run:** `bypass` with a whitespace-only justification
  answered **200** and wrote the compliance register — `reason != ""` passes on three spaces, and the same trick
  defeats maker ≠ checker on padded ids. `kyc.Service.Bypass` now trims maker/checker/reason before
  `ValidateBypass`, matching what `AdminReject` already does to its `reason_code`. `./internal/trading/...`
  measured green after that: 17 packages `ok`, 0 failures, against the live DB (`supabase_db_spotlight`, :54322).

**Step 5b done** (2026-12-20, same branch) — the read-side twin of §3, which step 5 had recorded as deferred. The
client types declared fields Go never sends: `kyc.Record` serialises nine fields — `user_id, status,
submitted_at, reviewed_at, reviewer_id, reason_code, bypass_expires_at, exposure_cap_kobo, version` — so
`TradingKycRecord.display_name` and `.email_masked` are undefined on the live plane, and `kyc.Bypass` carries no
`display_name` either. Two consequences, one cosmetic and one not: the review queue rendered blank applicant
names, and the Screening row printed a green **"clear"** whenever `sanctions_hit` and `pep_hit` were undefined —
which is always, because `trading_kyc` has no screening columns. That second one is this audit's own shape: a
compliance assurance fabricated from an absent field, and the fixtures hid it the same way the old buttons did
(they *do* carry the flags, so fixture mode rendered a real assessment while the live plane silently invented one).

`app/admin/trading/_ui.tsx` now owns the answer — `subjectLabel()` (served name, else the user id, never blank and
never the literal "undefined"), `ScreeningCell()` ("clear" only when both booleans were actually sent, otherwise
"not assessed"), `NOT_REPORTED` — and all three KYC/bypass surfaces render through them. The asymmetry in
`ScreeningCell` is deliberate: a truthy flag still renders its hit, so an absent field can only down-grade a
claim, never hide one. `TradingBypassEntry.active` is gone entirely — the server never sent it, no code read it
(`bypass/page.tsx` derives active/revoked/expired from `revoked_at` + `expires_at`), and a field nobody owns is
how a stale badge gets invented later. `TradingWriteAck`'s note explains why the case page reads the ack instead
of adopting it: `subjectLabel()` removed the word "undefined" from the header, not the reason the header was
empty.

Pinned by `app/admin/trading/kyc/honestRendering.test.tsx` (6 cases, four states: not sent, assessed-clean,
assessed-hit, never "undefined") with the live payload built as exactly the nine served keys — including
`version`, which nothing renders, kept so the drift stays visible rather than type-erased. Mutation-proved in
both directions: forcing `assessed = true` → 3 red, dropping the id fallback → 3 red, forcing `assessed = false`
→ exactly 1 red (the assessed-clean case), so that case is a live guard rather than decoration; all restores
`cp` + sha256-compared at `ee8dafba0494…`, and the patched-count was asserted before each run because a
substitution that silently fails produces a fake pass.

**Still open in the trading console (server-side, deliberately not faked client-side).** Showing a real applicant
name and a masked email on the live plane needs a join, and `trading_kyc` has no FK to `auth.users` — so this is
a backend change, not a rendering one. Both halves have precedent in-tree when it is built:
`finance/ledger/admin_transactions.go:158` (`COALESCE(NULLIF(up.full_name,''), up.display_name) AS user_name`
over `public.user_profiles`, with the same columns in its search predicate) and
`stays/admin/users.go:30`, whose `maskEmail` is pinned by `stays/admin/users_test.go:19`. Until then the console
says "not assessed" and links the id, which is the honest state of the data.

## Recommended sequence

1. **Flip the two that have backends** — `investAdminService.runSettlement`, `cryptoAdminService.adminDecideWithdrawal` — and pin each with a test asserting the default reaches the network, as done in `fcfc72cb`. Small, high value: a crypto withdrawal approval is currently a no-op.
2. **For the rest, make the state honest.** A control whose backend does not exist should be visibly disabled with "not yet available", not a button that returns success. The fastest safe change is to stop the fixture branches of *mutations* from returning success — throw "not implemented in this environment" instead. Reads can keep their fixtures.
3. **Delete the fabricated assurances now**, regardless of sequencing. `"Recorded to immutable audit (NL-12)"` and `"KYC gate (NL-10) passed"` are compliance claims about events that did not occur; they are the most dangerous strings in this codebase.
4. **Add a lint/CI guard**: a mutation function whose fixture branch returns a success shape is the pattern to ban. Cheaper than finding the fifth instance by accident.

## Confidence

- The six findings above: **verified by reading the code**.
- Backend existence: verified by grep over `backend/**/*.go`. An earlier pass reported "no backend" for all six — that was a **broken grep** (unquoted `--include=*.go` under zsh), corrected here. Two do exist.
  **That correction was itself incomplete (2026-12-20): three more have real endpoints** — §3 trading KYC
  bypass, §4 referral payout approval, and §1 creators under different paths — so five of the six have a
  backend of some kind and only §2 escrow is confirmed absent. A grep over a moving tree cannot answer "does
  this endpoint exist": the trading route predates this audit and its registration file was deleted afterwards,
  so re-running the audit's own command reproduces the wrong answer. Trading is now answered by a test that
  parses `Register`'s body and executes the client (`tradingAdminRoutesSync.test.ts`); the remaining entries are
  still grep-verdicts and should be re-checked the same way before anyone acts on them.
- The 214 figure: **unverified upper bound** from pattern matching.
