-- ════════════════════════════════════════════════════════════════════════════
-- business_registry_tasks — one row per CAC VAS application/document a member drives.
--
-- WHY THIS TABLE EXISTS
-- The widened CAC provider surface (see backend/internal/provider/cac/api_bn.go,
-- api_llc.go, api_lookup.go, api_annual.go, api_secure.go) is transaction-based: CAC
-- hands back a transactionRef at the first write and every later step — partners,
-- shares, affiliates, PSC, stamp duty, submit, documents — is keyed by that ref. The
-- existing business_profiles row cannot carry it: one profile is one *business
-- identity*, while one member may run several independent applications (a Business
-- Name, an LLC for a different venture, an annual-returns filing on an old RC), and a
-- profile is created only once a number is resolved.
--
-- The security reason is the stronger one. Without a stored owner ↔ transactionRef
-- binding, `GET /api/finance/business/llc/company?ref=X` would answer for ANY ref, and
-- those CAC drafts hold BVNs, dates of birth, addresses and director lists. The task row
-- is what makes ownership enforceable: every ref-keyed call resolves through
-- Repository.GetTask (its WHERE carries user_id = $owner), so another member's application is
-- indistinguishable from one that never existed.
--
-- WHY provider_ref IS UNIQUE PER ENGINE
-- Idempotency, not tidiness. A retried "submit" must converge on the same CAC
-- application rather than minting a second one and taking a second wallet debit. The
-- partial UNIQUE index (only rows that already have a ref) lets unlimited drafts
-- coexist while making a ref claimed by one task impossible to attach to another.
--
-- THE MONEY COLUMNS ARE A SNAPSHOT, NOT A REFERENCE
-- price_kobo / platform_fee_kobo freeze what the merchant was billed at charge time,
-- in the same spirit as business_profiles.fee_kobo and metadata.feeBreakdown.
-- 20272500000000_business_registry_prices.sql keeps `price_kobo` as the WHOLE
-- merchant-payable amount and `platform_fee_kobo` as Paymax's share carved OUT of it, so
-- the CAC pass-through is the difference. Here too: platform_fee_kobo <= price_kobo is
-- CHECKed, and nothing adds the two together to reach a total.
--
-- NO PRICE ROWS ARE SEEDED HERE — deliberately.
-- The registration rails are priced by the earlier migration (BN ₦20,000 / LLC
-- ₦100,000) and fall back to its `default` row, because "some other entity type" genuinely
-- does cost what a registration costs. The premium document services do NOT: there is no
-- correct ₦17,000 for a charge-on-assets search or a multi-year annual-returns filing.
-- Those keys therefore resolve with NO `default` fallback
-- (Service.priceForKey) and answer 503 pointing at Operations > Business registry pricing
-- until an admin sets a number. Seeding an invented price would be charging money nobody
-- decided on.
--
-- LP/LLP: the documented VAS API offers LP and LIMITED_LIABILITY_PARTNERSHIP only as
-- LOOKUP entity types (ErrLPRegistrationUnsupported refuses an application locally,
-- before any debit). This table's engine check therefore has no 'lp' value — adding one
-- would advertise a capability CAC does not sell.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.business_registry_tasks (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Which documented CAC plane the task is driving. 'lookup' and 'vrc' are read tasks
  -- recorded only when they were paid for; 'bn'/'llc'/'annual_returns' are multi-step.
  engine            text NOT NULL CHECK (engine IN ('bn','llc','annual_returns','vrc','lookup')),
  -- The business_registry_prices row that gated (or will gate) the charge. Open
  -- vocabulary by design, same as the price table: a newly priced service is an INSERT
  -- there plus a route here, never a migration to this column.
  service_key       text NOT NULL CHECK (service_key ~ '^[a-z0-9_]{1,64}$'),
  status            text NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft','in_progress','awaiting_query','paid',
                                          'submitted','approved','delivered','rejected',
                                          'failed','cancelled')),
  provider_ref      text,                 -- CAC transactionRef / receipt no
  subject           text,                 -- RC / BN / VRC number once known
  -- Accumulated application draft (the fields the merchant has supplied so far). This is
  -- NOT where identity secrets live: proprietor BVN/NIN are masked before they reach
  -- here, exactly as business_profile_events masks them.
  payload           jsonb NOT NULL DEFAULT '{}'::jsonb,
  price_kobo        bigint NOT NULL DEFAULT 0 CHECK (price_kobo >= 0),
  platform_fee_kobo bigint NOT NULL DEFAULT 0 CHECK (platform_fee_kobo >= 0),
  fee_ledger_ref    text,                 -- Idempotency-Key the two-leg charge posted under
  last_error        text NOT NULL DEFAULT '',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- The pass-through leg is the difference, so a platform share can never exceed the bill.
  CHECK (platform_fee_kobo <= price_kobo)
);

-- One CAC *application* belongs to exactly one task, forever. The constraint is deliberately
-- limited to the two registration engines: a BN/LLC transactionRef identifies one in-flight
-- application, so a second task claiming it is a bug (a retried submit that came back with
-- someone else's ref). The document rails are the opposite case — buying vrc_certificate or
-- status_report twice for the same entity is legitimate (a re-download months later), so
-- scoping their rows must not be unique. NULL refs (unsaved drafts) stay unconstrained so a
-- member can hold several half-filled applications.
CREATE UNIQUE INDEX IF NOT EXISTS uq_registry_tasks_engine_ref
  ON public.business_registry_tasks(engine, provider_ref)
  WHERE provider_ref IS NOT NULL AND provider_ref <> '' AND engine IN ('bn', 'llc');

CREATE INDEX IF NOT EXISTS idx_registry_tasks_user   ON public.business_registry_tasks(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_registry_tasks_status ON public.business_registry_tasks(status)
  WHERE status IN ('in_progress','awaiting_query','paid','submitted');

COMMENT ON TABLE public.business_registry_tasks IS
  'One row per CAC VAS application or paid document request a member drives. Owns the CAC transactionRef, so ref-keyed reads are enforceable against the owner only. price_kobo/platform_fee_kobo freeze the billed split at charge time (subtractive polarity — pass-through is the difference).';
COMMENT ON COLUMN public.business_registry_tasks.provider_ref IS
  'CAC transactionRef (BN) or application ref (LLC) returned by the first write. Unique per engine: a retried submit converges on this application instead of minting a second charge.';
COMMENT ON COLUMN public.business_registry_tasks.service_key IS
  'Key into public.business_registry_prices. Premium keys (vrc_*, annual_returns_filing, status_report) intentionally have no `default` fallback — an unpriced one answers 503 until an admin sets it.';
COMMENT ON COLUMN public.business_registry_tasks.fee_ledger_ref IS
  'The Idempotency-Key the two-leg charge posted under (DR user_wallet → CR provider_clearing + CR paymax_revenue). Non-NULL means the merchant has paid; re-charge refuses.';
COMMENT ON COLUMN public.business_registry_tasks.payload IS
  'Draft accumulation only. Raw BVN/NIN never persist here — maskTail runs before write, matching business_profile_proprietors.';

-- ── RLS: same shape as business_profiles — owner (or admin) reads, service_role writes ──
ALTER TABLE public.business_registry_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS business_registry_tasks_owner ON public.business_registry_tasks;
CREATE POLICY business_registry_tasks_owner ON public.business_registry_tasks
  FOR SELECT USING (public.is_admin() OR user_id = auth.uid());

DROP POLICY IF EXISTS business_registry_tasks_service ON public.business_registry_tasks;
CREATE POLICY business_registry_tasks_service ON public.business_registry_tasks
  FOR ALL USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

COMMIT;
