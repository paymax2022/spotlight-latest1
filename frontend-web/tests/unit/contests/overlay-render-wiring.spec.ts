// @vitest-environment node
/**
 * Task 6 — the overlays an operator authored have to reach the pixels.
 *
 * Task 5 made the compositor honest about the text it is handed; this file is about
 * the half kilometre upstream, which is where a row can be silently dropped: the
 * resolver has to read `template_text_overlays`, the runner has to turn
 * `field_type` into a string, and every render path has to receive the *same* list.
 * A degrade that loses the caption is a content change nobody asked for, so the last
 * group asserts the argument on four paths rather than once.
 *
 * Two mocking decisions are load-bearing:
 *
 * - `@/src/server/photo-jobs/overlay-fields` is mocked *partially*. The I/O
 *   (`readOverlayFields`) is the thing a unit test cannot hit; the resolution
 *   (`resolveOverlayConfigs`) is the thing this wiring exists to apply. Stubbing the
 *   whole module would assert that the runner called a function, not that the
 *   composite drew the contestant's name.
 * - `compositeWithBlend` is **not** mocked — `blendSubject` is, exactly as in P2's
 *   `runner-blend.test.ts`. That is what lets one assertion cover the blend's two
 *   compositor inputs and §10's in-engine fallback: mocking the orchestrator would
 *   prove the runner passed an argument to someone, and hide the place inside it
 *   where the list can still be dropped.
 *
 * `vote_count` gets its own case because the answer is counter-intuitive and the
 * reason lives in `overlay-fields.ts`: a composite is cached per template version, so
 * burning a tally into the pixels would freeze a number that is wrong the moment it
 * is written. The field type exists — the DDL documents it — and it renders the
 * author's text; the studio copy says so instead of letting them discover it in a
 * published portrait.
 *
 * The resolver's own read is tested with the resolver's other reads
 * (`tests/unit/registration/template-resolver.test.ts`), and the compositor's use of
 * the list in `text-overlay-render.spec.ts`. One seam per file, so a failure in one
 * layer does not look like a failure in another.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const deps = vi.hoisted(() => ({
  getPhotoProvider: vi.fn(),
  moderate: vi.fn(),
  extractBackground: vi.fn(),
  resolveFetchableSource: vi.fn(),
  compositeImage: vi.fn(),
  blendSubject: vi.fn(),
  storePhoto: vi.fn(),
  readAssetBytes: vi.fn(),
  readTemplateImage: vi.fn(),
  renderVariant: vi.fn(),
  getPhotoAsset: vi.fn(),
  upsertPhotoAsset: vi.fn(),
  setPhotoJobProgress: vi.fn(),
  completePhotoJob: vi.fn(),
  failPhotoJob: vi.fn(),
  cancelPhotoJob: vi.fn(),
  resolveActiveTemplateForContest: vi.fn(),
  readOverlayFields: vi.fn(),
}));

// Keyed by table, so a query that changes its filters answers with the wrong row (or
// none) rather than passing. `db.calls` is what the column-list assertions read.
const db = vi.hoisted(() => ({
  rows: {} as Record<string, unknown>,
  errors: {} as Record<string, unknown>,
  /** Set to a message and every `from()` throws, which is how an unbuildable client behaves. */
  throws: null as string | null,
  calls: [] as { table: string; select: string; eq: [string, unknown][] }[],
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    from: (table: string) => {
      // `createClient` itself throws synchronously on an empty url (`supabaseUrl is
      // required.`), and that is a throw rather than an `error` field — so the mock
      // throws from `from()` to reach the code through the same shape: an exception
      // escaping `db()` before any query is answered.
      if (db.throws) throw new Error(db.throws);
      const call = { table, select: '', eq: [] as [string, unknown][] };
      db.calls.push(call);
      const chain: any = {
        select: (columns: string) => { call.select = columns; return chain; },
        eq: (column: string, value: unknown) => { call.eq.push([column, value]); return chain; },
        maybeSingle: () =>
          Promise.resolve({ data: db.rows[table] ?? null, error: db.errors[table] ?? null }),
      };
      return chain;
    },
  })),
}));

vi.mock('@/src/lib/media/provider', () => ({ getPhotoProvider: deps.getPhotoProvider }));
vi.mock('@/src/lib/media/asset-source', () => ({ resolveFetchableSource: deps.resolveFetchableSource }));
vi.mock('@/src/lib/rendering/imageCompositor', () => ({ compositeImage: deps.compositeImage }));
vi.mock('@/src/lib/rendering/blend', () => ({ blendSubject: deps.blendSubject }));
vi.mock('@/src/server/photo-jobs/persist', () => ({ storePhoto: deps.storePhoto }));
vi.mock('@/src/server/photo-jobs/assets', () => ({ readAssetBytes: deps.readAssetBytes }));
vi.mock('@/src/lib/media/template-image', () => ({ readTemplateImage: deps.readTemplateImage }));
vi.mock('@/src/server/photo-jobs/variants', () => ({ renderVariant: deps.renderVariant }));
vi.mock('@/src/server/registration/template-resolver', () => ({
  resolveActiveTemplateForContest: deps.resolveActiveTemplateForContest,
}));
vi.mock('@/src/server/photo-jobs/job-store', () => ({
  getPhotoAsset: deps.getPhotoAsset,
  upsertPhotoAsset: deps.upsertPhotoAsset,
  setPhotoJobProgress: deps.setPhotoJobProgress,
  completePhotoJob: deps.completePhotoJob,
  failPhotoJob: deps.failPhotoJob,
  cancelPhotoJob: deps.cancelPhotoJob,
}));
// Partial on purpose: `resolveOverlayConfigs` has to be the real function, or "the
// runner passed the resolved list" is a tautology about a stub.
vi.mock('@/src/server/photo-jobs/overlay-fields', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/src/server/photo-jobs/overlay-fields')>();
  return { ...actual, readOverlayFields: deps.readOverlayFields };
});

import { resolveOverlayConfigs } from '@/src/server/photo-jobs/overlay-fields';
import { runPhotoJob } from '@/src/server/photo-jobs/runner';
import type { AssetLocation } from '@/src/server/photo-jobs/assets';
import type { TextOverlayConfig } from '@/src/lib/rendering/imageCompositor';

/**
 * The module's own `readOverlayFields`, for the group below that tests it.
 *
 * `vi.mock` is file-wide, so the partial mock that hands the runner group a stub is also
 * what the `readOverlayFields` group would otherwise get — and asserting against a
 * `vi.fn()` that returns what it was told to return is not a test. `importActual` loads
 * the real module through the same Supabase-client mock, which is the only way one file
 * can cover both the I/O and the seam built on it.
 */
const real = await vi.importActual<typeof import('@/src/server/photo-jobs/overlay-fields')>(
  '@/src/server/photo-jobs/overlay-fields',
);

/** One `template_text_overlays` row in the shape the resolver hands back. */
const row = (over: Partial<TextOverlayConfig> = {}): TextOverlayConfig => ({
  id: 'ov-1',
  label: 'Contest title',
  field_type: 'contest_title',
  content: 'Untitled',
  x: 100,
  y: 200,
  font_size: 64,
  font_weight: 'bold',
  color: '#ffd166',
  z_index: 5,
  ...over,
});

describe('resolveOverlayConfigs', () => {
  it('draws the live contest title over the authored placeholder', () => {
    const [config] = resolveOverlayConfigs([row()], { contestTitle: 'Spotlight Open Mic 2026', contestantName: null });
    expect(config.content).toBe('Spotlight Open Mic 2026');
  });

  it('never burns a vote tally into a cached composite', () => {
    // `OverlayFields` has no `voteCount` key at all, which is the durable version of
    // "the runner does not read it": a later caller cannot supply one by accident.
    const [config] = resolveOverlayConfigs([row({ field_type: 'vote_count', content: '12 votes' })], {
      contestTitle: 'Show',
      contestantName: 'Amara',
    });
    expect(config.content).toBe('12 votes');
  });

  it('changes the text and nothing else', () => {
    const [config] = resolveOverlayConfigs([row()], { contestTitle: 'Show', contestantName: null });
    expect(config).toEqual({ ...row(), content: 'Show' });
  });

  it('falls back to the authored text when the live field is blank or absent', () => {
    const [blank] = resolveOverlayConfigs([row()], { contestTitle: '   ', contestantName: null });
    expect(blank.content).toBe('Untitled');
    const [absent] = resolveOverlayConfigs([row({ field_type: 'contestant_name' })], {
      contestTitle: null,
      contestantName: null,
    });
    expect(absent.content).toBe('Untitled');
  });

  it('drops a row with nothing to draw, so a cleared custom line leaves no halo', () => {
    const configs = resolveOverlayConfigs(
      [
        row({ id: 'ov-a', field_type: 'custom', content: '' }),
        row({ id: 'ov-b', field_type: 'custom', content: 'keep' }),
      ],
      { contestTitle: null, contestantName: null },
    );
    expect(configs.map((c) => c.id)).toEqual(['ov-b']);
  });

  it('treats an unknown field type as custom instead of failing the render', () => {
    const [config] = resolveOverlayConfigs([row({ field_type: 'sponsor_logo', content: 'Brought by you' })], {
      contestTitle: 'Show',
      contestantName: null,
    });
    expect(config.content).toBe('Brought by you');
  });
});

describe('readOverlayFields', () => {
  // The real one — see the `importActual` note above. Shadowing the name keeps the
  // cases below in the same shape as the runner group's calls, so the two read alike.
  const readOverlayFields = real.readOverlayFields;

  beforeEach(() => {
    db.rows = {};
    db.errors = {};
    db.throws = null;
    db.calls = [];
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://demo-project.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  });

  it('reads the title by contest id and the contestant by registration id', async () => {
    db.rows = {
      connect_contests: { title: 'Spotlight Open Mic 2026' },
      contestants: { stage_name: 'Amara Vibe', name: 'Amara Okafor' },
    };
    const fields = await readOverlayFields({ registrationId: 'reg-1', contestId: 'contest-1' });
    expect(fields).toEqual({ contestTitle: 'Spotlight Open Mic 2026', contestantName: 'Amara Vibe' });
    const byTable = Object.fromEntries(db.calls.map((call) => [call.table, call]));
    expect(byTable.connect_contests.eq).toEqual([['id', 'contest-1']]);
    expect(byTable.contestants.eq).toEqual([['registration_id', 'reg-1']]);
    // The column list is pinned because `stage_name` and `name` are the two the
    // canonical rule needs, and a select that dropped one would silently rename
    // every caption to the legal name.
    expect(byTable.contestants.select).toContain('stage_name');
    expect(byTable.contestants.select).toContain('name');
  });

  it('prefers the stage name and falls back to the real one', async () => {
    db.rows = { connect_contests: { title: 'Show' }, contestants: { stage_name: '', name: 'Amara Okafor' } };
    const fields = await readOverlayFields({ registrationId: 'reg-1', contestId: 'contest-1' });
    expect(fields.contestantName).toBe('Amara Okafor');

    db.rows = { connect_contests: { title: 'Show' }, contestants: { stage_name: null, name: null } };
    const silent = await readOverlayFields({ registrationId: 'reg-1', contestId: 'contest-1' });
    expect(silent.contestantName).toBeNull();
  });

  it('answers nulls rather than throwing when either read fails', async () => {
    // Same contract as the foreground-slot read: a name that will not load costs a
    // caption, and the authored placeholder still draws. Failing a paid render over
    // it would be the runner reporting "no template" for a missing string.
    db.errors = { connect_contests: { message: 'boom' }, contestants: { message: 'boom' } };
    const fields = await readOverlayFields({ registrationId: 'reg-1', contestId: 'contest-1' });
    expect(fields).toEqual({ contestTitle: null, contestantName: null });
  });

  it('answers nulls when the client throws instead of answering an error', async () => {
    // Found by Task 6's mutation pass, not written from the spec: `overlay-fields.ts`
    // memoizes its client the way `job-store.ts` does, and `createClient` *throws* on an
    // empty `NEXT_PUBLIC_SUPABASE_URL` rather than returning an `error` field. Nothing
    // above this call catches — `runner.ts` wraps only the composite, and worker.ts:57
    // counts a throw as "a defect in the runner", lets the lock expire and requeues the
    // row for all six attempts. So a caption worth one string lookup would cost the
    // whole job its queue budget, over a fault the degrade already absorbs elsewhere.
    db.throws = 'supabaseUrl is required.';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await readOverlayFields({ registrationId: 'reg-1', contestId: 'contest-1' }))
      .toEqual({ contestTitle: null, contestantName: null });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
      expect.stringContaining('contest title'),
      expect.stringContaining('contestant name'),
    ]);
    db.throws = null;
  });

  it('issues no query for an id the job does not carry', async () => {
    const fields = await readOverlayFields({ registrationId: null, contestId: null });
    expect(fields).toEqual({ contestTitle: null, contestantName: null });
    expect(db.calls).toEqual([]);
  });
});

describe('the runner passes the same text to every render path', () => {
  const job = {
    id: 'job-1',
    run_key: 'photo:asset-o:tpl-1:abc',
    registration_id: 'reg-1',
    contest_id: 'contest-1',
    template_id: 'tpl-1',
    source_asset_id: 'asset-original',
    status: 'queued',
    progress: 0,
    attempt: 1,
    max_attempts: 6,
    last_error: null,
    render_params: {},
    result_asset_id: null,
  };

  const ORIGINAL = {
    id: 'asset-original',
    kind: 'original',
    storage_key: 'registration/u-1/photo.jpg',
    provider_url: null,
    content_type: 'image/jpeg',
    width: 682,
    height: 1080,
    bytes: 123456,
    render_params: {},
  };

  const RESOLVED = [row({ content: 'Spotlight Open Mic 2026' })];

  function template(overrides: Record<string, unknown> = {}) {
    return {
      templateId: 'tpl-1',
      templateVersion: 4,
      templateUrl: 'https://demo-project.supabase.co/storage/v1/object/public/contest-templates/templates/c.png',
      templateWidth: 1080,
      templateHeight: 1350,
      photoMode: 'auto',
      blendPreset: 'off',
      blendSettings: null,
      foregroundSlots: [],
      slot: {
        id: 'slot-1', slot_name: 'Main', slot_type: 'contestant', slot_order: 0,
        x: 10, y: 20, width: 300, height: 400, rotation: 0, z_index: 1, scale: 1,
        crop_mode: 'cover', border_radius: 0, opacity: 1,
      },
      textOverlays: [row()],
      ...overrides,
    };
  }

  /** A §4-shaped blend output; `engine.test.ts` owns the numbers. */
  const blended = (placement: unknown = {
    source: { x: 0, y: 0, width: 100, height: 100 },
    target: { left: 10, top: 20, width: 300, height: 400 },
    faceOnCanvas: { x: 120, y: 60, width: 60, height: 80 },
    anchor: 'bottom', mode: 'background', scale: 3,
  }) => ({
    subjectPng: Buffer.from('blended-png'),
    placement,
    underlays: [{ buffer: Buffer.from('drop'), left: -14, top: -4 }],
    faceSafe: { face: { x: 120, y: 60, width: 60, height: 80 }, strength: 0.92 },
    jpegQuality: 90,
    decisions: { applied: true, preset: 'natural' },
  });

  const overlaysOf = (index = 0) => deps.compositeImage.mock.calls[index]?.[0]?.textOverlays;

  beforeEach(() => {
    vi.resetAllMocks();
    db.rows = {};
    db.errors = {};
    db.throws = null;
    db.calls = [];
    deps.getPhotoProvider.mockReturnValue({
      name: 'cloudinary',
      configured: true,
      missing: [],
      extractBackground: deps.extractBackground,
      moderate: deps.moderate,
    });
    deps.moderate.mockResolvedValue({ approved: true });
    deps.extractBackground.mockResolvedValue({ ok: true, resultUrl: 'https://cut.test/x.png' });
    deps.resolveFetchableSource.mockResolvedValue({
      ok: true, url: 'https://signed.test/photo.jpg', objectKey: ORIGINAL.storage_key, ttlSeconds: 600,
    });
    deps.getPhotoAsset.mockResolvedValue(ORIGINAL);
    deps.readAssetBytes.mockImplementation(async ({ storage_key, provider_url }: AssetLocation) => {
      if (storage_key === ORIGINAL.storage_key) return Buffer.from('original-bytes');
      if (provider_url === 'https://cut.test/x.png') return Buffer.from('cutout-png-bytes');
      return null;
    });
    deps.readTemplateImage.mockResolvedValue({ ok: true, bytes: Buffer.from('template-png-bytes') });
    deps.resolveActiveTemplateForContest.mockResolvedValue(template());
    deps.compositeImage.mockResolvedValue({
      buffer: Buffer.from('final'), mimeType: 'image/png', width: 1080, height: 1350,
    });
    deps.blendSubject.mockResolvedValue(blended());
    deps.storePhoto.mockResolvedValue('contestants/composited/uuid.png');
    deps.upsertPhotoAsset.mockResolvedValue('asset-new');
    deps.completePhotoJob.mockResolvedValue(true);
    deps.failPhotoJob.mockResolvedValue('failed');
    deps.renderVariant.mockResolvedValue({
      buffer: Buffer.from('variant'), mimeType: 'image/png', width: 320, height: 400,
    });
    deps.readOverlayFields.mockResolvedValue({
      contestTitle: 'Spotlight Open Mic 2026',
      contestantName: 'Amara Vibe',
    });
  });

  it('asks once for the fields the job carries', async () => {
    expect(await runPhotoJob(job as never)).toBe('ready');
    expect(deps.readOverlayFields).toHaveBeenCalledTimes(1);
    expect(deps.readOverlayFields).toHaveBeenCalledWith({ registrationId: 'reg-1', contestId: 'contest-1' });
  });

  it('draws the resolved title on the baseline paste', async () => {
    expect(await runPhotoJob(job as never)).toBe('ready');
    expect(overlaysOf(0)).toEqual(RESOLVED);
  });

  it('draws it on the blended render too, not just the paste', async () => {
    deps.resolveActiveTemplateForContest.mockResolvedValue(template({ blendPreset: 'natural' }));
    expect(await runPhotoJob(job as never)).toBe('ready');
    expect(deps.blendSubject).toHaveBeenCalledTimes(1);
    const input = deps.compositeImage.mock.calls[0][0];
    // The blend ran (placement bytes present) *and* the text travelled with it.
    expect(input.slots[0].photo_bytes).toEqual(Buffer.from('blended-png'));
    expect(input.textOverlays).toEqual(RESOLVED);
  });

  it('draws it on the engine-declined input, where there is no placement', async () => {
    deps.resolveActiveTemplateForContest.mockResolvedValue(template({ blendPreset: 'natural' }));
    deps.blendSubject.mockResolvedValue(blended(null));
    expect(await runPhotoJob(job as never)).toBe('ready');
    const input = deps.compositeImage.mock.calls[0][0];
    expect(input).not.toHaveProperty('underlays');
    expect(input.textOverlays).toEqual(RESOLVED);
  });

  it('keeps the caption when the engine throws and §10\'s fallback renders', async () => {
    deps.resolveActiveTemplateForContest.mockResolvedValue(template({ blendPreset: 'natural' }));
    deps.blendSubject.mockRejectedValue(new Error('median exploded'));
    expect(await runPhotoJob(job as never)).toBe('ready');
    expect(deps.compositeImage).toHaveBeenCalledTimes(1);
    const input = deps.compositeImage.mock.calls[0][0];
    // The fallback is the URL-shaped paste, so this is the one case where the
    // caption has to survive a render built from a different set of keys.
    expect(input.templateUrl).toBeTruthy();
    expect(input.textOverlays).toEqual(RESOLVED);
  });

  it('draws it on the read-degrade too, where the blend never ran at all', async () => {
    // §8.2's fourth path. `chooseRender` answers with the paste when the frame or the
    // cutout bytes will not load, so the job renders unblended *and* the record carries
    // the reason. Reached by a different branch than the `off` baseline above, which is
    // why it is its own case: a caption lost only here would read as an authoring
    // mistake in the decisions, when the fault is an IO hiccup on a template that does
    // have text authored.
    deps.resolveActiveTemplateForContest.mockResolvedValue(template({ blendPreset: 'natural' }));
    deps.readTemplateImage.mockResolvedValue({ ok: false, reason: 'not-found' });
    expect(await runPhotoJob(job as never)).toBe('ready');
    expect(deps.blendSubject).not.toHaveBeenCalled();
    const input = deps.compositeImage.mock.calls[0][0];
    expect(input.templateUrl).toBeTruthy();          // the URL-shaped paste, not the blend
    expect(input.textOverlays).toEqual(RESOLVED);
  });

  it('renders the authored placeholder when the field read comes back empty', async () => {
    deps.readOverlayFields.mockResolvedValue({ contestTitle: null, contestantName: null });
    expect(await runPhotoJob(job as never)).toBe('ready');
    expect(overlaysOf(0)).toEqual([row({ content: 'Untitled' })]);
  });

  it('hands the compositor an empty list for a template with no overlays', async () => {
    deps.resolveActiveTemplateForContest.mockResolvedValue(template({ textOverlays: [] }));
    expect(await runPhotoJob(job as never)).toBe('ready');
    expect(overlaysOf(0)).toEqual([]);
    // No rows means no reason to pay for the two name/title reads either — the
    // alternative is two queries per job that provably cannot change a pixel.
    expect(deps.readOverlayFields).not.toHaveBeenCalled();
  });

  it('resolves the contestant name from the fields, not from the row', async () => {
    deps.resolveActiveTemplateForContest.mockResolvedValue(
      template({ textOverlays: [row({ id: 'ov-n', field_type: 'contestant_name', content: 'Name' })] }),
    );
    expect(await runPhotoJob(job as never)).toBe('ready');
    expect(overlaysOf(0)).toEqual([row({ id: 'ov-n', field_type: 'contestant_name', content: 'Amara Vibe' })]);
  });

  it('drops a cleared custom row and draws the rest', async () => {
    deps.resolveActiveTemplateForContest.mockResolvedValue(
      template({
        textOverlays: [
          row({ id: 'ov-a', field_type: 'custom', content: '   ' }),
          row({ id: 'ov-b', field_type: 'custom', content: 'keep' }),
        ],
      }),
    );
    expect(await runPhotoJob(job as never)).toBe('ready');
    expect(overlaysOf(0).map((c: TextOverlayConfig) => c.id)).toEqual(['ov-b']);
  });
});
