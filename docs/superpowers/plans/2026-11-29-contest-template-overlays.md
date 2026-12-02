# Contest Template Text Overlays (P3b-B2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the text a contest template carries authored, validated, and *actually rendered* — an overlay editor in the studio, one write endpoint, a resolver that fills `contest_title` / `contestant_name` / `vote_count` at render time, and a font that resolves to the same family in the container that renders it.

**Architecture:** `template_text_overlays` already exists and is already *read* by three admin GET paths; nothing writes it and nothing renders it. B2 adds the missing three seams in the order the data flows: a pure rules module (`template-studio/overlays.ts`) validates and maps rows; a `PUT …/[templateId]/overlays` route stores them; the resolver hands them to the render, and the render fills each field from the contest and contestant it is drawing. Font determinism is a fourth, independent seam: the family is shipped in the image, registered with fontconfig, and its resolution is reported by `photo-config-status` as a blocker when it is missing.

**Tech Stack:** Next.js 15 App Router route handlers, `sharp`/libvips SVG text compositing, Supabase Postgres (additive migrations only), Vitest (node + jsdom), Go + PostgreSQL live-DB tests, Alpine Dockerfile, admin console in `frontend-admin`.

**Spec:** `docs/superpowers/specs/2026-11-29-contest-template-authoring-design.md` (this plan implements its §5 "text overlays", D5–D8, and the font-determinism clause of §7).

**Builds on:** B1's drag-and-drop canvas (`feat/contest-template-canvas`, PR #1190). B2 branches from it, not from `main`.

## Global Constraints

- Work happens in `.worktrees/contest-template-overlays`, branch `feat/contest-template-overlays`, PR base `feat/contest-template-canvas`. **No merge to `main`. No deploy. No release train fired.**
- Do not touch `frontend-web/src/features/voting/components/ContestantImage.tsx` or the ten surfaces that use it — that work is the user's own branch.
- Do not implement the `allowedRemoteImageHostnames` / Supabase-origin gate; it landed separately.
- No environment variable is written anywhere. The font needs no variable: it is a Dockerfile line, and the exact `apk` command is recorded in Task 4.
- Migration `20272400000000` is **authored and verified, never applied** to development, staging, or production by this work. The shared local dev database (`backend/.env DATABASE_URL` → `localhost:54322`) is read-only. Scratch proofs use a scratch database created on the same server and dropped at the end.
- TDD red-first: the red is run and recorded before each implementation step.
- New web unit specs go in **`frontend-web/tests/unit/contests/`**, because `_reusable-frontend-web.yml` runs exactly `tests/unit/config`, `tests/unit/contests` and `tests/unit/voting` (measured, Task 0) and a spec elsewhere is invisible to CI.
- One new npm dependency is not permitted. OFL-licensed font binaries are assets, not dependencies; the licence text ships with them.
- Copy rules: admin console text is English; every refusal names the field, the value seen, and the fix.

---

## Task 0: Measure the premises (no code)

Every claim below is a command run in this worktree, and the plan's design decisions hang on them. Record each printed number in the commit message of Task 13's docs commit — do not restate a number that was not printed.

- [ ] **Step 1: Confirm which test directories CI actually runs**

Run: `cd frontend-web && grep -n "vitest run\|test:regression\|test:money" ../../.github/workflows/_reusable-frontend-web.yml`
Expected: the command list includes `tests/unit/config`, `tests/unit/contests`, `tests/unit/voting`, and **not** `tests/unit/photo-jobs` or `tests/unit/rendering`.

- [ ] **Step 2: Capture the `tests/unit/contests` baseline so a later red is attributable**

Run: `cd frontend-web && npx vitest run tests/unit/contests 2>&1 | tail -8`
Expected: a green summary. Write down file/test counts and the duration.

- [ ] **Step 3: Prove the current renderer has no usable font (the reason D6 exists)**

Run: `cd frontend-web && docker run --rm -v "$PWD:/w" -w /w node:26-alpine sh -lc 'ls /etc/fonts 2>&1; command -v fc-list; node -e "
const s=require(\"sharp\");const svg=(f,w)=>Buffer.from(`<svg width=\"700\" height=\"200\" xmlns=\"http://www.w3.org/2000/svg\"><rect width=\"700\" height=\"200\" fill=\"#fff\"/><text x=\"20\" y=\"140\" font-size=\"110\" font-family=\"${f}\" font-weight=\"${w}\" fill=\"#000\">Vote 12</text></svg>`);
const ink=async b=>{const{data,info}=await sharp(b).raw().toBuffer({resolveWithObject:true});let n=0;for(let i=0;i<data.length;i+=info.channels)if(data[i]<128&&data[i+1]<128&&data[i+2]<128)n++;return n;};
(async()=>{for(const f of [\"Kumbh Sans\",\"Arial\"]){for(const w of [\"normal\",\"bold\"]){console.log(JSON.stringify({font:f,weight:w,ink:await ink(await sharp(svg(f,w)).png().toBuffer())}))}}})();
"'`
Expected: `ls: /etc/fonts: No such file or directory`, no `fc-list`, a `Fontconfig error: Cannot load default config file: File not found` line, and the same ink count for all four combinations — tofu, which still has ink. **This is why an ink-only assertion cannot prove a family, and why the census in Task 4 reads `fc-match` instead.**

- [ ] **Step 4: Prove a shipped font + fontconfig makes the family resolve and the weight differ**

Repeat step 3 with `sh -lc 'apk add --no-cache fontconfig >/dev/null && mkdir -p /usr/local/share/fonts/kumbh && cp public/assets/fonts/KumbhSans.ttf /usr/local/share/fonts/kumbh/ && fc-cache -f >/dev/null && …'` after dropping the TTF into `frontend-web/public/assets/fonts/`.
Expected: `fc-match "Kumbh Sans"` prints `KumbhSans.ttf: "Kumbh Sans" "Regular"`, `fc-match "Kumbh Sans:bold"` prints `… "Bold"`, `fc-match "Arial"` falls back to a DejaVu family, and normal/bold ink counts differ.

- [ ] **Step 5: Confirm the alternative that was rejected, and why**

`@resvg/resvg-wasm` 2.6.2 was measured with the same TTF loaded through `font.fontBuffers`: `normal` and `bold` produced **identical rasters**, i.e. the wasm renderer does not instantiate the variable weight axis, which would make `font_weight` decorative. It also hangs on `font.fontFiles` (no filesystem inside wasm), and an empty `fontBuffers` array yields ink 0. Recorded in Task 13's docs commit; not implemented.

---

## Task 1: One shared overlay rules module (`overlay-core.ts`)

**Files:**
- Create: `frontend-web/src/lib/rendering/overlay-core.ts`
- Test: `frontend-web/tests/unit/contests/overlay-core.spec.ts`

**Interfaces:**
- Produces: `OVERLAY_FIELD_TYPES`, `OVERLAY_FONT_WEIGHTS`, `OVERLAY_LIMITS`, `HEX_COLOR`, `OVERLAY_FONT_FAMILY`, `resolveOverlayText(source, ctx)`, `overlayLabelFor(type)` — imported by `template-studio/overlays.ts` (Task 2), `photo-jobs/overlay-fields.ts` (Task 6), `template-studio/preview.ts` (Task 8) and vendored into the admin console (Task 3).

- [ ] **Step 1: Write the failing test**

```ts
// frontend-web/tests/unit/contests/overlay-core.spec.ts
import { describe, expect, it } from 'vitest';
import {
  HEX_COLOR, OVERLAY_FIELD_TYPES, OVERLAY_FONT_FAMILY, OVERLAY_FONT_WEIGHTS, OVERLAY_LIMITS,
  overlayLabelFor, resolveOverlayText,
} from '@/src/lib/rendering/overlay-core';

describe('overlay-core', () => {
  it('publishes the four field types the DDL comment names, and nothing else', () => {
    expect([...OVERLAY_FIELD_TYPES].sort()).toEqual(
      ['contest_title', 'contestant_name', 'custom', 'vote_count'].sort(),
    );
    expect([...OVERLAY_FONT_WEIGHTS]).toEqual(['normal', 'bold']);
  });

  it('ships a family stack whose first name is the font the container must resolve', () => {
    expect(OVERLAY_FONT_FAMILY).toBe('"Kumbh Sans", "DejaVu Sans", sans-serif');
  });

  it('accepts only 6-digit hex, because the value is interpolated into an SVG attribute', () => {
    for (const good of ['#FFFFFF', '#0a3d91']) expect(HEX_COLOR.test(good)).toBe(true);
    for (const bad of ['#FFF', 'white', '#000" onload="alert(1)', 'url(x)', '', '#GGGGGG']) {
      expect(HEX_COLOR.test(bad)).toBe(false);
    }
  });

  it('falls back to the authored content when the field has no live value', () => {
    const custom = { field_type: 'custom', content: 'Grand Finale' };
    expect(resolveOverlayText(custom, {})).toBe('Grand Finale');
    expect(resolveOverlayText({ field_type: 'contest_title', content: 'Contest title' }, {})).toBe('Contest title');
    expect(
      resolveOverlayText({ field_type: 'contest_title', content: 'Contest title' }, { contestTitle: '  ' }),
    ).toBe('Contest title');
    expect(
      resolveOverlayText({ field_type: 'contest_title', content: 'fallback' }, { contestTitle: 'Open Mic S4' }),
    ).toBe('Open Mic S4');
    expect(
      resolveOverlayText({ field_type: 'vote_count', content: '1,204 votes' }, { voteCount: 0 }),
    ).toBe('0');
    expect(
      resolveOverlayText({ field_type: 'vote_count', content: '1,204 votes' }, {}),
    ).toBe('1,204 votes');
  });

  it('never throws on a field type the editor does not know', () => {
    expect(resolveOverlayText({ field_type: 'sponsor_logo', content: 'x' }, { contestTitle: 'T' })).toBe('x');
  });

  it('states its limits as data so editor inputs and the writer cannot drift', () => {
    expect(OVERLAY_LIMITS).toMatchObject({
      maxRows: 12, contentMaxChars: 120, fontSizeMin: 8, fontSizeMax: 240,
    });
    expect(overlayLabelFor('contestant_name')).toMatch(/stage name/i);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend-web && npx vitest run tests/unit/contests/overlay-core.spec.ts`
Expected: FAIL — `Cannot find module '@/src/lib/rendering/overlay-core'`.

- [ ] **Step 3: Write the module**

Zero imports, the same rule B1 set for `layout-core.ts`: it is the file both apps copy, so an import would break the vendored copy.

```ts
// frontend-web/src/lib/rendering/overlay-core.ts
/**
 * The rules a text overlay obeys, in one file with no imports.
 *
 * It is split out for the same reason `layout-core.ts` is: the admin console cannot
 * import from `frontend-web`, so it *vendors* this file and a drift test pins the two
 * copies byte-identical. Had these numbers lived in `template-studio/overlays.ts`, the
 * studio's numeric inputs and the server's validator would have been two hand-written
 * lists that disagree the first time somebody widens `font_size`.
 *
 * Nothing here reads a row, a database, or `process`. Field names are the DDL's
 * snake_case (`field_type`), because the rows arrive from Postgres already shaped that
 * way and a mapping layer would hide which column a refusal is about.
 */

/** The four `template_text_overlays.field_type` values the DDL comment documents. */
export const OVERLAY_FIELD_TYPES = ['contest_title', 'contestant_name', 'vote_count', 'custom'] as const;
export type OverlayFieldType = (typeof OVERLAY_FIELD_TYPES)[number];

/** The two `font_weight` values, spelled as the DDL defaults them. */
export const OVERLAY_FONT_WEIGHTS = ['normal', 'bold'] as const;
export type OverlayFontWeight = (typeof OVERLAY_FONT_WEIGHTS)[number];

/**
 * `#rrggbb` and nothing else. This is not cosmetic: `buildTextOverlaySVG` interpolates
 * the colour into `fill="${overlay.color}"`, so a value carrying a quote closes the
 * attribute and adds one. Escaping the attribute is Task 5's job; the shape rule here is
 * what lets a *stored* row be trusted by every reader, including the studio preview.
 */
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * The family the SVG asks for. `Kumbh Sans` is the face shipped in
 * `public/assets/fonts/` and registered with fontconfig by the runtime image; the two
 * fallbacks are what a container *without* that step actually renders (DejaVu is the
 * fontconfig default), so the string is honest about the degrade rather than naming one
 * family that silently becomes another.
 */
export const OVERLAY_FONT_FAMILY = '"Kumbh Sans", "DejaVu Sans", sans-serif';

/** Editorial limits, enforced by the writer. The database CHECKs are looser on purpose. */
export const OVERLAY_LIMITS = {
  maxRows: 12,
  contentMaxChars: 120,
  fontSizeMin: 8,
  fontSizeMax: 240,
  zIndexMin: -1000,
  zIndexMax: 1000,
} as const;

/** What a field means, in the operator's own language, for the editor's hint line. */
const LABELS: Record<string, string> = {
  contest_title: 'Uses the contest’s title at render time. The text below is what shows before a contest is attached.',
  contestant_name: 'Uses the contestant’s stage name, or their real name when there is no stage name.',
  vote_count: 'Reserved: a published portrait is cached per template version, so a live tally cannot be burned into it. Renders the text below.',
  custom: 'Always renders the text below, exactly as typed.',
};

export function overlayLabelFor(fieldType: string): string {
  return LABELS[fieldType] ?? LABELS.custom;
}

/** The live values a render can substitute for authored text. */
export interface OverlayFieldContext {
  contestTitle?: string | null;
  contestantName?: string | null;
  voteCount?: number | null;
}

/** The minimum `overlay-core` needs to decide a string. */
export interface OverlayTextSource {
  field_type: string;
  content: string;
}

/**
 * Resolve one overlay to the string it draws.
 *
 * Every field falls back to `content`, and never to the empty string: an overlay whose
 * data is missing should show the placeholder the author typed, because that is the shape
 * the template was composed around. An unknown `field_type` is treated as `custom` rather
 * than throwing — `field_type` is a plain TEXT column with no CHECK until Task 7, so a row
 * written by hand or by an older build must not fail a paid render.
 */
export function resolveOverlayText(source: OverlayTextSource, ctx: OverlayFieldContext): string {
  const authored = String(source.content ?? '');
  const pick = (value: string | null | undefined): string | null => {
    const trimmed = String(value ?? '').trim();
    return trimmed === '' ? null : trimmed;
  };
  switch (source.field_type) {
    case 'contest_title':
      return pick(ctx.contestTitle) ?? authored;
    case 'contestant_name':
      return pick(ctx.contestantName) ?? authored;
    case 'vote_count':
      return typeof ctx.voteCount === 'number' && Number.isFinite(ctx.voteCount)
        ? String(ctx.voteCount)
        : authored;
    default:
      return authored;
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd frontend-web && npx vitest run tests/unit/contests/overlay-core.spec.ts`
Expected: PASS. Record the printed test count.

- [ ] **Step 5: Commit**

```bash
git add frontend-web/src/lib/rendering/overlay-core.ts frontend-web/tests/unit/contests/overlay-core.spec.ts
git commit -m "feat(contest-studio): one shared source of truth for overlay rules"
```

---

## Task 2: Validate and store — `template-studio/overlays.ts` + the PUT route

**Files:**
- Create: `frontend-web/src/server/template-studio/overlays.ts`
- Create: `frontend-web/app/api/admin/voting/contest-templates/[templateId]/overlays/route.ts`
- Test: `frontend-web/tests/unit/contests/overlay-rules.spec.ts`
- Test: `frontend-web/tests/unit/contests/overlays-route.spec.ts`

**Interfaces:**
- Consumes: `OVERLAY_*` and `HEX_COLOR` from Task 1.
- Produces: `validateOverlays(raw): OverlaysVerdict`, `toOverlayRow(o, templateId|null, ordinal)`, `toOverlayRows(list, templateId)`, `draftOverlayRows(raw): DraftOverlaysVerdict`, `MAX_OVERLAY_ROWS`, and `PUT /api/admin/voting/contest-templates/:id/overlays`.

- [ ] **Step 1: Write the failing validator tests**

Assert, by name, each refusal and its code: a non-array, a row that is not an object, a missing required field, `field_type` outside the four, `font_weight` outside the two, a colour that is not `#rrggbb` (`overlay_color_invalid`), non-finite `x`/`y`, `font_size` outside 8–240, `content` longer than 120 chars, more than 12 rows, a blank `label`. Also assert the happy path's row shape: snake_case keys, defaults applied when a field is omitted, `template_id` present when given an id and *absent* (with a synthetic `id`) when given `null`.

- [ ] **Step 2: Run them to verify they fail**

Run: `cd frontend-web && npx vitest run tests/unit/contests/overlay-rules.spec.ts`
Expected: FAIL — `Cannot find module '@/src/server/template-studio/overlays'`.

- [ ] **Step 3: Write the module**

Model it on `template-studio/slots.ts` (the file B1 Task 10 extracted) — same shape, same `templateId === null` draft convention, so a reviewer of the slots route already knows how to read this one.

```ts
// frontend-web/src/server/template-studio/overlays.ts
/**
 * `template_text_overlays` rules: what a row must contain, and how a validated overlay
 * becomes a storage row.
 *
 * The sibling of `slots.ts`, and deliberately the same shape rather than a shared
 * generic: a slot is a rectangle a photograph is fitted into, an overlay is a string with
 * a font, and the two only look alike until you ask what "valid" means. `image_url`'s
 * host-trust test has no analogue here; `content`'s length cap and `color`'s shape have no
 * analogue there.
 *
 * The limits are the *editor's* and are imported from `rendering/overlay-core.ts` so the
 * admin's number inputs cannot state a range the writer refuses. The database CHECKs
 * (Task 7) are looser on purpose — see the note there about duplicating a legacy row.
 */
import {
  HEX_COLOR, OVERLAY_FIELD_TYPES, OVERLAY_FONT_WEIGHTS, OVERLAY_LIMITS,
  type OverlayFieldType, type OverlayFontWeight,
} from '@/src/lib/rendering/overlay-core';

export const MAX_OVERLAY_ROWS = OVERLAY_LIMITS.maxRows;

/** Column defaults, restated here because the route *replaces* rows: a payload that omits
 *  `z_index` must produce the same row the DDL would have produced. */
const OVERLAY_DEFAULTS = {
  label: 'Text',
  field_type: 'custom',
  content: '',
  x: 0,
  y: 0,
  font_size: 24,
  font_weight: 'bold',
  color: '#FFFFFF',
  z_index: 10,
} as const;

export interface OverlayInput {
  label: string;
  fieldType: OverlayFieldType;
  content: string;
  x: number;
  y: number;
  fontSize: number;
  fontWeight: OverlayFontWeight;
  color: string;
  zIndex: number;
}

export type OverlaysVerdict = { ok: true; overlays: OverlayInput[] } | { ok: false; code: string; error: string };

const fail = (code: string, error: string): OverlaysVerdict => ({ ok: false, code, error });

export function validateOverlays(raw: unknown): OverlaysVerdict {
  if (!Array.isArray(raw)) return fail('overlays_not_an_array', 'overlays must be an array');
  if (raw.length > MAX_OVERLAY_ROWS) {
    return fail('overlay_rows_too_many', `overlays holds ${raw.length} rows; a template caps at ${MAX_OVERLAY_ROWS}`);
  }

  const overlays: OverlayInput[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = raw[i] as Record<string, unknown>;
    if (!o || typeof o !== 'object') return fail('overlay_row_invalid', `overlays[${i}] must be an object`);

    const required = ['label', 'fieldType', 'content', 'x', 'y', 'fontSize', 'fontWeight', 'color', 'zIndex'];
    for (const field of required) {
      if (o[field] === undefined) return fail('overlay_field_missing', `overlays[${i}].${field} is required`);
    }

    const label = String(o.label);
    if (!label.trim()) return fail('overlay_label_blank', `overlays[${i}].label must be a non-empty string`);
    if (label.trim().length > 60) {
      return fail('overlay_label_too_long', `overlays[${i}].label is ${label.trim().length} characters; the editor caps at 60`);
    }

    const fieldType = String(o.fieldType);
    if (!(OVERLAY_FIELD_TYPES as readonly string[]).includes(fieldType)) {
      return fail('overlay_field_type_invalid', `overlays[${i}].fieldType must be one of ${OVERLAY_FIELD_TYPES.join(', ')}`);
    }

    const content = String(o.content);
    if (content.length > OVERLAY_LIMITS.contentMaxChars) {
      return fail(
        'overlay_content_too_long',
        `overlays[${i}].content is ${content.length} characters; the cap is ${OVERLAY_LIMITS.contentMaxChars}. ` +
          'A line longer than that does not fit the frame it was authored against.',
      );
    }

    const fontWeight = String(o.fontWeight);
    if (!(OVERLAY_FONT_WEIGHTS as readonly string[]).includes(fontWeight)) {
      return fail('overlay_font_weight_invalid', `overlays[${i}].fontWeight must be 'normal' or 'bold'`);
    }

    const color = String(o.color);
    if (!HEX_COLOR.test(color)) {
      return fail(
        'overlay_color_invalid',
        `overlays[${i}].color must be a 6-digit hex colour such as #FFD166 — got "${color}". ` +
          'The value is written into an SVG attribute, so a colour with quotes or markup is refused.',
      );
    }

    for (const field of ['x', 'y', 'fontSize', 'zIndex'] as const) {
      if (typeof o[field] !== 'number' || !Number.isFinite(o[field])) {
        return fail('overlay_not_a_number', `overlays[${i}].${field} must be a finite number`);
      }
    }
    const fontSize = Number(o.fontSize);
    if (fontSize < OVERLAY_LIMITS.fontSizeMin || fontSize > OVERLAY_LIMITS.fontSizeMax) {
      return fail(
        'overlay_font_size_out_of_range',
        `overlays[${i}].fontSize is ${fontSize}; the editor allows ${OVERLAY_LIMITS.fontSizeMin}–${OVERLAY_LIMITS.fontSizeMax}.`,
      );
    }
    const zIndex = Number(o.zIndex);
    if (zIndex < OVERLAY_LIMITS.zIndexMin || zIndex > OVERLAY_LIMITS.zIndexMax) {
      return fail('overlay_z_index_out_of_range', `overlays[${i}].zIndex is ${zIndex}; the editor allows ${OVERLAY_LIMITS.zIndexMin}–${OVERLAY_LIMITS.zIndexMax}.`);
    }

    overlays.push({
      label, fieldType: fieldType as OverlayFieldType, content,
      x: Number(o.x), y: Number(o.y), fontSize, fontWeight: fontWeight as OverlayFontWeight,
      color: color.toLowerCase(), zIndex,
    });
  }
  return { ok: true, overlays };
}
```

Then `toOverlayRow` / `toOverlayRows` / `draftOverlayRows`, mirroring `slots.ts:141-217` exactly — the draft case mints `id: 'draft-overlay-N'` and omits `template_id` so an accidental insert fails on the `NOT NULL REFERENCES` rather than writing onto someone's template:

```ts
export function toOverlayRow(o: OverlayInput, templateId: string | null, ordinal: number): Record<string, unknown> {
  return {
    ...(templateId === null ? { id: `draft-overlay-${ordinal}` } : { template_id: templateId }),
    label: o.label,
    field_type: o.fieldType,
    content: o.content,
    x: o.x,
    y: o.y,
    font_size: o.fontSize,
    font_weight: o.fontWeight,
    color: o.color,
    z_index: o.zIndex,
  };
}

export function toOverlayRows(overlays: OverlayInput[], templateId: string): Record<string, unknown>[] {
  return overlays.map((o, i) => toOverlayRow(o, templateId, i + 1));
}

export type DraftOverlaysVerdict = { ok: true; rows: Record<string, unknown>[] } | { ok: false; code: string; error: string };

/** Validate an editor's unsaved overlay list into the rows the renderer reads. */
export function draftOverlayRows(raw: unknown): DraftOverlaysVerdict {
  if (Array.isArray(raw) && raw.length === 0) return { ok: true, rows: [] };
  const verdict = validateOverlays(raw);
  if (!verdict.ok) return { ok: false, code: verdict.code, error: `overlaysJson: ${verdict.error}` };
  return { ok: true, rows: verdict.overlays.map((o, i) => toOverlayRow(o, null, i + 1)) };
}
```

**Difference from `draftSlotRows`, stated because it is a decision:** an empty overlay array is *valid* for a draft (a template with no text is a normal state) and invalid for slots (a render with no contestant window is refused). `draftOverlayRows([])` therefore returns `{ ok: true, rows: [] }`.

- [ ] **Step 4: Run the validator tests to verify they pass**

Run: `cd frontend-web && npx vitest run tests/unit/contests/overlay-rules.spec.ts`
Expected: PASS. Record the count.

- [ ] **Step 5: Write the failing route tests**

Follow `tests/unit/registration/contest-admin-schedule-route.spec.ts` for the mock shape (`vi.mock('@/src/server/admin/auth')`, `vi.mock('@/lib/supabase/server')`). Assert, in gate order, before any delete is issued: 401/403 path via the mocked `assertAdminPermission` throwing; `templateId must be the UUID…` → 400 `template_id_invalid` for `not-a-uuid`; invalid JSON → 400; a validator refusal → 400 with the validator's code; a missing template row → 404; a `published`/`active` template with overlays being changed → 409 `template_is_published`; and on the success path that `delete` was called with the template id, `insert` received rows containing `template_id`, and the body came back `{ success: true, overlays: [...] }`.

- [ ] **Step 6: Run them to verify they fail**

Run: `cd frontend-web && npx vitest run tests/unit/contests/overlays-route.spec.ts`
Expected: FAIL — the module does not exist yet.

- [ ] **Step 7: Write the route**

```ts
// frontend-web/app/api/admin/voting/contest-templates/[templateId]/overlays/route.ts
import { errorResponse, handleApiError, successResponse } from '@/src/lib/api/responses';
import { assertAdminPermission } from '@/src/server/admin/auth';
import { createAdminClient } from '@/lib/supabase/server';
import { mapOverlayRow } from '../../_shared';
import { isEditableStatus, uuidOr } from '@/src/server/template-studio/authoring';
import { toOverlayRows, validateOverlays } from '@/src/server/template-studio/overlays';

type RouteContext = { params: Promise<{ templateId: string }> };

/**
 * PUT /api/admin/voting/contest-templates/[templateId]/overlays
 *
 * Replaces the overlay list in one call, the same way the slots route replaces slots.
 * Two calls, no transaction: an insert that fails after the delete is recoverable by
 * PUTting the same body again, which is why every refusal below runs before the delete.
 *
 * The gate order is the slots route's, copied deliberately so one reviewer's questions
 * answer both routes: permission → uuid shape → body → validator → row exists → editable
 * status → clear → insert. `template_is_published` is studio rule D6: a published row's
 * overlays are the ones past composites were drawn from, so duplicating is the way round.
 */
export async function PUT(request: Request, ctx: RouteContext) {
  try {
    await assertAdminPermission(request, 'votes:manage');
    const { templateId } = await ctx.params;
    const templateUuid = uuidOr(templateId);
    if (!templateUuid) {
      return errorResponse('templateId must be the UUID of a contest template.', 400, 'template_id_invalid');
    }
    const body = await request.json().catch(() => null);
    if (!body) return errorResponse('Invalid JSON body', 400);

    const validated = validateOverlays((body as any)?.overlays);
    if (!validated.ok) return errorResponse(validated.error, 400, validated.code);
    const { overlays } = validated;

    const supabase = createAdminClient();
    const { data: template, error: fetchError } = await supabase
      .from('contest_templates')
      .select('id, status')
      .eq('id', templateUuid)
      .maybeSingle();
    if (fetchError) {
      console.error('[admin/voting/contest-templates/overlays PUT]', fetchError.message);
      return errorResponse('Failed to load template', 500);
    }
    if (!template) return errorResponse('Template not found', 404);

    if (overlays.length > 0 && !isEditableStatus((template as any).status)) {
      return errorResponse(
        `A ${String((template as any).status)} template's overlays are the ones past portraits were drawn with, so they are ` +
          'read-only. Duplicate the template to edit: the copy comes back as a new draft with the same slots and the same text.',
        409,
        'template_is_published',
      );
    }

    const { error: deleteError } = await supabase.from('template_text_overlays').delete().eq('template_id', templateUuid);
    if (deleteError) {
      console.error('[admin/voting/contest-templates/overlays PUT] clear:', deleteError.message);
      return errorResponse('Failed to clear existing overlays', 500);
    }
    if (overlays.length === 0) return successResponse({ success: true, overlays: [] });

    const { data: inserted, error: insertError } = await supabase
      .from('template_text_overlays')
      .insert(toOverlayRows(overlays, templateUuid))
      .select('*');
    if (insertError) {
      console.error('[admin/voting/contest-templates/overlays PUT] insert:', insertError.message);
      return errorResponse('Failed to insert overlays', 500);
    }
    return successResponse({ success: true, overlays: (inserted ?? []).map(mapOverlayRow) });
  } catch (error) {
    return handleApiError(error, 'Failed to replace template overlays');
  }
}
```

Note the asymmetry with the slots route, and why: slots refuse an *active* template losing its last contestant slot, because a template with no window cannot render. Overlays are allowed to go to zero on an active template — "take the caption off the live template" is a legitimate editorial act, and the GET already returns `textOverlays: []` as a normal shape.

- [ ] **Step 8: Run the route tests to verify they pass**

Run: `cd frontend-web && npx vitest run tests/unit/contests/overlays-route.spec.ts`
Expected: PASS. Record the count.

- [ ] **Step 9: Commit**

```bash
git add frontend-web/src/server/template-studio/overlays.ts "frontend-web/app/api/admin/voting/contest-templates/[templateId]/overlays" frontend-web/tests/unit/contests/overlay-rules.spec.ts frontend-web/tests/unit/contests/overlays-route.spec.ts
git commit -m "feat(contest-studio): author and store template text overlays"
```

---

## Task 3: Vendor `overlay-core.ts` into the admin console + drift pin

**Files:**
- Modify: `scripts/sync-template-layout.sh`
- Create: `frontend-admin/src/lib/template-layout/vendor/overlay-core.ts` (generated)
- Test: extend `frontend-admin/tests/admin/contests/template-layout-sync.test.ts`

- [ ] **Step 1: Extend the sync script** so it authors/copies/pins **two** files (`layout-core.ts`, `overlay-core.ts`) in a loop over a list, keeping the existing `cmp` and the line-count echo per file. Run it once to generate the vendored copy.

- [ ] **Step 2: Extend the drift test** to assert, for both files: the vendored copy exists, is byte-identical to the authored one, and imports nothing (`not.toMatch(/^\s*import\s/m)`, `/\brequire\(/`).

- [ ] **Step 3: Run** `cd frontend-admin && npx vitest run tests/admin/contests/template-layout-sync.test.ts` — Expected: PASS (3 → 6 tests).

- [ ] **Step 4: Prove the pin bites** — append a comment line to the vendored copy, re-run, record the red, then re-run `scripts/sync-template-layout.sh` to restore and confirm green. (Mutation-prove the guard; a drift pin that has never failed is decoration.)

- [ ] **Step 5: Commit** `scripts/sync-template-layout.sh`, both copies, and the test.

---

## Task 4: Ship the font and make its absence a blocker

**Files:**
- Create: `frontend-web/public/assets/fonts/KumbhSans.ttf` (118,796 bytes, sha256 `f29b8814e682a1524c1b6cad866700c844c287c2df1f6d362dcaec4cc75dadf9`)
- Create: `frontend-web/public/assets/fonts/OFL.txt` (SIL Open Font License 1.1, verbatim, with the Kumbh Sans copyright line)
- Create: `frontend-web/tests/unit/contests/font-determinism.spec.ts`
- Modify: `frontend-web/Dockerfile`
- Modify: `frontend-web/app/api/admin/photo-config-status/route.ts`

- [ ] **Step 1: Vendor the font and its licence**

```bash
mkdir -p frontend-web/public/assets/fonts
cp /tmp/kumbh/fonts/KumbhSans.ttf frontend-web/public/assets/fonts/KumbhSans.ttf
shasum -a 256 frontend-web/public/assets/fonts/KumbhSans.ttf
```
Expected: `f29b8814e682a1524c1b6cad866700c844c287c2df1f6d362dcaec4cc75dadf9`. If it differs, stop: the file is not the one Task 0 measured. Fetch the OFL text from the upstream repo (`SIL Open Font License` for Kumbh Sans, Google Fonts) and paste it verbatim; the licence requires the notice to travel with the font.

- [ ] **Step 2: Write the failing spec** — a source-level pin, because the *renderer* cannot be proven from a unit test on a laptop whose fontconfig differs from the image's:

```ts
// frontend-web/tests/unit/contests/font-determinism.spec.ts
/**
 * Font determinism is a build property, not a code property, so this spec pins the build:
 * the file the SVG asks for exists, the runtime image installs fontconfig and registers
 * the family, and the census route reports the verdict. Task 0's container run is the
 * measurement; this file is what stops it from rotting.
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OVERLAY_FONT_FAMILY } from '@/src/lib/rendering/overlay-core';

const ROOT = join(__dirname, '..', '..', '..');
const FONT = join(ROOT, 'public/assets/fonts/KumbhSans.ttf');
const DOCKERFILE = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');

describe('the shipped template font', () => {
  it('is the exact file the container probe measured', () => {
    expect(existsSync(FONT)).toBe(true);
    expect(createHash('sha256').update(readFileSync(FONT)).digest('hex'))
      .toBe('f29b8814e682a1524c1b6cad866700c844c287c2df1f6d362dcaec4cc75dadf9');
    expect(statSync(FONT).size).toBe(118796);
  });

  it('travels with its licence', () => {
    const ofl = readFileSync(join(ROOT, 'public/assets/fonts/OFL.txt'), 'utf8');
    expect(ofl).toMatch(/SIL OPEN FONT LICENSE Version 1\.1/i);
    expect(ofl).toMatch(/Copyright/i);
  });

  it('is the first family in the stack the SVG asks for, and the name matches the file', () => {
    expect(OVERLAY_FONT_FAMILY.startsWith('"Kumbh Sans"')).toBe(true);
  });

  it('is registered with fontconfig in the runtime image, before the user drops to node', () => {
    expect(DOCKERFILE).toMatch(/apk add --no-cache fontconfig/);
    expect(DOCKERFILE).toMatch(/usr\/local\/share\/fonts\/kumbh/);
    expect(DOCKERFILE).toMatch(/fc-cache -f/);
    const fontStep = DOCKERFILE.indexOf('apk add --no-cache fontconfig');
    const userStep = DOCKERFILE.indexOf('USER node');
    expect(fontStep).toBeGreaterThan(-1);
    expect(userStep).toBeGreaterThan(fontStep);
  });
});
```

- [ ] **Step 3: Run it, record the red** (`existsSync` false, Dockerfile assertions false).

- [ ] **Step 4: Add the Dockerfile lines** to the **runtime** stage only (the builder does not render):

```dockerfile
# Overlay text is drawn through librsvg, which resolves families via fontconfig. The
# base image has neither /etc/fonts nor any font, so without these lines every
# `font-family` in `buildTextOverlaySVG` — and every weight — renders the same fallback
# sliver. Verified against this exact image: bare `node:26-alpine` produced an identical
# raster for "Kumbh Sans" and "Arial", normal and bold.
#
# `fc-cache` runs as root and writes its cache to /var/cache/fontconfig, which is
# world-readable, so the `USER node` renderer below still finds it. This is a build step,
# not an environment variable: nothing has to be set in Railway for the font to work.
RUN apk add --no-cache fontconfig \
 && mkdir -p /usr/local/share/fonts/kumbh \
 && cp /app/public/assets/fonts/KumbhSans.ttf /usr/local/share/fonts/kumbh/KumbhSans.ttf \
 && chmod -R a+rX /usr/local/share/fonts/kumbh \
 && fc-cache -f
```

Place it after the `COPY --from=builder … /app/public ./public` line (so the file exists) and before `USER node`. `public/` already ships, so the TTF reaches the image with no extra copy.

- [ ] **Step 5: Add the census** to `photo-config-status`. New module + route field. The route's own doc says the payload "never contains an environment value", so the census emits **verdicts and the family names fontconfig answered with**, never secrets, never raw `env`.

```ts
// frontend-web/src/lib/media/font-verify.ts
/**
 * Ask the container what it would actually render.
 *
 * A unit test can prove the Dockerfile says the right things; only the running process
 * knows whether `apk add fontconfig` and `fc-cache` survived the layer cache. `fc-match`
 * is the same resolver librsvg consults, so its answer is the renderer's answer.
 *
 * Every failure mode returns a value rather than throwing: this runs inside an admin
 * status route, and a container with no fontconfig must say "fontconfig is not installed",
 * not 500. No prompt says "fix it by hand" more clearly than a 500 on the page you use to
 * find out what is broken.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const TEMPLATE_FONT_FILE = 'public/assets/fonts/KumbhSans.ttf';
export const TEMPLATE_FONT_SHA256 = 'f29b8814e682a1524c1b6cad866700c844c287c2df1f6d362dcaec4cc75dadf9';
export const TEMPLATE_FONT_FAMILY = 'Kumbh Sans';

export interface FontMatch {
  requested: string;
  family: string | null;
  style: string | null;
  file: string | null;
  matched: boolean;
  error: string | null;
}

export interface FontCensus {
  family: string;
  filePresent: boolean;
  fileBytes: number | null;
  sha256Matches: boolean;
  toolAvailable: boolean;
  normal: FontMatch;
  bold: FontMatch;
  complete: boolean;
  notes: string[];
}

/** `fc-match` prints `path: "Family" "Style"`; an unparseable line is reported, not guessed. */
function parseMatch(requested: string, stdout: string): FontMatch {
  const line = stdout.trim().split('\n')[0] ?? '';
  const m = /^(.*?):\s*"([^"]*)"\s*"([^"]*)"/.exec(line);
  if (!m) return { requested, family: null, style: null, file: null, matched: false, error: line || 'no output' };
  const [, file, family, style] = m;
  return { requested, family, style, file: file.trim(), matched: family === TEMPLATE_FONT_FAMILY, error: null };
}

function probe(requested: string): FontMatch {
  try {
    const run = spawnSync('fc-match', [requested], { encoding: 'utf8', timeout: 2000 });
    if (run.error || run.status !== 0) {
      const reason = run.error ? run.error.message : `fc-match exited ${String(run.status)}`;
      return { requested, family: null, style: null, file: null, matched: false, error: reason };
    }
    return parseMatch(requested, run.stdout ?? '');
  } catch (err) {
    return { requested, family: null, style: null, file: null, matched: false, error: String(err) };
  }
}

export function readFontCensus(root = process.cwd()): FontCensus {
  const notes: string[] = [];
  const abs = join(root, TEMPLATE_FONT_FILE);
  const filePresent = existsSync(abs);
  let fileBytes: number | null = null;
  let sha256Matches = false;
  if (filePresent) {
    try {
      fileBytes = statSync(abs).size;
      sha256Matches = createHash('sha256').update(readFileSync(abs)).digest('hex') === TEMPLATE_FONT_SHA256;
    } catch (err) {
      notes.push(`the font file exists but could not be read: ${String(err)}`);
    }
  }
  const availability = spawnSync('fc-match', ['sans'], { encoding: 'utf8', timeout: 2000 });
  const toolAvailable = !availability.error && availability.status === 0;
  if (!toolAvailable) notes.push('fontconfig is not installed in this container, so family and weight are decided by librsvg’s fallback');
  const normal = probe(`"${TEMPLATE_FONT_FAMILY}"`);
  const bold = probe(`"${TEMPLATE_FONT_FAMILY}:bold"`);
  if (normal.matched && bold.matched && bold.style === normal.style) {
    notes.push('fontconfig answers the same style for normal and bold, so font_weight is decorative in this container');
  }
  return {
    family: TEMPLATE_FONT_FAMILY, filePresent, fileBytes, sha256Matches, toolAvailable, normal, bold,
    complete: filePresent && sha256Matches && toolAvailable && normal.matched && bold.matched,
    notes,
  };
}
```

Then in `photo-config-status/route.ts`: add `const fonts = readFontCensus()` to the existing parallel reads, include `fonts` in the returned object, and push a blocker **only when a template actually has overlays to draw** — otherwise a font note would block the review UI for a contest that draws no text. Reuse the census the route already makes of templates, and word it as:

```ts
if (overlayBearing > 0 && !fonts.complete) {
  blockers.push(
    fonts.toolAvailable
      ? `${overlayBearing} template overlay(s) need the “Kumbh Sans” font, which this container cannot resolve (${fonts.normal.error ?? fonts.normal.family ?? 'no match'}); overlay text renders in a substitute family.`
      : `${overlayBearing} template overlay(s) will render in a substitute family: this image has no fontconfig, so font_family and font_weight cannot be verified.`,
  );
}
```

- [ ] **Step 6: Re-run the spec from Step 2** — Expected: PASS.

- [ ] **Step 7: Re-run Task 0's container probe against the *built* image** (`docker build` of the runtime stage, then `fc-match` + the ink table) and record the printed values in the commit message. This is the only step that proves the feature in the environment that ships; if Docker is unavailable, say so in the PR body rather than claiming it.

- [ ] **Step 8: Commit.**

---

## Task 5: Draw the text — compositor honesty

**Files:**
- Modify: `frontend-web/src/lib/rendering/imageCompositor.ts`
- Test: `frontend-web/tests/unit/contests/text-overlay-render.spec.ts`

- [ ] **Step 1: Write the failing spec.** Use `sharp` to render a composite and read pixels back:
  - an overlay with `content: 'VOTE'` paints ink inside the region around `(x, y)` and none outside;
  - **the baseline is the anchor**: for `y = 100`, the last row of ink sits within a few pixels of 100 (`Math.abs(inkBottom - 100) <= 8`), which holds under *any* substituted family and so is CI-safe on both macOS and Alpine;
  - `font_size: 96` produces a taller ink box than `font_size: 24`;
  - `z_index` order is respected between two overlays;
  - a colour of `#FFD166` produces pixels near that RGB triple;
  - **the injection is closed**: `content: 'a<b>&"'` paints without erroring and the SVG the builder produced escapes it, and a colour that is not `#rrggbb` is refused rather than interpolated (`overlay.color = '#000" onload="alert(1)'` must not reach the SVG).

- [ ] **Step 2: Run it, record the red** (today: `textOverlays` is optional and no caller passes it; the colour is interpolated raw).

- [ ] **Step 3: Make the changes.**

1. `textOverlays` becomes **required** on `CompositorInput` (`:89`). This is the gate: the compiler, not a reviewer's memory, forces every construction site to state what text it draws. There are four production sites — `blend/composite.ts` (two literals), `photo-jobs/runner.ts`'s `paste()`, `registration/photo-pipeline.ts` — plus test literals. `tsc --noEmit` is the census.
2. Replace the hard-coded `font-family="Arial, Helvetica, sans-serif"` with `OVERLAY_FONT_FAMILY` from Task 1 (`font-family='…'` in the attribute so the embedded double quotes survive).
3. Escape `fill` as well as the text, and refuse a malformed colour before it reaches the template literal:

```ts
/**
 * `content` was already escaped; `color` was not. It is interpolated into
 * `fill="${overlay.color}"`, so a stored value containing a double quote closes the
 * attribute and starts a new one — the only place in this pipeline where operator JSON
 * becomes markup rather than pixels. Both defences are here on purpose: the validator
 * (Task 2) and the CHECK (Task 7) keep bad rows out, and this keeps a hand-written row,
 * a pre-migration row, or a future caller from producing a different document than the
 * one the author intended.
 */
const safeColor = HEX_COLOR.test(overlay.color) ? overlay.color : '#FFFFFF';
const fontAttribute = `font-family='${OVERLAY_FONT_FAMILY.replace(/'/g, '')}'`;
```
and when the colour was replaced, log once (`console.warn('[imageCompositor] overlay … color … is not a #rrggbb value; drawing #FFFFFF')`) so a silent substitution never masquerades as a correct render.
4. Skip a row whose resolved content is blank *after* resolution (already done by `.filter((o) => o.content?.trim())` at `:475`) and document that `field_type` is resolved **upstream** — the compositor draws strings, it does not know about contests.

- [ ] **Step 4: Run the spec to verify it passes**, then `npx tsc --noEmit` and fix every construction site the compiler names (Task 6 owns the two runner sites properly; here, supply `textOverlays: []` where a caller has no overlays **and write the reason in that file's comment**, so a reviewer can tell "no overlays" from "not wired yet").

- [ ] **Step 5: Commit.**

---

## Task 6: Render the overlays that are stored — resolver + runner

**Files:**
- Modify: `frontend-web/src/server/registration/template-resolver.ts`
- Create: `frontend-web/src/server/photo-jobs/overlay-fields.ts`
- Modify: `frontend-web/src/lib/rendering/blend/composite.ts`
- Modify: `frontend-web/src/server/photo-jobs/runner.ts`
- Modify: `frontend-web/src/server/registration/photo-pipeline.ts`
- Test: `frontend-web/tests/unit/contests/overlay-render-wiring.spec.ts`

- [ ] **Step 1: `OVERLAY_COLUMNS` + `textOverlays` on `ResolvedTemplate`.** Add
  `export const OVERLAY_COLUMNS = 'id, label, field_type, content, x, y, font_size, font_weight, color, z_index';`
  beside `SLOT_COLUMNS`/`TEMPLATE_COLUMNS`, add `textOverlays: TextOverlayConfig[]` to `ResolvedTemplate`, and read them the way the foreground slots are read (`:225-237`): ordered by `z_index`, and **a query error is logged and answered with an empty list, not a null template** — the same argument the resolver already makes about a missing laurel.

- [ ] **Step 2: `readOverlayFields`.** The job carries ids, not names, so the runner must read them. `job.contest_id` is a `connect_contests.id` — proved by `resolveActiveTemplateForContest(connectContestId)` filtering `contest_templates.connect_contest_id` (`template-resolver.ts:169-180`).

```ts
// frontend-web/src/server/photo-jobs/overlay-fields.ts
/**
 * The live values an overlay's `field_type` can borrow, read once per job.
 *
 * Two small selects, both failure-tolerant: an unreadable name draws the author's
 * placeholder rather than failing a paid render, which is the same trade the resolver
 * makes for a missing laurel. `vote_count` is deliberately **not** read here.
 *
 * A composite is cached against `template_id` + `version` (`runner.ts` keys the job that
 * way), so a number burned into the image would be a snapshot, not a tally. The roster's
 * own `total_votes` column is documented stale at its one live call site — the vote lands
 * in `connect_votes` and leaves the counter untouched — so passing it through would render
 * `0` onto a contestant with real votes. `resolveOverlayText` therefore falls back to the
 * authored content for `vote_count`, and the studio copy says so (Task 1's `overlayLabelFor`).
 * The field stays in the enum because the DDL documents it and the duplicate function
 * copies it; retiring the field type is a migration this plan does not make.
 */
export interface OverlayFields { contestTitle: string | null; contestantName: string | null }

export async function readOverlayFields(input: {
  registrationId: string | null;
  contestId: string | null;
}): Promise<OverlayFields> { … }
```
`contestTitle` ← `connect_contests.title` by id; `contestantName` ← `contestants.stage_name` then `.name` by `registration_id`, matching `registration-voting.ts:330`'s canonical rule (`stageName || name`).

- [ ] **Step 3: Thread overlays to both render paths.** `BlendCompositingArgs` gains `textOverlays: TextOverlayConfig[]` and both `CompositorInput` literals inside `composite.ts:107-124` pass it. In `runner.ts`, `chooseRender` receives `template.textOverlays` and puts the resolved configs into `paste()` (`:266-271`) and into the blend args, so the baseline, the read-degrade and the blended render **all draw the same text** — a degrade that loses the caption would be a silent content change.

- [ ] **Step 4: Resolve at the seam.** A small pure helper in `overlay-fields.ts`:
  `resolveOverlayConfigs(rows: OverlayInputRow[], fields: OverlayFields): TextOverlayConfig[]` maps the stored row to `TextOverlayConfig` with `content: resolveOverlayText(row, fields)`, dropping rows whose resolved text is blank. The runner calls it; the preview route (Task 8) calls it with an empty field context.

- [ ] **Step 5: `photo-pipeline.ts`** — it has no template row at all, so state the absence: `textOverlays: []` with the comment "the legacy no-template path draws a plain photograph; the overlay list belongs to a template, and this call has none."

- [ ] **Step 6: Write the failing wiring spec before Step 3 lands** (TDD order: this file's tests are the red that drives Steps 3–5): assert `resolveActiveTemplateForContest` returns `textOverlays`; that a job whose template has overlays produces a composite request carrying them (spy `compositeImage`); that `vote_count` rows render their content, not a number; that `contestant_name` prefers `stage_name`; and that a failed overlay read still renders.

- [ ] **Step 7: Run** `npx vitest run tests/unit/contests && npx tsc --noEmit` — Expected: green, and record the contests-suite counts against Task 0's baseline.

- [ ] **Step 8: Prove the byte-identity promise of B1 still holds** — the templates in `tests/unit/photo-jobs/` have no overlay rows, so `textOverlays: []` must keep P1's golden renders identical. Run the rendering goldens (`npx vitest run tests/unit/photo-jobs`) and record the result; note in the commit message that this suite is **not** in the CI command list, so it is a local gate only.

- [ ] **Step 9: Commit.**

---

## Task 7: Constrain the column, additively

**Files:**
- Create: `supabase/migrations/20272400000000_template_text_overlay_rules.sql`
- Test: `frontend-web/tests/unit/contests/overlay-migration.spec.ts`
- Test: `backend/tests/voting/template_overlay_rules_live_db_test.go`

- [ ] **Step 1: Write the migration.** Highest existing version is `20272300000000` (measured: `ls supabase/migrations | sort | tail -4`), so this is the next slot. Additive only — `ADD CONSTRAINT … CHECK` is not in `_reusable-migration-guard.yml`'s destructive list (`DROP TABLE|COLUMN|TYPE|SCHEMA|DATABASE`, `ALTER … DROP`, `RENAME`, type narrowing), and `NOT VALID` is existing convention.

```sql
-- Template text overlays: constrain what the studio is allowed to store.
--
-- The table arrived in 20260405700000 with no CHECK on any of these columns and a comment
-- as its only domain. Nothing wrote to it until this release, so no row authored before
-- today can be broken by these constraints; the duplicate function
-- (20272300000000:100-105) copies every one of these columns, so a copied row now has to
-- satisfy them too, which is the point.
--
-- NOT VALID follows the convention the repo already uses: it takes the constraint without
-- scanning rows that predate it, and every insert and update is still checked.
--
-- The ranges are wider than the editor's on purpose. `validateOverlays`
-- (src/server/template-studio/overlays.ts) caps content at 120 characters and font_size at
-- 8–240; the database allows more. A CHECK tighter than the writer is a CHECK that turns a
-- legacy row into a 500 inside `duplicate_contest_template`, where the operator did nothing
-- wrong and cannot see the offending value.

alter table public.template_text_overlays
  add constraint template_text_overlays_field_type_check
  check (field_type in ('contest_title', 'contestant_name', 'vote_count', 'custom')) not valid;

alter table public.template_text_overlays
  add constraint template_text_overlays_font_weight_check
  check (font_weight in ('normal', 'bold')) not valid;

alter table public.template_text_overlays
  add constraint template_text_overlays_color_check
  check (color ~ '^#[0-9a-fA-F]{6}$') not valid;

alter table public.template_text_overlays
  add constraint template_text_overlays_font_size_check
  check (font_size between 1 and 1000) not valid;

alter table public.template_text_overlays
  add constraint template_text_overlays_content_length_check
  check (char_length(content) <= 500) not valid;

alter table public.template_text_overlays
  add constraint template_text_overlays_label_length_check
  check (char_length(label) between 1 and 120) not valid;
```

- [ ] **Step 2: Write the failing migration-shape spec** (a text test on the file, the same style as `tests/unit/photo-jobs/template-studio-migration.test.ts`): asserts the version number, that every statement is `alter table … add constraint`, that the file contains no `drop`, `rename`, or `not valid`-less constraint, and that all four field types and both weights appear in the CHECK text.

- [ ] **Step 3: Prove it against a scratch Postgres, never the shared dev DB.** Create a scratch database on the same server, apply `20260405700000` → `20272300000000` → `20272400000000`, then:
  - insert a valid overlay → accepted;
  - insert `color = '#FFF'` → rejected by the new constraint;
  - insert `field_type = 'sponsor'` → rejected;
  - `duplicate_contest_template` a template carrying one valid overlay → the copy succeeds and returns `overlay_count = 1`;
  - **drop the scratch database at the end** and paste the `DROP DATABASE` line into the commit message.

- [ ] **Step 4: Add the Go live-DB test** `backend/tests/voting/template_overlay_rules_live_db_test.go`, guarded by the same skip mechanism `template_studio_live_db_test.go` uses, asserting the two refusals and the successful duplicate — the Go suite is what CI runs against a real database, so this is where a constraint that fights the duplicate function would be caught.

- [ ] **Step 5: Commit. Apply nothing.** State in the commit message: "Applied to no environment; `ops-db-push` is the owner's call."

---

## Task 8: Preview the unsaved overlays

**Files:**
- Modify: `frontend-web/src/server/template-studio/preview.ts`
- Modify: `frontend-web/app/api/admin/voting/contest-templates/[templateId]/preview/route.ts`
- Test: `frontend-web/tests/unit/contests/preview-overlays.spec.ts`

- [ ] **Step 1: Write the failing tests.** `buildPreview` gains `overlayRows: readonly Record<string, unknown>[]` on `PreviewInput`; assert (a) a stored overlay is drawn when the form sends nothing, (b) an `overlaysJson` draft **replaces** rather than merges — the same rule as `slotsJson`, because a draft that adds to the stored set previews a document the operator cannot save, (c) a `field_type: 'contest_title'` row in a preview draws its authored `content`, because the preview has no contestant to borrow a name from, and (d) the cheapest-first order is preserved: an invalid overlay draft is refused **before** `readTemplateImage` is called (spy it, as B1's preview tests already do).

- [ ] **Step 2: Run, record red.**

- [ ] **Step 3: Implement.** `selectPreviewOverlays(rows)` mirrors `selectPreviewSlots` (sorted by `z_index`, mapped through `toOverlayConfig`), and `compositeWithBlend(...)` receives `textOverlays`. Route: parse the `overlaysJson` form field through `draftOverlayRows`, and make `overlays = draft.ok ? draft.rows : storedRows` **only when the field was present** — an absent field means "preview what is stored", an empty array means "preview none". That distinction is the one place a preview can silently disagree with a save, so it gets an explicit test.

- [ ] **Step 4: Run to verify green**, plus the D3 guard: this file must still write nothing (`tests/unit/voting/template-studio-preview.test.ts` scans for the write surface).

- [ ] **Step 5: Commit.**

---

## Task 9: Admin service — typed overlays and the two new calls

**Files:**
- Modify: `frontend-admin/src/services/contestTemplatesService.ts`
- Test: `frontend-admin/tests/admin/contests/template-overlay-service.test.ts`

- [ ] **Step 1: Write the failing tests** for `replaceTemplateOverlays(id, overlays)` (PUT to `${BASE}/${id}/overlays`, body `{ overlays }`, returns the mapped rows) and `overlaysJsonForPreview(overlays)` (undefined when unchanged, JSON when it is), plus the mapper: a raw row → `TemplateTextOverlay` with `fontSize`/`fontWeight`/`zIndex` camelCased, and `toTemplate` no longer typing them `unknown[]`.

- [ ] **Step 2: Run, record red.**

- [ ] **Step 3: Implement.** Replace the `textOverlays: unknown[]` field and the "Not yet modeled client-side" comment at `:78-80` — that comment becomes false in this task, and leaving it is worse than not writing the feature:

```ts
/** One row of `template_text_overlays`, as the web GET returns it and the PUT accepts it. */
export interface TemplateTextOverlay {
  id: string;
  label: string;
  fieldType: OverlayFieldType;
  content: string;
  x: number;
  y: number;
  fontSize: number;
  fontWeight: OverlayFontWeight;
  color: string;
  zIndex: number;
}
export type TemplateTextOverlayInput = Omit<TemplateTextOverlay, 'id'>;
```
`replaceTemplateOverlays` follows `replaceTemplateSlots` (`:347-356`) verbatim in structure, including its error unwrap. `contestTemplatesService.ts` imports the two types from the vendored `overlay-core`.

- [ ] **Step 4: Run to verify green. Commit.**

---

## Task 10: Overlay editor state (admin, pure)

**Files:**
- Create: `frontend-admin/src/lib/template-layout/overlay-editor.ts`
- Test: `frontend-admin/tests/admin/contests/overlay-editor.test.ts`

**Design decision:** overlays get **their own reducer**, not new cases in `reduceEditor`. A slot is moved and resized; an overlay is moved and *typed* — its box comes from `font_size`, so resize handles would either fake a size or fight it. Two small states over one canvas beat one state with a discriminated union through every existing action.

- [ ] **Step 1: Write the failing tests** for `initialOverlayEditor`, `reduceOverlayEditor` with actions `select` (additive multi-select), `drag`, `setField`, `add`, `deleteSelected`, `undo`, `redo`; assert history is capped, a refused gesture appends nothing, `commitOverlayEditor` strips the canvas-only fields, and out-of-bounds drags clamp to the canvas the same way slots do.

- [ ] **Step 2: Record red. 3: Implement. 4: Green. 5: Commit.**

---

## Task 11: Draw overlays on the canvas

**Files:**
- Create: `frontend-admin/app/admin/voting/templates/OverlayLayer.tsx`
- Modify: `frontend-admin/app/admin/voting/templates/SlotCanvas.tsx`
- Test: `frontend-admin/tests/admin/contests/overlay-canvas.test.tsx`

- [ ] **Step 1: Write the failing tests** (jsdom): each overlay renders a positioned label whose font-size scales with the canvas; the **baseline rule and em-box guide** are present so the operator sees the anchor (this is the whole point of drawing a guide: `x`/`y` mean the baseline, and a box drawn around the glyphs would lie by a descender); a pointerdown on an overlay selects the overlay **and does not select the slot underneath** (`stopPropagation`); `onState` fires on drag end; `onGestureEnd` fires so the preview refreshes; a published template's overlays are rendered non-draggable with a visible reason (D6).

- [ ] **Step 2: Record red. 3: Implement** — `SlotCanvas` gains `overlays`, `onOverlays`, `selectedOverlayKeys` props (all optional, defaulted, so B1's existing canvas tests and call sites stay green untouched). The layer renders inside the same padding-box coordinate space as the slots, so `toTemplatePx` measures one rect for both.

- [ ] **Step 4: Green, and re-run `tests/admin/contests/slot-canvas.test.tsx`** to prove B1's behaviour did not move. **5: Commit.**

---

## Task 12: The overlay editor panel, and the font in the console

**Files:**
- Modify: `frontend-admin/app/admin/voting/templates/page.tsx`
- Modify: `frontend-admin/app/globals.css` (or the existing font stylesheet)
- Test: `frontend-admin/tests/admin/contests/overlay-panel.test.tsx`

- [ ] **Step 1: Write the failing tests** — a `Text (N)` section beside `Slots (N)` with Add/Save; the row shows label, field type, content, size, weight, colour, z; `Add overlay` creates a `custom` row with the DDL's defaults; Save calls `replaceTemplateOverlays` and surfaces the server's refusal sentence verbatim (including `overlay_color_invalid` and `template_is_published`); Save disabled while busy; the preview request carries `overlaysJson` while the editor is dirty; and the colour input's own guard rejects non-hex before the request goes out.

- [ ] **Step 2: Record red. 3: Implement** — mount `OverlayLayer` state beside the slot drafts (`overlayDrafts`, `commitOverlayEditor`), same `mergeCanvas` shape. Add the `@font-face`:

```css
/* The family the renderer resolves for published overlays. Shipping it here too is what
   lets the console show the shape a portrait will have: a canvas that previews in the
   browser's UI font and renders in Kumbh Sans is a canvas that lies about the result.
   The file is the one frontend-web serves from public/assets/fonts/, copied so both apps
   draw the same bytes; fontsource/npm packaging was rejected because the web app must not
   need a new dependency to render its own template text. */
@font-face {
  font-family: 'Kumbh Sans';
  src: url('/assets/fonts/KumbhSans.ttf') format('truetype');
  font-weight: 100 900;
  font-display: swap;
}
```
and `cp` the TTF + `OFL.txt` into `frontend-admin/public/assets/fonts/` (the admin console's own static root), with the copy step added to `scripts/sync-template-layout.sh` so the two apps cannot drift on the font either.

- [ ] **Step 4: Run the admin contests suite green; run `npm run type-check` in both apps. 5: Commit.**

---

## Task 13: Gates, spec corrections, push, PR #1199 (planned as #1191)

- [ ] **Step 1: Run every gate the CI lane runs, from the branch**, and paste the tails into the docs commit message:

```bash
cd frontend-web && npm run type-check && npm run contract:check \
  && npx vitest run tests/unit/config tests/unit/contests tests/unit/voting
cd ../frontend-admin && npm run type-check && npx vitest run tests/admin/contests
cd ../backend && go build ./... && go vet ./...
cd .. && npx @redocly/cli@1 lint contracts/openapi.yaml --config redocly.yaml --max-problems=3000
```
No route is added to `contracts/` in this plan (the admin endpoint is not in the public contract), so the OpenAPI step is a regression guard, not a requirement. If a contract file is touched, the YAML flow-scalar comma trap applies: never put a bare `,` inside an unquoted `description:`.

- [ ] **Step 2: Correct the spec in place.** §3/§7 say no route reads `template_text_overlays`. That is wrong, and the correction belongs in the doc that a future reader trusts: `[templateId]/route.ts:40-64` and `route.ts:71-101` both select it and map it with `_shared.ts:71-87 mapOverlayRow`. Rewrite the sentences to "…is read by the admin GETs and rendered by nothing; B2 adds the writer and the render." Also record Task 0's measured numbers as the real basis for D6 (the spec predicted a silent fallback; the measurement is `324` ink pixels for every family on bare `node:26-alpine`, and `normal === bold` under resvg-wasm), and note that this is why the census reads `fc-match`.

- [ ] **Step 3: Record the defect found while reading** — `buildTextOverlaySVG` escaped `content` but interpolated `color` raw into an SVG attribute. Name the fix commit, the validator code, the CHECK, and the render-time refusal (three layers, one per §Brownfield safety's defence-in-depth habit).

- [ ] **Step 4: Record what is still red and why** — `frontend-web/tests/unit/registration/contest-admin-schedule-route.spec.ts` is 2 failed | 6 passed **on the branch base**, in a directory CI does not run. Say so rather than fixing it here: it is unrelated to overlays and a mixed commit is harder to gate.

- [ ] **Step 5: Push and open the PR against `feat/contest-template-canvas`** (not `main`).

```bash
git push -u origin feat/contest-template-overlays
gh pr create --base feat/contest-template-canvas --head feat/contest-template-overlays \
  --title "feat(contest-studio): P3b-B2 author and render template text overlays" --body "$(cat <<'EOF' … EOF)"
```
Because the base is not `main`, `ci.yml` will not fire on the pull_request event. Dispatch it by hand and say so in the PR body:
`gh workflow run ci.yml --ref feat/contest-template-overlays`.
`integration-verify.yml` fires on any base and will run on its own. Report the head sha, the run id, the paginated check-run census, and **what CI does not prove** (the `tests/unit/photo-jobs` and `tests/unit/rendering` suites are outside the lane's command list).

- [ ] **Step 6: Do not merge. Do not deploy. Do not apply the migration.** Report the owner's next actions instead, including the one thing B2 cannot do from here: rebuild the `frontend-web` image so the `apk add fontconfig` line takes effect.

#### Execution record (2026-11-29, Task 13)

**Step 1, and the one command the plan got wrong.** Every gate below was run from this branch's head
(`f33ef13cf`), and the numbers are what the commands printed. The plan's OpenAPI line —
`npx @redocly/cli@1 lint contracts/openapi.yaml --config redocly.yaml --max-problems=3000` — is not what
CI runs. `ci.yml:169-171` delegates to `_reusable-openapi-validate.yml`, which first `yaml.safe_load`s
**every** `contracts/*.yaml contracts/*.yml` and then lints **six** named files with `--format=stylish`,
accumulating `fail=1` rather than stopping at the first. Replicating the plan's one-file command would
have proved less than the lane proves, so the lane's own script was copied: 46 contract files parse OK,
six authoritative lints pass with **0** lines matching `  error  ` and `accumulated fail=0`, rc=0. The
branch touches no contract file, so this stays a regression guard.

| Gate (as the lane runs it) | Result |
| --- | --- |
| `frontend-web`: `npm run test:regression` | rc=0 — 10 files, **142 passed** |
| `frontend-web`: `npm run test:money` | rc=0 — 25 files, **338 passed** |
| `frontend-web`: `npx vitest run tests/unit/config tests/unit/contests tests/unit/voting` | rc=0 — **90 files, 900 passed \| 1 todo** |
| `frontend-web`: `npm run contract:check` | rc=0 — "46 contract files valid (2334 documented operations)", estate 59/59 in sync |
| `frontend-web`: `npx tsc --noEmit` (= `npm run type-check`) | rc=0 |
| `frontend-web`: `npm run lint` (= `eslint app components lib src`) | rc=0 — **0 errors**, 484 warnings |
| `frontend-web`: `npm run build` (`next build`, Turbopack) | rc=0 — after the worktree fix below |
| `frontend-admin`: `npm run type-check` | rc=0 |
| `frontend-admin`: `NODE_ENV=production npm run check:mock-flags` | rc=0 — 45 flags · 45 live · 0 allowlisted · 0 unlisted |
| `frontend-admin`: `npx vitest run tests/admin/contests` | rc=0 — **292 passed** |
| `backend`: `go build ./...` / `go vet ./...` | rc=0 / rc=0 |
| openapi lane: YAML parse + six Redocly lints | rc=0 — 46 OK, 0 error lines |
| `scripts/check-client-secrets.sh` | rc=0 — 10 env files scanned |
| `scripts/ci/check-live-db-gate.sh` | rc=0 — no test reads `DATABASE_URL` |
| `scripts/ci/check-migration-versions.sh` | rc=0 — **763** migrations, all versions unique |
| `scripts/ci/check-sql-param-order.py supabase/migrations` | rc=0 |
| migration guard, replicated: duplicate versions | none |
| migration guard, replicated: changed migrations | exactly `20272400000000_template_text_overlay_rules.sql` |
| migration guard, replicated: destructive-DDL scan (with its `sed -E 's/--.*$//'` comment strip) | FAIL=0 |

**The build gate does not survive a symlinked `node_modules`.** First `npm run build` in this worktree:
**rc=1**, `Filesystem root used for resolution: …/.worktrees/contest-template-overlays/frontend-web`,
"node_modules/next was removed, renamed, or has a broken symlink". Root cause is the worktree convention,
not the diff: `frontend-web/node_modules` here is a symlink into `../../frontend-web/node_modules`, so
`next`'s real path sits **outside** the workspace root and Turbopack refuses to compile outside it ("To
ensure a hermetic build … files outside of the workspace root are not compiled"). `tsc --noEmit`,
`eslint` and `vitest` all resolve happily through that symlink, which is why every other gate was green
while the build was red, and why the failure reads like a code error. Fix: `cp -al` the main checkout's
tree into the worktree (hardlinks, 2:43, 436 entries on both sides, `next/package.json` link count 2
proving the inodes are shared and the data is not duplicated; the two lock files are byte-identical,
sha256 `91b4f92a…`, so the tree is the one `npm ci` would install). Build then returned **rc=0**. The copy
stays: it makes this worktree able to run the slowest lane in CI. Recorded because B3 touches the same
lane and any future `next build` here will otherwise fail the same way.

**Steps 2–4** are the spec edits in this commit: §2 now says the table *is* read by the two admin GETs
(measured at `e164c6c71`, with the file:line pins) and rendered by nothing, §3 gains defect 4 for the
`fill="${overlay.color}"` interpolation with its three defences, D6 carries the ink and `fc-match`
measurements that replaced its prediction and the reason `@resvg/resvg-wasm` was rejected, D10 names the
files that actually shipped, §6 states which directories no CI lane runs and records the base-reproduced
red in `contest-admin-schedule-route.spec.ts` (control run in a detached worktree at `9485a1f62`, same two
assertions, verbatim), §7 answers each boundary with the command that proves it, and §9 marks clause (b)
and (c) as code-proven but not environment-proven — the image rebuild is the owner's, not ours.

**Step 5** is the push and the PR against `feat/contest-template-canvas`. It opened as
**[#1199](https://github.com/paymax2022/spotlight-latest1/pull/1199)**, not the `#1191` this plan
predicted: `gh pr list --state all` shows #1191 and #1192 were taken by two unrelated arcs that have since
merged to `main`. Head `79e72c630d560ea065018fcc0fef6954ff22113b`, base
`9485a1f6286f8d08aa7b6d73ff9cc5db1c1e12a7`, 14 commits, `git diff --shortstat` **57 files changed, 8225
insertions(+), 106 deletions(-)**.

Two facts that change what the next rebase costs, both measured after the PR opened rather than assumed.
First, **`fix/contest-template-supabase-origin` has landed**: `origin/main` is `69ab57baf` and the PR list
reports #1188 `MERGED` — as a squash, so `git merge-base --is-ancestor 1323e7416 origin/main` exits **1**.
Ancestry cannot prove the landing; the file can. `git show origin/main:frontend-web/src/lib/config/index.ts`
now declares `TEMPLATE_STORAGE_BUCKETS` (`:122`), `PUBLIC_OBJECT_PATH_PREFIX` (`:125`),
`isConfiguredSupabaseOrigin` (`:128`) and `isPublicTemplateObject` (`:139`) — the same names the other
session said it had taken from this chain, at the same line offsets ±23. Second, and the reason that
matters less than it sounds: **B2 itself never touched that file.** `git log 9485a1f62..HEAD --
frontend-web/src/lib/config/index.ts` prints nothing, and `git diff --stat 9485a1f62..HEAD -- <file>` is
empty, because the symbols entered the chain at P3/B1, below this PR's base. The owner's rebase recipe
("keep main's `config/index.ts` whole, drop your Task 1's hunk") therefore has no hunk of mine to drop at
this layer; the conflict lives one PR down the stack, between `feat/contest-template-studio` and main,
and diffing the two versions shows only declaration order and doc-comment prose — same names, same values.

**Step 6** holds: nothing merged, nothing deployed, `20272400000000` applied to no environment.
