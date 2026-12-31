#!/usr/bin/env bash
# scripts/academy-direct-enrolment-replay.sh
# Proves confirm_direct_enrolment guards against a Supabase-local Postgres by
# replaying fixtures inside ONE transaction that is always rolled back:
#   1) unsettled payment  -> 'unpaid', application untouched
#   2) settled payment    -> 'approved', application approved, enrolment paid
#   3) double confirm     -> 'noop'
#   4) capacity exhausted -> 'sold_out' + 'captured_no_seat', application NOT approved
#   5) RPC not executable by authenticated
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
-- NB: academy_applications.user_id has a live FK to public.user_profiles (which is
-- itself keyed on auth.users), so the fixture leaves it NULL — nullable in prod, and
-- no guard below reads the application's user_id. The enrolment's own user_id (no FK)
-- stays a random uuid so its per-offer uniqueness is unchanged.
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

  if has_function_privilege('authenticated', 'public.confirm_direct_enrolment(uuid)', 'EXECUTE') then
    raise exception 'guard grants failed: authenticated can execute the RPC';
  end if;

  raise notice 'ALL REPLAY GUARDS PASSED';
end $$;

rollback;
SQL

echo "replay OK: confirm_direct_enrolment guards verified against $DB_URL"
