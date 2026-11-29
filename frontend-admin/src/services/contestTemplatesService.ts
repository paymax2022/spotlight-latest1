/**
 * Contest templates admin data — PATH A (frontend-web via /api/web-proxy), same
 * shape/conventions as votePackagesService.ts.
 *
 * WHY THIS EXISTS
 * The image-compositing pipeline (template + contestant cutout -> final image)
 * exists and is tested server-side, but there was no admin UI to configure a
 * template against, so the pipeline was never actually reachable. This is the
 * client for /api/admin/voting/contest-templates, gated on `votes:manage`.
 */
import { webProxyBase } from '@/config/env';
import type { OverlayFieldType, OverlayFontWeight } from '@/lib/template-layout/vendor/overlay-core';

export type TemplateSlotType = 'contestant' | 'runner_up' | 'badge' | 'logo' | 'custom';
export type TemplateCropMode = 'cover' | 'contain' | 'fill' | 'none';
export type TemplateStatus = 'draft' | 'active' | 'archived';

export type TemplateSlot = {
  id: string;
  slotName: string;
  slotType: TemplateSlotType;
  slotOrder: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  scale: number;
  cropMode: TemplateCropMode;
  borderRadius: number;
  opacity: number;
  /**
   * Grid snapping (20260405700000:126-127). Both must be modelled even though
   * the panel has no UI for them yet: `PUT …/slots` replaces rows, so a save
   * from a client that does not state them reverts a slot another client
   * configured back to the column defaults (`false` / `10`). The route accepts
   * and stores both; `mapSlotRow` returns both; this console keeps both.
   */
  snapToGrid: boolean;
  gridSize: number;
  /**
   * Slot art (P2 migration 20272200000000). `null` means "this slot has no
   * image", which is a different fact from "nobody said" — and the difference is
   * load-bearing, because `PUT …/slots` is a replace and the web route refuses a
   * body that leaves the question unanswered (400 `slot_art_would_be_dropped`).
   */
  imageUrl: string | null;
  anchor: TemplateSlotAnchor;
  bleed: boolean;
  faceProtect: boolean;
};

/** `SLOT_ANCHORS` in frontend-web/src/server/template-studio/authoring.ts. */
export type TemplateSlotAnchor = 'auto' | 'top' | 'centre' | 'bottom';

/** Input shape for PUT .../slots — same fields as TemplateSlot minus the server-assigned id. */
export type TemplateSlotInput = Omit<TemplateSlot, 'id'>;

/**
 * One row of `template_text_overlays`, as the web GET returns it (`_shared.ts`'s
 * `mapOverlayRow`) and as `PUT …/overlays` accepts it — camelCase both ways, so nothing is
 * translated at the boundary except the four columns this client does not own.
 *
 * The two union types come from the vendored copy of `rendering/overlay-core.ts` — the same
 * file that carries the DDL's own limits, pinned byte-identical by
 * `tests/admin/contests/template-layout-sync.test.ts`. That is the whole reason to vendor it:
 * a console that offered a `fieldType` the server's validator does not know would produce a
 * text layer visible in this list and invisible in the portrait, because the renderer's
 * `resolveOverlayText` treats anything unrecognised as `custom`. One enum, one place.
 */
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

/** Input shape for PUT .../overlays — same fields as `TemplateTextOverlay` minus the server-assigned id. */
export type TemplateTextOverlayInput = Omit<TemplateTextOverlay, 'id'>;

export type ContestTemplate = {
  id: string;
  name: string;
  connectContestId: string;
  templateUrl: string;
  thumbnailUrl: string | null;
  width: number;
  height: number;
  aspectRatio: string | null;
  status: TemplateStatus;
  version: number;
  createdAt: string | null;
  slots: TemplateSlot[];
  /** Studio columns (P3 migration 20272300000000), writable on a `draft` row only (D6). */
  photoMode: string;
  blendPreset: string;
  blendSettings: Record<string, unknown>;
  /** Also the console's "why is this read-only?" clue: a published row has one. */
  publishedAt: string | null;
  /**
   * The caption layers, modelled rather than parked as `unknown[]`.
   *
   * The field used to carry a comment saying it was "kept so the raw payload round-trips
   * instead of being silently dropped". Nothing round-tripped: no console code read it, and
   * the call that would have to — `replaceTemplateOverlays` — cannot take rows whose
   * `fontSize` might be a string, because `validateOverlays` refuses a non-number with
   * `overlay_not_a_number` and the route then *replaces* every layer with a refusal. So the
   * type arrived with its consumer, and `toOverlay` drops the four columns the server owns.
   */
  textOverlays: TemplateTextOverlay[];
};

/** One entry of `GET …/versions` — the RPC's chain, newest version first. */
export type TemplateVersion = {
  id: string;
  name: string;
  version: number;
  status: TemplateStatus;
  publishedAt: string | null;
  createdAt: string | null;
};

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const base = extra ?? {};
  if (typeof window === 'undefined') return base;
  return base;
}

async function readJsonOrThrow(res: Response, label: string): Promise<Record<string, unknown>> {
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((payload as { error?: string })?.error || `${label} failed: ${res.status}`);
  }
  return payload as Record<string, unknown>;
}

function toSlot(row: Record<string, unknown>): TemplateSlot {
  return {
    id: String(row.id ?? ''),
    slotName: String(row.slotName ?? ''),
    slotType: (row.slotType as TemplateSlotType) ?? 'custom',
    slotOrder: Number(row.slotOrder ?? 0),
    x: Number(row.x ?? 0),
    y: Number(row.y ?? 0),
    width: Number(row.width ?? 0),
    height: Number(row.height ?? 0),
    rotation: Number(row.rotation ?? 0),
    zIndex: Number(row.zIndex ?? 0),
    scale: Number(row.scale ?? 1),
    cropMode: (row.cropMode as TemplateCropMode) ?? 'cover',
    borderRadius: Number(row.borderRadius ?? 0),
    opacity: Number(row.opacity ?? 1),
    snapToGrid: row.snapToGrid === true,
    gridSize: Number(row.gridSize ?? 10),
    // The four art fields, stated even when the row has none. `imageUrl` is the
    // one that must never come back `undefined`: a draft that round-trips through
    // `replaceTemplateSlots` would otherwise look like an art-unaware client and
    // get refused, or — if this file invented a default — read as "clear it".
    imageUrl: typeof row.imageUrl === 'string' && row.imageUrl.trim() !== '' ? row.imageUrl : null,
    anchor: (row.anchor as TemplateSlotAnchor) ?? 'auto',
    bleed: row.bleed === true,
    faceProtect: row.faceProtect !== false,
  };
}

/**
 * One stored overlay, in the shape this console edits.
 *
 * Two of the fallbacks are the renderer's rules restated, not inventions: `custom` is what
 * `resolveOverlayText`'s default branch draws for any `field_type` it does not recognise, and
 * `bold` is the `font_weight` column default in `20260405700000_contest_image_templates.sql`.
 * A row that arrives without one of them therefore looks here exactly as it will look in the
 * portrait. `color` has no default on purpose — an empty string fails the editor's own hex
 * guard and the server's `overlay_color_invalid` rather than letting the console quietly
 * substitute a colour nobody chose.
 */
function toOverlay(row: Record<string, unknown>): TemplateTextOverlay {
  return {
    id: String(row.id ?? ''),
    label: String(row.label ?? ''),
    fieldType: (row.fieldType as OverlayFieldType) ?? 'custom',
    content: String(row.content ?? ''),
    x: Number(row.x ?? 0),
    y: Number(row.y ?? 0),
    fontSize: Number(row.fontSize ?? 0),
    fontWeight: (row.fontWeight as OverlayFontWeight) ?? 'bold',
    color: String(row.color ?? ''),
    zIndex: Number(row.zIndex ?? 0),
  };
}

function toTemplate(row: Record<string, unknown>): ContestTemplate {
  return {
    id: String(row.id ?? ''),
    name: String(row.name ?? ''),
    connectContestId: String(row.connectContestId ?? ''),
    templateUrl: String(row.templateUrl ?? ''),
    thumbnailUrl: (row.thumbnailUrl as string | null) ?? null,
    width: Number(row.width ?? 0),
    height: Number(row.height ?? 0),
    aspectRatio: (row.aspectRatio as string | null) ?? null,
    status: (row.status as TemplateStatus) ?? 'draft',
    version: Number(row.version ?? 1),
    createdAt: (row.createdAt as string | null) ?? null,
    photoMode: String(row.photoMode ?? 'auto'),
    blendPreset: String(row.blendPreset ?? 'natural'),
    blendSettings: (row.blendSettings && typeof row.blendSettings === 'object'
      ? row.blendSettings
      : {}) as Record<string, unknown>,
    publishedAt: (row.publishedAt as string | null) ?? null,
    slots: ((row.slots ?? []) as Array<Record<string, unknown>>).map(toSlot),
    textOverlays: ((row.textOverlays ?? []) as Array<Record<string, unknown>>).map(toOverlay),
  };
}

const BASE = '/api/admin/voting/contest-templates';

/**
 * What the upload form accepts, so a file that cannot work is refused at pick
 * time instead of after a 50 MB round trip.
 *
 * These mirror the two authorities on the web side, and
 * tests/admin/contest-template-upload-gate.spec.ts fails if they drift:
 *   · the bucket's `allowed_mime_types` / `file_size_limit`
 *     (supabase/migrations/20260405700000_contest_image_templates.sql), and
 *   · frontend-web/app/api/admin/voting/contest-templates/route.ts, which answers
 *     400/413 for anything outside them.
 *
 * `image/jpg` is listed because the bucket lists it. Storage matches on the
 * declared Content-Type, and browsers send `image/jpeg` for a .jpg — the extra
 * entry costs nothing and covers a hand-built form.
 */
export const TEMPLATE_IMAGE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/svg+xml',
] as const;

export const TEMPLATE_IMAGE_ACCEPT = TEMPLATE_IMAGE_TYPES.join(',');

/** Equals the bucket's `file_size_limit` (52 428 800 bytes). */
export const TEMPLATE_MAX_MB = 50;
export const TEMPLATE_MAX_BYTES = TEMPLATE_MAX_MB * 1024 * 1024;

/** Human-readable format list, for the hint under the file input. */
export const TEMPLATE_FORMATS_LABEL = 'PNG, JPEG, WebP or SVG';

/**
 * Returns the reason this file cannot become a template, or null when it can.
 *
 * Deliberately the same complaints the server makes, in the same words: an admin
 * who reads "must be PNG, JPEG, WebP or SVG" in the console banner and then
 * uploads a WebP should not get a different sentence from the API.
 */
export function checkTemplateImage(file: File | null | undefined): string | null {
  if (!file) return null;
  if (!TEMPLATE_IMAGE_TYPES.includes(file.type as (typeof TEMPLATE_IMAGE_TYPES)[number])) {
    return `Unsupported file type: ${file.type || 'unknown'}. Template images must be ${TEMPLATE_FORMATS_LABEL}.`;
  }
  if (file.size > TEMPLATE_MAX_BYTES) {
    return `Image is larger than the ${TEMPLATE_MAX_MB}MB limit for template images.`;
  }
  return null;
}

export async function listContestTemplates(connectContestId?: string): Promise<ContestTemplate[]> {
  const qs = connectContestId ? `?connectContestId=${encodeURIComponent(connectContestId)}` : '';
  const res = await fetch(`${webProxyBase()}${BASE}${qs}`, {
    cache: 'no-store',
    headers: authHeaders(),
  });
  const json = await readJsonOrThrow(res, 'Loading contest templates');
  const rows = (json.templates ?? []) as Array<Record<string, unknown>>;
  return rows.map(toTemplate);
}

export async function createContestTemplate(formData: FormData): Promise<ContestTemplate> {
  const res = await fetch(`${webProxyBase()}${BASE}`, {
    method: 'POST',
    // No Content-Type here — the browser sets the multipart boundary itself.
    headers: authHeaders(),
    body: formData,
  });
  const json = await readJsonOrThrow(res, 'Uploading template');
  return toTemplate((json.template ?? json) as Record<string, unknown>);
}

export async function getContestTemplate(id: string): Promise<ContestTemplate> {
  const res = await fetch(`${webProxyBase()}${BASE}/${encodeURIComponent(id)}`, {
    cache: 'no-store',
    headers: authHeaders(),
  });
  const json = await readJsonOrThrow(res, 'Loading template');
  return toTemplate((json.template ?? json) as Record<string, unknown>);
}

export type ContestTemplatePatch = Partial<{
  name: string;
  status: TemplateStatus;
  width: number;
  height: number;
  aspectRatio: string;
  // The three studio fields. On a non-draft row the route answers 409
  // `template_is_published` with the sentence that says why (D6).
  photoMode: string;
  blendPreset: string;
  blendSettings: Record<string, unknown>;
}>;

/**
 * PATCH the three studio fields plus name/geometry (`ContestTemplatePatch`).
 *
 * Returns the saved template **and** the route's `clamped` report: the route
 * clamps out-of-range knob values to the renderer's own bounds before storing
 * and lists what it adjusted (`[templateId]/route.ts` answers `clamped` at the
 * top level). Dropping it would leave the admin's stored value quietly
 * different from the one they typed, with nothing on screen saying so.
 */
export async function updateContestTemplate(
  id: string,
  patch: ContestTemplatePatch,
): Promise<{ template: ContestTemplate; clamped: string[] }> {
  const res = await fetch(`${webProxyBase()}${BASE}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(patch),
  });
  const json = await readJsonOrThrow(res, 'Updating template');
  return {
    template: toTemplate((json.template ?? json) as Record<string, unknown>),
    clamped: Array.isArray(json.clamped) ? (json.clamped as string[]) : [],
  };
}

/** Fails with 409 if the template is `active` — must be archived first. */
export async function deleteContestTemplate(id: string): Promise<void> {
  const res = await fetch(`${webProxyBase()}${BASE}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
  await readJsonOrThrow(res, 'Deleting template');
}

/**
 * The one place this console decides what a slot body looks like.
 *
 * Two rules live here, and both exist because `PUT …/slots` deletes every row
 * before inserting these:
 *
 * - A slot must **state** `imageUrl`. `null` (clear it) and "the caller never
 *   said" are different requests, and only the first one is this client's to
 *   make. The web route enforces the same distinction with 400
 *   `slot_art_would_be_dropped`; raising here instead means the admin learns
 *   which slot was the problem before a request that cannot succeed is sent.
 * - The client-only `id`/`_key` a draft carries never goes on the wire.
 */
function toWireSlot(slot: TemplateSlotInput, index: number): Record<string, unknown> {
  if (!('imageUrl' in slot) || slot.imageUrl === undefined) {
    throw new Error(
      `Slot ${index + 1}${slot.slotName ? ` ("${slot.slotName}")` : ''} does not state an imageUrl. ` +
        'Saving slots replaces every row, so a slot that says nothing about its art would either be ' +
        'refused by the server or clear an image nobody asked to remove. Load the template in the ' +
        'studio, or set the art to null to remove it on purpose.',
    );
  }
  const { id: _id, _key: _k, ...rest } = slot as Record<string, unknown>;
  return {
    ...rest,
    slotName: String(rest.slotName ?? '').trim(),
    imageUrl: slot.imageUrl,
    anchor: slot.anchor ?? 'auto',
    bleed: slot.bleed === true,
    faceProtect: slot.faceProtect !== false,
  };
}

/**
 * One overlay as the PUT body sends it: the nine fields `validateOverlays` requires, listed
 * literally rather than spread, so a draft that still carries a canvas-only field cannot leak
 * into a replace-all request.
 *
 * `id` is not sent. The route deletes every row and re-inserts the payload, so the id read a
 * minute ago names a row that will not exist when the request lands; `templateId` and the two
 * timestamps are the server's columns and `mapOverlayRow` owns them, not this client.
 *
 * There is no client-side `ownsArt`-style guard here, and that asymmetry with `toWireSlot` is
 * deliberate: the slot route had years of geometry-only clients to protect, so the console
 * raises first. `validateOverlays` makes all nine fields required in the payload — "a field
 * the payload omits is not kept from the row that was there — it is lost" — so a console that
 * forgot one is refused with `overlay_field_missing`, in a sentence that names the field.
 */
function toWireOverlay(overlay: TemplateTextOverlayInput): Record<string, unknown> {
  return {
    label: String(overlay.label ?? '').trim(),
    fieldType: (overlay.fieldType as OverlayFieldType) ?? 'custom',
    content: String(overlay.content ?? ''),
    x: Number(overlay.x ?? 0),
    y: Number(overlay.y ?? 0),
    fontSize: Number(overlay.fontSize ?? 0),
    fontWeight: (overlay.fontWeight as OverlayFontWeight) ?? 'bold',
    // Lower-cased because that is what the server stores: `validateOverlays` normalises
    // `color.toLowerCase()` before the insert. A console that sent `#FFD166` would read back
    // `#ffd166` and look dirty to its own editor forever after, which is Task 12's
    // "carry the draft while it differs from stored" check failing on a no-op.
    color: String(overlay.color ?? '').toLowerCase(),
    zIndex: Number(overlay.zIndex ?? 0),
  };
}

/**
 * The unsaved canvas layout, encoded for the preview route's `slotsJson` part
 * (Task 11 / D1).
 *
 * It maps through `toWireSlot` — the same function `replaceTemplateSlots` uses a
 * line above — because the promise the studio makes is that a preview can never
 * show geometry Save would refuse. A second, hand-written literal list here would
 * silently break that promise the first time the wire mapper grew a rule, which is
 * exactly how the shipped numeric editor came to 400 on art-bearing templates.
 *
 * Returns `null` rather than throwing when a slot omits `imageUrl`. On the save
 * path that omission raises, and it should: the body would clear somebody's
 * ribbon. Here the caller is a pointer-up handler, and "there is no draft to send,
 * keep the last backdrop" is the answer that leaves the admin's work intact.
 */
export function slotsJsonForPreview(slots: TemplateSlotInput[]): string | null {
  try {
    return JSON.stringify(slots.map(toWireSlot));
  } catch {
    return null;
  }
}

/**
 * The unsaved captions, encoded for the preview route's `overlaysJson` part (Task 8).
 *
 * Three states, and the caller's nullability is the third one:
 *   · `undefined` / `null` — say nothing. The route reads `template_text_overlays` and renders
 *     the stored rows, which is what the panel wants before the operator has touched a layer.
 *   · `[]` — render none. The operator deleted every layer, and a backdrop that still shows
 *     the old caption is the lie this whole surface exists to prevent.
 *   · an array — those rows instead of the stored ones.
 *
 * Which is why the parameter is `| null | undefined` instead of an optional array that an
 * `if (!overlays.length) return undefined` would collapse into one case. Like
 * `slotsJsonForPreview` it maps through the save payload's own `toWireOverlay`, so a preview
 * can never show text that Save would refuse.
 */
export function overlaysJsonForPreview(
  overlays: readonly TemplateTextOverlayInput[] | null | undefined,
): string | undefined {
  if (overlays === null || overlays === undefined) return undefined;
  return JSON.stringify(overlays.map(toWireOverlay));
}

/** Replaces the full slot list for a template in one call. */
export async function replaceTemplateSlots(id: string, slots: TemplateSlotInput[]): Promise<TemplateSlot[]> {
  const res = await fetch(`${webProxyBase()}${BASE}/${encodeURIComponent(id)}/slots`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ slots: slots.map(toWireSlot) }),
  });
  const json = await readJsonOrThrow(res, 'Saving slots');
  const rows = (json.slots ?? []) as Array<Record<string, unknown>>;
  return rows.map(toSlot);
}

/**
 * Replaces the full caption list for a template in one call.
 *
 * Structurally `replaceTemplateSlots`'s twin, and the same two things make it worth a test
 * file rather than a type: the body is a *replace* (an omitted row is a deleted caption), and
 * the refusal sentences are the operator's only explanation — `template_is_published` carries
 * the duplicate-instead instruction, and `overlay_color_invalid` carries the reason the value
 * cannot be interpolated into the SVG the compositor rasterises. Both come back verbatim
 * through `readJsonOrThrow`, so nothing here may paraphrase them.
 */
export async function replaceTemplateOverlays(
  id: string,
  overlays: TemplateTextOverlayInput[],
): Promise<TemplateTextOverlay[]> {
  const res = await fetch(`${webProxyBase()}${BASE}/${encodeURIComponent(id)}/overlays`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ overlays: overlays.map(toWireOverlay) }),
  });
  const json = await readJsonOrThrow(res, 'Saving text layers');
  const rows = (json.overlays ?? []) as Array<Record<string, unknown>>;
  return rows.map(toOverlay);
}

/**
 * POST …/duplicate — the only way to edit a published template (D1/D6).
 * The route answers 201 with the new draft row *and* the slots it copied, so the
 * studio can open the copy without a second round trip.
 */
export async function duplicateContestTemplate(
  id: string,
): Promise<{ template: ContestTemplate; slots: TemplateSlot[]; version: number }> {
  const res = await fetch(`${webProxyBase()}${BASE}/${encodeURIComponent(id)}/duplicate`, { method: 'POST', headers: authHeaders() });
  const json = await readJsonOrThrow(res, 'Duplicating template');
  return {
    template: toTemplate((json.template ?? {}) as Record<string, unknown>),
    slots: ((json.slots ?? []) as Array<Record<string, unknown>>).map(toSlot),
    version: Number(json.version ?? 0),
  };
}

/** POST …/publish — single-active is the RPC's job (D2); `archivedIds` is what makes the swap reviewable. */
export async function publishContestTemplate(id: string): Promise<{ template: ContestTemplate; archivedIds: string[] }> {
  const res = await fetch(`${webProxyBase()}${BASE}/${encodeURIComponent(id)}/publish`, { method: 'POST', headers: authHeaders() });
  const json = await readJsonOrThrow(res, 'Publishing template');
  return {
    template: toTemplate((json.template ?? {}) as Record<string, unknown>),
    archivedIds: Array.isArray(json.archivedIds) ? (json.archivedIds as string[]) : [],
  };
}

/** POST …/archive. `changed` is the function's verdict, so a second press says so. */
export async function archiveContestTemplate(id: string): Promise<{ template: ContestTemplate; changed: boolean }> {
  const res = await fetch(`${webProxyBase()}${BASE}/${encodeURIComponent(id)}/archive`, { method: 'POST', headers: authHeaders() });
  const json = await readJsonOrThrow(res, 'Archiving template');
  return {
    template: toTemplate((json.template ?? {}) as Record<string, unknown>),
    changed: json.changed === true,
  };
}

/** GET …/versions — newest first, as the RPC ordered it. An unknown id answers `[]`. */
export async function listContestTemplateVersions(id: string): Promise<TemplateVersion[]> {
  const res = await fetch(`${webProxyBase()}${BASE}/${encodeURIComponent(id)}/versions`, {
    cache: 'no-store',
    headers: authHeaders(),
  });
  const json = await readJsonOrThrow(res, 'Loading template history');
  return ((json.versions ?? []) as Array<Record<string, unknown>>).map((row) => ({
    id: String(row.id ?? ''),
    name: String(row.name ?? ''),
    version: Number(row.version ?? 0),
    status: (row.status as TemplateStatus) ?? 'draft',
    publishedAt: (row.publishedAt as string | null) ?? null,
    createdAt: (row.createdAt as string | null) ?? null,
  }));
}

/**
 * POST …/slot-art — uploads one image into the template's own object prefix and
 * returns its URL. It does **not** attach anything: the caller puts the URL in a
 * slot and saves, which is what keeps the trust rule in `imageUrl` in one place.
 */
export async function uploadSlotArt(id: string, file: File): Promise<string> {
  const form = new FormData();
  form.set('file', file);
  const res = await fetch(`${webProxyBase()}${BASE}/${encodeURIComponent(id)}/slot-art`, {
    method: 'POST',
    // No Content-Type here — the browser sets the multipart boundary itself.
    headers: authHeaders(),
    body: form,
  });
  const json = await readJsonOrThrow(res, 'Uploading slot art');
  const url = String(json.imageUrl ?? '');
  if (!url) throw new Error('The upload answered without an image URL.');
  return url;
}

export type PreviewRequest = {
  /** A cut-out, not a contestant photo: the route refuses an opaque sample (D4). */
  sample: File | Blob;
  photoMode?: string;
  blendPreset?: string;
  blendSettings?: Record<string, unknown>;
  xOffset?: number;
  yOffset?: number;
  scale?: number;
  /**
   * Unsaved layout, as the Save payload's own camelCase array, JSON-encoded. The
   * preview route runs it through the writer's `validateSlots` (the module Task 10
   * moved out of the PUT route), so a preview can never show geometry that Save would
   * refuse. Absent means: render what is stored.
   */
  slotsJson?: string;
  /**
   * Unsaved captions, JSON-encoded — produced by `overlaysJsonForPreview`, never by hand.
   *
   * The route distinguishes three states and this field is how the console states two of
   * them: omitted means preview the stored rows, `'[]'` means preview none, an array means
   * those rows. An `undefined` here is therefore meaningful, not missing data.
   */
  overlaysJson?: string;
};

export type PreviewResult = {
  blob: Blob;
  contentType: string;
  applied: boolean;
  decisions: Record<string, unknown>;
};

/**
 * POST …/preview — renders unsaved edits against the stored frame and writes
 * nothing (D3).
 *
 * The blob, not an object URL, comes back: creating and revoking a URL is the
 * component's business, and a service that leaked one would be a leak nobody
 * could see. Refusals arrive as JSON from a route whose success body is an image,
 * so `readJsonOrThrow` runs on the non-2xx branch and the server's own sentence —
 * "The preview needs a cut-out…", "template_bytes_unreadable: …" — is what the
 * panel shows.
 */
export async function previewContestTemplate(id: string, input: PreviewRequest): Promise<PreviewResult> {
  const form = new FormData();
  form.set('sample', input.sample);
  if (input.photoMode !== undefined) form.set('photoMode', input.photoMode);
  if (input.blendPreset !== undefined) form.set('blendPreset', input.blendPreset);
  if (input.blendSettings !== undefined) form.set('blendSettings', JSON.stringify(input.blendSettings));
  if (input.xOffset !== undefined) form.set('xOffset', String(input.xOffset));
  if (input.yOffset !== undefined) form.set('yOffset', String(input.yOffset));
  if (input.scale !== undefined) form.set('scale', String(input.scale));
  // Sent as text, not as an object: `FormData` would hand the route a `[object Object]`,
  // and the route's refusal for unparseable JSON is the answer the canvas needs.
  if (input.slotsJson !== undefined) form.set('slotsJson', input.slotsJson);
  // Its own part, and independently optional: an operator who dragged a slot and typed a
  // caption has two drafts, and the route needs both to render what the canvas shows.
  if (input.overlaysJson !== undefined) form.set('overlaysJson', input.overlaysJson);

  const res = await fetch(`${webProxyBase()}${BASE}/${encodeURIComponent(id)}/preview`, {
    method: 'POST',
    headers: authHeaders(),
    body: form,
  });
  if (!res.ok) {
    await readJsonOrThrow(res, 'Preview');
  }

  const raw = res.headers.get('x-render-decisions') ?? '';
  let decisions: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(decodeURIComponent(raw)) as unknown;
    if (parsed && typeof parsed === 'object') decisions = parsed as Record<string, unknown>;
  } catch {
    // A malformed decision header is a lost annotation, not a lost preview: the
    // image bytes are the answer, and the `X-Blend-Applied` verdict still stands.
  }

  return {
    blob: await res.blob(),
    contentType: res.headers.get('content-type') ?? 'image/jpeg',
    applied: res.headers.get('x-blend-applied') === 'true',
    decisions,
  };
}

/** What `/api/admin/photo-config-status` publishes about the renderer (Task 12). */
export type StudioConfig = {
  blend: {
    presets: string[];
    bounds: Record<string, [number, number]>;
    modes: string[];
    anchors: string[];
    shadowModes: string[];
  };
  templates: Record<string, unknown>;
  blockers: string[];
};

/**
 * GET /api/admin/photo-config-status — the sliders, selects and enums come from
 * the renderer's own tables rather than a copy in this package, which is the only
 * reason a console slider cannot offer a value the compositor will clamp away.
 */
export async function getStudioConfig(): Promise<StudioConfig> {
  const res = await fetch(`${webProxyBase()}/api/admin/photo-config-status`, { cache: 'no-store', headers: authHeaders() });
  const json = await readJsonOrThrow(res, 'Loading studio configuration');
  const blend = (json.blend ?? {}) as Partial<StudioConfig['blend']>;
  return {
    blend: {
      presets: blend.presets ?? [],
      bounds: blend.bounds ?? {},
      modes: blend.modes ?? [],
      anchors: blend.anchors ?? [],
      shadowModes: blend.shadowModes ?? [],
    },
    templates: (json.templates ?? {}) as Record<string, unknown>,
    blockers: Array.isArray(json.blockers) ? (json.blockers as string[]) : [],
  };
}
