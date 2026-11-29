// @vitest-environment node
/**
 * B2 Task 8 — the preview must draw the captions of the template it is answering about.
 *
 * Until this file, `buildPreview` hard-coded `textOverlays: []`. The reason was honest
 * (it read only `contest_templates` and the slot JSON, so it had no overlay rows to
 * draw) and the consequence was not: the one surface built for looking at an authored
 * template showed the frame without its text, which is exactly the disagreement a
 * preview exists to prevent. So `PreviewInput` gains `overlayRows`, required rather
 * than optional, for the same reason Task 5 made `textOverlays` required on the
 * composite: an empty list is a claim about the template, and only the caller can make
 * it.
 *
 * Three layers, and the split is deliberate:
 *
 * - `selectPreviewOverlays` is the pure mapper, tested against the resolver's own
 *   `toOverlayConfig` so a new overlay column cannot be forgotten in the preview while
 *   the runner keeps it.
 * - `buildPreview`'s cases are measured **in pixels**, not in call arguments. "The
 *   overlay list reached the compositor" is only worth asserting if the compositor drew
 *   it; a test that reads back the argument would pass on a buildPreview that quietly
 *   drops the rows before the call. The light match is switched off for these cases
 *   (`blendPreset: 'off'`) so the answer is PNG and "no ink" is a fact about a flat
 *   midnight field rather than a question about JPEG noise near a feathered edge.
 * - the route's cases are about **provenance**: which rows get to the renderer, and
 *   when. `overlaysJson` *replaces* the stored set (the `slotsJson` rule), an absent
 *   field means "preview what is stored" and `'[]'` means "preview none" — three
 *   different answers that a single `if (draft)` would collapse into one.
 *
 * The family-agnostic ink idiom — count pixels that deviate from a flat field inside a
 * generous box — is `text-overlay-render.spec.ts`'s, for the reason stated there: this
 * machine, the runner and the shipped image do not resolve the same face, so the tests
 * measure *that* ink landed and *how much*, never which glyph shapes came out.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';

vi.mock('@/src/server/admin/auth', () => ({ assertAdminPermission: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: vi.fn() }));
vi.mock('@/src/lib/media/template-image', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/src/lib/media/template-image')>();
  return { ...actual, readTemplateImage: vi.fn() };
});

import {
  buildPreview,
  selectPreviewOverlays,
  type PreviewSuccess,
  type PreviewTemplateRow,
} from '@/src/server/template-studio/preview';
import { draftOverlayRows } from '@/src/server/template-studio/overlays';
import { readTemplateImage } from '@/src/lib/media/template-image';
import { assertAdminPermission } from '@/src/server/admin/auth';
import { createAdminClient } from '@/lib/supabase/server';
import { POST } from '@/app/api/admin/voting/contest-templates/[templateId]/preview/route';
import { makeSupabase } from '../voting/_contest-template-fake';

const TEMPLATE_UUID = 'aaaaaaaa-1111-4111-8111-111111111111';
const ctx = { params: Promise.resolve({ templateId: TEMPLATE_UUID }) };
const TRUSTED_ORIGIN = 'http://127.0.0.1:54321';
const FRAME_URL = `${TRUSTED_ORIGIN}/storage/v1/object/public/contest-templates/templates/tpl-1/frame.png`;

const CANVAS = { width: 900, height: 600 };
/** The frame is a flat field of this colour, so anything else in it is ink. */
const MIDNIGHT = [32, 40, 80];
/** Further than this from the field is ink; the AA halo is well inside. */
const INK_THRESHOLD = 24;

/** The two halves of the band *below* the contestant window, where captions go. */
const LEFT = { x0: 0, x1: 450, y0: 430, y1: 600 };
const RIGHT = { x0: 450, x1: 900, y0: 430, y1: 600 };

function frameRow(over: Partial<PreviewTemplateRow> = {}): PreviewTemplateRow {
  return {
    id: 'tpl-1',
    template_url: FRAME_URL,
    width: CANVAS.width,
    height: CANVAS.height,
    photo_mode: 'auto',
    blend_preset: 'natural',
    blend_settings: {},
    ...over,
  };
}

/** A `template_slots` row: the window sits in the upper half, clear of both bands. */
function slotRow(over: Record<string, unknown> = {}) {
  return {
    id: 'slot-1', slot_name: 'Contestant', slot_type: 'contestant', slot_order: 1,
    x: 60, y: 40, width: 220, height: 300, rotation: 0, z_index: 1, scale: 1,
    crop_mode: 'cover', border_radius: 0, opacity: 1, image_url: null,
    anchor: 'auto', bleed: false, face_protect: true, ...over,
  };
}

/** A `template_text_overlays` row, as the table returns it (snake_case, defaults included). */
function overlayRow(over: Record<string, unknown> = {}) {
  return {
    id: 'ov-1', label: 'Title', field_type: 'custom', content: 'MM',
    x: 40, y: 520, font_size: 64, font_weight: 'bold', color: '#ffd166', z_index: 1,
    ...over,
  };
}

/** The Save payload's own shape — camelCase, all nine required fields stated. */
function camelOverlay(over: Record<string, unknown> = {}) {
  return {
    label: 'Draft', fieldType: 'custom', content: 'MM',
    x: 520, y: 520, fontSize: 64, fontWeight: 'bold', color: '#FFD166', zIndex: 2,
    ...over,
  };
}

let framePng: Buffer;
let cutoutPng: Buffer;

beforeAll(async () => {
  framePng = await sharp({
    create: { width: CANVAS.width, height: CANVAS.height, channels: 4, background: { r: MIDNIGHT[0], g: MIDNIGHT[1], b: MIDNIGHT[2], alpha: 255 } },
  }).png().toBuffer();

  cutoutPng = await sharp({
    create: { width: 220, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([
      { input: await sharp({ create: { width: 160, height: 240, channels: 4, background: { r: 198, g: 141, b: 109, alpha: 1 } } }).png().toBuffer(), top: 30, left: 30 },
    ])
    .png()
    .toBuffer();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', TRUSTED_ORIGIN);
  vi.mocked(assertAdminPermission).mockResolvedValue({ actorId: 'admin-1', role: 'super_admin' } as any);
  vi.mocked(readTemplateImage).mockResolvedValue({ ok: true, bytes: framePng });
});

/** Counts pixels inside `box` that are not the flat field — i.e. how much text drew there. */
async function inkIn(png: Buffer, box: { x0: number; x1: number; y0: number; y1: number }): Promise<number> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let n = 0;
  for (let y = box.y0; y < Math.min(box.y1, info.height); y++) {
    for (let x = box.x0; x < Math.min(box.x1, info.width); x++) {
      const i = (y * info.width + x) * info.channels;
      const dev = Math.max(
        Math.abs(data[i] - MIDNIGHT[0]),
        Math.abs(data[i + 1] - MIDNIGHT[1]),
        Math.abs(data[i + 2] - MIDNIGHT[2]),
      );
      if (dev > INK_THRESHOLD) n += 1;
    }
  }
  return n;
}

/** Unwraps a success so an assertion failure reads as "the render was refused: <code>". */
async function pixels(result: Awaited<ReturnType<typeof buildPreview>>): Promise<Buffer> {
  if (!result.ok) throw new Error(`preview refused with ${result.code}: ${result.error}`);
  return (result as PreviewSuccess).buffer;
}

const baseInput = (over: Record<string, unknown> = {}) => ({
  template: frameRow(),
  slotRows: [slotRow()],
  overlayRows: [] as Record<string, unknown>[],
  sampleBytes: cutoutPng,
  // Off, not absent: the ink census below compares a flat field against itself, and a
  // lossy encode would make "zero ink" a threshold question.
  overrides: { blendPreset: 'off' as const },
  ...over,
});

function formWith(parts: Record<string, string> = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(parts)) form.set(k, v);
  form.set('sample', new File([new Uint8Array(cutoutPng)], 's.png', { type: 'image/png' }));
  return form;
}

async function post(parts: Record<string, string> = {}) {
  return POST(new Request('https://x/api', { method: 'POST', body: formWith(parts) }) as never, ctx);
}

/** Mounts the fake and returns its call recorder, so each case states its own database. */
function mount(existingOverlays: any[] = []) {
  const { client, calls } = makeSupabase({ templateRow: frameRow(), existingSlots: [slotRow()], existingOverlays });
  vi.mocked(createAdminClient).mockReturnValue(client as never);
  return calls;
}

const overlayReads = (eqs: { table: string }[]) => eqs.filter((e) => e.table === 'template_text_overlays');

describe('selectPreviewOverlays — the resolver\'s mapping, without a database', () => {
  it('draws in z_index order whatever order the rows arrive in', () => {
    const mapped = selectPreviewOverlays([
      overlayRow({ id: 'top', label: 'Votes', field_type: 'vote_count', z_index: 7 }),
      overlayRow({ id: 'bottom', label: 'Title', field_type: 'contest_title', z_index: -2, font_weight: 'normal' }),
    ]);
    expect(mapped.map((m) => m.id)).toEqual(['bottom', 'top']);
    expect(mapped[0]).toMatchObject({
      label: 'Title', field_type: 'contest_title', content: 'MM', font_weight: 'normal',
      font_size: 64, color: '#ffd166', x: 40, y: 520, z_index: -2,
    });
  });

  it('keeps a blank-content row for the compositor to skip, rather than filtering twice', () => {
    // `selectPreviewSlots` *does* filter (an art slot with no image is a different shape
    // of row), and this one does not, because `imageCompositor` already drops a row whose
    // text is blank. A second filter here would make the preview disagree with the render
    // about which rows exist at all — and the overlay count is what the studio lists.
    const mapped = selectPreviewOverlays([overlayRow({ id: 'a', content: '' }), overlayRow({ id: 'b', content: 'MM' })]);
    expect(mapped.map((m) => m.id)).toEqual(['a', 'b']);
  });

  it('answers an empty list for no rows and a number for a stringed column', () => {
    expect(selectPreviewOverlays([])).toEqual([]);
    const [row] = selectPreviewOverlays([overlayRow({ font_size: '48', x: '12' })]);
    expect(row.font_size).toBe(48);
    expect(row.x).toBe(12);
    expect(Number.isFinite(row.y)).toBe(true);
  });
});

describe('buildPreview — the captions reach the pixels', () => {
  it('draws a stored overlay when the caller sends no draft (a)', async () => {
    const bare = await pixels(await buildPreview(baseInput()));
    const stored = await pixels(await buildPreview(baseInput({ overlayRows: [overlayRow()] })));

    expect(await inkIn(bare, LEFT), 'a template with no rows draws nothing').toBe(0);
    expect(await inkIn(stored, LEFT), 'the authored row drew in the half it was authored in').toBeGreaterThan(0);
    // Only where it was told to: a preview that paints the whole list everywhere would
    // pass the first assertion too.
    expect(await inkIn(stored, RIGHT)).toBe(0);
  });

  it('paints both rows of a two-caption template, each in its own half', async () => {
    const both = await pixels(await buildPreview(baseInput({
      overlayRows: [
        overlayRow({ id: 'left', content: 'MM', x: 40, z_index: 1 }),
        overlayRow({ id: 'right', content: 'MM', x: 520, z_index: 2 }),
      ],
    })));
    expect(await inkIn(both, LEFT)).toBeGreaterThan(0);
    expect(await inkIn(both, RIGHT)).toBeGreaterThan(0);
  });

  it('draws the authored content for a field-typed row, because there is no contest to borrow from (c)', async () => {
    // The claim is "the string on the canvas is the string in `content`", and length is
    // what proves it: a preview that substituted a placeholder, a field label, or the
    // empty string for `contest_title` would draw the same amount of ink either way.
    const short = await pixels(await buildPreview(baseInput({ overlayRows: [overlayRow({ field_type: 'contest_title', content: 'M' })] })));
    const long = await pixels(await buildPreview(baseInput({ overlayRows: [overlayRow({ field_type: 'contest_title', content: 'MMMMMM' })] })));
    const a = await inkIn(short, LEFT);
    const b = await inkIn(long, LEFT);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a * 3);
  });

  it('draws every field type, not only `custom`', async () => {
    for (const field_type of ['contest_title', 'contestant_name', 'vote_count', 'custom']) {
      const out = await pixels(await buildPreview(baseInput({ overlayRows: [overlayRow({ field_type })] })));
      expect(await inkIn(out, LEFT), `${field_type} previews its authored text`).toBeGreaterThan(0);
    }
  });
});

describe('POST preview with overlaysJson', () => {
  it('replaces the stored captions instead of adding to them (b)', async () => {
    const calls = mount([overlayRow({ id: 'stored', content: 'MM', x: 40 })]);
    const res = await post({ blendPreset: 'off', overlaysJson: JSON.stringify([camelOverlay({ content: 'MM', x: 520 })]) });
    expect(res.status).toBe(200);
    const png = Buffer.from(await res.arrayBuffer());

    expect(await inkIn(png, LEFT), 'the stored row is not part of the draft answer').toBe(0);
    expect(await inkIn(png, RIGHT), 'the draft row is').toBeGreaterThan(0);
    // Replacement is also why the read is skipped: mixing the two sets is the failure this
    // rule removes, and the query is a second way to leak a stored row into the answer.
    expect(overlayReads(calls.eqs)).toHaveLength(0);
  });

  it('previews none for an empty array, and the stored rows when the field is absent', async () => {
    // The one place a preview can silently disagree with a Save: `[]` is a legal
    // replacement payload (`draftOverlayRows` says so explicitly), so treating it as
    // "nothing sent" would preview captions the operator has already cleared.
    const calls = mount([overlayRow({ id: 'stored', content: 'MM', x: 40 })]);

    const cleared = await post({ blendPreset: 'off', overlaysJson: '[]' });
    expect(cleared.status).toBe(200);
    expect(await inkIn(Buffer.from(await cleared.arrayBuffer()), LEFT)).toBe(0);
    expect(overlayReads(calls.eqs)).toHaveLength(0);

    const stored = await post({ blendPreset: 'off' });
    expect(stored.status).toBe(200);
    expect(await inkIn(Buffer.from(await stored.arrayBuffer()), LEFT)).toBeGreaterThan(0);
    expect(overlayReads(calls.eqs)).toHaveLength(1);
    expect(overlayReads(calls.eqs)[0]).toMatchObject({ column: 'template_id', value: TEMPLATE_UUID });
  });

  it('refuses a draft the writer would refuse, before the frame is read (d)', async () => {
    const calls = mount([overlayRow({ id: 'stored' })]);
    const res = await post({ overlaysJson: JSON.stringify([camelOverlay({ color: '#fff' })]) });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe('overlay_color_invalid');
    expect(body.error).toContain('overlaysJson:');
    // Cheapest-first, in both directions: no client, no query, no pixel decoded. A canvas
    // that previews on every gesture-end must not be turnable into a fetch load by a typo.
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(readTemplateImage).not.toHaveBeenCalled();
    expect(calls.eqs).toHaveLength(0);
  });

  it('refuses malformed JSON rather than falling back to the stored captions', async () => {
    const calls = mount([overlayRow({ id: 'stored' })]);
    const res = await post({ overlaysJson: '[{oops' });

    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('draft_overlays_invalid');
    expect(readTemplateImage).not.toHaveBeenCalled();
    expect(overlayReads(calls.eqs)).toHaveLength(0);
  });

  it('answers 500 when the stored caption read fails, instead of previewing a caption-less template', async () => {
    const { client, calls } = makeSupabase({
      templateRow: frameRow(),
      existingSlots: [slotRow()],
      overlayReadError: { message: 'relation "template_text_overlays" does not exist' },
    });
    vi.mocked(createAdminClient).mockReturnValue(client as never);

    const res = await post({ blendPreset: 'off' });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toContain('overlays');
    expect(readTemplateImage).not.toHaveBeenCalled();
    expect(overlayReads(calls.eqs)).toHaveLength(1);
  });

  it('produces rows the renderer\'s own mapper reads without a NaN', () => {
    const draft = draftOverlayRows([
      camelOverlay({ label: 'Hero', zIndex: 1 }),
      camelOverlay({ label: 'Votes', fieldType: 'vote_count', content: '', x: 60, y: 300, zIndex: 9 }),
    ]);
    if (!draft.ok) throw new Error(`expected acceptance: ${draft.error}`);
    // Storage-shaped, and deliberately not insertable: no `template_id`, so a draft row
    // that ever reached a write path would fail the column's NOT NULL instead of
    // painting text onto somebody's published template.
    expect(draft.rows[0]).not.toHaveProperty('template_id');
    expect(draft.rows[0]).toMatchObject({ id: 'draft-overlay-1', field_type: 'custom', color: '#ffd166', font_size: 64 });

    const mapped = selectPreviewOverlays(draft.rows);
    expect(mapped.map((m) => m.id)).toEqual(['draft-overlay-1', 'draft-overlay-2']);
    for (const m of mapped) {
      expect(Number.isFinite(m.x), m.label).toBe(true);
      expect(Number.isFinite(m.y), m.label).toBe(true);
      expect(Number.isFinite(m.font_size), m.label).toBe(true);
      expect(Number.isFinite(m.z_index), m.label).toBe(true);
    }
    expect(mapped[1]).toMatchObject({ label: 'Votes', field_type: 'vote_count', content: '', z_index: 9 });
  });
});
