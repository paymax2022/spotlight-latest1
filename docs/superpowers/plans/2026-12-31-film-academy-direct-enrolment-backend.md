# Film Academy Direct Enrolment — Backend Plane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the self-service direct-enrolment backend for the Film Academy: two new tables + a seat-guarded RPC, BFF endpoints (`GET` offer catalogue attach, `POST /api/academy/enrol`, `POST /api/academy/enrol/verify`), and settlement hooks into the existing Go-rails fulfilment — so a verified payment approves its own application and unlocks the existing learn surface.

**Architecture:** A direct enrolment is an application that approves itself, after the server has verified payment, inside one database transaction. Money verification is NOT re-implemented here: enrolment materialises a normal `academy_installment_plans` + payment schedule (full-pay = `installments_count = 1`), so the unchanged Go confirm rails (`/api/finance/academy/tuition/confirm`, `/internal/…`) and fulfilment (`academy-tuition-fulfil.ts`) settle the charge; the BFF adds only the seat-guarded `confirm_direct_enrolment` RPC on top of the existing post-confirm side effects.

**Tech Stack:** Supabase Postgres (plpgsql migrations), Next.js App Router BFF (frontend-web), vitest (existing `tests/unit/academy/fakeDb.ts` pattern), bash+psql replay proof.

**Spec:** `docs/superpowers/specs/2026-12-31-film-academy-signature-studio-design.md` — read it alongside this plan. This plan implements **§4 (data + RPC), §5 (learner API), the fulfilment hooks of §4.3, and §9.1–9.3 (migration/BFF-unit/golden-path gates) only**. Admin console (§7) is Plan 2; Signature Studio storefront UI (§6) is Plan 3.

## Global Constraints

- Work on branch `feat/mobile-menu-visibility` from repo root `/Users/paymax/Documents/spotlight/main`. Parallel sessions have dirty files in the tree: **stage only the exact files named by each task — never `git add -A` or `git add .`**.
- **Commit ≠ push.** Do not push, open PRs, or merge; each publishing action needs its own explicit owner authorization.
- Money vocabulary: academy tables store **naira** `numeric(12,2)`; kobo (`×100`) only at the Paystack gateway boundary. Never trust a client-sent amount or payment state.
- Migration versions must be strictly above every observed version: tracked-tree top `20272100000000`, local shared-DB top `20273200000001` (applied from other branches). This plan uses `20273300000000`/`20273300000001` — renumbered at execution start because the original `202719…` slot was taken by the committed `rising_star_editions` migration; `bash scripts/ci/check-migration-versions.sh` (repo root) must stay green.
- New identifiers use the British spellings `academy_direct_offers`, `academy_self_enrolments`, `instalments` (the existing table `academy_enrollments` — American — is a different, pre-existing thing; do not confuse them).
- All DB access runs through the service-role `createAdminClient()`; both new tables get `ENABLE ROW LEVEL SECURITY` with **no policies** (invisible to anon/authenticated via PostgREST) plus `revoke all ... from public, anon, authenticated` followed by an explicit `grant all ... to service_role` (precedent `20271099000005_film_academy_pilot_unlocks.sql:50`; the explicit grant is mandatory — plain-image chain replay has no ALTER DEFAULT PRIVILEGES handing service_role the table, and the pooling plane already paid for that omission in `20273000000003`). The RPC is `SECURITY DEFINER`, revoked from PUBLIC/anon/authenticated, granted to `service_role` only.
- The existing application→approval flow must stay behaviourally untouched except two additive hook lines (Tasks 4, 7) that no-op for non-direct applications.
- Divergence from spec text, deliberate: the spec says the self-enrolment application is created `submitted`; the real `academy_applications.status` vocabulary used by `app/api/academy/apply/route.ts:551` is **`'pending'`** — use `'pending'`.
- Never print secret values in code, tests, logs, or commits; env var names only. Local dev DB connection (already established): `psql -h 127.0.0.1 -p 54322 -U postgres` with `PGPASSWORD=postgres`.
- Tests run from `frontend-web/`: `npx vitest run <spec path>`. Typecheck: `npx tsc --noEmit` from `frontend-web/`.

## File Structure

| File | Responsibility |
|---|---|
| `supabase/migrations/20273300000000_academy_direct_enrolment_tables.sql` | DDL: offers + self-enrolments, indexes, checks, RLS (Task 1) |
| `supabase/migrations/20273300000001_academy_direct_enrolment_rpc.sql` | `confirm_direct_enrolment` RPC + grants (Task 2) |
| `scripts/academy-direct-enrolment-replay.sh` | psql replay proof of the RPC guards (Task 2) |
| `frontend-web/src/server/services/academy/directEnrol.ts` | Types, pure helpers, offer read, enrol, settle services (Tasks 3–6) |
| `frontend-web/tests/unit/academy/fakeDb.ts` | Extended: in-memory `insert`, `single`, `rpc` support (Task 4) |
| `frontend-web/tests/unit/academy-direct/direct-enrol-helpers.spec.ts` | Pure helper units (Task 3) |
| `frontend-web/tests/unit/academy-direct/direct-offers-read.spec.ts` | Catalogue read + degradation (Task 4) |
| `frontend-web/tests/unit/academy-direct/create-self-enrolment.spec.ts` | Enrol service units (Task 5) |
| `frontend-web/tests/unit/academy-direct/settle.spec.ts` | Settle service units (Task 6) |
| `frontend-web/tests/unit/academy-direct/enrol-route.spec.ts` | POST enrol route glue (Task 5) |
| `frontend-web/tests/unit/academy-direct/verify-route.spec.ts` | POST verify route incl. Go-proxy result mapping (Task 6) |
| `frontend-web/app/api/academy/enrol/route.ts` | POST create-enrolment endpoint (Task 5) |
| `frontend-web/app/api/academy/enrol/verify/route.ts` | POST verify endpoint (Task 6) |
| `frontend-web/app/api/academy/apply/route.ts` | GET overview gains `directOffers` (Task 4) |
| `frontend-web/src/server/payments/academy-tuition-fulfil.ts` | Settle hook in `postInstallmentPaidEffects` (Task 7) |
| `frontend-web/app/api/academy/installments/pay/route.ts` | Settle hook after member confirm (Task 7) |
| `frontend-web/tests/unit/golden-path/academy-direct-enrol.spec.ts` | Golden path chain (Task 8) |
| `docs/superpowers/integration-status/academy-direct-enrolment.md` | Built/reused/tested matrix (Task 8) |

All paths are relative to repo root unless noted. `frontend-web` route files import via the `@/` alias (configured in `vitest.config.ts` aliases, `environment: 'node'`, include `tests/unit/**/*.test.ts|spec.ts`).

---

### Task 1: Migration — `academy_direct_offers` + `academy_self_enrolments`

**Files:**
- Create: `supabase/migrations/20273300000000_academy_direct_enrolment_tables.sql`
- (Verification only against local dev DB at 127.0.0.1:54322)

**Interfaces:**
- Consumes: existing `academy_batches(id uuid)`, `academy_interest_areas(slug text UNIQUE)`, `academy_applications(id uuid)`, `academy_installment_plans`, `academy_installment_payments`.
- Produces: the two tables with the exact columns used by Tasks 3–7; constraint names below are asserted by the replay script.

- [ ] **Step 1: Write the migration file**

```sql
-- supabase/migrations/20273300000000_academy_direct_enrolment_tables.sql
-- Film Academy self-service direct enrolment: published offers + checkout state machine.
-- Spec: docs/superpowers/specs/2026-12-31-film-academy-signature-studio-design.md §4.2
-- Naira convention preserved (numeric(12,2)); kobo only at the gateway boundary.
-- Offers are retired (is_active = false), never deleted: enrolments FK with RESTRICT.

create table if not exists public.academy_direct_offers (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.academy_batches(id),
  area_slug text not null references public.academy_interest_areas(slug) on update cascade,
  enrol_opens_at timestamptz,
  enrol_closes_at timestamptz,
  capacity integer,
  full_pay_price_ngn numeric(12,2) not null,
  allow_instalments boolean not null default false,
  instalments_count integer,
  fee_frequency text,
  fee_start_offset_days integer not null default 0,
  is_active boolean not null default true,
  terms_version text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint academy_direct_offers_window_check
    check (enrol_opens_at is null or enrol_closes_at is null or enrol_closes_at > enrol_opens_at),
  constraint academy_direct_offers_capacity_check check (capacity is null or capacity > 0),
  constraint academy_direct_offers_price_check check (full_pay_price_ngn > 0),
  constraint academy_direct_offers_offset_check check (fee_start_offset_days >= 0),
  constraint academy_direct_offers_instalment_pair_check check (
    (allow_instalments and instalments_count is not null and fee_frequency is not null
      and instalments_count between 2 and 12 and fee_frequency in ('weekly','biweekly','monthly'))
    or (not allow_instalments and instalments_count is null and fee_frequency is null)
  )
);

create unique index if not exists academy_direct_offers_batch_area_key
  on public.academy_direct_offers (batch_id, area_slug);
create index if not exists academy_direct_offers_active_idx
  on public.academy_direct_offers (is_active);

alter table public.academy_direct_offers enable row level security;
revoke all on public.academy_direct_offers from public, anon, authenticated;
grant all on public.academy_direct_offers to service_role;

create table if not exists public.academy_self_enrolments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  offer_id uuid not null references public.academy_direct_offers(id) on delete restrict,
  batch_id uuid not null,
  area_slug text not null,
  application_id uuid not null references public.academy_applications(id),
  payment_mode text not null,
  price_snapshot_ngn numeric(12,2) not null,
  status text not null default 'pending',
  paystack_reference text not null unique,
  idempotency_key text not null,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint academy_self_enrolments_mode_check check (payment_mode in ('full','instalments')),
  constraint academy_self_enrolments_status_check
    check (status in ('pending','paid','failed','expired','flagged','captured_no_seat')),
  constraint academy_self_enrolments_price_check check (price_snapshot_ngn > 0),
  constraint academy_self_enrolments_idempotency_key_unique unique (user_id, idempotency_key)
);

create unique index if not exists academy_self_enrolments_application_key
  on public.academy_self_enrolments (application_id);
create unique index if not exists academy_self_enrolments_active_per_offer
  on public.academy_self_enrolments (user_id, batch_id, area_slug)
  where status in ('pending','paid');
create index if not exists academy_self_enrolments_offer_status_idx
  on public.academy_self_enrolments (offer_id, status);

alter table public.academy_self_enrolments enable row level security;
revoke all on public.academy_self_enrolments from public, anon, authenticated;
grant all on public.academy_self_enrolments to service_role;

-- academy-plane convention: updated_at maintained by trigger (mirrors
-- trg_installment_plans_updated_at in 20260603000000_academy_installment_payments.sql)
drop trigger if exists trg_academy_direct_offers_updated_at on public.academy_direct_offers;
create trigger trg_academy_direct_offers_updated_at
  before update on public.academy_direct_offers
  for each row execute function public.set_updated_at();

drop trigger if exists trg_academy_self_enrolments_updated_at on public.academy_self_enrolments;
create trigger trg_academy_self_enrolments_updated_at
  before update on public.academy_self_enrolments
  for each row execute function public.set_updated_at();
```

- [ ] **Step 2: Version-order check**

Run from repo root: `bash scripts/ci/check-migration-versions.sh`
Expected: exit 0 (no duplicate version; 20273300000000 is above every observed version).

- [ ] **Step 3: Apply to the local dev DB and verify shape**

If a prior partial run left the tables behind with an older definition, `create table if not exists` silently keeps the OLD constraints — re-apply from clean instead: `drop table if exists public.academy_self_enrolments; drop table if exists public.academy_direct_offers;` (only these two tables; they exist solely for this plan) before the `psql -f` below.

```bash
PGPASSWORD=postgres psql -h 127.0.0.1 -p 54322 -U postgres -d postgres \
  -f supabase/migrations/20273300000000_academy_direct_enrolment_tables.sql
```
Then: `PGPASSWORD=postgres psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -c "\d academy_direct_offers" -c "\d academy_self_enrolments"`
Expected: both tables listed with all constraints and indexes above; `Row security: enabled` on both.

- [ ] **Step 4: Negative DDL probes (mutation-proof of the checks)**

```bash
PGPASSWORD=postgres psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=0 <<'SQL'
-- each must FAIL with its constraint name in the error
begin; insert into academy_direct_offers (batch_id, area_slug, full_pay_price_ngn, capacity)
  select id,'acting',100,0 from academy_batches limit 1; rollback;
begin; insert into academy_direct_offers (batch_id, area_slug, full_pay_price_ngn, allow_instalments, instalments_count, fee_frequency)
  select id,'acting',100,true,4,null from academy_batches limit 1; rollback;
begin; insert into academy_direct_offers (batch_id, area_slug, full_pay_price_ngn, allow_instalments, instalments_count, fee_frequency)
  select id,'acting',100,true,null,'monthly' from academy_batches limit 1; rollback;
begin; insert into academy_direct_offers (batch_id, area_slug, full_pay_price_ngn, enrol_opens_at, enrol_closes_at)
  select id,'acting',100,now(),'2020-01-01' from academy_batches limit 1; rollback;
SQL
```
Expected: four `ERROR … violates check constraint "academy_direct_offers_(capacity|instalment_pair|instalment_pair|window)_check"`. The area slug `'acting'` is a real `academy_interest_areas.slug` locally; on other databases run `SELECT slug FROM academy_interest_areas LIMIT 1;` and substitute a real one if a probe fails on the FK rather than the check. The two instalment_pair probes cover both NULL directions (null frequency, null count) — the explicit `is not null` conjuncts exist because Postgres CHECKs pass on a NULL result. Also prove the updated_at triggers fire. `now()` is transaction-stable, so a same-transaction `insert → update → assert updated_at > created_at` can never pass; use either: (a) two transactions — insert and commit, then in a fresh transaction `UPDATE` the row and assert `updated_at > created_at`, or (b) single-transaction sentinel proof — after inserting, `UPDATE ... SET updated_at = '2000-01-01'` is itself the trigger's override target, so assert the stored value is NOT the sentinel but the transaction timestamp after any subsequent UPDATE. Delete any fixture rows afterwards.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20273300000000_academy_direct_enrolment_tables.sql
git commit -m "feat(academy): direct-offer and self-enrolment tables for signature studio storefront"
```

---

### Task 2: RPC `confirm_direct_enrolment` + replay proof script

**Files:**
- Create: `supabase/migrations/20273300000001_academy_direct_enrolment_rpc.sql`
- Create: `scripts/academy-direct-enrolment-replay.sh`

**Interfaces:**
- Consumes: Task 1 tables + `academy_installment_plans(application_id, batch_id, …)`, `academy_installment_payments(plan_id, installment_number, status)`, `academy_applications`.
- Produces: `public.confirm_direct_enrolment(p_enrolment_id uuid) RETURNS text` returning one of `'approved' | 'noop' | 'sold_out' | 'unpaid' | 'not_found' | 'captured_no_seat' | 'expired' | 'flagged' | 'failed'`; service_role execute only. Task 6 calls it via `db.rpc('confirm_direct_enrolment', { p_enrolment_id })`.

- [ ] **Step 1: Write the RPC migration**

```sql
-- supabase/migrations/20273300000001_academy_direct_enrolment_rpc.sql
-- Seat-guarded, idempotent promotion of a self-enrolment after the Go rails have
-- already settled the first payment. ONE transaction per call (plpgsql).
-- Never called from a client: service_role only, via the BFF verify route or the
-- fulfilment hooks. Spec §4.2 step-list.

create or replace function public.confirm_direct_enrolment(p_enrolment_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_enrol public.academy_self_enrolments%rowtype;
  v_offer public.academy_direct_offers%rowtype;
  v_paid_count integer;
  v_first_paid boolean;
  v_app_status text;
begin
  select * into v_enrol from public.academy_self_enrolments
    where id = p_enrolment_id for update;
  if not found then return 'not_found'; end if;
  if v_enrol.status = 'paid' then return 'noop'; end if;
  if v_enrol.status not in ('pending','failed') then return v_enrol.status; end if;

  -- money truth comes from the normal rails: installment #1 must be settled (paid)
  -- on this application's plan before anything is approved.
  select exists (
    select 1
      from public.academy_installment_payments p
      join public.academy_installment_plans pl on pl.id = p.plan_id
     where pl.application_id = v_enrol.application_id
       and p.installment_number = 1
       and p.status = 'paid'
  ) into v_first_paid;
  if not v_first_paid then return 'unpaid'; end if;

  select * into v_offer from public.academy_direct_offers
    where id = v_enrol.offer_id for update;

  if v_offer.capacity is not null then
    select count(*) into v_paid_count from public.academy_self_enrolments
     where offer_id = v_offer.id and status = 'paid';
    if v_paid_count >= v_offer.capacity then
      update public.academy_self_enrolments
         set status = 'captured_no_seat', updated_at = now()
       where id = v_enrol.id;
      return 'sold_out';
    end if;
  end if;

  -- Adjudication seam (R9): lock and read the application before writing it —
  -- same lock order enrolment -> offer -> application. Never overwrite a
  -- decided application, and never claim a transition we did not cause.
  select status into v_app_status from public.academy_applications
    where id = v_enrol.application_id for update;

  if v_app_status in ('approved','enrolled') then
    -- entitlement already granted out-of-band: record the payment, flip the
    -- enrolment, return noop so callers skip confirmation side effects.
    update public.academy_self_enrolments
       set status = 'paid', confirmed_at = now(), updated_at = now()
     where id = v_enrol.id;
    return 'noop';
  end if;

  if v_app_status is null or v_app_status not in ('pending','submitted') then
    -- rejected (or any unexpected/NULL state): money was captured but the
    -- application was denied -> admin exception queue, never auto-approve.
    update public.academy_self_enrolments
       set status = 'flagged', updated_at = now()
     where id = v_enrol.id;
    return 'flagged';
  end if;

  update public.academy_applications
     set status = 'approved', reviewed_at = now(), updated_at = now()
   where id = v_enrol.application_id;
  update public.academy_self_enrolments
     set status = 'paid', confirmed_at = now(), updated_at = now()
   where id = v_enrol.id;
  return 'approved';
end $$;

revoke all on function public.confirm_direct_enrolment(uuid) from public, anon, authenticated;
grant execute on function public.confirm_direct_enrolment(uuid) to service_role;
```

- [ ] **Step 2: Apply it**

```bash
PGPASSWORD=postgres psql -h 127.0.0.1 -p 54322 -U postgres -d postgres \
  -f supabase/migrations/20273300000001_academy_direct_enrolment_rpc.sql
```
Expected: `CREATE FUNCTION`, `REVOKE`, `GRANT`.

- [ ] **Step 3: Write the replay proof script**

```bash
#!/usr/bin/env bash
# scripts/academy-direct-enrolment-replay.sh
# Proves confirm_direct_enrolment guards against a Supabase-local Postgres by
# replaying fixtures inside ONE transaction that is always rolled back:
#   1) unsettled payment  -> 'unpaid', application untouched
#   2) settled payment    -> 'approved', application approved, enrolment paid
#   3) double confirm     -> 'noop'
#   4) capacity exhausted -> 'sold_out' + 'captured_no_seat', application NOT approved
#   5) RPC not executable by authenticated
#   6) admin-rejected application + settled money -> 'flagged', application stays rejected
#   7) pre-approved application -> enrolment paid but return 'noop' (no re-approval)
set -euo pipefail
DB_URL="${DB_URL:-postgres://postgres:postgres@127.0.0.1:54322/postgres}"

psql "$DB_URL" -v ON_ERROR_STOP=1 -X -q <<'SQL'
begin;

insert into public.academy_batches (batch_name, start_date, training_schedule, duration_weeks)
values ('REPLAY direct-enrol batch', current_date + 30, 'weekends', 4)
returning id as b_id \gset

insert into public.academy_interest_areas (slug, label, fee_ngn, is_active, sort_order)
values ('replay-craft','Replay Craft',0,true,9999)
on conflict (slug) do nothing;

insert into public.academy_direct_offers
  (batch_id, area_slug, full_pay_price_ngn, capacity, enrol_opens_at, enrol_closes_at)
values (:'b_id', 'replay-craft', 100000, 1, now() - interval '1 hour', now() + interval '7 days')
returning id as o_id \gset

-- learner A: application + plan + PAID first installment + pending enrolment
-- (applications.user_id stays NULL in fixtures: live FK -> user_profiles -> auth.users;
--  no guard reads it — see self-enrolments.user_id for the NOT NULL uuid side)
insert into public.academy_applications
  (batch_id, user_id, full_name, email, phone, talent_category, status, payment_preference, tuition_total_ngn)
values (:'b_id', null, 'Replay A', 'replay-a@example.invalid', '+2348000000001',
        'film_production', 'pending', 'one_off', 100000)
returning id as a1_id \gset
insert into public.academy_installment_plans
  (application_id, batch_id, total_amount_ngn, installments_count, frequency, status)
values (:'a1_id', :'b_id', 100000, 1, 'monthly', 'active')
returning id as p1_id \gset
insert into public.academy_installment_payments
  (plan_id, installment_number, amount_ngn, due_date, status)
values (:'p1_id', 1, 100000, current_date, 'paid')
returning id as pay1_id \gset
insert into public.academy_self_enrolments
  (user_id, offer_id, batch_id, area_slug, application_id, payment_mode,
   price_snapshot_ngn, status, paystack_reference, idempotency_key)
values (gen_random_uuid(), :'o_id', :'b_id', 'replay-craft', :'a1_id', 'full',
        100000, 'pending', 'replay-ref-a', 'replay-key-a')
returning id as e1_id \gset

-- learner C: payment NOT settled -> unpaid, and application stays pending
insert into public.academy_applications
  (batch_id, user_id, full_name, email, phone, talent_category, status, payment_preference, tuition_total_ngn)
values (:'b_id', null, 'Replay C', 'replay-c@example.invalid', '+2348000000003',
        'film_production', 'pending', 'one_off', 100000)
returning id as a3_id \gset
insert into public.academy_installment_plans
  (application_id, batch_id, total_amount_ngn, installments_count, frequency, status)
values (:'a3_id', :'b_id', 100000, 1, 'monthly', 'active')
returning id as p3_id \gset
insert into public.academy_installment_payments
  (plan_id, installment_number, amount_ngn, due_date, status)
values (:'p3_id', 1, 100000, current_date, 'pending')
returning id as pay3_id \gset
insert into public.academy_self_enrolments
  (user_id, offer_id, batch_id, area_slug, application_id, payment_mode,
   price_snapshot_ngn, status, paystack_reference, idempotency_key)
values (gen_random_uuid(), :'o_id', :'b_id', 'replay-craft', :'a3_id', 'full',
        100000, 'pending', 'replay-ref-c', 'replay-key-c')
returning id as e3_id \gset

create temporary table replay_results (n int primary key, r text);

insert into replay_results values (0, public.confirm_direct_enrolment(:'e3_id'::uuid));
insert into replay_results values (1, public.confirm_direct_enrolment(:'e1_id'::uuid));
insert into replay_results values (2, public.confirm_direct_enrolment(:'e1_id'::uuid));

-- learner B: settled payment but the single seat is gone -> sold_out
insert into public.academy_applications
  (batch_id, user_id, full_name, email, phone, talent_category, status, payment_preference, tuition_total_ngn)
values (:'b_id', null, 'Replay B', 'replay-b@example.invalid', '+2348000000002',
        'film_production', 'pending', 'one_off', 100000)
returning id as a2_id \gset
insert into public.academy_installment_plans
  (application_id, batch_id, total_amount_ngn, installments_count, frequency, status)
values (:'a2_id', :'b_id', 100000, 1, 'monthly', 'active')
returning id as p2_id \gset
insert into public.academy_installment_payments
  (plan_id, installment_number, amount_ngn, due_date, status)
values (:'p2_id', 1, 100000, current_date, 'paid')
returning id as pay2_id \gset
insert into public.academy_self_enrolments
  (user_id, offer_id, batch_id, area_slug, application_id, payment_mode,
   price_snapshot_ngn, status, paystack_reference, idempotency_key)
values (gen_random_uuid(), :'o_id', :'b_id', 'replay-craft', :'a2_id', 'full',
        100000, 'pending', 'replay-ref-b', 'replay-key-b')
returning id as e2_id \gset
insert into replay_results values (3, public.confirm_direct_enrolment(:'e2_id'::uuid));

-- learner D: PAID installment but admin REJECTED the application -> flagged, never approved.
-- academy_direct_offers_batch_area_key is UNIQUE (batch_id, area_slug), so D's uncapped
-- offer rides its own fixture batch; the application stays on :'b_id' (the duplicate-batch
-- application trigger only fires per batch, and emails are distinct).
insert into public.academy_batches (batch_name, start_date, training_schedule, duration_weeks)
values ('REPLAY direct-enrol batch D', current_date + 30, 'weekends', 4)
returning id as bd_id \gset
insert into public.academy_applications
  (batch_id, user_id, full_name, email, phone, talent_category, status, payment_preference, tuition_total_ngn)
values (:'b_id', null, 'Replay D', 'replay-d@example.invalid', '+2348000000004',
        'film_production', 'rejected', 'one_off', 100000)
returning id as a4_id \gset
insert into public.academy_installment_plans
  (application_id, batch_id, total_amount_ngn, installments_count, frequency, status)
values (:'a4_id', :'b_id', 100000, 1, 'monthly', 'active')
returning id as p4_id \gset
insert into public.academy_installment_payments
  (plan_id, installment_number, amount_ngn, due_date, status)
values (:'p4_id', 1, 100000, current_date, 'paid')
returning id as pay4_id \gset
-- capacity 1 is already consumed by learner A ('paid'); use a second uncapped offer
-- on D's dedicated batch (see note above).
insert into public.academy_direct_offers
  (batch_id, area_slug, full_pay_price_ngn, capacity, enrol_opens_at, enrol_closes_at)
values (:'bd_id', 'replay-craft', 100000, null, now() - interval '1 hour', now() + interval '7 days')
returning id as o4_id \gset
insert into public.academy_self_enrolments
  (user_id, offer_id, batch_id, area_slug, application_id, payment_mode,
   price_snapshot_ngn, status, paystack_reference, idempotency_key)
values (gen_random_uuid(), :'o4_id', :'b_id', 'replay-craft', :'a4_id', 'full',
        100000, 'pending', 'replay-ref-d', 'replay-key-d')
returning id as e4_id \gset
insert into replay_results values (4, public.confirm_direct_enrolment(:'e4_id'::uuid));

-- learner E: PAID installment, application ALREADY approved out-of-band -> paid + noop
-- (own fixture batch for the same unique-(batch_id, area_slug) offer reason as D)
insert into public.academy_batches (batch_name, start_date, training_schedule, duration_weeks)
values ('REPLAY direct-enrol batch E', current_date + 30, 'weekends', 4)
returning id as be_id \gset
insert into public.academy_applications
  (batch_id, user_id, full_name, email, phone, talent_category, status, payment_preference, tuition_total_ngn)
values (:'b_id', null, 'Replay E', 'replay-e@example.invalid', '+2348000000005',
        'film_production', 'approved', 'one_off', 100000)
returning id as a5_id \gset
insert into public.academy_installment_plans
  (application_id, batch_id, total_amount_ngn, installments_count, frequency, status)
values (:'a5_id', :'b_id', 100000, 1, 'monthly', 'active')
returning id as p5_id \gset
insert into public.academy_installment_payments
  (plan_id, installment_number, amount_ngn, due_date, status)
values (:'p5_id', 1, 100000, current_date, 'paid')
returning id as pay5_id \gset
insert into public.academy_direct_offers
  (batch_id, area_slug, full_pay_price_ngn, capacity, enrol_opens_at, enrol_closes_at)
values (:'be_id', 'replay-craft', 100000, null, now() - interval '1 hour', now() + interval '7 days')
returning id as o5_id \gset
insert into public.academy_self_enrolments
  (user_id, offer_id, batch_id, area_slug, application_id, payment_mode,
   price_snapshot_ngn, status, paystack_reference, idempotency_key)
values (gen_random_uuid(), :'o5_id', :'b_id', 'replay-craft', :'a5_id', 'full',
        100000, 'pending', 'replay-ref-e', 'replay-key-e')
returning id as e5_id \gset
insert into replay_results values (5, public.confirm_direct_enrolment(:'e5_id'::uuid));

do $$
declare v text;
begin
  select r into v from replay_results where n = 0;
  if v is distinct from 'unpaid' then raise exception 'guard unpaid failed: got %', v; end if;
  if exists (select 1 from public.academy_applications a
             join public.academy_self_enrolments e on e.application_id = a.id
             where e.paystack_reference = 'replay-ref-c' and a.status = 'approved') then
    raise exception 'guard unpaid leaked an approval';
  end if;

  select r into v from replay_results where n = 1;
  if v is distinct from 'approved' then raise exception 'guard approve failed: got %', v; end if;
  if not exists (select 1 from public.academy_applications a
                  join public.academy_self_enrolments e on e.application_id = a.id
                 where e.paystack_reference = 'replay-ref-a'
                   and a.status = 'approved' and e.status = 'paid' and e.confirmed_at is not null) then
    raise exception 'guard approve did not flip both rows';
  end if;

  select r into v from replay_results where n = 2;
  if v is distinct from 'noop' then raise exception 'guard idempotent noop failed: got %', v; end if;

  select r into v from replay_results where n = 3;
  if v is distinct from 'sold_out' then raise exception 'guard capacity failed: got %', v; end if;
  if not exists (select 1 from public.academy_self_enrolments
                  where paystack_reference = 'replay-ref-b' and status = 'captured_no_seat') then
    raise exception 'guard capacity did not record captured_no_seat';
  end if;
  if exists (select 1 from public.academy_applications a
              join public.academy_self_enrolments e on e.application_id = a.id
             where e.paystack_reference = 'replay-ref-b' and a.status = 'approved') then
    raise exception 'guard capacity approved a seatless learner';
  end if;

  select r into v from replay_results where n = 4;
  if v is distinct from 'flagged' then raise exception 'guard adjudication failed: rejected app returned %', v; end if;
  if not exists (select 1 from public.academy_applications a
                  join public.academy_self_enrolments e on e.application_id = a.id
                 where e.paystack_reference = 'replay-ref-d'
                   and a.status = 'rejected' and e.status = 'flagged') then
    raise exception 'guard adjudication overwrote a rejection or mis-stamped the enrolment';
  end if;

  select r into v from replay_results where n = 5;
  if v is distinct from 'noop' then raise exception 'guard pre-approved failed: got %', v; end if;
  if not exists (select 1 from public.academy_self_enrolments
                  where paystack_reference = 'replay-ref-e'
                    and status = 'paid' and confirmed_at is not null) then
    raise exception 'guard pre-approved did not record the payment as paid';
  end if;

  if has_function_privilege('authenticated', 'public.confirm_direct_enrolment(uuid)', 'EXECUTE') then
    raise exception 'guard grants failed: authenticated can execute the RPC';
  end if;

  raise notice 'ALL REPLAY GUARDS PASSED';
end $$;

rollback;
SQL

echo "replay OK: confirm_direct_enrolment guards verified against $DB_URL"
```

Save it exactly like that, then `chmod +x scripts/academy-direct-enrolment-replay.sh`.

- [ ] **Step 4: Run it green**

Run: `bash scripts/academy-direct-enrolment-replay.sh`
Expected: `NOTICE: ALL REPLAY GUARDS PASSED` then `replay OK: …`.

- [ ] **Step 5: Mutation-prove the capacity guard**

```bash
sed 's/if v_paid_count >= v_offer.capacity/if false/' \
  supabase/migrations/20273300000001_academy_direct_enrolment_rpc.sql | \
  PGPASSWORD=postgres psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -f -
bash scripts/academy-direct-enrolment-replay.sh; echo "exit=$?"
```
Expected: the replay run FAILS with `ERROR: … guard capacity failed: got approved`. Then restore and re-run green:

```bash
PGPASSWORD=postgres psql -h 127.0.0.1 -p 54322 -U postgres -d postgres \
  -f supabase/migrations/20273300000001_academy_direct_enrolment_rpc.sql
bash scripts/academy-direct-enrolment-replay.sh
```
Expected: `replay OK: …` again.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20273300000001_academy_direct_enrolment_rpc.sql scripts/academy-direct-enrolment-replay.sh
git commit -m "feat(academy): seat-guarded confirm_direct_enrolment RPC with replay proof"
```

---

### Task 3: Pure helpers in `directEnrol.ts` (state machine, splits, due dates, offer validation)

**Files:**
- Create: `frontend-web/src/server/services/academy/directEnrol.ts`
- Test: `frontend-web/tests/unit/academy-direct/direct-enrol-helpers.spec.ts`

**Interfaces:**
- Consumes: nothing (pure module; no DB yet).
- Produces (exact exports used by Tasks 4–7 and Plan 2 admin endpoints):

```ts
export type PaymentMode = 'full' | 'instalments';
export type EnrolmentStatus = 'pending' | 'paid' | 'failed' | 'expired' | 'flagged' | 'captured_no_seat';
export type DirectOfferState = 'scheduled' | 'open' | 'closed' | 'retired';
export type InstalFrequency = 'weekly' | 'biweekly' | 'monthly';
export interface DirectOfferRow {
  id: string; batch_id: string; area_slug: string;
  enrol_opens_at: string | null; enrol_closes_at: string | null;
  capacity: number | null; full_pay_price_ngn: number | string;
  allow_instalments: boolean; instalments_count: number | null;
  fee_frequency: string | null; fee_start_offset_days: number | null;
  is_active: boolean; terms_version: string | null;
}
export interface SelfEnrolmentRow {
  id: string; user_id: string; offer_id: string; batch_id: string; area_slug: string;
  application_id: string; payment_mode: PaymentMode;
  price_snapshot_ngn: number | string; status: EnrolmentStatus;
  paystack_reference: string; idempotency_key: string; confirmed_at: string | null;
}
export interface OfferInput {
  batchId?: string; areaSlug?: string;
  enrolOpensAt?: string | null; enrolClosesAt?: string | null;
  capacity?: number | null; fullPayPriceNgn?: number | string | null;
  allowInstalments?: boolean; instalmentsCount?: number | null;
  feeFrequency?: string | null; feeStartOffsetDays?: number | null;
}
export function directOfferState(
  offer: Pick<DirectOfferRow, 'is_active' | 'enrol_opens_at' | 'enrol_closes_at'>,
  now?: Date,
): DirectOfferState;
export function splitInstalments(totalNgn: number, count: number): number[]; // naira, last absorbs remainder, sum*100 === round(total*100)
export function dueDatesFor(start: Date, count: number, frequency: InstalFrequency): string[]; // 'YYYY-MM-DD' UTC
export function validateOfferInput(input: OfferInput): string[]; // [] = valid; exact messages below
```

- [ ] **Step 1: Write the failing test**

```ts
// frontend-web/tests/unit/academy-direct/direct-enrol-helpers.spec.ts
import { describe, expect, it } from 'vitest';
import {
  directOfferState, splitInstalments, dueDatesFor, validateOfferInput,
} from '@/src/server/services/academy/directEnrol';

const iso = (d: Date) => d.toISOString();
const now = new Date('2027-01-15T12:00:00Z');

describe('directOfferState', () => {
  it('retires inactive offers regardless of window', () => {
    expect(directOfferState({ is_active: false, enrol_opens_at: null, enrol_closes_at: null }, now)).toBe('retired');
  });
  it('scheduled before opens, open inside, closed after', () => {
    expect(directOfferState({ is_active: true, enrol_opens_at: iso(new Date('2027-02-01T00:00:00Z')), enrol_closes_at: null }, now)).toBe('scheduled');
    expect(directOfferState({ is_active: true, enrol_opens_at: iso(new Date('2027-01-01T00:00:00Z')), enrol_closes_at: iso(new Date('2027-01-31T00:00:00Z')) }, now)).toBe('open');
    expect(directOfferState({ is_active: true, enrol_opens_at: null, enrol_closes_at: iso(new Date('2027-01-01T00:00:00Z')) }, now)).toBe('closed');
  });
  it('no dates means open', () => {
    expect(directOfferState({ is_active: true, enrol_opens_at: null, enrol_closes_at: null }, now)).toBe('open');
  });
});

describe('splitInstalments', () => {
  it('full pay is one row of the total', () => {
    expect(splitInstalments(75000, 1)).toEqual([75000]);
  });
  it('divides with remainder on the last installment', () => {
    const s = splitInstalments(100000, 3);
    expect(s).toEqual([33333.33, 33333.33, 33333.34]);
    expect(Math.round(s.reduce((a, b) => a + b, 0) * 100)).toBe(10000000);
  });
  it('rejects garbage', () => {
    expect(splitInstalments(0, 3)).toEqual([]);
    expect(splitInstalments(100, 0)).toEqual([]);
    expect(splitInstalments(100, 1.5)).toEqual([]);
  });
});

describe('dueDatesFor', () => {
  const start = new Date('2027-02-01T00:00:00Z');
  it('steps weekly', () => {
    expect(dueDatesFor(start, 3, 'weekly')).toEqual(['2027-02-01', '2027-02-08', '2027-02-15']);
  });
  it('steps biweekly', () => {
    expect(dueDatesFor(start, 2, 'biweekly')).toEqual(['2027-02-01', '2027-02-15']);
  });
  it('steps calendar months', () => {
    expect(dueDatesFor(start, 3, 'monthly')).toEqual(['2027-02-01', '2027-03-01', '2027-04-01']);
  });
});

describe('validateOfferInput', () => {
  const base = { batchId: 'b1', areaSlug: 'a1', fullPayPriceNgn: 1000 };
  it('accepts a minimal full-pay offer', () => {
    expect(validateOfferInput(base)).toEqual([]);
  });
  it('closes must be after opens', () => {
    expect(validateOfferInput({ ...base, enrolOpensAt: '2027-02-01T00:00:00Z', enrolClosesAt: '2027-01-01T00:00:00Z' }))
      .toContain('enrol_closes_at must be after enrol_opens_at');
  });
  it('price must be positive', () => {
    expect(validateOfferInput({ ...base, fullPayPriceNgn: 0 }))
      .toContain('full_pay_price_ngn must be greater than 0');
  });
  it('capacity must be positive when set', () => {
    expect(validateOfferInput({ ...base, capacity: 0 }))
      .toContain('capacity must be a positive integer (or null for unlimited)');
  });
  it('instalments need the full pair', () => {
    expect(validateOfferInput({ ...base, allowInstalments: true }))
      .toContain('instalments require a count between 2 and 12');
    expect(validateOfferInput({ ...base, allowInstalments: true, instalmentsCount: 4 }))
      .toContain("instalments require a frequency of 'weekly', 'biweekly' or 'monthly'");
    expect(validateOfferInput({ ...base, allowInstalments: true, instalmentsCount: 1, feeFrequency: 'weekly' }))
      .toContain('instalments require a count between 2 and 12');
  });
  it('instalment settings without the flag are rejected', () => {
    expect(validateOfferInput({ ...base, instalmentsCount: 3 }))
      .toContain('instalment settings are only valid when allow_instalments is true');
  });
  it('identity fields required', () => {
    expect(validateOfferInput({ ...base, batchId: '' }))
      .toContain('batchId and areaSlug are required');
  });
});
```

- [ ] **Step 2: Run to verify it fails**

From `frontend-web/`: `npx vitest run tests/unit/academy-direct/direct-enrol-helpers.spec.ts`
Expected: FAIL — cannot resolve `@/src/server/services/academy/directEnrol` (module does not exist).

- [ ] **Step 3: Implement the module (pure part)**

Create `frontend-web/src/server/services/academy/directEnrol.ts` with the exported types listed in Interfaces (write them verbatim) plus:

```ts
export function directOfferState(
  offer: Pick<DirectOfferRow, 'is_active' | 'enrol_opens_at' | 'enrol_closes_at'>,
  now = new Date(),
): DirectOfferState {
  if (!offer.is_active) return 'retired';
  if (offer.enrol_opens_at && now < new Date(offer.enrol_opens_at)) return 'scheduled';
  if (offer.enrol_closes_at && now > new Date(offer.enrol_closes_at)) return 'closed';
  return 'open';
}

export function splitInstalments(totalNgn: number, count: number): number[] {
  if (!Number.isFinite(totalNgn) || totalNgn <= 0 || !Number.isInteger(count) || count < 1) return [];
  const cents = Math.round(totalNgn * 100);
  const base = Math.floor(cents / count);
  const out: number[] = [];
  let remaining = cents;
  for (let i = 0; i < count; i++) {
    const take = i === count - 1 ? remaining : base;
    out.push(Number((take / 100).toFixed(2)));
    remaining -= take;
  }
  return out;
}

export function dueDatesFor(start: Date, count: number, frequency: InstalFrequency): string[] {
  const stepDays = frequency === 'weekly' ? 7 : frequency === 'biweekly' ? 14 : null;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(start.getTime());
    if (stepDays !== null) d.setUTCDate(d.getUTCDate() + stepDays * i);
    else d.setUTCMonth(d.getUTCMonth() + i);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

export function validateOfferInput(input: OfferInput): string[] {
  const errors: string[] = [];
  if (!input.batchId || !input.areaSlug) errors.push('batchId and areaSlug are required');
  if (input.enrolOpensAt && input.enrolClosesAt &&
      new Date(input.enrolClosesAt) <= new Date(input.enrolOpensAt)) {
    errors.push('enrol_closes_at must be after enrol_opens_at');
  }
  const price = Number(input.fullPayPriceNgn);
  if (!Number.isFinite(price) || price <= 0) errors.push('full_pay_price_ngn must be greater than 0');
  if (input.capacity !== null && input.capacity !== undefined) {
    if (!Number.isInteger(input.capacity) || (input.capacity as number) <= 0) {
      errors.push('capacity must be a positive integer (or null for unlimited)');
    }
  }
  if (input.allowInstalments) {
    const c = input.instalmentsCount;
    if (!Number.isInteger(c) || (c as number) < 2 || (c as number) > 12) {
      errors.push('instalments require a count between 2 and 12');
    }
    if (!['weekly', 'biweekly', 'monthly'].includes(String(input.feeFrequency))) {
      errors.push("instalments require a frequency of 'weekly', 'biweekly' or 'monthly'");
    }
  } else if (input.instalmentsCount != null || input.feeFrequency != null) {
    errors.push('instalment settings are only valid when allow_instalments is true');
  }
  if (input.feeStartOffsetDays != null && (!Number.isInteger(input.feeStartOffsetDays) || input.feeStartOffsetDays < 0)) {
    errors.push('fee_start_offset_days must be 0 or greater');
  }
  return errors;
}
```

- [ ] **Step 4: Run tests to verify they pass**

From `frontend-web/`: `npx vitest run tests/unit/academy-direct/direct-enrol-helpers.spec.ts`
Expected: all PASS (17 assertions across 4 describes).

- [ ] **Step 5: Commit**

```bash
git add frontend-web/src/server/services/academy/directEnrol.ts frontend-web/tests/unit/academy-direct/direct-enrol-helpers.spec.ts
git commit -m "feat(academy): direct-enrolment pure helpers (offer state, instalment split, due dates, validation)"
```

---

### Task 4: `listPublicDirectOffers` + fakeDb extension + overview attach

**Files:**
- Modify: `frontend-web/tests/unit/academy/fakeDb.ts` (add `insert`, `single`, `rpc`, `setRpc`, `inserts` bookkeeping — additive, existing tests only use `updates`)
- Modify: `frontend-web/src/server/services/academy/directEnrol.ts` (add the read service)
- Modify: `frontend-web/app/api/academy/apply/route.ts` (GET handler, `return successResponse({` at ~line 762)
- Test: `frontend-web/tests/unit/academy-direct/direct-offers-read.spec.ts`

**Interfaces:**
- Consumes: Task 3 types; `isIntakeOpen` from `./catalogue` (exported, signature `(batch: Pick<IntakeRow,'start_date'|'duration_weeks'|'status'>, today?: Date) => boolean`).
- Produces:

```ts
export interface PublicDirectOffer {
  offerId: string; batchId: string; areaSlug: string; areaLabel: string;
  enrolOpensAt: string | null; enrolClosesAt: string | null;
  fullPayPriceNgn: number;
  instalments: { count: number; frequency: InstalFrequency } | null;
  seatsLeft: number | null; // capacity - paid; null when uncapped
}
export interface PublicOffersResult { offers: PublicDirectOffer[]; degraded: boolean }
export async function listPublicDirectOffers(db: Db, now?: Date): Promise<PublicOffersResult>
```

`Db` (used by every service in this file from here on): `import type { createAdminClient } from '@/lib/supabase/server'; type Db = ReturnType<typeof createAdminClient>;`

- [ ] **Step 1: Extend fakeDb (this IS the test-first harness step — Step 2’s failing test exercises it)**

Apply these three edits to `frontend-web/tests/unit/academy/fakeDb.ts`:

1. After `const updates: Array<{ table: string; patch: Row }>;` (inside `fakeDb`), add:

```ts
  const inserts: Array<{ table: string; row: Row }> = [];
  const rpcCalls: Array<{ fn: string; args: Row }> = [];
  const rpcHandlers: Record<string, (args: Row) => { data: unknown; error: { message: string } | null }> = {};
  let serial = 0;
```

2. Inside `from(table)`’s `builder` object, add methods (keep `then` last):

```ts
        insert(payload: Row | Row[]) {
          if (error) return builder;
          const added = (Array.isArray(payload) ? payload : [payload]).map((r) => ({
            id: `${table}-${++serial}`, created_at: new Date(0).toISOString(), ...r,
          }));
          tables[table] = [...(tables[table] ?? []), ...added];
          added.forEach((row) => inserts.push({ table, row }));
          rows = added;
          return builder;
        },
        single() {
          return Promise.resolve(
            error ? { data: null, error } : rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: `fakeDb: expected 1 row, got ${rows.length}` } },
          );
        },
```

3. After the `db` object literal and before the cast, wire rpc + bookkeeping, and extend the returned type:

```ts
  (db as Row).rpc = async (fn: string, args: Row) => {
    rpcCalls.push({ fn, args });
    const h = rpcHandlers[fn];
    return h ? h(args) : { data: null, error: null };
  };
  (db as Row).inserts = inserts;
  (db as Row).rpcCalls = rpcCalls;
  (db as Row).setRpc = (fn: string, h: (args: Row) => { data: unknown; error: { message: string } | null }) => { rpcHandlers[fn] = h; };
  return db as unknown as ReturnType<typeof createAdminClient> & {
    updates: typeof updates; inserts: typeof inserts; rpcCalls: typeof rpcCalls;
    setRpc: (fn: string, h: (args: Row) => { data: unknown; error: { message: string } | null }) => void;
  };
```

Then run the existing suite to prove nothing broke: `npx vitest run tests/unit/academy` → all previously green specs stay green.

- [ ] **Step 2: Write the failing read-service test**

```ts
// frontend-web/tests/unit/academy-direct/direct-offers-read.spec.ts
import { describe, expect, it } from 'vitest';
import { fakeDb } from '../academy/fakeDb';
import { listPublicDirectOffers } from '@/src/server/services/academy/directEnrol';

const now = new Date('2027-01-15T12:00:00Z');
const batch = { id: 'b1', status: 'scheduled', start_date: '2027-02-01', duration_weeks: 6 };
const area = { slug: 'directing', label: 'Directing' };

function baseTables(over: Record<string, Record<string, unknown>[]> = {}) {
  return {
    academy_direct_offers: [],
    academy_batches: [batch],
    academy_interest_areas: [area],
    academy_self_enrolments: [],
    ...over,
  };
}

describe('listPublicDirectOffers', () => {
  it('returns an open offer with seats computed', async () => {
    const db = fakeDb(baseTables({
      academy_direct_offers: [{
        id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
        enrol_opens_at: '2027-01-01T00:00:00Z', enrol_closes_at: '2027-01-31T00:00:00Z',
        capacity: 10, full_pay_price_ngn: '50000.00', allow_instalments: true,
        instalments_count: 4, fee_frequency: 'monthly', fee_start_offset_days: 0,
      }],
      academy_self_enrolments: [
        { id: 'e1', offer_id: 'o1', status: 'paid' },
        { id: 'e2', offer_id: 'o1', status: 'pending' },
      ],
    }));
    const res = await listPublicDirectOffers(db, now);
    expect(res.degraded).toBe(false);
    expect(res.offers).toHaveLength(1);
    expect(res.offers[0]).toMatchObject({
      offerId: 'o1', batchId: 'b1', areaSlug: 'directing', areaLabel: 'Directing',
      fullPayPriceNgn: 50000, seatsLeft: 9,
      instalments: { count: 4, frequency: 'monthly' },
    });
  });

  it('hides retired, scheduled, closed, completed-batch and inactive-area offers', async () => {
    const db = fakeDb(baseTables({
      academy_direct_offers: [
        { id: 'r', batch_id: 'b1', area_slug: 'directing', is_active: false, enrol_opens_at: null, enrol_closes_at: null, capacity: null, full_pay_price_ngn: 1, allow_instalments: false, instalments_count: null, fee_frequency: null },
        { id: 's', batch_id: 'b1', area_slug: 'directing', is_active: true, enrol_opens_at: '2027-02-01T00:00:00Z', enrol_closes_at: null, capacity: null, full_pay_price_ngn: 1, allow_instalments: false, instalments_count: null, fee_frequency: null },
        { id: 'c', batch_id: 'b1', area_slug: 'directing', is_active: true, enrol_opens_at: null, enrol_closes_at: '2027-01-01T00:00:00Z', capacity: null, full_pay_price_ngn: 1, allow_instalments: false, instalments_count: null, fee_frequency: null },
        { id: 'x', batch_id: 'gone', area_slug: 'directing', is_active: true, enrol_opens_at: null, enrol_closes_at: null, capacity: null, full_pay_price_ngn: 1, allow_instalments: false, instalments_count: null, fee_frequency: null },
        { id: 'y', batch_id: 'b1', area_slug: 'inactive-craft', is_active: true, enrol_opens_at: null, enrol_closes_at: null, capacity: null, full_pay_price_ngn: 1, allow_instalments: false, instalments_count: null, fee_frequency: null },
      ],
      academy_interest_areas: [area, { slug: 'inactive-craft', label: 'Off', is_active: false }],
    }));
    // academy_batches filter: 'gone' is not in the batch table => invisible
    (db as any).__unused = null;
    const res = await listPublicDirectOffers(db, now);
    expect(res.offers).toEqual([]);
  });

  it('uncapped offers report seatsLeft null', async () => {
    const db = fakeDb(baseTables({
      academy_direct_offers: [{
        id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
        enrol_opens_at: null, enrol_closes_at: null, capacity: null,
        full_pay_price_ngn: 20000, allow_instalments: false, instalments_count: null, fee_frequency: null,
      }],
    }));
    const res = await listPublicDirectOffers(db, now);
    expect(res.offers[0].seatsLeft).toBeNull();
    expect(res.offers[0].instalments).toBeNull();
  });

  it('degrades instead of throwing when the offers table is missing', async () => {
    const db = fakeDb(baseTables(), ['academy_direct_offers']);
    const res = await listPublicDirectOffers(db, now);
    expect(res).toEqual({ offers: [], degraded: true });
  });

  it('degrades — never stale seats — when a supporting read fails', async () => {
    const db = fakeDb(baseTables({
      academy_direct_offers: [{
        id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
        enrol_opens_at: null, enrol_closes_at: null, capacity: 10,
        full_pay_price_ngn: 50000, allow_instalments: false, instalments_count: null, fee_frequency: null,
      }],
      academy_self_enrolments: [{ id: 'e1', offer_id: 'o1', status: 'paid' }],
    }), ['academy_self_enrolments']);
    const res = await listPublicDirectOffers(db, now);
    expect(res).toEqual({ offers: [], degraded: true });
  });
});
```

Note for the executor on the second case: `academy_batches` in `baseTables()` holds only `b1`; the offer with `batch_id: 'gone'` must drop on the batch-intake filter, and `'inactive-craft'` must drop because the areas read applies the active filter IN MEMORY (R11 — see Step 4): the fake area row carries `is_active: false` and the service discards `is_active === false` rows. Bare area rows without the key (cases 1/3) are kept — live `academy_interest_areas.is_active` is `NOT NULL DEFAULT true`, so "absent/true" and "false" fully partition stored rows.

- [ ] **Step 3: Run to verify it fails**

`npx vitest run tests/unit/academy-direct/direct-offers-read.spec.ts`
Expected: FAIL — `listPublicDirectOffers` is not exported.

- [ ] **Step 4: Implement `listPublicDirectOffers`**

Append to `directEnrol.ts` (after the type imports `import type { createAdminClient } from '@/lib/supabase/server';` / `import { isIntakeOpen } from './catalogue';` and `type Db = ReturnType<typeof createAdminClient>;`):

```ts
export async function listPublicDirectOffers(db: Db, now = new Date()): Promise<PublicOffersResult> {
  const { data: rows, error } = await db.from('academy_direct_offers').select('*');
  if (error) return { offers: [], degraded: true }; // unmigrated DB -> banner, not a 500
  const live = ((rows ?? []) as unknown as DirectOfferRow[]).filter((o) => directOfferState(o, now) === 'open');
  if (live.length === 0) return { offers: [], degraded: false };

  const uniq = <T,>(vals: T[]) => Array.from(new Set(vals));
  const batchIds = uniq(live.map((o) => o.batch_id));
  const slugs = uniq(live.map((o) => o.area_slug));

  const [{ data: batches, error: bErr }, { data: areas, error: aErr }] = await Promise.all([
    db.from('academy_batches')
      .select('id, status, start_date, duration_weeks')
      .in('id', batchIds),
    // R11: `is_active` is NOT NULL DEFAULT true on academy_interest_areas, so the
    // published filter is applied in memory from the read column rather than as
    // a `.eq('is_active', true)` modifier — same rows, and the shared fake
    // harness can keep supplying bare area rows.
    db.from('academy_interest_areas')
      .select('slug, label, is_active')
      .in('slug', slugs),
  ]);
  // R12: a failed supporting read must degrade, not masquerade as "no offers"
  if (bErr || aErr) return { offers: [], degraded: true };
  const openBatches = ((batches ?? []) as unknown as Array<{ id: string; status: string; start_date: string | null; duration_weeks: number | null }>)
    .filter((b) => isIntakeOpen(b, now))
    .map((b) => b.id);
  const labels = new Map(
    ((areas ?? []) as unknown as Array<{ slug: string; label: string; is_active?: boolean | null }>)
      .filter((a) => a.is_active !== false)
      .map((a) => [a.slug, a.label]),
  );

  const { data: paidRows, error: pErr } = await db
    .from('academy_self_enrolments')
    .select('offer_id')
    .in('offer_id', uniq(live.map((o) => o.id)))
    .eq('status', 'paid');
  if (pErr) return { offers: [], degraded: true }; // seatsLeft would be commercial fiction without the paid count
  const seatsUsed = new Map<string, number>();
  for (const r of (paidRows ?? []) as unknown as Array<{ offer_id: string }>) {
    seatsUsed.set(r.offer_id, (seatsUsed.get(r.offer_id) ?? 0) + 1);
  }

  const offers: PublicDirectOffer[] = live
    .filter((o) => openBatches.includes(o.batch_id) && labels.has(o.area_slug))
    .map((o) => ({
      offerId: o.id,
      batchId: o.batch_id,
      areaSlug: o.area_slug,
      areaLabel: labels.get(o.area_slug) as string,
      enrolOpensAt: o.enrol_opens_at,
      enrolClosesAt: o.enrol_closes_at,
      fullPayPriceNgn: Number(o.full_pay_price_ngn),
      instalments: o.allow_instalments && o.instalments_count && o.fee_frequency
        ? { count: Number(o.instalments_count), frequency: o.fee_frequency as InstalFrequency }
        : null,
      seatsLeft: o.capacity == null ? null : Math.max(0, Number(o.capacity) - (seatsUsed.get(o.id) ?? 0)),
    }));
  return { offers, degraded: false };
}
```

- [ ] **Step 5: Run to verify pass**

`npx vitest run tests/unit/academy-direct/direct-offers-read.spec.ts && npx vitest run tests/unit/academy`
Expected: both green (new spec + no regression in the existing academy specs from the fakeDb extension).

- [ ] **Step 6: Attach to the overview GET**

In `frontend-web/app/api/academy/apply/route.ts`: add to the import block
`import { listPublicDirectOffers } from '@/src/server/services/academy/directEnrol';`
then in the GET handler (starts ~line 641), immediately before its `return successResponse({` (~line 762), add:

```ts
    const direct = await listPublicDirectOffers(
      (supabase ?? createAdminClient()) as never,
    ).catch(() => ({ offers: [], degraded: true }));
```

If the GET handler already holds an admin-client variable, pass that instead — read the handler and use whatever client it already built (constraint: one catalogue read per public request; no second client if one exists). Add these two keys to the object literal being returned:

```ts
      directOffers: direct.offers,
      directOffersDegraded: direct.degraded,
```

- [ ] **Step 7: Typecheck + commit**

`npx tsc --noEmit` (from `frontend-web/`) → clean.

```bash
git add frontend-web/tests/unit/academy/fakeDb.ts frontend-web/src/server/services/academy/directEnrol.ts \
  frontend-web/tests/unit/academy-direct/direct-offers-read.spec.ts frontend-web/app/api/academy/apply/route.ts
git commit -m "feat(academy): public direct-offer catalogue read attached to academy overview"
```

---

### Task 5: `createSelfEnrolment` + `POST /api/academy/enrol`

**Files:**
- Modify: `frontend-web/src/server/services/academy/directEnrol.ts`
- Create: `frontend-web/app/api/academy/enrol/route.ts`
- Test: `frontend-web/tests/unit/academy-direct/create-self-enrolment.spec.ts`
- Test: `frontend-web/tests/unit/academy-direct/enrol-route.spec.ts`

**Interfaces:**
- Consumes: Task 1 schema, Task 3 helpers (`directOfferState`, `splitInstalments`, `dueDatesFor`).
- Produces:

```ts
export interface EnrolInput {
  userId: string; batchId: string; areaSlug: string; paymentMode: PaymentMode;
  fullName: string; email: string; phone: string; termsVersion: string; idempotencyKey: string;
}
export interface EnrolOk {
  ok: true; enrolmentId: string; applicationId: string; planId: string; paymentId: string;
  reference: string; amountKobo: number; resumed: boolean;
}
export interface EnrolFail {
  ok: false; status: 400 | 404 | 409 | 410;
  code: 'invalid' | 'no_offer' | 'window_closed' | 'already_enrolled' | 'terms_stale';
  message: string;
}
export type EnrolResult = EnrolOk | EnrolFail;
export async function createSelfEnrolment(db: Db, input: EnrolInput, now?: Date): Promise<EnrolResult>
```

The route returns `successResponse({ success: true, ...result, paystackPublicKey }, 201)` — note `successResponse(payload, status)` serializes the payload as the body verbatim (no `data` wrapper; `src/lib/api/responses.ts:20`), and `errorResponse(message, status, code)` carries an optional machine-readable `code` (`responses.ts:37`), so the fail branch is `errorResponse(result.message, result.status, result.code)`. The client then initializes Paystack with `reference`, amount `amountKobo`, and custom metadata `{ plan_id: planId, installment_number: 1 }` — the unchanged fulfil rails key off those (spec §4.3).

- [ ] **Step 1: Write the failing service test**

```ts
// frontend-web/tests/unit/academy-direct/create-self-enrolment.spec.ts
import { describe, expect, it } from 'vitest';
import { fakeDb } from '../academy/fakeDb';
import { createSelfEnrolment } from '@/src/server/services/academy/directEnrol';

const now = new Date('2027-01-15T12:00:00Z');
const offer = {
  id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
  enrol_opens_at: '2027-01-01T00:00:00Z', enrol_closes_at: '2027-01-31T00:00:00Z',
  capacity: 5, full_pay_price_ngn: '100000.00', allow_instalments: true,
  instalments_count: 3, fee_frequency: 'monthly', fee_start_offset_days: 7, terms_version: 'v2',
};
const input = {
  userId: 'u1', batchId: 'b1', areaSlug: 'directing', paymentMode: 'full' as const,
  fullName: ' Ada O ', email: ' ada@example.com ', phone: '+2348012345678',
  termsVersion: 'v2', idempotencyKey: 'k1',
};

function tables(over: Record<string, Record<string, unknown>[]> = {}) {
  return {
    academy_direct_offers: [offer],
    academy_self_enrolments: [],
    academy_applications: [],
    academy_installment_plans: [],
    academy_installment_payments: [],
    ...over,
  };
}

describe('createSelfEnrolment', () => {
  it('full pay materialises application, 1× monthly plan, one payment, pending enrolment', async () => {
    const db = fakeDb(tables());
    const res = await createSelfEnrolment(db, input, now);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const app = db.inserts.find((i) => i.table === 'academy_applications');
    expect(app?.row).toMatchObject({
      batch_id: 'b1', user_id: 'u1', full_name: 'Ada O', email: 'ada@example.com',
      talent_category: 'film_production', status: 'pending', payment_preference: 'one_off',
      tuition_total_ngn: 100000, terms_accepted: true,
    });
    const plan = db.inserts.find((i) => i.table === 'academy_installment_plans');
    expect(plan?.row).toMatchObject({ installments_count: 1, frequency: 'monthly', status: 'active' });
    const payments = db.inserts.filter((i) => i.table === 'academy_installment_payments');
    expect(payments).toHaveLength(1);
    expect(payments[0].row).toMatchObject({ installment_number: 1, amount_ngn: 100000, status: 'pending' });
    const enrol = db.inserts.find((i) => i.table === 'academy_self_enrolments');
    expect(enrol?.row).toMatchObject({
      offer_id: 'o1', payment_mode: 'full', price_snapshot_ngn: 100000,
      status: 'pending', idempotency_key: 'k1',
    });
    expect(res.reference).toMatch(/^academy-direct-/);
    expect(res.amountKobo).toBe(10000000);
    expect(res.resumed).toBe(false);
  });

  it('instalments mode splits the snapshot price over the offer cadence with offset due dates', async () => {
    const db = fakeDb(tables());
    const res = await createSelfEnrolment(db, { ...input, paymentMode: 'instalments' }, now);
    if (!res.ok) { expect(res).toBe(true); return; }
    const payments = db.inserts.filter((i) => i.table === 'academy_installment_payments').map((i) => i.row);
    expect(payments.map((p) => p.amount_ngn)).toEqual([33333.33, 33333.33, 33333.34]);
    expect(payments.map((p) => p.due_date)).toEqual(['2027-01-22', '2027-02-22', '2027-03-22']);
    const plan = db.inserts.find((i) => i.table === 'academy_installment_plans');
    expect(plan?.row).toMatchObject({ installments_count: 3, frequency: 'monthly' });
    const app = db.inserts.find((i) => i.table === 'academy_applications');
    expect(app?.row.payment_preference).toBe('installment');
    // amount due now = installment #1
    expect(res.amountKobo).toBe(3333333);
  });

  it('replays the original response for the same idempotency key', async () => {
    const db = fakeDb(tables({
      academy_self_enrolments: [{
        id: 'e-old', user_id: 'u1', offer_id: 'o1', batch_id: 'b1', area_slug: 'directing',
        application_id: 'a-old', payment_mode: 'full', price_snapshot_ngn: '100000.00',
        status: 'pending', paystack_reference: 'academy-direct-old', idempotency_key: 'k1',
      }],
      academy_installment_plans: [{ id: 'p-old', application_id: 'a-old' }],
      academy_installment_payments: [{ id: 'pay-old', plan_id: 'p-old', installment_number: 1, amount_ngn: '100000.00' }],
    }));
    const res = await createSelfEnrolment(db, input, now);
    expect(res).toMatchObject({ ok: true, enrolmentId: 'e-old', applicationId: 'a-old', planId: 'p-old', paymentId: 'pay-old', reference: 'academy-direct-old', resumed: true });
    expect(db.inserts.filter((i) => i.table === 'academy_applications')).toHaveLength(0);
  });

  it('paid enrolment refuses with 409 already_enrolled', async () => {
    const db = fakeDb(tables({
      academy_self_enrolments: [{
        id: 'e1', user_id: 'u1', batch_id: 'b1', area_slug: 'directing', application_id: 'a1',
        status: 'paid', paystack_reference: 'r', idempotency_key: 'k0',
      }],
    }));
    const res = await createSelfEnrolment(db, input, now);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res).toMatchObject({ status: 409, code: 'already_enrolled' });
  });

  it('a paid enrolment retried on the SAME idempotency key is refused, not resumed (R13)', async () => {
    const db = fakeDb(tables({
      academy_self_enrolments: [{
        id: 'e1', user_id: 'u1', offer_id: 'o1', batch_id: 'b1', area_slug: 'directing',
        status: 'paid', paystack_reference: 'academy-direct-paid', idempotency_key: 'k1',
      }],
    }));
    const res = await createSelfEnrolment(db, input, now);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res).toMatchObject({ status: 409, code: 'already_enrolled' });
    expect(db.inserts).toHaveLength(0);
  });

  it('a failed checkout resumes the same enrolment and reference (spec §8)', async () => {
    const db = fakeDb(tables({
      academy_self_enrolments: [{
        id: 'e1', user_id: 'u1', offer_id: 'o1', batch_id: 'b1', area_slug: 'directing',
        application_id: 'a1', payment_mode: 'full', price_snapshot_ngn: '100000.00',
        status: 'failed', paystack_reference: 'academy-direct-x', idempotency_key: 'k0',
      }],
      academy_installment_plans: [{ id: 'p1', application_id: 'a1' }],
      academy_installment_payments: [{ id: 'pay1', plan_id: 'p1', installment_number: 1, amount_ngn: '100000.00' }],
    }));
    const res = await createSelfEnrolment(db, { ...input, idempotencyKey: 'k9' }, now);
    expect(res).toMatchObject({ ok: true, enrolmentId: 'e1', reference: 'academy-direct-x', resumed: true });
  });

  it('closed window is 410, missing offer 404, instalments-only refusal 400', async () => {
    const closed = fakeDb(tables({ academy_direct_offers: [{ ...offer, enrol_closes_at: '2027-01-01T00:00:00Z' }] }));
    expect(await createSelfEnrolment(closed, input, now)).toMatchObject({ ok: false, status: 410, code: 'window_closed' });
    const none = fakeDb(tables({ academy_direct_offers: [] }));
    expect(await createSelfEnrolment(none, input, now)).toMatchObject({ ok: false, status: 404, code: 'no_offer' });
    const noInst = fakeDb(tables({ academy_direct_offers: [{ ...offer, allow_instalments: false, instalments_count: null, fee_frequency: null }] }));
    expect(await createSelfEnrolment(noInst, { ...input, paymentMode: 'instalments' }, now))
      .toMatchObject({ ok: false, status: 400, code: 'invalid' });
  });

  it('a terms version bumped mid-flow is 409 terms_stale before any insert (spec §8)', async () => {
    // The offer fixture carries terms_version 'v2'; the learner accepted 'v1'.
    // Without the guard this same call inserts and stamps 'v1' as accepted.
    const db = fakeDb(tables());
    const res = await createSelfEnrolment(db, { ...input, termsVersion: 'v1' }, now);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res).toMatchObject({ status: 409, code: 'terms_stale' });
    expect(db.inserts).toHaveLength(0);
  });

  it('missing contact fields are rejected before any insert', async () => {
    const db = fakeDb(tables());
    const res = await createSelfEnrolment(db, { ...input, phone: '  ' }, now);
    expect(res).toMatchObject({ ok: false, status: 400, code: 'invalid' });
    expect(db.inserts).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

`npx vitest run tests/unit/academy-direct/create-self-enrolment.spec.ts`
Expected: FAIL — `createSelfEnrolment` not exported.

- [ ] **Step 3: Implement the service**

Append to `directEnrol.ts`:

```ts
const fail = (status: 400 | 404 | 409 | 410, code: EnrolFail['code'], message: string): EnrolFail =>
  ({ ok: false, status, code, message });

async function replayPayload(db: Db, row: SelfEnrolmentRow): Promise<EnrolOk> {
  let planId = '';
  let paymentId = '';
  let amount = Number(row.price_snapshot_ngn);
  const { data: plan } = await db
    .from('academy_installment_plans').select('id').eq('application_id', row.application_id).maybeSingle();
  if (plan) {
    planId = String((plan as { id: string }).id);
    const { data: first } = await db
      .from('academy_installment_payments').select('id, amount_ngn')
      .eq('plan_id', planId).eq('installment_number', 1).maybeSingle();
    if (first) {
      paymentId = String((first as { id: string }).id);
      amount = Number((first as { amount_ngn: number | string }).amount_ngn);
    }
  }
  return {
    ok: true, enrolmentId: String(row.id), applicationId: row.application_id,
    planId, paymentId, reference: row.paystack_reference,
    amountKobo: Math.round(amount * 100), resumed: true,
  };
}

export async function createSelfEnrolment(db: Db, input: EnrolInput, now = new Date()): Promise<EnrolResult> {
  const fullName = input.fullName.trim();
  const email = input.email.trim();
  const phone = input.phone.trim();
  if (!fullName || !email || !phone) return fail(400, 'invalid', 'Full name, email and phone are required');
  if (input.paymentMode !== 'full' && input.paymentMode !== 'instalments') {
    return fail(400, 'invalid', 'paymentMode must be "full" or "instalments"');
  }

  // 1. idempotent replay: same user + same key returns the original checkout
  const { data: keyed } = await db
    .from('academy_self_enrolments').select('*')
    .eq('user_id', input.userId).eq('idempotency_key', input.idempotencyKey).maybeSingle();
  if (keyed) {
    const row = keyed as unknown as SelfEnrolmentRow;
    // R13: paid is terminal — a retry on the SAME key must not re-present a
    // settled checkout as resumable (double-charge exposure on the money plane).
    if (row.status === 'paid') return fail(409, 'already_enrolled', 'You are already enrolled — open your classroom.');
    return replayPayload(db, row);
  }

  // 2. one checkout per learner per offer plane (spec §8)
  const { data: existing } = await db
    .from('academy_self_enrolments').select('*')
    .eq('user_id', input.userId).eq('batch_id', input.batchId).eq('area_slug', input.areaSlug).maybeSingle();
  if (existing) {
    const row = existing as unknown as SelfEnrolmentRow;
    if (row.status === 'paid') return fail(409, 'already_enrolled', 'You are already enrolled — open your classroom.');
    if (row.status === 'expired' || row.status === 'flagged') {
      return fail(409, 'already_enrolled', 'This enrolment needs academy staff review.');
    }
    return replayPayload(db, row); // pending/failed -> resume the SAME enrolment + reference
  }

  // 3. the server re-reads the offer; the client never sends an amount
  const { data: offerRow } = await db
    .from('academy_direct_offers').select('*')
    .eq('batch_id', input.batchId).eq('area_slug', input.areaSlug).maybeSingle();
  if (!offerRow) return fail(404, 'no_offer', 'This cohort is not open for self-enrolment.');
  const offer = offerRow as unknown as DirectOfferRow;
  const state = directOfferState(offer, now);
  if (state !== 'open') {
    return fail(410, 'window_closed', state === 'retired'
      ? 'Enrolment for this cohort has closed.'
      : 'Enrolment for this cohort is not open right now.');
  }
  if (input.paymentMode === 'instalments' && !offer.allow_instalments) {
    return fail(400, 'invalid', 'Instalments are not offered for this cohort.');
  }
  // M-FR-2: spec §8 "Terms version bumped mid-flow -> 409; re-present checkbox".
  // An offer whose terms were revised since the checkout opened must not mint an
  // application stamped with a terms version the learner never saw (the insert
  // below snapshots it). Null/empty offer terms = nothing to be stale against.
  if (offer.terms_version && input.termsVersion !== offer.terms_version) {
    return fail(409, 'terms_stale', 'The terms have changed — please review them again.');
  }

  const price = Number(offer.full_pay_price_ngn);
  const count = input.paymentMode === 'full' ? 1 : Math.max(2, Math.min(12, Number(offer.instalments_count ?? 2)));
  const frequency: InstalFrequency = input.paymentMode === 'full'
    ? 'monthly' // "upfront is not a cadence" — single payment stored as monthly count 1
    : (String(offer.fee_frequency) as InstalFrequency);
  const amounts = splitInstalments(price, count);

  // 4. the self-approving application (same row the approval flow reviews)
  const reference = `academy-direct-${crypto.randomUUID()}`;
  const { data: application, error: appErr } = await db.from('academy_applications').insert({
    batch_id: input.batchId,
    user_id: input.userId,
    full_name: fullName,
    email,
    phone,
    talent_category: 'film_production',
    status: 'pending',
    payment_status: 'pending',
    payment_preference: input.paymentMode === 'full' ? 'one_off' : 'installment',
    tuition_total_ngn: price,
    areas_of_interest: [offer.area_slug],
    terms_accepted: true,
    terms_accepted_at: now.toISOString(),
    selected_options: {
      direct_offer: true,
      offer_id: offer.id,
      payment_mode: input.paymentMode,
      terms_version: input.termsVersion || offer.terms_version || '',
      instalments_count: count,
      fee_frequency: frequency,
    },
  }).select('id').single();
  if (appErr || !application) return fail(400, 'invalid', 'Could not create the enrolment application.');
  const applicationId = String((application as { id: string }).id);

  // 5. normal rails: plan + schedule (full pay = installments_count 1)
  const { data: plan, error: planErr } = await db.from('academy_installment_plans').insert({
    application_id: applicationId,
    batch_id: input.batchId,
    total_amount_ngn: price,
    installments_count: count,
    frequency,
    status: 'active',
  }).select('id').single();
  if (planErr || !plan) return fail(400, 'invalid', 'Could not create the tuition plan.');
  const planId = String((plan as { id: string }).id);

  const startDate = new Date(now.getTime());
  startDate.setUTCDate(startDate.getUTCDate() + Math.max(0, Number(offer.fee_start_offset_days ?? 0)));
  const dates = dueDatesFor(startDate, count, frequency);
  const { data: paymentRows, error: payErr } = await db.from('academy_installment_payments')
    .insert(amounts.map((amount, i) => ({
      plan_id: planId, installment_number: i + 1, amount_ngn: amount,
      due_date: dates[i], status: 'pending', payment_provider: 'paystack',
    })))
    .select('id, installment_number');
  if (payErr) return fail(400, 'invalid', 'Could not create the payment schedule.');
  const first = ((paymentRows ?? []) as unknown as Array<{ id: string; installment_number: number }>)
    .find((p) => p.installment_number === 1);
  if (!first) return fail(400, 'invalid', 'Could not create the payment schedule.');

  // 6. checkout row (enrolment last: it links everything)
  const { data: enrolment, error: enrolErr } = await db.from('academy_self_enrolments').insert({
    user_id: input.userId,
    offer_id: offer.id,
    batch_id: input.batchId,
    area_slug: input.areaSlug,
    application_id: applicationId,
    payment_mode: input.paymentMode,
    price_snapshot_ngn: price,
    status: 'pending',
    paystack_reference: reference,
    idempotency_key: input.idempotencyKey,
  }).select('id').single();
  if (enrolErr || !enrolment) return fail(409, 'already_enrolled', 'An enrolment for this cohort already exists.');

  return {
    ok: true,
    enrolmentId: String((enrolment as { id: string }).id),
    applicationId, planId, paymentId: first.id, reference,
    amountKobo: Math.round(Number(amounts[0]) * 100),
    resumed: false,
  };
}
```

Known accepted trade-off (state it in the commit body): a same-learner double-submit racing past the resume-check can leave an orphaned pending application when the enrolment unique index rejects the loser; client payment lock + idempotency key make this vanishingly rare and the admin pending-checkout view (Plan 2) surfaces any residue.

- [ ] **Step 4: Run to verify pass**

`npx vitest run tests/unit/academy-direct/create-self-enrolment.spec.ts`
Expected: all PASS.

- [ ] **Step 5: Write the route test, run it red**

```ts
// frontend-web/tests/unit/academy-direct/enrol-route.spec.ts
import { describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../academy/fakeDb';

const h = vi.hoisted(() => ({ db: null as unknown, user: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => h.db }));
vi.mock('@/src/lib/auth/request', () => ({
  requireRequestUser: async () => { if (!h.user) throw new Error('UNAUTHORIZED'); return h.user; },
}));
import { POST } from '@/app/api/academy/enrol/route';

const req = (body: unknown) =>
  new Request('http://localhost/api/academy/enrol', {
    method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'k1' },
    body: JSON.stringify(body),
  });

describe('POST /api/academy/enrol', () => {
  it('requires authentication', async () => {
    h.user = null; h.db = fakeDb({});
    const res = await POST(req({ batchId: 'b1', areaSlug: 'directing', paymentMode: 'full' }));
    expect(res.status).toBe(401);
  });

  it('rejects a missing paymentMode with 400', async () => {
    h.user = { id: 'u1' }; h.db = fakeDb({});
    const res = await POST(req({ batchId: 'b1', areaSlug: 'directing' }));
    expect(res.status).toBe(400);
  });

  it('creates the checkout and reports the paystack public key field', async () => {
    h.user = { id: 'u1' };
    h.db = fakeDb({
      academy_direct_offers: [{
        id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
        enrol_opens_at: null, enrol_closes_at: null, capacity: null,
        full_pay_price_ngn: '50000.00', allow_instalments: false,
        instalments_count: null, fee_frequency: null, fee_start_offset_days: 0, terms_version: 'v2',
      }],
      academy_self_enrolments: [], academy_applications: [],
      academy_installment_plans: [], academy_installment_payments: [],
    });
    const res = await POST(req({
      batchId: 'b1', areaSlug: 'directing', paymentMode: 'full',
      fullName: 'Ada', email: 'ada@example.com', phone: '+2348012345678', termsVersion: 'v2',
    }));
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.amountKobo).toBe(5000000);
    expect(typeof json.paystackPublicKey).toBe('string');
  });
});
```

`npx vitest run tests/unit/academy-direct/enrol-route.spec.ts` → FAIL (route module missing).

- [ ] **Step 6: Write the route**

```ts
// frontend-web/app/api/academy/enrol/route.ts
// Learner: start a self-service enrolment on a direct offer. Money is NOT taken here —
// this creates the application + plan + schedule and returns the checkout parameters.
// The client then initializes Paystack with { reference, amount: amountKobo,
// metadata: { plan_id: planId, installment_number: 1 } } and posts the reference to
// /api/academy/enrol/verify (or the webhook settles it).
import { errorResponse, handleApiError, successResponse } from '@/src/lib/api/responses';
import { requireRequestUser } from '@/src/lib/auth/request';
import { createAdminClient } from '@/lib/supabase/server';
import { createSelfEnrolment, type PaymentMode } from '@/src/server/services/academy/directEnrol';

export async function POST(request: Request) {
  try {
    const user = await requireRequestUser(request);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return errorResponse('Invalid JSON body', 400);

    const paymentMode = body.paymentMode === 'instalments' || body.paymentMode === 'full'
      ? (body.paymentMode as PaymentMode) : null;
    if (!body.batchId || !body.areaSlug || !paymentMode) {
      return errorResponse('batchId, areaSlug and paymentMode ("full" | "instalments") are required', 400);
    }
    const idempotencyKey =
      request.headers.get('Idempotency-Key') || request.headers.get('idempotency-key') || crypto.randomUUID();

    const result = await createSelfEnrolment(createAdminClient(), {
      userId: user.id,
      batchId: String(body.batchId),
      areaSlug: String(body.areaSlug),
      paymentMode,
      fullName: String(body.fullName ?? ''),
      email: String(body.email ?? ''),
      phone: String(body.phone ?? ''),
      termsVersion: String(body.termsVersion ?? ''),
      idempotencyKey,
    });
    if (!result.ok) return errorResponse(result.message, result.status, result.code);

    return successResponse(
      { success: true, ...result, paystackPublicKey: process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY ?? '' },
      201,
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') {
      return errorResponse('Authentication required', 401);
    }
    return handleApiError(error, 'Failed to start enrolment');
  }
}
```

`successResponse(payload, 201)` is the proven two-argument form — `app/api/academy/apply/route.ts:630` uses exactly it.

- [ ] **Step 7: Run green + typecheck, commit**

```bash
npx vitest run tests/unit/academy-direct && npx tsc --noEmit
git add frontend-web/src/server/services/academy/directEnrol.ts frontend-web/app/api/academy/enrol/route.ts \
  frontend-web/tests/unit/academy-direct/create-self-enrolment.spec.ts frontend-web/tests/unit/academy-direct/enrol-route.spec.ts
git commit -m "feat(academy): POST /api/academy/enrol creates self-service checkout over the existing tuition rails"
```

---

### Task 6: Settle services + `POST /api/academy/enrol/verify`

**Files:**
- Modify: `frontend-web/src/server/services/academy/directEnrol.ts`
- Create: `frontend-web/app/api/academy/enrol/verify/route.ts`
- Test: `frontend-web/tests/unit/academy-direct/settle.spec.ts`
- Test: `frontend-web/tests/unit/academy-direct/verify-route.spec.ts`

**Interfaces:**
- Consumes: Task 2 RPC (`db.rpc('confirm_direct_enrolment', { p_enrolment_id })`), `ensureEnrollment(supabase, applicationId)` from `./index` (services/academy), `proxyToGoBackend(request, path, init)` from `@/src/lib/go-backend` (same usage as `app/api/academy/installments/pay/route.ts:38`), `sendTransactionalEmail` from `@/src/lib/email`.
- Produces:

```ts
export type RpcEnrolmentResult = 'approved' | 'noop' | 'sold_out' | 'unpaid' | 'not_found' | 'failed' | 'expired' | 'flagged' | 'captured_no_seat';
export async function settleSelfEnrolment(db: Db, enrolmentId: string): Promise<{ result: RpcEnrolmentResult; applicationId?: string }>
export async function settleSelfEnrolmentByApplication(db: Db, applicationId: string): Promise<RpcEnrolmentResult | 'not_direct'>
```

- [ ] **Step 1: Write the failing service test**

```ts
// frontend-web/tests/unit/academy-direct/settle.spec.ts
import { describe, expect, it } from 'vitest';
import { fakeDb } from '../academy/fakeDb';
import { settleSelfEnrolment, settleSelfEnrolmentByApplication } from '@/src/server/services/academy/directEnrol';

describe('settleSelfEnrolment', () => {
  it('maps the RPC scalar and returns the application id on approval', async () => {
    const db = fakeDb({
      academy_self_enrolments: [{ id: 'e1', application_id: 'a1', status: 'paid' }],
    });
    db.setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    const res = await settleSelfEnrolment(db, 'e1');
    expect(res).toEqual({ result: 'approved', applicationId: 'a1' });
    expect(db.rpcCalls[0]).toEqual({ fn: 'confirm_direct_enrolment', args: { p_enrolment_id: 'e1' } });
  });

  it('RPC error never claims approval', async () => {
    const db = fakeDb({});
    db.setRpc('confirm_direct_enrolment', () => ({ data: null, error: { message: 'boom' } }));
    const res = await settleSelfEnrolment(db, 'e1');
    expect(res).toEqual({ result: 'unpaid' });
  });
});

describe('settleSelfEnrolmentByApplication', () => {
  it('is a no-op for ordinary applications', async () => {
    const db = fakeDb({ academy_self_enrolments: [] });
    expect(await settleSelfEnrolmentByApplication(db, 'a-plain')).toBe('not_direct');
    expect(db.rpcCalls).toHaveLength(0);
  });

  it('settles a pending direct enrolment and skips paid ones', async () => {
    const pending = fakeDb({ academy_self_enrolments: [{ id: 'e1', application_id: 'a1', status: 'pending' }] });
    pending.setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    expect(await settleSelfEnrolmentByApplication(pending, 'a1')).toBe('approved');
    expect(pending.rpcCalls).toHaveLength(1);

    const paid = fakeDb({ academy_self_enrolments: [{ id: 'e2', application_id: 'a2', status: 'paid' }] });
    expect(await settleSelfEnrolmentByApplication(paid, 'a2')).toBe('noop');
    expect(paid.rpcCalls).toHaveLength(0);
  });

  it('admin-held statuses (expired/flagged/captured_no_seat) are never auto-settled', async () => {
    const db = fakeDb({ academy_self_enrolments: [{ id: 'e3', application_id: 'a3', status: 'captured_no_seat' }] });
    expect(await settleSelfEnrolmentByApplication(db, 'a3')).toBe('captured_no_seat');
    expect(db.rpcCalls).toHaveLength(0);
  });
});
```

Run → FAIL (exports missing).

- [ ] **Step 2: Implement the settle services**

Append to `directEnrol.ts` (add `import { ensureEnrollment } from './index';` to the import block):

```ts
export async function settleSelfEnrolment(db: Db, enrolmentId: string): Promise<{ result: RpcEnrolmentResult; applicationId?: string }> {
  const { data, error } = await db.rpc('confirm_direct_enrolment', { p_enrolment_id: enrolmentId });
  if (error) {
    console.error('[academy/direct] confirm_direct_enrolment failed', error);
    return { result: 'unpaid' }; // fail closed: nothing is approved on RPC trouble
  }
  const result = String(data ?? 'not_found') as RpcEnrolmentResult;
  if (result === 'approved' || result === 'noop') {
    const { data: row } = await db.from('academy_self_enrolments').select('application_id').eq('id', enrolmentId).maybeSingle();
    return { result, applicationId: row ? String((row as { application_id: string }).application_id) : undefined };
  }
  return { result };
}

/**
 * Idempotent settle used by every post-payment path (verify route, member
 * confirm, webhook fulfilment). Cheap for ordinary applications: one indexed
 * select that finds nothing. Only pending/failed rows are promoted — the RPC
 * itself re-verifies installment #1, so this never approves on trust.
 */
export async function settleSelfEnrolmentByApplication(db: Db, applicationId: string): Promise<RpcEnrolmentResult | 'not_direct'> {
  const { data: row } = await db.from('academy_self_enrolments').select('id, status').eq('application_id', applicationId).maybeSingle();
  if (!row) return 'not_direct';
  const status = String((row as { status: string }).status);
  if (status === 'paid') return 'noop';
  if (status !== 'pending' && status !== 'failed') return status as RpcEnrolmentResult;
  const settled = await settleSelfEnrolment(db, String((row as { id: string }).id));
  if (settled.result === 'approved') {
    await ensureEnrollment(db, applicationId).catch((e) => {
      console.error('[academy/direct] ensureEnrollment after settle failed', e);
    });
  }
  return settled.result;
}
```

`npx vitest run tests/unit/academy-direct/settle.spec.ts` → PASS.

- [ ] **Step 3: Write the failing verify-route test**

```ts
// frontend-web/tests/unit/academy-direct/verify-route.spec.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../academy/fakeDb';

const h = vi.hoisted(() => ({
  db: null as unknown,
  user: { id: 'u1' } as unknown,
  go: { status: 200, body: {} as Record<string, unknown> },
}));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => h.db }));
vi.mock('@/src/lib/auth/request', () => ({ requireRequestUser: async () => h.user }));
vi.mock('@/src/lib/go-backend', () => ({
  // R17: a real Response mirrors go-backend.ts's Promise<NextResponse> contract —
  // .json() genuinely consumes the body, so a route that returned a consumed
  // upstream (pre-R16) fails the passthrough test instead of passing tautologically.
  proxyToGoBackend: vi.fn(async () =>
    new Response(JSON.stringify(h.go.body), { status: h.go.status }),
  ),
}));
vi.mock('@/src/server/services/academy', () => ({ ensureEnrollment: vi.fn(async () => undefined) }));
vi.mock('@/src/lib/email', () => ({ sendTransactionalEmail: vi.fn(async () => undefined) }));
import { POST } from '@/app/api/academy/enrol/verify/route';
import { proxyToGoBackend } from '@/src/lib/go-backend';
import { ensureEnrollment } from '@/src/server/services/academy';
import { sendTransactionalEmail } from '@/src/lib/email';

const req = (body: unknown) =>
  new Request('http://localhost/api/academy/enrol/verify', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

function enrolmentDb(over: Record<string, unknown> = {}) {
  return fakeDb({
    academy_self_enrolments: [{
      id: 'e1', user_id: 'u1', application_id: 'a1', status: 'pending',
      paystack_reference: 'academy-direct-x', offer_id: 'o1', batch_id: 'b1',
      area_slug: 'directing', payment_mode: 'full', price_snapshot_ngn: '100000.00',
      idempotency_key: 'k1', ...over,
    }],
    academy_installment_plans: [{ id: 'p1', application_id: 'a1' }],
    academy_installment_payments: [{ id: 'pay1', plan_id: 'p1', installment_number: 1, status: 'paid', amount_ngn: '100000.00' }],
    academy_applications: [{ id: 'a1', full_name: 'Ada', email: 'ada@example.com' }],
  });
}

beforeEach(() => {
  vi.mocked(proxyToGoBackend).mockClear();
  vi.mocked(ensureEnrollment).mockClear();
  vi.mocked(sendTransactionalEmail).mockClear();
  h.user = { id: 'u1' };
  h.go = { status: 200, body: { data: { applicationId: 'a1' } } };
});

describe('POST /api/academy/enrol/verify', () => {
  it('confirms through the Go rail with the derived idempotency key, then runs the RPC', async () => {
    h.db = enrolmentDb();
    (h.db as ReturnType<typeof fakeDb>).setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, status: 'approved' });
    expect(proxyToGoBackend).toHaveBeenCalledWith(
      expect.anything(),
      '/api/finance/academy/tuition/confirm',
      expect.objectContaining({
        body: { planId: 'p1', paymentId: 'pay1', reference: 'academy-direct-x' },
        headers: { 'Idempotency-Key': 'academy-tuition-confirm:pay1:academy-direct-x' },
      }),
    );
    expect((h.db as ReturnType<typeof fakeDb>).rpcCalls).toHaveLength(1);
  });

  it('a 409 idempotency_collision proceeds to the RPC (first attempt already settled)', async () => {
    h.db = enrolmentDb();
    (h.db as ReturnType<typeof fakeDb>).setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    h.go = { status: 409, body: { code: 'idempotency_collision' } };
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(await res.json()).toMatchObject({ success: true, status: 'approved' });
  });

  it('gateway failure never fail-opens: honest pending, RPC untouched', async () => {
    h.db = enrolmentDb();
    h.go = { status: 502, body: { error: 'provider unreachable' } };
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(await res.json()).toMatchObject({ success: true, status: 'pending' });
    expect((h.db as ReturnType<typeof fakeDb>).rpcCalls).toHaveLength(0);
  });

  it('foreign enrolments are refused with 403', async () => {
    h.db = enrolmentDb();
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(res.status).toBe(200); // sanity: owner path works
    h.user = { id: 'someone-else' };
    const res2 = await POST(req({ enrolmentId: 'e1' }));
    expect(res2.status).toBe(403);
  });

  it('already-paid enrolments short-circuit to approved', async () => {
    h.db = enrolmentDb({ status: 'paid' });
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(await res.json()).toMatchObject({ success: true, status: 'approved' });
    expect(proxyToGoBackend).not.toHaveBeenCalled();
  });

  it('a client-echoed reference cannot change the rail payload (R15)', async () => {
    h.db = enrolmentDb();
    (h.db as ReturnType<typeof fakeDb>).setRpc('confirm_direct_enrolment', () => ({ data: 'noop', error: null }));
    await POST(req({ enrolmentId: 'e1', reference: 'academy-direct-swap' }));
    expect(proxyToGoBackend).toHaveBeenCalledWith(
      expect.anything(),
      '/api/finance/academy/tuition/confirm',
      expect.objectContaining({
        method: 'POST',
        body: { planId: 'p1', paymentId: 'pay1', reference: 'academy-direct-x' },
        headers: { 'Idempotency-Key': 'academy-tuition-confirm:pay1:academy-direct-x' },
      }),
    );
  });

  it('a non-collision 409 passes through with its body intact (R16)', async () => {
    h.db = enrolmentDb();
    h.go = { status: 409, body: { code: 'reference_reused' } };
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'reference_reused' });
    expect((h.db as ReturnType<typeof fakeDb>).rpcCalls).toHaveLength(0);
  });

  it('a rail wire fault answers honest pending AND logs (R14)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.db = enrolmentDb();
    h.go = { status: 502, body: { error: 'provider unreachable' } };
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(await res.json()).toMatchObject({ success: true, status: 'pending' });
    expect(warn).toHaveBeenCalledWith(
      '[academy/enrol/verify] confirm rail not ok',
      expect.objectContaining({ status: 502 }),
    );
    warn.mockRestore();
  });

  it('approved-observed-here runs ensureEnrollment + email exactly once; noop runs neither (R9 invariant)', async () => {
    h.db = enrolmentDb();
    (h.db as ReturnType<typeof fakeDb>).setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    const res = await POST(req({ enrolmentId: 'e1' }));
    expect(await res.json()).toMatchObject({ success: true, status: 'approved' });
    expect(ensureEnrollment).toHaveBeenCalledTimes(1);
    expect(sendTransactionalEmail).toHaveBeenCalledTimes(1);

    vi.mocked(ensureEnrollment).mockClear();
    vi.mocked(sendTransactionalEmail).mockClear();
    const h2 = enrolmentDb();
    h2.setRpc('confirm_direct_enrolment', () => ({ data: 'noop', error: null }));
    h.db = h2;
    const res2 = await POST(req({ enrolmentId: 'e1' }));
    expect(await res2.json()).toMatchObject({ success: true, status: 'approved' });
    expect(ensureEnrollment).not.toHaveBeenCalled();
    expect(sendTransactionalEmail).not.toHaveBeenCalled();
  });
});
```

`npx vitest run tests/unit/academy-direct/verify-route.spec.ts` → FAIL (route module missing).

- [ ] **Step 4: Write the verify route**

```ts
// frontend-web/app/api/academy/enrol/verify/route.ts
// Learner: "the sheet says paid" is not proof. This route proxies the Go confirm
// rail (provider re-verify + ledger journal, same as installments/pay) and only
// on rail success runs the seat-guarded confirm_direct_enrolment RPC.
// Timeout/failure -> honest pending; the webhook path may still settle it.
import { errorResponse, handleApiError, successResponse } from '@/src/lib/api/responses';
import { requireRequestUser } from '@/src/lib/auth/request';
import { createAdminClient } from '@/lib/supabase/server';
import { proxyToGoBackend } from '@/src/lib/go-backend';
import { sendTransactionalEmail } from '@/src/lib/email';
import { ensureEnrollment } from '@/src/server/services/academy';
import { settleSelfEnrolment } from '@/src/server/services/academy/directEnrol';

export async function POST(request: Request) {
  try {
    const user = await requireRequestUser(request);
    const body = (await request.json().catch(() => null)) as { enrolmentId?: string; reference?: string } | null;
    if (!body?.enrolmentId) return errorResponse('enrolmentId is required', 400);

    const supabase = createAdminClient();
    const { data: enrolment } = await supabase
      .from('academy_self_enrolments').select('*').eq('id', body.enrolmentId).maybeSingle();
    if (!enrolment) return errorResponse('Enrolment not found', 404);
    if (enrolment.user_id !== user.id) return errorResponse('Forbidden', 403);

    const status = String(enrolment.status);
    if (status === 'paid') return successResponse({ success: true, status: 'approved' });
    if (status !== 'pending' && status !== 'failed') {
      return errorResponse('This enrolment needs academy staff review', 409);
    }

    // R15: canonical reference from the row. A client-echoed reference could mint
    // fresh idempotency keys for the same payment and diverge from the ledger.
    const reference = String(enrolment.paystack_reference);
    const applicationId = String(enrolment.application_id);
    const { data: plan } = await supabase
      .from('academy_installment_plans').select('id').eq('application_id', applicationId).maybeSingle();
    if (!plan) return errorResponse('Tuition plan not found for this enrolment', 500);
    const planId = String((plan as { id: string }).id);
    const { data: payment } = await supabase
      .from('academy_installment_payments').select('id').eq('plan_id', planId).eq('installment_number', 1).maybeSingle();
    if (!payment) return errorResponse('First payment row not found', 500);
    const paymentId = String((payment as { id: string }).id);

    const upstream = await proxyToGoBackend(request, '/api/finance/academy/tuition/confirm', {
      method: 'POST',
      body: { planId, paymentId, reference },
      headers: { 'Idempotency-Key': `academy-tuition-confirm:${paymentId}:${reference}` },
    });

    if (upstream.status === 409) {
      const passthrough = upstream.clone(); // R16: the .json() read below consumes the body; keep a clone for passthrough
      const collision = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      if (collision.code !== 'idempotency_collision') return passthrough;
    } else if (!upstream.ok) {
      // R14: honest pending, but never silent — a broken confirm wire (401/403/400
      // contract drift, proxy 429/504) must be attributable in logs.
      console.warn('[academy/enrol/verify] confirm rail not ok', { status: upstream.status, paymentId, reference });
      return successResponse({ success: true, status: 'pending' });
    }

    const settled = await settleSelfEnrolment(supabase, String(enrolment.id));
    if (settled.result === 'approved' && settled.applicationId) {
      await ensureEnrollment(supabase, settled.applicationId).catch((e) => {
        console.error('[academy/enrol/verify] enrolment failed after settle', e);
      });
      const { data: app } = await supabase
        .from('academy_applications').select('full_name, email').eq('id', settled.applicationId).maybeSingle();
      const applicant = app as { full_name?: string; email?: string } | null;
      if (applicant?.email) {
        const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3001';
        await sendTransactionalEmail({
          to: applicant.email,
          subject: 'Spotlight Film Academy — Enrolment Confirmed',
          text: `Hello ${applicant.full_name},\n\nYour payment is verified and your classroom is unlocked.\n\n${siteUrl}/film-academy/dashboard\n\nSpotlight Film Academy Team`,
          html: `<div style="font-family:Arial,sans-serif;color:#111827;"><h2>Enrolment Confirmed</h2><p>Hello <strong>${applicant.full_name}</strong>, your payment (ref ${reference}) is verified and your classroom is unlocked.</p><p><a href="${siteUrl}/film-academy/dashboard">Open your dashboard</a></p></div>`,
        }).catch(() => {});
      }
    }
    return successResponse({ success: true, status: settled.result === 'noop' ? 'approved' : settled.result });
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') {
      return errorResponse('Authentication required', 401);
    }
    return handleApiError(error, 'Failed to verify enrolment payment');
  }
}
```

Side effects are deliberately split: the verify route owns `ensureEnrollment` + the confirmation email only when IT observes the `approved` transition (a `noop` means another path — webhook or earlier poll — already ran its own side effects, so no duplicate email). `settleSelfEnrolmentByApplication` (Task 6) carries the same `ensureEnrollment` for the hook paths (Task 7). The learner gets entitlement whichever rail-side caller confirmed first.

- [ ] **Step 5: Run green, typecheck, commit**

```bash
npx vitest run tests/unit/academy-direct && npx tsc --noEmit
git add frontend-web/src/server/services/academy/directEnrol.ts frontend-web/app/api/academy/enrol/verify/route.ts \
  frontend-web/tests/unit/academy-direct/settle.spec.ts frontend-web/tests/unit/academy-direct/verify-route.spec.ts
git commit -m "feat(academy): enrolment settle services and /api/academy/enrol/verify riding the Go confirm rail"
```

---

### Task 7: Fulfilment hooks — webhook/member confirms settle direct enrolments too

**Files:**
- Modify: `frontend-web/src/server/payments/academy-tuition-fulfil.ts` (inside `postInstallmentPaidEffects`, the `if (applicationId)` block at ~line 174)
- Modify: `frontend-web/app/api/academy/installments/pay/route.ts` (inside `if (applicationId)` at ~line 63)
- Test: `frontend-web/tests/unit/academy-direct/fulfil-hook.spec.ts`

**Interfaces:**
- Consumes: `settleSelfEnrolmentByApplication(db, applicationId)` from Task 6.
- Produces: webhook (and any member-path confirm) settles a direct enrolment whose first payment was fulfilled without going through `/api/academy/enrol/verify` — spec §8 “webhook-first confirmation also works”.

- [ ] **Step 1: Write the failing hook test**

```ts
// frontend-web/tests/unit/academy-direct/fulfil-hook.spec.ts
import { describe, expect, it, vi } from 'vitest';
import { fakeDb } from '../academy/fakeDb';
import { settleSelfEnrolmentByApplication } from '@/src/server/services/academy/directEnrol';

// postInstallmentPaidEffects is imported from the fulfil module; it takes the
// supabase client as a parameter, so no module mocks are needed for the settle
// path. Email is skipped because the payments fixture has no joined application
// email (the function returns before sending).
vi.mock('@/src/server/services/academy', () => ({ ensureEnrollment: vi.fn(async () => undefined) }));
import { postInstallmentPaidEffects } from '@/src/server/payments/academy-tuition-fulfil';

describe('direct-enrolment settle hook', () => {
  it('a webhook-settled payment promotes the linked direct enrolment exactly once', async () => {
    const db = fakeDb({
      academy_self_enrolments: [{ id: 'e1', application_id: 'a1', status: 'pending' }],
      academy_installment_payments: [{ id: 'pay1', installment_number: 1, amount_ngn: 50000 }],
    });
    db.setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    await postInstallmentPaidEffects(db, 'pay1', 'a1', 'ref-1');
    expect(db.rpcCalls.filter((c) => c.fn === 'confirm_direct_enrolment')).toHaveLength(1);
  });

  it('ordinary applications never touch the RPC', async () => {
    const db = fakeDb({
      academy_self_enrolments: [],
      academy_installment_payments: [{ id: 'pay1', installment_number: 2, amount_ngn: 25000 }],
    });
    await postInstallmentPaidEffects(db, 'pay1', 'a-plain', 'ref-1');
    expect(db.rpcCalls).toHaveLength(0);
  });

  it('settleSelfEnrolmentByApplication is idempotent on the paid status', async () => {
    const db = fakeDb({ academy_self_enrolments: [{ id: 'e1', application_id: 'a1', status: 'paid' }] });
    expect(await settleSelfEnrolmentByApplication(db, 'a1')).toBe('noop');
    expect(db.rpcCalls).toHaveLength(0);
  });
});
```

`npx vitest run tests/unit/academy-direct/fulfil-hook.spec.ts` → first two tests FAIL (hook not wired; `rpcCalls` empty).

- [ ] **Step 2: Wire the two hooks**

`frontend-web/src/server/payments/academy-tuition-fulfil.ts` — add import
`import { settleSelfEnrolmentByApplication } from '@/src/server/services/academy/directEnrol';`
and extend the block at ~line 174 from

```ts
  if (applicationId) {
    await ensureEnrollment(supabase, applicationId).catch((e) => {
      console.error('[academy/fulfil] enrolment failed after payment', e);
    });
  }
```
to

```ts
  if (applicationId) {
    await ensureEnrollment(supabase, applicationId).catch((e) => {
      console.error('[academy/fulfil] enrolment failed after payment', e);
    });
    await settleSelfEnrolmentByApplication(supabase as never, applicationId).catch((e) => {
      console.error('[academy/fulfil] direct-enrolment settle failed', e);
    });
  }
```

Use `supabase` directly (drop the `as never` if `settleSelfEnrolmentByApplication`'s `Db` parameter accepts the fulfil module's `Supabase` client type without a cast — check with tsc).

`frontend-web/app/api/academy/installments/pay/route.ts` — same addition inside its `if (applicationId)` block (line ~63), same import, same log prefix `[academy/installments/pay]`. This covers the member who pays the first instalment from the existing tuition screen instead of the enrol flow.

- [ ] **Step 3: Run green + regressions**

```bash
npx vitest run tests/unit/academy-direct
grep -rln "academy-tuition-fulfil\|installments/pay" tests/unit | tr '\n' ' '
```
Run every spec the grep lists (e.g. `npx vitest run <those files>`) → all green. `npx tsc --noEmit` → clean.

- [ ] **Step 4: Commit**

```bash
git add frontend-web/src/server/payments/academy-tuition-fulfil.ts frontend-web/app/api/academy/installments/pay/route.ts \
  frontend-web/tests/unit/academy-direct/fulfil-hook.spec.ts
git commit -m "feat(academy): webhook and member tuition confirm paths settle direct enrolments beside ensureEnrollment"
```

---

### Task 8: Golden path + full gates + integration-status matrix

**Files:**
- Create: `frontend-web/tests/unit/golden-path/academy-direct-enrol.spec.ts`
- Create: `docs/superpowers/integration-status/academy-direct-enrolment.md`

**Interfaces:**
- Consumes: everything above. Produces: the acceptance evidence required by spec §9.3 for this slice.

- [ ] **Step 1: Write the golden-path spec (fails first only if wiring regressed; run it as a wiring proof)**

```ts
// frontend-web/tests/unit/golden-path/academy-direct-enrol.spec.ts
// Full backend chain: enrol -> go-rail settle -> verify -> approved application ->
// listPublicDirectOffers reflects the taken seat. Fake rails stand in for Go; the
// RPC result is scripted exactly as Task 2's replay proves the real one behaves.
import { describe, expect, it } from 'vitest';
import { fakeDb } from '../academy/fakeDb';
import {
  createSelfEnrolment, listPublicDirectOffers, settleSelfEnrolment,
} from '@/src/server/services/academy/directEnrol';

const now = new Date('2027-01-15T12:00:00Z');

describe('academy direct enrolment golden path', () => {
  it('full pay: enrolment, payment settle, seat taken', async () => {
    const db = fakeDb({
      academy_direct_offers: [{
        id: 'o1', batch_id: 'b1', area_slug: 'directing', is_active: true,
        enrol_opens_at: null, enrol_closes_at: null, capacity: 2,
        full_pay_price_ngn: '75000.00', allow_instalments: true,
        instalments_count: 3, fee_frequency: 'monthly', fee_start_offset_days: 0, terms_version: 'v2',
      }],
      academy_batches: [{ id: 'b1', status: 'scheduled', start_date: '2027-02-01', duration_weeks: 6 }],
      academy_interest_areas: [{ slug: 'directing', label: 'Directing', is_active: true }],
      academy_self_enrolments: [], academy_applications: [],
      academy_installment_plans: [], academy_installment_payments: [],
    });

    const before = await listPublicDirectOffers(db, now);
    expect(before.offers[0]).toMatchObject({ seatsLeft: 2, fullPayPriceNgn: 75000 });

    const enrol = await createSelfEnrolment(db, {
      userId: 'u1', batchId: 'b1', areaSlug: 'directing', paymentMode: 'full',
      fullName: 'Ada', email: 'ada@example.com', phone: '+2348012345678',
      termsVersion: 'v2', idempotencyKey: 'k1',
    }, now);
    expect(enrol.ok).toBe(true);
    if (!enrol.ok) return;

    // The Go rail settles installment #1 (conditional UPDATE -> status 'paid').
    // Simulate the rail by marking the created row paid in the fixture set.
    const settledRow = db.inserts.filter((i) => i.table === 'academy_installment_payments');
    expect(settledRow).toHaveLength(1);
    (settledRow[0].row as Record<string, unknown>).status = 'paid';

    db.setRpc('confirm_direct_enrolment', ({ p_enrolment_id }) => {
      // mirror the real RPC's effect on the fake tables
      const enrolments = (db as unknown as { inserts: Array<{ table: string; row: Record<string, unknown> }> })
        .inserts.filter((i) => i.table === 'academy_self_enrolments');
      const row = enrolments.find((i) => i.row.id === p_enrolment_id);
      if (row) { row.row.status = 'paid'; row.row.confirmed_at = now.toISOString(); }
      const apps = db.inserts.filter((i) => i.table === 'academy_applications');
      if (apps[0]) apps[0].row.status = 'approved';
      return { data: 'approved', error: null };
    });

    const settle = await settleSelfEnrolment(db, enrol.enrolmentId);
    expect(settle).toEqual({ result: 'approved', applicationId: enrol.applicationId });

    const after = await listPublicDirectOffers(db, now);
    expect(after.offers[0].seatsLeft).toBe(1);
  });
});
```

Note: this exercises the service chain against the shared fake (RPC effects are scripted — the unscripted DB-level truth of the RPC itself is proven by Task 2’s replay, which is why both must be green). If the assertions pass only after adjusting the scripted RPC mirror to the real fixture ids, adjust the test, never the service.

- [ ] **Step 2: Run the golden path**

`npx vitest run tests/unit/golden-path/academy-direct-enrol.spec.ts` → PASS.

- [ ] **Step 3: Full gates**

```bash
cd frontend-web && npx vitest run tests/unit/academy-direct tests/unit/academy tests/unit/golden-path --no-file-parallelism && npx tsc --noEmit  # R18: --no-file-parallelism is mandatory — certificate-artifact.test.ts PDF timings flake under the default parallel pool (pre-existing, env-load)
bash scripts/ci/check-migration-versions.sh   # from repo root
bash scripts/academy-direct-enrolment-replay.sh
```
Expected: all green, replay prints `replay OK`.

- [ ] **Step 4: Write the integration-status matrix**

Create `docs/superpowers/integration-status/academy-direct-enrolment.md`:

```markdown
# Academy Direct Enrolment — Integration Status (backend plane, Plan 1)

| Item | Status |
|---|---|
| `academy_direct_offers` / `academy_self_enrolments` tables | built + local-applied |
| `confirm_direct_enrolment` RPC | built + replay-proved (capacity, noop, unpaid, grants) |
| BFF offer reads (`directOffers` on academy overview) | built + unit-tested |
| `POST /api/academy/enrol` | built + unit-tested (replay, resume, refusals) |
| `POST /api/academy/enrol/verify` | built + unit-tested against mocked Go rail |
| Go tuition confirm rails | reused unchanged (no backend diff) |
| Webhook fulfil settle hook | built + unit-tested |
| Direct-confirm vocabulary (`sold_out` returned by the RPC vs `captured_no_seat` stored; refund-owed trigger) | documented — Plan 2 exception queue + Plan 3 client copy |
| Paystack sandbox end-to-end (definition of done per spec §9.7) | NOT YET — needs one owner-run sandbox payment after Plan 3 checkout exists |
| Live-money behaviour | not claimed |
| Admin offer CRUD + console (Plan 2) | deferred |
| Signature Studio storefront mobile/web (Plan 3) | deferred |
| Lesson-tree classroom | deferred (spec D2) |
```

- [ ] **Step 5: Commit**

```bash
git add frontend-web/tests/unit/golden-path/academy-direct-enrol.spec.ts docs/superpowers/integration-status/academy-direct-enrolment.md
git commit -m "test(academy): direct-enrolment golden path and integration status matrix"
```

---

## Verification Summary (what “done” means for Plan 1)

1. `bash scripts/ci/check-migration-versions.sh` green; both migrations applied to the local DB; `bash scripts/academy-direct-enrolment-replay.sh` green, capacity guard mutation-proved red once.
2. `npx vitest run tests/unit/academy-direct tests/unit/academy tests/unit/golden-path --no-file-parallelism` green (R18); `npx tsc --noEmit` clean; every pre-existing academy spec still green (fakeDb extension is additive).
3. `GET /api/academy/apply` (running dev server on :3001, signed-in) returns `directOffers: []` + `directOffersDegraded: false` with zero offer rows — degraded flag flips true only on an unmigrated DB.
4. No diff was made to `backend/` (Go), the mobile app, admin console, or any existing application-flow behaviour.
