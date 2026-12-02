# P3b-B1 — Slot Canvas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** an admin drags a template slot into place on the template and the saved render puts the cutout where the box was drawn.

**Architecture:** the compositor's geometry math is extracted into a zero-import `layout-core.ts`, vendored byte-identically into `frontend-admin` and pinned by a drift test; the canvas is a pure reducer (`select / pointerdown / pointermove / …`) rendered by a thin presentational component over the template image, with the server's real sharp composite as the backdrop, refreshed on gesture-end from a preview route that now accepts the **unsaved** draft geometry.

**Tech Stack:** React 19.3.1, Next 16.4.6 (app router, Route Handlers), TypeScript strict, vitest (node environment only — see Global Constraints), sharp, Supabase (`web-proxy` → `frontend-web`).

**Spec:** `docs/superpowers/specs/2026-11-29-contest-template-authoring-design.md` — decisions D1–D4, D10 and §3 items 2 refer to this PR. Read it before starting; the plan argues from it.

**Working tree:** `.worktrees/contest-template-canvas` on branch `feat/contest-template-canvas`, based on `e164c6c71` (the head of open PR #1189). `node_modules` is symlinked from the main checkout in both `frontend-admin/` and `frontend-web/`; gates do not run without it.

## Global Constraints

- **Do not merge.** Base branch `feat/contest-template-studio` is itself an open PR (#1189). Nothing in this plan merges, deploys, or writes an environment variable.
- **No new dependencies in `frontend-admin`.** Drag is pointer events (React 19 / Next 16 ship them; no dnd/gesture library exists in either app — censused).
- **Every new admin unit spec declares `// @vitest-environment node`** at the top. `frontend-admin/vitest.config.ts` defaults to jsdom and jsdom cannot start a worker here. Measured on this tree, `npx vitest run tests/admin` exits 1 with `Test Files 4 passed (4)`, `Tests 70 passed (70)`, `Errors 10 errors`, and each error reads:
  `Error: [vitest-pool]: Failed to start forks worker for test files …/tests/admin/openmic/beat-upload.test.tsx` caused by `TypeError: Cannot read properties of undefined (reading 'bind')` at `undici/lib/interceptor/decompress.js:78:30` (undici 8.12.3 binds `zlib.createZstdDecompress`, which needs Node ≥ 22.15; local Node is 22.14.0).
  The 4 survivors are precisely the ones with the pragma: `contest-template-upload-gate.spec.ts` (9), `contests/studio-sequence.test.ts` (7), `contests/template-studio-request.test.ts` (23), `contests/template-studio.test.tsx` (31).
- **Do not modify** `frontend-web/src/features/voting/components/ContestantImage.tsx` or any of the ten surfaces that use it; that file is the user's on another branch.
- **`supabase/migrations/` is not touched by this PR.** No schema change is needed: `snap_to_grid`/`grid_size` already exist (`20260405700000:126-127`).
- **Never write the shared local dev database** (`backend/.env DATABASE_URL` → localhost:54322) and never run `make migrate-reset` against it. Live proofs use a scratch database created on the same server and dropped in the same task.
- **TDD red-first.** Every task records the failing output before the implementation. The red goes in the PR body.
- **Gate commands are the repo's own:** `make tsc` (both frontends, `integration-verify.yml:186-187`), `cd frontend-admin && npm run type-check`, `cd frontend-web && npm run type-check`. A number quoted in a PR body must be one a command printed this session.
- **GitHub runner logs prefix every line** with `<timestamp>Z` plus ≥2 spaces: strip with `re.sub(r'^\S+Z\s*', '', text, flags=re.M)` after ANSI stripping before any `^`-anchored grep.

## File Structure

| File | Status | Responsibility |
|---|---|---|
| `frontend-web/src/lib/rendering/blend/layout-core.ts` | created | All placement maths, **zero imports**. The single authored copy. |
| `frontend-web/src/lib/rendering/blend/placement.ts` | modified | Keeps `resolvePhotoMode` (sharp-dependent), re-exports the core. |
| `frontend-web/tests/unit/photo-jobs/blend/layout-core.test.ts` | created | Import-free guard + projection round trip. |
| `scripts/sync-template-layout.sh` | created | Copies the core into the admin, byte for byte. |
| `frontend-admin/src/lib/template-layout/vendor/layout-core.ts` | created | The vendored copy. Never hand-edited. |
| `frontend-admin/src/lib/template-layout/vendor/README.md` | created | Provenance + "do not edit". |
| `frontend-admin/tests/admin/contests/template-layout-sync.test.ts` | created | `cmp` pin + import-free pin. |
| `frontend-admin/src/lib/template-layout/types.ts` | created | Editor state, actions, results. |
| `frontend-admin/src/lib/template-layout/editor.ts` | created | `reduceEditor` — the state machine. |
| `frontend-admin/src/lib/template-layout/snapping.ts` | created | Grid snap + alignment guides. |
| `frontend-admin/tests/admin/contests/{editor,snapping}.test.ts` | created | Interaction semantics. |
| `frontend-admin/src/lib/template-layout/keys.ts` | created (Task 9b) | `editorKeyAction(key, mods)` — the chord table, plus `NUDGE_PX`/`NUDGE_BIG_PX`. |
| `frontend-admin/tests/admin/contests/keys.test.ts` | created (Task 9b) | The map called directly: which keys it maps, which chords it must not claim. |
| `frontend-admin/app/admin/voting/templates/SlotCanvas.tsx` | created | Pointer listeners → actions; boxes ← projection; toolbar (`CANVAS_TOOLS`) and keydown routing (Task 9b). |
| `frontend-admin/tests/admin/contests/slot-canvas.test.tsx` | created | Static-markup assertions (`renderToStaticMarkup`). |
| `frontend-admin/tests/admin/contests/slot-canvas-mount.test.ts` | created (Task 9) | The page wires the canvas: source pins on the mount, the state prop and the gesture callback. |
| `frontend-admin/tests/admin/contests/template-studio-request.test.ts` | modified (Task 9) | `slotsJsonForPreview` must equal what `saveSlots` actually sends. |
| `frontend-admin/app/admin/voting/templates/page.tsx` | modified | Mounts the canvas in the slot editor (the `<SlotCanvas>` block) where the preview-only grid was; `queueCanvasPreview` coalesces a committed gesture into one preview. |
| `frontend-web/src/server/template-studio/slots.ts` | created | `validateSlots` + the row mapper, moved out of the PUT route unchanged. |
| `frontend-web/app/api/admin/voting/contest-templates/[templateId]/slots/route.ts` | modified | Imports them; PUT behaviour and every refusal sentence identical. |
| `frontend-web/tests/unit/voting/{template-studio-slots,preview-draft-slots}.test.ts` | created | The rules themselves, and which rows reach `buildPreview`. |
| `frontend-web/app/api/admin/voting/contest-templates/[templateId]/preview/route.ts` | modified | Accepts a `slotsJson` part and uses it as `slotRows`. |
| `frontend-web/src/server/template-studio/preview.ts` | unchanged | `PreviewInput.slotRows` already takes storage-shaped rows — no new override field. |
| `frontend-admin/src/services/contestTemplatesService.ts` | modified | `PreviewRequest.slotsJson`. |
| `frontend-web/tests/unit/photo-jobs/blend/canvas-lands.test.ts` | created | The sharp proof that a drawn box is a rendered box. |

---

### Task 1: Extract a zero-import `layout-core.ts`

**Files:**
- Create: `frontend-web/src/lib/rendering/blend/layout-core.ts`
- Modify: `frontend-web/src/lib/rendering/blend/placement.ts`
- Test: `frontend-web/tests/unit/photo-jobs/blend/layout-core.test.ts`

**Interfaces:**
- Consumes: `planPlacement`, `projectFace`, `resolveAnchor`, `CANONICAL_HEAD_SHARE`, `BLEED_PAD`, `HEADROOM`, `PhotoMode`, `CanvasSize`, `Placement` as they exist in `placement.ts:31-167`.
- Produces: the same names from `./layout-core`; `placement.ts` keeps exporting them (re-export) so the four modules that import it — `imageCompositor.ts`, `blend/composite.ts`, `blend/shadow.ts`, `blend/index.ts` — and its three specs (`placement.test.ts`, `shadow.test.ts`, `tests/unit/rendering/compositor-blend.test.ts`) need no edit. Task 2 adds `projectToScreen` here.

- [ ] **Step 0: Confirm the baseline before editing anything**

Every later "no regressions" claim in this plan is a comparison, so the numbers have to be on the record first.

```bash
cd frontend-web && npx vitest run tests/unit/photo-jobs tests/unit/voting 2>&1 | tail -8
cd frontend-admin && npx vitest run tests/admin 2>&1 | tail -8
```

Captured on `30b0bc1cc` with the symlinked `node_modules`. The admin command exits 1 — that is the 10 worker-start errors from Global Constraints, not a broken branch:

| Suite | Test Files | Tests | Errors |
|---|---|---|---|
| web `tests/unit/photo-jobs tests/unit/voting` | 90 passed, 1 skipped (91) | 872 passed, 1 skipped, 1 todo (874) | 0 |
| admin `tests/admin` | 4 passed (4) | 70 passed (70) | 10 |

The acceptance rule for every admin task is *"the same 4 survivors plus my new files, and the same 10 worker-start errors and no more"*. For web it is *"872 passed or more, 0 failed"*. Never write "admin tests pass" in a PR body; write the two counts.

If the admin tail instead shows assertion failures inside the passing set, stop and investigate before Task 2: the branch is not the baseline this plan was written against.

- [ ] **Step 1: Write the failing test**

Create `frontend-web/tests/unit/photo-jobs/blend/layout-core.test.ts`:

```typescript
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
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend-web && npx vitest run tests/unit/photo-jobs/blend/layout-core.test.ts`
Expected: FAIL — `Error: Cannot find package '@/src/lib/rendering/blend/layout-core' imported from …/layout-core.test.ts`, `Test Files 1 failed (1)`, `Tests no tests` (measured wording: vitest says *package*, not *module*, because the alias is unresolved rather than the file missing).

- [ ] **Step 3: Create the core by moving the maths**

Create `frontend-web/src/lib/rendering/blend/layout-core.ts`. Copy `placement.ts:31-167` verbatim — the types, the three constants, `projectFace`, `resolveAnchor`, `planPlacement` — with only these changes: the four `import` lines are dropped, and the four external types become local structural subsets (real `SlotConfig` / `BlendParams` / `SubjectMetrics` values stay assignable, which is why no call site changes):

```typescript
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
 * crops to cover. Nothing here throws.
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
```

then the moved `projectFace`, `resolveAnchor` and `planPlacement` bodies **unchanged character for character** from `placement.ts:64-167`, with `planPlacement`'s parameter type reading `metrics: SubjectMetricsCore; params: LayoutParams` instead of the imported names.

- [ ] **Step 4: Reduce `placement.ts` to the probe plus a re-export**

Replace `placement.ts:26-167` (imports, types, constants, `projectFace`, `resolveAnchor`, `planPlacement`) with:

```typescript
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
```

Keep `resolvePhotoMode` (`:169-206`) exactly as it is; its parameter type `PlacementSlot` now comes from the core.

Two import lines came out of that block during implementation, because both were dead the moment the maths left: `import type { SlotConfig } from '@/src/lib/rendering/imageCompositor'` was referenced **only** by the `type PlacementSlot = SlotConfig` alias that moved (the census is in `layout-core.ts:99-101`'s comment — nothing outside this file imported `SlotConfig` *from* `placement.ts`, and the eleven other `SlotConfig` importers name `imageCompositor` directly), and `CanvasSize`/`Placement` were named by no surviving signature. `export *` carries every core name to every consumer regardless, so nothing downstream notices.

- [ ] **Step 5: Run the new test and the three existing specs**

Run: `cd frontend-web && npx vitest run tests/unit/photo-jobs/blend/layout-core.test.ts tests/unit/photo-jobs/blend/placement.test.ts tests/unit/photo-jobs/blend/shadow.test.ts tests/unit/rendering/compositor-blend.test.ts`
Expected: all PASS. `placement.test.ts` passing **unedited** is the extraction's regression proof — note the count it reports and keep it for the PR body.

- [ ] **Step 6: Type-check both frontends**

Run: `make tsc`
Expected: no `error TS`. If `imageCompositor.ts` complains that `Placement` is ambiguous between its own import and the star re-export, convert its import to the explicit path `./layout-core` — do not delete the re-export.

- [ ] **Step 7: Commit**

```bash
git add frontend-web/src/lib/rendering/blend/layout-core.ts \
        frontend-web/src/lib/rendering/blend/placement.ts \
        frontend-web/tests/unit/photo-jobs/blend/layout-core.test.ts
git commit -m "refactor(photos): split the placement maths into a zero-import layout core

placement.ts cannot be reused by the admin console: it imports sharp (:26) and
three @/src/... paths (:27-29). The maths moves to layout-core.ts with no imports
and structurally-narrowed parameter types, and placement.ts re-exports it, so the
four modules that import placement.ts and its three specs are all untouched."
```

---

### Task 2: `projectToScreen` and `projectToTemplate` — the canvas coordinate contract

**Files:**
- Modify: `frontend-web/src/lib/rendering/blend/layout-core.ts` (append)
- Test: `frontend-web/tests/unit/photo-jobs/blend/layout-core.test.ts` (extend)

**Interfaces:**
- Consumes: `CanvasSize` from Task 1.
- Produces: `ScreenBox` (percentages), `projectToScreen(box: TemplateBox, canvas: CanvasSize): ScreenBox`, `projectToTemplate(box: ScreenBox, canvas: CanvasSize): TemplateBox`. Task 4's reducer and Task 8's component both call these; the admin gets them through the vendored copy in Task 3.

- [ ] **Step 1: Write the failing test**

Append to `layout-core.test.ts`:

```typescript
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
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend-web && npx vitest run tests/unit/photo-jobs/blend/layout-core.test.ts`
Expected: FAIL — 5 failed, 2 passed. Every new case calls `core.projectToScreen`, which does not exist yet, so each reports `TypeError: core.projectToScreen is not a function`; the two vendorable cases from Task 1 stay green.

- [ ] **Step 3: Implement the projection**

Append to `layout-core.ts`. Percentages, not pixels, because the console draws the template at whatever width the layout gives it (the templates page puts the editor in a fixed-px wrapper and lets the
frame fill it) and a drag must survive a window resize:

```typescript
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd frontend-web && npx vitest run tests/unit/photo-jobs/blend/layout-core.test.ts`
Expected: PASS, 7 tests (Task 1's 2 + the 5 projection cases here). Report the number the run prints; a different count means the block above was not transcribed as written.

- [ ] **Step 5: Commit**

```bash
git add frontend-web/src/lib/rendering/blend/layout-core.ts frontend-web/tests/unit/photo-jobs/blend/layout-core.test.ts
git commit -m "feat(photos): add the template<->screen projection the canvas needs

Percentages rather than pixels so a drag is resolution-independent, with a
round-trip test: the box an admin draws and the box the compositor fills are the
same numbers, which is the whole claim of D1."
```

---

### Task 3: Vendor the core into `frontend-admin` and pin the copy

**Files:**
- Create: `scripts/sync-template-layout.sh`
- Create: `frontend-admin/src/lib/template-layout/vendor/layout-core.ts` (by the script)
- Create: `frontend-admin/src/lib/template-layout/vendor/README.md`
- Test: `frontend-admin/tests/admin/contests/template-layout-sync.test.ts`

**Interfaces:**
- Consumes: `frontend-web/src/lib/rendering/blend/layout-core.ts`.
- Produces: `@/lib/template-layout/vendor/layout-core` importable from admin code (the service's `@` alias resolves to `frontend-admin/src`). Task 4 onward imports it, never a hand-written copy.

- [ ] **Step 1: Write the failing test**

Create `frontend-admin/tests/admin/contests/template-layout-sync.test.ts`:

```typescript
// @vitest-environment node
/**
 * The vendored geometry module must be the file frontend-web runs.
 *
 * There is no shared package in this repo that both deployed images can import:
 * each app is built from its own Railway Docker context (frontend-web/Dockerfile:6
 * copies package*.json, :33 copies `.`), so the console's copy is produced by
 * scripts/sync-template-layout.sh and this test is what keeps it honest. A
 * byte difference means the admin is drawing a slot the server will not place,
 * and the admin's geometry is exactly the thing P3 could not show visually.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const AUTHORED = resolve(__dirname, '../../../../frontend-web/src/lib/rendering/blend/layout-core.ts');
const VENDORED = resolve(__dirname, '../../../src/lib/template-layout/vendor/layout-core.ts');

describe('vendored layout-core', () => {
  it('exists', () => {
    expect(() => readFileSync(VENDORED, 'utf8')).not.toThrow();
  });

  it('is byte-identical to the file the compositor runs', () => {
    expect(readFileSync(VENDORED, 'utf8')).toBe(readFileSync(AUTHORED, 'utf8'));
  });

  it('imports nothing, so the copy cannot reference a module the admin lacks', () => {
    const source = readFileSync(VENDORED, 'utf8');
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\brequire\(/);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend-admin && npx vitest run tests/admin/contests/template-layout-sync.test.ts`
Expected: FAIL — "exists" fails with `ENOENT ... vendor/layout-core.ts`, and the other two cannot read the file.

- [ ] **Step 3: Write the sync script**

Create `scripts/sync-template-layout.sh`:

```bash
#!/usr/bin/env bash
# Copy the authored geometry module into the admin console, byte for byte.
#
# WHY A COPY AND NOT AN IMPORT: frontend-web and frontend-admin are separate
# Railway services built from separate Docker contexts (frontend-web/Dockerfile:6,33),
# so a repo-root shared/ would exist in neither image. The alternative is a
# deploy-config change the owner has not asked for. One file is authored
# (frontend-web/src/lib/rendering/blend/layout-core.ts); this script moves it,
# and frontend-admin/tests/admin/contests/template-layout-sync.test.ts fails the
# build if the copy drifts. Edit the source, re-run this, commit both.
#
# `cmp` at the end so a silent partial write is a loud failure.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$root/frontend-web/src/lib/rendering/blend/layout-core.ts"
dst_dir="$root/frontend-admin/src/lib/template-layout/vendor"
dst="$dst_dir/layout-core.ts"

[ -f "$src" ] || { echo "sync-template-layout: missing $src" >&2; exit 1; }
mkdir -p "$dst_dir"
cp "$src" "$dst"
cmp "$src" "$dst"
echo "sync-template-layout: copied $(wc -l < "$dst" | tr -d ' ') lines to ${dst#"$root/"}"
```

Create `frontend-admin/src/lib/template-layout/vendor/README.md`:

```markdown
# vendor/ — copies, not sources

| File | Authored at | Sync command |
|---|---|---|
| `layout-core.ts` | `frontend-web/src/lib/rendering/blend/layout-core.ts` | `scripts/sync-template-layout.sh` |

Do not edit a file in this directory: the drift pin
(`tests/admin/contests/template-layout-sync.test.ts`) compares it byte for byte
against the source the compositor runs, and CI `frontend-admin (type-check)` is
not where that failure should be explained. Edit the source, run the sync
script, commit both halves together.

Why a copy at all: each frontend is its own Railway Docker build context, so a
shared repo-root package would ship in neither image.
```

- [ ] **Step 4: Run the sync, then the test**

Run: `bash scripts/sync-template-layout.sh && cd frontend-admin && npx vitest run tests/admin/contests/template-layout-sync.test.ts`
Expected: the script prints `copied <n> lines to frontend-admin/src/lib/template-layout/vendor/layout-core.ts`, then 3 tests PASS. Recorded value: **214 lines**, and `shasum -a 256` of both files matches (`bc638a5f…` at the time of writing).

Count the `../` segments against the test file's own directory, not against memory: from `frontend-admin/tests/admin/contests`, three ups reach `frontend-admin` (so `VENDORED` is `../../../src/…`) and **four** reach the repo root (so `AUTHORED` is `../../../../frontend-web/…`). A fifth up resolves above the worktree, and because every case in this file reads `VENDORED` first, that mistake stays invisible until the drift comparison is the one that fails.

Then the whole admin suite, because a file under `src/` is now inside both apps' compile and test reach: `npx vitest run tests/admin` must show **my new file plus the four survivors** — measured 5 files / 73 tests (70 + 3) with the same 10 `Failed to start forks worker` errors and exit code 1, which is that suite's pre-existing state. An 11th error means a pragma is missing; `npm run type-check` stays rc=0.

- [ ] **Step 5: Prove the pin actually pins (mutation check)**

Run from the repo root:

```bash
printf '\n// drift\n' >> frontend-admin/src/lib/template-layout/vendor/layout-core.ts
(cd frontend-admin && npx vitest run tests/admin/contests/template-layout-sync.test.ts) 2>&1 | sed -e 's/\x1b\[[0-9;]*m//g' | grep -E '✓|×|Tests  '
bash scripts/sync-template-layout.sh
shasum -a 256 frontend-web/src/lib/rendering/blend/layout-core.ts frontend-admin/src/lib/template-layout/vendor/layout-core.ts
```

Expected: `× is byte-identical to the file the compositor runs` while mutated — the other two cases stay green, because a comment is not an import. Paste the red into the PR body.

Restore with the sync script, not `git checkout --`: the copy is **untracked until Step 6 commits it**, so `git checkout -- <path>` exits `1` with `pathspec … did not match any file` and the `// drift` line stays in the file. The shasum pair above is the proof the restore happened, and it is the same proof the script's own `cmp` gives.

- [ ] **Step 6: Commit**

```bash
git add scripts/sync-template-layout.sh \
        frontend-admin/src/lib/template-layout/vendor/ \
        frontend-admin/tests/admin/contests/template-layout-sync.test.ts
git commit -m "feat(contest-studio): vendor the layout core into the admin, pinned by a drift test

No shared package can reach both deployed images — each frontend builds from its
own Railway Docker context — so the geometry module is copied by a script and
byte-compared in CI. Mutation-checked: appending one comment line turns the pin
red. The module has no imports, which is what makes a copy safe at all."
```

---

### Task 4: Editor state, selection, and drag-move

**Files:**
- Create: `frontend-admin/src/lib/template-layout/types.ts`
- Create: `frontend-admin/src/lib/template-layout/editor.ts`
- Test: `frontend-admin/tests/admin/contests/editor.test.ts`

**Interfaces:**
- Consumes: `clampBox`, `CanvasSize` from `./vendor/layout-core` (Task 2/4 supply them); `TemplateSlotInput` (= `Omit<TemplateSlot,'id'>`, `contestTemplatesService.ts:57`) whose geometry fields are `x`, `y`, `width`, `height`, `rotation`, `scale`, `zIndex`, `snapToGrid`, `gridSize`, camelCase. The reducer takes deltas in **template pixels**, so it never imports a projection function — the component (Task 8) converts pointer pixels with `projectToTemplate`.
- Produces: `EditorState`, `EditorAction`, `reduceEditor(state, action): EditorState`, `initialEditor(slots, canvas)`, `selectedKeys(state)`. Task 5-7 extend the action union; Task 8 dispatches these; Task 9 maps committed slots back to `SlotDraft`.

- [ ] **Step 1: Write the failing test**

Create `frontend-admin/tests/admin/contests/editor.test.ts`:

```typescript
// @vitest-environment node
/**
 * The canvas's interactions, asserted without a DOM.
 *
 * `frontend-admin/vitest.config.ts` defaults to jsdom, and jsdom cannot start a
 * worker on this repo's Node (undici 8.12.3 binds zlib.createZstdDecompress at
 * module load; Node 22.14.0 has no such function) — 10 of 14 files in tests/admin
 * die for that reason. So the interaction logic lives here as a reducer and the
 * component is a listener that calls it. Every behaviour the "full editor"
 * promises is a function call in this file.
 */
import { describe, expect, it } from 'vitest';
import { initialEditor, reduceEditor, selectedKeys } from '@/lib/template-layout/editor';
import type { EditorSlot } from '@/lib/template-layout/types';

const canvas = { width: 1080, height: 1350 };

function slot(over: Partial<EditorSlot> = {}): EditorSlot {
  return {
    _key: 'a', id: '11111111-1111-4111-8111-111111111111', slotName: 'Contestant',
    slotType: 'contestant', slotOrder: 0,
    x: 100, y: 200, width: 300, height: 400,
    rotation: 0, zIndex: 0, scale: 1, cropMode: 'cover', borderRadius: 0, opacity: 1,
    imageUrl: null, anchor: 'auto', bleed: false, faceProtect: true,
    snapToGrid: false, gridSize: 10, locked: false,
    ...over,
  };
}

const start = () => initialEditor([slot(), slot({ _key: 'b', id: '22222222-2222-4222-8222-222222222222', x: 600, y: 600 })], canvas);

describe('selection', () => {
  it('starts with nothing selected', () => {
    expect(selectedKeys(start())).toEqual([]);
  });

  it('select replaces the set', () => {
    expect(selectedKeys(reduceEditor(start(), { type: 'select', key: 'b' }))).toEqual(['b']);
  });

  it('select with additive true unions', () => {
    const two = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'select', key: 'b', additive: true });
    expect(selectedKeys(two)).toEqual(['a', 'b']);
  });

  it('refuses to select a key that is not on the canvas', () => {
    expect(selectedKeys(reduceEditor(start(), { type: 'select', key: 'nope' }))).toEqual([]);
  });
});

describe('drag-move', () => {
  it('moves only the selection, in template pixels', () => {
    const s = reduceEditor(
      reduceEditor(start(), { type: 'select', key: 'a' }),
      { type: 'drag', delta: { left: 27, top: -40 } },
    );
    expect([s.slots[0].x, s.slots[0].y]).toEqual([127, 160]);
    expect([s.slots[1].x, s.slots[1].y]).toEqual([600, 600]);
  });

  it('clamps to the canvas: a slot cannot leave the template it will be rendered onto', () => {
    const s = reduceEditor(
      reduceEditor(start(), { type: 'select', key: 'a' }),
      { type: 'drag', delta: { left: 5000, top: 5000 } },
    );
    expect(s.slots[0].x).toBe(canvas.width - s.slots[0].width);
    expect(s.slots[0].y).toBe(canvas.height - s.slots[0].height);
  });

  it('moves every selected slot by the same delta', () => {
    const s = reduceEditor(
      reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'select', key: 'b', additive: true }),
      { type: 'drag', delta: { left: -50, top: 10 } },
    );
    expect([s.slots[0].x, s.slots[1].x]).toEqual([50, 550]);
  });

  it('refuses a locked slot and says which rule stopped it', () => {
    const base = initialEditor([slot({ locked: true })], canvas);
    const s = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'drag', delta: { left: 30, top: 30 } });
    expect([s.slots[0].x, s.slots[0].y]).toEqual([100, 200]);
    expect(s.refusal).toEqual({ key: 'a', reason: expect.stringContaining('read-only') });
  });

  it('ignores a drag with nothing selected', () => {
    const s = reduceEditor(start(), { type: 'drag', delta: { left: 30, top: 30 } });
    expect(s.slots).toEqual(start().slots);
    expect(s.refusal).toBeNull();
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend-admin && npx vitest run tests/admin/contests/editor.test.ts`
Expected: FAIL — cannot resolve `@/lib/template-layout/editor`. Measured wording is `Error: Cannot find package '@/lib/template-layout/editor' imported from …/editor.test.ts` with `Test Files 1 failed (1)` and `Tests no tests`; Vite says "package" even though `@` is an alias that does work here (`template-studio-request.test.ts:41` imports `@/services/…` and passes), so do not chase the alias.

Two things this step had to fix in the plan text, both found by running rather than reading:

- The block used to also import `MIN_SLOT_PX` and `SCALE_BOUNDS` from `types.ts`. Neither name exists until Task 5 Step 3, and nothing in these nine cases uses them. The import would not have failed the run (esbuild erases a named import to `undefined`) and would not have failed `npm run type-check` either, because `frontend-admin/tsconfig.json` excludes `**/*.test.ts` — it would simply have been dead code that reads like a dependency. Task 5 adds the import with the cases that need it.
- `expect(s.refusal).toEqual({ key: 'a', reason: 'locked' })` contradicted Step 4, which sets `reason` to the sentence `a published template is read-only until a new version is drafted`. The field is the sentence (`EditorState.refusal` is documented as what the console shows verbatim), so the assertion now pins the shape with `toEqual` and the content with `expect.stringContaining('read-only')` — the same predicate Task 5's resize case uses.

- [ ] **Step 3: Write the types**

Create `frontend-admin/src/lib/template-layout/types.ts`:

```typescript
/**
 * The canvas's data model.
 *
 * `EditorSlot` is `TemplateSlotInput` (services/contestTemplatesService.ts:57,
 * i.e. `Omit<TemplateSlot, 'id'>`) plus a stable React key, the server row id when
 * one exists, and the one fact the server knows and the client's draft does not:
 * whether the row is editable. `id` is optional because `newDraft` in page.tsx
 * creates a slot with no row to point at; `SlotDraft` in page.tsx already models
 * exactly this, so committing a drag is a field copy, not a translation.
 */
import type { TemplateSlotInput } from '@/services/contestTemplatesService';
import type { CanvasSize } from './vendor/layout-core';

export type EditorSlot = TemplateSlotInput & {
  /** Present on a saved row, absent on one the admin just added. */
  id?: string;
  /** `slotDrafts` already keys drafts this way (`SlotDraft._key`); reused, not reinvented. */
  _key: string;
  /** A published row is read-only by studio rule D6 — the canvas must say so, not move it. */
  locked: boolean;
  /** Resize keeps width/height in ratio when set (Task 5). */
  aspectLock?: boolean;
};

/**
 * What the page stores after a gesture: an `EditorSlot` minus the two fields the
 * canvas invented. Structurally identical to `SlotDraft`
 * (`TemplateSlotInput & { id?: string; _key: string }`, the `SlotDraft` alias), so
 * `setSlotDrafts(commitEditor(next))` type-checks without `editor.ts` importing a
 * type that lives inside a route component.
 */
export type CommittedSlot = Omit<EditorSlot, 'locked' | 'aspectLock'>;

export interface EditorState {
  slots: EditorSlot[];
  canvas: CanvasSize;
  /** Selection order is the order it was made; the last entry is the anchor. */
  selection: string[];
  /** The rule that stopped the last gesture, for the console to show verbatim. */
  refusal: { key: string; reason: string } | null;
  /** Counts committed gestures; drives the backdrop refresh. */
  revision: number;
}

export type EditorAction =
  | { type: 'select'; key: string | null; additive?: boolean }
  | { type: 'drag'; delta: { left: number; top: number } };
```

- [ ] **Step 4: Write the reducer**

Create `frontend-admin/src/lib/template-layout/editor.ts`:

```typescript
/**
 * The slot canvas, as a function.
 *
 * Every interaction the editor promises is a case here, which is what makes it
 * testable: frontend-admin has no DOM in tests (see editor.test.ts's header), so
 * an implementation that lived in pointer handlers could not be gated by
 * anything. The component in app/admin/voting/templates/SlotCanvas.tsx converts
 * events into actions and draws `projectToScreen` output; it holds no logic.
 *
 * Units: slots are template pixels (what `template_slots` stores), deltas are
 * already converted from the pointer by projectToTemplate, so a resize of the
 * preview column changes nothing here.
 */
import { clampBox } from './vendor/layout-core';
import type { EditorAction, EditorSlot, EditorState } from './types';
import type { CanvasSize } from './vendor/layout-core';

export function initialEditor(slots: EditorSlot[], canvas: CanvasSize): EditorState {
  return { slots, canvas, selection: [], refusal: null, revision: 0 };
}

export function selectedKeys(state: EditorState): string[] {
  return state.selection;
}

export function reduceEditor(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'select': {
      if (action.key === null) return { ...state, selection: [], refusal: null };
      if (!state.slots.some((s) => s._key === action.key)) return { ...state, selection: [] };
      const next = action.additive
        ? (state.selection.includes(action.key)
          ? state.selection.filter((k) => k !== action.key)
          : [...state.selection, action.key])
        : [action.key];
      return { ...state, selection: next, refusal: null };
    }

    case 'drag': {
      if (state.selection.length === 0) return state;
      const blocked = state.slots.find((s) => state.selection.includes(s._key) && s.locked);
      if (blocked) {
        return { ...state, refusal: { key: blocked._key, reason: 'a published template is read-only until a new version is drafted' } };
      }
      const slots = state.slots.map((s) => {
        if (!state.selection.includes(s._key)) return s;
        const c = clampBox(
          { left: s.x + action.delta.left, top: s.y + action.delta.top, width: s.width, height: s.height },
          state.canvas,
        );
        return { ...s, x: c.x, y: c.y, width: c.width, height: c.height };
      });
      return { ...state, slots, refusal: null, revision: state.revision + 1 };
    }
  }
}
```

`clampBox` takes `TemplateBox` (`{left,top,width,height}`, the projected screen shape) and returns `{ x, y, width, height }` — the unit `template_slots` stores — because the clamping question is asked in screen space and answered in storage space, and that conversion is the interesting part. Step 5 adds it to the core.

- [ ] **Step 5: Add `clampBox` to the authored core, then re-sync**

Append to `frontend-web/src/lib/rendering/blend/layout-core.ts` (authored copy first, then the vendored one, in that order — the drift test is what makes that order safe):

```typescript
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
```

This is one branch shorter than the draft in the first revision of this plan, which read
`const x = width >= canvas.width ? 0 : Math.max(0, Math.min(…))`. Trying to mutation-test
that branch is what showed it was redundant: with the branch deleted, `clampBox` returned
the same `{x, y, width, height}` for every finite input in the census above. The branch was
also the only place a NaN coordinate could have been silently rewritten to `0`, which is the
kind of disagreement D1 exists to prevent — so a third `clampBox` case now asserts the NaN
propagation instead.

Also append three `clampBox` cases to **the web core spec**, not the admin reducer spec —
`clampBox` is authored in the core, and the reducer only exercises its `Math.max(0, …)` side:

```typescript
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
```

Measured here: 10 tests pass in `layout-core.test.ts`, and deleting the `Math.max(0, …)`
around the `y` term turns "keeps the size and pulls the origin back inside" red
(`1 failed | 8 passed`) while the other eight stay green — so the clamp is asserted, not
assumed. The `Math.max(1, …)` size floor is the one branch with no case: nothing produces a
zero-width slot, because `MIN_SLOT_PX` (Task 5) keeps the editor above 12 px.

Run: `bash scripts/sync-template-layout.sh`
Expected: prints the new line count. Measured: **242 lines**.

- [ ] **Step 6: Run the test to verify it passes**

Run: `cd frontend-admin && npx vitest run tests/admin/contests/editor.test.ts && npx vitest run tests/admin/contests/template-layout-sync.test.ts`
Expected: editor PASS (9 tests), sync PASS (3 tests).

- [ ] **Step 7: Commit**

```bash
git add frontend-web/src/lib/rendering/blend/layout-core.ts \
        frontend-admin/src/lib/template-layout/ frontend-admin/tests/admin/contests/editor.test.ts
git commit -m "feat(contest-studio): editor reducer with selection, drag-move and canvas clamping

Interaction logic lives in a pure reducer because frontend-admin has no DOM in
tests here; the component will be a listener. clampBox is authored in the shared
core so the console cannot invent its own arithmetic — but note what it is NOT:
nothing on the server calls it today. template_slots has no range CHECK and
validateSlots requires only finite numbers, so an out-of-canvas slot still stores
and still renders as empty ink. The clamp is an editor guard rail, and giving the
writer the same bound is a deferred item, not a claim of this commit."
```

---

### Task 5: Resize handles, aspect lock, rotate, scale

**Files:**
- Modify: `frontend-admin/src/lib/template-layout/editor.ts` (new cases)
- Modify: `frontend-admin/src/lib/template-layout/types.ts` (new actions)
- Test: `frontend-admin/tests/admin/contests/editor.test.ts` (new describes)

**Interfaces:**
- Consumes: `clampBox` (Task 4 Step 5), `EditorSlot` (Task 4 Step 3, including the `aspectLock?: boolean` field it already declares).
- Produces: type `HandleId`, actions `resize { handle, delta }`, `setRotation { degrees, snap }`, `setScale { scale }`, `setAspectLock { key, locked }`, plus exported constants `MIN_SLOT_PX = 12` and `SCALE_BOUNDS = { min: 0.5, max: 2 }` from `types.ts`. Task 8 renders one handle div per `HandleId`.

- [ ] **Step 1: Write the failing tests**

Append to `editor.test.ts`, and add `import { MIN_SLOT_PX, SCALE_BOUNDS } from '@/lib/template-layout/types';`
to that file's import block — Task 4 deliberately left it out because nothing there used it,
so the five cases below that read `MIN_SLOT_PX` and `SCALE_BOUNDS.max` arrive with it.

```typescript
describe('resize', () => {
  const sel = () => reduceEditor(start(), { type: 'select', key: 'a' });

  it('grows width and height from the bottom-right handle', () => {
    const s = reduceEditor(sel(), { type: 'resize', handle: 'se', delta: { left: 40, top: 50 } });
    expect([s.slots[0].width, s.slots[0].height]).toEqual([340, 450]);
    expect([s.slots[0].x, s.slots[0].y]).toEqual([100, 200]);
  });

  it('moves the origin when resizing from the left or top edge', () => {
    const s = reduceEditor(sel(), { type: 'resize', handle: 'nw', delta: { left: 30, top: 20 } });
    expect([s.slots[0].x, s.slots[0].y]).toEqual([130, 220]);
    expect([s.slots[0].width, s.slots[0].height]).toEqual([270, 380]);
  });

  it('never inverts: a handle dragged past the opposite edge stops at the minimum', () => {
    const s = reduceEditor(sel(), { type: 'resize', handle: 'se', delta: { left: -1000, top: -1000 } });
    expect(s.slots[0].width).toBe(MIN_SLOT_PX);
    expect(s.slots[0].height).toBe(MIN_SLOT_PX);
  });

  it('keeps the aspect ratio when aspectLock is on', () => {
    const withLock = reduceEditor(sel(), { type: 'setAspectLock', key: 'a', locked: true });
    const s = reduceEditor(withLock, { type: 'resize', handle: 'se', delta: { left: 100, top: 0 } });
    // 300x400 at 100 px more width → 400 x 533.33 rounded, because height follows width.
    expect(s.slots[0].width).toBe(400);
    expect(s.slots[0].height).toBe(533);
  });

  it('refuses to resize a locked slot', () => {
    const base = initialEditor([slot({ locked: true })], canvas);
    const s = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'resize', handle: 'se', delta: { left: 10, top: 10 } });
    expect([s.slots[0].width, s.slots[0].height]).toEqual([300, 400]);
    expect(s.refusal?.reason).toContain('read-only');
  });
});

describe('rotate and scale', () => {
  it('stores degrees as given', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setRotation', degrees: 12 });
    expect(s.slots[0].rotation).toBe(12);
  });

  it('snaps to the nearest 15° when asked, which is what Shift does', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setRotation', degrees: 22, snap: 15 });
    expect(s.slots[0].rotation).toBe(15);
    const up = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setRotation', degrees: 23, snap: 15 });
    expect(up.slots[0].rotation).toBe(30);
  });

  it('keeps rotation inside 0-359 so the numeric field and the row agree', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setRotation', degrees: 370 });
    expect(s.slots[0].rotation).toBe(10);
  });

  it('clamps scale to the editor bounds, since the column and the writer impose none', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setScale', scale: 9 });
    expect(s.slots[0].scale).toBe(SCALE_BOUNDS.max);
    const small = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setScale', scale: 0.1 });
    expect(small.slots[0].scale).toBe(SCALE_BOUNDS.min);
  });

  it('refuses both on a locked slot', () => {
    const base = initialEditor([slot({ locked: true })], canvas);
    const s = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'setScale', scale: 1.5 });
    expect(s.slots[0].scale).toBe(1);
    expect(s.refusal?.key).toBe('a');
  });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd frontend-admin && npx vitest run tests/admin/contests/editor.test.ts`
Expected: FAIL — unknown action types (the reducer's `switch` has no case; TypeScript also rejects the new action literals in `types.ts`).

- [ ] **Step 3: Extend the action union**

In `types.ts`, append to the union and add the handle type:

```typescript
export type HandleId = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/**
 * `template_slots` has no range on either number: `scale NUMERIC NOT NULL DEFAULT 1`
 * carries no CHECK (20260405700000:121) and `validateSlots` only requires a finite
 * number (`validateSlots`'s `numericFields` loop in `src/server/template-studio/slots.ts`,
 * which Task 10 cut out of the PUT route). So these are the editor's own guard rails,
 * chosen from what the renderer does with the value: `imageCompositor.ts:237` sizes the
 * box as `slot.width * slot.scale` on its no-placement path, so an unbounded value
 * composites a mostly-empty image and a zero or negative one a zero-area image. The only
 * positivity test in the pipeline guards a different value — `planPlacement` falls back to
 * 1 when the blend request's `overrides.scale` is not finite or not `> 0`
 * (layout-core.ts:99). 12 px is the smallest box a handle grab survives at.
 *
 * `SCALE_BOUNDS` bites only on a dispatched `setScale`, and nothing dispatches one: the
 * `scale` input in the slot's numeric field grid calls `updateSlot`, which writes the
 * draft with no range check. Wiring that field through the reducer is in Deferred.
 */
export const MIN_SLOT_PX = 12;
export const SCALE_BOUNDS = { min: 0.5, max: 2 } as const;
```

```typescript
export type EditorAction =
  | { type: 'select'; key: string | null; additive?: boolean }
  | { type: 'drag'; delta: { left: number; top: number } }
  | { type: 'resize'; handle: HandleId; delta: { left: number; top: number } }
  | { type: 'setRotation'; degrees: number; snap?: number }
  | { type: 'setScale'; scale: number }
  | { type: 'setAspectLock'; key: string; locked: boolean };
```

`aspectLock` is declared on `EditorSlot` in Task 4 and is deliberately **not** a column: the `template_slots` table has no aspect constraint, so the lock must not pretend to persist. It lives in state so the handle math can read it, and `toDraft` (Task 9) drops it. `setAspectLock` does not bump `revision` — nothing that the renderer draws changed.

- [ ] **Step 4: Implement the cases**

In `editor.ts`, add above the closing brace of `reduceEditor`. The shared guard is one helper so a locked slot is refused identically by every geometry action:

```typescript
import { MIN_SLOT_PX, SCALE_BOUNDS } from './types';

/** One sentence for one rule, reused by every geometry action. */
function refusalFor(state: EditorState): EditorState | null {
  const blocked = state.slots.find((s) => state.selection.includes(s._key) && s.locked);
  return blocked
    ? { ...state, refusal: { key: blocked._key, reason: 'a published template is read-only until a new version is drafted' } }
    : null;
}

    case 'setAspectLock':
      return {
        ...state,
        slots: state.slots.map((s) => (s._key === action.key ? { ...s, aspectLock: action.locked } : s)),
      };

    case 'resize': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return guarded;
      const slots = state.slots.map((s) => {
        if (!state.selection.includes(s._key)) return s;
        let left = s.x, top = s.y, width = s.width, height = s.height;
        if (action.handle.includes('e')) width += action.delta.left;
        if (action.handle.includes('s')) height += action.delta.top;
        if (action.handle.includes('w')) { left += action.delta.left; width -= action.delta.left; }
        if (action.handle.includes('n')) { top += action.delta.top; height -= action.delta.top; }
        // A handle dragged past the opposite edge would invert the box; the
        // minimum is a size a grab is still possible at, not a design value.
        width = Math.max(MIN_SLOT_PX, width);
        height = Math.max(MIN_SLOT_PX, height);
        if (s.aspectLock && s.width > 0 && s.height > 0) {
          const ratio = s.width / s.height;
          // Whichever axis moved more decides the other, so a horizontal drag
          // never leaves a box that only grew vertically.
          if (Math.abs(action.delta.left) >= Math.abs(action.delta.top)) height = Math.round(width / ratio);
          else width = Math.round(height * ratio);
        }
        const c = clampBox({ left, top, width, height }, state.canvas);
        return { ...s, x: c.x, y: c.y, width: c.width, height: c.height };
      });
      return { ...state, slots, refusal: null, revision: state.revision + 1 };
    }

    case 'setRotation': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return guarded;
      let degrees = action.degrees;
      if (action.snap && action.snap > 0) degrees = Math.round(degrees / action.snap) * action.snap;
      degrees = ((Math.round(degrees) % 360) + 360) % 360;
      const slots = state.slots.map((s) => (state.selection.includes(s._key) ? { ...s, rotation: degrees } : s));
      return { ...state, slots, refusal: null, revision: state.revision + 1 };
    }

    case 'setScale': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return guarded;
      const scale = Math.min(SCALE_BOUNDS.max, Math.max(SCALE_BOUNDS.min, action.scale));
      const slots = state.slots.map((s) => (state.selection.includes(s._key) ? { ...s, scale } : s));
      return { ...state, slots, refusal: null, revision: state.revision + 1 };
    }
```

Also replace Task 4's inline locked-check in `drag` with `const guarded = refusalFor(state); if (guarded) return guarded;` so one rule has one place.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd frontend-admin && npx vitest run tests/admin/contests/editor.test.ts`
Expected: PASS, 19 tests (Task 4's 9 plus the 10 above). Report the number the run prints. If the aspect-lock case reports 534 instead of 533, the ratio must be taken from the **stored** box (`s.width / s.height`), not the resized one — that is the assertion's point.

- [ ] **Step 6: Commit**

```bash
git add frontend-admin/src/lib/template-layout/ frontend-admin/tests/admin/contests/editor.test.ts
git commit -m "feat(contest-studio): resize handles, aspect lock, rotation snap and scale bounds

Eight handles with the origin moving on n/w drags, a MIN_SLOT_PX floor so a box
cannot invert, aspect ratio taken from the stored box, rotation snapped to 15 deg on
Shift and wrapped to 0-359, scale clamped to SCALE_BOUNDS because the column has no
CHECK and validateSlots only requires a finite number.
aspectLock is view state: template_slots has no such column and the canvas will
not pretend to save one."
```

---

### Task 6: Grid snapping and alignment guides

**Files:**
- Create: `frontend-admin/src/lib/template-layout/snapping.ts`
- Modify: `frontend-admin/src/lib/template-layout/editor.ts` (`drag` and `resize` consult it)
- Test: `frontend-admin/tests/admin/contests/snapping.test.ts`

**Interfaces:**
- Consumes: `EditorSlot.snapToGrid` / `.gridSize` (service `:33-40`), `EditorState.canvas`.
- Produces: `snapValue(value, gridSize)`, `snapBoxToGrid(box, slot, canvas, mode?: 'position' | 'both')`, `alignmentGuides(moving: (TemplateBox & { key?: string })[], others: (TemplateBox & { key?: string })[], canvas, tolerancePx): Guide[]` where `Guide = { axis: 'x' | 'y'; position: number; matchedKey: string }` (percentages, because the component draws them). Task 4's reducer returns them as `state.guides`.

- [ ] **Step 1: Write the failing test**

Create `frontend-admin/tests/admin/contests/snapping.test.ts`:

```typescript
// @vitest-environment node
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
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend-admin && npx vitest run tests/admin/contests/snapping.test.ts`
Expected: FAIL — `Error: Cannot find package '@/lib/template-layout/snapping' imported from …` (Vite says *package*, not *module*; the `@` alias itself resolves elsewhere, measured 2026-11-29).

- [ ] **Step 3: Implement**

Create `frontend-admin/src/lib/template-layout/snapping.ts`:

```typescript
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
  // fails under Object.is, so zero comes back unsigned.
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
 * the candidate list.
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd frontend-admin && npx vitest run tests/admin/contests/snapping.test.ts`
Measured: PASS, 10 tests (the plan's 8 plus the two `mode` cases).

- [ ] **Step 5: Wire snapping and guides into the reducer**

In `editor.ts`, add `guides: Guide[]` to `EditorState` (initialised `[]` by `initialEditor`, cleared by `select`, `setAspectLock`, `setRotation`, `setScale` and every refusal), and in the `drag` case map through the snap before clamping. `types.ts` gains `import type { Guide } from './snapping'` — safe because `snapping.ts` imports nothing from `types.ts`, so the two do not cycle.

```typescript
        const snapped = snapBoxToGrid(
          { left: s.x + action.delta.left, top: s.y + action.delta.top, width: s.width, height: s.height },
          s, state.canvas, 'position',
        );
        const c = clampBox(snapped, state.canvas);
        moved.set(s._key, { left: c.x, top: c.y, width: c.width, height: c.height });
        return { ...s, x: c.x, y: c.y, width: c.width, height: c.height };
```

The `resize` case is the same with mode `'both'`, except that the editor's floor is
re-applied *after* the snap:

```typescript
        // Snap second, then restore the floor: a coarse grid rounds a slot of
        // 12 px down to 0, and `snapBoxToGrid` can only protect a minimum of 1
        // because the grid is the slot's own. Broken geometry outranks an
        // off-grid edge.
        const snapped = snapBoxToGrid({ left, top, width, height }, s, state.canvas, 'both');
        const c = clampBox(
          { ...snapped, width: Math.max(MIN_SLOT_PX, snapped.width), height: Math.max(MIN_SLOT_PX, snapped.height) },
          state.canvas,
        );
```

and after each map the guides come from the boxes as stored, with the moved set
carrying no key so a guide never names the thing being dragged:

```typescript
      return { ...state, slots, guides: guidesFor(state, moved), refusal: null, revision: state.revision + 1 };
```

```typescript
function guidesFor(state: EditorState, moved: Map<string, TemplateBox>): Guide[] {
  if (moved.size === 0) return [];
  const others = state.slots
    .filter((s) => !moved.has(s._key))
    .map((s) => ({ key: s._key, left: s.x, top: s.y, width: s.width, height: s.height }));
  return alignmentGuides([...moved.values()], others, state.canvas);
}
```

Five assertions go into `editor.test.ts` (the plan asked for two), under
`describe('snapping wiring')`: grid snap on drag with an unsnapped control, size
snap on resize, the minimum-size case the ordering bug produced, a neighbour guide
naming `'b'`, and guides cleared by the next `select`.

- [ ] **Step 6: Run the whole admin suite, type-check, and commit**

Run: `cd frontend-admin && npx vitest run tests/admin`
Measured: 7 files / 107 tests passed, the same 10 `Failed to start forks worker`
files as the baseline, suite `rc=1` for that pre-existing reason. The last total this
plan recorded is Task 3's 5 files / 73 tests; 73 + `editor.test.ts` 24 +
`snapping.test.ts` 10 = 107 accounts for every file, so nothing was silently dropped.

Run: `cd frontend-admin && npm run type-check` → `rc=0`.

```bash
git add frontend-admin/src/lib/template-layout/ frontend-admin/tests/admin/contests/
git commit -m "feat(contest-studio): grid snapping and alignment guides, first consumer of snap_to_grid

template_slots has carried snap_to_grid/grid_size since 20260405700000:126-127
with nothing setting them; the reducer now honours both per slot and surfaces
edge/centre guides. Guides come back as percentages so the component draws them
without a second conversion."
```

**Execution record (2026-11-29).** Four things the plan got wrong, each caught by
running it:

1. `snapValue` as written returned `-0` for `snapValue(-3, 10)`, and
   `expect(-0).toBe(0)` fails under `Object.is`. Zero now comes back unsigned.
2. `snapBoxToGrid(box, slot, canvas)` snapped width and height unconditionally, so
   wiring it into `drag` — which the plan does literally — would have *resized* a
   slot during a move. A fourth parameter `mode: 'position' | 'both'` separates the
   two callers; `drag` passes `'position'`.
3. The plan's `resize` order (floor, then snap) lets a coarse grid destroy the
   floor: 300×400 dragged to `MIN_SLOT_PX` on a 25 px grid snapped 12 → 0 → the
   helper's own `Math.max(1, …)` → 1 px. Red measured as
   `AssertionError: expected 1 to be 12`; the reducer now re-applies the floor after
   the snap.
4. Guides came from `slots` in the plan, which includes unselected slots that did
   not move, and gave the moving boxes a `key` so a guide could name the very slot
   being dragged. Both fixed via `guidesFor(state, moved)`, keyed on the map of
   boxes the gesture actually wrote.

Mutation proof, both against `editor.test.ts` (24 tests), file restored to
`sha256 a711c0f8…` afterwards:

- `snapBoxToGrid(…)` bypassed in both geometry cases → **3 failed / 21 passed**.
- `guides: guidesFor(state, moved)` → `guides: []` → **2 failed / 22 passed**.

The `{ ...guarded, guides: [] }` on the refusal paths has no reachable witness today:
guides exist only after an accepted gesture, an accepted gesture cannot have a locked
slot in its selection (that is what the guard checks), so any later refusal must come
after a `select`, which already clears them. The explicit clear stays because the
invariant is worth stating per return rather than depending on the call order — and
Task 7 adds actions that mutate slots without a guard of their own.

---

### Task 7: Multi-select, z-order, add, delete, nudge, undo/redo

**Files:**
- Modify: `frontend-admin/src/lib/template-layout/types.ts`
- Modify: `frontend-admin/src/lib/template-layout/editor.ts`
- Test: `frontend-admin/tests/admin/contests/editor.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 4-6.
- Produces: actions `setZ`, `nudge`, `addSlot`, `deleteSelected`, `undo`, `redo`; `commitEditor(state): CommittedSlot[]` — `Omit<EditorSlot, 'locked' | 'aspectLock'>`, structurally the page's own `SlotDraft`, so this is what the page writes back to `slotDrafts`. Task 8/9 depend on `commitEditor` and `initialEditor`.

- [ ] **Step 1: Write the failing tests**

```typescript
describe('z-order', () => {
  it('front raises above every other slot', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setZ', mode: 'front' });
    expect(s.slots[0].zIndex).toBeGreaterThan(s.slots[1].zIndex);
  });
  it('back goes below', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'b' }), { type: 'setZ', mode: 'back' });
    expect(s.slots[1].zIndex).toBeLessThan(s.slots[0].zIndex);
  });
  it('raise swaps with the neighbour above, even when the two were tied', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setZ', mode: 'raise' });
    expect(s.slots[0].zIndex).toBe(1);   // not `zIndex + 1`: the fixture has both at 0
    expect(s.slots[1].zIndex).toBe(0);
  });
});

describe('nudge, add, delete', () => {
  it('moves 1px, and 10 with the coarse step', () => {
    const one = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'nudge', dx: 1, dy: 0 });
    expect(one.slots[0].x).toBe(101);
    const ten = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'nudge', dx: 10, dy: 0 });
    expect(ten.slots[0].x).toBe(110);
  });

  it('adds a slot after the last and selects it', () => {
    const s = reduceEditor(start(), { type: 'addSlot' });
    expect(s.slots).toHaveLength(3);
    expect(selectedKeys(s)).toEqual([s.slots[2]._key]);
    expect(s.slots[2].slotType).toBe('custom');
    expect(s.slots[2].snapToGrid).toBe(false);
    expect(s.slots[2].gridSize).toBe(10);
  });

  it('deletes exactly the selection', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'deleteSelected' });
    expect(s.slots.map((x) => x._key)).toEqual(['b']);
  });

  it('refuses to delete the last contestant slot, because activation needs one', () => {
    const base = initialEditor([slot({ slotType: 'contestant' })], canvas);
    const s = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'deleteSelected' });
    expect(s.slots).toHaveLength(1);
    expect(s.refusal?.reason).toContain('contestant');
  });
});

describe('undo and redo', () => {
  it('returns the geometry to the previous gesture', () => {
    const moved = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'drag', delta: { left: 40, top: 40 } });
    expect(reduceEditor(moved, { type: 'undo' }).slots[0].x).toBe(100);
  });
  it('reapplies it', () => {
    const moved = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'drag', delta: { left: 40, top: 40 } });
    const back = reduceEditor(moved, { type: 'undo' });
    expect(reduceEditor(back, { type: 'redo' }).slots[0].x).toBe(140);
  });
  it('does nothing at the ends of the stack', () => {
    expect(reduceEditor(start(), { type: 'undo' }).slots).toEqual(start().slots);
  });
  it('keeps at most 50 steps so an hour of dragging cannot grow without bound', () => {
    let s = reduceEditor(start(), { type: 'select', key: 'a' });
    for (let i = 0; i < 60; i++) s = reduceEditor(s, { type: 'nudge', dx: 1, dy: 0 });
    expect(s.past.length).toBeLessThanOrEqual(50);
    for (let i = 0; i < 60; i++) s = reduceEditor(s, { type: 'undo' });
    expect(s.slots[0].x).toBe(110);
  });
});

describe('commit', () => {
  it('drops view-only fields so the PUT payload keeps the exact column set', () => {
    const committed = reduceEditor(start(), { type: 'addSlot' });
    const out = commitEditor(committed)[0];
    expect(out).not.toHaveProperty('locked');
    expect(out).not.toHaveProperty('aspectLock');
    expect(out).toHaveProperty('snapToGrid');
  });
});
```

`commitEditor` joins the file's existing import from `@/lib/template-layout/editor`, which already names `initialEditor`, `reduceEditor` and the `EditorState`/`EditorSlot` types.

- [ ] **Step 2: Run to verify failure**, then implement

Run: `cd frontend-admin && npx vitest run tests/admin/contests/editor.test.ts`
Expected: FAIL on every new case. Then implement:

`types.ts` — add the actions and the history fields:

```typescript
export type ZMode = 'front' | 'back' | 'raise' | 'lower';

export type EditorAction =
  // …previous members kept…
  | { type: 'setZ'; mode: ZMode }
  | { type: 'nudge'; dx: number; dy: number }
  | { type: 'addSlot' }
  | { type: 'deleteSelected' }
  | { type: 'undo' }
  | { type: 'redo' };
```

```typescript
export interface EditorState {
  slots: EditorSlot[];
  canvas: CanvasSize;
  selection: string[];
  guides: Guide[];
  refusal: { key: string; reason: string } | null;
  revision: number;
  past: EditorSlot[][];
  future: EditorSlot[][];
}
```

`editor.ts` — one history wrapper, so a gesture is either fully committed to the stack or not on the stack at all (a refused gesture must not be undoable):

```typescript
const HISTORY_LIMIT = 50;

/** Geometry the user can undo. Selection, guides and refusals are view state. */
function withHistory(state: EditorState, slots: EditorSlot[]): EditorState {
  return {
    ...state,
    slots,
    guides: [],
    refusal: null,
    revision: state.revision + 1,
    past: [...state.past, state.slots].slice(-HISTORY_LIMIT),
    future: [],
  };
}
```

Convert the existing `drag` / `resize` / `setRotation` / `setScale` returns to `withHistory(state, slots)` (keep the guide computation in `drag`, applied to the returned state), and add:

```typescript
    case 'setZ': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return guarded;
      const zs = state.slots.map((s) => s.zIndex);
      const slots = state.slots.map((s) => {
        if (!state.selection.includes(s._key)) return s;
        switch (action.mode) {
          case 'front': return { ...s, zIndex: Math.max(...zs) + 1 };
          case 'back': return { ...s, zIndex: Math.min(...zs) - 1 };
          case 'raise': return { ...s, zIndex: s.zIndex + 1 };
          case 'lower': return { ...s, zIndex: s.zIndex - 1 };
        }
      });
      return withHistory(state, slots);
    }

    case 'nudge': return reduceEditor(state, { type: 'drag', delta: { left: action.dx, top: action.dy } });

    case 'addSlot': {
      // Defaults mirror newDraft() in page.tsx — a slot that states every
      // column, because PUT …/slots replaces rows and an unstated one reverts.
      const key = `new-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const created: EditorSlot = {
        _key: key,
        id: crypto.randomUUID(),
        slotName: `Slot ${state.slots.length + 1}`,
        slotType: 'custom',
        slotOrder: state.slots.length,
        x: 0, y: 0, width: Math.round(state.canvas.width * 0.2), height: Math.round(state.canvas.height * 0.2),
        rotation: 0, zIndex: Math.max(-1, ...state.slots.map((s) => s.zIndex)) + 1,
        scale: 1, cropMode: 'cover', borderRadius: 0, opacity: 1,
        imageUrl: null, anchor: 'auto', bleed: false, faceProtect: true,
        snapToGrid: false, gridSize: 10, locked: false,
      };
      return { ...withHistory(state, [...state.slots, created]), selection: [key] };
    }

    case 'deleteSelected': {
      const victims = state.slots.filter((s) => state.selection.includes(s._key));
      const remainingContestant = state.slots.filter((s) => s.slotType === 'contestant' && !state.selection.includes(s._key)).length;
      if (victims.some((s) => s.slotType === 'contestant') && remainingContestant === 0) {
        return { ...state, refusal: { key: victims[0]._key, reason: 'a template needs at least one contestant slot to be activated' } };
      }
      const blocked = victims.find((s) => s.locked);
      if (blocked) return { ...state, refusal: { key: blocked._key, reason: 'a published template is read-only until a new version is drafted' } };
      return {
        ...withHistory(state, state.slots.filter((s) => !state.selection.includes(s._key))),
        selection: [],
      };
    }

    case 'undo': {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      return {
        ...state,
        slots: previous,
        past: state.past.slice(0, -1),
        future: [state.slots, ...state.future],
        selection: state.selection.filter((k) => previous.some((s) => s._key === k)),
        guides: [],
        refusal: null,
      };
    }

    case 'redo': {
      if (state.future.length === 0) return state;
      const [next, ...rest] = state.future;
      return { ...state, slots: next, past: [...state.past, state.slots].slice(-HISTORY_LIMIT), future: rest, guides: [], refusal: null };
    }
```

and the commit helper:

```typescript
/**
 * The draft shape `replaceTemplateSlots` wants: every column stated, no view
 * fields. `_key` stays because page.tsx keys its drafts that way (`:41`) and the
 * save maps it back out (`:388`) — dropping it here would be a second translation
 * to keep in sync. `locked` is dropped for the opposite reason: it is derived from
 * the template row on every render by `toEditorSlot`, so storing it in the drafts
 * would let a stale copy outlive the row it came from.
 */
export function commitEditor(state: EditorState): CommittedSlot[] {
  return state.slots.map(({ aspectLock, locked, ...rest }) => rest);
}
```

- [ ] **Step 3: Run to verify pass**

Run: `cd frontend-admin && npx vitest run tests/admin/contests/editor.test.ts`
Expected: FAIL first (measured `17 failed | 24 passed (41)`), then PASS on 42 tests —
24 carried in from Tasks 4-6 (the step's own 9 + 10 + 2 = 21 predates Task 6 growing
this file to 24) plus 18 added here (the plan's 12 plus the six the audit below produced:
`lower`, draft-order, locked-delete, revision bump, refused-not-undoable, and the
extended `addSlot` asserts). Paste the count the run prints; `-1 passed` is never the
report.

- [ ] **Step 4: Commit**

```bash
git add frontend-admin/src/lib/template-layout/ frontend-admin/tests/admin/contests/editor.test.ts
git commit -m "feat(contest-studio): z-order, add/delete, nudge and a 50-step undo stack

Deleting the last contestant slot is refused with the activation rule quoted,
because the console can save a template the backend will never activate. New
slots state every column the way newDraft() does, since the slot writer replaces
rows. Refused gestures never reach the history stack."
```

**Execution record (2026-11-29).** Six things this task's own text got wrong:

1. **`raise` as `s.zIndex + 1` creates a tie, and its test expected a number it did
   not compute.** The fixture starts both slots at 0, so `+1` gives 1/0 — the plan
   asserted 3, which is `max + 1`, i.e. `front`. What shipped instead is a real paint
   order: sort by `(z_index, slot_order)`, swap the selected block one place
   (`shift`, iterating from the far end so a two-slot selection moves as a unit), then
   renumber the whole stack 0..n-1 (`restack`). `z_index` has no unique constraint
   (20260405700000:121) and the renderer sorts by it, so a tie has a winner only the
   database knows and the button looks dead.
2. **Re-stacking by paint order reordered the `slots` array**, which is the draft list
   the page renders — the first run failed as `AssertionError: expected 0 to be greater
   than 1`. The numbers are now written back onto the array in its original order
   (`new Map` keyed by `_key`), pinned by `it('changes the numbers, never the draft
   order')`.
3. **`id: crypto.randomUUID()` is dropped from `addSlot`.** `newDraft` in page.tsx
   has no `id`, `toDraft` derives `_key` from a server row, and the save strips `id` at
   `saveSlots` — so the field had no consumer, and `crypto.randomUUID` throws outside a
   secure context. `it('…states every column…')` asserts `id` stays undefined.
4. **`undo`/`redo` must bump `revision`.** The plan spread `state` unchanged, so the
   debounced backdrop (spec D1) would have kept showing the composite of the geometry
   that just stopped existing. Pinned by `it('bumps the revision…')`.
5. **`deleteSelected` with an empty selection was a spurious undo step** — the plan's
   filter returns the same array and `withHistory` pushes it. Now `if (victims.length ===
   0) return state;`, and both refusal returns carry `guides: []` to keep Task 6's
   invariant per-return.
6. **Test arithmetic.** The step predicted 33; `editor.test.ts` measured **42** (24 in,
   18 added), whole suite **7 files / 125 tests** with the same 10
   `Failed to start forks worker` files and `rc=1`, `npm run type-check` **rc=0**.

Mutations, files restored byte-identical (`editor 1673cd7f`, `types d15b08e9`):

- `EditorAction` gains `{ type: 'setBlend' }` nobody handles → **`tsc` rc=1,
  `editor.ts(114,73): error TS2366: Function lacks ending return statement`**. The
  gate that made Task 5's reducer safe still guards every new action.
- `restack(…)` removed from the z write-back → **4 failed / 38 passed**.
- `.slice(-HISTORY_LIMIT)` removed from `withHistory` → **1 failed / 41 passed**
  (the 50-step case).

`editor.ts` is 149 → **330** lines. Spec D10 is about the page shrinking, not this
module: `page.tsx` is 808 lines today and :645-663 hand-computes the same
`(x / width) * 100` projection `projectToScreen` now owns, on a 260 px column with
`pointerEvents: 'none'`. Task 9 replaces that block with `<SlotCanvas>`, so the
duplication leaves the page while the interaction maths stays in one 330-line file
that `template-studio.test.tsx` no longer has to be the only proof of.

---

### Task 8: `SlotCanvas.tsx` — listeners out, boxes in

**Files:**
- Create: `frontend-admin/app/admin/voting/templates/SlotCanvas.tsx`
- Test: `frontend-admin/tests/admin/contests/slot-canvas.test.tsx`

**Interfaces:**
- Consumes: `reduceEditor`, `initialEditor`, `commitEditor`, `projectToScreen` (vendored), `EditorState`.
- Produces: `SlotCanvas(props: { state: EditorState; onState: (next: EditorState) => void; templateName: string; templateUrl: string; backdropUrl: string | null; refreshing: boolean; onGestureEnd: (state: EditorState) => void })`. Task 9 mounts it.

- [ ] **Step 1: Write the failing test**

Create `frontend-admin/tests/admin/contests/slot-canvas.test.tsx`. Same approach P3 used for the panel (`template-studio.test.tsx:1-20` explains why: no DOM here, so static markup and pure logic):

```tsx
// @vitest-environment node
/**
 * What the canvas renders for a given state — the projection, not the maths.
 *
 * `renderToStaticMarkup` because frontend-admin has no DOM in tests here (see
 * editor.test.ts's header). The drag behaviour lives in the reducer and is
 * gated there; what is at risk in this file is that a slot is drawn where
 * `projectToScreen` says, that handles belong only to a selection the reducer
 * accepted, and that the backdrop's staleness is visible rather than implied.
 *
 * Two of these assertions are deliberately about what is *absent*. Every draw
 * decision here is a state the reducer already validated, so a handle on a
 * locked or unselected box would mean the component has its own idea of the
 * selection — which is the disagreement the reducer exists to prevent.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SlotCanvas from '../../../app/admin/voting/templates/SlotCanvas';
import { initialEditor, reduceEditor } from '@/lib/template-layout/editor';
import type { EditorSlot } from '@/lib/template-layout/types';

const canvas = { width: 1080, height: 1350 };
const slot = (over: Partial<EditorSlot> = {}): EditorSlot => ({
  _key: 'a', id: '11111111-1111-4111-8111-111111111111', slotName: 'Contestant', slotType: 'contestant',
  slotOrder: 0, x: 540, y: 675, width: 270, height: 405, rotation: 0, zIndex: 0, scale: 1,
  cropMode: 'cover', borderRadius: 0, opacity: 1, imageUrl: null, anchor: 'auto', bleed: false,
  faceProtect: true, snapToGrid: false, gridSize: 10, locked: false, ...over,
});

const render = (state = initialEditor([slot()], canvas)) => renderToStaticMarkup(
  <SlotCanvas state={state} onState={() => {}} templateName="Winter" templateUrl="https://cdn/t.png" backdropUrl={null} refreshing={false} onGestureEnd={() => {}} />,
);

describe('SlotCanvas', () => {
  it('draws the box at the projected percentage, not at the raw pixel value', () => {
    const html = render();
    expect(html).toContain('left:50%');
    expect(html).toContain('top:50%');
    expect(html).toContain('width:25%');
    expect(html).toContain('height:30%');
  });

  it('names the slot in the box so an overlapping layout is still readable', () => {
    expect(render()).toContain('Contestant');
  });

  it('marks a locked slot as locked and gives it no handles once selected', () => {
    const locked = reduceEditor(initialEditor([slot({ locked: true })], canvas), { type: 'select', key: 'a' });
    const html = render(locked);
    expect(html).toContain('data-locked="true"');
    expect(html).not.toContain('data-handle');
  });

  /** The reducer refuses to move an unselected box, so drawing grab affordances on one would promise a gesture that cannot happen. */
  it('gives handles to the selection only', () => {
    const base = initialEditor([slot(), slot({ _key: 'b', id: '22222222-2222-4222-8222-222222222222', x: 600, y: 600 })], canvas);
    expect(render(base)).not.toContain('data-handle');
    expect(render(reduceEditor(base, { type: 'select', key: 'b' }))).toContain('data-slot="b"');
  });

  it('labels itself when there is no composite behind it yet, over the template frame', () => {
    const html = render();
    expect(html).toContain('Choose a sample image');
    expect(html).toContain('src="https://cdn/t.png"');
  });

  it('says the backdrop is from an earlier render while a refresh is in flight', () => {
    const state = reduceEditor(reduceEditor(initialEditor([slot()], canvas), { type: 'select', key: 'a' }), { type: 'nudge', dx: 5, dy: 0 });
    const html = renderToStaticMarkup(
      <SlotCanvas state={state} onState={() => {}} templateName="Winter" templateUrl="https://cdn/t.png" backdropUrl="https://x/y.png" refreshing onGestureEnd={() => {}} />,
    );
    expect(html).toContain('previous render');
    expect(html).toContain('src="https://x/y.png"');
  });

  it('draws every handle for a selected, editable slot', () => {
    const html = render(reduceEditor(initialEditor([slot()], canvas), { type: 'select', key: 'a' }));
    for (const h of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) expect(html).toContain(`data-handle="${h}"`);
    expect(html).toContain('data-handle="rotate"');
  });

  /**
   * A guide is the only feedback an admin gets that the drag landed on a line, so
   * it has to be drawn from the state the reducer produced it in — the same object
   * the boxes come from, which is what keeps a stale line from outliving its drag.
   */
  it('draws the alignment line the last gesture reported', () => {
    const base = initialEditor(
      [slot({ x: 200, y: 100, width: 300, height: 400 }), slot({ _key: 'b', id: '22222222-2222-4222-8222-222222222222', x: 400, y: 100, width: 100, height: 100 })],
      canvas,
    );
    const dragged = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'drag', delta: { left: 202, top: 0 } });
    expect(dragged.guides.length).toBeGreaterThan(0);          // not vacuous: a guide really fired
    expect(render(dragged)).toContain('data-guide="x"');
    expect(render(base)).not.toContain('data-guide');           // and it belongs to the gesture, not the layout
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend-admin && npx vitest run tests/admin/contests/slot-canvas.test.tsx`
Expected: FAIL — `Error: Cannot find module '../../../app/admin/voting/templates/SlotCanvas' imported from …/slot-canvas.test.tsx`, `Test Files 1 failed (1)`, `Tests no tests`, rc=1. Note the wording differs from Task 4's: a *relative* import that misses says `Cannot find module`, while an alias that misses says `Cannot find package` (line 658). The path is three `../`, not four — `tests/admin/contests/` is three levels under `frontend-admin`, which is where `app/` lives, exactly as `template-studio.test.tsx:30` already imports its sibling.

- [ ] **Step 3: Implement the component**

Create `frontend-admin/app/admin/voting/templates/SlotCanvas.tsx`:

```tsx
'use client';

/**
 * The slot canvas: geometry in, pointer events out.
 *
 * It owns no decisions. A gesture becomes an action for the reducer
 * (src/lib/template-layout/editor.ts), and every box is `projectToScreen` from
 * the vendored layout core, so what an admin sees is the arithmetic the sharp
 * compositor will run (spec D1). The backdrop is the server's own composite,
 * requested on gesture-end by the page — never re-implemented here in CSS,
 * because `mix-blend-mode` is not sharp's integer maths.
 *
 * Pointer events, not a library: neither frontend has a drag/canvas dependency,
 * `touch-action: none` covers the tablet an operator may use, and the geometry
 * is simple enough that a library would be a second coordinate system to audit.
 *
 * The component is also stateless by design, like TemplateStudio.tsx: the
 * selection lives in `EditorState`, so a local copy would be a second answer to
 * "what is selected" and only one of them is gated by the reducer's tests.
 */
import { useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { colors, tint } from '@/components/ui/vuexy';
import { reduceEditor } from '@/lib/template-layout/editor';
import { projectToScreen } from '@/lib/template-layout/vendor/layout-core';
import type { EditorState, HandleId } from '@/lib/template-layout/types';

/** What the in-flight gesture is: a body drag, a corner/edge handle, or the rotate knob. */
type Gesture = 'move' | 'rotate' | HandleId;

const HANDLES: HandleId[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const HANDLE_STYLE: Record<HandleId, CSSProperties> = {
  n: { left: '50%', top: -5, transform: 'translateX(-50%)' },
  s: { left: '50%', bottom: -5, transform: 'translateX(-50%)' },
  e: { top: '50%', right: -5, transform: 'translateY(-50%)' },
  w: { top: '50%', left: -5, transform: 'translateY(-50%)' },
  ne: { top: -5, right: -5 }, nw: { top: -5, left: -5 },
  se: { bottom: -5, right: -5 }, sw: { bottom: -5, left: -5 },
};

const TAG: CSSProperties = {
  position: 'absolute', left: 2, top: 2, fontSize: 10, lineHeight: '14px', padding: '0 4px',
  borderRadius: 3, background: 'rgba(0,0,0,0.55)', color: '#fff',
};
const NOTE: CSSProperties = {
  position: 'absolute', margin: 0, padding: '4px 8px', fontSize: 11, borderRadius: 4,
  background: 'rgba(0,0,0,0.55)', color: '#fff',
};

export interface SlotCanvasProps {
  state: EditorState;
  onState: (next: EditorState) => void;
  templateName: string;
  /** The uploaded template image — the frame the boxes are drawn over. Not editor state: it is a fact about the row, and `initialEditor` takes two arguments. */
  templateUrl: string;
  /** The server's composite for the current draft, or null before one exists. */
  backdropUrl: string | null;
  /** True between gesture-end and the response: the image below is then stale. */
  refreshing: boolean;
  onGestureEnd: (state: EditorState) => void;
}

export default function SlotCanvas(props: SlotCanvasProps) {
  const { state, onState, templateName, templateUrl, backdropUrl, refreshing, onGestureEnd } = props;
  const frame = useRef<HTMLDivElement | null>(null);
  /** Last pointer sample, in template px. Null doubles as "no gesture in flight". */
  const last = useRef<{ left: number; top: number } | null>(null);
  /**
   * Which arm of `move` is running. It cannot be read off `ev.currentTarget` at
   * pointer-move time: that handler lives on the frame, so `currentTarget` is the
   * frame and the handle that started the gesture is invisible — every resize
   * would then be a drag. `begin` records it, `move` obeys it.
   */
  const gesture = useRef<Gesture>('move');
  /** The slot the gesture is acting on, so the rotate arm knows which centre to pivot around. */
  const anchor = useRef<string | null>(null);
  /**
   * The state this component last emitted, in a ref, so a multi-event gesture
   * accumulates on the reducer's own output rather than on a prop that may not
   * have committed yet — there is no ordering guarantee between two pointer
   * events and a React render.
   */
  const latest = useRef<EditorState>(state);

  /** Maps a pointer sample onto the template's own pixel space. */
  function toTemplatePx(ev: ReactPointerEvent) {
    const rect = frame.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { left: 0, top: 0 };
    return {
      left: ((ev.clientX - rect.left) / rect.width) * state.canvas.width,
      top: ((ev.clientY - rect.top) / rect.height) * state.canvas.height,
    };
  }

  /** The one exit for a dispatch: the ref and the parent receive the same object. */
  function apply(next: EditorState) {
    latest.current = next;
    onState(next);
  }

  function begin(ev: ReactPointerEvent, action: Gesture, key: string) {
    ev.stopPropagation();
    // Capture on the element the handler is attached to, so the frame's move/end
    // still receive the events as they bubble while the pointer is over a handle.
    (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
    // Adopt the parent's state at gesture start — add/remove slot, undo or a draft
    // reload all happen between gestures, never during one.
    latest.current = state;
    gesture.current = action;
    anchor.current = key;
    last.current = toTemplatePx(ev);
    if (action === 'move' && !state.selection.includes(key)) {
      apply(reduceEditor(state, { type: 'select', key, additive: ev.shiftKey }));
    }
  }

  function move(ev: ReactPointerEvent) {
    if (!last.current) return;
    const at = toTemplatePx(ev);
    const delta = { left: at.left - last.current.left, top: at.top - last.current.top };
    // The sample travels with the pointer. The reducer adds a delta to the *current*
    // box, so re-sending the distance from gesture-start on every event would
    // compound it: two 10 px events would move the slot 30 px. Incremental deltas
    // sum to the gesture, and clamping stays exact because each step is clamped.
    last.current = at;
    if (gesture.current === 'rotate') {
      const rect = frame.current?.getBoundingClientRect();
      const s = latest.current.slots.find((x) => x._key === anchor.current);
      if (!rect || !s) return;
      const cx = rect.left + ((s.x + s.width / 2) / state.canvas.width) * rect.width;
      const cy = rect.top + ((s.y + s.height / 2) / state.canvas.height) * rect.height;
      // Absolute angle, not a delta, so a rotating gesture cannot drift. The +90
      // makes "straight up from the centre" 0°, which is what the field means.
      const degrees = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
      apply(reduceEditor(latest.current, { type: 'setRotation', degrees, snap: ev.shiftKey ? 15 : undefined }));
      return;
    }
    if (delta.left === 0 && delta.top === 0) return;
    if (gesture.current === 'move') apply(reduceEditor(latest.current, { type: 'drag', delta }));
    else apply(reduceEditor(latest.current, { type: 'resize', handle: gesture.current, delta }));
  }

  function end() {
    if (!last.current) return;
    last.current = null;
    onGestureEnd(latest.current);
  }

  return (
    <div
      ref={frame}
      data-testid="slot-canvas"
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      style={{ position: 'relative', width: '100%', aspectRatio: `${state.canvas.width} / ${state.canvas.height}`, touchAction: 'none', border: `1px solid ${colors.border}`, borderRadius: 6, overflow: 'hidden', background: colors.bg }}
    >
      {/* The composite when there is one, the raw template when there is not: a box
          dragged over the template is placement, and the note below says so. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={backdropUrl ?? templateUrl}
        alt={backdropUrl ? `The rendered composite for ${templateName}` : templateName}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'fill', opacity: refreshing ? 0.45 : 1 }}
      />
      {backdropUrl === null && (
        <p style={{ ...NOTE, left: 8, bottom: 8 }}>
          Choose a sample image to see the real composite — boxes below are placement only.
        </p>
      )}
      {refreshing && (
        <p data-testid="stale-flag" style={{ ...NOTE, right: 8, top: 8 }}>previous render</p>
      )}

      {state.guides.map((g) => (
        <div
          /* `axis`+`matchedKey` alone can repeat: snapping.ts:66 dedupes a pair only
             when the positions are within 0.5 % of each other, so a slot that meets
             one reference on both its left and its right edge legitimately reports
             two lines. The triple cannot repeat — an exact repeat is what :66 drops. */
          key={`${g.axis}-${g.matchedKey}-${g.position}`}
          data-guide={g.axis}
          style={{ position: 'absolute', background: colors.warning, ...(g.axis === 'x' ? { left: `${g.position}%`, top: 0, width: 1, height: '100%' } : { top: `${g.position}%`, left: 0, height: 1, width: '100%' }) }}
        />
      ))}

      {state.slots.map((s) => {
        const box = projectToScreen({ left: s.x, top: s.y, width: s.width, height: s.height }, state.canvas);
        const selected = state.selection.includes(s._key);
        const editable = !s.locked;
        return (
          <div
            key={s._key}
            data-slot={s._key}
            data-locked={s.locked ? 'true' : 'false'}
            onPointerDown={(ev) => { if (editable) begin(ev, 'move', s._key); }}
            style={{
              position: 'absolute', left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%`,
              boxSizing: 'border-box', cursor: editable ? 'move' : 'not-allowed',
              border: `2px solid ${s.locked ? colors.muted : selected ? colors.primary : colors.info}`,
              background: selected && editable ? tint(colors.primary, 0.18) : 'transparent',
              transform: s.rotation ? `rotate(${s.rotation}deg)` : undefined,
            }}
          >
            <span style={TAG}>{s.slotName || s.slotType}</span>
            {selected && editable && (
              <>
                {HANDLES.map((h) => (
                  <span
                    key={h}
                    data-handle={h}
                    data-slot={s._key}
                    onPointerDown={(ev) => begin(ev, h, s._key)}
                    style={{ position: 'absolute', width: 10, height: 10, background: '#fff', border: `1px solid ${colors.primary}`, borderRadius: 2, cursor: `${h}-resize`, ...HANDLE_STYLE[h] }}
                  />
                ))}
                <span data-handle="rotate" data-slot={s._key} onPointerDown={(ev) => begin(ev, 'rotate', s._key)} style={{ position: 'absolute', left: '50%', top: -22, transform: 'translateX(-50%)', width: 12, height: 12, borderRadius: '50%', background: colors.warning, cursor: 'grab' }} />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
```

Theme tokens come from `frontend-admin/src/components/ui/vuexy.tsx` — the same `colors`/`tint` pair `page.tsx` already imports from it. The names this component uses are all declared there (`border`, `bg`, `info`, `muted`, `primary`, `warning`), and the selection wash is `tint(colors.primary, 0.18)` rather than a typed rgba: that is literally what the preview grid this canvas replaced painted, and `SlotCanvas` keeps the same expression for the selected box (`tint(colors.primary, 0.18)`), which `tint` is exported beside `colors` for exactly this. There is no `surfaceAlt` and no `@/styles/theme` module, so do not reach for either. `templateUrl` is a **prop**, not a field of `EditorState`: `initialEditor` keeps its two arguments from Task 4, because which image backs the canvas is a fact about the row, not part of the selection/drag state the reducer owns.

- [ ] **Step 4: Run the test and the type-check**

Run: `cd frontend-admin && npx vitest run tests/admin/contests/slot-canvas.test.tsx && npm run type-check`
Expected: 8 tests PASS; `npm run type-check` rc=0 with zero `error TS`.

- [ ] **Step 5: Commit**

```bash
git add frontend-admin/app/admin/voting/templates/SlotCanvas.tsx frontend-admin/tests/admin/contests/slot-canvas.test.tsx frontend-admin/src/lib/template-layout/
git commit -m "feat(contest-studio): the slot canvas — pointer listeners and projected boxes

No logic in the component: gestures become reducer actions, boxes come from
projectToScreen, the backdrop is the server composite and its staleness is
labelled instead of implied. Pointer events rather than a library, because
neither frontend has one and the geometry is already owned by the core."
```

**Execution record (2026-11-29)**

Measured red first: `Test Files 1 failed (1)`, `Tests no tests`, rc=1. Measured green after: `slot-canvas.test.tsx` **8 passed**; whole `tests/admin` suite **8 files / 133 tests passed** (Task 7 left it at 7 files / 125) with the same 10 `Failed to start forks worker` files and the same pre-existing rc=1; `npm run type-check` rc=0, zero `error TS`.

Six defects in this task's own code blocks, all found by running or reading against the tree, all corrected above:

1. Step 1 imported the component with four `../`. From `tests/admin/contests/` the app root is **three** up — the sibling P3 test at `template-studio.test.tsx:30` already does this — so four levels point at a repo-root `app/` that does not exist and the file could never have resolved, even after Step 3 shipped.
2. Step 3 decided the gesture inside `move` from `ev.currentTarget.dataset.handle`. `onPointerMove` is bound to the **frame** div, so `currentTarget` is the frame and `dataset.handle` is always undefined: every handle drag fell into the `move` arm, and resize and rotate would have silently dragged the box instead. The shipped version records the gesture, and the slot it acts on, in refs set by `begin`.
3. Step 3 reconciled `latest.current` with the `state` prop during render. A ref write in the render body is impure and gets doubly exercised under StrictMode; `begin` adopts `state` at gesture start, which is the same promise (nothing but a gesture mutates this canvas) with no render-phase side effect.
4. Step 3 painted the selected wash `rgba(59,130,246,0.18)` — a Tailwind blue that is not this app's primary. The preview grid being replaced tinted the token instead, so the component does too: its selected box is `tint(colors.primary, 0.18)`.
5. Step 3 keyed guide lines by axis + matchedKey (+ index). `snapping.ts:66` dedupes a same-axis/same-key pair only within 0.5 % of each other, and running `alignmentGuides` on two coincident 100×100 boxes returned **three** x-axis guides all naming `b` (37.04 %, 41.67 %, 46.30 %). The key therefore carries the position, which the dedupe makes unique. That was verified by executing the function (via `esbuild` + node), not by reading the predicate.
6. Two tests beyond Step 1's six: handles belong to the selection only, and the alignment line is drawn. The second one exists because Task 6 produced `state.guides` and nothing in the tree rendered it — a value with no consumer is the failure mode this plan has been calling out since Task 1.

Mutation proof: each mutation was reverted by `cp` from a `/tmp` backup, and after all four the file's `shasum -a 256` equalled its pre-mutation hash (`9e4573d9…`) — no restore relied on `git checkout`, which would have dropped the uncommitted component:

| Mutation | Killed |
| --- | --- |
| guides array never mapped | `draws the alignment line the last gesture reported` |
| handles rendered for `editable` alone | `gives handles to the selection only` |
| raw template px instead of `projectToScreen` | `draws the box at the projected percentage` |
| `src={templateUrl}` ignoring the backdrop | `says the backdrop is from an earlier render…` |

Four mutations, four distinct tests, one failure each: no assertion in this file is decorative.

Carried into Task 9: the preview this replaces guards its division (`t.width > 0 && t.height > 0`, so a zero-size row simply draws no boxes), whereas `projectToScreen` **raises** `canvas has no size` (`layout-core.ts:186-188`). The mount therefore needs that same guard *before* it builds or renders an editor, or a row with `width = 0` turns an empty preview into a thrown error in the middle of the card.

---

### Task 9: Mount the canvas, keep the numeric form in sync, expose the grid columns

**Files:**
- Modify: `frontend-admin/app/admin/voting/templates/page.tsx` (`:641-664` replaced; `updateSlot` reused; `slotDrafts` <-> `EditorState`)
- Modify: `frontend-admin/app/admin/voting/templates/page.tsx` (the numeric field list — the `(['slotOrder', 'x', …] as const).map(…)` row that already renders ten editable fields)
- Test: `frontend-admin/tests/admin/contests/slot-canvas-mount.test.ts`

**Interfaces:**
- Consumes: `SlotCanvas`, `commitEditor`, `initialEditor`, `reduceEditor`, `slotDrafts` state (`:89`), `updateSlot` (`:273`), `toDraft` (`:43`).
- Produces: the operator-visible flow — drag → `slotDrafts` → existing `saveSlots` (`:388`) → `replaceTemplateSlots`, unchanged in its payload shape.

- [ ] **Step 1: Write the failing test**

Create `frontend-admin/tests/admin/contests/slot-canvas-mount.test.ts` — a source-shape pin, the technique this repo already uses for things a static render cannot reach (`submission-window.test.ts` reads files with `fs`):

```typescript
// @vitest-environment node
/**
 * The canvas must be the thing that edits the same drafts the form does.
 *
 * Two sources of slot geometry in one screen is exactly the bug this arc keeps
 * finding, and a reviewer cannot see the difference between `SlotCanvas` drawn
 * and `SlotCanvas` mounted. So the mount is pinned: the dead preview is gone, the
 * canvas feeds slotDrafts, the grid columns get an editor, and the numeric
 * fields still write the same state.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PAGE = readFileSync(resolve(__dirname, '../../../app/admin/voting/templates/page.tsx'), 'utf8');

describe('the canvas is mounted in place of the dead preview', () => {
  it('imports and renders SlotCanvas', () => {
    expect(PAGE).toMatch(/import\s+SlotCanvas/);
    expect(PAGE).toContain('<SlotCanvas');
  });

  it('no longer draws pointer-events:none boxes over the template', () => {
    expect(PAGE).not.toContain("pointerEvents: 'none'");
  });

  it('writes committed gestures back through slotDrafts', () => {
    expect(PAGE).toContain('commitEditor');
    expect(PAGE).toMatch(/setSlotDrafts\(/);
  });

  it('gives the grid columns an editor, which they never had', () => {
    expect(PAGE).toMatch(/'slotOrder',\s*'x',\s*'y',\s*'width',\s*'height',\s*'rotation',\s*'zIndex',\s*'scale',\s*'borderRadius',\s*'opacity',\s*'gridSize'/);
    expect(PAGE).toContain('snapToGrid');
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend-admin && npx vitest run tests/admin/contests/slot-canvas-mount.test.ts`
Expected: FAIL on all four cases.

- [ ] **Step 3: Replace the static preview with the canvas**

In `page.tsx`, delete the block at `:642-664` (the `{t.templateUrl && (<div … pointerEvents: 'none' …>)}` preview) and mount instead, inside the same flex row so the layout does not move:

```tsx
{t.templateUrl && t.width > 0 && t.height > 0 && (
  <div style={{ width: 320, flexShrink: 0 }}>
    <SlotCanvas
      state={mergeCanvas(canvasEditor, slotDrafts.map((d) => toEditorSlot(d, t)), { width: t.width, height: t.height })}
      onState={(next) => { setCanvasEditor(next); setSlotDrafts(commitEditor(next)); }}
      templateName={t.name}
      templateUrl={t.templateUrl}
      backdropUrl={preview?.url ?? null}
      refreshing={studioBusy}
      onGestureEnd={(next) => void queueCanvasPreview(t, commitEditor(next))}
    />
  </div>
)}
```

Two pieces of state exist on purpose, and `mergeCanvas` is what keeps them from disagreeing:

```tsx
/**
 * Geometry always comes from `slotDrafts` — the array `saveStudio` sends — while
 * selection, guides, refusal, revision and the undo history come from the canvas's
 * own state. Without this, editing `x` in the numeric field at `:700` would update
 * the drafts and leave the drawn box where the last drag put it.
 *
 * `onState` writes both sides, so the merge is idempotent for a gesture: the slots
 * it reads back are the ones the reducer just produced.
 */
function mergeCanvas(view: EditorState | null, slots: EditorSlot[], canvas: CanvasSize): EditorState {
  const base = view ?? initialEditor(slots, canvas);
  return { ...base, slots, canvas };
}
```

`toEditorSlot(d: SlotDraft, t: ContestTemplate): EditorSlot` is `{ ...d, locked: t.status !== 'draft' }` — the studio's D6 rule, already expressed server-side by `isEditableStatus` (`authoring.ts:228`). `commitEditor(next)` (Task 7) strips `_key`, `locked` and `aspectLock` back to `SlotDraft` shape. `page.tsx`'s import block (it already imports from `@/components/ui/vuexy`) gains: `SlotCanvas` from `./SlotCanvas`, `commitEditor` and `initialEditor` from `@/lib/template-layout/editor`, `type { EditorSlot, EditorState }` from `@/lib/template-layout/types`, and `type { CanvasSize }` from `@/lib/template-layout/vendor/layout-core` — that module owns `CanvasSize`, and `types.ts` only imports it. Declare the view state next to `preview` (`:110`):

```tsx
  /**
   * The canvas's view state, for whichever template is expanded.
   *
   * It never becomes the payload; `slotDrafts` does. It resets when `expandedId`
   * changes so a drag undone on one template is not resurrected on another: add
   * `setCanvasEditor(null)` to the existing expand handler.
   */
  const [canvasEditor, setCanvasEditor] = useState<EditorState | null>(null);
```

`queueCanvasPreview` is the debounce/coalescer from Step 5. It takes `commitEditor(next)` rather than `slotDrafts` because the drafts it would read are the ones React last rendered: a gesture that ended 50 ms ago is already in `next` and not yet in the other one, and a preview of the older geometry is a preview of a layout nobody drew.

- [ ] **Step 4: Give the grid columns an editor**

Extend the numeric field list at `:700` with `'gridSize'`, and add the boolean beside it:

```tsx
                                  <div>
                                    <label style={{ display: 'block', fontSize: 11, color: colors.muted, marginBottom: 2 }}>snapToGrid</label>
                                    <select
                                      value={s.snapToGrid ? 'true' : 'false'}
                                      onChange={(e) => updateSlot(s._key, 'snapToGrid', e.target.value === 'true')}
                                      style={{ width: '100%', padding: '8px 10px', fontSize: 13, borderRadius: 6, border: `1px solid ${colors.border}` }}
                                    >
                                      <option value="false">off</option>
                                      <option value="true">on</option>
                                    </select>
                                  </div>
```

Widen `updateSlot`'s value type to `string | number | boolean` (`:273`) — one signature change, and `saveSlots`' payload already passes both columns through untouched because the drafts are spread (`:388`).

- [ ] **Step 5: Gesture-end preview (depends on Task 10)**

Add the debounce/coalesce helper next to `runPreview`. `sampleRef` is set inside `runPreview` from the file the admin picked, so the canvas refresh reuses the same in-memory bytes and never uploads twice:

```tsx
  const sampleRef = useRef<File | Blob | null>(null);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewInFlight = useRef(false);
  const previewAgain = useRef<CommittedSlot[] | null>(null);

  /**
   * One render at a time, and always the latest draft.
   *
   * A gesture ends every few hundred ms; a sharp composite takes seconds. Firing
   * per gesture would queue a dozen renders of superseded geometry and cost a
   * storage read each, so the last one wins and nothing runs while one is open.
   */
  function queueCanvasPreview(t: ContestTemplate, slots: CommittedSlot[]) {
    if (!sampleRef.current) return;
    if (previewInFlight.current) { previewAgain.current = slots; return; }
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => void renderCanvasPreview(t, slots), 600);
  }

  async function renderCanvasPreview(t: ContestTemplate, slots: CommittedSlot[]) {
    const sample = sampleRef.current;
    if (!sample || previewInFlight.current) return;
    previewInFlight.current = true;
    try {
      await runPreviewWithSlots(t, sample, slots);
    } finally {
      previewInFlight.current = false;
      const again = previewAgain.current;
      previewAgain.current = null;
      if (again) void renderCanvasPreview(t, again);
    }
  }
```

`runPreview` (the `async function runPreview` in page.tsx) gains `sampleRef.current = file` as its first statement, so the canvas refresh reuses the bytes the admin already chose, and this sibling goes next to it — the same body, with the draft geometry stated:

```tsx
  /**
   * The same render as `runPreview`, against the boxes on the canvas instead of the
   * rows in the database. `slotsJson` is the only difference, and it is the whole
   * point: without it the backdrop answers "what did the last save produce?".
   */
  async function runPreviewWithSlots(t: ContestTemplate, file: File | Blob, slots: CommittedSlot[]) {
    setStudioBusy(true); setStudioError(null);
    const op = ++studioSeq.current;
    try {
      const result = await previewContestTemplate(t.id, {
        sample: file,
        photoMode: studioDraft.photoMode,
        blendPreset: studioDraft.blendPreset,
        blendSettings: studioDraft.blendSettings,
        // Exactly the trim `saveStudio` applies at `:388`, because the route validates
        // this JSON with the same validator the PUT uses (Task 10) — a payload that
        // would be refused on save must be refused here too, or the two disagree.
        slotsJson: JSON.stringify(slots.map(({ _key, id, ...rest }) => ({
          ...rest,
          slotName: rest.slotName.trim(),
        }))),
      });
      if (!isCurrent(studioSeq.current, op)) return;
      replacePreview({
        url: URL.createObjectURL(result.blob),
        applied: result.applied,
        decisions: Object.entries(result.decisions).map(([k, v]) => `${k}: ${String(v)}`),
      });
    } catch (e) {
      setStudioError(e instanceof Error ? e.message : 'Could not render the preview');
    } finally {
      setStudioBusy(false);
    }
  }
```

`CommittedSlot` joins the `@/lib/template-layout/types` import line already being added in Step 3, next to `EditorSlot` and `EditorState`.

- [ ] **Step 6: Run the mount test, the admin suite, and type-check**

Run: `cd frontend-admin && npx vitest run tests/admin && npm run type-check`
Expected: all runnable files pass (report the file/test counts), no `error TS`.

- [ ] **Step 7: Drive it in the browser once, and screenshot**

Run: `cd frontend-admin && npm run dev` then open `/admin/voting/templates?contestId=<a real draft contest>`, expand a template, drag a slot, watch the backdrop update.
Expected: the box follows the pointer 1:1, the numeric fields show the new `x`/`y`, "previous render" appears then clears, and Save slots persists it. Record what you saw; a canvas nobody opened is not a delivered feature.

- [ ] **Step 8: Commit**

```bash
git add frontend-admin/app/admin/voting/templates/page.tsx frontend-admin/tests/admin/contests/slot-canvas-mount.test.ts
git commit -m "feat(contest-studio): mount the slot canvas over the template and edit the grid columns

The 260px preview that could not be interacted with is gone; the canvas writes the
same slotDrafts the numeric form does, so there is one geometry per slot.
snapToGrid/gridSize get their first UI twelve migrations after the columns were
added. Gesture-end previewing reuses the sample the admin already chose."
```

**Execution record (2026-11-29).** Red first: the mount test as written failed 7 of 7,
then passed 7 of 7 after five edits to `page.tsx` (imports, `toEditorSlot` +
`mergeCanvas`, the `canvasEditor` state, two `setCanvasEditor(null)` resets,
`updateSlot` widened to `string | number | boolean`) plus the two this task existed
for — the preview swap and the grid controls. `tests/admin` went 8 files / 133 tests
→ 9 files / **145 tests** with the same 10 `Failed to start forks worker` files and
the same pre-existing rc=1; `npm run type-check` rc=0 with 0 `error TS`.

Two of the plan's own pins were **already true at HEAD** and had to be strengthened
before they could be trusted:

| pin as planned | HEAD count | what it now asserts |
|---|---|---|
| `toMatch(/setSlotDrafts\(/)` | 7 occurrences | `/setSlotDrafts\(commitEditor\(/` — the coupling, not the call |
| `toContain('snapToGrid')` | 1 occurrence (`newDraft`) | `/updateSlot\(s\._key, 'snapToGrid'/` — that an admin can change it |

Eight source mutants, each a single substring swap, killed 7 distinct tests and every
one restored `page.tsx` to its pre-mutation hash (`7de954bcb14b106b…`): no import,
`pointerEvents: 'none'` re-added, gesture not committed, `'gridSize'` dropped, the
`snapToGrid` handler rewired to `cropMode`, the size guard removed, `locked: false`,
and one `setCanvasEditor(null)` deleted.

**Step 5 is deferred to Task 11, not skipped.** `previewContestTemplate` has no
`slotsJson` field yet (`grep -c slotsJson` over the service is 0), so a gesture-end
render would preview the *saved* geometry and disagree with the canvas. `onGestureEnd`
is mounted as a commented seam at the call site and Task 11 fills it.

**Step 7 — the browser pass, and what it caught.** `/admin/*` is gated by
`middleware.ts` (matcher `/admin/:path*`), this session has no admin session, and
creating one would write the shared dev database, which is out of bounds. The pass
therefore ran the real component through an untracked scratch route
(`app/scratch-slot-canvas/page.tsx`, two fixtures, an inline SVG backdrop, and a
`<pre id="probe">` that prints `commitEditor(state)`) — everything outside `/admin`
is public, so this is the same `SlotCanvas` the page mounts, not a copy.

Booting it needed one deviation from the plan's command: `next dev` with Turbopack
fails in this worktree with `Could not find the Next.js package (next/package.json)`
because `node_modules` is a symlink outside the project root, and the route answers
500 with `ENOENT … .next/dev/server/pages/_app/build-manifest.json`. `npx next dev
--webpack -p 3005` boots in ~1.1 s and serves the route (307 on `/admin/*`, as the
main checkout's 3001 does).

The defect: `move()` fed each pointer sample's *incremental* delta to the reducer,
which snaps the box it was given. Snapping a snapped box quantises at every event.
Measured on a `snapToGrid: true, gridSize: 20` slot — 40 screen px of horizontal
travel split into 8 events landed the box at `x: 300, y: 460`, i.e. +20 template px
per event rather than the +127.8/+191.2 the pointer actually covered. The same gesture
after the fix lands at `x: 260, y: 500` = `snap(140+127.8)`, `snap(300+191.2)`. A slow
drag (40 events of 3 screen px ≈ 9.6 template px each) left the box at 260/500 — correct,
since 9.6 px is under half a 20 grid — where the incremental version would have
compounded it. The fix is origin-relative: `begin` records `start.current` (pointer)
and `origin.current` (state, taken *after* the select the click makes so the gesture
includes its own selection), `move` computes `at - start` and reduces over
`origin.current` for `drag`, `resize` and `setRotation`; `latest.current` survives only
as what `end` reports. Five source pins in `slot-canvas.test.tsx`'s new
`describe('a gesture is measured from its origin')` hold the shape — including
`not.toMatch(/reduceEditor\(latest\.current/)` — and five mutants killed exactly them
(`SlotCanvas.tsx` restored to `42caa3908b64a1ca…` each time). The same edit made
`toTemplatePx` map onto the frame's **padding** box via `clientLeft`/`clientTop`: the
1 px border is 3.2 template px at 1080-wide-over-338-wide, most of the 4 px an
alignment guide tolerates.

What the browser confirmed without being asked to look for it: the projection is exact
(frame 340×604.44 with a 1 px border, so the hero box's left edge measures 68.81 =
25 + 140/1080 × 338); a click selects and produces 9 handle nodes where an unselected
box has none; and after a drag that ends with the hero's right edge on the badge's
left edge, the DOM carries one `[data-guide="x"]` at `left: 74.0741%` = 800/1080 —
the neighbour's edge, drawn by the page, not by a test.

Two things to carry: the duplicate `function end()` this task's edit produced is legal
JavaScript and left all 145 tests green — only `npm run type-check` (TS2393 ×2) saw it,
which is why Step 6 runs both; and `[data-slot="hero"]` is **not** a unique selector
once a box is selected, because the handles repeat the attribute — Task 12's
measurement must use `div[data-slot=…]`. The scratch route and the copied
`.env.local` are untracked and get deleted before the push (Task 13).

#### Execution record (2026-11-29, Task 9b) — the toolbar and the keyboard

**Why the task exists.** Tasks 4–7 gated twelve arms of `EditorAction` in
`editor.test.ts`, and Task 8's canvas dispatched four of them (`select`, `drag`,
`resize`, `setRotation`). The other eight had correct implementations and no caller, so
the plan's own deliverable — an admin editing a template — could not undo, delete,
re-order, add a slot, nudge with arrows or lock a ratio. Task 9b is not a renumbering:
it is the reachability half of Task 8, split out because it needed its own red.

**What was built.** Three seams, each testable without a DOM (frontend-admin's jsdom
corpus cannot start a forks worker on this Node; `editor.test.ts`'s header carries the
measurement):

- `src/lib/template-layout/keys.ts` — `editorKeyAction(key, mods): EditorAction | null`,
  plus `NUDGE_PX = 1` and `NUDGE_BIG_PX = 10`. Bare arrows nudge, Shift+arrows nudge by
  ten, Delete/Backspace delete, Escape clears, ⌘/Ctrl+Z undoes, the shifted chord and
  Ctrl+Y redo. Everything else is `null`, and `const bare = !mods.meta && !mods.ctrl &&
  !mods.alt` refuses the browser's own chords (Cmd+← is "back").
- `CANVAS_TOOLS` exported from `SlotCanvas.tsx` — nine `{ id, label, title, action,
  disabled }` entries. The predicates (`movable`, `sole`, `publishedOnly`) are functions
  of `EditorState`, so the grey-out rule and the reducer rule can be *called* in a test
  rather than quoted from source.
- In the component: `tabIndex={0}` + `onKeyDown={key}` on the frame, a `role="toolbar"`
  bar rendered **before** the frame (the frame is `overflow: hidden` and
  aspect-ratio-sized, so a bar inside it would be cropped on a tall canvas), and the
  refusal note under the existing `refreshing` note with `role="status"`.

**Red first.** The two new describes went in before the implementation. `slot-canvas.test.tsx`
printed `Tests 12 failed | 13 passed (25)` — the twelve being exactly the toolbar and
affordance tests — and `editor.test.ts`'s `mergeCanvas` describe printed 3 failures
against a module that did not export the function yet.

**Green.** `slot-canvas.test.tsx` 25, `keys.test.ts` 8, `editor.test.ts` 45,
`slot-canvas-mount.test.ts` 12 = 90 in one run. Scoped totals: `tests/admin/contests`
167 (9 files, from 143 at Task 12), `tests/admin` 176 (10 files).
`npm run type-check` rc=0. The CI admin lane's other command,
`NODE_ENV=production npm run check:mock-flags`, rc=0 (`✔ No unlisted modules ship mock.`).

**The bug this task earned.** Making `setAspectLock` reachable immediately exposed that
the page's local `mergeCanvas` rebuilt `state.slots` from `slotDrafts` on every render,
and `commitEditor` strips `aspectLock` because it is not a column — so the ratio flag was
set, then dropped before the next paint: a button that looked wired and did nothing, with
a green reducer suite the whole time. The fix moved `mergeCanvas` into
`src/lib/template-layout/editor.ts` and gave it the ratio carry
(`types.ts` calls it view state; `locked` needs no such carry because `toEditorSlot`
re-derives it from the template row). Now it has unit tests, and Mutant M11 kills it.

**A pin narrowed, then reverted.** My first draft replaced Task 9's
`not.toMatch(/reduceEditor\(latest\.current/)`) with three arm-specific negatives,
reasoning that a keyboard gesture has to compose on the ref. That is wrong here: the
mount passes `state={mergeCanvas(canvasEditor, slotDrafts.map(…), t)}`, so the prop is
re-derived from the form every render and the ref is the one thing that can be *behind*
it after a row switch — building on the ref could resurrect a closed template's slots. The
strict pin is restored verbatim and the keyboard/toolbar handlers dispatch against
`state`; `commit()` publishes always but calls `onGestureEnd` only when
`next.revision !== state.revision`, so a refusal renders its sentence without queueing a
sharp render of unchanged geometry (M4 is that claim's mutant).

**Mutation battery — 13 mutants, survivors 0.** Each mutant applied by unique-anchor
replace, the spec run, then `cp` restored and verified against the pre-mutation sha256
(`SlotCanvas.tsx 1472dc8a09…`, `keys.ts ed834f6d39…`, `editor.ts d2d90fe6f6…`):

| # | Mutation | Verdict |
|---|---|---|
| M1 | `movable`: `every` → `some` | RED 1/25 |
| M2 | `sole`: `length === 1` → `>= 1` | RED 1/25 |
| M3 | undo `disabled` → always enabled | RED 2/25 |
| M4 | preview gated on nothing | RED 1/25 |
| M5 | refusal renders generic prose | RED 1/25 |
| M6 | add never greyed | RED 1/25 |
| M7 | no `frame.current?.focus()` | RED 1/25 |
| M8 | redo chord → always undo | RED 1/8 |
| M9 | `bare` guard removed | RED 1/8 |
| M10 | markup ignores `disabled` | RED 1/25 |
| M11 | merge drops the ratio lock | RED 1/45 |
| M12 | merge reads drafts, not the view | RED 1/45 |
| M13 | `role="toolbar"` → `role="group"` | RED 1/25 |

Two harness notes worth keeping: the driver refuses — correctly — a mutant whose anchor
isn't unique, and my first table carried a trailing comma the source did not have, so M3
and M6 printed `NOT APPLIED` and the file was restored untouched; and rewriting those two
probe lines with `sed -i ''` matched nothing and silently re-ran the *old* script, which
is why the rerun reported the same "anchor occurs 0 times". Regenerating the script from
its header is the fix; trusting an in-place edit of a probe is not.

**Package-wide.** `npx vitest run` reports **28 files / 332 tests passed** alongside **71**
unhandled `Failed to start forks worker` errors (undici 8.12.3 binds
`zlib.createZstdDecompress`; `editor.test.ts`'s header and
`template-studio-request.test.ts` carry the original measurement). The errors are counted
separately from the tally, so the package-level exit status carries no information about
this diff — which is why every count above is a scoped run. Ten of the 71 land in
`tests/admin`, all in jsdom files this task does not touch.

**Citation sweep.** Making the toolbar reachable shifted files again, so the numeric
references this arc writes were re-opened and corrected: `keys.ts` and `keys.test.ts`
pointed at `editor.test.ts:29-37` for the worker measurement, which is the fixture's
closing brace — they now name the two headers that actually record it; `types.ts` cited
`slots/route.ts:82-91` for `validateSlots`'s finiteness rule, which Task 10 moved to
`src/server/template-studio/slots.ts`, and `layout-core.ts:98` for the `> 0` test that
lives on 99; `editor.ts` cited `types.ts:22` for `aspectLock` and now names the field.
Verified correct as written: `TemplateStudio.tsx:155` (`const locked = template.status
!== 'draft'`), `contestTemplatesService.ts:33-40` and `:57`, `imageCompositor.ts:237`
(`boxWidth = Math.round(slot.width * slot.scale)`), `template-resolver.ts:124`
(`export function toSlot`), the migration cites `20260405700000:121` and `:126-127`,
`snapping.ts:66`, and `types.ts:40/42/44` for refusal, revision and the guides block.
The web side had the same class of drift: `src/server/template-studio/slots.ts` cited
`slots/route.ts:58-121` and `:13-121` for a block that Task 10 deleted from that route, and
`template-studio-slots.test.ts` cited `slots/route.ts:58` for a local that no longer exists
there — both now name the commit (`6f231cf80`) whose parent still has those lines, and the
plan's Task 5 code block carries the `placement.ts:88` → `layout-core.ts:99` correction.
Task 1's own `placement.ts:31-167` / `:26-167` cites stay as they are: they describe the
tree the extraction was written against, which is the point of that step.

**Left for Task 13.** Retire `app/scratch-slot-canvas/` and the port-3005 `next dev
--webpack` server; run the admin gates and the web suite, including the blend lane; then
push and open PR #1190 against `feat/contest-template-studio`.

---

### Task 10: Move the slot validator out of the PUT route so the preview can share it

**Files:**
- Create: `frontend-web/src/server/template-studio/slots.ts`
- Modify: `frontend-web/app/api/admin/voting/contest-templates/[templateId]/slots/route.ts` — delete `:13-121` (the constants, `SlotInput`, `SlotsVerdict`, `validateSlots`) and `:239-260` (the row mapper), and extend the import block at `:5-9`
- Test: `frontend-web/tests/unit/voting/template-studio-slots.test.ts`

**Interfaces:**
- Consumes: `parseStudioSlotFields(raw: unknown): { ok: true; row } | { ok: false; code; error }` from `./authoring` (`authoring.ts:301`) — the four art columns only.
- Produces: `VALID_SLOT_TYPES`, `VALID_CROP_MODES`, `SLOT_ART_DEFAULTS`, `SlotInput`, `SlotsVerdict`, `validateSlots(raw: unknown): SlotsVerdict`, `toSlotRow(s: SlotInput, templateId: string | null, ordinal: number): Record<string, unknown>`, `toSlotRows(slots: SlotInput[], templateId: string): Record<string, unknown>[]`, `MAX_DRAFT_SLOTS = 24`, `draftSlotRows(raw: unknown): DraftSlotsVerdict`. Task 11's preview route calls `draftSlotRows`; the PUT route calls `validateSlots` and `toSlotRows`.

**Why this is its own task.** The studio's geometry rules live in `validateSlots` (`slots/route.ts:58-121`), which is a **local, unexported** function inside the PUT route. The only slot validator reachable from elsewhere, `parseStudioSlotFields`, reads exactly four fields — `imageUrl`, `anchor`, `bleed`, `faceProtect` (`authoring.ts:301-340`) — and ignores geometry: it never looks at `x`, `width` or `zIndex`. So a draft slot handed to the preview route through that function alone would accept `x: "wide"` and composite a box at `NaN`. The preview needs the *writer's* rules, and the way to get them without inventing a second, weaker copy of the truth is to move the rules to a module both routes import. This task changes no behaviour; the three existing specs are the proof.

The same reading corrects spec D1, which attributed draft-slot validation to `parseStudioSlotFields`. Step 6 amends that sentence in the same commit, so the document and the code agree before anything builds on the claim.

- [ ] **Step 1: Create the module by moving code, not rewriting it**

Create `frontend-web/src/server/template-studio/slots.ts`. Everything between the two `MOVVED FROM slots/route.ts` markers below is copied **character-for-character** from `slots/route.ts:13-121`, and `toSlotRow` is that file's `:239-260` object literal with `template_id` made conditional:

```typescript
/**
 * `template_slots` rules: what a slot row must contain, and how a validated slot
 * becomes a storage row.
 *
 * These rules lived inside the PUT route (`slots/route.ts:58-121`), which was fine
 * while saving was the only thing that needed them. The studio's preview now answers
 * questions about **unsaved** geometry, and it must apply the same rules: a preview
 * that accepts a shape the writer would refuse shows the operator a composite they
 * cannot create. So the validator moved here rather than being copied, and the PUT
 * route imports it. Nothing below changes a sentence, a status, or a row.
 *
 * `authoring.ts` is not a substitute and is not the owner: `parseStudioSlotFields`
 * validates the four art columns and nothing else, because the art URL has to pass
 * the same host-trust test the compositing reader applies. Geometry is this file's.
 */
import { parseStudioSlotFields } from './authoring';

// ---- moved from app/api/admin/voting/contest-templates/[templateId]/slots/route.ts:13-121
const VALID_SLOT_TYPES = new Set(['contestant', 'runner_up', 'badge', 'logo', 'custom']);
const VALID_CROP_MODES = new Set(['cover', 'contain', 'fill', 'none']);

/**
 * The stored defaults for the four P2 art columns (`20272200000000_contest_photo_blend.sql`),
 * written here rather than left to the DDL because the slot route *replaces* rows: a
 * payload that omits `anchor` has to produce the same row as one that sends
 * `'auto'`, and the response the admin reads back has to describe the row that
 * actually exists.
 */
const SLOT_ART_DEFAULTS = {
  image_url: null,
  anchor: 'auto',
  bleed: false,
  face_protect: true,
} as const;

export interface SlotInput {
  slotName: string;
  slotType: string;
  slotOrder: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  scale: number;
  cropMode: string;
  borderRadius: number;
  opacity: number;
  snapToGrid?: boolean;
  gridSize?: number;
  /**
   * The slot's own art (spec §4): an overlay cut-out placed in the frame, plus how
   * it is fitted. Validated by `parseStudioSlotFields`, which also applies the same
   * host-trust rule the compositing reader enforces — an art URL the renderer will
   * refuse to fetch is a 400 at save time, not a template that silently composites
   * without its art.
   */
  artColumns: Record<string, unknown>;
}

export type SlotsVerdict = { ok: true; slots: SlotInput[] } | { ok: false; error: string; code?: string };

function validateSlots(raw: unknown): SlotsVerdict {
  if (!Array.isArray(raw)) return { ok: false, error: 'slots must be an array' };

  const slots: SlotInput[] = [];
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i];
    if (!s || typeof s !== 'object') return { ok: false, error: `slots[${i}] must be an object` };

    const required: (keyof SlotInput)[] = [
      'slotName', 'slotType', 'slotOrder', 'x', 'y', 'width', 'height',
      'rotation', 'zIndex', 'scale', 'cropMode', 'borderRadius', 'opacity',
    ];
    for (const field of required) {
      if (s[field] === undefined) return { ok: false, error: `slots[${i}].${field} is required` };
    }
    if (typeof s.slotName !== 'string' || !s.slotName.trim()) {
      return { ok: false, error: `slots[${i}].slotName must be a non-empty string` };
    }
    if (!VALID_SLOT_TYPES.has(s.slotType)) {
      return { ok: false, error: `slots[${i}].slotType must be one of ${[...VALID_SLOT_TYPES].join(', ')}` };
    }
    if (!VALID_CROP_MODES.has(s.cropMode)) {
      return { ok: false, error: `slots[${i}].cropMode must be one of ${[...VALID_CROP_MODES].join(', ')}` };
    }
    const numericFields: (keyof SlotInput)[] = [
      'slotOrder', 'x', 'y', 'width', 'height', 'rotation', 'zIndex', 'scale', 'borderRadius', 'opacity',
    ];
    for (const field of numericFields) {
      if (typeof s[field] !== 'number' || !Number.isFinite(s[field] as number)) {
        return { ok: false, error: `slots[${i}].${field} must be a number` };
      }
    }

    // One validator for both request shapes, and the reason lives here rather than
    // in the create route: `imageUrl` has to pass the same trust test the renderer
    // applies, so a client that can PUT a slot can never store art that will not
    // composite.
    const art = parseStudioSlotFields(s);
    if (!art.ok) {
      return { ok: false, code: art.code, error: `slots[${i}]: ${art.error}` };
    }

    slots.push({
      slotName: s.slotName,
      slotType: s.slotType,
      slotOrder: s.slotOrder,
      x: s.x,
      y: s.y,
      width: s.width,
      height: s.height,
      rotation: s.rotation,
      zIndex: s.zIndex,
      scale: s.scale,
      cropMode: s.cropMode,
      borderRadius: s.borderRadius,
      opacity: s.opacity,
      snapToGrid: typeof s.snapToGrid === 'boolean' ? s.snapToGrid : undefined,
      gridSize: typeof s.gridSize === 'number' ? s.gridSize : undefined,
      artColumns: art.row,
    });
  }

  return { ok: true, slots };
}
// ---- end moved block

/**
 * One validated slot, in the shape `template_slots` stores: snake_case, because that
 * is what `toSlot` in `registration/template-resolver.ts:124` reads, and the preview
 * must hand `selectPreviewSlots` the same field names a real row has.
 *
 * `templateId === null` is the draft case (Task 11): the row gets a synthetic `id`,
 * which `toSlot` needs for its identity, and **no `template_id`**, so a draft row
 * cannot be inserted by accident — the column is `NOT NULL REFERENCES`, so a misuse
 * fails loudly at the database rather than writing a slot onto someone's template.
 */
export function toSlotRow(s: SlotInput, templateId: string | null, ordinal: number): Record<string, unknown> {
  return {
    ...(templateId === null ? { id: `draft-slot-${ordinal}` } : { template_id: templateId }),
    slot_name: s.slotName,
    slot_type: s.slotType,
    slot_order: s.slotOrder,
    x: s.x,
    y: s.y,
    width: s.width,
    height: s.height,
    rotation: s.rotation,
    z_index: s.zIndex,
    scale: s.scale,
    crop_mode: s.cropMode,
    border_radius: s.borderRadius,
    opacity: s.opacity,
    ...(s.snapToGrid !== undefined ? { snap_to_grid: s.snapToGrid } : {}),
    ...(s.gridSize !== undefined ? { grid_size: s.gridSize } : {}),
    // Defaults first, then whatever the payload stated: an omitted field stores the
    // column default, a stated field stores the value the validator accepted.
    ...SLOT_ART_DEFAULTS,
    ...s.artColumns,
  };
}

export function toSlotRows(slots: SlotInput[], templateId: string): Record<string, unknown>[] {
  return slots.map((s, i) => toSlotRow(s, templateId, i + 1));
}

/**
 * An editor's unsaved layout, capped.
 *
 * 24 is the console's own ceiling, not the database's: `template_slots` has no
 * row-count CHECK, and `publish_contest_template` (20272300000000:168-172) only
 * insists on at least one `contestant` slot. The cap exists because each row this
 * function accepts costs a crop in the composite, so an uncapped array is a
 * request-time CPU bill; a caller sending hundreds of rows is a bug or an attempt.
 */
export const MAX_DRAFT_SLOTS = 24;

export type DraftSlotsVerdict =
  | { ok: true; rows: Record<string, unknown>[] }
  | { ok: false; code: string; error: string };

export function draftSlotRows(raw: unknown): DraftSlotsVerdict {
  if (Array.isArray(raw) && raw.length === 0) {
    return {
      ok: false,
      code: 'draft_slots_invalid',
      error: 'slotsJson was empty — omit it to preview what is stored, or send the layout you are looking at',
    };
  }
  if (Array.isArray(raw) && raw.length > MAX_DRAFT_SLOTS) {
    return {
      ok: false,
      code: 'draft_slots_invalid',
      error: `slotsJson holds ${raw.length} slots; the editor caps at ${MAX_DRAFT_SLOTS}`,
    };
  }
  const verdict = validateSlots(raw);
  if (!verdict.ok) {
    // Keep the writer's sentence and its code, prefixed with where it came from, so
    // the operator's fix is the same field they would fix before pressing Save.
    return { ok: false, code: verdict.code ?? 'draft_slots_invalid', error: `slotsJson: ${verdict.error}` };
  }
  return { ok: true, rows: verdict.slots.map((s, i) => toSlotRow(s, null, i + 1)) };
}

export { VALID_CROP_MODES, VALID_SLOT_TYPES, SLOT_ART_DEFAULTS, validateSlots };
```

Two mechanical notes the executor needs. First, `validateSlots` is declared `function` here and re-exported at the bottom because the moved block is verbatim; adding `export` to the declaration and deleting the trailing `export { … }` list is the equivalent tidy version — pick one, do not do both. Second, the route also used `uuidOr` and `isEditableStatus`; those stay in `authoring.ts` and the route keeps importing them.

- [ ] **Step 2: Point the PUT route at the module**

In `slots/route.ts`, delete `:13-121` and replace the mapper at `:239-260` with `const rows = toSlotRows(slots, templateUuid);`. The import block becomes:

```typescript
import {
  isEditableStatus,
  parseStudioSlotFields,
  uuidOr,
} from '@/src/server/template-studio/authoring';
import { toSlotRows, validateSlots, type SlotInput, type SlotsVerdict } from '@/src/server/template-studio/slots';
```

`parseStudioSlotFields` stays imported by the route only if some other branch still calls it — grep the file after the deletion (`grep -n parseStudioSlotFields slots/route.ts`) and drop it from the import list if the count is zero, because the web `type-check` treats an unused import as an error under this repo's ESLint config.

- [ ] **Step 3: Write the test that the extraction makes possible**

Create `frontend-web/tests/unit/voting/template-studio-slots.test.ts`. The refusals are asserted **by their exact sentences**: these strings are what an operator reads, and an extraction that quietly reworded one is a behaviour change.

```typescript
// @vitest-environment node
/**
 * The slot rules, reached without a database or an HTTP request.
 *
 * Before this file existed these rules could only be exercised through the PUT
 * route, which needs an authenticated Supabase client; `validateSlots` was
 * unexported. Every sentence asserted below is copied from the route's own text, so
 * the spec fails if the extraction paraphrases it. The draft cases are Task 11's
 * reason for the move: a preview must refuse what a save refuses.
 */
import { describe, expect, it } from 'vitest';
import { MAX_DRAFT_SLOTS, draftSlotRows, toSlotRow, validateSlots } from '@/src/server/template-studio/slots';

const camel = (over: Record<string, unknown> = {}) => ({
  slotName: 'Contestant', slotType: 'contestant', slotOrder: 0,
  x: 100, y: 200, width: 300, height: 400, rotation: 0, zIndex: 0, scale: 1,
  cropMode: 'cover', borderRadius: 0, opacity: 1,
  imageUrl: null, anchor: 'auto', bleed: false, faceProtect: true,
  snapToGrid: false, gridSize: 10, ...over,
});

describe('validateSlots', () => {
  it('accepts the shape the console sends and materialises art columns', () => {
    const out = validateSlots([camel()]);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.slots[0].artColumns).toMatchObject({ image_url: null, anchor: 'auto' });
  });

  it('refuses a non-array with the writer\'s own sentence', () => {
    expect(validateSlots({ nope: true })).toEqual({ ok: false, error: 'slots must be an array' });
  });

  it('refuses a missing geometry field by name and index', () => {
    const bad = camel() as Record<string, unknown>;
    delete bad.height;
    expect(validateSlots([camel(), bad]).ok).toBe(false);
    expect((validateSlots([bad]) as { error: string }).error).toBe('slots[0].height is required');
  });

  it('refuses a non-numeric x — the case parseStudioSlotFields is blind to', () => {
    const out = validateSlots([camel({ x: 'wide' })]);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe('slots[0].x must be a number');
  });

  it('refuses an unknown slot type, naming the legal set', () => {
    const out = validateSlots([camel({ slotType: 'watermark' })]);
    if (out.ok) throw new Error('expected refusal');
    expect(out.error).toBe('slots[0].slotType must be one of contestant, runner_up, badge, logo, custom');
  });

  it('refuses an unknown crop mode', () => {
    const out = validateSlots([camel({ cropMode: 'stretch' })]);
    if (out.ok) throw new Error('expected refusal');
    expect(out.error).toBe('slots[0].cropMode must be one of cover, contain, fill, none');
  });

  it('refuses a blank slot name', () => {
    const out = validateSlots([camel({ slotName: '   ' })]);
    if (out.ok) throw new Error('expected refusal');
    expect(out.error).toBe('slots[0].slotName must be a non-empty string');
  });

  it('propagates the art validator\'s code for an untrusted image host', () => {
    const out = validateSlots([camel({ imageUrl: 'https://evil.example/x.png' })]);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBeTruthy();
  });
});

describe('toSlotRow', () => {
  const slot = (validateSlots([camel()]) as { ok: true; slots: never[] }).slots[0];

  it('writes snake_case storage names and no camelCase leftovers', () => {
    const row = toSlotRow(slot, 'aaaaaaaa-1111-4111-8111-111111111111', 1);
    expect(row).toMatchObject({
      template_id: 'aaaaaaaa-1111-4111-8111-111111111111',
      slot_name: 'Contestant', z_index: 0, crop_mode: 'cover', border_radius: 0, grid_size: 10,
    });
    expect(row).not.toHaveProperty('zIndex');
    expect(row).not.toHaveProperty('slotName');
  });

  it('turns a draft into a row with an id but no template_id, so it cannot be inserted', () => {
    const row = toSlotRow(slot, null, 3);
    expect(row.id).toBe('draft-slot-3');
    expect(row).not.toHaveProperty('template_id');
  });
});

describe('draftSlotRows', () => {
  it('returns storage-shaped rows for a valid draft', () => {
    const out = draftSlotRows([camel(), camel({ slotName: 'Ribbon', slotType: 'badge', slotOrder: 1 })]);
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.rows).toHaveLength(2);
      expect(out.rows[1]).toMatchObject({ slot_name: 'Ribbon', slot_type: 'badge' });
    }
  });

  it('refuses an empty array rather than previewing a template with no slots', () => {
    const out = draftSlotRows([]);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe('draft_slots_invalid');
  });

  it('refuses more slots than the editor allows, quoting both numbers', () => {
    const many = Array.from({ length: MAX_DRAFT_SLOTS + 1 }, (_, i) => camel({ slotName: `S${i}`, slotOrder: i }));
    const out = draftSlotRows(many);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toContain(`${MAX_DRAFT_SLOTS + 1} slots`);
  });

  it('quotes the writer sentence for a bad draft, so the fix matches the Save form', () => {
    const out = draftSlotRows([camel({ scale: Number.NaN })]);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe('slotsJson: slots[0].scale must be a number');
  });
});
```

- [ ] **Step 4: Run the new spec**

Run: `cd frontend-web && npx vitest run tests/unit/voting/template-studio-slots.test.ts`
Expected: PASS, 14 tests (8 in `validateSlots`, 2 in `toSlotRow`, 4 in `draftSlotRows`). If a refusal sentence differs, the moved block was edited — diff it against `git show HEAD:frontend-web/app/api/admin/voting/contest-templates/[templateId]/slots/route.ts` and restore the text, do not change the assertion.

- [ ] **Step 5: Prove the extraction changed no behaviour**

Run: `cd frontend-web && npx vitest run tests/unit/voting/contest-templates-admin-api.test.ts tests/unit/voting/contest-templates-studio.test.ts tests/unit/voting/template-studio-preview.test.ts tests/unit/voting/template-studio-lifecycle.test.ts`
Expected: the same file/test counts as before the move. Capture the pre-move numbers first (`git stash` is not needed — run this command **before** Step 1 and keep the output) and put both lines in the PR body. An extraction that changes no behaviour ends with the existing specs green and the counts identical.

- [ ] **Step 6: Amend the spec sentence this task disproved**

`docs/superpowers/specs/2026-11-29-contest-template-authoring-design.md`, decision D1, currently says draft slots are "validated **per row** by the existing `parseStudioSlotFields` (`authoring.ts:301`)". Replace that clause with: "validated by `validateSlots`, moved out of the PUT route into `template-studio/slots.ts` for exactly this purpose — `parseStudioSlotFields` covers the four art columns and no geometry." Keep the rest of D1; it still holds.

- [ ] **Step 7: Type-check and commit**

Run: `cd frontend-web && npm run type-check`
Expected: no `error TS`.

```bash
git add frontend-web/src/server/template-studio/slots.ts \
        'frontend-web/app/api/admin/voting/contest-templates/[templateId]/slots/route.ts' \
        frontend-web/tests/unit/voting/template-studio-slots.test.ts \
        docs/superpowers/specs/2026-11-29-contest-template-authoring-design.md
git commit -m "refactor(studio): move the slot validator out of the PUT route into a shared module

validateSlots owned the geometry rules from inside slots/route.ts:58-121, so the
preview had nothing to reuse: parseStudioSlotFields validates the four art columns
and never reads x, width or zIndex, which means a draft handed to it would accept
x: \"wide\" and composite a NaN box. Moving the rules — plus the row mapper, whose
template_id is now conditional so a draft row cannot be inserted by accident —
leaves PUT behaviour identical and gives Task 11 a validator that refuses what a
save refuses. Spec D1's attribution to parseStudioSlotFields is corrected here.

Behaviour-preserving: the four existing studio specs report the same counts before
and after; the new spec asserts every refusal sentence verbatim."
```

#### Execution record (2026-11-29, Task 10)

Red first, as written. The spec was created before the module and run alone:
`Test Files 1 failed (1) / Tests no tests`, `Error: Cannot find package
'@/src/server/template-studio/slots'`, rc=1.

**Counts.** The plan estimated 14 tests; the file that got written has **19** —
10 in `validateSlots`, 4 in `toSlotRow`, 5 in `draftSlotRows`. The extra ones are the
two cases the estimate skipped that the routes actually depend on: `validateSlots([])`
must be **accepted** (the PUT clears a template's slots by replacing it with nothing, so
a validator that refused the empty list would silently delete the "remove all slots"
capability), and a payload that says nothing about art must yield an **empty**
`artColumns` map, because the PUT's `ownsArt` guard is literally
`s.artColumns.image_url !== undefined`. Materialising a default there would turn the
shipped console's geometry-only PUT into an art-deleting one.

Gates, in order, all on the tree being committed:

| Command | Result |
| --- | --- |
| new spec alone (pre-implementation) | rc=1, `Cannot find package …/slots`, 0 tests |
| new spec alone (post-implementation) | rc=0, 1 file, **19 passed** |
| the four pre-existing specs — **before** the move | rc=0, 4 files, **125 passed** |
| the same four — **after** the move | rc=0, 4 files, **125 passed** |
| all five together | rc=0, 5 files, **144 passed** |
| `npm run type-check` | rc=0, **0** `error TS` lines |

**The move is verbatim, and that was measured rather than asserted.** `git
show HEAD:…/slots/route.ts` lines 13–121 were diffed against the new module's moved
block: 109 lines in, 109 out, **one** differing line, and it is a comment pronoun —
"because this route *replaces* rows" became "because the slot route *replaces* rows",
which is required because the code no longer lives in a route. Zero code lines differ.
The `export ` prefixes were normalised away before comparing, and `validateSlots` is
exported at its declaration with the trailing `export { … }` list reduced to the three
constants, per the plan's "pick one, do not do both" note.

**Mutants (7 applied, 7 killed, 0 survivors).** Driver kept outside the repo
(`/tmp/mutate-slots-t10.py`); each mutant ran the new spec **plus** the four pre-existing
specs, then restored `slots.ts` by `cp` and re-checked the sha256
(`7a8b80dce6155a68…` identical before the battery and after it).

| Mutant | Killed by |
| --- | --- |
| M1 reword the non-array sentence | 1 — `refuses a non-array with the writer's own sentence` |
| M2 stop writing the art defaults | 3 — two new, **and the pre-existing** `writes the column defaults for the fields a plain geometry payload omits` |
| M3 let a draft row carry `template_id` | 2 — `turns a draft into a row with an id but no template_id`, `returns storage-shaped rows for a valid draft` |
| M4 drop the `slotsJson:` prefix | 2 — `quotes the writer sentence for a bad draft`, `keeps the art validator's code through the slotsJson prefix` |
| M5 raise the cap to 240 | 1 — `refuses more slots than the editor allows` |
| M6 accept `NaN` geometry | 2 — `refuses a non-numeric x`, `quotes the writer sentence for a bad draft` |
| M7 let an empty draft through | 1 — `refuses an empty array rather than previewing a template with no slots` |

Two of those rows are worth reading twice. **M2 killing a pre-existing test** is the
behaviour-preservation proof the plan asked for, stated stronger: the extraction is
guarded by assertions written before it existed, running through the real PUT route with
a mocked Supabase (`calls.insertRows`), not only by the new file. **M5 needed a pin the
plan did not have**: a spec that reads the cap only through `MAX_DRAFT_SLOTS` recomputes
"241 slots … caps at 240" and passes, so the test now asserts `expect(MAX_DRAFT_SLOTS).toBe(24)`
— the decision, not the symbol.

**A driver bug worth recording, because it is this arc's recurring trap.** The first
battery run printed all seven mutants as `KILLED` with `survivors: 0` and looked like a
clean pass. Its baseline line read `rc=1 … | ? | failures=0` — a mutant run that fails
identically to a green run. Cause: the driver passed `frontend-web/tests/…` to vitest
while its `cwd` was already `frontend-web`, so no test file matched and every exit code
was 1. The verdicts were measuring the driver. Fixed by making the paths relative to the
vitest cwd and by refusing to report a verdict when the summary line is absent (the
driver now returns `PROBE BROKEN: no summary`). Nothing was concluded from the first run.

**Spec D1 amended as Step 6 required.** The sentence crediting `parseStudioSlotFields`
with draft-slot validation is replaced with the moved `validateSlots`, and the
parenthetical now says what was learned by reading the function: four art columns, no
geometry, `x: "wide"` accepted, and the storage-shape mapper is the route's literal (now
`toSlotRow`), not something `authoring.ts` returns. That last clause also corrects the
spec's "so `slotRows` needs no new mapping" claim, which was wrong for the same reason.

---

### Task 11: Preview the unsaved draft — `slotsJson` through the route

**Files:**
- Modify: `frontend-web/app/api/admin/voting/contest-templates/[templateId]/preview/route.ts` (read the part before the DB read, `:100-113`)
- Modify: `frontend-admin/src/services/contestTemplatesService.ts` (`PreviewRequest`, `previewContestTemplate`, `slotsJsonForPreview`)
- Test: `frontend-web/tests/unit/voting/preview-draft-slots.test.ts`

**Interfaces:**
- Consumes: `draftSlotRows(raw: unknown): DraftSlotsVerdict` and `toSlotRows` from `@/src/server/template-studio/slots` (Task 10); `buildPreview({ template, slotRows, sampleBytes, overrides })` (`preview.ts:159`); the route's existing `text(form, name)` helper.
- Produces: a preview that answers "what would **these** boxes render?", which is the question a canvas asks. Task 9's `runPreviewWithSlots` and Task 12's sharp proof both use it. `PreviewRequest.slotsJson?: string`.

There is no new field on `PreviewOverrides`, and that is deliberate: `PreviewInput.slotRows` is already `readonly Record<string, unknown>[]` in **storage shape** (`preview.ts:89-95`), consumed by `selectPreviewSlots` at `preview.ts:131`. Draft rows are storage-shaped by construction (Task 10's `toSlotRow`), so they ride in through the parameter the function already has. `PreviewOverrides` (`:80-87`) stays the six art knobs it is today.

- [ ] **Step 1: Write the failing test**

Create `frontend-web/tests/unit/voting/preview-draft-slots.test.ts`. It exercises the **route**, because the thing at risk is which rows reach `buildPreview`, and that decision lives in the handler.

```typescript
// @vitest-environment node
/**
 * The preview route must answer about geometry nobody has saved.
 *
 * The handler reads `template_slots` for the template (that route's `.from('template_slots')` block),
 * which was right while Save was the only way to change a slot. With a canvas it is
 * wrong: the operator drags a box and the backdrop keeps the old layout, and a
 * backdrop that disagrees with the editor is worse than no backdrop at all. So the
 * caller may send `slotsJson`, and when it does the stored read is skipped — fewer
 * queries, and no chance of mixing a saved row with a draft one.
 *
 * `buildPreview` is mocked: this file is about row provenance, and the composite
 * itself is gated by template-studio-preview.test.ts and, in pixels, by Task 12.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const buildPreview = vi.fn();
const selectChain = vi.fn();
const maybeSingle = vi.fn();
const eq = vi.fn(() => ({ order: vi.fn(() => Promise.resolve({ data: [{ slot_name: 'Stored' }] })), maybeSingle }));

vi.mock('@/src/server/template-studio/preview', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/src/server/template-studio/preview');
  return { ...actual, buildPreview: (input: unknown) => buildPreview(input) };
});
vi.mock('@/src/server/admin/auth', () => ({ assertAdminPermission: vi.fn(async () => undefined) }));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      select: () => ({ eq: () => (table === 'template_slots' ? { order: selectChain } : { maybeSingle }) }),
    }),
  }),
}));

const { POST } = await import('@/src/app/api/admin/voting/contest-templates/[templateId]/preview/route');

const camelSlot = (over: Record<string, unknown> = {}) => ({
  slotName: 'Contestant', slotType: 'contestant', slotOrder: 0,
  x: 100, y: 200, width: 300, height: 400, rotation: 0, zIndex: 0, scale: 1,
  cropMode: 'cover', borderRadius: 0, opacity: 1,
  imageUrl: null, anchor: 'auto', bleed: false, faceProtect: true, ...over,
});

async function post(form: FormData) {
  const request = new Request('https://x/api', { method: 'POST', body: form });
  return POST(request as never, { params: Promise.resolve({ templateId: 'aaaaaaaa-1111-4111-8111-111111111111' }) });
}

function formWith(parts: Record<string, string>) {
  const form = new FormData();
  for (const [k, v] of Object.entries(parts)) form.set(k, v);
  form.set('sample', new Blob([Buffer.from('x')], { type: 'image/png' }));
  return form;
}

beforeEach(() => {
  buildPreview.mockReset().mockResolvedValue({ ok: false, status: 400, code: 'stub', error: 'stub stops before pixels' });
  maybeSingle.mockReset().mockResolvedValue({ data: { id: 'aaaaaaaa-1111-4111-8111-111111111111', width: 1080, height: 1350 }, error: null });
  selectChain.mockReset().mockResolvedValue({ data: [{ slot_name: 'Stored' }], error: null });
});

describe('preview with slotsJson', () => {
  it('passes draft rows through in storage shape and skips the stored read', async () => {
    await post(formWith({ slotsJson: JSON.stringify([camelSlot({ slotName: 'Draft' })]) }));
    expect(buildPreview).toHaveBeenCalledTimes(1);
    const input = buildPreview.mock.calls[0][0] as { slotRows: Record<string, unknown>[] };
    expect(input.slotRows[0]).toMatchObject({ slot_name: 'Draft', z_index: 0, crop_mode: 'cover' });
    expect(input.slotRows[0]).not.toHaveProperty('template_id');
    expect(selectChain).not.toHaveBeenCalled();
  });

  it('reads the stored rows when the part is absent, which is today\'s behaviour', async () => {
    await post(formWith({}));
    expect(selectChain).toHaveBeenCalledTimes(1);
    const input = buildPreview.mock.calls[0][0] as { slotRows: Record<string, unknown>[] };
    expect(input.slotRows[0]).toMatchObject({ slot_name: 'Stored' });
  });

  it('refuses a draft the writer would refuse, with the writer\'s sentence', async () => {
    const res = await post(formWith({ slotsJson: JSON.stringify([camelSlot({ x: 'wide' })]) }));
    expect(res.status).toBe(400);
    expect(buildPreview).not.toHaveBeenCalled();
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('slots[0].x must be a number');
  });

  it('refuses malformed JSON rather than falling back to the stored layout', async () => {
    const res = await post(formWith({ slotsJson: '[{oops' }));
    expect(res.status).toBe(400);
    expect(buildPreview).not.toHaveBeenCalled();
  });

  it('refuses an empty array instead of previewing a slot-less template', async () => {
    const res = await post(formWith({ slotsJson: '[]' }));
    expect(res.status).toBe(400);
    expect(buildPreview).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend-web && npx vitest run tests/unit/voting/preview-draft-slots.test.ts`
Expected: FAIL — the part is ignored, so case 1 sees the stored read happen and case 3 gets a 200-class stub refusal instead of the validator's sentence. Record which cases are red; all five should be.

- [ ] **Step 3: Read the part before the database**

In `preview/route.ts`, insert immediately after the `overrides` object (`:76-83`) and **before** `createAdminClient()` (`:85`), so a bad draft costs no queries:

```typescript
    // Draft geometry wins over the stored rows and skips their read: the caller is
    // asking what *these* boxes render, and mixing a saved row into the answer is
    // how a backdrop starts disagreeing with the editor. Nothing here writes — D3
    // still holds, and `draftSlotRows` returns rows with no `template_id` so they
    // could not be inserted even if this file grew a write path by mistake.
    let draftRows: Record<string, unknown>[] | null = null;
    const slotsJson = text(form, 'slotsJson');
    if (slotsJson !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(slotsJson);
      } catch {
        return errorResponse('slotsJson is not valid JSON', 400, 'draft_slots_invalid');
      }
      const verdict = draftSlotRows(parsed);
      if (!verdict.ok) return errorResponse(verdict.error, 400, verdict.code);
      draftRows = verdict.rows;
    }
```

then change the guard at `:101` from `if (template)` to `if (template && draftRows === null)` and, after the block, `slotRows = draftRows ?? slotRows;`. `slotRows` is already declared `let` at `:100`. Add `draftSlotRows` to the route's import from `@/src/server/template-studio/slots`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd frontend-web && npx vitest run tests/unit/voting/preview-draft-slots.test.ts tests/unit/voting/template-studio-preview.test.ts`
Expected: new file 5 tests PASS; the existing preview spec unchanged — including its D3 canary, which scans `preview.ts` for the write surface and must stay green because this task added no write.

- [ ] **Step 5: Send it from the admin**

In `contestTemplatesService.ts`, add to `PreviewRequest`:

```typescript
  /**
   * Unsaved layout, as the Save payload's own camelCase array, JSON-encoded. The
   * preview route runs it through the writer's `validateSlots`, so a preview can
   * never show geometry that Save would refuse. Absent means: render what is stored.
   */
  slotsJson?: string;
```

and in `previewContestTemplate`'s form builder, after the `scale` line (`:444-446`):

```typescript
  if (input.slotsJson !== undefined) form.set('slotsJson', input.slotsJson);
```

Task 9's `runPreviewWithSlots` is the only caller that sets it, from `slotDrafts` with `_key` removed — the same trim `saveSlots` already makes (`slotDrafts.map(({ _key, id, ...rest })`), so reuse that expression rather than writing a second one.

- [ ] **Step 6: Type-check, run both unit suites, commit**

Run: `cd frontend-web && npm run type-check && npx vitest run tests/unit/voting tests/unit/photo-jobs/blend`
Expected: no `error TS`; no new failures against the counts recorded in Task 10 Step 5.

```bash
git add 'frontend-web/app/api/admin/voting/contest-templates/[templateId]/preview/route.ts' \
        frontend-web/tests/unit/voting/preview-draft-slots.test.ts \
        frontend-admin/src/services/contestTemplatesService.ts
git commit -m "feat(studio): let a preview answer about unsaved slot geometry

The canvas drags boxes that are not stored yet while the preview read
template_slots, so the backdrop disagreed with the editor on every gesture. A
slotsJson part now carries the draft, validated by the writer's own validateSlots
and capped at 24 rows, and the stored read is skipped when it arrives — fewer
queries and no mixed saved/draft answer. Draft rows arrive as storage-shaped
records with no template_id, so they enter through PreviewInput.slotRows, the
parameter buildPreview already has; no override field was invented.

Still writes nothing: the response is the product, and the D3 canary in
template-studio-preview.test.ts is unchanged and green."
```

#### Execution record (2026-11-29, Task 11)

**Step 5 changed shape, and the reason is worth keeping.** The plan said the page
should reuse `saveSlots`'s `({ _key, id, ...rest })` trim to build `slotsJson`.
Reading the file first showed that expression already appears **twice** — line 361
and line 458, two save paths — so a third copy would have made three mappers for one
payload. Instead `slotsJsonForPreview(slots)` lives in the service and maps through
`toWireSlot`, the function `replaceTemplateSlots` uses, and the new test proves the
equivalence by *asking the save path what it sent*: `JSON.parse(slotsJsonForPreview(s))`
must equal `bodyOf(calls[0]).slots`. It returns `null` rather than throwing on a slot
that omits `imageUrl` — that omission is a raise on the save path (it would clear
somebody's ribbon) and a pointer-up handler must not crash over it.

**Red, honestly recorded.** `TypeError: slotsJsonForPreview is not a function` ×3,
`Tests 3 failed | 23 passed (26)`.

**Then the mount pin caught a task that had not actually been done.** Two planned
insertions were never applied — one because I wrote the code into my own notes instead
of into the file, one because a `python3 - <<'PY'` edit aborted on a failed `assert`
and printed nothing — and the page still had `async function runPreview(t, file)` with
no `queueCanvasPreview` at all (`PAGE.indexOf('function queueCanvasPreview(')` → `-1`).
The new `slot-canvas-mount.test.ts` describe failed on exactly that (`expected -1 to be
greater than -1`) while the seven pre-existing pins stayed green. Two of its own
assertions were also wrong and were fixed, not the product: the trim count is 2, not 1
(measured against `git show HEAD:frontend-admin/app/admin/voting/templates/page.tsx`,
which also printed 2), and one block I meant to anchor on — a multi-line `toEditorSlot`
— does not exist in that form (the real body is `return { ...d, locked: t.status !==
'draft' };`); the Edit tool's exact-match refusal is what surfaced that.

**Gates.**

| gate | command | result |
| --- | --- | --- |
| web types | `cd frontend-web && npm run type-check` | rc=0, `grep -c "error TS"` → 0 |
| web units | `npx vitest run tests/unit/voting tests/unit/photo-jobs/blend` | **84 files / 782 passed \| 1 todo (783)**, rc=0 |
| D3 canary | same run | `template-studio-preview.test.ts (28 tests)` unchanged; `preview-draft-slots.test.ts (7 tests)` green |
| admin types | `cd frontend-admin && npm run type-check` | rc=0, 0 `error TS` |
| admin units | `npx vitest run tests/admin/contests` | **8 files / 143 passed**, rc=0 (136 at HEAD → +3 request, +4 mount) |

The web filter is wider than Task 10's five-file run because vitest positional args are
*substring* filters: `tests/unit/voting` also collects `tests/unit/voting-bridge/`. That
is reported as measured rather than narrowed, because the extra 79 files are part of the
same green answer.

**Mutant.** `onGestureEnd={(next) => queueCanvasPreview(t, next)}` → `onGestureEnd={() =>
{}}` (the exact state before this task) killed **1** test — *wires onGestureEnd to the
preview queue instead of a comment* — and the suite went rc=1. The file was then restored
byte-identically: sha256 `1d7f61534907363e3ce616536bd1718f426a50cba687755ccdf89ab968d8f3db`
for both the backup and the working file. The first attempt at that check printed a
vacuous `HASH MATCH` because macOS `shasum` has no `-a 128` and both variables were empty;
re-run with `-a 256` is the number above.

---

### Task 12: Prove the drawn box is the rendered box

**Files:**
- Create: `frontend-web/tests/unit/photo-jobs/blend/canvas-lands.test.ts`

**Interfaces:**
- Consumes: `compositeImage(input: CompositorInput): Promise<CompositorResult>` (`imageCompositor.ts:450`) — the same entry the studio preview reaches through `compositeWithBlend`; `CompositorResult = { buffer, mimeType, width, height }`. `projectToScreen` from the authored core. A generated PNG, no fixture downloads — P2's specs build test images with sharp.
- Produces: the acceptance claim of B1, measured: cutout ink inside the projected box.

The renderer's slot branch is read **before** writing the test, because it decides the fixture. `processSlot` (`imageCompositor.ts:188-242`) takes `slot.photo_bytes ?? slot.photo_url ?? slot.image_url`, and with `placement` absent it uses the **slot's own geometry**: `boxWidth = round(slot.width * slot.scale)`, `left = max(0, round(slot.x))`, fit from `crop_mode`. That is the path a canvas-drawn box takes when there is no face matte, so the test sends `photo_bytes` and no `placement` and expects the box back.

- [ ] **Step 1: Write the failing test**

Create `frontend-web/tests/unit/photo-jobs/blend/canvas-lands.test.ts`:

```typescript
// @vitest-environment node
/**
 * The claim D1 makes, measured with sharp.
 *
 * Everything above this file is arithmetic. This is the part an admin actually
 * depends on: the box they dragged is where the compositor paints. It renders a
 * real composite — a template with one transparent window, an opaque subject
 * rectangle — then reads back the pixels and asks where the subject went.
 *
 * Why not a browser screenshot: the console's CSS and sharp's integer maths are
 * different renderers, and P3 measured that they disagree. The only honest
 * question is "did the cutout land inside the box the projection produced", and
 * the answer comes from the same library the pipeline uses.
 */
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { compositeImage } from '@/src/lib/rendering/imageCompositor';
import { projectToScreen } from '@/src/lib/rendering/blend/layout-core';

const CANVAS = { width: 1080, height: 1350 };

async function subject() {
  // A magenta rectangle: no template pixel in the fixture is anywhere near it, so
  // "ink inside the box" is a colour test, not a threshold argument.
  return sharp({ create: { width: 400, height: 800, channels: 4, background: { r: 255, g: 0, b: 255, alpha: 1 } } })
    .png().toBuffer();
}

describe('a dragged box lands where it was drawn', () => {
  it('paints inside the projected box and not outside it', async () => {
    const slotBox = { left: 300, top: 500, width: 300, height: 600 };
    const template = await sharp({
      create: { width: CANVAS.width, height: CANVAS.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    }).png().toBuffer();

    const out = await compositeImage({
      templateBytes: template,
      templateWidth: CANVAS.width,
      templateHeight: CANVAS.height,
      slots: [{
        id: 's1', slot_name: 'Contestant', slot_type: 'contestant', slot_order: 0,
        // SlotConfig is the *storage* shape: x/y, not left/top. A `left` here would
        // be an excess property TypeScript rejects, so the mistake is loud — but it
        // is the mistake this file is most likely to make, hence the comment.
        x: slotBox.left, y: slotBox.top, width: slotBox.width, height: slotBox.height,
        rotation: 0, z_index: 0, scale: 1, crop_mode: 'cover',
        border_radius: 0, opacity: 1, photo_bytes: await subject(),
      }],
    });

    // CompositorResult, not a Buffer: reading `out` as the image is how this test
    // would silently assert on `{}`.
    const raw = await sharp(out.buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([out.width, out.height, info.width, info.height]).toEqual([CANVAS.width, CANVAS.height, CANVAS.width, CANVAS.height]);
    const { data, info } = raw;
    const idx = (x: number, y: number) => (y * info.width + x) * info.channels;
    const isSubject = (x: number, y: number) => {
      const i = idx(x, y);
      return data[i] > 200 && data[i + 1] < 60 && data[i + 2] > 200;
    };

    // The centre of the box must carry the subject …
    expect(isSubject(slotBox.left + slotBox.width / 2, slotBox.top + slotBox.height / 2)).toBe(true);
    // … and a point outside it must not. This is the assertion a CSS-only
    // implementation of the canvas would fail, which is the point of D1.
    expect(isSubject(Math.max(0, slotBox.left - 40), slotBox.top + slotBox.height / 2)).toBe(false);
  });

  it('agrees with the projection the console draws', () => {
    const screen = projectToScreen({ left: 300, top: 500, width: 300, height: 600 }, CANVAS);
    // toBeCloseTo, not toEqual: the projection is a raw division, so an exact float
    // literal here would be a 17-digit hostage. 10 places is far below any pixel.
    expect(screen.left).toBeCloseTo(27.7777777778, 8);
    expect(screen.top).toBeCloseTo(37.037037037, 8);
    expect(screen.width).toBeCloseTo(27.7777777778, 8);
    expect(screen.height).toBeCloseTo(44.4444444444, 8);
  });
});
```

- [ ] **Step 2: Run it and read what actually happens**

Run: `cd frontend-web && npx vitest run tests/unit/photo-jobs/blend/canvas-lands.test.ts`
Expected: both cases PASS, for the reason in the Interfaces note — `processSlot` with no `placement` positions the overlay from `slot.x / slot.y / width*scale / height*scale` and encodes PNG (`imageCompositor.ts:451-509`), and a 400×800 magenta source into a 300×600 `cover` box is an aspect match, so the box fills edge to edge. If the composite case is red anyway, do **not** weaken either assertion: print the pixel at the box centre and the pixel 40 px outside it, and read which of `crop_mode`, `opacity`, or the alpha channel is doing the surprising thing. A red here is a real disagreement between the canvas and the renderer, which is the exact defect B1 exists to remove.

- [ ] **Step 3: Run the whole blend lane so nothing regressed**

Run: `cd frontend-web && npx vitest run tests/unit/photo-jobs/`
Expected: PASS, and report the counts (this lane is what P2 built).

- [ ] **Step 4: Commit**

```bash
git add frontend-web/tests/unit/photo-jobs/blend/canvas-lands.test.ts
git commit -m "test(photos): prove a dragged box is where sharp paints the cutout

The acceptance claim for the canvas, measured as pixel ink in the projected box
and its absence 40px outside it. A CSS-only preview would fail the second
assertion, which is exactly why D1 refuses one."
```

#### Execution record (2026-11-29, Task 12)

**Two defects in the drafted test, caught before it ran.** Step 1's code used `info`
one line before destructuring it (`const { data, info } = raw;` came *after* the size
assertion — a temporal-dead-zone `ReferenceError`, which would have looked like a
compositor bug). It is now a `pixels()` helper that returns `isSubject(x, y)` and
`at(x, y)`, so a red assertion prints the RGBA quad it saw. Second, the scale case
asserted ink at the box centre; with `scale: 0.5` the render keeps the top-left and
shrinks to 150×300, so that "centre" is the corner the ink stops at. The written case
asserts five points instead — ink at (+40,+40) and (+140,+280), none at the old centre,
none at the unscaled right edge, none at the unscaled bottom edge — which is the
corner-handle drag the admin actually performs.

**A third composite case, not in the plan.** `renders a row the draft mapper produced`
builds its slot with `draftSlotRows([…])` and hands `compositeImage` that row plus
`photo_bytes`. That is the chain Tasks 10–11 exist to make safe — console shape →
storage row → pixels — and it is also where `id: 'draft-slot-1'` earns its keep:
`SlotConfig.id` is required, so a draft row with no id is not a slot the renderer can be
given. The plan's Interfaces note is what prompted the check; `processSlot`'s
`slot.photo_bytes ?? slot.photo_url ?? slot.image_url` was read first (line 193), as
instructed.

**First honest run:** `Test Files 1 passed (1) / Tests 4 passed (4)`, rc=0.

**Battery** (`/tmp/mutate-canvas-lands-t12.py`; driver refuses to emit a verdict when the
baseline is not green — it printed `baseline (unmutated): rc=0 | 4 passed (4)`):

| mutant | verdict | what it killed |
| --- | --- | --- |
| M1 `left = Math.max(0, Math.round(slot.x))` → `left = 0` | killed | 3 of 4 |
| M2 `width * slot.scale` → `width` (both axes) | killed | 1 — *honours the geometry the canvas can change* |
| M3 drop `photo_bytes` from the source chain | killed | 3, including the draft-row case |
| M4 `top = Math.max(0, Math.round(slot.y))` → `top = 0` | killed | 3 of 4 |

`survivors: 0`, and `imageCompositor.ts` came back byte-identical: sha256
`c18836bd958f0a519821594b080e7f43f9bf8a96f9385b85050047a357a161d2`.

**Known blind spot, stated rather than papered over:** this file does not cover
`crop_mode`. The fixture is aspect-matched on purpose (400×800 into 300×600), so `cover`
and `contain` render identically and a fit-map mutant would survive. Grepping the lane
found no coverage either way — every fixture in `composite.test.ts`, `engine.test.ts`,
`placement.test.ts` and `runner-blend.test.ts` passes `crop_mode: 'cover'` and none
asserts the map, so a mutant turning all four entries into `'cover'` would keep the whole
blend lane green. That matters more than it looks: the `crop_mode` branch is the *declined
blend* path (`blend/index.ts:75` returns `placement: null` for every no-op), which is the
same branch the canvas-lands composite above exercises. Left as an open gap for B2 rather
than closed with a fixture that pretends to discriminate.

**Gates.** `npx vitest run tests/unit/photo-jobs/` → **22 files passed \| 1 skipped (23),
201 passed \| 1 skipped (202)**, rc=0. `npm run type-check` → rc=0, `grep -c "error TS"` → 0.

---

### Task 13: Gates, push, PR #1190

**Files:**
- PR body: written from measured output only.

- [ ] **Step 0: Retire the browser harness**

Task 9's Step 7 needed a route the admin middleware does not gate, so
`frontend-admin/app/scratch-slot-canvas/page.tsx` exists only in this worktree,
untracked, together with a copied `frontend-admin/.env.local` (ignored by
`.gitignore:91`). The harness is proof, not product: delete the route, and stop the
dev server, before anything is staged.

```bash
rm -rf frontend-admin/app/scratch-slot-canvas
pkill -f "next dev --webpack -p 3005"
git status --porcelain | grep -v node_modules   # must be empty
```

Expected: the scratch route is gone and `git status` is clean apart from the two
`node_modules` symlinks, which are worktree scaffolding and never staged.

- [ ] **Step 1: Full local sweep, against a recorded baseline**

Take the baseline **before Task 1** and keep the output, because `frontend-admin`'s suite is not green on the base branch here: 10 of 14 files in `tests/admin` die at worker start on this machine's Node 22.14.0 (undici binds `zlib.createZstdDecompress` at module load). Run:

```bash
cd frontend-admin && npx vitest run tests/admin 2>&1 | tail -12   # baseline: capture Test Files passed/failed
```

Then, at the end of the branch, from the worktree root:

```bash
git status --porcelain | grep -v node_modules   # must be empty
cd frontend-admin && npx vitest run tests/admin && npm run type-check
cd ../frontend-web && npx vitest run tests/unit/voting tests/unit/photo-jobs && npm run type-check
cd .. && make tsc
```

Expected: the admin run goes from `Test Files 4 passed (4)` / `Tests 70 passed (70)` / `Errors 10` to **8 files** and **70 + the new tests**, with `Errors` still exactly 10 and the same 10 filenames. Web goes from 872 passed to more, 0 failed, and the skipped file stays skipped. If `Errors` is 11, a new spec is missing `// @vitest-environment node` — fix the pragma before anything else, because that file has then never been executed by anything. No `error TS` anywhere. Record the numbers each command printed — they go in the PR body verbatim, and a number in that body must be one a command emitted this session.

- [ ] **Step 2: Push the branch**

```bash
git push -u origin feat/contest-template-canvas
```

Expected: a new remote branch at the last task's commit. **Do not merge anything.**

- [ ] **Step 3: Open the PR against the P3 branch, not main**

```bash
gh pr create --base feat/contest-template-studio --head feat/contest-template-canvas \
  --title "feat(contest-studio): P3b-B1 drag-and-drop slot canvas" --body-file /tmp/p3b1_body.md
```

`/tmp/p3b1_body.md` states, in this order: what an admin can now do; the file-structure table from the plan; each task's **red** output line before its green one; the local sweep numbers from Step 1 next to the admin baseline they are compared against; the `canvas-lands` verdict with the pixel coordinates it asserted; the design corrections this PR forced — spec D1's draft-validation attribution (now `slots.ts`' `validateSlots`, not `parseStudioSlotFields`), `preview.ts` reading stored rows, and `placement.ts` not being vendorable as-is; and the sentence "nothing merged, nothing deployed, no environment written, no migration added."

- [ ] **Step 4: Hand-dispatch the gates on the head and watch them**

Run:

```bash
gh workflow run ci.yml --ref feat/contest-template-canvas 2>/dev/null || echo "ci.yml is push-triggered; the push above already queued it"
gh pr checks 1190 --watch --interval 30   # exits 8 while lanes are pending — pending is not failure
```

Read the `integration-verify` job log with the timestamp strip from Global Constraints before quoting any count. A lane red with every business step `skipped` is runner infrastructure, not the diff: re-run that job, do not change code.

- [ ] **Step 5: Report**

State: head sha, the check-run census (names and verdicts from `gh api …/check-runs`, paginated), the PR URL, and what is **not** proven by any of it — the browser pass at Task 9 Step 7 is a human observation, not a gate.

#### Execution record (2026-11-29, Task 13)

**Step 0, and the trap it set.** `frontend-admin/app/scratch-slot-canvas/` was deleted
(backed up to `/tmp/scratch-slot-canvas-page.tsx.bak`, sha256
`81f9bc71757b9f296817db6bb4193e73d5a5a1354c79f7ce19b14e4caf2b3d16`), the port-3005 dev
server was stopped (`lsof -ti tcp:3005` prints nothing), and
`git status --porcelain | grep -v node_modules` is empty. What the plan did not predict is
that removing the route invalidates the **generated** route types: `tsconfig.json` includes
`.next/dev/types/**/*.ts`, and Next had already written
`.next/dev/types/app/scratch-slot-canvas/page.ts` plus two references to it inside
`.next/dev/types/validator.ts`. So the first `make tsc` on the finished branch returned
**rc=2 with 4 `error TS`** — every one of them in `.next/dev/types/**` naming
`app/scratch-slot-canvas/page.js`, none in a source file. Root cause is a stale build
directory, not the diff, and `.gitignore:30` (`**/.next/`) is why the CI lane never sees
it: the fix is to delete the stale output and let `next dev` regenerate it for the routes
that exist (`rm -rf .next/dev/types`, dev boots, `grep -rln scratch-slot-canvas .next`
→ 0 files, types present again: `routes.d.ts`, `validator.ts`). Re-run:
**`make tsc` rc=0, `grep -c 'error TS'` → 0**, with `frontend-web`'s `tsc --noEmit` clean on
the way. Recorded because a future task that deletes a route will hit the identical wall.

**Admin gates, next to the baseline they are judged against.** `npx vitest run tests/admin`
printed `Test Files 10 passed (10)`, `Tests 176 passed (176)`, `Errors 10 errors`
against the baseline captured on `30b0bc1cc` of `4 passed (4)` / `70 passed (70)` / `Errors 10`
— six new files, and the same ten worker-start deaths, no eleventh. Re-run after the review
pass below, the same command prints `10 passed (10)` / **`180 passed (180)`** / `Errors 10`
(the four new `selectOnGrab` cases) and `npm run type-check` stays rc=0 with
`grep -c 'error TS'` → **0**. `make tsc` — the step `integration-verify.yml` runs over both
frontends, and the one that caught the stale `.next` above — was re-run on the review tree:
**rc=0, `grep -c 'error TS'` → 0**. `npm run type-check`
rc=0 and `NODE_ENV=production npm run check:mock-flags` rc=0, printing
`45 flags · 45 live · 0 allowlisted-mock · 0 unlisted-mock` and
`✔ No unlisted modules ship mock.` The package-wide `npx vitest run` printed
`28 passed (28)` files / `332 passed (332)` tests / `71 errors`; its exit status carries no
information, because the worker deaths surface as unhandled errors rather than test failures.

**Web gates.** The baseline command re-run verbatim,
`npx vitest run tests/unit/photo-jobs tests/unit/voting` →
`Test Files 94 passed | 1 skipped (95)`, `Tests 912 passed | 1 skipped | 1 todo (914)`, rc=0
— the baseline row was `90 passed, 1 skipped (91)` / `872 passed, 1 skipped, 1 todo (874)`,
so +40 tests and 0 failures. Each CI command was also run separately, so the numbers map
1:1 onto the lane steps in `_reusable-frontend-web.yml`: `tests/unit/contests` +
`tests/unit/voting` → `78 passed (78)` files, `749 passed | 1 todo (750)`;
`tests/unit/golden-path` → `10 passed (10)` / `142 passed (142)`;
`tests/unit/config` → `4 passed (4)` / `38 passed (38)`; `npm run test:money` →
`25 passed (25)` / `338 passed (338)`; `tests/unit/photo-jobs` alone →
`22 passed | 1 skipped (23)` / `201 passed | 1 skipped (202)`; `npm run contract:check` rc=0;
`npx tsc --noEmit` rc=0; `npm run lint` rc=0 printing `✖ 484 problems (0 errors, …)` — the
excerpt in `/tmp/t13-web.log` truncates the warning count, so only the zero-error half is
quoted anywhere.

**The gap this PR cannot close, stated for the reviewer.** `_reusable-frontend-web.yml` runs
`tests/unit/golden-path`, `test:money`, `tests/unit/config`,
`tests/unit/contests tests/unit/voting`, `contract:check`, `tsc`, `lint`, `build` —
**nothing in CI runs `frontend-web/tests/unit/photo-jobs/**`**, which is where this branch's
`layout-core.test.ts` and `canvas-lands.test.ts` live. A green `frontend-web` lane therefore
proves nothing about the placement maths or the sharp composite; those two files are gated by
this record's local runs only. Making that directory a lane is B3 (#1192).

**What CI will actually vote on.** `ci.yml` and `ci-optimized.yml` both trigger
`pull_request: branches: [main]`, so a PR based on `feat/contest-template-studio` gets **no
run of either**; the workflows that fire on any base are `integration-verify.yml` (whose
`Full tsc --noEmit (both frontends)` step is `make tsc`, the gate that just caught the stale
`.next`) and `adr-guard.yml`. `python3 scripts/ci/required-checks.py --branch
feat/contest-template-studio` exits with `no required checks resolve … (sections present:
@main)`, i.e. the required-context list exists only for `main`, so lane verdicts — not a
required list — are the acceptance signal here. The plan's `gh workflow run ci.yml --ref …`
dispatch is what puts the ten module lanes on the head.

**Boundaries, checked rather than asserted.** Measured on the pushed head
(`a0583553c`, i.e. after the review commit below) against the merge-base with the base
branch (`e164c6c71`): the range is **28 files, +7843 / −304, 18 commits**, and greps to **0**
matches for `^supabase/`, **0** for `ContestantImage`, **0** for `.env`, and
`git ls-files | grep -c '^frontend-admin/.next'` is **0**. **0** paths in the range are a
`package.json` or a lockfile, so the branch adds no dependency. Nothing was merged, nothing
was deployed, no environment variable was read or written, no migration was added or applied.

**Review pass, and what it changed.** An independent reviewer read the branch diff against
the plan and returned *ship with fixes*, no critical findings. One of them was a real
behavioural defect, and it is the one worth carrying: **Shift-click could not deselect a
lone selected slot.** `SlotCanvas` guarded its reselect with
`!state.selection.includes(key)`, so clicking the anchor box with Shift held — the only
chord the editor offers for shrinking a selection — dispatched nothing, even though the
reducer's `select` case implements the toggle correctly when it is reached. Fixed at the
layer the bug belongs to: `selectOnGrab(selection, key, additive)` is now exported from
`editor.ts` (red first: `TypeError: selectOnGrab is not a function`, `Tests 3 failed | 45
passed (48)`), and the canvas asks it rather than owning the rule (pin red: `Tests 1 failed
| 25 passed (26)`). Both green: `Test Files 4 passed (4)`, `Tests 94 passed (94)`. A plain
click inside the group still keeps the group — that is the other half of the same function,
and collapsing it would turn every multi-slot drag into a single-slot drag.

The rest were claims the code does not support, corrected rather than defended:

- the comment above `SCALE_BOUNDS` said `planPlacement` treats a non-positive slot `scale`
  as 1. It does not: the `> 0` test on `layout-core.ts:99` guards the blend request's
  `overrides.scale`, a different value, and nothing in the pipeline rescues the slot's own
  column. `types.ts` now says which path each bound guards, and names the `updateSlot`
  bypass that the bullet above defers.
- the `setScale` sentence in `slot-canvas.test.tsx` claimed that arm "stays reachable
  through the numeric field at the foot of the panel". It does not — that field writes the
  draft, it does not dispatch — so the sentence now says so and points at Deferred. It also
  counts the dead arms wrong: eight of the twelve were uncalled, not seven.
- `z_index` was cited as `20260405700000:121` in two files; the column is on **119**, and
  **121** is `scale`. Both now name the migration file instead of a bare number.
- `editor.ts` cited `page.tsx:388` for the payload trim; line 388 is blank on this branch.
  It names `saveSlots` now.
- the canvas-lands case titled "scale, then a moved box" only composites the scaled shape —
  the moved box is the case above it. Renamed, and its comment no longer promises two
  composites.
- a repo-wide citation sweep (`/tmp/t13-cite-sweep.py`, 20 replacements, each asserted to
  match exactly once) turned the drifted line numbers in this plan into name refs:
  `page.tsx:41/:47/:64-67/:388/:405/:645/:646/:657/:16`, `slots/route.ts:82-89`,
  `preview/route.ts:100-113` and `PreviewRequest :409-418` / `:438-452`. Every remaining
  `file:line` in the plan was re-checked against the file: `layout-core.ts:99` and
  `:186-188`, `imageCompositor.ts:237`, `:450`, `snapping.ts:66`, `authoring.ts:228` and
  `:301`, `preview.ts:131` and `:159`, `contestTemplatesService.ts:33-40` and `:57`,
  `TemplateStudio.tsx:155`, and `20260405700000:126-127` all still land on the line they
  describe.

---

## Deferred inside this plan

- **No canvas bound on the writer.** `template_slots` has no range CHECK on x/y/width/height/rotation/z_index/scale (`20260405700000_contest_image_templates.sql`), `validateSlots` requires only finite numbers (`slots.ts`'s `numericFields` loop), and the compositor multiplies `scale` uncapped (`imageCompositor.ts:237`), so a slot stored at `x = 4000` or `scale = 40` is legal and renders as empty ink. The editor clamps drags (`clampBox`) and refuses out-of-range `scale` (`SCALE_BOUNDS`), which protects the studio but not the API. Teaching the writer the same bounds is a 400-or-clamp decision with a migration behind it, and it changes what the *shipped* console may save — that is its own PR, not a line inside a canvas feature.
- **Wiring the `scale` input through the reducer.** The slot grid's numeric fields call
  `updateSlot`, which writes `slotDrafts` directly, so the `setScale` arm in `reduceEditor`
  has no caller and `SCALE_BOUNDS` clamps only gestures the reducer sees: an admin typing
  `9` into the field still saves `9`. The fix is small — route that one field's
  `onChange` through `apply(reduceEditor(state, { type: 'setScale', scale }))` for the
  selected slot — and it buys two things at once: the bound, and undo for a typed scale.
  Left out of B1 because it changes how the whole field grid behaves, not just scale, and
  that is a design decision (do the other ten fields go through the reducer too?) rather
  than a line inside a canvas feature.
- Overlays, the runner wiring, and the font census → B2 (`#1191`), which builds on `SlotCanvas`'s handle layer.
- Making the B3 integration lane a *required* context → owner action, documented in D9.
- `page.tsx` is 808 lines and grows by roughly the mount block only; splitting the template editor out is a real improvement and a real distraction here. Note it for P4 rather than doing it mid-canvas.
