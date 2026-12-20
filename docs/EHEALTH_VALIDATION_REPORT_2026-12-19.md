# E-Health Validation Report — 2026-12-19

Scope: telemedicine, lab, pharmacy, veterinary (all e-health) on the local
stack, plus a read-only parity census of production. Acceptance features:
doctor discovery, appointment booking/payment, chat/voice/video consultation,
follow-up, e-prescription, drugs delivery, lab specimen/sample collection and
result, and **doctor use of the lab result to aid treatment** — validated both
as an integrated chain and per-vertical standalone. Defects were fixed as
found; all fixes carry tests.

Environment: Go backend :8081 (this worktree, self-hosted LiveKit wired),
shared local Supabase stack, test-mode money only (no real card charges),
doctor/provider accounts provisioned by the suite itself. Production
(`www.spotlightng.com` / prod Go plane) was probed read-only: GETs only,
no `/api/vas/**` writes, no secrets printed.

**Status: committed on branch `fix/ehealth-doctor-lab-result-writer` (28 files:
21 modified +737/−85, plus 2 new migrations, 4 new test/spec files, this
report). Nothing merged — merging frontend-web to main ships to production;
the PR's CI lanes are the publish gate.**

## Verdicts per acceptance feature

| Feature | Standalone | Integrated | Evidence |
| --- | --- | --- | --- |
| Doctor discovery (human) | ✅ | ✅ | hlt-007: MDCN admin approval projects discoverability; list/ride rails |
| Doctor discovery (vet) | ✅ | ✅ | hlt-004: VCN approve → listing projection → `GET /vets` contains provider |
| Appointment booking + payment | ✅ | ✅ | hlt-004/hlt-007: escrow HELD on book (DEBIT wallet / CREDIT escrow legs), 422 closed-slot, replay idempotent |
| Chat / voice / video consult | ✅ | ✅ | hlt-007: consult engine session lifecycle `scheduled → live` on join, LiveKit JWT claims (`video.room`, `sub`) verified against self-hosted server |
| Follow-up | ✅ | ✅ | hlt-007: doctor summary rail + `POST /appointments/:id/review` (201 contract) |
| e-Prescription | ✅ | ✅ | hlt-001/hlt-004/hlt-007 + pharmacy redemption side (prescription → fulfilment) |
| Drugs delivery | ✅ | ✅ | hlt-002: pharmacy order lifecycle incl. fulfilment/delivery states |
| Lab collection + result | ✅ | ⚠️→✅ | hlt-003 shared vertical green; doctor-console half was DEAD (LAB-007, fixed below) |
| Doctor use of lab result to aid treatment | ❌ → ✅ | ✅ | LAB-007: no writer existed at all; now order→result→inbox→review(+interpretation) on BOTH planes, hlt-008 + store tests |
| Auth gates / flags | ✅ | — | hlt-006: 401/403/503/404 separation per plane |

## Defects found and fixed (full arc)

1. **LAB-007 — doctor-console lab results had no writer (this session's fix,
   product-level).** Repo-wide census: zero `INSERT INTO doctor_lab_results` /
   `doctor_pet_lab_results` anywhere (code AND migrations), yet the console
   shipped every read rail (result-by-order, inbox, rich, review, share,
   comparisons) and the mobile contract shipped the consumers
   (`getLabResult`, `markLabResultReviewed`, the `new_lab_result` alert).
   Consequences closed:
   - new intake rails `POST /api/v1/doctor/lab-orders/:orderId/result` and
     vet twin `POST /api/v1/doctor/vet/lab-orders/:orderId/result`
     (Idempotency-Key required; replay returns the first result and posts
     nothing twice; foreign/unknown order folds to 404; cancelled order 409;
     bad flag spelling 400 instead of a DB-CHECK 500);
   - the previously-unreachable order state machine now runs:
     `ordered → resulted → reviewed` (review and pet-interpretation close it);
   - the `new_lab_result` doctor notification is actually emitted;
   - migration `20272800000000_doctor_lab_result_writer.sql` adds
     `idempotency_key` (unique index) to both results tables, mirroring the
     sibling convention; applied to the local stack and registered in
     `schema_migrations`.
   - Tests: 3 store-level live-DB tests (`lab_result_writer_live_db_test.go`)
     + hlt-008 HTTP journey on both planes (4/4 green, 2 tests × 2 projects).

2. **VCN approve never projected the vet listing gate** (fixed in the prior
   session, proven end-to-end this session): admin approving a vet's VCN
   credential now writes `doctor_vet_profiles(verification='approved',
   is_published=true)` — without it every app-shaped booking refused
   "vet not found" forever. hlt-004 asserts the approved vet appears in
   discovery.

3. **Booking retry turned into 422** (`vetapi/owner/appts.go`): the
   idempotent-replay lookup ran AFTER the slot gate, so a client retry of an
   accepted booking hit the slot its own first attempt held ("that time is no
   longer available"). Replay is now judged first, owner-scoped, mirroring
   `vet.getByIdem`. hlt-004 proves replay → 201 same id.

4. **cred_type CHECK too narrow** (earlier arc) — widened so VCN evidence
   docs can be stored.

5. **Telemedicine fee-optional** — migration `20272700000000` +
   `ErrDoctorNotApproved → 409` mapping (booking rail refused with wrong class).

6. **Environment wiring (not product bugs)**: :8081 initially answered 503
   "consult: media unavailable" because `FEATURE_LIVEKIT_ENABLED` /
   `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` were absent —
   the consult engine fails closed by design. Relaunched with the real
   self-hosted LiveKit credentials (parsed from the container, never echoed).

7. **Spec-side doctrine corrections** (product right, test wrong): stranger
   lobby → 404 not 403 (existence-hiding fold in `IssueLobbyToken`); session
   `scheduled → live` transitions on JOIN, not on open; review creation
   answers 201; LiveKit claims are `video.room` (string) + `sub`, not
   `video.room.name`.

## Test results

- `frontend-web/tests/e2e/health` (workers=1, two projects, 2026-12-19):
  **33/40 passed** on the clean full run; the 7 reds all fail at the SAME
  first step (provisioning `POST :3000/api/auth/register` → 15 s timeout)
  because the shared Docker VM degraded mid-day — `SELECT 1` on
  `supabase_db_spotlight` measures 8–22 s (other sessions' containers at
  128–179 % CPU). Not code failures: a targeted `--last-failed` rerun in a
  clean signup window reproduced the identical timeout stall. Earlier healthy
  runs of the same specs: hlt-008 **4/4 green standalone** (34 s, both
  planes), hlt-007 green in the prior session, every desktop rail outside
  the degraded window green. CI re-runs the full suite independently.
- Known harness caveat (fixed in scope, not in code): e2e provisioning goes
  through the shared :8080 Go instance, which enforces the default
  `AUTH_SIGNUP_RATE_LIMIT_PER_5MIN=30`/IP and fails closed with 429; the
  2026-12-17 run that mixed three suites in ~5 min reddened 25 tests that
  way. Space full-suite runs ≥5 min apart.
- `go test ./internal/doctor/` full package (live-DB): ok, 55.0s.
- Sentinel proof on the shipped binary: `doctor: lab order is cancelled` ×1,
  `lab-orders/:orderId/result` ×2 (both planes), plus both earlier fixes'
  sentinels still present.

## Production read-only parity (GETs only)

| Rail | prod | local | Note |
| --- | --- | --- | --- |
| `/api/v1/doctor/profile`, `/lab-orders`, `/vet/lab-orders` | 401 `Unauthorized` | 401 | edge-middleware envelope, identical |
| `/api/finance/health/{lab,pharmacy,vet,consent,appointments}/*` | 401 `missing bearer token` | 401 | Go health groups, identical |
| `/api/v1/telemedicine/doctors` | 401 | 401 | legacy tele rail mounted |

Caveat kept honest: 401 is GROUP granularity — inside a mounted Gin group an
invented sub-path also answers 401, so these probes prove the e-health planes
are mounted and auth-gated on prod, not leaf-route existence. The LAB-007 fix
is NOT deployed to production (nothing here is pushed); prod's doctor-console
lab-result gap is still live there.

## Deferred / flagged, not fixed

- **Strategic consolidation**: the shared marketplace `lab_orders` vertical and
  the doctor-console `doctor_lab_*` shadow tables are two disjoint systems
  (no `doctor_id`/`requesting_doctor` linkage; sharing is patient-consent
  based). A bridge (lab → doctor handoff) is the real integration fix; today's
  rail completes the console's own contract and gives that bridge its writer.
- Vet plane has no `POST /vet/lab-orders/:id/cancel` mount (hlt-008 tolerates
  its absence; 404 observed) — small API gap, noted not asserted.
- Specialty constants ⊂ DB CHECK drift; doctor two-plane fee split
  (settings row vs doctors row); shared local DB's older migration lag;
  mobile release lane (EAS/OTA) — all outside this task's blast radius.

## How to re-run

```
cd .worktrees/ehealth-verify/backend   # relaunch :8081 per ENV section above
cd ../frontend-web
E2E_GO_BACKEND_URL=http://localhost:8081 npx playwright test tests/e2e/health --workers=1
```
