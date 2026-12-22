-- Transport: shared rides (pooling) + driver-commission hold.
-- Additive-only — no DROP, no RENAME, no type narrowing, no ALTER PUBLICATION.
--
-- Design: docs/superpowers/specs/2026-12-21-ride-sharing-pooling-design.md
-- Brief:  "Shared rides and driver commission" (RideSharingScope.md)
--
-- Pooling hangs off the LIVE ride table `trips` (written by
-- backend/internal/transport/mobility_service.go RequestRide, reached from
-- POST /api/finance/mobility/rides/request). The newer `transport_trips` table is
-- NOT used here: internal/transport/hail, which is the only writer, is imported by two
-- test files — backend/tests/transport_test.go and
-- backend/tests/checkout_allowance_boundary_test.go — and mounted by no route. It is
-- NOT dead code to delete: the latter walks internal/**/*.go and asserts call-site counts.
--
-- One trip keeps one row and one assigned driver (trips.driver_id). Each extra
-- commuter is a trip_pool_participants row, so a per-person share is never
-- written into trips.fare_kobo — that column carries the released
-- CHECK (fare_kobo >= 150000) from 20260616290000_transport.sql:27 and rejects a
-- pooled seat share (e.g. ₦1,400 = 140000). A pool's absence is "solo", so every
-- existing booking stays solo by construction and no backfill is needed.
--
-- Shape mirrors the two in-repo precedents this feature needs:
--   * trip_messages (20270197000000)      — a child table of trips with trip-scoped RLS
--   * bus_booking / _leg / _passenger      — header + per-person rows for one vehicle
--   * event_transport_offers               — seats via conditional UPDATE (booked <= capacity)
--   * stays_staff_invite (20270171000000)  — expiring opaque token = token_hash + status ladder
--
-- trix.geog is written by Go on insert (no trigger): the discovery index below is
-- partial on state='OPEN', so a trigger would fight the state machine.

-- ─── trip_pools ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.trip_pools (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trip_id                UUID NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
    -- Snapshot of the driver who consented. Kept separate from trips.driver_id so a
    -- driver change can be detected and the old hold released before anyone moves
    -- (brief §87); trips.driver_id remains the single assignment of record.
    driver_id              UUID REFERENCES public.drivers(id),
    -- Pool state is deliberately NOT folded into trips.status / trips.phase: 25
    -- switch sites read those (measured 2026-12-21: 25 lines across the 6 non-test
    -- files in backend/internal/transport/ that touch trips — service.go 7,
    -- admin.go 6, dispatch.go 5, mobility_service.go 5, pooling_service.go 1,
    -- ratings.go 1; a SQL predicate against a ladder value, guarded conditional
    -- UPDATEs included, or a Go ==/!=/switch/canTransition on one, excluding
    -- comments, unguarded writes, other tables' status columns and _test.go),
    -- and widening a CHECK is a destructive edit here.
    state                  TEXT NOT NULL DEFAULT 'OPEN'
                           CHECK (state IN ('OPEN','CONFIRMED','IN_TRIP','SETTLED','CANCELLED')),
    close_reason           TEXT CHECK (close_reason IS NULL OR close_reason IN
                           ('LAST_SEAT','OWNER_CLOSED','ALL_DECLINED','EXPIRED','CANCELLED','DRIVER_REPLACED')),
    -- seats_total counts PASSENGER seats including A (brief §72: four passenger seats
    -- allow A + three commuters). capacity_raw / capacity_includes_driver keep the
    -- arithmetic auditable because vehicles.capacity has no documented meaning.
    seats_total            SMALLINT NOT NULL CHECK (seats_total BETWEEN 1 AND 60),
    -- Named because it spans two columns: left unnamed Postgres calls it trip_pools_check,
    -- which says nothing in an error log or a later ALTER.
    seats_taken            SMALLINT NOT NULL DEFAULT 1
                           CONSTRAINT trip_pools_seats_taken_ck
                           CHECK (seats_taken >= 1 AND seats_taken <= seats_total),
    capacity_raw           SMALLINT,
    capacity_includes_driver BOOLEAN NOT NULL DEFAULT false,
    -- Frozen inputs (brief §58 "Snapshot the initial fare, route, fixed bonus rate
    -- and commission rules"). F/D/bonus/tier are never re-read from live pricing
    -- after a join, so a mid-pool config change cannot move a committed share.
    fare_kobo              BIGINT NOT NULL CHECK (fare_kobo > 0),
    route_length_m         INTEGER NOT NULL CHECK (route_length_m > 0),
    bonus_bps              INTEGER NOT NULL DEFAULT 2000 CHECK (bonus_bps = 2000),
    commission_bps         INTEGER NOT NULL CHECK (commission_bps BETWEEN 0 AND 10000),
    commission_tier        TEXT,
    pricing_config_id      UUID,
    -- reserved_kobo is a per-pool reservation RECORD for the delta rule
    -- (required = max(0, revised commission - reserved_kobo)) and for support
    -- traceability. It is NOT a wallet balance: spendable funds stay a
    -- ledger_entries projection (repo doctrine: never UPDATE a balance column).
    reserved_kobo          BIGINT NOT NULL DEFAULT 0 CHECK (reserved_kobo >= 0),
    -- Locked totals, written once at CONFIRMED alongside the manifest.
    gross_kobo             BIGINT,
    commission_locked_kobo BIGINT,
    net_kobo               BIGINT,
    geog                   GEOGRAPHY(POINT,4326),
    -- Approximate area only. Exact addresses and contact details stay out of any
    -- listing/share payload (brief §79); the server owns that projection.
    pickup_area            TEXT,
    join_deadline_at       TIMESTAMPTZ,
    max_detour_m           INTEGER NOT NULL DEFAULT 500,
    max_detour_s           INTEGER NOT NULL DEFAULT 300,
    consented_at           TIMESTAMPTZ,   -- A's consent to share an existing solo trip (§64)
    driver_consented_at    TIMESTAMPTZ,   -- driver's accept-sharing + reservation (§65)
    confirmed_at           TIMESTAMPTZ,
    -- Optimistic concurrency: every mutation requires the caller's expected
    -- version, and the last-seat confirmation races A's early close on it (§117,123).
    state_version          BIGINT NOT NULL DEFAULT 0,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT trip_pools_locked_totals_ck
        CHECK (state = 'OPEN' OR (gross_kobo IS NOT NULL
                                  AND commission_locked_kobo IS NOT NULL
                                  AND net_kobo IS NOT NULL)),
    CONSTRAINT trip_pools_gross_ck CHECK (gross_kobo IS NULL OR gross_kobo >= fare_kobo),
    CONSTRAINT trip_pools_net_ck CHECK (net_kobo IS NULL OR gross_kobo IS NULL
                                  OR net_kobo = gross_kobo - commission_locked_kobo)
);

-- One pool per trip (brief §14 "Keep one trip and one assigned driver").
CREATE UNIQUE INDEX IF NOT EXISTS trip_pools_trip_ux ON public.trip_pools(trip_id);
-- Discovery feed: nearby OPEN pools only. Same primitive as dispatch.go:39-46
-- (ST_DWithin + ORDER BY ST_Distance over a GiST index).
CREATE INDEX IF NOT EXISTS trip_pools_open_geog_ix
    ON public.trip_pools USING GIST (geog) WHERE state = 'OPEN';
-- Expiry worker: which OPEN pools passed their join deadline.
CREATE INDEX IF NOT EXISTS trip_pools_open_deadline_ix
    ON public.trip_pools(join_deadline_at) WHERE state = 'OPEN';
CREATE INDEX IF NOT EXISTS trip_pools_state_ix ON public.trip_pools(state, created_at);

-- ─── trip_pool_participants ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.trip_pool_participants (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pool_id          UUID NOT NULL REFERENCES public.trip_pools(id) ON DELETE CASCADE,
    rider_id         UUID NOT NULL REFERENCES auth.users(id),
    role             TEXT NOT NULL CHECK (role IN ('primary','joiner')),
    state            TEXT NOT NULL DEFAULT 'APPROVED'
                     CHECK (state IN ('PENDING','APPROVED','DECLINED','WITHDRAWN','VOIDED')),
    -- Stops projected onto the directed route, in metres along it: 0 <= pickup <
    -- dropoff <= route_length_m. Reversed travel, zero length and outside-route
    -- stops are rejected in the service before insert (brief §77-78); the leg CHECK
    -- is the backstop.
    pickup_m         INTEGER CHECK (pickup_m IS NULL OR pickup_m >= 0),
    dropoff_m        INTEGER CHECK (dropoff_m IS NULL OR dropoff_m >= 0),
    travelled_m      INTEGER CHECK (travelled_m IS NULL OR travelled_m > 0),
    -- initial = F*d/D (half-up): the reference for the bonus, never collected alone.
    initial_kobo     BIGINT CHECK (initial_kobo IS NULL OR initial_kobo >= 0),
    share_kobo       BIGINT CHECK (share_kobo IS NULL OR share_kobo >= 0),
    bonus_kobo       BIGINT CHECK (bonus_kobo IS NULL OR bonus_kobo >= 0),
    due_kobo         BIGINT,
    -- Consent ceiling: a recalculation above it needs a fresh consent before the
    -- higher charge is committed (brief §58, §85).
    authorised_max_kobo BIGINT CHECK (authorised_max_kobo IS NULL OR authorised_max_kobo >= 0),
    decision         TEXT CHECK (decision IS NULL OR decision IN ('approved','declined')),
    decided_by       TEXT CHECK (decided_by IS NULL OR decided_by IN ('driver','system','rider')),
    decided_at       TIMESTAMPTZ,
    invite_id        UUID,
    -- Per-participant handover secret (brief §69 verifies each passenger). This
    -- column is the reason the table holds no client grants at all: see the
    -- ADR-PR858 lockdown below and pin_tables_postgrest_lockdown_live_db_test.go.
    pin              TEXT,
    settlement_id    UUID,
    payment_ref      TEXT,
    paid_at          TIMESTAMPTZ,
    receipt_ref      TEXT,
    joined_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    left_at          TIMESTAMPTZ,
    state_version    BIGINT NOT NULL DEFAULT 0,
    request_idem_key TEXT,
    CONSTRAINT trip_pool_participants_leg_ck
        CHECK (role = 'primary' OR (pickup_m IS NOT NULL AND dropoff_m IS NOT NULL AND pickup_m < dropoff_m)),
    -- "Reject any allocation giving a passenger a zero share" (brief §42): a locked
    -- due of 0 can never be stored.
    CONSTRAINT trip_pool_participants_positive_ck CHECK (due_kobo IS NULL OR due_kobo > 0),
    CONSTRAINT trip_pool_participants_bonus_ck
        CHECK ((role = 'primary' AND COALESCE(bonus_kobo,0) = 0) OR role = 'joiner')
);

-- One active membership per ride and account (brief §116). A WITHDRAWN/DECLINED row
-- is kept for history, so the uniqueness is partial.
CREATE UNIQUE INDEX IF NOT EXISTS trip_pool_participants_one_active_ux
    ON public.trip_pool_participants(pool_id, rider_id)
    WHERE state IN ('PENDING','APPROVED');
-- Idempotent join requests: a retry returns the existing row instead of a second seat.
CREATE UNIQUE INDEX IF NOT EXISTS trip_pool_participants_req_idem_ux
    ON public.trip_pool_participants(request_idem_key) WHERE request_idem_key IS NOT NULL;
-- Exactly one A per pool.
CREATE UNIQUE INDEX IF NOT EXISTS trip_pool_participants_primary_ux
    ON public.trip_pool_participants(pool_id) WHERE role = 'primary';
-- Driver's admission queue, oldest first.
CREATE INDEX IF NOT EXISTS trip_pool_participants_pending_ix
    ON public.trip_pool_participants(pool_id, joined_at) WHERE state = 'PENDING';
CREATE INDEX IF NOT EXISTS trip_pool_participants_rider_ix
    ON public.trip_pool_participants(rider_id, joined_at);

-- ─── trip_pool_invites ───────────────────────────────────────────────────────
-- Revocable, expiring, opaque; bound to the pool (brief §76). Only the SHA-256 hash
-- of the token is stored — the cleartext exists once, in the response.
CREATE TABLE IF NOT EXISTS public.trip_pool_invites (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pool_id      UUID NOT NULL REFERENCES public.trip_pools(id) ON DELETE CASCADE,
    created_by   UUID NOT NULL REFERENCES auth.users(id),
    token_hash   TEXT NOT NULL UNIQUE,
    status       TEXT NOT NULL DEFAULT 'PENDING'
                 CHECK (status IN ('PENDING','ACCEPTED','REVOKED','EXPIRED')),
    expires_at   TIMESTAMPTZ NOT NULL,
    accepted_at  TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT trip_pool_invites_expiry_ck CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS trip_pool_invites_pool_ix ON public.trip_pool_invites(pool_id, status);
CREATE INDEX IF NOT EXISTS trip_pool_invites_live_ix
    ON public.trip_pool_invites(expires_at) WHERE status = 'PENDING';

-- ─── RLS + grants ────────────────────────────────────────────────────────────
-- Every read and write goes through the Go backend, which connects as
-- service_role (backend/internal/platform/db/db.go:75-105) and enforces
-- object-level authz in the service layer, exactly like
-- trips_select's job but with a manifest instead of a two-party join.
--
-- These tables are PIN- and payment-bearing, so they follow ADR-PR858
-- (docs/adr/ADR-PR858-pin-tables-postgrest-lockdown.md,
-- backend/internal/transport/pin_tables_postgrest_lockdown_live_db_test.go):
-- PUBLIC, anon and authenticated hold NOTHING — no table grant, no column grant,
-- no policy that could expose trips.trip_pin's sibling, trip_pool_participants.pin
-- (column names verified against the live local schema; pinTables in
-- backend/internal/transport/pin_tables_postgrest_lockdown_live_db_test.go:42-70).
ALTER TABLE public.trip_pools              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trip_pool_participants   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trip_pool_invites        ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.trip_pools             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.trip_pool_participants  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.trip_pool_invites        FROM PUBLIC, anon, authenticated;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'trip_pools' AND policyname = 'trip_pools_service') THEN
        CREATE POLICY "trip_pools_service" ON public.trip_pools
            TO service_role USING (TRUE) WITH CHECK (TRUE);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'trip_pool_participants' AND policyname = 'trip_pool_participants_service') THEN
        CREATE POLICY "trip_pool_participants_service" ON public.trip_pool_participants
            TO service_role USING (TRUE) WITH CHECK (TRUE);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                   AND tablename = 'trip_pool_invites' AND policyname = 'trip_pool_invites_service') THEN
        CREATE POLICY "trip_pool_invites_service" ON public.trip_pool_invites
            TO service_role USING (TRUE) WITH CHECK (TRUE);
    END IF;
END $$;
