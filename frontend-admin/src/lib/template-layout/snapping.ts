/**
 * Where a drag stops: the grid the row already stores, then the neighbours.
 *
 * `snap_to_grid` / `grid_size` (20260405700000:126-127) have been written,
 * duplicated and read back since P1 with nothing setting them
 * (contestTemplatesService.ts:33-40 says as much in its own comment). This is
 * that consumer. Per-slot, not global: two slots in one template may want
 * different grids, which is why the columns exist.
 */
import type { CanvasSize, TemplateBox } from './vendor/layout-core';

export interface Guide { axis: 'x' | 'y'; position: number; matchedKey: string }
export interface SnapSource { snapToGrid: boolean; gridSize?: number }
/** `position` is a move, `both` is a handle drag: only a resize may change size. */
export type SnapMode = 'position' | 'both';

export function snapValue(value: number, gridSize: number | undefined): number {
  if (!gridSize || gridSize <= 0) return value;
  const snapped = Math.round(value / gridSize) * gridSize;
  // Math.round(-0.3) is -0, and -0 * gridSize is still -0. `expect(-0).toBe(0)`
  // fails under Object.is, and a signed zero in a coordinate is a surprise for
  // nobody's benefit, so zero comes back unsigned.
  return snapped === 0 ? 0 : snapped;
}

export function snapBoxToGrid(
  box: TemplateBox,
  slot: SnapSource,
  canvas: CanvasSize,
  mode: SnapMode = 'both',
): TemplateBox {
  if (!slot.snapToGrid) return box;
  const width = mode === 'position' ? box.width : Math.max(1, snapValue(box.width, slot.gridSize));
  const height = mode === 'position' ? box.height : Math.max(1, snapValue(box.height, slot.gridSize));
  // Origin snaps in both modes — the mode only decides whether the size may move.
  const left = snapValue(box.left, slot.gridSize);
  const top = snapValue(box.top, slot.gridSize);
  return {
    left: Math.max(0, Math.min(left, canvas.width - width)),
    top: Math.max(0, Math.min(top, canvas.height - height)),
    width,
    height,
  };
}

/**
 * Edges and centres that line up, within `tolerancePx` of the template's own
 * pixels. The canvas centre and the two template edges are included as
 * `matchedKey: 'canvas'` so a centred slot reads as centred rather than as an
 * accidental 2 px match.
 *
 * `others` carries an optional `key` so a guide names the slot it matched, which
 * is what lets the component label it and the reducer dedupe the moving set out of
 * the candidate list. Positions come back as percentages of the canvas, because
 * the component draws them into a box whose pixel width it does not own.
 */
export function alignmentGuides(
  moving: (TemplateBox & { key?: string })[],
  others: (TemplateBox & { key?: string })[],
  canvas: CanvasSize,
  tolerancePx = 4,
): Guide[] {
  const out: Guide[] = [];
  const push = (axis: 'x' | 'y', position: number, matchedKey: string) => {
    const percent = positionPx(axis, position, canvas);
    if (!out.some((g) => g.axis === axis && g.matchedKey === matchedKey && Math.abs(g.position - percent) < 0.5)) {
      out.push({ axis, position: percent, matchedKey });
    }
  };
  const xs = moving.flatMap((b) => [b.left, b.left + b.width / 2, b.left + b.width]);
  const ys = moving.flatMap((b) => [b.top, b.top + b.height / 2, b.top + b.height]);

  for (const value of xs) {
    if (Math.abs(value - canvas.width / 2) <= tolerancePx) push('x', canvas.width / 2, 'canvas');
    for (const o of others) {
      for (const target of [o.left, o.left + o.width / 2, o.left + o.width]) {
        if (Math.abs(value - target) <= tolerancePx) push('x', target, o.key ?? 'other');
      }
    }
  }
  for (const value of ys) {
    if (Math.abs(value - canvas.height / 2) <= tolerancePx) push('y', canvas.height / 2, 'canvas');
    for (const o of others) {
      for (const target of [o.top, o.top + o.height / 2, o.top + o.height]) {
        if (Math.abs(value - target) <= tolerancePx) push('y', target, o.key ?? 'other');
      }
    }
  }
  return out;
}

function positionPx(axis: 'x' | 'y', position: number, canvas: CanvasSize): number {
  return (position / (axis === 'x' ? canvas.width : canvas.height)) * 100;
}
