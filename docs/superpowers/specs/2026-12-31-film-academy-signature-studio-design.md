# Film Academy — Signature Studio Storefront & Self-Service Enrolment

**Date:** 2026-12-31
**Status:** Approved by product owner (design walkthrough, sections 1–6, all accepted)
**Source concept:** `/Users/paymax/Downloads/Spotlight_Film_Academy_Signature_Studio/` — Concept 04 "Signature Studio" (prototype `App.js`, `docs/Development_Prompt.md`, `docs/INTEGRATION.md`)
**Classification:** Architectural — brownfield extension of the existing Film Academy across mobile app, frontend-web, frontend-admin, and the Supabase schema.

## 1. Purpose

Bring the approved Signature Studio experience into the real Spotlight Film Academy:
learners discover open cohorts, enrol **without any staff approval**, pay **full tuition or an
admin-configured instalment plan** from the app or web, and verified payment instantly unlocks
the classroom. The existing application → approval flow keeps serving every area that is not
opened for self-enrolment. Staff gain an admin console for cohort publishing, seat capacity,
pricing, and an exceptions/roster view — all inside the surfaces that already exist.

## 2. Product decisions (owner-confirmed)

| # | Decision |
|---|----------|
| D1 | **Hybrid commerce model**: self-service direct enrolment for cohorts the admin marks open; the existing application/approval flow remains for everything else. |
| D2 | **Classroom scope**: this spec ends with verified payment unlocking the *existing* learn surface. The prototype's lesson-tree classroom is a deferred follow-up sub-project with its own spec. |
| D3 | **Payment**: checkout offers (a) one-time full tuition, or (b) instalments configured per-offer by the admin. Both fully self-service — approval is never required; server-verified payment alone grants access. |
| D4 | **Palette**: Signature Studio tokens (`#6C3BFF`, pressed `#5126D8`, deep violet `#251450`, lavender `#F0EBFF`, cloud `#F8F9FC`, ink `#101828`, muted `#667085`) are adopted as an **academy-scoped sub-theme**. The host brand primary `#340075` remains everywhere else. No new fonts. |
| D5 | **Surfaces**: mobile app **and** frontend-web storefront, sharing one BFF enrolment API. |
| D6 | **Capacity**: simple seat cap — no reservations, no TTL. Seats-left is computed at read time; confirmation is guarded atomically so overselling is impossible. |
| D7 | **Approach 1** (of three considered): enrolment modes on the existing batch plane, entitlement expressed as a self-approving application, existing Paystack academy rails reused. New parallel cohort subsystem and Go-backend-owned enrolment were rejected. |

## 3. Scope

**In scope**

- `academy_direct_offers` + `academy_self_enrolments` tables, `confirm_direct_enrolment` RPC, migration above `20271800000000`.
- BFF endpoints: offer reads, `POST /api/academy/enrol`, `POST /api/academy/enrol/:id/verify`, admin offer CRUD + enrolment lists.
- Mobile: Signature Studio token module + shared component kit; storefront restyle of `app/film-academy/index`; new `offer/[batchId]/[areaSlug]`, `enrol`, and result screens; restyle-only pass on `learn`, `path`, `status`, `tuition`.
- Web: `service-details/film-academy` gains offer cards + direct-enrol flow (inline Paystack); `ApplyForm` untouched for application-mode areas.
- Admin: "Direct enrolment" tab in `/admin/academy/film` (offer CRUD, validation, seats, pending checkouts, exceptions, audit notes), `self_service` badge in Applications, `terms_version` in Settings.
- Tests per §8; migration replay script; integration-status matrix.

**Out of scope (explicitly deferred)**

- Lesson-tree classroom UI, video player/signed streaming, calendar/join-link generation, refund/chargeback automation, certificate changes, wallet-for-tuition, seat reservations, `app/learn/academy/**` (the broader academy LMS), SCDIP security-event ingestion beyond existing rails.
- The prototype's sprite-image technique (`film-stills.png` clipping) is **not** shipped; real photos from `public/assets/img/film-academy/` fill image slots.

## 4. Architecture

### 4.1 The entitlement trick

Everything downstream of enrolment — installments, roster, progress, exams, certificates,
module gates — is already keyed off an **approved application row** (`application.status in
('approved','enrolled')` is what the learning-view gate checks). Therefore:

> A direct enrolment is an application that approves itself, after the server has verified
> payment — inside one database transaction.

No parallel entitlement system exists. `GET /api/academy/application`, `/learning`, receipts,
and the module gate open naturally once the application flips to `approved`.

### 4.2 Data model (all additive)

**`academy_direct_offers`** — one row per (batch, area) opened for self-enrolment:

- `id uuid PK`, `batch_id uuid FK academy_batches`, `area_slug text FK academy_interest_areas(slug)`
- `enrol_opens_at timestamptz`, `enrol_closes_at timestamptz`
- `capacity integer NULL` (NULL = unlimited), `CHECK (capacity > 0)`
- `full_pay_price_ngn numeric(12,2) CHECK (full_pay_price_ngn > 0)`
- `instalments_count integer CHECK (1..12)`, `fee_frequency varchar CHECK ('weekly','biweekly','monthly')`, `fee_start_offset_days integer >= 0` — the instalment mode (frequency `upfront` is represented as full-pay, so excluded here)
- `is_active boolean` — **retire, never delete** (mirrors the pricing-formats invariant so history stays readable)
- `terms_version text` snapshot source (default from academy settings)
- Unique index on `(batch_id, area_slug)`; RLS enabled per academy convention.
- Naira convention preserved (tables predate the kobo finance convention); ×100 only at the Paystack gateway boundary, exactly as `tuition.tsx` does today.

**`academy_self_enrolments`** — the self-service checkout state machine:

- `id uuid PK`, `user_id uuid`, `offer_id uuid FK`, `batch_id`, `area_slug`
- `application_id uuid FK academy_applications` (the self-approving row)
- `payment_mode varchar CHECK ('full','instalments')`
- `price_snapshot_ngn numeric(12,2) NOT NULL` — frozen at enrolment; admin edits never move it
- `status varchar CHECK ('pending','paid','failed','expired','flagged','captured_no_seat')` — `expired` is set only by admin cleanup of abandoned checkouts (no automatic TTL exists by D6)
- `paystack_reference text UNIQUE NOT NULL`
- `idempotency_key text UNIQUE NOT NULL` (per user)
- `confirmed_at timestamptz NULL`, `created_at/updated_at`
- Unique partial index on `(user_id, batch_id, area_slug) WHERE status IN ('pending','paid')` — one active enrolment per learner per offer.

**RPC `confirm_direct_enrolment(enrolment_id uuid)`** — SECURITY DEFINER, single transaction:

1. Lock the enrolment row; if already `paid`, return `noop` (webhook/poll idempotence).
2. Assert payment was verified server-side (caller is the verify route or the fulfil rails, never a client).
3. Lock the offer row; if `capacity` is set, count enrolments with `status='paid'` for the offer; if at cap → mark `captured_no_seat`, return `sold_out`.
4. Flip the linked application to `approved` (source `self_service`), set enrolment `paid`, `confirmed_at = now()`, materialise the instalment plan through the existing application-keyed machinery, write the receipt record, insert the confirmation notification.

### 4.3 Server placement (amended 2026-12-31 at plan time — surfaced by repo inspection)

Enrolment orchestration lives in the **frontend-web BFF** beside existing academy routes, but
**money verification is not re-implemented there**: since the tuition cutover
(`app/api/academy/installments/pay/route.ts` header), provider re-verify, amount/currency
checks, the reference-reuse guard and the balanced ledger journal all run in the Go service
(`POST /api/finance/academy/tuition/confirm`, member path; `POST /internal/…/confirm`,
service-token path used by webhook/recover/sweep). A direct offer therefore materialises a
normal `academy_installment_plans` + payment schedule at enrolment time — full-pay is simply
`installments_count = 1` — and the charge carries the existing `plan_id` +
`installment_number` custom fields, so the **unchanged** fulfil rails
(`academy-tuition-fulfil.ts`, `isAcademyInstallmentMetadata`) find and settle it. The BFF adds
one step on top of the existing post-confirm side effects: the seat-guarded
`confirm_direct_enrolment` RPC. Client-verified payment remains impossible; the ledger stays
single-rail.

## 5. API contract (BFF)

Public reads. `GET /api/academy/apply` (existing overview) gains `directOffers[]`: per batch ×
area public fields only — window dates, `priceNgn` by mode, `seatsLeft` (server-computed
`capacity − paid`, null when uncapped), overview blurb. Offers outside their window or with
`is_active = false` never appear.

- `POST /api/academy/enrol` — body `{batchId, areaSlug, paymentMode, termsVersion}` + `Idempotency-Key` header. Auth required. Server re-reads the offer (client never sends an amount), snapshots price, creates `academy_self_enrolments` + the `submitted` application, initializes Paystack, returns `{enrolmentId, reference, amountKobo, pubKey}`. Duplicate idempotency key → original response. Re-enrolment into a live offer → 409. Closed window → 410.
- `POST /api/academy/enrol/verify` — thin proxy to the Go confirm rail (`{planId, paymentId, reference}` + derived idempotency key `academy-tuition-confirm:<paymentId>:<reference>`), which performs Paystack re-verify, amount/currency assertion, reference-reuse guard, ledger journal, and the conditional UPDATE. Only on rail success does the BFF execute the `confirm_direct_enrolment` RPC. Gateway failure/timeout → `pending`, never `approved`. The callback/redirect is never proof.
- Admin (via existing `/api/academy/admin/[...path]`, all behind `assertAdminPermission('programs:manage')`): offer CRUD, enrolment list (paid + pending-checkout + exception views), `terms_version` read/write. Every create/edit/toggle audited (actor, timestamp, before/after price or capacity).

## 6. Signature Studio rollout (mobile + web)

**Tokens.** Mobile: academy sub-theme exported from `src/constants/tokens.ts` (e.g.
`AcademyColors`) using D4 values; nothing outside `app/film-academy/**` imports it. Web:
`academy.module.css` hosts the same values as CSS custom properties.

**Component kit** (`src/features/filmAcademy/components/`): Button + sticky CTA bar, Tile
icon-badge, Chip, CohortCard, OfferBanner (Enrolled banner), Notice (info/success), RowItem,
ProgressMeter, ChoiceRow/CheckRow, ResultState, EmptyState. `accessibilityRole` on every part;
44px hit targets; sticky CTAs disabled-until-valid (never hidden).

**Mobile screens.**

- `film-academy/index` — storefront home: hero, featured open offer, upcoming batches, craft grid from interest areas, "See all" browse.
- `offer/[batchId]/[areaSlug]` — cohort detail: hero image, chips (dates · mode · price), tabs (Overview / Curriculum / Instructor), sticky CTA switching between **Enrol & pay** (open offer), **Apply** (application mode), **Go to classroom** (entitled).
- `enrol` — review rows (offer, start, amount due) → terms checkbox → full/instalments ChoiceRow → Paystack sheet → result.
- Result screen — success / pending / failed ResultState; pending auto-re-verifies while open.
- `learn`, `path`, `status`, `tuition` — restyle with the kit only; data and structure unchanged.

**Web.** `service-details/film-academy` gains offer cards + direct-enrol (same BFF calls, inline
Paystack); existing apply flow unchanged.

## 7. Admin console

New **"Direct enrolment"** tab in `/admin/academy/film` (between Batches and Tuition):

- Create/edit offers per batch × area; list shows window status (scheduled/open/closed), seats used vs capacity, price, confirmed revenue (server-verified only), active/retired toggle.
- Validation (server-side): `closes > opens`, `closes ≤ training start`, price > 0, capacity ≥ already-paid count when lowering (error states the count), instalment frequency/consistency, area must be offered by the batch.
- Pending checkouts sub-list (started-unpaid/failed/expired/flagged/captured_no_seat) so stalled money is visible without touching any roster.
- Paid enrolments flow into the existing Applications tab tagged `self_service`; no duplicate roster view.
- Degraded guard: tables missing (unmigrated DB) → "not provisioned" banner in the existing pricing-formats-card style, never a 500.

## 8. Error handling & edge states

| Case | Behaviour |
|------|-----------|
| Pending at return | Honest pending screen; classroom locked; re-verify on focus + 15s interval; webhook-first confirmation also works. |
| Failed / cancelled | Enrolment `failed`; retry reuses same enrolment + reference (new gateway attempt, never a second row). |
| Amount/reference mismatch | `flagged`; never approved; admin exception row. |
| Last-seat race | RPC decides: first wins; second → `captured_no_seat` (funds recorded, access denied, red admin exception; refund handled manually through the existing bank workflow, action "mark refunded" is audited). |
| Webhook replay / out-of-order | Same RPC → no-op. |
| Invalid signature | Existing rails reject; no academy state change. |
| Offer retired / batch unpublished mid-flight | Payment at enrolment-time rules (snapshot honoured); catalogue hides offer; confirmed learners keep access. |
| Re-enrolment (active) | 409 "go to classroom". |
| Terms version bumped mid-flow | 409; re-present checkbox. |
| Offline storefront | Cached overview + stale banner; enrol CTA disabled with explanation — never a stale "open" the server rejects. |
| Double-tap | Client payment lock (prototype pattern) + server unique idempotency key. |

## 9. Testing & acceptance gates

1. **Migration**: new version strictly above `20271800000000`; `check-migration-versions.sh` green; isolated-Postgres replay script proving: cap blocks second confirmation, double-confirm no-op, flagged mismatch approves nothing, `captured_no_seat` recorded. Guards mutation-proved (each goes red once when deliberately broken).
2. **BFF units (vitest, existing `fakeDb` pattern)**: offer validation combinations; price snapshot immutability; idempotency replay; unique active-enrolment refusal; verify timeout → pending.
3. **Golden path**: `tests/unit/golden-path/academy-direct-enrol.spec.ts` — full-pay → verify → `approved` → learning gate opens → receipt visible; instalments → first payment confirms + plan materialises; pending → webhook confirms exactly once.
4. **Web E2E (Playwright, mocked gateway per `acad-006` pattern)**: browse → offer → terms → checkout → each result state; unpublished offer invisible; application flow regression-clean.
5. **Mobile**: typecheck, existing academy e2e spec, Playwright-on-Expo-web click-through of every restyled screen (screenshots inspected). Mobile JS ships via app build/OTA, not CI (EAS lane disabled) — stated, not worked around.
6. **Design QA**: contrast of sub-theme at text sizes, 44px targets, reduced motion.
7. **Release gate**: staging migration + full suite green before production; **definition of done = sandbox Paystack end-to-end**; live-money behaviour unclaimed until one real low-value payment is run by the owner; deliverable includes the integration-status matrix (built / reused / sandbox-tested / live-tested / deferred).

## 10. Invariants inherited from the academy plane

- Naira amounts in academy tables; kobo only at the gateway boundary; server re-verifies reference **and** amount.
- Retire-never-delete for offers (FK RESTRICT from enrolments; unchecked history must never 500).
- One catalogue read per public request; degraded fallback banners, not whitelists.
- Existing application pricing (per-format `academy_pricing_formats`) untouched; direct offers carry their own snapshot price and do not reuse or mutate format rows.
- Admin reads that must see inactive rows use `includeInactive: true`.

## 11. References

- Prototype: `Spotlight_Film_Academy_Signature_Studio/` (App.js design source; `docs/INTEGRATION.md` §3 contracts; `docs/Development_Prompt.md` §8 payment workflow — its reservation steps intentionally simplified per D6).
- Existing code this builds on: `frontend-web/src/lib/payments/academy-checkout.ts`, `src/server/payments/academy-tuition-fulfil.ts`, `app/api/academy/apply`, `app/api/admin/academy/batches`, `mobile-app/reactnative/app/film-academy/*`, `src/features/filmAcademy/{api,types,payments}.ts`, `frontend-admin/app/admin/academy/film/page.tsx`.
- Schema precedent: `supabase/migrations/20271800000000_academy_pricing_formats.sql` (retire-never-delete), `20260603100000_academy_batch_fee_config.sql` (fee vocabulary), `20261219000000_academy_batch_interest_areas.sql` (batch × area join).
