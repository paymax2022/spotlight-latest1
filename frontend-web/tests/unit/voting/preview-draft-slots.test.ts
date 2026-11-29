// @vitest-environment node
/**
 * Task 11 — the preview route must answer about geometry nobody has saved.
 *
 * The handler reads `template_slots` for the template, which was right while Save was
 * the only way to change a slot. With a canvas it is wrong: the operator drags a box
 * and the backdrop keeps the old layout, and a backdrop that disagrees with the editor
 * is worse than no backdrop, because it looks authoritative. So the caller may send a
 * `slotsJson` part, and when it does the stored read is **skipped** — fewer queries and
 * no chance of mixing a saved row with a draft one.
 *
 * `buildPreview` is stubbed here because this file is about *row provenance* — which
 * rows reach the renderer, and what happens when they are refused. The composite itself
 * is gated by `template-studio-preview.test.ts` (real engine, real sharp) and in pixels
 * by Task 12. The one exception is the last case, which runs the real
 * `selectPreviewSlots` over `draftSlotRows`' output: that pairing is the proof the draft
 * rows are storage-shaped, which no amount of mocking can show.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const buildPreview = vi.fn();

vi.mock('@/src/server/template-studio/preview', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/src/server/template-studio/preview')>();
  return { ...actual, buildPreview: (input: unknown) => buildPreview(input) };
});
vi.mock('@/src/server/admin/auth', () => ({ assertAdminPermission: vi.fn(async () => undefined) }));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: vi.fn() }));

import { createAdminClient } from '@/lib/supabase/server';
import { selectPreviewSlots } from '@/src/server/template-studio/preview';
import { draftSlotRows } from '@/src/server/template-studio/slots';
import { POST } from '@/app/api/admin/voting/contest-templates/[templateId]/preview/route';
import { makeSupabase } from './_contest-template-fake';

const TEMPLATE_UUID = 'aaaaaaaa-1111-4111-8111-111111111111';
const ctx = { params: Promise.resolve({ templateId: TEMPLATE_UUID }) };
/** The origin `isAllowedRemoteImageUrl` trusts when `NEXT_PUBLIC_SUPABASE_URL` says so (stubbed below). */
const TRUSTED_ORIGIN = 'http://127.0.0.1:54321';
const ART_URL = `${TRUSTED_ORIGIN}/storage/v1/object/public/contest-templates/slots/tpl-1/art.png`;

/** The Save payload's own shape: camelCase, all thirteen required fields stated. */
const camelSlot = (over: Record<string, unknown> = {}) => ({
  slotName: 'Contestant', slotType: 'contestant', slotOrder: 0,
  x: 100, y: 200, width: 300, height: 400, rotation: 0, zIndex: 0, scale: 1,
  cropMode: 'cover', borderRadius: 0, opacity: 1,
  imageUrl: null, anchor: 'auto', bleed: false, faceProtect: true, ...over,
});

const templateRow = {
  id: TEMPLATE_UUID, template_url: 'https://cdn.test/frame.png',
  width: 1080, height: 1350, photo_mode: 'auto', blend_preset: 'natural', blend_settings: {},
};

function formWith(parts: Record<string, string>) {
  const form = new FormData();
  for (const [k, v] of Object.entries(parts)) form.set(k, v);
  form.set('sample', new Blob([Buffer.from('a fake png')], { type: 'image/png' }));
  return form;
}

/** Mounts the fake and returns the calls recorder, so each case states its own database. */
function mount(existingSlots: any[] = []) {
  const { client, calls } = makeSupabase({ templateRow, existingSlots });
  vi.mocked(createAdminClient).mockReturnValue(client as never);
  return calls;
}

async function post(form: FormData) {
  return POST(new Request('https://x/api', { method: 'POST', body: form }) as never, ctx);
}

const slotReads = (eqs: { table: string }[]) => eqs.filter((e) => e.table === 'template_slots');

beforeEach(() => {
  // The writer's trust rule is env-driven, and `draftSlotRows` applies it — so a draft
  // carrying art is only legal here while the origin is the configured one.
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', TRUSTED_ORIGIN);
  buildPreview.mockReset().mockResolvedValue({
    ok: false, status: 400, code: 'stub', error: 'the stub stops before pixels',
  });
});

describe('preview with slotsJson', () => {
  it('passes draft rows through in storage shape and skips the stored read', async () => {
    const calls = mount([{ id: 'slot-1', slot_name: 'Stored', slot_type: 'contestant' }]);
    const res = await post(formWith({ slotsJson: JSON.stringify([camelSlot({ slotName: 'Draft' })]) }));

    expect(buildPreview).toHaveBeenCalledTimes(1);
    const input = buildPreview.mock.calls[0][0] as { slotRows: Record<string, unknown>[] };
    expect(input.slotRows).toHaveLength(1);
    expect(input.slotRows[0]).toMatchObject({
      id: 'draft-slot-1', slot_name: 'Draft', z_index: 0, crop_mode: 'cover', border_radius: 0,
    });
    // No template_id: a draft row cannot be inserted even by accident, and the answer
    // is about the editor's boxes rather than the table's.
    expect(input.slotRows[0]).not.toHaveProperty('template_id');
    expect(slotReads(calls.eqs)).toHaveLength(0);
    // D3 — the preview still writes nothing, draft rows included.
    expect(calls.deletedFrom).toEqual([]);
    expect(res.status).toBe(400);                                   // the stub's refusal, not the route's
    expect(((await res.json()) as { code: string }).code).toBe('stub');
  });

  it('reads the stored rows when the part is absent, which is today\'s behaviour', async () => {
    const calls = mount([{ id: 'slot-1', slot_name: 'Stored', slot_type: 'contestant', slot_order: 1 }]);
    await post(formWith({}));

    expect(slotReads(calls.eqs)).toHaveLength(1);
    const input = buildPreview.mock.calls[0][0] as { slotRows: Record<string, unknown>[] };
    expect(input.slotRows[0]).toMatchObject({ slot_name: 'Stored' });
  });

  it('refuses a draft the writer would refuse, with the writer\'s sentence', async () => {
    const calls = mount();
    const res = await post(formWith({ slotsJson: JSON.stringify([camelSlot({ x: 'wide' })]) }));

    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.error).toContain('slots[0].x must be a number');
    expect(body.code).toBe('draft_slots_invalid');
    expect(buildPreview).not.toHaveBeenCalled();
    // The refusal costs no queries, so a canvas that refreshes on every gesture-end
    // cannot be turned into a database-load tool by sending it a bad layout.
    expect(calls.eqs).toHaveLength(0);
  });

  it('refuses malformed JSON rather than falling back to the stored layout', async () => {
    const calls = mount([{ id: 'slot-1', slot_name: 'Stored' }]);
    const res = await post(formWith({ slotsJson: '[{oops' }));

    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('draft_slots_invalid');
    expect(buildPreview).not.toHaveBeenCalled();
    expect(slotReads(calls.eqs)).toHaveLength(0);
  });

  it('refuses an empty array instead of previewing a slot-less template', async () => {
    mount();
    const res = await post(formWith({ slotsJson: '[]' }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('slotsJson was empty — omit it to preview what is stored, or send the layout you are looking at');
    expect(buildPreview).not.toHaveBeenCalled();
  });

  it('caps the draft at the editor\'s ceiling, quoting both numbers', async () => {
    mount();
    const many = Array.from({ length: 25 }, (_, i) => camelSlot({ slotName: `S${i}`, slotOrder: i }));
    const res = await post(formWith({ slotsJson: JSON.stringify(many) }));

    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('25 slots');
    expect(body.error).toContain('caps at 24');
    expect(buildPreview).not.toHaveBeenCalled();
  });

  /**
   * The claim the whole task rests on: a draft row needs no new mapping because it is
   * already what `template_slots` returns. Checked against the real reader rather than
   * a stub — `toSlot` is where a missing `z_index` or `image_url` would surface, and it
   * would surface as `NaN` geometry in a composite, not as a thrown error.
   */
  it('produces rows the compositor\'s own reader maps without a NaN', () => {
    const out = draftSlotRows([
      camelSlot({ slotName: 'Hero' }),
      camelSlot({ slotName: 'Ribbon', slotType: 'badge', slotOrder: 1, zIndex: 2, imageUrl: ART_URL }),
    ]);
    if (!out.ok) throw new Error(`expected acceptance: ${out.error}`);
    const picked = selectPreviewSlots(out.rows);
    expect(picked.contestant).toMatchObject({ id: 'draft-slot-1', slot_name: 'Hero', x: 100, width: 300, scale: 1 });
    expect(picked.foreground).toHaveLength(1);
    expect(picked.foreground[0]).toMatchObject({ slot_name: 'Ribbon', z_index: 2, image_url: ART_URL });
  });
});
