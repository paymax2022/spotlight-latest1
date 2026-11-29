-- Template text overlays: constrain what the studio is allowed to store.
--
-- The table arrived in 20260405700000_contest_image_templates.sql:135-149 with no CHECK on
-- any column and a comment as its only domain (`-- 'contest_title' | 'contestant_name' |
-- 'vote_count' | 'custom'` on line 139). No merged code has written to it since: the only
-- writers in the tree are this release's `src/server/template-studio/overlays.ts`, P3's
-- duplicate function, and test fixtures, and the local database reports 0 rows in it. The
-- staging and production row counts were not probed for this file, which is a second reason
-- the rules below are NOT VALID rather than merely wide — an unexpected legacy row cannot fail
-- the migrate leg. The duplicate function
-- (20272300000000_contest_template_studio.sql:100-107) copies label, field_type, content,
-- x, y, font_size, font_weight, color and z_index verbatim and reports `overlay_count`, so
-- a copied row now has to satisfy them too — which is the point: a copy used to be able to
-- launder a bad value into a new template version.
--
-- NOT VALID follows the convention this repo already uses for a constraint added to a table
-- it cannot scan (20270119000000_mkt_listing_category_market_fk.sql:45-62): every INSERT and
-- UPDATE is checked from the moment the constraint exists, and pre-existing rows are left
-- alone. Where that line falls was measured on a scratch replay rather than assumed, and it
-- is narrower than it first looks. A hand-written `color = '#FFF'` row that predates this
-- migration does still read, and this file does still apply over it. It cannot be *updated*
-- (the UPDATE is checked) and it cannot be *duplicated*: the overlay copy inside
-- `duplicate_contest_template` is a fresh INSERT, so the call fails with 23514 naming this
-- constraint — and rolls the whole duplicate back, leaving no orphan draft, which is what a
-- single-function transaction is for. So NOT VALID protects the migration from legacy data;
-- it does not protect every later write from it. That is the real reason the ranges below are
-- wider than the editor's: nothing the application has written can trip them, so the only
-- rows that could are ones nobody authored in the studio.
--
-- Promoting the set to validated is a later additive migration, exactly as
-- 20270124000000_mkt_listing_category_market_validate.sql did for that foreign key, and it
-- should only be run once `template_text_overlays` writes have proved the shape holds.
--
-- Each ADD is wrapped in `IF NOT EXISTS` for the same reason the FK precedent is: `db push`
-- can re-apply a migration file, and a bare ADD CONSTRAINT would then fail the whole push on
-- a constraint that already exists.
--
-- The ranges are wider than the editor's on purpose. `validateOverlays` caps content at
-- OVERLAY_LIMITS.contentMaxChars = 120 characters, font_size at 8–240, and label at 60; the
-- database allows 500, 1–1000 and 1–120. That containment is not left to this comment:
-- `frontend-web/tests/unit/contests/overlay-migration.spec.ts` imports `OVERLAY_LIMITS` and
-- goes red if a later task tightens a CHECK past the writer it is supposed to sit behind.
-- A CHECK tighter than the writer is a CHECK that
-- turns a legacy row, or a value a future editor version intends to allow, into a hard
-- database error inside `duplicate_contest_template`, where the operator did nothing wrong
-- and cannot see the offending value. What the database refuses here is only what has no
-- possible meaning to the renderer: an unknown `field_type` (the resolver would draw it as
-- custom and the studio would label it wrongly), a `font_weight` outside the two-value union
-- the compositor's type declares, a `color` that is not a 6-digit hex (which
-- `imageCompositor.ts` already refuses to interpolate, so storing it only hides the fault
-- from the author), and a `font_size` the SVG cannot draw.
--
-- `label between 1 and 120` is the one bound the editor also enforces (`overlay_label_blank`
-- and `overlay_label_too_long`). That agreement is deliberate: an empty label is the string a
-- layer list shows an operator when their caption is misbehaving, so a row that cannot be
-- named in the studio should not be storable at all.
--
-- Applied to no environment by this change. `ops-db-push` remains the owner's call.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.template_text_overlays'::regclass
       AND conname  = 'template_text_overlays_field_type_check'
  ) THEN
    ALTER TABLE public.template_text_overlays
      ADD CONSTRAINT template_text_overlays_field_type_check
      CHECK (field_type IN ('contest_title', 'contestant_name', 'vote_count', 'custom'))
      NOT VALID;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.template_text_overlays'::regclass
       AND conname  = 'template_text_overlays_font_weight_check'
  ) THEN
    ALTER TABLE public.template_text_overlays
      ADD CONSTRAINT template_text_overlays_font_weight_check
      CHECK (font_weight IN ('normal', 'bold'))
      NOT VALID;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.template_text_overlays'::regclass
       AND conname  = 'template_text_overlays_color_check'
  ) THEN
    ALTER TABLE public.template_text_overlays
      ADD CONSTRAINT template_text_overlays_color_check
      CHECK (color ~ '^#[0-9a-fA-F]{6}$')
      NOT VALID;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.template_text_overlays'::regclass
       AND conname  = 'template_text_overlays_font_size_check'
  ) THEN
    ALTER TABLE public.template_text_overlays
      ADD CONSTRAINT template_text_overlays_font_size_check
      CHECK (font_size BETWEEN 1 AND 1000)
      NOT VALID;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.template_text_overlays'::regclass
       AND conname  = 'template_text_overlays_content_length_check'
  ) THEN
    ALTER TABLE public.template_text_overlays
      ADD CONSTRAINT template_text_overlays_content_length_check
      CHECK (char_length(content) <= 500)
      NOT VALID;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.template_text_overlays'::regclass
       AND conname  = 'template_text_overlays_label_length_check'
  ) THEN
    ALTER TABLE public.template_text_overlays
      ADD CONSTRAINT template_text_overlays_label_length_check
      CHECK (char_length(label) BETWEEN 1 AND 120)
      NOT VALID;
  END IF;
END $$;

COMMENT ON CONSTRAINT template_text_overlays_field_type_check ON public.template_text_overlays IS
  'The four field types the renderer knows. NOT VALID: pre-existing rows are unchecked; every '
  'new INSERT and UPDATE is. A hand-written value outside this set would be resolved as custom '
  'by the renderer and labelled wrongly by the studio, so it is refused at the column.';

COMMENT ON CONSTRAINT template_text_overlays_font_weight_check ON public.template_text_overlays IS
  'normal | bold, the two-value union the compositor declares. Anything else arrives from a SQL '
  'console (a numeric CSS weight is a reasonable thing to type) and becomes bold in the render '
  'and invisible in the editor. NOT VALID, additive-only.';

COMMENT ON CONSTRAINT template_text_overlays_color_check ON public.template_text_overlays IS
  'Six-digit hex, with or without case. imageCompositor refuses to interpolate a fill it does '
  'not trust, so a wider column would store rows that silently render as the default white. '
  'NOT VALID: rows written before this constraint stay readable.';

COMMENT ON CONSTRAINT template_text_overlays_font_size_check ON public.template_text_overlays IS
  '1–1000 px: wider than the editor''s 8–240 so the database is not a second copy of an art '
  'decision, and narrow enough that a zero or negative size cannot reach an SVG attribute.';

COMMENT ON CONSTRAINT template_text_overlays_content_length_check ON public.template_text_overlays IS
  '500 characters, wider than the editor''s 120. Empty content is legal and means "draw the '
  'resolved field, or nothing" — the column default is empty, and resolveOverlayConfigs drops '
  'a row whose resolved text is blank.';

COMMENT ON CONSTRAINT template_text_overlays_label_length_check ON public.template_text_overlays IS
  '1–120 characters. The label is what the studio layer list and a refused-colour warning name '
  'the row by, so unlike the other bounds this one agrees with the editor rather than exceeding '
  'it. NOT VALID.';
