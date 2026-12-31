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
