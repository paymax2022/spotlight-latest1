// @vitest-environment node
/**
 * The claim D1 makes, measured in pixels.
 *
 * Everything else in B1 is arithmetic: the editor moves numbers, the projection
 * divides numbers, the validator bounds them. This file is the part an admin
 * actually depends on — the box they dragged is where the compositor paints the
 * cutout — so it renders a real composite (a transparent 1080×1350 template, one
 * opaque magenta subject) and reads the pixels back.
 *
 * Why not a browser screenshot: the console's CSS and sharp's integer maths are
 * different renderers, and P3 measured that they disagree. The honest question is
 * "did the cutout land inside the box the projection produced, and did it stay
 * out of the 40 px beside it", and the answer has to come from the library the
 * pipeline actually uses. A CSS-only preview of the same geometry passes the first
 * assertion here and fails the second one for the wrong reason — there is no
 * composite at all — which is exactly why D1 refuses one.
 *
 * The third case is the one Task 10–11 built: the row is not hand-written, it is
 * what `draftSlotRows` produces from an unsaved canvas layout. So this also proves
 * the storage shape the draft mapper emits is the shape `compositeImage` consumes —
 * including `id`, which the renderer needs and which is the reason a draft row gets
 * `draft-slot-N` instead of nothing.
 */

// `textOverlays: []` sits on every `compositeImage` call in this file, and it is not
// decoration. B2 made the field required so a call site cannot forget the template's
// authored text by accident; these fixtures describe templates holding no overlay rows,
// so the honest answer is the empty list. Writing it out also keeps §14.11's byte-parity
// claim testable rather than assumed: if a golden render changes after these lines exist,
// an empty overlay list stopped being a no-op, and that is a bug in the compositor.
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';

import { compositeImage, type SlotConfig } from '@/src/lib/rendering/imageCompositor';
import { projectToScreen } from '@/src/lib/rendering/blend/layout-core';
import { draftSlotRows } from '@/src/server/template-studio/slots';

const CANVAS = { width: 1080, height: 1350 };
const SLOT_BOX = { left: 300, top: 500, width: 300, height: 600 };

/**
 * A magenta rectangle. No template pixel in these fixtures is anywhere near that
 * colour, so "ink inside the box" is a colour test and not a threshold argument —
 * and the blur/feather paths P2 added cannot produce magenta by accident.
 */
async function subjectBytes(width = 400, height = 800) {
  return sharp({
    create: { width, height, channels: 4, background: { r: 255, g: 0, b: 255, alpha: 1 } },
  }).png().toBuffer();
}

async function transparentTemplate() {
  return sharp({
    create: { width: CANVAS.width, height: CANVAS.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).png().toBuffer();
}

async function pixels(buffer: Buffer) {
  const raw = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, channels } = raw.info;
  return {
    /** True where the subject's magenta survived to the output. */
    isSubject(x: number, y: number) {
      const i = (y * width + x) * channels;
      return raw.data[i] > 200 && raw.data[i + 1] < 60 && raw.data[i + 2] > 200;
    },
    /** The raw RGBA quad, for the failure message — a red assertion here has to say what it saw. */
    at(x: number, y: number) {
      const i = (y * width + x) * channels;
      return [raw.data[i], raw.data[i + 1], raw.data[i + 2], raw.data[i + 3]];
    },
    width,
    height: raw.info.height,
  };
}

function slotIn(box: typeof SLOT_BOX, over: Partial<SlotConfig> = {}): SlotConfig {
  return {
    id: 's1', slot_name: 'Contestant', slot_type: 'contestant', slot_order: 0,
    // SlotConfig mirrors a `template_slots` row, so it is `x`/`y`, not `left`/`top`.
    // Passing `left` here would be an excess property TypeScript rejects — the loud
    // version of the mistake this file is most likely to make.
    x: box.left, y: box.top, width: box.width, height: box.height,
    rotation: 0, z_index: 0, scale: 1, crop_mode: 'cover',
    border_radius: 0, opacity: 1,
    ...over,
  };
}

describe('a dragged box lands where it was drawn', () => {
  it('paints the subject inside the box and not 40px outside it', async () => {
    const out = await compositeImage({
      textOverlays: [],
      templateBytes: await transparentTemplate(),
      templateWidth: CANVAS.width,
      templateHeight: CANVAS.height,
      slots: [slotIn(SLOT_BOX, { photo_bytes: await subjectBytes() })],
    });

    const frame = await pixels(out.buffer);
    expect([out.width, out.height, frame.width, frame.height]).toEqual([CANVAS.width, CANVAS.height, CANVAS.width, CANVAS.height]);

    const centre = { x: SLOT_BOX.left + SLOT_BOX.width / 2, y: SLOT_BOX.top + SLOT_BOX.height / 2 };
    expect(frame.isSubject(centre.x, centre.y)).toBe(true);

    // The assertion a hand-placed div would pass and a compositor must too: the ink
    // stops at the box. 40 px left of the window is still inside the canvas, so a
    // failure here means the render ignored `slot.x`, not that it hit an edge.
    const outside = { x: SLOT_BOX.left - 40, y: centre.y };
    expect(frame.isSubject(outside.x, outside.y)).toBe(false);
    expect(frame.at(outside.x, outside.y)).toEqual([0, 0, 0, 0]);
  });

  it('honours the geometry the canvas can change: scale shrinks the box from its top-left', async () => {
    // This case composites once, at half scale; the moved box is the case above it. The
    // point is that the value the reducer clamps is the value the renderer multiplies.
    const scaled = await compositeImage({
      textOverlays: [],
      templateBytes: await transparentTemplate(),
      templateWidth: CANVAS.width,
      templateHeight: CANVAS.height,
      slots: [slotIn(SLOT_BOX, { scale: 0.5, photo_bytes: await subjectBytes() })],
    });
    const frame = await pixels(scaled.buffer);
    // Half scale keeps the top-left and shrinks the box: 300×600 becomes 150×300 at
    // (300,500). So the point that used to be the centre — (450,800) — is now the
    // corner the render stopped at, and ink belongs inside the smaller window only.
    const oldCentre = { x: SLOT_BOX.left + SLOT_BOX.width / 2, y: SLOT_BOX.top + SLOT_BOX.height / 2 };
    expect(frame.isSubject(SLOT_BOX.left + 40, SLOT_BOX.top + 40)).toBe(true);
    expect(frame.isSubject(SLOT_BOX.left + 140, SLOT_BOX.top + 280)).toBe(true);
    expect(frame.isSubject(oldCentre.x, oldCentre.y)).toBe(false);
    expect(frame.isSubject(SLOT_BOX.left + SLOT_BOX.width - 10, SLOT_BOX.top + 40)).toBe(false);
    expect(frame.isSubject(SLOT_BOX.left + 40, SLOT_BOX.top + SLOT_BOX.height - 10)).toBe(false);
  });

  it('renders a row the draft mapper produced, with no saved template behind it', async () => {
    const verdict = draftSlotRows([
      {
        slotName: 'Contestant', slotType: 'contestant', slotOrder: 0,
        x: SLOT_BOX.left, y: SLOT_BOX.top, width: SLOT_BOX.width, height: SLOT_BOX.height,
        rotation: 0, zIndex: 0, scale: 1, cropMode: 'cover', borderRadius: 0, opacity: 1,
        imageUrl: null,
      },
    ]);
    if (!verdict.ok) throw new Error(`the draft was refused: ${verdict.error}`);
    expect(verdict.rows).toHaveLength(1);

    // The renderer's required `id` is the reason `toSlotRow` mints `draft-slot-N`:
    // a draft row with no id would not be a slot the compositor can be handed.
    expect(verdict.rows[0].id).toBe('draft-slot-1');

    const out = await compositeImage({
      textOverlays: [],
      templateBytes: await transparentTemplate(),
      templateWidth: CANVAS.width,
      templateHeight: CANVAS.height,
      slots: [{ ...(verdict.rows[0] as unknown as SlotConfig), photo_bytes: await subjectBytes() }],
    });
    const frame = await pixels(out.buffer);

    expect(frame.isSubject(SLOT_BOX.left + SLOT_BOX.width / 2, SLOT_BOX.top + SLOT_BOX.height / 2)).toBe(true);
    expect(frame.isSubject(SLOT_BOX.left - 40, SLOT_BOX.top + SLOT_BOX.height / 2)).toBe(false);
  });

  it('agrees with the percentage projection the console draws', () => {
    // toBeCloseTo, not toEqual: the projection is a raw division, so an exact float
    // literal here would be a 17-digit hostage. 8 places is far below any pixel.
    const screen = projectToScreen(SLOT_BOX, CANVAS);
    expect(screen.left).toBeCloseTo(27.7777777778, 8);
    expect(screen.top).toBeCloseTo(37.037037037, 8);
    expect(screen.width).toBeCloseTo(27.7777777778, 8);
    expect(screen.height).toBeCloseTo(44.4444444444, 8);
  });
});
