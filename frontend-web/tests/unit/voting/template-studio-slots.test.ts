// @vitest-environment node
/**
 * The slot rules, reached without a database or an HTTP request.
 *
 * Before this file existed these rules could only be exercised through the PUT
 * route, which needs an authenticated Supabase client: `validateSlots` was an
 * unexported local inside the PUT handler, and the only exported slot reader,
 * `parseStudioSlotFields`, looks at four art columns and never at `x`, `width` or
 * `zIndex`. So this spec is both the safety net for the extraction and the proof
 * that the extraction was worth doing — the geometry refusals below are unreachable
 * through `authoring.ts` at any price.
 *
 * Every refusal is asserted **by its exact sentence**. These strings are what an
 * operator reads in the console, so an extraction that quietly reworded one is a
 * behaviour change, not a refactor. The `draftSlotRows` cases are Task 11's reason
 * for the move: a preview of an unsaved layout must refuse what a save refuses.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_DRAFT_SLOTS,
  draftSlotRows,
  toSlotRow,
  validateSlots,
  type SlotInput,
} from '@/src/server/template-studio/slots';

const TID = 'aaaaaaaa-1111-4111-8111-111111111111';

/** The body the numeric editor sends today: geometry plus the four art fields stated. */
const camel = (over: Record<string, unknown> = {}) => ({
  slotName: 'Contestant', slotType: 'contestant', slotOrder: 0,
  x: 100, y: 200, width: 300, height: 400, rotation: 0, zIndex: 0, scale: 1,
  cropMode: 'cover', borderRadius: 0, opacity: 1,
  imageUrl: null, anchor: 'auto', bleed: false, faceProtect: true,
  snapToGrid: false, gridSize: 10, ...over,
});

const accepted = (raw: unknown): SlotInput[] => {
  const out = validateSlots(raw);
  if (!out.ok) throw new Error(`expected acceptance, got: ${out.error}`);
  return out.slots;
};

const refused = (raw: unknown): { error: string; code?: string } => {
  const out = validateSlots(raw);
  if (out.ok) throw new Error('expected refusal, but the payload was accepted');
  return out;
};

describe('validateSlots', () => {
  it('accepts the shape the console sends and materialises the art columns', () => {
    const slots = accepted([camel()]);
    expect(slots).toHaveLength(1);
    expect(slots[0].artColumns).toMatchObject({ image_url: null, anchor: 'auto', bleed: false, face_protect: true });
  });

  /** The PUT clears the list by replacing it with nothing, so `[]` has to be legal here. */
  it('accepts an empty list — clearing every slot is a valid replace', () => {
    expect(accepted([])).toEqual([]);
  });

  it('refuses a non-array with the writer\'s own sentence', () => {
    expect(validateSlots({ nope: true })).toEqual({ ok: false, error: 'slots must be an array' });
  });

  it('refuses a missing geometry field by name and index', () => {
    const bad = camel() as Record<string, unknown>;
    delete bad.height;
    expect(refused([bad]).error).toBe('slots[0].height is required');
    // Index comes from position, not from the slot: the second row is `slots[1]`.
    expect(refused([camel(), bad]).error).toBe('slots[1].height is required');
  });

  it('refuses a blank slot name, which the numeric editor can produce', () => {
    expect(refused([camel({ slotName: '   ' })]).error).toBe('slots[0].slotName must be a non-empty string');
  });

  it('refuses an unknown slot type, naming the legal set', () => {
    expect(refused([camel({ slotType: 'watermark' })]).error)
      .toBe('slots[0].slotType must be one of contestant, runner_up, badge, logo, custom');
  });

  it('refuses an unknown crop mode, naming the legal set', () => {
    expect(refused([camel({ cropMode: 'stretch' })]).error)
      .toBe('slots[0].cropMode must be one of cover, contain, fill, none');
  });

  it('refuses a non-numeric x — the case parseStudioSlotFields is blind to', () => {
    expect(refused([camel({ x: 'wide' })]).error).toBe('slots[0].x must be a number');
    expect(refused([camel({ scale: Number.NaN })]).error).toBe('slots[0].scale must be a number');
    expect(refused([camel({ y: Number.POSITIVE_INFINITY })]).error).toBe('slots[0].y must be a number');
  });

  /**
   * The route's `ownsArt` guard reads `artColumns.image_url !== undefined`, so a
   * payload that never mentions art must produce an empty column map: materialising
   * a default here would turn the shipped console's geometry-only PUT into a
   * silent art-deleting one.
   */
  it('leaves the art map empty when the payload says nothing about art', () => {
    const bare = camel() as Record<string, unknown>;
    for (const key of ['imageUrl', 'anchor', 'bleed', 'faceProtect']) delete bare[key];
    expect(accepted([bare])[0].artColumns).toEqual({});
  });

  it('propagates the art validator\'s code for an untrusted image host', () => {
    const out = refused([camel({ imageUrl: 'https://evil.example/x.png' })]);
    expect(out.code).toBe('slot_image_not_readable');
    expect(out.error).toContain('host-not-allowed');
    expect(out.error.startsWith('slots[0]: ')).toBe(true);
  });
});

describe('toSlotRow', () => {
  const slot = accepted([camel()])[0];

  it('writes snake_case storage names and no camelCase leftovers', () => {
    const row = toSlotRow(slot, TID, 1);
    expect(row).toMatchObject({
      template_id: TID, slot_name: 'Contestant', z_index: 0, crop_mode: 'cover',
      border_radius: 0, snap_to_grid: false, grid_size: 10,
    });
    expect(row).not.toHaveProperty('zIndex');
    expect(row).not.toHaveProperty('slotName');
    expect(row).not.toHaveProperty('cropMode');
  });

  it('turns a draft into a row with an id but no template_id, so it cannot be inserted', () => {
    const row = toSlotRow(slot, null, 3);
    expect(row.id).toBe('draft-slot-3');
    expect(row).not.toHaveProperty('template_id');
  });

  it('fills an unstated art field with the stored default', () => {
    const bare = camel() as Record<string, unknown>;
    for (const key of ['imageUrl', 'anchor', 'bleed', 'faceProtect']) delete bare[key];
    expect(toSlotRow(accepted([bare])[0], TID, 1)).toMatchObject({
      image_url: null, anchor: 'auto', bleed: false, face_protect: true,
    });
  });

  it('lets a stated art field beat the default', () => {
    const row = toSlotRow(accepted([camel({ anchor: 'centre', bleed: true, faceProtect: false })])[0], TID, 1);
    expect(row).toMatchObject({ anchor: 'centre', bleed: true, face_protect: false, image_url: null });
  });
});

describe('draftSlotRows', () => {
  it('returns storage-shaped rows for a valid draft', () => {
    const out = draftSlotRows([camel(), camel({ slotName: 'Ribbon', slotType: 'badge', slotOrder: 1 })]);
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.rows).toHaveLength(2);
      expect(out.rows[1]).toMatchObject({ slot_name: 'Ribbon', slot_type: 'badge', id: 'draft-slot-2' });
      expect(out.rows[0]).not.toHaveProperty('template_id');
    }
  });

  it('refuses an empty array rather than previewing a template with no slots', () => {
    const out = draftSlotRows([]);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.code).toBe('draft_slots_invalid');
      expect(out.error).toBe('slotsJson was empty — omit it to preview what is stored, or send the layout you are looking at');
    }
  });

  it('refuses more slots than the editor allows, quoting both numbers', () => {
    // The literal, not the symbol: the cap is a decision (each row is a crop at request
    // time), and a spec written only against the constant would follow it anywhere.
    expect(MAX_DRAFT_SLOTS).toBe(24);
    const many = Array.from({ length: MAX_DRAFT_SLOTS + 1 }, (_, i) => camel({ slotName: `S${i}`, slotOrder: i }));
    const out = draftSlotRows(many);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error).toContain(`${MAX_DRAFT_SLOTS + 1} slots`);
      expect(out.error).toContain(`caps at ${MAX_DRAFT_SLOTS}`);
    }
  });

  it('quotes the writer sentence for a bad draft, so the fix matches the Save form', () => {
    const out = draftSlotRows([camel({ scale: Number.NaN })]);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error).toBe('slotsJson: slots[0].scale must be a number');
      expect(out.code).toBe('draft_slots_invalid');
    }
  });

  /** The art code has to survive the prefix: the preview's 400 must name the same problem the PUT's does. */
  it('keeps the art validator\'s code through the slotsJson prefix', () => {
    const out = draftSlotRows([camel({ imageUrl: 'https://evil.example/x.png' })]);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.code).toBe('slot_image_not_readable');
      expect(out.error.startsWith('slotsJson: slots[0]: ')).toBe(true);
    }
  });
});
