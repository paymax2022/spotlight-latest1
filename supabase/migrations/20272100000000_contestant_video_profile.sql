-- Contestant video profile, visible to voters.
--
-- The entry form's "Public voting profile" group collected a photo but never a
-- video, so the vote page's player (frontend-web/app/vote/[contestSlug]/
-- [contestantSlug]/page.tsx, wired since day one) had nothing to load and the
-- data layer answered `videoUrl: null` unconditionally. Additive only.
--
-- A new column rather than reuse of `media_url`: that one is documented and
-- contracted as the EXTERNAL performance-sample link (YouTube / Instagram /
-- TikTok) the applicant pastes, and the roster already serves it with that
-- meaning. `video_url` is the file the applicant uploaded, which is resolved at
-- read time exactly like `photo_url` (see backend/internal/connect/voting/
-- contestant_photo.go — the bytes live wherever THIS deployment's web app put
-- them, R2 or its own disk, so only the web reader can hand out a loadable
-- address).
--
-- Not yet in the registry (migrations are appended, not edited), so
-- `contestants` gains the column here and the promotion function — whose live
-- definition is 20272000000000_locality_villages.sql — is re-declared below
-- with this one addition.

ALTER TABLE public.contestants
  ADD COLUMN IF NOT EXISTS video_url TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN public.contestants.video_url IS
  'Contestant-uploaded video profile shown to voters. Holds what the '
  'registration upload route returned (a JSON blob, its private previewUrl, '
  'a bare R2/local key, or a pasted external URL) — never render-ready on '
  'its own; readers resolve it through /api/v1/contestants/<id>/video. '
  'Empty when the applicant skipped the optional upload.';

CREATE OR REPLACE FUNCTION public.promote_registration_to_contestant(p_registration_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_reg                public.registrations%ROWTYPE;
  v_connect_contest_id UUID;
  v_contest_id         UUID;
  v_name               TEXT;
  v_stage_name         TEXT;
  v_category           TEXT;
  v_state              TEXT;
  v_lga                TEXT;
  v_village            TEXT;
  v_bio                TEXT;
  v_photo              TEXT;
  v_video              TEXT;
  v_media              TEXT;
  v_contestant         UUID;
BEGIN
  SELECT * INTO v_reg FROM public.registrations WHERE id = p_registration_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'registration % not found', p_registration_id
      USING ERRCODE = 'no_data_found';
  END IF;

  SELECT id INTO v_connect_contest_id
  FROM public.connect_contests
  WHERE slug = v_reg.contest_slug;

  -- The roster filters contestants.contest_id against public.contests. The
  -- twin row shares the connect id, so prefer it; fall back to a direct slug
  -- match for the edge case where only the legacy twin exists. When the
  -- legacy twin is missing entirely, contest_id stays NULL rather than
  -- violating the FK — same as before that fix, never a promotion failure.
  SELECT COALESCE(
    (SELECT c.id FROM public.contests c WHERE c.id = v_connect_contest_id),
    (SELECT c.id FROM public.contests c WHERE c.slug = v_reg.contest_slug)
  ) INTO v_contest_id;

  v_name := TRIM(COALESCE(v_reg.form_data->>'personal.firstName', '') || ' ' ||
                 COALESCE(v_reg.form_data->>'personal.lastName', ''));
  v_stage_name := COALESCE(v_reg.form_data->>'personal.stageName', '');

  -- Fall back to the stage name, then the reference, so a contestant is never
  -- nameless on the voting card.
  IF v_name = '' THEN
    v_name := COALESCE(NULLIF(v_stage_name, ''), v_reg.reference);
  END IF;

  -- talent.primarySkill is a multi-select (JSON array); take its first entry.
  v_category := COALESCE(
    NULLIF(v_reg.form_data->>'category.performanceType', ''),
    CASE
      WHEN jsonb_typeof(v_reg.form_data->'talent.primarySkill') = 'array'
        THEN v_reg.form_data->'talent.primarySkill'->>0
      ELSE v_reg.form_data->>'talent.primarySkill'
    END,
    '');

  -- Residence still wins, because that is what audition-city matching has
  -- always keyed off. State of origin is added as the LAST fallback: the
  -- locality cascade hangs off origin, so a contestant who only answered origin
  -- would otherwise show an empty state on a locality-filtered roster.
  v_state := COALESCE(NULLIF(v_reg.form_data->>'personal.stateOfResidence', ''),
                      NULLIF(v_reg.form_data->>'account.state', ''),
                      NULLIF(v_reg.form_data->>'personal.stateOfOrigin', ''), '');

  -- The origin cascade. Deliberately NOT derived from residence: the two
  -- questions are independent, and a local contest is about where the
  -- contestant comes from.
  v_lga     := COALESCE(v_reg.form_data->>'personal.localGovernment', '');
  v_village := COALESCE(v_reg.form_data->>'personal.village', '');

  v_bio   := COALESCE(NULLIF(v_reg.form_data->>'personal.bio', ''),
                      v_reg.form_data->>'talent.careerGoal', '');
  v_photo := COALESCE(v_reg.form_data->>'media.profilePhoto', '');
  -- The optional video-profile upload. The wizard stores the upload response
  -- under this key the same way it stores the photo under media.profilePhoto.
  -- A reality-show application's audition video is the same kind of file — that
  -- hand-written wizard has always collected media.introVideo and nothing ever
  -- read it — so it carries across when no profile video was uploaded. Two
  -- surfaces that showed no video at all start showing one real upload; no
  -- invented content.
  v_video := COALESCE(
    NULLIF(v_reg.form_data->>'publicProfile.profileVideo', ''),
    v_reg.form_data->>'media.introVideo', '');
  v_media := COALESCE(v_reg.form_data->>'category.sampleLink', '');

  INSERT INTO public.contestants (
    registration_id, contest_id, connect_contest_id, user_id,
    name, stage_name, category, state, lga, village, bio, photo_url, video_url, media_url,
    status, is_active
  ) VALUES (
    p_registration_id, v_contest_id, v_connect_contest_id, v_reg.user_id,
    v_name, v_stage_name, v_category, v_state, v_lga, v_village, v_bio, v_photo, v_video, v_media,
    'approved', TRUE
  )
  ON CONFLICT (registration_id) WHERE registration_id IS NOT NULL
  DO UPDATE SET
    contest_id         = COALESCE(EXCLUDED.contest_id, public.contestants.contest_id),
    connect_contest_id = COALESCE(EXCLUDED.connect_contest_id, public.contestants.connect_contest_id),
    name       = EXCLUDED.name,
    stage_name = EXCLUDED.stage_name,
    category   = EXCLUDED.category,
    state      = EXCLUDED.state,
    -- A re-promotion with no locality answer must not erase one an admin
    -- already curated or an earlier application supplied.
    lga        = COALESCE(NULLIF(EXCLUDED.lga, ''), public.contestants.lga),
    village    = COALESCE(NULLIF(EXCLUDED.village, ''), public.contestants.village),
    bio        = EXCLUDED.bio,
    photo_url  = EXCLUDED.photo_url,
    -- Same keep-what-exists rule as the locality columns: the video is
    -- optional, so an application that skipped it must not delete a video an
    -- admin curated or an earlier submission supplied.
    video_url  = COALESCE(NULLIF(EXCLUDED.video_url, ''), public.contestants.video_url),
    media_url  = EXCLUDED.media_url,
    status     = 'approved',
    is_active  = TRUE,
    updated_at = NOW()
  RETURNING id INTO v_contestant;

  RETURN v_contestant;
END;
$function$;
