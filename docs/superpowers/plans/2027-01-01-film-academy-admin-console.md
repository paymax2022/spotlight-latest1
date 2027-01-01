# Film Academy — Admin Console (Direct enrolment tab) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to execute this plan task-by-task. Every step is grounded in files read on `main` at HEAD `2e9d97c4f`; re-verify line anchors before editing — the checkout is shared and dirty.

**Goal:** Give the Film Academy operator the "Direct enrolment" tab from spec §7 — publish/retire direct offers, watch seats and confirmed revenue, clear the paid-checkout exception queue — and tag self-enrolled learners in Applications as `self_service`.

**Architecture:** The data plane stays where Plan 1 put it: `academy_direct_offers` / `academy_self_enrolments` (service_role-only, migration `20273300000000`) plus the pure rule module `frontend-web/src/server/services/academy/directEnrol.ts`. This plan adds four BFF route files under `frontend-web/app/api/admin/academy/`, one security-definer RPC and two refund columns in new migrations, seven PATH-A functions in `frontend-admin/src/services/filmAcademyAdminService.ts`, and one tab in `frontend-admin/app/admin/academy/film/page.tsx`. Money stays NAIRA in these tables end to end; kobo exists only at the Paystack boundary.

**Tech Stack:** Postgres (plpgsql), Next.js App Router route handlers (this version needs `await ctx.params`), Supabase service-role client, vitest (`fakeDb`), Playwright 1.65.2, React (frontend-admin :3001).

**Spec:** `docs/superpowers/specs/2026-12-31-film-academy-signature-studio-design.md` §5, §7 (lines 141–149), §8, §9, §10. Inputs research: `docs/superpowers/research/2027-01-01-plan2-admin-console-inputs.md`.

**Execution lane:** main checkout `/Users/paymax/Documents/spotlight/main`. Do NOT enter or modify `.worktrees/academy-storefront` (reviewer gates run there). Commit per task with explicit `git add` paths only — never `-A`.

**Base state (read this before Task 1):** every contract in the Landed-contracts table exists on `main`. Plan 2 does NOT depend on Plan 3 landing first, and two things that exist only on the storefront branch must not be assumed here: `PublicDirectOffer.termsVersion` (added by storefront Task 1 to the *public* catalogue payload) and the storefront UI files. The console reads and writes `terms_version` off `academy_direct_offers` directly — the column has existed since `20273300000000` — so the offer form works from `main` alone. If the storefront branch lands before this plan runs, re-verify every line anchor in the Landed-contracts table and in the file map; the storefront touched `directEnrol.ts` and both `academy-direct` suites, so those numbers move.

## Spec correction this plan implements

Spec §5 line 117 says admin console traffic may go through the Go catch-all
`frontend-web/app/api/academy/admin/[...path]/route.ts`. That is wrong for this
surface: that route is guarded only by `requireRequestUser` (a logged-in user,
any role), not by RBAC. **Ruling R1: no admin academy route in this plan may go
through the Go catch-all.** Every admin route below is a first-class
`app/api/admin/academy/**` handler that starts with
`await assertAdminPermission(request, 'programs:manage')` — the same seam
`settings/route.ts:9` and `interest-areas/route.ts:100` use.

## Global Constraints

- Academy money is stored in whole NAIRA (`numeric(12,2)`); kobo conversion happens ONLY at the Paystack gateway boundary (×100 there, never here). `formatNaira` from `_ui.tsx:233` divides by 100 and must NOT be used for academy rows — use the page-local `naira()` (`film/page.tsx:51`).
- The server re-verifies BOTH the reference AND the amount against the offer row on every enrolment mutation; a client-sent price is never trusted.
- One catalogue read per public request (Plan 1 invariant; admin reads are per-request but must not fan out into N+1 batch reads — batch metadata comes from the already-loaded `listBatches()` result).
- Retire, never delete: there is NO DELETE route for offers or enrolments anywhere in this plan. `is_active = false` is the only retirement.
- Admin reads pass `includeInactive: true` semantics — retired offers must appear in the admin list (spec §7 "active/retired toggle"); public reads keep filtering them out (`listPublicDirectOffers`, unchanged).
- Degraded reads render a "not provisioned" banner, never a 500 and never a blank tab (pattern: `film/page.tsx:1376` flag + `:1459-1467` banner markup).
- `programs:manage` authorization on EVERY admin handler added here, via `assertAdminPermission` from `@/src/server/admin/auth` (roles come from `public.user_roles → public.roles.slug`, fail-closed).
- Vitest for frontend-web runs with `--no-file-parallelism` ALWAYS (shared env between route suites): `npx vitest run tests/unit/academy-direct --no-file-parallelism`.
- New migrations number strictly above `20273300000001` and each filename's leading 14-digit version must be unique — enforced by `scripts/ci/check-migration-versions.sh` (wired at `.github/workflows/ci.yml:235`).
- `frontend-web` code must not introduce `alert()` / `confirm()` (stated repo convention; there is no lint gate for it — reviewers enforce). `frontend-admin` tolerates `window.confirm` (precedent: `film/page.tsx:496`).
- No admin route may go through the Go catch-all `app/api/academy/admin/[...path]/route.ts` (see correction above).
- Every offer create/update/retire and enrolment state/refund action writes an audit event with before/after; an audit persistence failure is non-fatal but must surface as a notice, never a silent success claim (`audit.ts:57-63` swallows write failures by design).

## Landed contracts this plan builds on

| Contract | Where | Shape used here |
|---|---|---|
| `directOfferState(offer, now)` | `frontend-web/src/server/services/academy/directEnrol.ts:46` | `'scheduled' \| 'open' \| 'closed' \| 'retired'` |
| `validateOfferInput(input): string[]` | same file `:82` | pure, returns error strings; extended in Task 3 |
| `OfferInput` | same file `:38` | camelCase fields; extended with `batchStartDate`, `batchAreaSlugs` |
| `EnrolmentStatus` | same file `:21` | includes `flagged`, `captured_no_seat` |
| `settleSelfEnrolment(db, id)` | same file `:393` | wraps `confirm_direct_enrolment` RPC — NOT reused by admin routes (admin never force-pays) |
| `createAdminClient()` | `frontend-web/src/lib/supabase/server.ts:60` | service-role; the only client admin routes use |
| `assertAdminPermission(request, p)` | `frontend-web/src/server/admin/auth.ts:49` | Bearer token or `x-admin-key`; returns `{ role, actorId }` |
| `addAuditEvent(input)` | `frontend-web/src/server/admin/audit.ts:44` | synchronous, fire-and-forget persist, swallow-on-failure |
| `successResponse` / `errorResponse` / `handleApiError` / `ApiError` | `frontend-web/src/lib/api/responses.ts:18,40,44` | response envelope `{ success, ... }` / `{ success:false, error }` |
| Validator getters | `frontend-web/src/lib/validation/academy.ts:54-79` | private `getString/getOptionalString/getNumber`; throw `new ApiError(msg, 400)` |
| Audited PATCH precedent | `frontend-web/app/api/admin/academy/pricing-formats/[key]/route.ts:186-208` | read `oldValue` BEFORE write, then `addAuditEvent` |
| Dynamic-param idiom | `frontend-web/app/api/admin/academy/applications/[id]/route.ts:13` | `ctx: { params: Promise<{ id: string }> }`, `const params = await ctx.params;` before try |
| PATH-A service | `frontend-admin/src/services/filmAcademyAdminService.ts` | `call<T>()` :201, `const B = '/api/admin/academy'` :213, file ends :1251 |
| Kit | `frontend-admin/app/admin/academy/_ui.tsx` | `Badge` :86 (fallback tone), `Card` :103, `Kpi` :117, `StateBlock` :168, style fns :12-20, `fmtDate` :223 |
| fakeDb harness | `frontend-web/tests/unit/academy/fakeDb.ts` | chainable, `failing` tables degrade, `setRpc`, numeric-only `order()` |
| Replay proof | `scripts/academy-direct-enrolment-replay.sh` | one `begin; … rollback;` against `postgres://postgres:postgres@127.0.0.1:54322/postgres` |

## File map

| Action | Path | Why |
|---|---|---|
| Create | `supabase/migrations/20273300000002_academy_self_enrolment_refund_flags.sql` | R5 refund annotation columns |
| Create | `supabase/migrations/20273300000003_academy_admin_state_rpc_and_seat_floor.sql` | R4 the single new RPC + R3 the atomic seat-floor trigger |
| Modify | `frontend-web/src/server/services/academy/directEnrol.ts` | extend `OfferInput` + `validateOfferInput` (R3) |
| Modify | `frontend-web/src/lib/validation/academy.ts` | offer/enrolment body parsers (R1) |
| Create | `frontend-web/app/api/admin/academy/direct-offers/route.ts` | GET list (incl. retired) + POST create |
| Create | `frontend-web/app/api/admin/academy/direct-offers/[id]/route.ts` | PATCH update / retire (no DELETE) |
| Create | `frontend-web/app/api/admin/academy/self-enrolments/route.ts` | GET exception queue + paid list |
| Create | `frontend-web/app/api/admin/academy/self-enrolments/[id]/route.ts` | PATCH state action + refund annotation |
| Modify | `frontend-web/app/api/admin/academy/applications/route.ts` | R7: add `selected_options` to select (:15) |
| Modify | `frontend-admin/src/services/filmAcademyAdminService.ts` | 7 new functions appended after :1251 |
| Modify | `frontend-admin/app/admin/academy/_ui.tsx` | badge tones `flagged`, `captured_no_seat`, `self_service` |
| Modify | `frontend-admin/app/admin/academy/film/page.tsx` | new tab, DirectTab, ExceptionsPanel, self_service badge, terms default |
| Create | `frontend-web/tests/unit/academy-direct/validate-offer-input.spec.ts` | pure validation TDD |
| Create | `frontend-web/tests/unit/academy-direct/admin-direct-offers-route.spec.ts` | read/write route tests |
| Create | `frontend-web/tests/unit/academy-direct/admin-self-enrolments-route.spec.ts` | queue + RPC + refund tests |
| Create | `frontend-web/tests/e2e/academy/acad-008-admin-direct-enrolment.spec.ts` | admin console E2E |
| Create | `scripts/academy-admin-state-replay.sh` | isolated-Postgres proof for the new RPC |
| Modify | `docs/devops/deployment-matrix.md` | note the two new migrations (gate task) |

---

### Task 1: Refund-flag columns migration

**Files:**
- Create: `supabase/migrations/20273300000002_academy_self_enrolment_refund_flags.sql`

**Interfaces:**
- Consumes: `public.academy_self_enrolments` as created in `20273300000000` (status CHECK already allows all six states; `updated_at` trigger exists).
- Produces: nullable `refunded_at timestamptz`, `refunded_by text` on `academy_self_enrolments` — read/written only by the service-role BFF (RLS unchanged: table grants stay service_role-only).

- [ ] **Step 1: Write the migration.** R5: "mark refunded" is an AUDIT-ONLY annotation — zero money movement, `status` stays truthful.

```sql
-- supabase/migrations/20273300000002_academy_self_enrolment_refund_flags.sql
-- Plan 2 R5: "mark refunded" in the admin console is an annotation, not a
-- payment. The refund itself happens in the Paystack dashboard; these columns
-- record WHO marked it and WHEN so the exception queue stops re-showing a
-- settled case. status deliberately does NOT gain a 'refunded' value: money
-- truth lives in the rails, and roster consequences of a refund are a named
-- follow-up outside this plan.

alter table public.academy_self_enrolments
  add column if not exists refunded_at timestamptz,
  add column if not exists refunded_by text;

comment on column public.academy_self_enrolments.refunded_at is
  'Operator annotation only — no gateway refund was performed by this system.';
```

- [ ] **Step 2: Verify uniqueness of the version alone** (that is what `schema_migrations` keys on): `bash scripts/ci/check-migration-versions.sh` must pass. Do NOT apply to any shared DB from this session; local replay happens in Task 12.

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/20273300000002_academy_self_enrolment_refund_flags.sql
git commit -m "feat(academy): refund annotation columns on academy_self_enrolments (plan 2 R5)"
```

### Task 2: `admin_set_self_enrolment_state` RPC + the atomic seat-floor trigger

**Files:**
- Create: `supabase/migrations/20273300000003_academy_admin_state_rpc_and_seat_floor.sql`

**Interfaces:**
- Consumes: `academy_self_enrolments` (rows + status CHECK from `20273300000000`, including its `offer_id` FK), `academy_direct_offers.capacity` (nullable, `> 0` CHECK), `public.set_updated_at()` trigger already attached.
- Produces: `public.admin_set_self_enrolment_state(p_enrolment_id uuid, p_to text, p_actor text, p_reason text) → text` returning exactly one of `'moved' | 'paid_terminal' | 'noop' | 'not_found' | 'bad_to'`. Service-role EXECUTE only. Task 6's PATCH route is its only caller.
- Produces (R3): row trigger `academy_direct_offers_seat_floor` (BEFORE UPDATE on `academy_direct_offers`) that raises SQLSTATE `23P01` with the paid count in the message when an edit would set `capacity` BELOW the count of `paid` enrolments for that offer. Task 6's PATCH maps `23P01` → 409 and relays that message; Task 13 proves the ordering against a real Postgres.

- [ ] **Step 1: Write the RPC.** R4 is exhaustive: allowed transitions are ONLY `pending→expired`, `expired→pending`, `flagged→pending`, `flagged→expired`. Anything touching `paid` or `captured_no_seat` (either side) returns `paid_terminal` without writing. There is no un-enrol and no decline path — that ruling also closes the research gap "expired has no writer": THIS rpc is the writer.

```sql
-- supabase/migrations/20273300000003_academy_admin_state_rpc_and_seat_floor.sql
-- Plan 2 R4: the ONE new security-definer RPC of this plan, service_role only.
-- The admin console may nudge a checkout inside the non-money part of the
-- state machine and nothing else:
--   pending -> expired      (operator gives up on a stale started-checkout)
--   expired -> pending      (learner asked to retry)
--   flagged -> pending      (exception cleared, checkout reopened)
--   flagged -> expired      (exception closed for good)
-- 'paid' and 'captured_no_seat' are terminal FOR THE ADMIN: money states move
-- only through confirm_direct_enrolment / the webhook rail, never a console
-- button. Idempotent: already in p_to answers 'noop'. Audit lives in
-- admin_audit_logs (written by the BFF); a compact row here survives even if
-- the fire-and-forget audit insert is swallowed (audit.ts:57-63).

create or replace function public.admin_set_self_enrolment_state(
  p_enrolment_id uuid,
  p_to text,
  p_actor text,
  p_reason text
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
begin
  if p_to not in ('pending','expired','flagged') then
    return 'bad_to';
  end if;

  select status into v_status from public.academy_self_enrolments
    where id = p_enrolment_id for update;
  if not found then return 'not_found'; end if;

  if v_status in ('paid','captured_no_seat') or p_to in ('paid','captured_no_seat') then
    return 'paid_terminal';
  end if;

  if v_status = p_to then return 'noop'; end if;

  if not ((v_status = 'pending' and p_to = 'expired')
       or (v_status = 'expired' and p_to = 'pending')
       or (v_status = 'flagged' and p_to in ('pending','expired'))) then
    -- failed is owned by the retry path; anything else is not an admin move.
    return 'paid_terminal';
  end if;

  update public.academy_self_enrolments
     set status = p_to, updated_at = now()
   where id = p_enrolment_id;

  insert into public.academy_self_enrolment_state_moves
    (enrolment_id, from_status, to_status, actor, reason)
  values
    (p_enrolment_id, v_status, p_to, coalesce(nullif(p_actor,''),'unknown'), p_reason);

  return 'moved';
end $$;

create table if not exists public.academy_self_enrolment_state_moves (
  id bigint generated always as identity primary key,
  enrolment_id uuid not null references public.academy_self_enrolments(id) on delete cascade,
  from_status text not null,
  to_status text not null,
  actor text not null,
  reason text,
  moved_at timestamptz not null default now()
);
alter table public.academy_self_enrolment_state_moves enable row level security;
revoke all on public.academy_self_enrolment_state_moves from public, anon, authenticated;
grant all on public.academy_self_enrolment_state_moves to service_role;

revoke all on function public.admin_set_self_enrolment_state(uuid,text,text,text)
  from public, anon, authenticated;
grant execute on function public.admin_set_self_enrolment_state(uuid,text,text,text)
  to service_role;
```

Note the ordering trap the DDL above already respects: the helper table is created before the function body executes for the first time, and both grants mirror `20273300000000`'s revoke-then-grant-service_role pattern verbatim.

- [ ] **Step 2: Add the seat-floor trigger to the SAME file.** R3 is a database rule, not a route courtesy — see the block comment for why a BFF "count then UPDATE" cannot express it.

```sql
-- Plan 2 R3: an offer's capacity may never be lowered below what is ALREADY
-- PAID. Enforced here rather than in the route because the route cannot be
-- made atomic: `SELECT count(*) … ` and `UPDATE academy_direct_offers …` are
-- two statements, and a learner whose `confirm_direct_enrolment` commits
-- between them leaves the offer permanently oversold — the count the operator
-- was shown was true for a millisecond and the written capacity is now a lie.
--
-- Why a BEFORE UPDATE trigger closes it: this UPDATE holds the offer row's
-- lock for its whole statement, and `confirm_direct_enrolment` takes `SELECT
-- … FOR UPDATE` on the SAME row (20273300000001:38-39) before it counts paid
-- seats. The two writers therefore serialise on that row: whichever commits
-- second re-counts after the first one's write is visible, so no interleaving
-- can produce capacity < paid. Lock order stays enrolment -> offer on the
-- confirm side and offer only on this side (the count is a plain SELECT, it
-- takes no row locks), so there is no cycle to deadlock.
--
-- `23P01` (exclude_violation) is deliberate: this table has no exclusion
-- constraints, so the code is unambiguous for the caller, and unlike
-- `23514` it can never be confused with a table CHECK by whoever reads the
-- error later. The message is operator-facing and names the count.
create or replace function public.academy_direct_offers_seat_floor() returns trigger
language plpgsql
as $$
declare
  v_paid integer;
begin
  -- null capacity = uncapped offer; unchanged capacity = nothing to police
  -- (retiring an offer, editing price or windows must not be blocked here).
  if NEW.capacity is null or NEW.capacity = OLD.capacity then
    return NEW;
  end if;

  select count(*) into v_paid
    from public.academy_self_enrolments
   where offer_id = NEW.id and status = 'paid';

  if NEW.capacity < v_paid then
    raise exception 'capacity cannot go below the % seat%s already paid',
      v_paid,
      case when v_paid = 1 then '' else 's' end
      using errcode = '23P01';
  end if;

  return NEW;
end $$;

drop trigger if exists academy_direct_offers_seat_floor on public.academy_direct_offers;
create trigger academy_direct_offers_seat_floor
  before update on public.academy_direct_offers
  for each row execute function public.academy_direct_offers_seat_floor();

-- A trigger function is invoked by the engine, not by a client, so no EXECUTE
-- grant is needed; revoking keeps the function out of the anon surface.
revoke all on function public.academy_direct_offers_seat_floor()
  from public, anon, authenticated;
```

Two consequences an executor must not "fix": the trigger fires for EVERY writer of `academy_direct_offers.capacity`, including a future admin RPC or a manual `psql` edit — that is the point. And it is NOT security definer: it runs as the invoking role, which already holds the `service_role` grant from `20273300000000`, so it adds no privilege surface.

- [ ] **Step 3:** `bash scripts/ci/check-migration-versions.sh`.
- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/20273300000003_academy_admin_state_rpc_and_seat_floor.sql
git commit -m "feat(academy): admin state RPC + atomic direct-offer seat floor (plan 2 R3/R4)"
```

### Task 3: Extend pure `validateOfferInput` (TDD)

**Files:**
- Modify: `frontend-web/src/server/services/academy/directEnrol.ts` (`OfferInput` :38-44, `validateOfferInput` :82-111)
- Test: `frontend-web/tests/unit/academy-direct/validate-offer-input.spec.ts` (append to existing file? No — that file exists at 86 lines covering current rules; add cases INSIDE its `describe('validateOfferInput')` block)

**Interfaces:**
- Consumes: nothing new.
- Produces: `OfferInput.batchStartDate?: string | null` and `OfferInput.batchAreaSlugs?: string[]` (supplied by the ROUTE after reading the batch — the service stays DB-free, R3), plus two new error strings: `'enrol_closes_at must be on or before the batch start date'` and `'area_slug is not offered by this batch'`.

- [ ] **Step 1: Write failing cases** in `frontend-web/tests/unit/academy-direct/direct-enrol-helpers.spec.ts` (its `validateOfferInput` describe block already imports the function at line 4):

```ts
  it('refuses a window closing after training starts', () => {
    const errs = validateOfferInput({
      batchId: 'b1', areaSlug: 'directing',
      enrolClosesAt: '2027-03-01T00:00:00Z',
      fullPayPriceNgn: 50000,
      batchStartDate: '2027-02-15',
      batchAreaSlugs: ['directing'],
    });
    expect(errs).toContain('enrol_closes_at must be on or before the batch start date');
  });
  it('refuses an area the batch does not offer', () => {
    const errs = validateOfferInput({
      batchId: 'b1', areaSlug: 'cinematography',
      fullPayPriceNgn: 50000,
      batchAreaSlugs: ['directing', 'acting'],
    });
    expect(errs).toContain('area_slug is not offered by this batch');
  });
  it('skips area check when the route could not supply the list', () => {
    // batchAreaSlugs undefined = the route declined to assert knowledge;
    // absence of the field must never fabricate a refusal.
    const errs = validateOfferInput({ batchId: 'b1', areaSlug: 'x', fullPayPriceNgn: 50000 });
    expect(errs).toEqual([]);
  });
```

- [ ] **Step 2: Run red:** `cd frontend-web && npx vitest run tests/unit/academy-direct --no-file-parallelism` (expect the two new cases to fail).

- [ ] **Step 3: Implement.** In `directEnrol.ts`, extend the type at :38 and append checks before `return errors;` at :110:

```ts
export interface OfferInput {
  batchId?: string; areaSlug?: string;
  enrolOpensAt?: string | null; enrolClosesAt?: string | null;
  capacity?: number | null; fullPayPriceNgn?: number | string | null;
  allowInstalments?: boolean; instalmentsCount?: number | null;
  feeFrequency?: string | null; feeStartOffsetDays?: number | null;
  /** Route-supplied facts about the batch (never read inside this module). */
  batchStartDate?: string | null;
  batchAreaSlugs?: string[];
}
```

```ts
  // Plan 2 R3 — window vs training start. Equal is allowed: a window that
  // closes exactly when day 1 begins is intentional, not a typo.
  if (input.enrolClosesAt && input.batchStartDate &&
      new Date(input.enrolClosesAt) > new Date(`${input.batchStartDate}T23:59:59`)) {
    errors.push('enrol_closes_at must be on or before the batch start date');
  }
  if (input.batchAreaSlugs && input.areaSlug && !input.batchAreaSlugs.includes(input.areaSlug)) {
    errors.push('area_slug is not offered by this batch');
  }
  return errors;
```

- [ ] **Step 4: Run green** (same command). Also `npx tsc --noEmit` in `frontend-web`.
- [ ] **Step 5: Commit**

```bash
git add frontend-web/src/server/services/academy/directEnrol.ts frontend-web/tests/unit/academy-direct/direct-enrol-helpers.spec.ts
git commit -m "feat(academy): validateOfferInput learns batch-window and area rules (plan 2 R3)"
```

### Task 4: Offer body parsers in `validation/academy.ts` (TDD-lite)

**Files:**
- Modify: `frontend-web/src/lib/validation/academy.ts` (append after `parseAcademyBatchMutationInput`, file currently ends at :267)
- Test: covered through the route specs in Task 5/6 (parsers are pure; a dedicated spec would duplicate those assertions).

**Interfaces:**
- Consumes: private getters already in the file (`getString` :54, `getOptionalString` :58, `getNumber` :62), `ApiError` from `@/lib/api/responses` (import at :1 — note this file imports `@/lib/...`, routes import `@/src/lib/...`; both resolve).
- Produces: `parseDirectOfferCreateInput(body): DirectOfferCreateInput`, `parseDirectOfferUpdateInput(body): DirectOfferUpdateInput`, `parseSelfEnrolmentActionInput(body): SelfEnrolmentActionInput` — consumed by Tasks 5-6.

- [ ] **Step 1: Add types + parsers.** Mirrors the existing parser idiom exactly (throw `new ApiError(msg, 400)`; trim strings; NaN checks via `Number.isFinite`). Prices are naira with kobo precision because the column is `numeric(12,2)` (same rule as `parseFee` in `interest-areas/route.ts:46-50`).

```ts
// ── Plan 2: direct-offer admin surface ─────────────────────────────────────

export type DirectOfferCreateInput = {
  batchId: string; areaSlug: string;
  enrolOpensAt: string | null; enrolClosesAt: string | null;
  capacity: number | null; fullPayPriceNgn: number;
  allowInstalments: boolean; instalmentsCount: number | null;
  feeFrequency: string | null; feeStartOffsetDays: number;
  termsVersion: string | null;
};

/** An ISO date-time or null; '' means null (the form's "no limit" state). */
function getNullableIso(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  const s = getString(value);
  const t = Date.parse(s);
  if (!s || Number.isNaN(t)) throw new ApiError(`${field} must be a valid date-time`, 400);
  return new Date(t).toISOString();
}

function getNullablePositiveInt(value: unknown, field: string): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = getNumber(value);
  if (!Number.isInteger(n) || n <= 0) throw new ApiError(`${field} must be a positive integer`, 400);
  return n;
}

export function parseDirectOfferCreateInput(body: unknown): DirectOfferCreateInput {
  if (!body || typeof body !== 'object') throw new ApiError('Invalid request body', 400);
  const s = body as Record<string, unknown>;

  const batchId = getString(s.batchId);
  const areaSlug = getString(s.areaSlug);
  if (!batchId) throw new ApiError('batchId is required', 400);
  if (!areaSlug) throw new ApiError('areaSlug is required', 400);

  const price = getNumber(s.fullPayPriceNgn);
  if (!Number.isFinite(price) || price <= 0) {
    throw new ApiError('full_pay_price_ngn must be greater than 0', 400);
  }
  if (Math.round(price * 100) / 100 !== price) {
    throw new ApiError('full_pay_price_ngn supports at most two decimal places', 400);
  }

  const allowInstalments = s.allowInstalments === true;
  const offset = s.feeStartOffsetDays === undefined || s.feeStartOffsetDays === null || s.feeStartOffsetDays === ''
    ? 0
    : getNumber(s.feeStartOffsetDays);
  if (!Number.isInteger(offset) || offset < 0) {
    throw new ApiError('fee_start_offset_days must be 0 or greater', 400);
  }

  return {
    batchId,
    areaSlug,
    enrolOpensAt: getNullableIso(s.enrolOpensAt, 'enrol_opens_at'),
    enrolClosesAt: getNullableIso(s.enrolClosesAt, 'enrol_closes_at'),
    capacity: getNullablePositiveInt(s.capacity, 'capacity'),
    fullPayPriceNgn: price,
    allowInstalments,
    instalmentsCount: allowInstalments ? getNullablePositiveInt(s.instalmentsCount, 'instalments_count') : null,
    feeFrequency: allowInstalments ? (getOptionalString(s.feeFrequency) || null) : null,
    feeStartOffsetDays: offset,
    termsVersion: getOptionalString(s.termsVersion) || null,
  };
}

/** PATCH: every field optional; `is_active` false retires (there is no delete). */
export type DirectOfferUpdateInput = Partial<DirectOfferCreateInput> & { isActive?: boolean };

export function parseDirectOfferUpdateInput(body: unknown): DirectOfferUpdateInput {
  if (!body || typeof body !== 'object') throw new ApiError('Invalid request body', 400);
  const s = body as Record<string, unknown>;
  const out: DirectOfferUpdateInput = {};
  if ('batchId' in s) out.batchId = getString(s.batchId);
  if ('areaSlug' in s) out.areaSlug = getString(s.areaSlug);
  if ('enrolOpensAt' in s) out.enrolOpensAt = getNullableIso(s.enrolOpensAt, 'enrol_opens_at');
  if ('enrolClosesAt' in s) out.enrolClosesAt = getNullableIso(s.enrolClosesAt, 'enrol_closes_at');
  if ('capacity' in s) out.capacity = getNullablePositiveInt(s.capacity, 'capacity');
  if ('fullPayPriceNgn' in s) {
    const price = getNumber(s.fullPayPriceNgn);
    if (!Number.isFinite(price) || price <= 0) throw new ApiError('full_pay_price_ngn must be greater than 0', 400);
    out.fullPayPriceNgn = price;
  }
  if ('allowInstalments' in s) out.allowInstalments = s.allowInstalments === true;
  if ('instalmentsCount' in s) out.instalmentsCount = getNullablePositiveInt(s.instalmentsCount, 'instalments_count');
  if ('feeFrequency' in s) out.feeFrequency = getOptionalString(s.feeFrequency) || null;
  if ('feeStartOffsetDays' in s) {
    const offset = getNumber(s.feeStartOffsetDays);
    if (!Number.isInteger(offset) || offset < 0) throw new ApiError('fee_start_offset_days must be 0 or greater', 400);
    out.feeStartOffsetDays = offset;
  }
  if ('termsVersion' in s) out.termsVersion = getOptionalString(s.termsVersion) || null;
  if ('isActive' in s) out.isActive = s.isActive === true;
  if (Object.keys(out).length === 0) throw new ApiError('Nothing to update', 400);
  return out;
}

/** The exception-queue action (R4/R5): state move OR refund annotation. */
export type SelfEnrolmentActionInput =
  | { action: 'setState'; to: 'pending' | 'expired' | 'flagged'; reason?: string }
  | { action: 'markRefunded'; reason?: string };

export function parseSelfEnrolmentActionInput(body: unknown): SelfEnrolmentActionInput {
  if (!body || typeof body !== 'object') throw new ApiError('Invalid request body', 400);
  const s = body as Record<string, unknown>;
  const action = getString(s.action);
  const reason = getOptionalString(s.reason) || undefined;
  if (action === 'markRefunded') return { action, reason };
  if (action === 'setState') {
    const to = getString(s.to);
    if (to !== 'pending' && to !== 'expired' && to !== 'flagged') {
      throw new ApiError("to must be 'pending', 'expired' or 'flagged'", 400);
    }
    return { action, to, reason };
  }
  throw new ApiError("action must be 'setState' or 'markRefunded'", 400);
}
```

- [ ] **Step 2:** `cd frontend-web && npx tsc --noEmit`.
- [ ] **Step 3: Commit**

```bash
git add frontend-web/src/lib/validation/academy.ts
git commit -m "feat(academy): offer and enrolment-action body parsers (plan 2 R1)"
```

### Task 5: Admin read routes — offers list + exception queue

**Files:**
- Create: `frontend-web/app/api/admin/academy/direct-offers/route.ts` (GET only here; POST lands in Task 6 in the same file)
- Create: `frontend-web/app/api/admin/academy/self-enrolments/route.ts` (GET only here)
- Modify: `frontend-web/app/api/admin/academy/applications/route.ts` (:15 select — R7, tiny enough to ride along)
- Test: Create `frontend-web/tests/unit/academy-direct/admin-direct-offers-route.spec.ts`

**Interfaces:**
- Consumes: `assertAdminPermission(request, 'programs:manage')`, `createAdminClient()`, `directOfferState` (:46), `successResponse/errorResponse/handleApiError`, `tryGetTrainingFormats` NOT needed here.
- Produces:
  - `GET /api/admin/academy/direct-offers` → `{ success, offers: AdminDirectOffer[], degraded }` where `AdminDirectOffer = DirectOfferRow & { windowState: DirectOfferState, seatsUsed: number, confirmedRevenueNgn: number, seatsLeft: number | null }` — includes retired rows (R10).
  - `GET /api/admin/academy/self-enrolments?status=&offerId=` → `{ success, enrolments: Array<SelfEnrolmentRow & { refunded_at, refunded_by, learner: { full_name, email } | null, offer_batch_id: string | null }>, degraded }` — default filter = the exception set (`failed`,`expired`,`flagged`,`captured_no_seat`) plus paid when `status=paid`.
  - Applications GET now also returns `selected_options` per row (R7).

- [ ] **Step 1: Write the failing route tests** using the shared harness. Mock trio follows `tests/unit/academy/pricing-formats-admin.spec.ts:19-21`; client mock follows `academy-direct/enrol-route.spec.ts:5`.

```ts
// frontend-web/tests/unit/academy-direct/admin-direct-offers-route.spec.ts
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fakeDb } from '../academy/fakeDb';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => h.db }));
vi.mock('@/src/server/admin/auth', () => ({
  assertAdminPermission: vi.fn(async () => ({ role: 'super_admin', actorId: 'admin-1' })),
}));
vi.mock('@/src/server/admin/audit', () => ({ addAuditEvent: vi.fn() }));

import { GET as listOffers } from '@/app/api/admin/academy/direct-offers/route';
import { GET as listQueue } from '@/app/api/admin/academy/self-enrolments/route';
import { assertAdminPermission } from '@/src/server/admin/auth';

const req = (url: string) => new Request(`http://localhost${url}`);

const OFFER_COLS = {
  id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
  enrol_opens_at: '2027-01-01T00:00:00Z', enrol_closes_at: '2027-02-01T00:00:00Z',
  capacity: 2, full_pay_price_ngn: '50000.00', allow_instalments: false,
  instalments_count: null, fee_frequency: null, fee_start_offset_days: 0, terms_version: 'v2',
};

describe('GET /api/admin/academy/direct-offers', () => {
  beforeEach(() => vi.mocked(assertAdminPermission).mockClear());

  it('requires programs:manage', async () => {
    h.db = fakeDb({});
    await listOffers(req('/api/admin/academy/direct-offers'));
    expect(assertAdminPermission).toHaveBeenCalledWith(expect.any(Request), 'programs:manage');
  });

  it('lists RETIRED offers with computed window state and seat math', async () => {
    h.db = fakeDb({
      academy_direct_offers: [
        { ...OFFER_COLS },
        { ...OFFER_COLS, id: 'o2', area_slug: 'acting', is_active: false },
      ],
      academy_self_enrolments: [
        { id: 'e1', offer_id: 'o1', status: 'paid' },
        { id: 'e2', offer_id: 'o1', status: 'pending' },   // not counted
      ],
    });
    const body = await (await listOffers(req('/api/admin/academy/direct-offers'))).json();
    expect(body.degraded).toBe(false);
    const o1 = body.offers.find((o: { id: string }) => o.id === 'o1');
    const o2 = body.offers.find((o: { id: string }) => o.id === 'o2');
    expect(o1.windowState).toBe('open');
    expect(o1.seatsUsed).toBe(1);
    expect(o1.seatsLeft).toBe(1);
    expect(o1.confirmedRevenueNgn).toBe(50000);
    expect(o2.windowState).toBe('retired');
  });

  it('degrades instead of 500 when the table is missing', async () => {
    h.db = fakeDb({}, ['academy_direct_offers']);
    const res = await listOffers(req('/api/admin/academy/direct-offers'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ success: true, offers: [], degraded: true });
  });

  it('degrades when the paid-count read fails (revenue would be fiction)', async () => {
    h.db = fakeDb({ academy_direct_offers: [{ ...OFFER_COLS }] }, ['academy_self_enrolments']);
    const body = await (await listOffers(req('/api/admin/academy/direct-offers'))).json();
    expect(body.degraded).toBe(true);
  });
});

describe('GET /api/admin/academy/self-enrolments', () => {
  it('answers the exception set by default and degrades on failure', async () => {
    h.db = fakeDb({
      academy_self_enrolments: [
        { id: 'x1', offer_id: 'o1', status: 'flagged', application_id: 'a1' },
        { id: 'x2', offer_id: 'o1', status: 'paid', application_id: 'a2' },
      ],
      academy_applications: [
        { id: 'a1', full_name: 'Ada', email: 'ada@example.invalid' },
        { id: 'a2', full_name: 'Bo', email: 'bo@example.invalid' },
      ],
      academy_direct_offers: [{ ...OFFER_COLS }],
    });
    const body = await (await listQueue(req('/api/admin/academy/self-enrolments'))).json();
    expect(body.enrolments.map((e: { id: string }) => e.id)).toEqual(['x1']);
    expect(body.enrolments[0].learner.full_name).toBe('Ada');

    h.db = fakeDb({}, ['academy_self_enrolments']);
    const degraded = await (await listQueue(req('/api/admin/academy/self-enrolments'))).json();
    expect(degraded).toMatchObject({ enrolments: [], degraded: true });
  });
});
```

(The second queue case needs `fakeDb` tables present-but-failing: pass `'academy_self_enrolments'` in `failing` — reads answer `{ data: null, error }`, which is exactly what the route treats as degraded.)

- [ ] **Step 2: Run red:** `cd frontend-web && npx vitest run tests/unit/academy-direct/admin-direct-offers-route.spec.ts --no-file-parallelism` (module-not-found counts as red).

- [ ] **Step 3: Implement `direct-offers/route.ts` GET.** Same degrade philosophy as `listPublicDirectOffers` (:128): ANY failed read ⇒ `degraded: true`, empty list, HTTP 200.

```ts
// frontend-web/app/api/admin/academy/direct-offers/route.ts
// Admin view of the direct-enrolment offer catalogue (spec §7). Unlike the
// public rail this lists RETIRED offers too (R10) and carries the numbers an
// operator adjudicates with: computed window state, seats used vs capacity,
// and confirmed revenue summed from PAID enrolments' snapshots. Every read
// failure answers `degraded` so the console shows its banner instead of a 500
// or an empty tab that looks like "nothing published".
import { errorResponse, handleApiError, successResponse } from '@/src/lib/api/responses';
import { assertAdminPermission } from '@/src/server/admin/auth';
import { createAdminClient } from '@/lib/supabase/server';
import {
  directOfferState,
  type DirectOfferRow,
  type DirectOfferState,
} from '@/src/server/services/academy/directEnrol';

const PERMISSION = 'programs:manage';

export type AdminDirectOffer = DirectOfferRow & {
  windowState: DirectOfferState;
  seatsUsed: number;
  seatsLeft: number | null;
  confirmedRevenueNgn: number;
};

export async function GET(request: Request) {
  try {
    await assertAdminPermission(request, PERMISSION);
    const supabase = createAdminClient();

    const { data: offerRows, error: offersErr } = await supabase
      .from('academy_direct_offers')
      .select('*');
    if (offersErr) return successResponse({ success: true, offers: [], degraded: true });
    const offers = (offerRows ?? []) as unknown as DirectOfferRow[];

    // One supporting read for all rows: paid enrolments carry the money truth
    // (price_snapshot_ngn), never the live offer price.
    const { data: paidRows, error: paidErr } = await supabase
      .from('academy_self_enrolments')
      .select('offer_id, price_snapshot_ngn')
      .eq('status', 'paid');
    if (paidErr) return successResponse({ success: true, offers: [], degraded: true });

    const seats = new Map<string, { count: number; revenue: number }>();
    for (const r of (paidRows ?? []) as unknown as Array<{ offer_id: string; price_snapshot_ngn: number | string }>) {
      const cur = seats.get(r.offer_id) ?? { count: 0, revenue: 0 };
      cur.count += 1;
      cur.revenue += Number(r.price_snapshot_ngn);
      seats.set(r.offer_id, cur);
    }

    const now = new Date();
    const rows: AdminDirectOffer[] = offers.map((o) => {
      const used = seats.get(o.id)?.count ?? 0;
      const capacity = o.capacity == null ? null : Number(o.capacity);
      return {
        ...o,
        windowState: directOfferState(o, now),
        seatsUsed: used,
        seatsLeft: capacity == null ? null : Math.max(0, capacity - used),
        confirmedRevenueNgn: seats.get(o.id)?.revenue ?? 0,
      };
    });
    return successResponse({ success: true, offers: rows, degraded: false });
  } catch (error) {
    return handleApiError(error, 'Failed to load direct offers');
  }
}
```

- [ ] **Step 4: Implement `self-enrolments/route.ts` GET.** Queue statuses come straight from `EnrolmentStatus`; learner identity joins through `application_id` (applications hold name/email; the enrolment's `user_id` has no readable profile without another hop).

```ts
// frontend-web/app/api/admin/academy/self-enrolments/route.ts
// The exception queue spec §7 asks for: checkouts that started but did not
// land — failed, expired, flagged, captured_no_seat — plus the paid roster
// slice (?status=paid) the operator cross-checks against Applications.
// Reads are service-role; authz is programs:manage (R1: never the Go
// catch-all). A table that will not answer degrades to a banner (R9).
import { handleApiError, successResponse } from '@/src/lib/api/responses';
import { assertAdminPermission } from '@/src/server/admin/auth';
import { createAdminClient } from '@/lib/supabase/server';
import type { EnrolmentStatus } from '@/src/server/services/academy/directEnrol';

const PERMISSION = 'programs:manage';
const QUEUE_STATUSES: EnrolmentStatus[] = ['failed', 'expired', 'flagged', 'captured_no_seat'];

export async function GET(request: Request) {
  try {
    await assertAdminPermission(request, PERMISSION);
    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status') as EnrolmentStatus | null;
    const offerId = searchParams.get('offerId');

    const supabase = createAdminClient();
    let q = supabase.from('academy_self_enrolments').select('*');
    q = status ? q.eq('status', status) : q.in('status', QUEUE_STATUSES);
    if (offerId) q = q.eq('offer_id', offerId);
    const { data: rows, error } = await q;
    if (error) return successResponse({ success: true, enrolments: [], degraded: true });

    const enrolments = (rows ?? []) as unknown as Array<Record<string, unknown>>;
    const appIds = Array.from(new Set(enrolments.map((r) => String(r.application_id)).filter(Boolean)));

    let learners = new Map<string, { full_name: string | null; email: string | null }>();
    if (appIds.length > 0) {
      const { data: apps, error: appsErr } = await supabase
        .from('academy_applications')
        .select('id, full_name, email')
        .in('id', appIds);
      if (appsErr) return successResponse({ success: true, enrolments: [], degraded: true });
      learners = new Map(((apps ?? []) as unknown as Array<{ id: string; full_name: string | null; email: string | null }>)
        .map((a) => [a.id, { full_name: a.full_name, email: a.email }]));
    }

    return successResponse({
      success: true,
      degraded: false,
      enrolments: enrolments.map((r) => ({
        ...r,
        learner: learners.get(String(r.application_id)) ?? null,
      })),
    });
  } catch (error) {
    return handleApiError(error, 'Failed to load self-enrolments');
  }
}
```

- [ ] **Step 5: R7 — widen the applications select.** In `applications/route.ts:15` change the select string to include `selected_options` (column exists since migration `20271095000003_academy_area_options.sql:39`; the direct-enrol writer sets `selected_options.direct_offer` per `directEnrol.ts:318-325`):

```ts
      .select('id, full_name, email, phone, status, payment_status, application_fee_paid, created_at, batch_id, areas_of_interest, selected_options, academy_batches(batch_name)')
```

- [ ] **Step 6: Run green** — `npx vitest run tests/unit/academy-direct --no-file-parallelism` (the existing `enrol-route.spec.ts` must stay green; it mocks the same modules).
- [ ] **Step 7: Commit**

```bash
git add frontend-web/app/api/admin/academy/direct-offers/route.ts frontend-web/app/api/admin/academy/self-enrolments/route.ts frontend-web/app/api/admin/academy/applications/route.ts frontend-web/tests/unit/academy-direct/admin-direct-offers-route.spec.ts
git commit -m "feat(academy): admin direct-offers + exception-queue reads, selected_options in applications (plan 2 R1/R7/R9/R10)"
```

### Task 6: Write routes — offer create/update/retire + enrolment actions (TDD)

**Files:**
- Modify: `frontend-web/app/api/admin/academy/direct-offers/route.ts` (append POST)
- Create: `frontend-web/app/api/admin/academy/direct-offers/[id]/route.ts` (PATCH only — NO DELETE export, R3)
- Create: `frontend-web/app/api/admin/academy/self-enrolments/[id]/route.ts` (PATCH)
- Test: Create `frontend-web/tests/unit/academy-direct/admin-self-enrolments-route.spec.ts` and extend `admin-direct-offers-route.spec.ts` with write cases.
- Modify: `frontend-web/tests/unit/academy/fakeDb.ts` — a third optional `writeFailures` argument, so a route test can answer like Postgres does when a trigger rejects a write (Step 0).

**Interfaces:**
- Consumes: Task 4 parsers; Task 3 extended `validateOfferInput`; `addAuditEvent` (`audit.ts:44`); RPC `admin_set_self_enrolment_state` via `supabase.rpc(...)` (fakeDb `setRpc` covers it in tests); `getBatchAreaSlugs(supabase, batchId)` from `@/src/server/services/academy` (`index.ts:251`).
- Produces:
  - `POST /api/admin/academy/direct-offers` → `{ success, offer }` / 400 with joined validation errors / 409 on the batch-area UNIQUE collision naming the retire path.
  - `PATCH /api/admin/academy/direct-offers/{id}` → `{ success, offer }`; capacity lowering below the paid count → 409 whose message contains the paid count (the count comes from the Task 2 trigger, never from a route-side count — R3).
  - `PATCH /api/admin/academy/self-enrolments/{id}` body `{action:'setState',to,reason?}` or `{action:'markRefunded',reason?}` → `{ success, result }` where `result` is the RPC verdict or `'refunded_annotated'`.

- [ ] **Step 0: Teach `fakeDb` to answer a rejected write.** Three lines of the helper, additive — existing callers pass two arguments and are untouched. A trigger refusal is a `{code, message}` error on the WRITE, which the current helper cannot express: its `failing` list errors reads of a whole table, and the seat-floor route reads the offer with the same client. Marking the write chain is what makes the fake honest.

```ts
// frontend-web/tests/unit/academy/fakeDb.ts
export function fakeDb(
  tables: Record<string, Row[]>,
  failing: string[] = [],
  writeFailures: Record<string, { code?: string; message: string }> = {},
) {
  // …existing body unchanged except:
  //   const writeError = writeFailures[table] ?? null;   (inside from())
  //   let writePending = false;                          (inside from())
  // and the two terminal points below. `update()` flips writePending, so a
  // read chain (select → maybeSingle) never sees the write error, and a write
  // chain (update → select → single) does.
  update(patch: Row) { writePending = true; updates.push({ table, patch }); return builder; },
  single() {
    if (writePending && writeError) return Promise.resolve({ data: null, error: writeError });
    return Promise.resolve(
      error ? { data: null, error } : rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: `fakeDb: expected 1 row, got ${rows.length}` } },
    );
  },
  then(resolve: (v: unknown) => void) {
    if (writePending && writeError) { resolve({ data: null, count: null, error: writeError }); return; }
    resolve(result());
  },
```

The returned type gains the widened error shape (`{ code?: string; message: string } | null`); keep the cast at the end of the file so callers still see `ReturnType<typeof createAdminClient>`. Run `npx tsc --noEmit` after this step — the helper is imported by every academy suite.

- [ ] **Step 1: Failing write tests.** The seat-lowering refusal must be proven to be RELAYED from the write (the route attempts the patch; the DB rejects it; the route answers 409 with the DB's count-bearing message and claims no success), audit must carry before/after, and refund annotation must not touch `status`.

```ts
// frontend-web/tests/unit/academy-direct/admin-self-enrolments-route.spec.ts
import { describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../academy/fakeDb';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => h.db }));
vi.mock('@/src/server/admin/auth', () => ({
  assertAdminPermission: vi.fn(async () => ({ role: 'super_admin', actorId: 'admin-1' })),
}));
vi.mock('@/src/server/admin/audit', () => ({ addAuditEvent: vi.fn() }));

import { PATCH as setEnrolmentState } from '@/app/api/admin/academy/self-enrolments/[id]/route';
import { PATCH as updateOffer } from '@/app/api/admin/academy/direct-offers/[id]/route';
import { addAuditEvent } from '@/src/server/admin/audit';

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const patch = (body: unknown) =>
  new Request('http://localhost/api/admin/academy/x', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

describe('PATCH /api/admin/academy/self-enrolments/[id]', () => {
  it('runs the RPC and audits the verdict', async () => {
    h.db = fakeDb({ academy_self_enrolments: [{ id: 'e1', status: 'flagged', application_id: 'a1' }] });
    h.db.setRpc('admin_set_self_enrolment_state', () => ({ data: 'moved', error: null }));
    const res = await setEnrolmentState(patch({ action: 'setState', to: 'expired', reason: 'stale' }), ctx('e1'));
    expect(res.status).toBe(200);
    expect((await res.json()).result).toBe('moved');
    expect(h.db.rpcCalls[0]).toEqual({
      fn: 'admin_set_self_enrolment_state',
      args: { p_enrolment_id: 'e1', p_to: 'expired', p_actor: 'admin-1', p_reason: 'stale' },
    });
    expect(addAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: 'academy.self_enrolment.state', entityId: 'e1',
      oldValue: { status: 'flagged' }, newValue: { status: 'expired', verdict: 'moved' },
    }));
  });

  it('paid_terminal from the RPC is a refusal, not a success claim', async () => {
    h.db = fakeDb({ academy_self_enrolments: [{ id: 'e1', status: 'paid', application_id: 'a1' }] });
    h.db.setRpc('admin_set_self_enrolment_state', () => ({ data: 'paid_terminal', error: null }));
    const res = await setEnrolmentState(patch({ action: 'setState', to: 'expired' }), ctx('e1'));
    expect(res.status).toBe(409);
  });

  it('mark refunded annotates without touching status (R5)', async () => {
    h.db = fakeDb({ academy_self_enrolments: [{ id: 'e1', status: 'flagged', application_id: 'a1' }] });
    const res = await setEnrolmentState(patch({ action: 'markRefunded', reason: 'refunded in dashboard' }), ctx('e1'));
    expect(res.status).toBe(200);
    expect(h.db.updates[0].patch).toMatchObject({ refunded_by: 'admin-1' });
    expect(h.db.updates[0].patch.status).toBeUndefined();
  });
});

describe('PATCH /api/admin/academy/direct-offers/[id] seat floor (R3)', () => {
  const offerRow = {
    id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
    enrol_opens_at: null, enrol_closes_at: null, capacity: 5,
    full_pay_price_ngn: '50000.00', allow_instalments: false,
    instalments_count: null, fee_frequency: null, fee_start_offset_days: 0, terms_version: null,
  };
  const tables = () => ({
    academy_direct_offers: [{ ...offerRow }],
    academy_batches: [{ id: 'b1', start_date: '2027-06-01' }],
    academy_batch_interest_areas: [{ batch_id: 'b1', area_slug: 'directing' }],
  });

  // No academy_self_enrolments fixture: the route does not count paid seats,
  // so a fake enrolment row would assert nothing. The count is the DB's answer.
  it('relays the trigger refusal as 409 with the paid count, and claims no success', async () => {
    h.db = fakeDb(tables(), [], {
      academy_direct_offers: {
        code: '23P01',
        message: 'capacity cannot go below the 2 seats already paid',
      },
    });
    const res = await updateOffer(patch({ capacity: 1 }), ctx('o1'));
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain('2 seats already paid');
    // The write WAS attempted — the trigger is what refused it. "No capacity
    // ever lands below the paid count" is Task 13's proof against real
    // Postgres; this suite's job is that the route never papers over the
    // refusal with a success body or an audit row.
    expect(h.db.updates.filter((u: { table: string }) => u.table === 'academy_direct_offers')).toHaveLength(1);
    expect(addAuditEvent).not.toHaveBeenCalled();
  });

  it('a plain write failure is a 500, not a policy 409', async () => {
    h.db = fakeDb(tables(), [], {
      academy_direct_offers: { message: 'could not serialize access due to concurrent update' },
    });
    const res = await updateOffer(patch({ capacity: 4 }), ctx('o1'));
    expect(res.status).toBe(500);
  });

  it('a successful edit still audits before/after capacity', async () => {
    h.db = fakeDb(tables(), [], {});
    const res = await updateOffer(patch({ capacity: 4 }), ctx('o1'));
    expect(res.status).toBe(200);
    expect(addAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
      entityType: 'academy_direct_offers',
      oldValue: expect.objectContaining({ capacity: 5 }),
    }));
  });
});
```

- [ ] **Step 2: Run red:** `npx vitest run tests/unit/academy-direct --no-file-parallelism`.

- [ ] **Step 3: Implement `direct-offers/route.ts` POST.** Batch facts for R3 come from real reads here (service stays DB-free); a missing/unreadable batch degrades to 400 "batch not found", never a silent skip of the area rule.

```ts
// append to direct-offers/route.ts
import { addAuditEvent } from '@/src/server/admin/audit';
import { parseDirectOfferCreateInput } from '@/src/lib/validation/academy';
import { validateOfferInput, type OfferInput } from '@/src/server/services/academy/directEnrol';
import { getBatchAreaSlugs } from '@/src/server/services/academy';

export async function POST(request: Request) {
  try {
    const admin = await assertAdminPermission(request, PERMISSION);
    const body = await request.json().catch(() => null);
    if (!body) return errorResponse('Invalid JSON body', 400);
    const input = parseDirectOfferCreateInput(body);

    const supabase = createAdminClient();
    const { data: batch, error: batchErr } = await supabase
      .from('academy_batches')
      .select('id, start_date')
      .eq('id', input.batchId)
      .maybeSingle();
    if (batchErr) return errorResponse('Could not verify the batch, so nothing was saved. Try again.', 500);
    if (!batch) return errorResponse('Batch not found', 400);
    const batchAreaSlugs = await getBatchAreaSlugs(supabase, input.batchId);

    const offerInput: OfferInput = { ...input, batchStartDate: batch.start_date ?? null, batchAreaSlugs };
    const errors = validateOfferInput(offerInput);
    if (errors.length > 0) return errorResponse(errors.join('; '), 400);

    const { data: created, error: insertErr } = await supabase
      .from('academy_direct_offers')
      .insert({
        batch_id: input.batchId,
        area_slug: input.areaSlug,
        enrol_opens_at: input.enrolOpensAt,
        enrol_closes_at: input.enrolClosesAt,
        capacity: input.capacity,
        full_pay_price_ngn: input.fullPayPriceNgn,
        allow_instalments: input.allowInstalments,
        instalments_count: input.instalmentsCount,
        fee_frequency: input.feeFrequency,
        fee_start_offset_days: input.feeStartOffsetDays,
        terms_version: input.termsVersion,
        is_active: true,
      })
      .select('*')
      .single();
    if (insertErr) {
      // UNIQUE(batch_id, area_slug): one offer row per training per batch, forever.
      // Re-publishing means un-retiring THAT row (PATCH isActive:true), which is
      // why there is no delete anywhere in this surface.
      if (insertErr.code === '23505') {
        return errorResponse(
          'This batch already has an offer for that training (possibly retired). Edit or re-activate it from the list instead of creating a second one.',
          409,
        );
      }
      return errorResponse('Failed to create the offer', 500);
    }

    addAuditEvent({
      adminUser: admin.actorId || 'admin', role: admin.role,
      action: 'academy.direct_offer.create', module: 'academy',
      entityType: 'academy_direct_offers', entityId: String(created.id),
      reason: 'Published a direct enrolment offer',
      oldValue: null, newValue: created,
      ipAddress: request.headers.get('x-forwarded-for') || undefined,
    });
    return successResponse({ success: true, offer: created }, 201);
  } catch (error) {
    return handleApiError(error, 'Failed to create direct offer');
  }
}
```

- [ ] **Step 4: Implement `direct-offers/[id]/route.ts` PATCH** — read-before-write for the audit `oldValue`, validate, then write; the seat floor itself is enforced by the Task 2 trigger and only RELAYED here. The route must not count paid seats: a BFF `SELECT count` followed by `UPDATE` is two statements, and a `confirm_direct_enrolment` that commits in between leaves the offer oversold with a capacity that no longer describes reality. The trigger runs inside the `UPDATE`, on the row `confirm_direct_enrolment` locks (`20273300000001:38-39`), so the two writers serialise and the invariant holds at the only moment it matters.

```ts
// frontend-web/app/api/admin/academy/direct-offers/[id]/route.ts
// Update or RETIRE one offer. There is deliberately no DELETE export:
// enrolments FK to offers with RESTRICT (20273300000000), history must survive,
// and retirement is what the window toggle means (R3).
import { errorResponse, handleApiError, successResponse } from '@/src/lib/api/responses';
import { assertAdminPermission } from '@/src/server/admin/auth';
import { addAuditEvent } from '@/src/server/admin/audit';
import { createAdminClient } from '@/lib/supabase/server';
import { parseDirectOfferUpdateInput } from '@/src/lib/validation/academy';
import { validateOfferInput, type DirectOfferRow, type OfferInput } from '@/src/server/services/academy/directEnrol';
import { getBatchAreaSlugs } from '@/src/server/services/academy';

const PERMISSION = 'programs:manage';

/** snake_case column name for each editable camelCase input field. */
const COLUMN: Record<string, string> = {
  batchId: 'batch_id', areaSlug: 'area_slug', enrolOpensAt: 'enrol_opens_at',
  enrolClosesAt: 'enrol_closes_at', capacity: 'capacity', fullPayPriceNgn: 'full_pay_price_ngn',
  allowInstalments: 'allow_instalments', instalmentsCount: 'instalments_count',
  feeFrequency: 'fee_frequency', feeStartOffsetDays: 'fee_start_offset_days',
  termsVersion: 'terms_version', isActive: 'is_active',
};

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const params = await ctx.params;
  try {
    const admin = await assertAdminPermission(request, PERMISSION);
    const body = await request.json().catch(() => null);
    if (!body) return errorResponse('Invalid JSON body', 400);
    const input = parseDirectOfferUpdateInput(body);

    const supabase = createAdminClient();
    const { data: current, error: readErr } = await supabase
      .from('academy_direct_offers').select('*').eq('id', params.id).maybeSingle();
    if (readErr) return errorResponse('Could not read the offer, so nothing was changed. Try again.', 500);
    if (!current) return errorResponse('Offer not found', 404);
    const offer = current as DirectOfferRow;

    // Merged view feeds the SAME pure validator as create — an edit can never
    // bypass a rule a create could not.
    const merged: OfferInput & { isActive?: boolean } = {
      batchId: input.batchId ?? offer.batch_id,
      areaSlug: input.areaSlug ?? offer.area_slug,
      enrolOpensAt: 'enrolOpensAt' in input ? input.enrolOpensAt ?? null : offer.enrol_opens_at,
      enrolClosesAt: 'enrolClosesAt' in input ? input.enrolClosesAt ?? null : offer.enrol_closes_at,
      capacity: 'capacity' in input ? input.capacity ?? null : (offer.capacity == null ? null : Number(offer.capacity)),
      fullPayPriceNgn: input.fullPayPriceNgn ?? offer.full_pay_price_ngn,
      allowInstalments: input.allowInstalments ?? offer.allow_instalments,
      instalmentsCount: 'instalmentsCount' in input ? input.instalmentsCount ?? null : (offer.instalments_count == null ? null : Number(offer.instalments_count)),
      feeFrequency: 'feeFrequency' in input ? input.feeFrequency ?? null : offer.fee_frequency,
      feeStartOffsetDays: input.feeStartOffsetDays ?? Number(offer.fee_start_offset_days),
    };
    const batchId = String(merged.batchId);
    const { data: batch, error: batchErr } = await supabase
      .from('academy_batches').select('id, start_date').eq('id', batchId).maybeSingle();
    if (batchErr) return errorResponse('Could not verify the batch, so nothing was changed. Try again.', 500);
    if (!batch) return errorResponse('Batch not found', 400);
    merged.batchStartDate = batch.start_date ?? null;
    merged.batchAreaSlugs = await getBatchAreaSlugs(supabase, batchId);

    const errors = validateOfferInput(merged);
    if (errors.length > 0) return errorResponse(errors.join('; '), 400);

    // Seat floor (R3) lives in the database — see Task 2's trigger. The route
    // deliberately does NOT count paid seats here: that would be a second
    // statement, and a checkout confirming between the count and the write
    // would leave capacity below reality. We only translate the refusal the
    // engine gave us into an operator-readable 409.
    const patch: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(input)) {
      if (value !== undefined) patch[COLUMN[field]] = value;
    }
    const { data: updated, error: updateErr } = await supabase
      .from('academy_direct_offers').update(patch).eq('id', params.id).select('*').single();
    if (updateErr?.code === '23P01') {
      // The trigger's message already names the paid count; relay it verbatim
      // rather than composing our own with a number we did not read.
      return errorResponse(updateErr.message, 409);
    }
    if (updateErr || !updated) return errorResponse('Failed to update the offer', 500);

    addAuditEvent({
      adminUser: admin.actorId || 'admin', role: admin.role,
      action: input.isActive === false ? 'academy.direct_offer.retire' : 'academy.direct_offer.update',
      module: 'academy', entityType: 'academy_direct_offers', entityId: params.id,
      reason: input.isActive === false
        ? 'Retired a direct offer (hidden from the public rail)'
        : 'Updated a direct enrolment offer',
      oldValue: offer, newValue: updated,
      ipAddress: request.headers.get('x-forwarded-for') || undefined,
    });
    return successResponse({ success: true, offer: updated });
  } catch (error) {
    return handleApiError(error, 'Failed to update direct offer');
  }
}
```

- [ ] **Step 5: Implement `self-enrolments/[id]/route.ts` PATCH.** Verdict mapping: `moved`→200, `noop`→200 (idempotent), `not_found`→404, `paid_terminal`/`bad_to`→409. Refund branch writes ONLY `refunded_at`/`refunded_by` (Task 1 columns) and audits; `status` untouched (R5). Both branches read `oldValue` first (R6).

```ts
// frontend-web/app/api/admin/academy/self-enrolments/[id]/route.ts
// Two operator actions, both audited, neither moving money:
//   setState     -> the ONE new RPC (20273300000003). Allowed edges only:
//                   pending->expired, expired->pending, flagged->pending|expired.
//                   Anything touching paid/captured_no_seat answers
//                   paid_terminal and becomes a 409 here.
//   markRefunded -> annotation (R5): refunded_at/refunded_by + audit, status
//                   stays truthful, the actual refund happened in Paystack.
//                   Roster consequences of a refund are OUT OF SCOPE (named
//                   follow-up in the plan close section).
import { errorResponse, handleApiError, successResponse } from '@/src/lib/api/responses';
import { assertAdminPermission } from '@/src/server/admin/auth';
import { addAuditEvent } from '@/src/server/admin/audit';
import { createAdminClient } from '@/lib/supabase/server';
import { parseSelfEnrolmentActionInput } from '@/src/lib/validation/academy';
import type { SelfEnrolmentRow } from '@/src/server/services/academy/directEnrol';

const PERMISSION = 'programs:manage';

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const params = await ctx.params;
  try {
    const admin = await assertAdminPermission(request, PERMISSION);
    const body = await request.json().catch(() => null);
    if (!body) return errorResponse('Invalid JSON body', 400);
    const input = parseSelfEnrolmentActionInput(body);

    const supabase = createAdminClient();
    const { data: current, error: readErr } = await supabase
      .from('academy_self_enrolments').select('*').eq('id', params.id).maybeSingle();
    if (readErr) return errorResponse('Could not read the enrolment, so nothing was changed. Try again.', 500);
    if (!current) return errorResponse('Enrolment not found', 404);
    const before = current as SelfEnrolmentRow & { refunded_at: string | null; refunded_by: string | null };

    if (input.action === 'markRefunded') {
      if (before.refunded_at) {
        return successResponse({ success: true, result: 'noop', enrolment: before });
      }
      const stamp = new Date().toISOString();
      const { data: after, error: updErr } = await supabase
        .from('academy_self_enrolments')
        .update({ refunded_at: stamp, refunded_by: admin.actorId || 'admin' })
        .eq('id', params.id)
        .select('*')
        .single();
      if (updErr || !after) return errorResponse('Failed to record the refund annotation', 500);
      addAuditEvent({
        adminUser: admin.actorId || 'admin', role: admin.role,
        action: 'academy.self_enrolment.mark_refunded', module: 'academy',
        entityType: 'academy_self_enrolments', entityId: params.id,
        reason: input.reason ?? 'Marked refunded in the gateway dashboard',
        oldValue: { status: before.status, refunded_at: before.refunded_at },
        newValue: { status: (after as SelfEnrolmentRow).status, refunded_at: stamp },
        ipAddress: request.headers.get('x-forwarded-for') || undefined,
      });
      return successResponse({ success: true, result: 'refunded_annotated', enrolment: after });
    }

    const { data: verdict, error: rpcErr } = await supabase.rpc('admin_set_self_enrolment_state', {
      p_enrolment_id: params.id, p_to: input.to,
      p_actor: admin.actorId || 'admin', p_reason: input.reason ?? null,
    });
    if (rpcErr) return errorResponse('The state change could not be applied. Try again.', 500);
    const result = String(verdict ?? 'not_found');

    const { data: after } = await supabase
      .from('academy_self_enrolments').select('*').eq('id', params.id).maybeSingle();

    addAuditEvent({
      adminUser: admin.actorId || 'admin', role: admin.role,
      action: 'academy.self_enrolment.state', module: 'academy',
      entityType: 'academy_self_enrolments', entityId: params.id,
      reason: input.reason ?? `Operator requested ${before.status} -> ${input.to}`,
      oldValue: { status: before.status },
      newValue: { status: (after as SelfEnrolmentRow | null)?.status ?? before.status, verdict: result },
      ipAddress: request.headers.get('x-forwarded-for') || undefined,
    });

    if (result === 'not_found') return errorResponse('Enrolment not found', 404);
    if (result === 'paid_terminal' || result === 'bad_to') {
      return errorResponse(
        result === 'bad_to' ? 'That target state is not an admin action.'
          : 'Paid and captured-no-seat states are terminal for the console — they move through the payment rails, not a button.',
        409,
      );
    }
    return successResponse({ success: true, result, enrolment: after });
  } catch (error) {
    return handleApiError(error, 'Failed to update self-enrolment');
  }
}
```

- [ ] **Step 6: Extend the offers spec** with a create-happy-path case (assert `inserts` row + audit `action: 'academy.direct_offer.create'`) and a retire case (PATCH `{isActive:false}` → audit action `academy.direct_offer.retire`). Use the same `ctx` helper.
- [ ] **Step 7: Run green** — `npx vitest run tests/unit/academy-direct --no-file-parallelism`; then `npx tsc --noEmit`.
- [ ] **Step 8: Commit**

```bash
git add frontend-web/app/api/admin/academy/direct-offers frontend-web/app/api/admin/academy/self-enrolments frontend-web/tests/unit/academy-direct
git commit -m "feat(academy): audited offer writes with seat guard + exception-queue actions (plan 2 R3/R4/R5/R6)"
```

### Task 7: PATH-A service functions (frontend-admin)

**Files:**
- Modify: `frontend-admin/src/services/filmAcademyAdminService.ts` (append after the last export `gradePracticalSubmission`, file ends :1251)

**Interfaces:**
- Consumes: `call<T>` (:201), `const B = '/api/admin/academy'` (:213) — nothing else; these ride the existing `/api/web-proxy` transport that forwards the HttpOnly session token as a Bearer header (`web-proxy/[...path]/route.ts:138-140`), which is exactly what `assertAdminPermission` reads.
- Produces (consumed by Tasks 8-10):

```ts
export type AdminDirectOffer = {
  id: string; batch_id: string; area_slug: string;
  enrol_opens_at: string | null; enrol_closes_at: string | null;
  capacity: number | null; full_pay_price_ngn: number | string;
  allow_instalments: boolean; instalments_count: number | null;
  fee_frequency: string | null; fee_start_offset_days: number;
  is_active: boolean; terms_version: string | null;
  windowState: 'scheduled' | 'open' | 'closed' | 'retired';
  seatsUsed: number; seatsLeft: number | null; confirmedRevenueNgn: number;
};
export type DirectOfferInput = {
  batchId: string; areaSlug: string;
  enrolOpensAt?: string | null; enrolClosesAt?: string | null;
  capacity?: number | null; fullPayPriceNgn: number;
  allowInstalments?: boolean; instalmentsCount?: number | null;
  feeFrequency?: string | null; feeStartOffsetDays?: number;
  termsVersion?: string | null; isActive?: boolean;
};
export type AdminSelfEnrolment = {
  id: string; user_id: string; offer_id: string; batch_id: string; area_slug: string;
  application_id: string; payment_mode: string; price_snapshot_ngn: number | string;
  status: 'pending' | 'paid' | 'failed' | 'expired' | 'flagged' | 'captured_no_seat';
  paystack_reference: string; confirmed_at: string | null; created_at: string | null;
  refunded_at: string | null; refunded_by: string | null;
  learner?: { full_name: string | null; email: string | null } | null;
};
```

- [ ] **Step 1: Append the seven functions**, shapes mirroring `listBatches`/`updateBatch`/`listApplications` verbatim (degraded tuple mirrors `listPricingFormats` :236-239):

```ts
// ────────────────────────────────────────────────────────────────────────────
// DIRECT ENROLMENT (plan 2). Money in these payloads is NAIRA, like every
// academy table — naira() on the page formats it; never formatNaira/_ui's ÷100.
// The BFF routes live in frontend-web/app/api/admin/academy/* and are guarded
// by assertAdminPermission('programs:manage') — NOT the Go catch-all.
// ────────────────────────────────────────────────────────────────────────────

/** Admin list includes RETIRED offers plus computed window state (R10). */
export async function listDirectOffers(): Promise<{ offers: AdminDirectOffer[]; degraded: boolean }> {
  const body = await call<{ offers?: AdminDirectOffer[]; degraded?: boolean }>(`${B}/direct-offers`);
  return { offers: body.offers ?? [], degraded: body.degraded === true };
}

export async function createDirectOffer(input: DirectOfferInput): Promise<AdminDirectOffer> {
  const r = await call<{ offer: AdminDirectOffer }>(`${B}/direct-offers`, {
    method: 'POST', body: JSON.stringify(input),
  });
  return r.offer;
}

export async function updateDirectOffer(id: string, input: Partial<DirectOfferInput>): Promise<AdminDirectOffer> {
  const r = await call<{ offer: AdminDirectOffer }>(`${B}/direct-offers/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify(input),
  });
  return r.offer;
}

/** Exception queue by default; pass status for a specific slice. */
export async function listSelfEnrolments(filter?: { status?: string; offerId?: string }): Promise<{ enrolments: AdminSelfEnrolment[]; degraded: boolean }> {
  const qs = new URLSearchParams();
  if (filter?.status) qs.set('status', filter.status);
  if (filter?.offerId) qs.set('offerId', filter.offerId);
  const suffix = qs.toString() ? `?${qs}` : '';
  const body = await call<{ enrolments?: AdminSelfEnrolment[]; degraded?: boolean }>(`${B}/self-enrolments${suffix}`);
  return { enrolments: body.enrolments ?? [], degraded: body.degraded === true };
}

/** Returns the RPC verdict: moved | noop | paid_terminal | not_found | bad_to. */
export async function setSelfEnrolmentState(
  id: string, to: 'pending' | 'expired' | 'flagged', reason?: string,
): Promise<string> {
  const r = await call<{ result: string }>(`${B}/self-enrolments/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify({ action: 'setState', to, reason }),
  });
  return r.result;
}

/** Annotation only (R5) — no money moves here; refund happens in Paystack. */
export async function markSelfEnrolmentRefunded(id: string, reason?: string): Promise<string> {
  const r = await call<{ result: string }>(`${B}/self-enrolments/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify({ action: 'markRefunded', reason }),
  });
  return r.result;
}

/** One enrolment + its checkout trail, for the queue row expander. */
export async function getDirectEnrolmentProvisioning(id: string): Promise<AdminSelfEnrolment | null> {
  const r = await call<{ enrolment?: AdminSelfEnrolment }>(`${B}/self-enrolments/${encodeURIComponent(id)}`);
  return r.enrolment ?? null;
}
```

`getDirectEnrolmentProvisioning` needs the GET half of the item route — add to `self-enrolments/[id]/route.ts`:

```ts
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const params = await ctx.params;
  try {
    await assertAdminPermission(request, PERMISSION);
    const supabase = createAdminClient();
    const { data, error } = await supabase
      .from('academy_self_enrolments').select('*').eq('id', params.id).maybeSingle();
    if (error) return successResponse({ success: true, enrolment: null, degraded: true });
    return successResponse({ success: true, enrolment: data });
  } catch (error) {
    return handleApiError(error, 'Failed to load self-enrolment');
  }
}
```

- [ ] **Step 2:** `cd frontend-admin && npm run type-check`.
- [ ] **Step 3: Commit**

```bash
git add frontend-admin/src/services/filmAcademyAdminService.ts frontend-web/app/api/admin/academy/self-enrolments/\[id\]/route.ts
git commit -m "feat(admin): PATH-A direct-enrolment service functions (plan 2 R2)"
```

### Task 8: Kit badge tones

**Files:**
- Modify: `frontend-admin/app/admin/academy/_ui.tsx` (`STATUS_COLORS` map :22-84)

**Interfaces:**
- Consumes: nothing.
- Produces: `Badge status="flagged|captured_no_seat|self_service"` renders intentional tones instead of the neutral fallback (`_ui.tsx:88`).

- [ ] **Step 1: Add three entries.** `flagged` and `captured_no_seat` are exceptions → danger; `self_service` is provenance, not health → info. Match the file's one-line-per-status density:

```tsx
  // plan 2: direct-enrolment exception states + provenance tag
  flagged: { fg: colors.danger, bg: tint(colors.danger, 0.12) },
  captured_no_seat: { fg: colors.danger, bg: tint(colors.danger, 0.12) },
  self_service: { fg: colors.info, bg: tint(colors.info, 0.12) },
```

(`colors.info` is already used by the blue block at `_ui.tsx:40+`; place these lines inside their matching tone blocks.)

- [ ] **Step 2:** `cd frontend-admin && npm run type-check`.
- [ ] **Step 3: Commit**

```bash
git add frontend-admin/app/admin/academy/_ui.tsx
git commit -m "feat(admin): badge tones for flagged, captured_no_seat, self_service"
```

### Task 9: "Direct enrolment" tab — offers UI

**Files:**
- Modify: `frontend-admin/app/admin/academy/film/page.tsx`
  - `TabKey` union :31 — insert `'direct'` between `'batches'` and `'applications'` (spec §7: tab sits between Batches and Tuition; Applications follows Batches today, so the order becomes batches → direct → applications → tuition …)
  - `TABS` array :33-45 — entry after `batches`
  - render switch :112-122 — line after `batches`
  - new component `DirectTab` (place after `BatchesTab`, before `ApplicationsTab` :473)

**Interfaces:**
- Consumes: Task 7 `svc.listDirectOffers/createDirectOffer/updateDirectOffer`, Task 8 tones, kit (`Card,Kpi,Badge,StateBlock,btn,btnPrimary,btnDanger,th,td,input,label,select,fmtDate` — all already imported at :23-26), local `naira()` :51, `useAsync` :58, `Field` :371.
- Produces: `<DirectTab onNotice/>` — spec §7 surface: window status, seats used vs capacity, price, confirmed revenue, active/retired toggle, create/edit form with a REQUIRED per-offer terms version (Task 10 wires its default).

- [ ] **Step 1: Register the tab.**

```tsx
type TabKey = 'batches' | 'direct' | 'applications' | 'tuition' | 'curriculum' | 'progress' | 'submissions' | 'assessment' | 'bank' | 'exams' | 'topics' | 'settings';
```

```tsx
  { key: 'direct',      label: 'Direct enrolment', hint: 'Publish self-service offers — the apply-now rail on /film-academy' },
```

```tsx
      {tab === 'direct'       ? <DirectTab onNotice={setNotice} /> : null}
```

- [ ] **Step 2: Implement `DirectTab`.** Degraded banner reuses the pricing-formats-card pattern verbatim (`:1459-1467`) with this plan's migration numbers named; `window.confirm` is allowed HERE (frontend-admin precedent `decide` :496) but never in frontend-web. The seat-lowering refusal arrives as an Error from `request()` (service :180-199 surfaces `{error}`), shown via `alert` per this file's convention.

```tsx
/**
 * Direct enrolment offers (spec §7). One row per batch × training, forever:
 * retiring hides it from the public rail, un-retiring republishes THE SAME row
 * (UNIQUE(batch_id, area_slug) — 20273300000000). Prices and revenue are NAIRA
 * as stored; naira() formats them, formatNaira would divide by 100.
 */
function DirectTab({ onNotice }: NoticeProp) {
  const offers = useAsync(() => svc.listDirectOffers(), []);
  const batches = useAsync(() => svc.listBatches(), []);
  const areas = useAsync(() => svc.listInterestAreas(), []);
  const settings = useAsync(() => svc.getSettings(), []);
  const [editing, setEditing] = useState<svc.DirectOfferInput | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const rows = offers.data?.offers ?? [];
  const degraded = offers.data?.degraded === true;
  const openCount = rows.filter((o) => o.windowState === 'open').length;
  const revenue = rows.reduce((s, o) => s + Number(o.confirmedRevenueNgn || 0), 0);

  const startCreate = () => {
    setEditingId(null);
    // R8: the Settings default pre-fills; the field stays required per offer.
    setEditing({
      batchId: '', areaSlug: '', fullPayPriceNgn: 0,
      termsVersion: (settings.data as unknown as { direct_terms_version?: string } | null)?.direct_terms_version ?? '',
    });
  };

  const save = async () => {
    if (!editing || !editing.batchId || !editing.areaSlug || !(Number(editing.fullPayPriceNgn) > 0)) {
      alert('Batch, training and a price above zero are required.'); return;
    }
    if (!String(editing.termsVersion ?? '').trim()) {
      alert('Every offer names the terms version learners accept.'); return;
    }
    setSaving(true);
    try {
      if (editingId) await svc.updateDirectOffer(editingId, editing);
      else await svc.createDirectOffer(editing);
      onNotice(editingId ? 'Offer updated.' : 'Offer published.');
      setEditing(null); setEditingId(null);
      void offers.reload();
    } catch (e) { alert(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  };

  const toggleActive = async (o: svc.AdminDirectOffer) => {
    const verb = o.is_active ? 'Retire' : 'Re-publish';
    if (!window.confirm(`${verb} the ${o.area_slug} offer?\n\n${o.is_active
      ? 'Learners will no longer see it. Existing paid seats are untouched.'
      : 'It returns to the public rail with its current price and capacity.'}`)) return;
    try {
      await svc.updateDirectOffer(o.id, { isActive: !o.is_active });
      onNotice(`${verb}d.`);
      void offers.reload();
    } catch (e) { alert(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: '0.75rem', marginBottom: '1rem' }}>
        <Kpi label="Open offers" value={String(openCount)} sub={`${rows.length} total incl. retired`} />
        <Kpi label="Confirmed revenue" value={naira(revenue)} sub="sum of PAID snapshots" accent={colors.success} />
      </div>

      <Card title="Direct offers" right={<button style={btnPrimary()} onClick={startCreate}>New offer</button>}>
        {degraded ? (
          <div style={{ border: `1px solid ${colors.warning}`, background: 'rgba(255,193,7,0.08)',
            color: colors.warning, borderRadius: '0.375rem', padding: '0.5rem 0.7rem',
            fontSize: '0.76rem', marginBottom: '0.7rem' }}>
            The direct-enrolment tables could not be read, so this view is empty
            rather than truthful — publishing will not work until migrations
            20273300000000–20273300000003 have been applied here.
          </div>
        ) : null}
        <StateBlock loading={offers.loading} error={offers.error} empty={rows.length === 0}
          emptyText="No direct offers yet — publish one to open the apply-now rail.">
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 900 }}>
              <thead><tr>
                <th style={th()}>Batch</th><th style={th()}>Training</th><th style={th()}>Window</th>
                <th style={th()}>Seats</th><th style={th()}>Price</th>
                <th style={th()}>Confirmed</th><th style={th()}>Terms</th>
                <th style={th()}>State</th><th style={th()}>Actions</th>
              </tr></thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.id}>
                    <td style={td()}>{(batches.data ?? []).find((b) => b.id === o.batch_id)?.batch_name || o.batch_id}</td>
                    <td style={td()}>{o.area_slug}</td>
                    <td style={td()}>
                      <div>{fmtDate(o.enrol_opens_at)} → {fmtDate(o.enrol_closes_at)}</div>
                      <div style={{ fontSize: '0.72rem', color: colors.muted }}>closes vs start {fmtDate((batches.data ?? []).find((b) => b.id === o.batch_id)?.start_date)}</div>
                    </td>
                    <td style={td()}>
                      <Bar value={o.seatsUsed} max={o.capacity == null ? Math.max(1, o.seatsUsed) : o.capacity}
                        labelLeft={`${o.seatsUsed} paid`}
                        labelRight={o.capacity == null ? 'unlimited' : `${o.seatsLeft} left`} />
                    </td>
                    <td style={td()}>{naira(o.full_pay_price_ngn)}{o.allow_instalments ? ` · ${o.instalments_count}× ${o.fee_frequency}` : ''}</td>
                    <td style={td()}>{naira(o.confirmedRevenueNgn)}</td>
                    <td style={td()}>{o.terms_version || '—'}</td>
                    <td style={td()}><Badge status={o.windowState} /></td>
                    <td style={td()}>
                      <span style={{ display: 'inline-flex', gap: '0.4rem' }}>
                        <button style={btn()} disabled={saving} onClick={() => {
                          setEditingId(o.id);
                          setEditing({
                            batchId: o.batch_id, areaSlug: o.area_slug,
                            enrolOpensAt: o.enrol_opens_at, enrolClosesAt: o.enrol_closes_at,
                            capacity: o.capacity == null ? null : Number(o.capacity),
                            fullPayPriceNgn: Number(o.full_pay_price_ngn),
                            allowInstalments: o.allow_instalments,
                            instalmentsCount: o.instalments_count == null ? null : Number(o.instalments_count),
                            feeFrequency: o.fee_frequency, feeStartOffsetDays: Number(o.fee_start_offset_days),
                            termsVersion: o.terms_version,
                          });
                        }}>Edit</button>
                        <button style={o.is_active ? btnDanger() : btnPrimary()} disabled={saving}
                          onClick={() => void toggleActive(o)}>
                          {o.is_active ? 'Retire' : 'Re-publish'}
                        </button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </StateBlock>
      </Card>

      {editing ? (
        <Card title={editingId ? 'Edit offer' : 'New direct offer'}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: '0.75rem' }}>
            <Field label="Batch">
              <select style={select()} value={editing.batchId}
                onChange={(e) => setEditing({ ...editing, batchId: e.target.value })}>
                <option value="">Choose a batch…</option>
                {(batches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.batch_name}</option>)}
              </select>
            </Field>
            <Field label="Training">
              <select style={select()} value={editing.areaSlug}
                onChange={(e) => setEditing({ ...editing, areaSlug: e.target.value })}>
                <option value="">Choose a training…</option>
                {(areas.data ?? []).map((a) => <option key={a.slug} value={a.slug}>{a.label}</option>)}
              </select>
            </Field>
            <Field label="Opens"><input type="datetime-local" style={input()} value={editing.enrolOpensAt?.slice(0, 16) ?? ''}
              onChange={(e) => setEditing({ ...editing, enrolOpensAt: e.target.value ? new Date(e.target.value).toISOString() : null })} /></Field>
            <Field label="Closes (must be ≤ training start)"><input type="datetime-local" style={input()} value={editing.enrolClosesAt?.slice(0, 16) ?? ''}
              onChange={(e) => setEditing({ ...editing, enrolClosesAt: e.target.value ? new Date(e.target.value).toISOString() : null })} /></Field>
            <Field label="Price ₦ (whole naira)"><input type="number" min="1" style={input()} value={editing.fullPayPriceNgn || ''}
              onChange={(e) => setEditing({ ...editing, fullPayPriceNgn: Number(e.target.value) })} /></Field>
            <Field label="Capacity (blank = unlimited)"><input type="number" min="1" style={input()} value={editing.capacity ?? ''}
              onChange={(e) => setEditing({ ...editing, capacity: e.target.value ? Number(e.target.value) : null })} /></Field>
            <Field label="Allow instalments">
              <input type="checkbox" checked={!!editing.allowInstalments}
                onChange={(e) => setEditing({ ...editing, allowInstalments: e.target.checked })} />
            </Field>
            {editing.allowInstalments ? (
              <>
                <Field label="Instalments (2-12)"><input type="number" min="2" max="12" style={input()} value={editing.instalmentsCount ?? ''}
                  onChange={(e) => setEditing({ ...editing, instalmentsCount: Number(e.target.value) })} /></Field>
                <Field label="Frequency">
                  <select style={select()} value={editing.feeFrequency ?? 'monthly'}
                    onChange={(e) => setEditing({ ...editing, feeFrequency: e.target.value })}>
                    <option value="weekly">weekly</option><option value="biweekly">biweekly</option><option value="monthly">monthly</option>
                  </select>
                </Field>
              </>
            ) : null}
            <Field label="Terms version (required)">
              <input style={input()} value={editing.termsVersion ?? ''} placeholder="v3"
                onChange={(e) => setEditing({ ...editing, termsVersion: e.target.value })} />
            </Field>
          </div>
          <AuditNote>Bumping the terms version on a LIVE offer makes in-flight checkouts fail with terms_stale until the learner reloads. Do it between enrol windows, never mid-window (R8).</AuditNote>
          <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem' }}>
            <button style={btnPrimary()} disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save offer'}</button>
            <button style={btn()} disabled={saving} onClick={() => { setEditing(null); setEditingId(null); }}>Cancel</button>
          </div>
        </Card>
      ) : null}
    </>
  );
}
```

- [ ] **Step 3:** `cd frontend-admin && npm run type-check` (fix any kit-prop drift against `_ui.tsx` before committing).
- [ ] **Step 4: Commit**

```bash
git add frontend-admin/app/admin/academy/film/page.tsx
git commit -m "feat(admin): Direct enrolment tab — offers, seats, revenue, retire toggle (plan 2 R8/R9/R10)"
```

### Task 10: Exception queue panel + `self_service` tag in Applications

**Files:**
- Modify: `frontend-admin/app/admin/academy/film/page.tsx` — render `<ExceptionsPanel/>` at the bottom of `DirectTab` (one tab hosts both surfaces; spec §7 describes them as one screen), and widen `ApplicationsTab`.
- Modify: `frontend-admin/src/services/filmAcademyAdminService.ts` — add `selected_options?: Record<string, unknown> | null;` to the `AcademyApplication` type (:54-68).

**Interfaces:**
- Consumes: Task 7 `listSelfEnrolments/setSelfEnrolmentState/markSelfEnrolmentRefunded/getDirectEnrolmentProvisioning`; R7 derivation — provenance is `selected_options.direct_offer === true`, NOT a new column.
- Produces: exception rows with per-status actions; an `self_service` Badge next to approved applicants that self-enrolled.

- [ ] **Step 1: `ExceptionsPanel`.** Action availability mirrors R4 exactly: pending→expire, expired→reopen, flagged→reopen|close; paid/captured_no_seat get NO state buttons (captured_no_seat's resolution is the refund rail follow-up, stated on-screen). "Mark refunded" appears on any row (annotation), disabled once stamped.

```tsx
/**
 * Started-but-unpaid and money-needs-a-human cases (spec §7). The console may
 * move NON-MONEY states only — the RPC refuses anything touching paid or
 * captured_no_seat with paid_terminal, which arrives here as a 409 error.
 * Mark-refunded is an annotation (R5): the refund itself happens in Paystack,
 * and what it does to the roster is a named follow-up this plan does not ship.
 */
function ExceptionsPanel({ onNotice }: NoticeProp) {
  const queue = useAsync(() => svc.listSelfEnrolments(), []);
  const [busy, setBusy] = useState<string | null>(null);

  const rows = queue.data?.enrolments ?? [];
  const degraded = queue.data?.degraded === true;

  const act = async (id: string, run: () => Promise<string>, done: string) => {
    setBusy(id);
    try {
      const verdict = await run();
      onNotice(verdict === 'noop' ? 'Already in that state.' : done);
      void queue.reload();
    } catch (e) { alert(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };

  const ACTIONS: Record<string, Array<{ label: string; to: 'pending' | 'expired' }>> = {
    pending: [{ label: 'Expire', to: 'expired' }],
    expired: [{ label: 'Re-open', to: 'pending' }],
    flagged: [{ label: 'Re-open checkout', to: 'pending' }, { label: 'Close for good', to: 'expired' }],
    failed: [], // retry belongs to the learner; nothing safe for an operator button
    paid: [],
    captured_no_seat: [], // resolution = refund rail (follow-up), not a state edit
  };

  return (
    <Card title="Checkout exceptions">
      {degraded ? (
        <div style={{ border: `1px solid ${colors.warning}`, background: 'rgba(255,193,7,0.08)',
          color: colors.warning, borderRadius: '0.375rem', padding: '0.5rem 0.7rem',
          fontSize: '0.76rem', marginBottom: '0.7rem' }}>
          The enrolment table could not be read, so this queue is empty rather
          than clear — check migrations 20273300000000–20273300000003 on this
          database before acting on it.
        </div>
      ) : null}
      <StateBlock loading={queue.loading} error={queue.error} empty={rows.length === 0}
        emptyText="No stuck checkouts. Paid learners live in Applications, tagged self_service.">
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>
            <th style={th()}>Learner</th><th style={th()}>Training</th><th style={th()}>Mode</th>
            <th style={th()}>Amount</th><th style={th()}>Reference</th>
            <th style={th()}>Status</th><th style={th()}>Refund note</th><th style={th()}>Actions</th>
          </tr></thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.id}>
                <td style={td()}>
                  <div style={{ fontWeight: 600 }}>{e.learner?.full_name || '—'}</div>
                  <div style={{ fontSize: '0.75rem', color: colors.muted }}>{e.learner?.email}</div>
                </td>
                <td style={td()}>{e.area_slug}</td>
                <td style={td()}>{e.payment_mode}</td>
                <td style={td()}>{naira(e.price_snapshot_ngn)}</td>
                <td style={td()}>
                  <span style={{ fontFamily: 'monospace', fontSize: '0.72rem' }}>{e.paystack_reference}</span>
                  <button style={{ ...btn(), marginLeft: '0.4rem', fontSize: '0.7rem' }}
                    onClick={() => void act(e.id, async () => {
                      const one = await svc.getDirectEnrolmentProvisioning(e.id);
                      onNotice(one ? `Confirmed ${one.confirmed_at ?? '—'} · user ${one.user_id}` : 'Enrolment vanished.');
                      return 'shown';
                    }, '')}>Details</button>
                </td>
                <td style={td()}><Badge status={e.status} /></td>
                <td style={td()}>
                  {e.refunded_at
                    ? <span style={{ fontSize: '0.75rem', color: colors.muted }}>{fmtDate(e.refunded_at)} · {e.refunded_by}</span>
                    : <span style={{ fontSize: '0.75rem', color: colors.muted }}>—</span>}
                </td>
                <td style={td()}>
                  <span style={{ display: 'inline-flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                    {(ACTIONS[e.status] ?? []).map((a) => (
                      <button key={a.to + a.label} style={a.to === 'expired' ? btnDanger() : btn()}
                        disabled={busy === e.id}
                        onClick={() => void act(e.id, () => svc.setSelfEnrolmentState(e.id, a.to), `${a.label}: done.`)}>
                        {a.label}
                      </button>
                    ))}
                    {!e.refunded_at ? (
                      <button style={btn()} disabled={busy === e.id}
                        onClick={() => {
                          if (!window.confirm(`Record "${e.learner?.full_name || e.paystack_reference}" as refunded?\n\nThis annotates the queue only — no money moves from the console. Perform the refund in Paystack first.`)) return;
                          void act(e.id, () => svc.markSelfEnrolmentRefunded(e.id), 'Refund annotated.');
                        }}>Mark refunded</button>
                    ) : null}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <AuditNote>Paid seats are not listed here by design: they appear in Applications with the self_service tag, and the console can never un-pay or un-enrol anyone (no decline path exists in Plan 2).</AuditNote>
      </StateBlock>
    </Card>
  );
}
```

Render it inside `DirectTab`'s returned fragment after the editor card: `{/* exceptions under offers, same tab */}` → add `<ExceptionsPanel onNotice={onNotice} />` immediately before the closing `</>`.

- [ ] **Step 2: `self_service` badge in Applications (R7).** Widen the type first (`filmAcademyAdminService.ts` `AcademyApplication` :54): `selected_options?: Record<string, unknown> | null;`. Then in `film/page.tsx` `ApplicationsTab`, the Status cell (currently `<td style={td()}><Badge status={a.status ?? '—'} /></td>` around :551):

```tsx
                  <td style={td()}>
                    <Badge status={a.status ?? '—'} />
                    {/* Read-time derivation (R7): no source column, no badge-table
                        write — provenance is the direct_offer marker the enrolment
                        transaction stored on the application itself. */}
                    {a.selected_options?.direct_offer === true ? (
                      <span style={{ marginLeft: '0.35rem' }} title="Paid through a direct offer, not reviewed by hand">
                        <Badge status="self_service" />
                      </span>
                    ) : null}
                  </td>
```

No duplicate roster rows exist or are created: a direct enrolment IS the application row (flipped to approved inside `confirm_direct_enrolment`), so Applications shows each learner once.

- [ ] **Step 3:** `cd frontend-admin && npm run type-check`.
- [ ] **Step 4: Commit**

```bash
git add frontend-admin/app/admin/academy/film/page.tsx frontend-admin/src/services/filmAcademyAdminService.ts
git commit -m "feat(admin): checkout exception queue + self_service provenance tag (plan 2 R5/R7)"
```

### Task 11: Terms-version default in Settings (R8)

**Files:**
- Modify: `supabase/migrations/20260405400000_audition_academy_media.sql` — NO. Never edit applied migrations. Instead extend Task 1's file? Also no — Task 1 is committed. Create: `supabase/migrations/20273300000004_academy_settings_direct_terms.sql`
- Modify: `frontend-web/src/lib/validation/academy.ts` (`AcademySettingsUpdateInput` :36, `parseAcademySettingsUpdateInput` :177)
- Modify: `frontend-web/app/api/admin/academy/settings/route.ts` (GET fallback object :22-31, PUT insert :64-73)
- Modify: `frontend-admin/src/services/filmAcademyAdminService.ts` (`AcademySettings` :116)
- Modify: `frontend-admin/app/admin/academy/film/page.tsx` (`SettingsTab` form UI ~:1186+)

**Interfaces:**
- Produces: `academy_settings.direct_terms_version text` — a DEFAULT that pre-fills the required per-offer field (Task 9 `startCreate` already reads `settings.data.direct_terms_version`). Bumping it changes nothing retroactively; per-offer `terms_version` stays the enforced value (`directEnrol.ts:291-293` returns 409 `terms_stale` against the OFFER's version).

- [ ] **Step 1: Migration.**

```sql
-- supabase/migrations/20273300000004_academy_settings_direct_terms.sql
-- Plan 2 R8: ONE default terms version for direct offers. It pre-fills the
-- per-offer field in the console; the enforced value remains the offer's own
-- terms_version (the enrolment 409 compares against that). Null = no default;
-- the console then requires typing it per offer.

alter table public.academy_settings
  add column if not exists direct_terms_version text;
```

- [ ] **Step 2: Web side.** Add `direct_terms_version?: string | null;` to `AcademySettingsUpdateInput`; in `parseAcademySettingsUpdateInput`, accept it optionally (`getOptionalString(source.direct_terms_version) || null` when the key is present, omitted otherwise) and include it in the returned object. In `settings/route.ts`: GET fallback gains `direct_terms_version: null,`; the PUT insert branch passes `direct_terms_version: input.direct_terms_version ?? null` (update branch already spreads `input` into `updateAcademySettings`).
- [ ] **Step 3: Admin side.** `AcademySettings` (:116) gains `direct_terms_version?: string | null;`. In `SettingsTab`, beside the existing fee fields add:

```tsx
          <Field label="Default terms version for direct offers">
            <input style={input()} value={form.direct_terms_version ?? ''} placeholder="v3"
              onChange={(e) => setForm({ ...form, direct_terms_version: e.target.value || null })} />
          </Field>
```

and include `direct_terms_version: form.direct_terms_version ?? null,` in the `svc.updateSettings({...})` call (:1197-1202). Extend `SettingsTab`'s `AuditNote` with: "The direct-offer form starts from this version; bumping it mid-window makes live checkouts answer terms_stale to learners — do it between windows."

- [ ] **Step 4:** `cd frontend-web && npx vitest run tests/unit/academy --no-file-parallelism` (settings route suites must stay green) and `cd frontend-admin && npm run type-check`.
- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20273300000004_academy_settings_direct_terms.sql frontend-web/src/lib/validation/academy.ts frontend-web/app/api/admin/academy/settings/route.ts frontend-admin/src/services/filmAcademyAdminService.ts frontend-admin/app/admin/academy/film/page.tsx
git commit -m "feat(academy): settings-level default terms version for direct offers (plan 2 R8)"
```

### Task 12: Admin console E2E (Playwright)

**Files:**
- Create: `frontend-web/tests/e2e/academy/acad-008-admin-direct-enrolment.spec.ts`

**Interfaces:**
- Consumes: `psql` (`tests/e2e/auth/helpers.ts:139`, docker-exec against `supabase_db_spotlight`), `adminBearer` (cross/helpers :53 → a real GoTrue token for `ADMIN_USER`), the web BFF base `process.env.E2E_BASE_URL || 'http://localhost:3000'` (playwright.config.mjs:9; helpers/auth.ts:119 idiom). The Bearer path of `assertAdminPermission` (auth.ts:81-104) is exactly what `adminBearer` satisfies — no cookie theatre needed for API-level assertions.
- Produces: one spec covering offer create → seat-lowering refusal → retire → exception-queue action, per R12.

- [ ] **Step 1: Write the spec.** Fixture rows come from `psql` (acad-006 pattern); the gateway is never touched (no checkout is created through Paystack — the flagged row is seeded directly).

```ts
/**
 * ACAD-008 — admin direct-enrolment console (Plan 2).
 *
 * Routes (frontend-web/app/api/admin/academy/*, all programs:manage):
 *   GET/POST   /api/admin/academy/direct-offers
 *   PATCH      /api/admin/academy/direct-offers/:id
 *   GET        /api/admin/academy/self-enrolments
 *   PATCH      /api/admin/academy/self-enrolments/:id
 *
 * Money is never faked here: the flagged fixture simulates a checkout the rails
 * already parked, and the test proves the CONSOLE cannot move money states —
 * paid -> expired must answer paid_terminal (409), which is the whole safety
 * property of admin_set_self_enrolment_state (R4).
 */
import { test, expect } from '@playwright/test';
import { ADMIN_USER, psql } from '../auth/helpers';
import { goTrueToken } from '../academy/helpers';

const WEB = process.env.E2E_BASE_URL || 'http://localhost:3000';

async function adminFetch(request: import('@playwright/test').APIRequestContext,
  method: string, path: string, token: string, data?: unknown) {
  const res = await request.fetch(`${WEB}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(data !== undefined ? { data } : {}),
  });
  let body: any = null;
  try { body = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status(), body };
}

test.describe('ACAD-008 admin direct enrolment', () => {
  test('create -> seat-lowering refused -> retire -> queue actions', async ({ request }) => {
    const token = await goTrueToken(request, ADMIN_USER.email, ADMIN_USER.password);
    const stamp = Date.now();

    const batchId = psql(
      `insert into academy_batches(batch_name,start_date,training_schedule,duration_weeks,status) ` +
        `values ('E2E Direct ${stamp}','2027-09-01','weekends',8,'upcoming') returning id`,
    ).split('\n')[0].trim();
    psql(`insert into academy_interest_areas(slug,label,fee_ngn,is_active,sort_order) ` +
      `values ('e2e-direct-${stamp}','E2E Direct',0,true,9998) on conflict (slug) do nothing`);
    psql(`insert into academy_batch_interest_areas(batch_id,area_slug) values ('${batchId}','e2e-direct-${stamp}')`);

    // 1) create via the console route (not raw SQL — this is what we ship)
    const created = await adminFetch(request, 'POST', '/api/admin/academy/direct-offers', token, {
      batchId, areaSlug: `e2e-direct-${stamp}`, fullPayPriceNgn: 80000, capacity: 2,
      enrolClosesAt: '2027-08-25T23:00:00Z', termsVersion: 'v1',
    });
    expect(created.status).toBe(201);
    const offerId = String(created.body.offer.id);

    // 1b) duplicate area on same batch hits the UNIQUE guard as a named 409
    const dupe = await adminFetch(request, 'POST', '/api/admin/academy/direct-offers', token, {
      batchId, areaSlug: `e2e-direct-${stamp}`, fullPayPriceNgn: 80000, termsVersion: 'v1',
    });
    expect(dupe.status).toBe(409);

    // 2) seed two PAID enrolments + one flagged + one pending (fixture writes,
    //    mirroring what confirm_direct_enrolment leaves behind)
    const appId = (ids: string[]) => ids;
    void appId;
    const apps = [1, 2, 3].map((i) => psql(
      `insert into academy_applications(batch_id,full_name,email,phone,talent_category,status,payment_preference,tuition_total_ngn,selected_options) ` +
        `values ('${batchId}','E2E Learner ${i}','e2e-d${i}-${stamp}@example.invalid','+234800000000${i}','film_production','approved','one_off',80000,'{"direct_offer":true,"offer_id":"${offerId}"}') returning id`,
    ).split('\n')[0].trim());
    for (const [i, st] of [['paid', 'r1'], ['paid', 'r2'], ['flagged', 'r3']] as const) {
      psql(`insert into academy_self_enrolments(user_id,offer_id,batch_id,area_slug,application_id,payment_mode,price_snapshot_ngn,status,paystack_reference,idempotency_key) ` +
        `values (gen_random_uuid(),'${offerId}','${batchId}','e2e-direct-${stamp}','${apps[st === 'r1' ? 0 : st === 'r2' ? 1 : 2]}','full',80000,'${i}','e2e-008-${st}-${stamp}','e2e-008-key-${st}-${stamp}')`);
    }

    // 3) seat-lowering below the paid count is refused, naming the count (2)
    const lower = await adminFetch(request, 'PATCH', `/api/admin/academy/direct-offers/${offerId}`, token, { capacity: 1 });
    expect(lower.status).toBe(409);
    expect(String(lower.body.error)).toContain('2');

    // 4) admin list shows the offer with seatsUsed 2 and includes it after retire.
    //    Revenue is the SUM of the two paid snapshots (2 x 80000), not the price.
    const listed = await adminFetch(request, 'GET', '/api/admin/academy/direct-offers', token);
    expect(listed.status).toBe(200);
    const row = (listed.body.offers as Array<Record<string, unknown>>).find((o) => o.id === offerId);
    expect(row).toMatchObject({ seatsUsed: 2, confirmedRevenueNgn: 160000 });

    const retired = await adminFetch(request, 'PATCH', `/api/admin/academy/direct-offers/${offerId}`, token, { isActive: false });
    expect(retired.status).toBe(200);
    expect(retired.body.offer.windowState).toBe('retired');
    const afterRetire = await adminFetch(request, 'GET', '/api/admin/academy/direct-offers', token);
    expect((afterRetire.body.offers as Array<{ id: string; windowState: string }>).find((o) => o.id === offerId)?.windowState).toBe('retired');

    // 5) exception queue: flagged -> expired moves; paid -> expired refuses.
    //    (?status=paid is the roster slice, not the default queue set.)
    const allQueue = await adminFetch(request, 'GET', '/api/admin/academy/self-enrolments?status=flagged', token);
    expect(allQueue.status).toBe(200);
    const flagged = (allQueue.body.enrolments as Array<Record<string, unknown>>).find((e) => e.offer_id === offerId);
    expect(flagged).toBeTruthy();
    const moved = await adminFetch(request, 'PATCH', `/api/admin/academy/self-enrolments/${flagged!.id}`, token, { action: 'setState', to: 'expired', reason: 'e2e' });
    expect(moved.status).toBe(200);
    expect(moved.body.result).toBe('moved');
    const again = await adminFetch(request, 'PATCH', `/api/admin/academy/self-enrolments/${flagged!.id}`, token, { action: 'setState', to: 'expired' });
    expect(again.body.result).toBe('noop'); // idempotent (R12)

    const paidRow = (await adminFetch(request, 'GET', '/api/admin/academy/self-enrolments?status=paid', token))
      .body.enrolments.find((e: { offer_id: string }) => e.offer_id === offerId);
    const refuse = await adminFetch(request, 'PATCH', `/api/admin/academy/self-enrolments/${paidRow.id}`, token, { action: 'setState', to: 'expired' });
    expect(refuse.status).toBe(409);

    // 6) refund annotation leaves status truthful
    const refunded = await adminFetch(request, 'PATCH', `/api/admin/academy/self-enrolments/${flagged!.id}`, token, { action: 'markRefunded', reason: 'refunded in dashboard' });
    expect(refunded.status).toBe(200);
    expect(refunded.body.enrolment.status).toBe('expired');
    expect(refunded.body.enrolment.refunded_at).toBeTruthy();

    // 7) self_service provenance surfaces through the applications read (R7)
    const appsList = await adminFetch(request, 'GET', `/api/admin/academy/applications?batchId=${batchId}`, token);
    expect(appsList.status).toBe(200);
    expect((appsList.body.applications as Array<Record<string, unknown>>)
      .every((a) => 'selected_options' in a)).toBe(true);

    // cleanup: fixtures are ours; children first (offers FK RESTRICT from enrolments)
    psql(`delete from academy_self_enrolments where offer_id = '${offerId}'`);
    psql(`delete from academy_direct_offers where id = '${offerId}'`);
    psql(`delete from academy_batch_interest_areas where batch_id = '${batchId}'`);
    psql(`delete from academy_applications where batch_id = '${batchId}'`);
    psql(`delete from academy_direct_offers where batch_id = '${batchId}'`);
    psql(`delete from academy_batches where id = '${batchId}'`);
    psql(`delete from academy_interest_areas where slug = 'e2e-direct-${stamp}'`);
  });
});
```

- [ ] **Step 2: Run it locally ONCE when the lane is free** (this plan's authoring session must NOT boot servers; the executor does):

```bash
cd frontend-web && npx playwright test tests/e2e/academy/acad-008-admin-direct-enrolment.spec.ts --workers=1
```

Honest gate note (R12): Playwright 1.65.2 has no `--no-file-parallelism` flag — that is a vitest flag; Playwright rejects unknown options. Serialisation here is `--workers=1`. The config's `fullyParallel: true` (playwright.config.mjs:17) is overridden by it. Never pass `--no-file-parallelism` to playwright in scripts or docs.

- [ ] **Step 3: Commit**

```bash
git add frontend-web/tests/e2e/academy/acad-008-admin-direct-enrolment.spec.ts
git commit -m "test(academy): ACAD-008 admin direct-enrolment console e2e (plan 2 R12)"
```

### Task 13: Gates, replay proof, and close-out

**Files:**
- Create: `scripts/academy-admin-state-replay.sh` (sibling of the existing replay, same begin/rollback discipline)
- Modify: `docs/devops/deployment-matrix.md` (append the three new migration versions to the academy row)

**Interfaces:**
- Consumes: everything above.
- Produces: evidence that `admin_set_self_enrolment_state` blocks paid-touching transitions, is idempotent, records its audit table — AND that the Task 2 seat floor refuses a capacity lowering below the paid count atomically, against a real Postgres, not the fake. The unit suite cannot prove either ordering; this script is the only place the invariant is actually demonstrated.

- [ ] **Step 1: Replay script.** Extends rather than edits `scripts/academy-direct-enrolment-replay.sh` (that file's header numbers 1-7 belong to Plan 1). Same target default, same password-stripping tail:

```bash
#!/usr/bin/env bash
# scripts/academy-admin-state-replay.sh
# Plan 2 proof for admin_set_self_enrolment_state AND the academy_direct_offers
# seat floor, inside ONE rolled-back transaction against the Supabase-local
# Postgres:
#   1) flagged -> expired            -> 'moved', row moved, state_moves written
#   2) same call again              -> 'noop' (idempotent)
#   3) paid -> anything             -> 'paid_terminal', row untouched
#   4) anything -> paid             -> 'paid_terminal', row untouched
#   5) captured_no_seat -> pending  -> 'paid_terminal' (money states are terminal)
#   6) unknown id                   -> 'not_found'
#   7) bad_to ('captured_no_seat')  -> 'bad_to'
#   8) authenticated may NOT execute the RPC
#   9) capacity 5 -> 1 with 2 paid  -> raises 23P01 naming the count, capacity stays 5
#  10) capacity -> 2 (== paid)      -> allowed, the rule is >=
#  11) is_active flip, no capacity  -> allowed (retiring is never blocked)
#  12) capacity -> null (uncapped)  -> allowed
#  13) uncapped -> 1 with 2 paid    -> raises 23P01 (a cap must respect the floor too)
set -euo pipefail
DB_URL="${DB_URL:-postgres://postgres:postgres@127.0.0.1:54322/postgres}"

psql "$DB_URL" -v ON_ERROR_STOP=1 -X -q <<'SQL'
begin;

create temp table replay_results (n int primary key, r text);

insert into public.academy_batches (batch_name, start_date, training_schedule, duration_weeks)
values ('REPLAY admin-state batch', current_date + 30, 'weekends', 4)
returning id as b_id \gset

insert into public.academy_interest_areas (slug, label, fee_ngn, is_active, sort_order)
values ('replay-adm','Replay Adm',0,true,9998)
on conflict (slug) do nothing;

insert into public.academy_direct_offers (batch_id, area_slug, full_pay_price_ngn, capacity)
values (:'b_id', 'replay-adm', 90000, 5)
returning id as o_id \gset

-- Cases 9-13 run inside plpgsql, where psql does NOT substitute :'o_id' inside
-- a dollar-quoted body. The id is handed over as a row instead.
create temp table replay_ids (k text primary key, v uuid);
insert into replay_ids values ('offer', :'o_id');

-- one application + enrolment per scenario status
insert into public.academy_applications
  (batch_id, full_name, email, phone, talent_category, status, payment_preference, tuition_total_ngn)
values (:'b_id','Replay F','rf@example.invalid','+2348000000010','film_production','approved','one_off',90000)
returning id as af_id \gset
insert into public.academy_self_enrolments
  (user_id, offer_id, batch_id, area_slug, application_id, payment_mode,
   price_snapshot_ngn, status, paystack_reference, idempotency_key)
values (gen_random_uuid(), :'o_id', :'b_id', 'replay-adm', :'af_id', 'full',
        90000, 'flagged', 'replay-adm-f', 'replay-adm-kf')
returning id as ef_id \gset

insert into public.academy_applications
  (batch_id, full_name, email, phone, talent_category, status, payment_preference, tuition_total_ngn)
values (:'b_id','Replay P','rp@example.invalid','+2348000000011','film_production','approved','one_off',90000)
returning id as ap_id \gset
insert into public.academy_self_enrolments
  (user_id, offer_id, batch_id, area_slug, application_id, payment_mode,
   price_snapshot_ngn, status, paystack_reference, idempotency_key)
values (gen_random_uuid(), :'o_id', :'b_id', 'replay-adm', :'ap_id', 'full',
        90000, 'paid', 'replay-adm-p', 'replay-adm-kp')
returning id as ep_id \gset

-- A SECOND paid seat: with two paid rows, capacity 1 must be refused and
-- capacity 2 must not. One paid row would make both sides of that test pass by
-- accident (capacity CHECK already forbids 0).
insert into public.academy_applications
  (batch_id, full_name, email, phone, talent_category, status, payment_preference, tuition_total_ngn)
values (:'b_id','Replay P2','rp2@example.invalid','+2348000000013','film_production','approved','one_off',90000)
returning id as ap2_id \gset
insert into public.academy_self_enrolments
  (user_id, offer_id, batch_id, area_slug, application_id, payment_mode,
   price_snapshot_ngn, status, paystack_reference, idempotency_key)
values (gen_random_uuid(), :'o_id', :'b_id', 'replay-adm', :'ap2_id', 'full',
        90000, 'paid', 'replay-adm-p2', 'replay-adm-kp2');

insert into public.academy_applications
  (batch_id, full_name, email, phone, talent_category, status, payment_preference, tuition_total_ngn)
values (:'b_id','Replay C','rc@example.invalid','+2348000000012','film_production','approved','one_off',90000)
returning id as ac_id \gset
insert into public.academy_self_enrolments
  (user_id, offer_id, batch_id, area_slug, application_id, payment_mode,
   price_snapshot_ngn, status, paystack_reference, idempotency_key)
values (gen_random_uuid(), :'o_id', :'b_id', 'replay-adm', :'ac_id', 'full',
        90000, 'captured_no_seat', 'replay-adm-c', 'replay-adm-kc')
returning id as ec_id \gset

insert into replay_results
select 1, public.admin_set_self_enrolment_state(:'ef_id', 'expired', 'replay-admin', 'guard run');
insert into replay_results
select 2, public.admin_set_self_enrolment_state(:'ef_id', 'expired', 'replay-admin', 'again');
insert into replay_results
select 3, public.admin_set_self_enrolment_state(:'ep_id', 'expired', 'replay-admin', 'from paid');
insert into replay_results
select 4, public.admin_set_self_enrolment_state(:'ef_id', 'pending', 'replay-admin', 'back');
insert into replay_results
select 5, public.admin_set_self_enrolment_state(:'ec_id', 'pending', 'replay-admin', 'seatless retry');
insert into replay_results
select 6, public.admin_set_self_enrolment_state(gen_random_uuid(), 'expired', 'replay-admin', 'ghost');
insert into replay_results
select 7, public.admin_set_self_enrolment_state(:'ef_id', 'captured_no_seat', 'replay-admin', 'nope');

-- Seat floor (R3). Each case catches its own exception so ONE rolled-back
-- transaction can hold both refusals and both passes; plpgsql's EXCEPTION
-- section is a subtransaction, so a refused UPDATE rolls back and the row is
-- still on its old capacity when the handler reads it — which is exactly the
-- mutation proof: the value captured in case 9 must read `cap=5`.
do $$
declare o uuid; v_state text; v_msg text; v_cap numeric;
begin
  select v into o from replay_ids where k = 'offer';
  update public.academy_direct_offers set capacity = 1 where id = o;
  insert into replay_results values (9, 'no-error');
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  select capacity into v_cap from public.academy_direct_offers where id = o;
  insert into replay_results values (9, v_state || ' | ' || v_msg || ' | cap=' || v_cap);
end $$;

do $$
declare o uuid;
begin
  select v into o from replay_ids where k = 'offer';
  update public.academy_direct_offers set capacity = 2 where id = o;
  insert into replay_results values (10, 'ok');
exception when others then
  insert into replay_results values (10, 'raised:' || SQLSTATE);
end $$;

do $$
declare o uuid;
begin
  select v into o from replay_ids where k = 'offer';
  update public.academy_direct_offers set is_active = false where id = o;
  insert into replay_results values (11, 'ok');
exception when others then
  insert into replay_results values (11, 'raised:' || SQLSTATE);
end $$;

do $$
declare o uuid;
begin
  select v into o from replay_ids where k = 'offer';
  update public.academy_direct_offers set capacity = null where id = o;
  insert into replay_results values (12, 'ok');
exception when others then
  insert into replay_results values (12, 'raised:' || SQLSTATE);
end $$;

-- 13) capping an uncapped offer must respect the floor too: this is the edit a
-- real operator makes ("we only have room for one now"), and it is the case a
-- route-side check would get wrong under a concurrent confirm.
do $$
declare o uuid; v_state text;
begin
  select v into o from replay_ids where k = 'offer';
  update public.academy_direct_offers set capacity = 1 where id = o;
  insert into replay_results values (13, 'no-error');
exception when others then
  get stacked diagnostics v_state = returned_sqlstate;
  insert into replay_results values (13, 'raised:' || v_state);
end $$;

do $$
declare v text;
begin
  select r into v from replay_results where n = 1;
  if v is distinct from 'moved' then raise exception 'guard move failed: %', v; end if;
  if not exists (select 1 from public.academy_self_enrolments
                  where id = (select enrolment_id from public.academy_self_enrolment_state_moves limit 1)
                    and status = 'expired') then
    raise exception 'guard move did not persist the state';
  end if;
  if not exists (select 1 from public.academy_self_enrolment_state_moves
                  where actor = 'replay-admin' and from_status = 'flagged' and to_status = 'expired') then
    raise exception 'guard move wrote no audit row';
  end if;

  select r into v from replay_results where n = 2;
  if v is distinct from 'noop' then raise exception 'guard idempotence failed: %', v; end if;

  select r into v from replay_results where n = 3;
  if v is distinct from 'paid_terminal' then raise exception 'guard paid-from failed: %', v; end if;
  if not exists (select 1 from public.academy_self_enrolments where id = (
      select e.id from public.academy_self_enrolments e where e.paystack_reference = 'replay-adm-p')
      and status = 'paid') then
    raise exception 'guard paid-from mutated a paid row';
  end if;

  select r into v from replay_results where n = 4;
  if v is distinct from 'moved' then raise exception 'guard reopen failed: %', v; end if;

  select r into v from replay_results where n = 5;
  if v is distinct from 'paid_terminal' then raise exception 'guard captured_no_seat terminal failed: %', v; end if;

  select r into v from replay_results where n = 6;
  if v is distinct from 'not_found' then raise exception 'guard not_found failed: %', v; end if;

  select r into v from replay_results where n = 7;
  if v is distinct from 'bad_to' then raise exception 'guard bad_to failed: %', v; end if;

  -- seat floor
  select r into v from replay_results where n = 9;
  if v is null or v not like '23P01%' then
    raise exception 'guard seat floor did not refuse a lowering below paid: %', coalesce(v, 'missing');
  end if;
  if v not like '%2 seats%' then
    raise exception 'guard seat floor refused without naming the paid count: %', v;
  end if;
  if v not like '%cap=5%' then
    raise exception 'guard seat floor let the refused write land: %', v;
  end if;

  select r into v from replay_results where n = 10;
  if v is distinct from 'ok' then raise exception 'guard seat floor blocked an equal-capacity edit: %', v; end if;

  select r into v from replay_results where n = 11;
  if v is distinct from 'ok' then raise exception 'guard seat floor blocked a retirement: %', v; end if;

  select r into v from replay_results where n = 12;
  if v is distinct from 'ok' then raise exception 'guard seat floor blocked uncapping: %', v; end if;

  select r into v from replay_results where n = 13;
  if v is distinct from 'raised:23P01' then
    raise exception 'guard seat floor let an uncapped offer be capped below paid: %', v;
  end if;

  if has_function_privilege('authenticated', 'public.admin_set_self_enrolment_state(uuid,text,text,text)', 'EXECUTE') then
    raise exception 'guard grants failed: authenticated can execute the admin RPC';
  end if;

  raise notice 'ALL ADMIN-STATE REPLAY GUARDS PASSED';
end $$;

rollback;
SQL

DB_TARGET="${DB_URL#*://}"; DB_TARGET="${DB_TARGET##*@}"; DB_TARGET="${DB_TARGET%%\?*}"
echo "replay OK: admin_set_self_enrolment_state + direct-offer seat floor guards verified against $DB_TARGET"
```

- [ ] **Step 2: chmod +x and run it once the local stack is up** (`bash scripts/academy-admin-state-replay.sh`; requires migrations applied to the dev DB at 127.0.0.1:54322 — `supabase db push` on the executor's machine, never from CI of this repo).
- [ ] **Step 3: Full gate sweep (executor runs, in order):**

```bash
bash scripts/ci/check-migration-versions.sh
cd frontend-web && npx vitest run tests/unit/academy-direct tests/unit/academy --no-file-parallelism
cd frontend-web && npx tsc --noEmit
cd frontend-admin && npm run type-check
cd frontend-web && npx playwright test tests/e2e/academy/acad-008-admin-direct-enrolment.spec.ts --workers=1
```

Mobile is NOT touched by this plan, so `npm run test:film-academy` (mobile-app/reactnative/package.json:77; baseline 40/40 at storefront HEAD `d52a785df`) is not required here — re-run it only if an executor drifts into mobile files.
- [ ] **Step 4: Deployment matrix note** — append to the Film Academy row in `docs/devops/deployment-matrix.md`: `20273300000002–20273300000004 must be pushed before the console tab stops showing the degraded banner`.
- [ ] **Step 5: Commit**

```bash
git add scripts/academy-admin-state-replay.sh docs/devops/deployment-matrix.md
git commit -m "chore(academy): admin-state replay proof + deployment notes (plan 2 R12)"
```

---

## Deferred from Plan 3 (carried, not fixed here)

R11 — these surfaced during the storefront review lanes and stay open; none blocks Plan 2:

1. `mobile-app/reactnative/src/features/payments/paystackGateway.ts:25-37` accepts `pk_test_xxx` keys while its own doc comment (:20) says otherwise — needs a repo-wide gateway-key audit, not a drive-by change.
2. `asApiFail` is non-idempotent across wraps — harden it, then grep the repo for re-wrap sites.
3. Three copies of `formatDate` in academy code paths — single owner TBD.
4. `ACADEMY_HERO_URI` duplicated between web and mobile (storefront branch artifacts; absent on main).
5. `direct.ts enrolCopy` ↔ web `enrolCopy` duplication — extract when both branches land.
6. "1 monthly payments" unguarded plural — exists only at storefront HEAD `d52a785df` (`directEnrol.ts:182-184` there); fix server-side wording in that branch's own change window, not main.
7. ~~Mobile `AuthGate returnTo` drops query params on cold guest deep-links.~~ **Withdrawn after the final review**: `mobile-app/reactnative/components/AuthGate` does not exist at storefront HEAD, and the real redirect path already preserves the query — `app/_layout.tsx:159` falls back to `currentPathForReturn()` and `promptSignIn(returnTo?)` defaults to it (`src/lib/authRedirect.ts:38-48`). Those files are untouched by the storefront branch. What remains real is pre-existing and app-wide, not a storefront defect: `src/lib/authRoutes.ts` grants no pre-auth exemption to the film-academy browse routes, so a signed-out learner cannot read the overview/offer pages at all (Plan 4 / owner call on whether browsing should be public).
8. In-pill `#F3EBE0` label contrast 4.389:1 (below AA for small text).
9. Kit Notice lacks an error tone; `aria-busy` is lost through kit Button.
10. 14px muted metas measure 4.73-4.97:1 — awaiting design-owner ruling.
11. Suite debts: GoTrue 429 in `frontend-web/tests/e2e/auth/helpers.ts:170` and the stale hardcoded `user_id` `6053f241-…` in `acad-006-tuition-webhooks.spec.ts:163,180` — until both are fixed, nobody may describe the academy e2e directory as green.
12. §8 race items: mid-POST zero-seats popup stays open; whether `sold_out` should be a review-state rather than derived.
13. Refund rail (named follow-up from R5): actual Paystack refund initiation + roster consequence of a refunded paid seat (un-enrol? hold?). Out of scope for Plan 2 by ruling.
14. `expired` writer semantics beyond this RPC (e.g. a cron expiring stale windows) — deliberately left to the operator button.

### Added by the Plan 3 whole-branch final review (fix round landed at storefront HEAD; these were deliberately NOT fixed there)

15. **`mode_conflict` is the storefront's answer to a plan switch, and this plan owns the exit.** The
    enrol rails now refuse to replay a checkout whose stored `payment_mode` differs from the requested
    one (`directEnrol.ts`, code added to `EnrolFail['code']` and to both mirrored copy tables). A learner
    who cancels the gateway sheet and changes their mind is therefore stuck on the open plan until staff
    close the row — which is exactly Task 6's `admin_set_self_enrolment_state` → `expired` action and the
    Task 10 pending-checkout queue. Verify while building Task 10 that a `pending` row is reachable and
    closeable in one click from the queue, and that the console states the consequence ("their next Pay
    will price the plan they pick"). This item is a dependency, not a nice-to-have: without it the
    refusal has no recovery path.
16. **Re-pricing an open checkout** (rewrite `payment_mode`, the plan's `installments_count`/`frequency`
    and the schedule rows, under the partial unique index on active rows per `(user_id, batch_id, area_slug)`)
    was ruled out of the storefront fix round as a money-record transaction. If the owner wants
    learner-self-service plan switching, it belongs here as an RPC, not in the BFF.
17. **Any final-insert DB error is reported as `409 already_enrolled`** (`directEnrol.ts:371`, pre-existing
    from Plan 1): a CHECK/NOT NULL/FK/timeout fault tells the learner "you have an active enrolment — go to
    your classroom" for an enrolment row that does not exist, and the orphaned application/plan rows from
    the preceding steps leak a set per retry. Shape of the fix: branch on `23505` for the conflict, log and
    5xx otherwise, and wrap the create steps in a transaction (or roll back the created `application_id`).
    Ruled a task rather than a patch because it needs its own test cycle.
18. **The enrol write path does not re-check batch publication or area activity** (also pre-existing): the
    read path applies both (`listPublicDirectOffers`, `catalogue.ts`), the write path validates the offer row
    only, so a hand-made POST against an offer on a completed/unpublished batch returns a chargeable amount
    and the confirm RPC approves it. Fix = re-read `academy_batches` (status not in `('completed','cancelled')`,
    intake window) and the area row after loading the offer, reusing `fail(404, 'no_offer')`. Deferred because
    it adds reads that every existing enrol unit spec's fake DB must then feed — a task's worth of fixture work.
19. **Charge label vs charge**: clients divide naira for display (`perNgn = fullPayPriceNgn / count`, rounded
    to 0 decimals), so the card can advertise ₦83,333 while the gateway is asked for ₦83,333.33. Truth is the
    server's own schedule; the accepted payload already carries `planId`/`paymentId`. Fold into whatever task
    next touches the checkout screens.
20. **Verify-route terminal refusals carry no `code`**, so a 403/404 on the poll rail keeps polling for the
    full 10-minute window and then reports "still confirming" for an order that will never settle. Fix = codes
    on those `errorResponse` calls plus a terminal mapping on both clients.
21. **Web/mobile publishable-key asymmetry** (build-time `EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY` on rails vs
    server-served on web) got its comment correction in the fix round; the parity assertion (mobile compares
    the served key against its own and shows "Enrolment unavailable" on mismatch) and the rails filler-key
    rule (item 1) stay open. A one-sided credential rotation splits the merchant account.
22. **Console-side debt this plan already owns** (from the same review, recorded so it is not re-litigated on
    the storefront): `validateOfferInput` was dead code on main and gains its callers here (Tasks 3-4); the
    2..12 instalment clamp in the storefront's create path silently agrees with the DDL pair-check today and
    diverges the moment this plan relaxes that CHECK — if Task 3 changes the constraint, change the clamp
    (or delete it) in the same window.

## Plan self-review notes (author, 2027-01-01)

**Spec §7 coverage map (requirement → task):**

| Spec §7 requirement | Task |
|---|---|
| New "Direct enrolment" tab between Batches and Tuition | 9 |
| List shows window status, seats used vs capacity, price, confirmed revenue, active/retired toggle | 5 (computed fields), 9 (render) |
| Validation: closes > opens; price > 0; instalment consistency; area offered by batch; closes ≤ training start | 3 (+existing rules reused on edit via merged view, task 6) |
| Capacity ≥ already-paid count, error names the count | 2 step 2 (trigger owns the rule), 6 step 4 (route relays 409), 13 (proof on real Postgres) |
| Pending checkouts sub-list (started-unpaid/failed/expired/flagged/captured_no_seat) | 5 step 4, 10 |
| Paid enrolments flow into Applications tagged `self_service`, no duplicate roster | 5 step 5, 8, 10 step 2 |
| Mark-refunded is audited (§8) | 1, 6 step 5, 10 |
| Terms 409 `terms_stale` operational story (§8) | 9 (AuditNote), 11 |
| Degraded "not provisioned" banner, never 500 | 5, 9, 10 (banner markup) |
| Authz `programs:manage` on every handler; no Go catch-all | 5, 6 + correction section |

**Placeholder scan:** no "as before"/"similar to Task N" cross-references anywhere; every code block is complete against files read on main at `2e9d97c4f`. (The only literal "TBD" is deferred item 3, where an owner has genuinely not been named yet — that is the honest state, not a drafting gap.) Two cites were corrected against the code while drafting: the research input's `signInAdmin` does not exist as an export — the real helper is `adminLoginViaUi` (`tests/e2e/admin/helpers.ts:38`), and Task 12 uses the Bearer seam (`adminBearer`/`goTrueToken`) instead, which is what `assertAdminPermission` actually validates; and `directEnrol.ts:182-184` ("1 monthly payments") exists only on the storefront branch, so item 6 attributes it there.

**Type-consistency check:** `AdminDirectOffer` is defined twice by design (route export in frontend-web TS, service copy in frontend-admin TS — the apps share no package); field names match the GET payload verbatim. `DirectOfferInput` (service) ⊇ parser output (route). `windowState` values are the shared `DirectOfferState` union strings; badge tones added in Task 8 cover every value plus `flagged`/`captured_no_seat`/`self_service`. RPC verdict strings (`moved|noop|paid_terminal|not_found|bad_to`) appear identically in the SQL (Task 2), route mapping (Task 6), service return contract (Task 7), and replay asserts (Task 13).

**Decisions still needing owner sign-off:** (a) refund rail — Plan 2 ships annotation only; who initiates the Paystack refund and what happens to the roster afterwards is unresolved by ruling and listed as deferred item 13; (b) expired-writer semantics — the operator button is currently the ONLY writer of `expired` (deferred item 14); (c) badge design (a) a persisted `source` column vs chosen (b) read-time derivation from `selected_options.direct_offer` — (b) was ruled (R7) but remains reversible if the owner wants badges queryable without jsonb.

## Controller revision (2027-01-01, after the storefront final review)

Three edits landed on this draft, all verified against code rather than recollection:

1. **R3 is now atomic.** The draft had Task 6 count paid seats and then `UPDATE` the offer in a second statement, while R3 demands one transaction, and its own step text conceded the gap. Fixed by moving the rule into a `BEFORE UPDATE` row trigger (Task 2 Step 2) that runs while the write holds the offer row lock — the same lock `confirm_direct_enrolment` takes at `20273300000001:38-39` — so a confirm committing mid-edit can no longer leave capacity below the paid count. Verified at source: `offer_id` and `status IN (…,'paid')` exist as used (`20273300000000:46,59-60`), the confirm function locks that row before counting, and `capacity` is nullable with a `> 0` CHECK, which is why the replay fixture needed a SECOND paid row before case 9 could distinguish "refused" from "blocked by the CHECK anyway".
2. **Two research-input cites corrected, and confirmed correct in the draft** — `tests/e2e/admin/helpers.ts` exports `adminLoginViaUi` (:38) and `adminAccessToken` (:63) with no `signInAdmin`; the `check-no-alert-confirm` guard belongs to `mobile-app/reactnative/package.json:23`, not `frontend-web`, which is why the Global Constraints line now says "no lint gate — reviewers enforce" instead of citing a script.
3. **Base state pinned** above, so an executor cannot assume the storefront-only `termsVersion` public field or the storefront line anchors while the branch is still unlanded.
