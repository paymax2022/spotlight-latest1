-- ── Paymax Mobility (Shared rides) — RBAC permissions ────────────────────────
-- Additive-only. Registers the two `mobility.pooling.*` permissions that gate the
-- admin pooling surface server-side:
--   GET  /api/finance/admin/transport/pools            mobility.pooling.view
--   GET  /api/finance/admin/transport/pools/:id        mobility.pooling.view
--   POST /api/finance/admin/transport/pools/:id/void   mobility.pooling.manage
-- mirroring the transport admin pattern already in the route table
-- (backend/internal/app/finance_routes.go:2640-2665, constants at :3860-3870) and
-- the closest sibling seed 20260906000001_transport_scheduled_rbac.sql.
--
-- These slugs must stay in exact sync with the Go constants WP-C adds beside
-- mobilityViewPerm (finance_routes.go:3861): a guard string with no row here is the
-- bug that made every non-super-admin caller of the admin contest list 403
-- (20271700000000_connect_contests_view_rbac_seed.sql:5-13 — read that header before
-- adding a fourth pooling slug without a seed).
--
-- Row-level access is NOT what this migration opens. trip_pools,
-- trip_pool_participants and trip_pool_invites hold PINs and payment refs, so per
-- ADR-PR858 they carry no PUBLIC/anon/authenticated grants at all and are read only
-- by the Go backend as service_role
-- (20273000000000_transport_trip_pooling.sql:191-228). RBAC here is the admin
-- console's authority check, nothing more.
--
-- Every write is ON CONFLICT DO NOTHING; a missing role yields zero rows instead of
-- an error, so the seed is safe on an environment where the mobility ops roles were
-- never created.

INSERT INTO public.permissions(name, slug, module, resource, action, description, is_system_permission)
VALUES
('View Shared-Ride Pools','mobility.pooling.view','mobility','pooling','view','Read the admin pooling console: pool list, manifest, participants, holds and settlement exceptions',true),
('Manage Shared-Ride Pools','mobility.pooling.manage','mobility','pooling','manage','Void a pool and release its commission reservations (never deletes money history; a SETTLED pool is refused)',true)
ON CONFLICT (slug) DO NOTHING;

-- super-admin: both, so the control plane is reachable out of the box and the new
-- gate can never lock the owner out.
WITH r AS (SELECT id FROM public.roles WHERE slug = 'super-admin'),
     p AS (SELECT id FROM public.permissions WHERE slug LIKE 'mobility.pooling.%')
INSERT INTO public.role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM r, p
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- mobility-ops: full control — the void action is the operator's exception path for
-- a pool whose settlement needs manual intervention.
WITH r AS (SELECT id FROM public.roles WHERE slug = 'mobility-ops'),
     p AS (SELECT id FROM public.permissions WHERE slug LIKE 'mobility.pooling.%')
INSERT INTO public.role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM r, p
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- system-admin: read only, matching the read-only grant it already holds for
-- transport.admin.scheduled.read (20260906000001_transport_scheduled_rbac.sql:51-57).
WITH r AS (SELECT id FROM public.roles WHERE slug = 'system-admin'),
     p AS (SELECT id FROM public.permissions WHERE slug = 'mobility.pooling.view')
INSERT INTO public.role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM r, p
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- dispatch-admin: read only. Voiding a pool releases escrow and commission holds —
-- refund-adjacent power, deliberately withheld on the same reasoning that keeps
-- cancel away from logistics-admin (20260906000001_transport_scheduled_rbac.sql:42-49).
WITH r AS (SELECT id FROM public.roles WHERE slug = 'dispatch-admin'),
     p AS (SELECT id FROM public.permissions WHERE slug = 'mobility.pooling.view')
INSERT INTO public.role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM r, p
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Fail closed rather than seed silently: an absent slug means the permissions table
-- shape moved under this migration, and a guard with no row is a permanent 403 for
-- every non-super-admin — the exact defect 20271700000000 exists to fix.
DO $$ DECLARE n INT; g INT;
BEGIN
  SELECT count(*) INTO n FROM public.permissions
   WHERE slug IN ('mobility.pooling.view','mobility.pooling.manage');
  IF n <> 2 THEN
    RAISE EXCEPTION 'pooling rbac: expected 2 permissions, found %', n;
  END IF;
  -- super-admin must hold both, or the console is unreachable on a fresh environment.
  SELECT count(*) INTO g FROM public.role_permissions rp
    JOIN public.roles r ON r.id = rp.role_id
    JOIN public.permissions p ON p.id = rp.permission_id
   WHERE r.slug = 'super-admin' AND p.slug IN ('mobility.pooling.view','mobility.pooling.manage');
  IF g <> 2 THEN
    RAISE EXCEPTION 'pooling rbac: super-admin holds % of the 2 pooling permissions', g;
  END IF;
END $$;
