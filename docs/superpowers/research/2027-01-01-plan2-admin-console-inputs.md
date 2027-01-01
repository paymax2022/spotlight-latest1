# Plan 2 (admin console) — evidence inputs

> Research pass 2027-01-01, read-only on the main checkout. Source of truth for drafting
> `docs/superpowers/plans/…-film-academy-admin-console.md`. All file:line cites verified by the
> research agent against the main checkout at that date; re-verify anything that has since moved.

## 1. Spec §7 requirements (docs/superpowers/specs/2026-12-31-film-academy-signature-studio-design.md:141-149)

- New "Direct enrolment" tab in `/admin/academy/film`, between Batches and Tuition.
- Offer create/edit per batch × area; list shows window status (scheduled/open/closed), seats used vs capacity, price, confirmed revenue (server-verified only), active/retired toggle.
- Server-side validation: `closes > opens`, `closes ≤ training start`, price > 0, capacity ≥ already-paid count when lowering (error states the count), instalment frequency/consistency, area must be offered by the batch.
- Pending checkouts sub-list: started-unpaid / failed / expired / flagged / `captured_no_seat` — stalled money visible without touching any roster.
- Paid enrolments flow into existing Applications tab tagged `self_service`; no duplicate roster view (spec line 37: `self_service` badge in Applications, `terms_version` in Settings).
- Degraded guard: unmigrated tables → "not provisioned" banner in existing pricing-formats-card style, never 500 (line 149).
- Spec §5 line 117 claims admin goes via `/api/academy/admin/[...path]` behind `assertAdminPermission('programs:manage')` — FALSE as landed (see gaps); offer CRUD, enrolment lists, terms read/write, all audited (actor, timestamp, before/after).
- §8: amount/reference mismatch → `flagged`, never approved; last-seat race → `captured_no_seat` (funds recorded, access denied, red admin exception, refund manual via bank workflow, "mark refunded" audited); webhook replay no-op; `expired` admin-set only (no TTL).
- §10 invariants: naira in academy tables / kobo only at gateway; retire-never-delete (FK RESTRICT); one catalogue read per public request; offers don't touch `academy_pricing_formats`; admin reads seeing inactive rows use `includeInactive: true`.
- Gates: migration version > `20271800000000` + `check-migration-versions.sh`; isolated-Postgres replay (cap blocks second confirm, double-confirm no-op, flagged approves nothing, captured_no_seat recorded) with mutation-proof guards; BFF vitest on fakeDb; golden path; Playwright mocked-gateway E2E per acad-006. R18: `npx vitest run … --no-file-parallelism` always.

## 2. Admin surface inventory

- Admin console is a SEPARATE Next app `frontend-admin` (:3001). `/admin/academy/film` = `frontend-admin/app/admin/academy/film/page.tsx` (2159 lines); `TabKey` :31, `TABS` :33-36, render switch :112-122 → insert `direct` between `batches` and `tuition`.
- ApplicationsTab `page.tsx:473`; decide pattern :491 (uses `window.confirm` :496 — note admin app tolerance for confirm; the no-alert guard is frontend-web's).
- Shared UI: `frontend-admin/app/admin/academy/_ui.tsx` — `Badge` :86, `StateBlock` :168, `Kpi`, `AuditNote`, `DisclosureNote`, `formatNaira`. Degraded-card precedent: `film/page.tsx:1376`+`:1459`.
- Service layer: `frontend-admin/src/services/filmAcademyAdminService.ts:1-33` — PATH A: no Go academy module; calls `/api/admin/academy/*` via `/api/web-proxy`; money naira never ×100. `listApplications` :241, `decideApplication` PATCH :255-261.
- API routes live in frontend-web `app/api/admin/academy/**`; per-handler `await assertAdminPermission(request, PERMISSION)` — applications/[id] `:33` (`applications:review`), installments `:19,:53`, settings `:40` (`programs:manage`), interest-areas `:113,:150,:202`. Audit: `addAuditEvent` (`src/server/admin/audit.ts:44`, insert :70) used by interest-areas :317 / pricing-formats :180,:287.
- Authz: `src/server/admin/auth.ts:49` — roles from `public.user_roles → public.roles.slug` join (service role) :16-25, NOT `user_profiles.role`; fail-closed 403 :99,:103; 401 no Bearer :82-86. RBAC: `src/server/admin/rbac.ts:26-30` (`programs:manage`, `applications:review`), `program_manager` has both :60; `resolveAdminRoleFromRbacSlugs` :203. No admin middleware gating in frontend-web.
- NOT a model: `app/api/academy/admin/[...path]/route.ts:11-16` = bare Go proxy guarded only by `requireRequestUser` :13 — contradicts spec line 117; Plan 2 must NOT route through it.

## 3. Data model as landed

Migration `20273300000000_academy_direct_enrolment_tables.sql`:
- `academy_direct_offers` (6-32): batch_id FK, area_slug FK→academy_interest_areas(slug), enrol_opens_at/enrol_closes_at (CHECK closes>opens :22-23), capacity CHECK >0-or-null :24, `full_pay_price_ngn numeric(12,2) >0` (:13,:25), allow_instalments, instalments_count, fee_frequency, fee_start_offset_days>=0, is_active default true, terms_version; instalment pair CHECK :27-31 (count 2..12, weekly/biweekly/monthly, only when allow_instalments); UNIQUE (batch_id, area_slug) :34-35 — one offer per pair ever (retire-in-place).
- `academy_self_enrolments` (43-63): application_id FK NOT NULL→academy_applications, payment_mode full|instalments, price_snapshot_ngn>0, status pending|paid|failed|expired|flagged|captured_no_seat (:59-60), paystack_reference UNIQUE :53, UNIQUE(user_id, idempotency_key) :62, UNIQUE index application_id :65-66, partial unique active-per-offer :67-69.
- Both RLS on, revoke public/anon/authenticated, grant service_role only (:39-41,:73-75). `updated_at` triggers :79-87. No created_by/audit actor columns.

Migration `20273300000001_academy_direct_enrolment_rpc.sql`: `confirm_direct_enrolment(p_enrolment_id uuid) → text`, security definer, service_role only (:85-86); returns not_found|noop|unpaid|sold_out|flagged|approved (+pass-through); re-asserts installment #1 paid :28-36; locks offer + counts paid :41-50; never overwrites decided application :58-65; flags rejected/NULL :67-74. NO un-enrol/decline/expire/settle RPC.

Services `frontend-web/src/server/services/academy/directEnrol.ts` (426 lines): directOfferState :46, validateOfferInput :82 (no HTTP caller yet), listPublicDirectOffers :128, createSelfEnrolment :238, settleSelfEnrolment :393 (fail-closed 'unpaid' :397), settleSelfEnrolmentByApplication :413 (ensureEnrollment after approved :421).

Reachability: learner-side only (enrol, enrol/verify, apply, installments/pay, webhook fulfil `src/server/payments/academy-tuition-fulfil.ts:25,188-191`). Zero admin routes/UI touch the two tables today.

## 4. Badge system / join-based self_service

- Three "badge" meanings: (1) gamified learner badges — `academy_badges` + `academy_user_badges` (`20260815000900_academy_engagement_commerce.sql:18-30`, seed `20261106000000:15-33`); Go push-based `EvaluateBadges` (`backend/internal/academy/gamification/service.go:94-120`), criteria keys min_xp|min_level|min_streak|counter{name,min} AND-ed (`logic.go:104-134`), empty criteria never earns (`gamification_test.go:110-150`), idempotent grant (`repository.go:146`); admin `AdminListBadges`/`AdminUpsertBadge` (`handler.go:90,114`); cannot express "has paid enrolment row" — no enrolment-fed counter. (2) admin UI status `Badge` pill (`_ui.tsx:86`). (3) no `source`/`self_service` column on `academy_applications` (`20260405400000_audition_academy_media.sql:166-181`; no ALTER since).
- Landed provenance marker: jsonb only — `selected_options = { direct_offer:true, offer_id, payment_mode, terms_version, instalments_count, fee_frequency }` (directEnrol.ts:318-324). Admin list select omits it (`app/api/admin/academy/applications/route.ts:15`).
- "Join-based" rows: `academy_self_enrolments` (user_id, status='paid', offer) + `academy_enrollments` (`20260408110000_academy_hybrid_learning_mvp.sql:111-129`, created by `ensureEnrollment` `src/server/services/academy/index.ts:73-98`, UNIQUE per application). Self-service badge = derived read-time from joins (paid enrolment + application status in approved|enrolled per spec §4.1:50-51) rather than admin toggle into `academy_user_badges`. OPEN DESIGN: (a) seed badge + emit counter from BFF vs (b) pure read-time derivation. No precedent; neither existing plan mentions badges.

## 5. Test harness

- Units: `frontend-web/tests/unit/academy-direct/*.spec.ts` (7 files incl. helpers, create, read, enrol-route, verify-route, settle, fulfil-hook) + golden path `tests/unit/golden-path/academy-direct-enrol.spec.ts`; `tests/unit/academy/fakeDb.ts:8` supports fixtures + `db.rpc` per-fn stubs (:68-75 `setRpc`).
- Admin-unit patterns: `tests/unit/admin/sec-053-054-admin-authz.spec.ts`; academy admin CRUD `tests/unit/academy/{pricing-formats-admin,interest-area-pricing-admin,topic-admin,practical-admin}.spec.ts`; authz-mock idiom `vi.mock('@/src/server/admin/auth', …)` (`tests/unit/media/open-mic-beat-storage.test.ts:38-40,:343-347`).
- E2E: `frontend-web/tests/e2e/admin/admin-001…006` + `helpers.ts` — signInAdmin writes token to HttpOnly `sb-admin-token` (:3001) + localStorage `spotlight_admin_user` (:9-20); read-only fixture admin :28-31. Academy `tests/e2e/academy/acad-001…007`; acad-006 = mocked-gateway pattern (§9.4). Scripts `frontend-web/package.json:13-20`. Migration gates: `scripts/ci/check-migration-versions.sh`, `scripts/academy-direct-enrolment-replay.sh` (dev DB 127.0.0.1:54322, rolls back).

## 6. Gaps/risks the plan must decide

1. Spec §5 authz path wrong as written → Plan 2 creates new `app/api/admin/academy/direct-offers` + `…/self-enrolments` routes behind `assertAdminPermission('programs:manage')`; never via the Go catch-all.
2. `validateOfferInput` has no caller; add `closes ≤ training start` (needs academy_batches start date) and area-in-batch check (`academy_batch_interest_areas`, `20261219000000:15`).
3. Seat-lowering guard needs live paid-count → validate server-side in one transaction (racy otherwise).
4. No before/after columns on offers; §5 audit needs `addAuditEvent` payload to carry before/after price/capacity; audit writes swallow failures (`audit.ts:44-52`).
5. `expired` has no writer; decline/un-enrol/flag-clear manual actions have NO RPC — confirm is one-way, paid terminal (`directEnrol.ts:257`). Plan 2 needs an admin settle/expire RPC (or documented manual SQL runbook) — design decision.
6. "Mark refunded": no academy refund action found; needs discovery in finance admin plane or explicit out-of-scope.
7. `terms_version` in Settings unimplemented (settings route :37 has no key; field is per-offer, directEnrol.ts:30,291,322); bumping drives 409 terms_stale — learner-facing blast radius.
8. self_service tag invisible to admin list (select omits selected_options, route.ts:15) → select change or join `academy_self_enrolments`; also GET lacks `includeInactive` (§10:183).
9. Badge derivation unbuilt (see §4 open design a/b).
10. UNIQUE (batch_id, area_slug) = retire-in-place; conflicts with any "next season new offer" workflow — plan should either keep retire-in-place and document, or migrate the constraint.
