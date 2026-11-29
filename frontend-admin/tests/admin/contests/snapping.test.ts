// @vitest-environment node
/**
 * Where a slot stops moving, and what it lines up against.
 *
 * Both rules are per slot, because `snap_to_grid` / `grid_size` are columns
 * (20260405700000:126-127) and two slots in one template may want different
 * grids. Node environment for the same reason as editor.test.ts: this app cannot
 * start a jsdom worker on the repo's Node.
 */
import { describe, expect, it } from 'vitest';
import { alignmentGuides, snapBoxToGrid, snapValue } from '@/lib/template-layout/snapping';

const canvas = { width: 1080, height: 1350 };

describe('grid snapping', () => {
  it('rounds to the slot\'s own grid size, which is a column not a convention', () => {
    expect(snapValue(107, 10)).toBe(110);
    expect(snapValue(107, 25)).toBe(100);
    expect(snapValue(-3, 10)).toBe(0);
  });

  it('leaves a value alone when the slot says snapToGrid is false', () => {
    expect(snapBoxToGrid({ left: 107, top: 213, width: 33, height: 44 }, { snapToGrid: false, gridSize: 10 }, canvas))
      .toEqual({ left: 107, top: 213, width: 33, height: 44 });
  });

  it('snaps position and size but never past the canvas', () => {
    const out = snapBoxToGrid({ left: 1073, top: 1344, width: 33, height: 44 }, { snapToGrid: true, gridSize: 10 }, canvas);
    expect(out.left).toBeLessThanOrEqual(canvas.width - out.width);
    expect(out.top).toBeLessThanOrEqual(canvas.height - out.height);
  });

  it('treats a zero or missing grid size as no grid instead of dividing by it', () => {
    expect(snapValue(107, 0)).toBe(107);
    expect(snapValue(107, undefined)).toBe(107);
  });

  /** A move that resized the slot would be the editor inventing geometry. */
  it('snaps only the origin in position mode, leaving the size to the slot', () => {
    expect(snapBoxToGrid({ left: 107, top: 213, width: 33, height: 44 }, { snapToGrid: true, gridSize: 10 }, canvas, 'position'))
      .toEqual({ left: 110, top: 210, width: 33, height: 44 });
  });

  it('snaps the size as well in both mode, which is what a handle drag wants', () => {
    expect(snapBoxToGrid({ left: 107, top: 213, width: 33, height: 44 }, { snapToGrid: true, gridSize: 10 }, canvas, 'both'))
      .toEqual({ left: 110, top: 210, width: 30, height: 40 });
  });
});

describe('alignment guides', () => {
  it('reports a centre match against the canvas', () => {
    const guides = alignmentGuides([{ left: 536, top: 100, width: 10, height: 10 }], [], canvas, 3);
    expect(guides.some((g) => g.axis === 'x')).toBe(true);
  });

  it('reports an edge match against another slot', () => {
    const guides = alignmentGuides(
      [{ left: 202, top: 0, width: 100, height: 100 }],
      [{ left: 300, top: 0, width: 100, height: 100, key: 'b' }],
      canvas, 3,
    );
    expect(guides.find((g) => g.axis === 'x')?.matchedKey).toBe('b');
  });

  it('says nothing when the gap is wider than the tolerance', () => {
    expect(alignmentGuides([{ left: 100, top: 100, width: 100, height: 100 }], [], canvas, 3)).toEqual([]);
  });

  it('returns percentages of the canvas so the component can draw them without a second conversion', () => {
    const [g] = alignmentGuides([{ left: 540, top: 0, width: 0, height: 0 }], [], canvas, 3);
    expect(g.position).toBeCloseTo(50, 6);
  });
});
