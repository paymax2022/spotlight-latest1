-- ADR-PR1303 follow-up: give service_role the privilege half of the pooling lockdown.
--
-- 20273000000000_transport_trip_pooling.sql:212-214 revoked everything from PUBLIC,
-- anon and authenticated, and :216-232 created the `*_service` RLS policies, but it
-- never granted the tables to service_role. Its own header states the intent — "Every
-- read and write goes through the Go backend, which connects as service_role"
-- (20273000000000_transport_trip_pooling.sql:196-199, the SET ROLE being
-- backend/internal/platform/db/db.go:88) — and
-- 20273000000001_transport_pooling_rbac.sql:19-21 repeats it ("read only by the Go
-- backend as service_role"). The privilege was missing.
--
-- It passed on a developer's Supabase because that image grants service_role through
-- ALTER DEFAULT PRIVILEGES, so a table created by `postgres` is reachable without an
-- explicit GRANT. The CI live-DB lane is not that image: scripts/ci/start-postgres-service.sh
-- boots plain postgis/postgis:17-3.4 and scripts/ci/supabase-compat-prelude.sql creates
-- service_role as `NOLOGIN BYPASSRLS` with only schema USAGE (:132-133), so migrations
-- applied as `paymax` leave service_role with no table privileges at all. Measured on
-- PR #1303 head 7eee59fef, required context `backend (go build + vet) / verify`, job
-- 156814394321 step "Test (whole backend, incl. live-DB suites)":
--   --- FAIL: TestPinTablesPostgRESTLockdown_Integration/trip_pool_participants/service_role_keeps_full_access
--       pin_tables_postgrest_lockdown_live_db_test.go:344: service_role SELECT:
--       ERROR: permission denied for table trip_pool_participants (SQLSTATE 42501)
--   --- FAIL: TestPinTablesPostgRESTLockdown_Integration/trip_pool_invites/service_role_keeps_full_access
--       … permission denied for table trip_pool_invites (SQLSTATE 42501)
-- and, in the sibling job 156814600286, the same 42501 reaching the service layer rather
-- than a test assertion:
--   [httperr] sanitized 500 response for …: transport: pooling: select trip_pools:
--   pq: permission denied for table trip_pools
-- So this is not only a red lane: any database where service_role does not inherit the
-- grant makes every pooling read a 500, and the flag being off is the only thing that
-- has kept that out of users' faces.
--
-- This is the same completion 20271073000000_pin_tables_postgrest_lockdown.sql made for
-- parcels, towing_jobs, trips and business_deliveries at :49-52 — that migration revoked
-- and then granted, and the pooling one copied only the revoke.
--
-- Additive-only: GRANT grants, it drops nothing, and it is idempotent, so it is safe on
-- the databases where the ambient default already covered service_role (local Supabase,
-- staging, prod). PUBLIC/anon/authenticated stay revoked by 20273000000000; re-running
-- the revokes here is deliberate, so an environment that applied only this file still
-- ends in the documented state. Column-level grants, which survive a table-level REVOKE,
-- are cleared the same way :28-45 of the sibling migration does.

REVOKE ALL ON TABLE public.trip_pools             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.trip_pool_participants FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.trip_pool_invites      FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT DISTINCT table_name, column_name, grantee, privilege_type
        FROM information_schema.column_privileges
        WHERE table_schema = 'public'
          AND table_name IN ('trip_pools','trip_pool_participants','trip_pool_invites')
          AND grantee IN ('PUBLIC','anon','authenticated')
    LOOP
        EXECUTE format('REVOKE %s (%I) ON TABLE public.%I FROM %s',
                       r.privilege_type, r.column_name, r.table_name,
                       CASE r.grantee WHEN 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(r.grantee) END);
    END LOOP;
END $$;

-- The backend's role. Explicit, never inherited: the CI lane proves a database can exist
-- where the default privileges do not cover a newly created table.
GRANT ALL ON TABLE public.trip_pools             TO service_role;
GRANT ALL ON TABLE public.trip_pool_participants TO service_role;
GRANT ALL ON TABLE public.trip_pool_invites      TO service_role;
