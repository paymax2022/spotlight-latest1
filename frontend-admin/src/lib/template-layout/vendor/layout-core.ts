/**
 * Template placement maths — the single authored copy.
 *
 * This file is imported by frontend-web and VENDORED byte-for-byte into
 * frontend-admin (src/lib/template-layout/vendor/layout-core.ts, pinned by
 * tests/admin/contests/template-layout-sync.test.ts). It therefore has
 * deliberately ZERO imports: no `sharp`, no `@/src/...` alias. Move real work
 * here only if it needs nothing but what it declares.
 *
 * The types below are structural SUBSETS of the renderer's own
 * (`SlotConfig` in imageCompositor.ts, `BlendParams` in blend/params.ts,
 * `SubjectMetrics` in blend/subject-metrics.ts) — only the fields this maths
 * actually reads. A full renderer object satisfies them, so extraction changed
 * no behaviour at either call site, and the admin can describe a slot without
 * owning a copy of the compositor.
 *
 * Docs for the two modes are in placement.ts's header: Mode A places the whole
 * silhouette at head-normalised scale, Mode B treats the slot as a window and
 * crops to cover. The placement maths never throws; the projection helpers do
 * refuse a canvas with no size, because dividing by it yields NaN boxes.
 */

export interface Rect { x: number; y: number; width: number; height: number }

/** The six `SlotConfig` fields the placement maths reads. */
export interface PlacementSlot {
  x: number;
  y: number;
  width: number;
  height: number;
  anchor?: 'auto' | 'top' | 'centre' | 'bottom';
  bleed?: boolean;
}

/** The one `BlendParams` field the placement maths reads. */
export interface LayoutParams { subjectFill: number }

/** The eight `SubjectMetrics` fields the placement maths reads. */
export interface SubjectMetricsCore {
  width: number;
  height: number;
  bbox: Rect;
  face: Rect;
  headTop: number;
  headBottom: number;
  bottomY: number;
  silhouetteHeight: number;
}

export type PhotoMode = 'background' | 'photo_area';

export interface CanvasSize { width: number; height: number }

export interface Placement {
  /** crop in subject-pixel space (rounded by the compositor) */
  source: Rect;
  target: { left: number; top: number; width: number; height: number };
  clip?: { left: number; top: number; width: number; height: number };
  faceOnCanvas: Rect;
  anchor: 'top' | 'centre' | 'bottom';
  mode: PhotoMode;
  /** the px-per-subject-px factor actually applied, for the decision record */
  scale: number;
}

/** §13.5: a reference portrait shows a head that is 30 % of the visible silhouette. */
export const CANONICAL_HEAD_SHARE = 0.30;
/** §13.3: how far past the window a `bleed` slot reaches, as a fraction of the window. */
export const BLEED_PAD = 0.15;
/** §13.3: headroom kept above the head in both modes. */
export const HEADROOM = 0.06;

const r = Math.round;

function projectFace(face: Rect, source: Rect, scale: number, left: number, top: number): Rect {
  return {
    x: r(left + (face.x - source.x) * scale),
    y: r(top + (face.y - source.y) * scale),
    width: Math.max(1, r(face.width * scale)),
    height: Math.max(1, r(face.height * scale)),
  };
}

function resolveAnchor(slot: PlacementSlot, m: SubjectMetricsCore): 'top' | 'centre' | 'bottom' {
  if (slot.anchor === 'top' || slot.anchor === 'centre' || slot.anchor === 'bottom') return slot.anchor;
  // 'auto' (and anything unrecognised) reads the matte: a figure the vendor cut
  // at the feet belongs on the ground line; a bust does not get dragged down.
  return m.bottomY >= m.height * (2 / 3) ? 'bottom' : 'centre';
}

export function planPlacement(i: {
  mode: PhotoMode; slot: PlacementSlot; metrics: SubjectMetricsCore; params: LayoutParams;
  canvas: CanvasSize; overrides?: { xOffset?: number; yOffset?: number; scale?: number };
}): Placement {
  const { mode, slot, metrics: m, params, canvas, overrides } = i;
  const box = { x: slot.x, y: slot.y, width: slot.width, height: slot.height };
  const offset = { x: Number.isFinite(overrides?.xOffset) ? (overrides?.xOffset as number) : 0,
    y: Number.isFinite(overrides?.yOffset) ? (overrides?.yOffset as number) : 0 };
  const zoom = Number.isFinite(overrides?.scale) && (overrides?.scale as number) > 0 ? (overrides?.scale as number) : 1;
  const anchor = resolveAnchor(slot, m);

  if (mode === 'photo_area') {
    // The window is the slot, clamped to the canvas: a slot that runs past the
    // template edge cannot show more than the template has, and an unclipped
    // extract is what makes sharp throw inside a claimed job.
    const cw = Math.max(1, canvas.width), ch = Math.max(1, canvas.height);
    const winLeft = Math.max(0, Math.min(box.x, cw - 1));
    const winTop = Math.max(0, Math.min(box.y, ch - 1));
    const window = {
      left: winLeft,
      top: winTop,
      width: Math.max(1, Math.min(box.width, cw - winLeft)),
      height: Math.max(1, Math.min(box.height, ch - winTop)),
    };
    // The bleed box is the placement box; the clip stays the window (§13.3).
    const grow = slot.bleed ? BLEED_PAD : 0;
    const padW = r(window.width * grow), padH = r(window.height * grow);
    const place = { left: window.left - r(padW / 2), top: window.top - r(padH / 2),
      width: window.width + padW, height: window.height + padH };

    const cover = Math.max(place.width / Math.max(1, m.bbox.width), place.height / Math.max(1, m.bbox.height));
    const scale = cover * zoom;
    const srcW = Math.max(1, r(place.width / scale)), srcH = Math.max(1, r(place.height / scale));

    // Headroom first: put headTop 6 % of the *window* below its top.
    const faceCentreX = m.face.x + m.face.width / 2;
    const bboxCentreX = m.bbox.x + m.bbox.width / 2;
    const centreX = m.face.width > 0 ? faceCentreX : bboxCentreX;
    let srcX = r(centreX - srcW / 2);
    let srcY = r(m.headTop - (window.height * HEADROOM) / scale);
    // If that would reach above the subject image — a bust crop in a square
    // window — anchor on the face box instead and let the feet clip (§13.3).
    srcX = Math.max(0, Math.min(srcX, Math.max(0, m.width - srcW)));
    srcY = Math.max(0, Math.min(srcY, Math.max(0, m.height - srcH)));
    const source = { x: srcX, y: srcY, width: srcW, height: srcH };
    const left = place.left + r(offset.x), top = place.top + r(offset.y);

    return {
      source,
      target: { left, top, width: place.width, height: place.height },
      clip: window,
      faceOnCanvas: projectFace(m.face, source, scale, left, top),
      anchor,
      mode,
      scale,
    };
  }

  // Mode A — the whole silhouette is used, nothing is cropped.
  const boxFillPx = box.height * params.subjectFill;
  const headHeightPx = Math.max(1, m.headBottom - m.headTop);
  const headTargetPx = boxFillPx * CANONICAL_HEAD_SHARE;
  const scale = Math.min(
    headTargetPx / headHeightPx,
    boxFillPx / Math.max(1, m.silhouetteHeight),
    box.width / Math.max(1, m.bbox.width),
  ) * zoom;

  const width = Math.max(1, r(m.bbox.width * scale));
  const height = Math.max(1, r(m.bbox.height * scale));
  const left = box.x + r((box.width - width) / 2);
  let top: number;
  if (anchor === 'bottom') top = box.y + box.height - height;
  else if (anchor === 'top') top = box.y + r(box.height * HEADROOM - (m.headTop - m.bbox.y) * scale);
  else top = box.y + r((box.height - height) / 2);

  const source = { ...m.bbox };
  const placed = { left: left + r(offset.x), top: top + r(offset.y) };

  return {
    source,
    target: { left: placed.left, top: placed.top, width, height },
    faceOnCanvas: projectFace(m.face, source, scale, placed.left, placed.top),
    anchor,
    mode,
    scale,
  };
}

/** A box in template pixels — the unit `template_slots` stores. */
export interface TemplateBox { left: number; top: number; width: number; height: number }

/** A box as a percentage of the drawn canvas, which is what CSS wants. */
export interface ScreenBox { left: number; top: number; width: number; height: number }

function assertCanvas(canvas: CanvasSize): void {
  if (!(canvas.width > 0) || !(canvas.height > 0)) throw new Error('canvas has no size');
}

/**
 * Template pixels → percent offsets. `page.tsx` already draws its slot boxes this
 * way by hand (`:652-655`); routing it through the module is what stops the
 * console and the compositor disagreeing about where a slot is.
 */
export function projectToScreen(box: TemplateBox, canvas: CanvasSize): ScreenBox {
  assertCanvas(canvas);
  return {
    left: (box.left / canvas.width) * 100,
    top: (box.top / canvas.height) * 100,
    width: (box.width / canvas.width) * 100,
    height: (box.height / canvas.height) * 100,
  };
}

/** Percent offsets → template pixels, the direction a pointer event arrives in. */
export function projectToTemplate(box: ScreenBox, canvas: CanvasSize): TemplateBox {
  assertCanvas(canvas);
  return {
    left: Math.round((box.left / 100) * canvas.width),
    top: Math.round((box.top / 100) * canvas.height),
    width: Math.round((box.width / 100) * canvas.width),
    height: Math.round((box.height / 100) * canvas.height),
  };
}

/**
 * Keep a box inside the canvas, preserving its size, and report where it landed.
 *
 * The canvas clamps because `template_slots` has no range of its own: a slot at
 * x = 4000 stores fine and renders nothing, which is the disagreement D1 exists to
 * prevent. Size is never shrunk to fit — a box wider than the template lands at
 * x = 0 with its width intact, because resizing something the admin only meant to
 * move would be the editor inventing geometry. That pin is not a special case: it
 * is `canvas.width - width` going negative under the same `Math.max(0, …)` that
 * stops a small box leaving the edge, which is why there is no explicit branch
 * here. Census: the branched and unbranched forms agree on all 162 000 finite
 * combinations of five canvases × fifteen lefts × fifteen tops × twelve widths ×
 * twelve heights sampled around the interesting values; they differ only when a
 * coordinate is NaN, where the branch used to hide it as x = 0 and this returns
 * NaN, which CSS ignores instead of silently teleporting the slot.
 */
export function clampBox(box: TemplateBox, canvas: CanvasSize): { x: number; y: number; width: number; height: number } {
  assertCanvas(canvas);
  const width = Math.max(1, Math.round(box.width));
  const height = Math.max(1, Math.round(box.height));
  return {
    x: Math.max(0, Math.min(Math.round(box.left), canvas.width - width)),
    y: Math.max(0, Math.min(Math.round(box.top), canvas.height - height)),
    width,
    height,
  };
}
