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
