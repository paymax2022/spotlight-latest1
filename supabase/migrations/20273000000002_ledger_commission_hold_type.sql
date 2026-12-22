-- Shared rides (pooling): admit ledger account type 'commission_hold'.
--
-- WHY THIS MIGRATION EXISTS, AND WHY IT IS A BLOCKER NOT A NICETY
-- The commission reservation at pool-join moves kobo wallet -> commission hold
-- through the ledger service (see docs/superpowers/specs/
-- 2026-12-21-ride-sharing-pooling-design.md, D-15). The Go constant is
-- ledger.AccountCommissionHold ("commission_hold"), declared beside
-- AccountInsurancePremiumHold in backend/internal/finance/ledger/service.go
-- (constant at :470, comment at :459-469 — the same parked-not-earned wording the
-- insurance_premium_hold arm at :454-458 carries).
-- That Go constant is a *name*; the database has its own opinion, expressed as a
-- CHECK constraint on public.ledger_accounts.type. Today that CHECK does NOT
-- include 'commission_hold', so the first real hold attempt fails with
--   new row for relation "ledger_accounts" violates check constraint
--   "ledger_accounts_type_check"
-- Pooling therefore cannot move money until this lands. Verified on the live
-- dev database 2026-12-21: pg_get_constraintdef('ledger_accounts_type_check')
-- returns 23 quoted type values and none of them is commission_hold.
--
-- WHY THIS SHAPE, AND WHY IT MUST NOT RE-LIST VALUES
-- ledger_accounts_type_check is a HYBRID constraint, not a plain ARRAY membership
-- test. It reads:
--   CHECK ((type = ANY (ARRAY[...22 values...]::text[]))
--          OR (type = 'insurance_premium_hold'::text))
-- The last admitted value was appended by a separate OR arm rather than into the
-- ARRAY. Re-deriving the CHECK by hand and writing
--   CHECK (type = ANY (ARRAY[...]))
-- would silently DROP insurance_premium_hold and break parcel insurance prepaid
-- on production. So this migration reads the live definition, and only ever
-- OR-appends the new value. This is the same idiom that
-- 20271068000000_parcel_insurance_prepaid.sql:26-40 used to admit
-- insurance_premium_hold; that file is the reference, and it is why the recipe
-- works on a constraint it never authored.
--
-- IDEMPOTENT BY CONSTRUCTION: if 'commission_hold' already appears in the live
-- definition, nothing runs. That makes a duplicate migration from another work
-- package harmless rather than a second DROP/ADD cycle on a hot table.
--
-- FAILS LOUD: unlike the reference recipe, a NULL definition (the constraint or
-- its table missing) raises instead of silently no-oping, because a silent pass
-- here means pooling discovers the missing constraint at the first real payment.

DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
  WHERE conname = 'ledger_accounts_type_check'
    AND conrelid = 'public.ledger_accounts'::regclass;

  IF def IS NULL THEN
    -- One literal: RAISE EXCEPTION's first argument is a format string, so '||'
    -- here is a syntax error (measured — it aborts the migration, which is the
    -- correct outcome but a bad way to find out).
    RAISE EXCEPTION 'ledger_accounts_type_check not found on public.ledger_accounts; refusing to silently skip a money-path constraint widening (20273000000002)';
  END IF;

  def := regexp_replace(def, '\s+NOT VALID$', '');

  IF position('commission_hold' in def) = 0 THEN
    -- def is 'CHECK (<expr>)'; substr(def, 7) is '(<expr>)'.
    EXECUTE 'ALTER TABLE public.ledger_accounts DROP CONSTRAINT ledger_accounts_type_check';
    EXECUTE 'ALTER TABLE public.ledger_accounts ADD CONSTRAINT ledger_accounts_type_check CHECK ('
      || substr(def, 7) || ' OR type = ''commission_hold'')';
  END IF;
END $$;

-- Re-admit insurance_premium_hold explicitly if a hand-written CHECK ever replaced
-- the hybrid form above: the OR-append preserves whatever expression was live, but
-- if some other migration rewrote it as a bare ARRAY, insurance_premium_hold is gone.
-- This second block is a no-op in the normal path and a self-heal in that one.
DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
  WHERE conname = 'ledger_accounts_type_check'
    AND conrelid = 'public.ledger_accounts'::regclass;
  IF def IS NULL THEN RETURN; END IF;
  def := regexp_replace(def, '\s+NOT VALID$', '');
  IF position('insurance_premium_hold' in def) = 0 THEN
    EXECUTE 'ALTER TABLE public.ledger_accounts DROP CONSTRAINT ledger_accounts_type_check';
    EXECUTE 'ALTER TABLE public.ledger_accounts ADD CONSTRAINT ledger_accounts_type_check CHECK ('
      || substr(def, 7) || ' OR type = ''insurance_premium_hold'')';
  END IF;
END $$;
