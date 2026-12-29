-- ════════════════════════════════════════════════════════════════════════════
-- Brand consolidation — Spotlight display text in seeded metadata rows.
--
-- WHY THIS MIGRATION
-- The app was renamed Paymax → Spotlight in the client surfaces (mobile, web,
-- admin) and in contracts. Four tables seed *operator-visible* copy that the
-- admin UI renders straight from the database, so a code-only rename leaves
-- "Paymax" on screen in:
--   public.platform_modules.description  — the Platform-modules registry page
--   public.permissions.name / .description — the RBAC permission picker
--   public.roles.description             — the role list
--   public.fx_markup_rates.notes         — the FX markup row note
-- Those literals were introduced by 20261210000000_platform_module_registry.sql,
-- 20260621040000_invest_rbac.sql, 20260801000300_loyalty_black.sql,
-- 20260918000100_academy_fees_integration.sql, 20261204000000_fx_markup_rates.sql
-- and 20261205000001_fx_markup_rates_tier.sql. Applied migrations are append-only
-- history, so the fix lands here as a forward migration instead of an edit.
--
-- WHAT THIS DELIBERATELY DOES NOT TOUCH
--   * ledger_entries.narration. Existing journal rows keep the text they were
--     posted with ('Wallet transfer to Paymax user'). Rewriting ledger copy is a
--     data mutation on an immutable money table and is left to an explicit
--     operator decision — see docs/BRAND_NAMING.md.
--   * The COALESCE(p_narration, '…') fallbacks inside transfer_wallet_atomic /
--     grant_wallet_credit. Changing those means CREATE OR REPLACE on a money
--     path; the Go plane supplies narration explicitly, so the fallback is not
--     on the live write path.
--   * Account code paymax_revenue and every identifier/env name — see the same doc.
--
-- SAFE BY CONSTRUCTION: replace() on display columns only, guarded by LIKE, so
-- the statement is a no-op when re-run and no schema or money column is touched.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

UPDATE public.platform_modules
   SET description = replace(description, 'Paymax', 'Spotlight')
 WHERE description LIKE '%Paymax%';

UPDATE public.permissions
   SET name = replace(name, 'Paymax', 'Spotlight')
 WHERE name LIKE '%Paymax%';

UPDATE public.permissions
   SET description = replace(description, 'Paymax', 'Spotlight')
 WHERE description LIKE '%Paymax%';

UPDATE public.roles
   SET description = replace(description, 'Paymax', 'Spotlight')
 WHERE description LIKE '%Paymax%';

UPDATE public.fx_markup_rates
   SET notes = replace(notes, 'Paymax', 'Spotlight')
 WHERE notes LIKE '%Paymax%';

COMMIT;
