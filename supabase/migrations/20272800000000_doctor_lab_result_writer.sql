-- 20272800000000_doctor_lab_result_writer.sql
-- LAB-007: the doctor-console lab rails (GET /lab-orders/:id/result, the result
-- inbox, review, rich/share/comparison) and the mobile consumers
-- (getLabResult, markLabResultReviewed, the new_lab_result alert) all existed,
-- but NOTHING ever inserted into doctor_lab_results / doctor_pet_lab_results —
-- verified repo-wide (zero INSERTs, and orders could never leave the
-- CHECK-allowed 'ordered' state toward 'resulted'). This adds the intake-key
-- column the new writer rail needs for ON CONFLICT replay, mirroring the
-- sibling convention already on doctor_lab_orders, doctor_pet_lab_orders and
-- doctor_lab_interpretations (idempotency_key text UNIQUE).
--
-- Additive only: existing rows keep NULL; a Postgres unique index allows
-- multiple NULLs, so pre-existing rows never collide.
ALTER TABLE public.doctor_lab_results     ADD COLUMN IF NOT EXISTS idempotency_key text;
ALTER TABLE public.doctor_pet_lab_results ADD COLUMN IF NOT EXISTS idempotency_key text;

CREATE UNIQUE INDEX IF NOT EXISTS ux_doctor_lab_results_idem
    ON public.doctor_lab_results (idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS ux_doctor_pet_lab_results_idem
    ON public.doctor_pet_lab_results (idempotency_key);
