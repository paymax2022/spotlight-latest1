# Academy Direct Enrolment — Integration Status (backend plane, Plan 1)

| Item | Status |
|---|---|
| `academy_direct_offers` / `academy_self_enrolments` tables | built + local-applied (20273300000000; objects on the dev DB applied by psql, tracking rows recorded 2026-12-31) |
| `confirm_direct_enrolment` RPC | built + replay-proved (capacity, noop, unpaid, grants; 20273300000001, same tracking-row note) |
| BFF offer reads (`directOffers` on academy overview) | built + unit-tested |
| `POST /api/academy/enrol` | built + unit-tested (replay, resume, refusals; R13 paid-terminal refusal on keyed replay lives in the service) |
| `POST /api/academy/enrol/verify` | built + unit-tested against mocked Go rail (R14 rail-fault logging, R15 canonical row reference, R16 intact 409 passthrough) |
| Go tuition confirm rails | reused unchanged (no backend diff — plan range touches zero `backend/` files) |
| Webhook fulfil settle hook | built + unit-tested (plus the member tuition-confirm path in `installments/pay`) |
| Direct-confirm vocabulary (`sold_out` returned by the RPC vs `captured_no_seat` stored; refund-owed trigger) | documented — Plan 2 exception queue + Plan 3 client copy |
| Golden path (enrol → settle → approved → seat taken) | built + green (`tests/unit/golden-path/academy-direct-enrol.spec.ts`, wiring proof against the shared fake) |
| Paystack sandbox end-to-end (definition of done per spec §9.7) | NOT YET — Plan-3 web + mobile checkout now exists (this plan); still needs one owner-run live sandbox payment to close |
| Live-money behaviour | not claimed |
| Admin offer CRUD + console (Plan 2) | deferred |
| Signature Studio storefront — web (Plan 3) | built + `ac2514237` (direct-offer wall + inline Paystack enrol panel), `e431a2c97` (sold-out + key-guard handling), `72e7c6e40` (placeholder-literal key guard). Gates at HEAD: `npx vitest run tests/unit/academy-direct tests/unit/academy tests/unit/golden-path --no-file-parallelism` = 640 pass / 2 skipped / 0 fail across 44 files; `npx tsc --noEmit` exit 0. Screenshots: `docs/superpowers/evidence/academy-storefront/01-home.png`, `02-offer.png`, `03-enrol-form.png`, `04-enrol-terms-mode.png`, `05-enrol-pay-handoff.png` |
| Signature Studio storefront — mobile (Plan 3) | built + `4695ecb6f` (AVAILABLE state-label contrast), `9fd1aa958` (exports `isUsablePublishableKey`/`mapVerifyStatus`/`enrolCopy` + `tests/unit/academy-direct/panel-direct.spec.ts`, 15 tests). Gates: `npm run test:film-academy` 33/33 (0 fail); project-wide `npm run typecheck` exit 0 (~11m). Screenshots (Expo web on own :8085, authenticated learner): `…/evidence/academy-storefront/01-home.png`, `09-path.png`, `10-learn.png`, plus result states `06/07/08` |
| E2E — acad-008 web direct-enrolment journey | built + green 18/18 (chromium-desktop + mobile-chrome, own :3120 boot, `--workers=1`); `f77a7b739` (journey) + `98f482c8a` (degraded-boot + money-path assertions). Covers browse→offer→terms+full→Paystack success→verify approved→dashboard link, pending spinner→approved flip, instalments first charge, 409 already_enrolled, sold-out inert, malformed 201 halt, placeholder-key halt before popup, abandoned sheet, degraded catalogue |
| Design QA (§9.6) | built + contrast floor met: `topicState` AVAILABLE now `goldText` #A15C07 = 5.19:1 on #FFFFFF and 4.93:1 on #F8F9FC (both AA; was `Colors.gold` 1.92:1 = WCAG 1.4.3 fail), measured not eyeballed; glyph/well treatment intact. 10 walkthrough PNGs at `docs/superpowers/evidence/academy-storefront/`; per-state label colours pinned by the mobile unit suite (33/33) |
| Lesson-tree classroom | deferred (spec D2) |
| Reconciliation lane (branch `recon/academy-landing` off `origin/main`) | ports `e420647d1` + Plan-1 set `94a773253..29e965b04` (34 commits, cherry-picked `-x`); gates on lane tree 2026-12-31: academy-direct 7/7 files green, golden-path 11/11 files (enrol spec 1/1), full vitest 622 pass (2 fails = `certificate-artifact` 5s-timeout flakes under load, green standalone 13/13 — pre-existing, not port fallout), `tsc --noEmit` 0, eslint 0 errors (1 inherited warning), migration-version guard 779 unique, replay script ALL GUARDS PASSED on dev DB, go build/vet/test academy ok, mobile payments node --test 27/27 incl. per-icon lucide hook |
| Landed on origin/main | yes — `merge: recon/academy-landing into main` @ `0be09b4bc` (2026-12-31); Plan-1 train + `e420647d1` now on the authoritative line |
