-- Fund integrity sentinel — the durable verdict (AI-trading Pillar 2, §3 reconcile arc).
-- Additive-only. This table holds ONE row: the fund's current integrity state as last
-- reported by backend/internal/trading/wallet/sentinel.go.
--
-- WHY A ROW AT ALL. The sentinel already keeps its verdict in the Service so Subscribe can
-- refuse new cash, but that memory is (a) gone when the pod restarts and (b) invisible to
-- every other process — so an operator watching the platform has nothing to read. The
-- Operations console counts THIS row instead.
--
-- WHY A SEEDED ROW. "The sentinel never started" must be a value the dashboard can count.
-- If the table were simply empty, the staleness predicate (`swept_at` older than the sweep
-- interval) would answer 0 — an all-clear — on exactly the deployment that has the problem.
-- The seed row therefore IS the un-started state, and the migration creates it here so no
-- application code path has to invent it.
--
-- MONEY SHAPE. Kobo/unit values are BIGINT (never NUMERIC/FLOAT), matching the rest of the
-- fund. `unit_drift`, `aum_drift_kobo` and `orphan_kobo` are SIGNED: the sign says which side
-- is short, and dropping it would hide whether cash vanished or appeared. The three *_legs /
-- *_unbacked / *_obligations columns are counts, so they are non-negative.
--
-- The CHECKs encode the two ways this table could lie: a halt nobody can triage (state
-- 'halted' with no reason), and a state outside the vocabulary the registry counts.

CREATE TABLE IF NOT EXISTS public.trading_fund_health (
  id             boolean PRIMARY KEY DEFAULT true CHECK (id),   -- singleton
  state          text    NOT NULL CHECK (state IN ('clean','halted','never_swept')),
  -- swept_at is the instant the sweep BEGAN, which is also the floor the next sweep uses.
  -- The sentinel's epoch default is what makes a never-run sentinel countable as stale.
  swept_at       timestamptz NOT NULL DEFAULT '1970-01-01T00:00:00+00',
  reason         text    NOT NULL DEFAULT '',
  -- The axes of the last scan, so a halt can be triaged from the console without re-running
  -- Reconcile by hand. Signed drift axes first, then the pairing counts.
  unit_drift            bigint NOT NULL DEFAULT 0,
  aum_drift_kobo        bigint NOT NULL DEFAULT 0,
  mints_unbacked        bigint NOT NULL DEFAULT 0 CHECK (mints_unbacked >= 0),
  unposted_obligations  bigint NOT NULL DEFAULT 0 CHECK (unposted_obligations >= 0),
  orphan_legs           bigint NOT NULL DEFAULT 0 CHECK (orphan_legs >= 0),
  orphan_kobo           bigint NOT NULL DEFAULT 0,
  -- A NAV snapshot failure is bookkeeping, not corruption: it is stored so it can be alerted
  -- on, and it deliberately does NOT halt the fund.
  snapshot_error text    NOT NULL DEFAULT '',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  -- A halt must say why. An empty-reason halt is indistinguishable from a bug in the writer.
  CONSTRAINT trading_fund_health_halt_needs_reason CHECK (state = 'clean' OR reason <> '')
);

DO $$
BEGIN
  EXECUTE 'DROP TRIGGER IF EXISTS trg_trading_fund_health_updated ON public.trading_fund_health';
  EXECUTE 'CREATE TRIGGER trg_trading_fund_health_updated BEFORE UPDATE ON public.trading_fund_health
           FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at()';
END $$;

-- RLS: fund-wide (no user_id), so admins read and only the service writes — the same shape
-- as trading_nav_snapshots in 20261029000100_trading_wallet.sql.
DO $$
BEGIN
  EXECUTE 'ALTER TABLE public.trading_fund_health ENABLE ROW LEVEL SECURITY';
  EXECUTE 'DROP POLICY IF EXISTS trading_fund_health_admin ON public.trading_fund_health';
  EXECUTE 'DROP POLICY IF EXISTS trading_fund_health_service ON public.trading_fund_health';
  EXECUTE 'CREATE POLICY trading_fund_health_admin ON public.trading_fund_health FOR SELECT USING (public.is_admin())';
  EXECUTE 'CREATE POLICY trading_fund_health_service ON public.trading_fund_health FOR ALL
           USING (auth.role() = ''service_role'') WITH CHECK (auth.role() = ''service_role'')';
END $$;

-- SEED — the un-started state (idempotent). The reason is the operator's instruction, and
-- the epoch swept_at is what the staleness row counts.
INSERT INTO public.trading_fund_health (id, state, swept_at, reason)
VALUES (true, 'never_swept', '1970-01-01T00:00:00+00', 'the fund sentinel has not swept yet')
ON CONFLICT (id) DO NOTHING;
