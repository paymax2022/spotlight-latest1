/**
 * Placement and mode (spec §5, §13).
 *
 * The engine's only geometry decision: which rectangle of the subject image is
 * used, where it lands on the template, and what the compositor must clip.
 * Everything downstream (the edge pass, the light reference ring, the grounding,
 * the protected face) reads this record, so getting it right here is what keeps
 * the rest of the pipeline from inventing its own coordinate frames.
 *
 * Mode A ("background"): the subject is placed on the template at its own aspect
 * ratio, standing on the slot's floor. Scale is head-normalised and then capped
 * by the box — `min(headTarget / headHeight, boxFill / silhouetteHeight,
 * boxWidth / bboxWidth)`. The head term is spec §13.5's requirement that a tight
 * crop and a loose crop of the same person show the same head size; the two box
 * terms are §13.2's fill and the obvious "never cut a wide figure".
 *
 * Mode B ("photo_area"): the slot *is* a window. Scale is cover, the source is
 * the window's worth of subject pixels positioned so the head keeps its
 * headroom, and the overflow is clipped at the window — never at the bleed box,
 * because a bleed that reaches past the window is no longer a bleed, it is a
 * broken frame.
 *
 * Nothing here throws. `resolvePhotoMode` degrades to Mode A on any decode
 * problem, since Mode A is what the app did before this file existed.
 */
import sharp from 'sharp';
import type { PhotoMode, PlacementSlot } from './layout-core';

/**
 * The core placement maths lives in `layout-core.ts` because frontend-admin
 * vendors that file (each app is its own Railway build context, so there is no
 * shared import path). This file keeps the one function that needs `sharp` —
 * reading template pixels to decide a mode — and re-exports the rest so every
 * existing importer (`blend/composite.ts`, `imageCompositor.ts`) and every
 * existing spec keeps working without an edit.
 */
export * from './layout-core';

/**
 * Decide the mode from the template itself when the row says `auto`.
 *
 * A window is a window when it is mostly transparent: the alpha probe over the
 * slot rect answers "is the template waiting for a photograph here?" without
 * any convention about naming, and a template that is opaque under the slot is a
 * background plate where the subject belongs behind the frame.
 */
export async function resolvePhotoMode(templatePng: Buffer, slot: PlacementSlot, declared: string): Promise<PhotoMode> {
  if (declared === 'background' || declared === 'photo_area') return declared;
  if (declared !== 'auto') {
    console.warn(`[blend] unknown photo_mode "${declared}", falling back to background`);
    return 'background';
  }
  try {
    const meta = await sharp(templatePng).metadata();
    const cw = meta.width ?? 0, ch = meta.height ?? 0;
    const x = Math.max(0, Math.min(slot.x, Math.max(0, cw - 1)));
    const y = Math.max(0, Math.min(slot.y, Math.max(0, ch - 1)));
    const width = Math.max(1, Math.min(slot.width, cw - x));
    const height = Math.max(1, Math.min(slot.height, ch - y));
    if (x + width > cw || y + height > ch || cw === 0 || ch === 0) return 'background';

    const { data } = await sharp(templatePng)
      .extract({ left: x, top: y, width, height })
      .ensureAlpha()
      .extractChannel(3)
      .raw()
      .toBuffer({ resolveWithObject: true });

    let transparent = 0;
    for (let i = 0; i < data.length; i++) if (data[i] < 128) transparent++;
    return transparent / data.length >= 0.5 ? 'photo_area' : 'background';
  } catch (err) {
    console.warn('[blend] photo_mode probe failed, using background:', err instanceof Error ? err.message : err);
    return 'background';
  }
}
