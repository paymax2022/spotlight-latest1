-- Telemedicine doctor onboarding: consult_fee_kobo becomes OPTIONAL (E2E-HLT-007).
-- Relax-only — no DROP TABLE, no RENAME, no type narrowing, no data rewrite.
--
-- doctors.consult_fee_kobo came from the 2026-06-16 legacy schema as
--   BIGINT NOT NULL CHECK (consult_fee_kobo >= 100)   -- with NO DEFAULT
-- because the only writer at the time (V1 RegisterDoctor) carried a
-- `required,min=100` fee in its request body. The V2 register rail
-- (POST /v1/telemedicine/doctor/register — the health-premium onboarding flow)
-- never sends a fee; pricing moved to consult packages (ADR-044). Its INSERT
-- omitted the column, so EVERY V2 registration died with SQLSTATE 23502 and
-- the handler surfaced a bare 500: doctor onboarding was dead-on-arrival in
-- every environment (proved 2026-12-17 against an origin/main binary on a
-- fully migrated local stack).
--
-- 0 now means "unpriced". That cannot create a below-floor PAID booking:
-- BookAppointment already refuses fee<=0 fail-closed with
-- "doctor's consultation fee is not bookable" until a fee or a consult
-- package is published, and the >= 100 kobo sanity floor stays enforced at
-- the API layer (binding omitempty,min=100) where money is accepted.
-- This mirrors how 20261208000000 gave the appointment money columns
-- NOT NULL DEFAULT 0 semantics.

ALTER TABLE public.doctors
    ALTER COLUMN consult_fee_kobo SET DEFAULT 0;

ALTER TABLE public.doctors
    DROP CONSTRAINT IF EXISTS doctors_consult_fee_kobo_check;

ALTER TABLE public.doctors
    ADD CONSTRAINT doctors_consult_fee_kobo_check CHECK (consult_fee_kobo >= 0);
