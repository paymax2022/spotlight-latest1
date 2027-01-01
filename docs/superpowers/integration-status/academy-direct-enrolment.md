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
| Signature Studio storefront — web (Plan 3) | built + `ac2514237` (direct-offer wall + inline Paystack enrol panel), `e431a2c97` (sold-out + key-guard handling), `72e7c6e40` (placeholder-literal key guard), `9fd1aa958` (`DirectEnrolPanel.tsx` exports `isUsablePublishableKey`/`mapVerifyStatus`/`enrolCopy` + `tests/unit/academy-direct/panel-direct.spec.ts`, 15 tests), `e285ee1c5` (that spec's table-row case made discriminating). Gates at HEAD: `npx vitest run tests/unit/academy-direct tests/unit/academy tests/unit/golden-path --no-file-parallelism` = 640 pass / 2 skipped / 0 fail across 44 files; `npx tsc --noEmit` exit 0. Web-plane evidence is that gate pair plus the acad-008 journey below, which drives the real panel DOM through the browser in both the chromium-desktop and mobile-chrome projects (18/18). **No frontend-web page screenshots exist for this row**: the `docs/superpowers/evidence/academy-storefront/` set is mobile (react-native-web) captures of the Expo app, not web storefront captures |
| Signature Studio storefront — mobile (Plan 3) | built + `4695ecb6f` (AVAILABLE state-label contrast), `0cc89e0f7` (`tests/unit/filmAcademy/topic-state.spec.ts` — pins every `topicState` label colour and recomputes the AVAILABLE contrast floor in-test). Gates: `npm run test:film-academy` 40/40 (0 fail); project-wide `npm run typecheck` exit 0 (4m14s cold, re-measured with this spec in the tree). Screenshots (Expo web on own :8085, authenticated learner — all ten are react-native-web captures of the mobile app): `…/evidence/academy-storefront/01-home.png`, `02-offer.png`, `03-enrol-form.png`, `04-enrol-terms-mode.png`, `05-enrol-pay-handoff.png`, result states `06/07/08`, `09-path.png`, `10-learn.png`. What `05-enrol-pay-handoff.png` actually shows: the checkout halted with the amber "The payment gateway is unavailable right now, so this enrolment cannot be paid for yet." key-guard notice plus a second notice below it — the guard notice is already on screen when the form renders (the served publishable key fails `isUsablePublishableKey`; visible in `03`/`04` too), so this is a halt BEFORE any gateway handoff, not a pay-press → Paystack sequence; no popup opened and nothing was charged |
| E2E — acad-008 web direct-enrolment journey | built + green 18/18 (chromium-desktop + mobile-chrome, own :3120 boot, `--workers=1`); `f77a7b739` (journey) + `98f482c8a` (degraded-boot + money-path assertions). Covers browse→offer→terms+full→Paystack success→verify approved→dashboard link, pending spinner→approved flip, instalments first charge, 409 already_enrolled, sold-out inert, malformed 201 halt, placeholder-key halt before popup, abandoned sheet, degraded catalogue |
| Design QA (§9.6) | built + contrast floor met: `topicState` AVAILABLE now `goldText` #A15C07 = 5.19:1 on #FFFFFF and 4.93:1 on #F8F9FC (both AA; was `Colors.gold` 1.92:1 = WCAG 1.4.3 fail), measured not eyeballed; glyph/well treatment intact. 10 walkthrough PNGs at `docs/superpowers/evidence/academy-storefront/`; per-state label colours pinned by the mobile unit suite (`tests/unit/filmAcademy/topic-state.spec.ts`, added by `0cc89e0f7`, inside `npm run test:film-academy` 40/40), which also recomputes both AVAILABLE ratios and the pre-fix failure from the sRGB channels |
| Lesson-tree classroom | deferred (spec D2) |
| Reconciliation lane (branch `recon/academy-landing` off `origin/main`) | ports `e420647d1` + Plan-1 set `94a773253..29e965b04` (34 commits, cherry-picked `-x`); gates on lane tree 2026-12-31: academy-direct 7/7 files green, golden-path 11/11 files (enrol spec 1/1), full vitest 622 pass (2 fails = `certificate-artifact` 5s-timeout flakes under load, green standalone 13/13 — pre-existing, not port fallout), `tsc --noEmit` 0, eslint 0 errors (1 inherited warning), migration-version guard 779 unique, replay script ALL GUARDS PASSED on dev DB, go build/vet/test academy ok, mobile payments node --test 27/27 incl. per-icon lucide hook |
| Landed on origin/main | yes — `merge: recon/academy-landing into main` @ `0be09b4bc` (2026-12-31); Plan-1 train + `e420647d1` now on the authoritative line |

## Final-review fix round (2027-01-01, lane `feat/academy-signature-storefront`)

Four commits closed the consolidated final review of the storefront branch
(BASE `d52a785df`): `f1d12b8da` (rails), `c007dc4be` (web), `29f9e24ba`
(mobile), plus this commit (copy truth / guard floor / a11y). What changed,
beyond the per-row history above:

- **Mode-switch refusal (CR-1):** both replay sites in `directEnrol.ts` compare
  the stored `payment_mode` and refuse a switch with 409 `mode_conflict`
  instead of replaying the other plan's amount; re-pricing belongs to the
  admin console. Copy shipped byte-identical on both planes.
- **Fail-closed POST rails (IM-1):** every read on `POST /enrol` and
  `POST /enrol/verify` is checked; unreadable replay/offer/verify rows answer
  logged 503s (never a `no_offer` fiction), and `EnrolFail` widened to 503.
- **Zero-slice refusal (I-1):** a schedule whose first instalment floors to 0
  is refused before any insert; client gates (both planes) now demand a
  positive INTEGER kobo amount on a 201 before the gateway may open.
- **Server-side key gate (I-4/A4):** `POST /enrol` refuses with 503 when
  `NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY` is unset or filler-shaped, before creating
  any row; the classifier moved to `src/lib/payments/paystackKey.ts` (web
  deliberately stricter than the mobile `paystackKeyClass` — ruling, debt
  noted in `paystackGateway.ts`).
- **AA-corrected price lines (IM-4):** web selected-mode chip price repaints
  `--academy-primary` on lavender (4.272 fail -> 4.864:1); mobile selected
  `ChoiceRow` sub-line paints `primary` (pinned in-test by
  `choice-row-contrast.spec.ts`).
- **Reference on mobile (IM-3):** `finish()` threads the Paystack reference to
  the result route; `pending`-capped, `declined` and `review` quote it,
  missing-reference degrades to the old text.
- **Copy-parity guard (IM-6):** `frontend-web/tests/unit/
  academy-direct/copy-parity.spec.ts` pins both refusal-copy tables, the
  fallback pair, the server code union and `mapVerifyStatus` across planes.

Gate evidence (final round, this tree): web vitest (academy-direct + academy +
golden-path, `--no-file-parallelism`) 45 files, 657 pass / 2 skipped / 0 fail
(~17s); `npx tsc --noEmit` exit 0; acad-008 e2e 20/20 (chromium-desktop +
mobile-chrome, own :3130/:3131 boots, `--workers=1`, ~2m11s) — the new
mode_conflict scenario proves the retryable in-table notice and zero gateway
calls; mobile `npm run test:film-academy` 44/44 — the four ACAD fixes added 4
specs and the theme-walk floor assertion is an inline `assert.ok` on the walk
count (measured 3319 files), not a new test); mobile project-wide
`npm run typecheck` exit 0
(~3m08s). The `tests/e2e/academy` directory as a whole is NOT green — 16
specs in acad-002/003/005/006/007 fail for pre-existing foreign-backend
reasons and were not run. The Paystack **sandbox §9.7 end-to-end row stays
NOT YET**: everything above is stubbed-POST e2e and unit evidence; one
owner-run live sandbox payment still closes it.
