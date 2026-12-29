-- ── Invite link alias — RBAC permissions (INVITE-001) ────────────────────────
-- Additive-only. Registers the two `referral.alias.*` permissions that gate the
-- review queue added by 20273200000000_invite_alias_requests.sql:
--   GET  /api/referral/admin/alias-requests          referral.alias.view
--   POST /api/referral/admin/alias-requests/review   referral.alias.review
-- on the §7A referral admin group (backend/internal/app/referral_routes.go, the
-- `ag` block), which is the surface frontend-admin already calls as
-- `${apiRoot()}/api/referral/admin` (frontend-admin/src/services/referralAdminOpsService.ts:55).
--
-- Why a NEW slug pair instead of borrowing `referral.attribution.reassign` or
-- `referral.admin.case`: an unseeded guard string is not a narrower permission, it is
-- a locked door — RequirePermission fails closed, so the route 403s for every caller
-- including a full admin (the bug recorded at
-- 20271700000000_connect_contests_view_rbac_seed.sql:5-13 and re-documented for
-- `referral.admin.code` in backend/internal/app/referral_routes.go). Seeding is what
-- makes the gate real; the Go constant and the slug here must stay identical.
--
-- Grant shape mirrors 20260706000000_referral_core.sql:240-263 — super-admin and
-- system-admin hold the whole referral core set, so both hold these too and the
-- console is reachable out of the box. No other role gets `review`: approving an
-- alias decides who a stranger's signups are credited to.

INSERT INTO public.permissions (name, slug, module, resource, action, description, is_system_permission)
VALUES
  ('View Invite Alias Requests', 'referral.alias.view',   'referral', 'alias', 'view',   'Read the invite-link alias review queue, including the requester''s social-platform context', true),
  ('Decide Invite Alias Requests','referral.alias.review','referral', 'alias', 'review', 'Approve, reject or revoke an invite-link alias request (activates a /j/<alias> door on the owner''s code)', true)
ON CONFLICT (slug) DO NOTHING;

WITH p AS (SELECT id FROM public.permissions WHERE slug IN
  ('referral.alias.view','referral.alias.review'))
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT (SELECT id FROM public.roles WHERE slug = 'super-admin'), p.id FROM p
ON CONFLICT (role_id, permission_id) DO NOTHING;

WITH p AS (SELECT id FROM public.permissions WHERE slug IN
  ('referral.alias.view','referral.alias.review'))
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT (SELECT id FROM public.roles WHERE slug = 'system-admin'), p.id FROM p
ON CONFLICT (role_id, permission_id) DO NOTHING;
