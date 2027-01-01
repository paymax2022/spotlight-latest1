/**
 * Placeholder artwork for events.
 *
 * `EventSummary` — the payload every discovery surface renders — carries no
 * image field at all (`banner_url` exists only on `Event`, and only behind the
 * social migration), so the module has always derived cover art client-side:
 * `eventCoverEmoji`/`eventBannerColor` in `constants/events.constants.ts` pick an
 * emoji and a flat colour from `id` + `category`. That derivation stays; only
 * its output changes, from an emoji on a colour block to one of the nine tiles
 * in the supplied design kit's 3×3 contact sheet (`assets/events/kit-sprite.webp`,
 * 1254×1254 → 418×418 per tile).
 *
 * This file is pure and holds no `require()`: `node --experimental-strip-types`
 * cannot load a binary asset, and the tile maths is the part worth testing. The
 * sprite reference lives in `../components/EventArt.tsx`, which is the only
 * place Metro sees it.
 *
 * PROVENANCE: the nine photographs ship with the design kit and its `licenses/`
 * directory covers the typefaces (OFL-1.1) and icons (ISC) but NOT the images.
 * They are prototype artwork, labelled as such in `assets/events/README.md`, and
 * must be replaced with organiser-supplied or licensed photography before this is
 * customer-facing. `banner_url` already wins whenever an organiser has set one.
 */

export const SPRITE_COLS = 3;
export const SPRITE_ROWS = 3;
export const SPRITE_TILES = SPRITE_COLS * SPRITE_ROWS;

/**
 * Sprite tile index → css-style position, mirroring the kit's
 * `--xx:${n%3*50}%;--yy:${Math.floor(n/3)*50}%` with `background-size:300% 300%`.
 * A percentage position aligns that percentage of the image with the same
 * percentage of the box, so for a 3×3 grid the three stops are 0, 50 and 100 —
 * which is what `spriteOffset` arrives at by the more direct route (a whole-tile
 * shift), because React Native has no background-position.
 */
export interface SpriteFrame {
  /** tile index 0..8 */
  tile: number;
  col: number;
  row: number;
  /** sprite scaled to 3× the box, so it fills the crop exactly */
  width: number;
  height: number;
  /** negative shifts that land the wanted tile inside the clip box */
  left: number;
  top: number;
}

export function spriteFrame(tile: number, size: number): SpriteFrame {
  const index = ((Math.trunc(tile) % SPRITE_TILES) + SPRITE_TILES) % SPRITE_TILES;
  const col = index % SPRITE_COLS;
  const row = Math.floor(index / SPRITE_COLS);
  // `0 - n` rather than `-n` so an unshifted first row/col yields 0, not -0.
  return { tile: index, col, row, width: size * SPRITE_COLS, height: size * SPRITE_ROWS, left: 0 - col * size, top: 0 - row * size };
}

/**
 * Tiles per category, in the order an event id should cycle through them, so a
 * feed of five music events does not repeat one image. Chosen to match the
 * subject of each photograph to the five categories the server actually serves
 * (`music|tech|sports|comedy|faith`) — anything else gets the crowd set.
 */
const TILES_BY_CATEGORY: Record<string, readonly number[]> = {
  music:  [0, 4, 7],   // performer under purple light · vocalist at a chrome mic · DJ at the mixer
  tech:   [8, 3],      // gallery at golden hour · stage with confetti
  sports: [1, 3],      // sunset open-air crowd · main stage
  comedy: [2, 4],      // MC in red · microphone
  faith:  [6, 8],      // gathered crowd · hall at golden hour
};

const FALLBACK_TILES = [1, 6, 3] as const;

/**
 * Stable pseudo-random pick, same hash the emoji/banner colour derivation uses,
 * so an event keeps its artwork across renders and the two systems can never
 * disagree about the same event while both are in use.
 */
function hashId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h;
}

export function artTile(eventId: string, category: string | null | undefined): number {
  const tiles = (category && TILES_BY_CATEGORY[category]) || FALLBACK_TILES;
  return tiles[hashId(eventId || '') % tiles.length];
}

/**
 * What a cover should show. `banner` is a real organiser upload and always wins;
 * `sprite` is prototype placeholder art. A banner that fails to decode is treated
 * as absent by `EventArt`, which drops back to the sprite rather than painting a
 * broken image — the sheet is the only art the app can guarantee.
 */
export type ArtKind = 'banner' | 'sprite';

export function artKind(bannerUrl: string | null | undefined): ArtKind {
  return bannerUrl ? 'banner' : 'sprite';
}
