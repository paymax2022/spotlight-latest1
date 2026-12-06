-- =============================================================================
-- Crowdfunding — Paystack-funded contribution intents (issue #5).
-- Additive-only. Thin reference→(request, campaign, contributor, amount, key)
-- mapping used to (a) make the checkout-initiate step idempotent on the
-- Idempotency-Key, (b) freeze the exact amount charged to Paystack, and
-- (c) let the confirmation path (verify/webhook) resolve a gateway reference
-- back to the ORIGINAL ContributeRequest so it can call
-- crowdfunding.Service.ContributePaystackFunded with the same campaign and
-- amount the contributor was quoted and charged for.
--
-- Mirrors public.restaurant_order_paystack_intents (20270306000000) — same thin
-- mapping shape, same idempotency discipline. Stores NO money state: the ledger
-- (via settlement.EscrowExternal) and the contributions/settlements tables remain
-- the sources of truth for anything that actually moved.
--
-- Why the amount is frozen here rather than re-read from the caller: a
-- contribution is the one card rail in this API where the payer chooses the
-- number (a donation has no server-side price to recompute). Trusting a resent
-- body at confirmation would let a client initiate a ₦1,000 checkout and confirm
-- it as ₦1,000,000. intent.amount_kobo is therefore the only thing the verified
-- gateway amount is ever compared against.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.crowdfunding_contribution_paystack_intents (
  reference         text PRIMARY KEY,
  campaign_id       text NOT NULL,
  contributor_id    text NOT NULL,                  -- auth.users.id (string)
  request_json      jsonb NOT NULL,                 -- the frozen ContributeRequest (amount_kobo/idempotency_key)
  amount_kobo       bigint NOT NULL,                -- frozen quote; the cross-check baseline
  idempotency_key   text NOT NULL UNIQUE,           -- money-path idempotency (mirrors restaurant_order_paystack_intents)
  status            text NOT NULL DEFAULT 'pending', -- pending | processing | confirmed | amount_mismatch | order_failed | refunded
  contribution_id   text,                           -- set once ContributePaystackFunded succeeds
  refund_reference  text,                           -- set if the charge had to be reversed (RefundPayment)
  created_at        timestamptz NOT NULL DEFAULT now(),
  confirmed_at      timestamptz
);

CREATE INDEX IF NOT EXISTS idx_cf_contribution_paystack_intents_contributor
  ON public.crowdfunding_contribution_paystack_intents (contributor_id);

CREATE INDEX IF NOT EXISTS idx_cf_contribution_paystack_intents_campaign
  ON public.crowdfunding_contribution_paystack_intents (campaign_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'crowdfunding_contribution_paystack_intents_status_check'
  ) THEN
    ALTER TABLE public.crowdfunding_contribution_paystack_intents
      ADD CONSTRAINT crowdfunding_contribution_paystack_intents_status_check
      CHECK (status IN ('pending', 'processing', 'confirmed', 'amount_mismatch', 'order_failed', 'refunded'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'crowdfunding_contribution_paystack_intents_amount_positive'
  ) THEN
    ALTER TABLE public.crowdfunding_contribution_paystack_intents
      ADD CONSTRAINT crowdfunding_contribution_paystack_intents_amount_positive
      CHECK (amount_kobo > 0);
  END IF;
  -- A confirmed intent must name the contribution it booked, and a refunded one
  -- must name the gateway refund. Without these, an intent could claim 'confirmed'
  -- with nothing to show for it — the exact shape a reconciliation pass cannot fix.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'crowdfunding_contribution_paystack_intents_confirmed_has_id'
  ) THEN
    ALTER TABLE public.crowdfunding_contribution_paystack_intents
      ADD CONSTRAINT crowdfunding_contribution_paystack_intents_confirmed_has_id
      CHECK (status <> 'confirmed' OR contribution_id IS NOT NULL);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'crowdfunding_contribution_paystack_intents_refunded_has_ref'
  ) THEN
    ALTER TABLE public.crowdfunding_contribution_paystack_intents
      ADD CONSTRAINT crowdfunding_contribution_paystack_intents_refunded_has_ref
      CHECK (status <> 'refunded' OR refund_reference IS NOT NULL);
  END IF;
END $$;

-- RLS: backend-only (service_role bypasses); no anon/authenticated access — same
-- lockdown posture as restaurant_order_paystack_intents. An intent row carries a
-- campaign id, a payer id and an amount; none of it is public, and PostgREST would
-- otherwise expose a contributor's checkout state to anyone who guessed a key.
DO $rls$
BEGIN
  IF to_regclass('public.crowdfunding_contribution_paystack_intents') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.crowdfunding_contribution_paystack_intents ENABLE ROW LEVEL SECURITY';
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE 'REVOKE ALL ON public.crowdfunding_contribution_paystack_intents FROM anon';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE 'REVOKE ALL ON public.crowdfunding_contribution_paystack_intents FROM authenticated';
    END IF;
  END IF;
END $rls$;

COMMIT;
