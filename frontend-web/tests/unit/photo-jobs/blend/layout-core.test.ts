// @vitest-environment node
/**
 * The geometry core must be vendorable.
 *
 * frontend-admin cannot import from frontend-web: each app is its own Railway
 * Docker build context (frontend-web/Dockerfile:6,33), so the module is copied
 * instead — and a copy is only safe if the file has nothing to carry with it.
 * `placement.ts` could not be copied as it stands: it imports `sharp` (:26) and
 * three `@/src/...` type paths (:27-29) that do not resolve under the admin's
 * `@` → `./src`. Hence this file, and hence this test: an added import is a
 * silent break of the vendored copy, and the drift pin lives in the other app.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as core from '@/src/lib/rendering/blend/layout-core';
import * as placement from '@/src/lib/rendering/blend/placement';

const SRC = resolve(__dirname, '../../../../src/lib/rendering/blend/layout-core.ts');

describe('layout-core is vendorable', () => {
  it('declares no imports at all', () => {
    const source = readFileSync(SRC, 'utf8');
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\brequire\(/);
  });

  it('stays the authority behind placement.ts re-exports', () => {
    expect(placement.planPlacement).toBe(core.planPlacement);
    expect(placement.CANONICAL_HEAD_SHARE).toBe(core.CANONICAL_HEAD_SHARE);
    expect(placement.BLEED_PAD).toBe(core.BLEED_PAD);
    expect(placement.HEADROOM).toBe(core.HEADROOM);
  });
});

describe('projection between template pixels and the drawn canvas', () => {
  const canvas = { width: 1080, height: 1350 };

  it('projects a template box to percentages of the drawn canvas', () => {
    expect(core.projectToScreen({ left: 540, top: 0, width: 270, height: 405 }, canvas))
      .toEqual({ left: 50, top: 0, width: 25, height: 30 });
  });

  it('keeps non-round fractions exact rather than rounded to whole percents', () => {
    const box = core.projectToScreen({ left: 100, top: 33, width: 200, height: 77 }, canvas);
    expect(box.left).toBeCloseTo(9.259259, 4);
    expect(box.top).toBeCloseTo(2.444444, 4);
    expect(box.width).toBeCloseTo(18.518519, 4);
    expect(box.height).toBeCloseTo(5.703704, 4);
  });

  it('round-trips, which is what makes a drag land where it was drawn', () => {
    const original = { left: 137, top: 421, width: 263, height: 389 };
    expect(core.projectToTemplate(core.projectToScreen(original, canvas), canvas)).toEqual(original);
  });

  /**
   * spec §6's B1 claim, in unit form: the crop the canvas draws is the crop the
   * renderer plans. Asserting only the projection round trip above would pass even
   * if the projection returned half-integer pixels that `planPlacement` then rounded
   * to a different window, so the comparison is made at the end of the maths.
   */
  it('plans the identical crop for a box that came back from screen space', () => {
    const slot = { x: 137, y: 421, width: 263, height: 389, anchor: 'centre' as const, bleed: false };
    const metrics = {
      width: 200, height: 300,
      bbox: { x: 40, y: 40, width: 120, height: 260 },
      face: { x: 60, y: 40, width: 80, height: 100 },
      headTop: 40, headBottom: 140, bottomY: 300, silhouetteHeight: 260,
    };
    const params = { subjectFill: 0.94 };
    const direct = core.planPlacement({ mode: 'photo_area', slot, metrics, params, canvas });
    const dragged = core.projectToTemplate(
      core.projectToScreen({ left: slot.x, top: slot.y, width: slot.width, height: slot.height }, canvas),
      canvas,
    );
    const viaScreen = core.planPlacement({
      mode: 'photo_area',
      slot: { ...slot, x: dragged.left, y: dragged.top, width: dragged.width, height: dragged.height },
      metrics, params, canvas,
    });
    expect(direct.source.width).toBeGreaterThan(0);      // not vacuous: a real crop happened
    expect(viaScreen).toEqual(direct);
  });

  it('refuses a zero-sized canvas instead of dividing by it', () => {
    expect(() => core.projectToScreen({ left: 0, top: 0, width: 10, height: 10 }, { width: 0, height: 0 }))
      .toThrow('canvas has no size');
  });
});

describe('clampBox', () => {
  const canvas = { width: 1080, height: 1350 };

  /**
   * The two halves of the rule, each covering a branch the admin reducer only
   * exercises from one side: the min/max clamp (its "clamps to the canvas" case)
   * and the oversized-box pin, which no drag in that file produces.
   */
  it('keeps the size and pulls the origin back inside', () => {
    expect(core.clampBox({ left: 5000, top: -60, width: 300, height: 400 }, canvas))
      .toEqual({ x: 780, y: 0, width: 300, height: 400 });
  });

  it('pins a box larger than the canvas to the origin instead of shrinking it', () => {
    expect(core.clampBox({ left: 100, top: 100, width: 2000, height: 2000 }, canvas))
      .toEqual({ x: 0, y: 0, width: 2000, height: 2000 });
  });

  /** The one case where the shorter expression differs from an explicit branch. */
  it('propagates a NaN coordinate rather than hiding it as x = 0', () => {
    expect(Number.isNaN(core.clampBox({ left: NaN, top: 0, width: 2000, height: 10 }, canvas).x)).toBe(true);
  });
});
