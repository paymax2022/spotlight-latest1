-- ════════════════════════════════════════════════════════════════════════════
-- CAC business-registration pricing — per service, editable by an admin.
--
-- WHY THIS MIGRATION
-- backend/internal/business/service.go charged every registration the same compiled
-- pair of constants — DefaultRegistrationFeeKobo (₦15,000, the CAC pass-through) plus
-- DefaultPlatformFeeKobo (₦2,000, Paymax revenue) — whatever the applicant was
-- actually registering. A Business Name and a limited liability company are not the
-- same transaction: CAC's own tariff differs by entity type (and the LLC rail debits
-- our CAC wallet at POST /api/vas/llc/register for a much larger amount than the BN
-- rail). The merchant pays ₦20,000 for a Business Name and ₦100,000 for an LLC, and
-- the operator has to be able to change those figures without a deploy — the same
-- reason public.mkt_boost_packages exists (see
-- 20270168000000_marketplace_boost_pricing_config.sql for the precedent this mirrors).
--
-- COLUMN MEANING — the one thing that is easy to get backwards here:
--   price_kobo          the WHOLE amount the merchant pays for this service.
--   platform_fee_kobo   Paymax's share of it (CR paymax_revenue).
--   price_kobo - platform_fee_kobo
--                       the CAC pass-through (CR provider_clearing).
-- The CHECK keeps the pass-through non-negative: the platform fee is carved OUT of
-- the merchant's price, it is never added on top of it. Re-reading the old code's
-- mental model ("fee + platform = total") against these columns would overcharge by
-- the platform fee, so the CHECK is what makes that mistake impossible to seed.
--
-- business_profiles.fee_kobo KEEPS its existing meaning — the pass-through leg only —
-- so every existing ledger read, the feeBreakdown metadata and the reversal equality
-- checks in unwindCacLeg stay valid.
--
-- Resolution happens at payment time and is NOT cached (Repository.GetRegistryPrice):
-- a re-priced service must reach the next merchant immediately, and a stale price held
-- in a Service struct would silently survive a deploy-free edit. Money already
-- collected stays frozen on the profile, so an admin edit can never retroactively move
-- a completed charge.
--
-- service_key is deliberately an open vocabulary, not a CHECK'd enum: the extended CAC
-- surface (certificate downloads, annual returns filing, status reports) prices the
-- same way, and adding a priced service should be an INSERT, not a migration.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.business_registry_prices (
  service_key       text PRIMARY KEY CHECK (service_key ~ '^[a-z0-9_]{1,64}$'),
  label             text NOT NULL,
  price_kobo        bigint NOT NULL CHECK (price_kobo >= 0),
  platform_fee_kobo bigint NOT NULL DEFAULT 0 CHECK (platform_fee_kobo BETWEEN 0 AND price_kobo),
  is_active         boolean NOT NULL DEFAULT true,
  reason            text NOT NULL DEFAULT '',
  updated_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now()
);

-- updated_by is intentionally NOT a foreign key. An operator without a user_profiles
-- row must still be able to re-price (the marketplace table made the same call); the
-- attribution is best-effort, the money is not.

COMMENT ON TABLE public.business_registry_prices IS
  'Admin-editable merchant pricing for CAC registry services. price_kobo is the whole amount the merchant pays; platform_fee_kobo is Paymax''s share carved out of it, so the CAC pass-through is price_kobo - platform_fee_kobo.';
COMMENT ON COLUMN public.business_registry_prices.service_key IS
  'Priced service. bn_registration | llc_registration | default (the fallback every other entity type resolves to). Open vocabulary — a new priced service is an INSERT, not a migration.';
COMMENT ON COLUMN public.business_registry_prices.price_kobo IS
  'Merchant-payable total in integer kobo (2000000 = ₦20,000). NOT a pass-through: the CAC leg is price_kobo - platform_fee_kobo.';
COMMENT ON COLUMN public.business_registry_prices.platform_fee_kobo IS
  'Paymax processing share of price_kobo, credited to paymax_revenue (CHECK <= price_kobo).';
COMMENT ON COLUMN public.business_registry_prices.is_active IS
  'false hides the row from resolution: the service falls back to `default`, so a price can be retired without deleting its history-bearing row.';
COMMENT ON COLUMN public.business_registry_prices.reason IS
  'Why the price changed (operator note, shown in the admin console). Free text, last edit only.';

-- ── RLS: deny-by-default; the Go service (pgxpool, service-role) does all reads/writes ──
ALTER TABLE public.business_registry_prices ENABLE ROW LEVEL SECURITY;

-- ── Seed the three services the backend resolves ─────────────────────────────
-- bn/llc are the amounts the merchant is charged at the final submission step.
-- `default` reproduces, exactly, the pair of constants every non-BN/non-LLC entity
-- type (incorporated_trustee above all) pays today: ₦15,000 pass-through +
-- ₦2,000 platform = ₦17,000. ON CONFLICT DO NOTHING keeps an admin's edit safe on a
-- replay of this file.
INSERT INTO public.business_registry_prices (service_key, label, price_kobo, platform_fee_kobo, reason) VALUES
  ('bn_registration',  'Business Name registration',  2000000, 200000, 'Initial pricing: ₦20,000 payable by the merchant (migration seed)'),
  ('llc_registration', 'LLC (private company) registration', 10000000, 200000, 'Initial pricing: ₦100,000 payable by the merchant (migration seed)'),
  ('default',          'Business registration (other entity types)', 1700000, 200000, 'Carried over from DefaultRegistrationFeeKobo + DefaultPlatformFeeKobo (migration seed)')
ON CONFLICT (service_key) DO NOTHING;

-- ── RBAC: the pricing console gates on this permission ───────────────────────
-- Mirrors 20261028000400_marketplace_pricing_rbac_perm.sql. Separate from
-- business.registry.review on purpose: reviewing an applicant's submission and
-- setting what applicants pay are different jobs, and the review grant is already
-- held by a wider set of operations roles.
INSERT INTO public.permissions (name, slug, module, resource, action, description, is_system_permission)
VALUES
  ('Manage Business Registry Pricing', 'business.registry.pricing', 'business', 'business_registry_price', 'manage',
   'Edit the merchant-payable price of CAC registry services (BN/LLC). Applies to payments made after the edit; already-paid registrations keep their frozen amount.', true)
ON CONFLICT (slug) DO NOTHING;

WITH p AS (SELECT id FROM public.permissions WHERE slug = 'business.registry.pricing')
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r CROSS JOIN p
WHERE r.slug IN ('super-admin', 'system-admin')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
