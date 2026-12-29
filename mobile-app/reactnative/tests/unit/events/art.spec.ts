// The placeholder-art maths behind every events surface. `EventArt` turns these
// numbers into an absolutely-positioned, clipped image, so the geometry contract
// lives here — a wrong tile offset is a photo of the wrong event, not a layout bug.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SPRITE_COLS, SPRITE_ROWS, SPRITE_TILES, spriteFrame, artTile, artKind,
} from '@/features/events/design/art';

const ASSET = join(dirname(fileURLToPath(import.meta.url)), '../../../assets/events/kit-sprite.webp');

test('the sheet is the kit\'s 3×3 grid of nine tiles', () => {
  assert.equal(SPRITE_COLS, 3);
  assert.equal(SPRITE_ROWS, 3);
  assert.equal(SPRITE_TILES, 9);
});

test('the vendored sheet is present and is a real WEBP container', () => {
  assert.ok(existsSync(ASSET), 'assets/events/kit-sprite.webp is missing — EventArt requires it at build time');
  const head = readFileSync(ASSET).subarray(0, 12).toString('latin1');
  assert.equal(head.slice(0, 4), 'RIFF');
  assert.equal(head.slice(8, 12), 'WEBP');
});

test('spriteFrame shifts by whole tiles inside a 3×-scaled sprite', () => {
  // Tile 0 sits at the origin; the middle tile needs one tile of shift each way.
  assert.deepEqual(spriteFrame(0, 100), { tile: 0, col: 0, row: 0, width: 300, height: 300, left: 0, top: 0 });
  assert.deepEqual(spriteFrame(4, 100), { tile: 4, col: 1, row: 1, width: 300, height: 300, left: -100, top: -100 });
  assert.deepEqual(spriteFrame(8, 100), { tile: 8, col: 2, row: 2, width: 300, height: 300, left: -200, top: -200 });
});

test('spriteFrame wraps, so an out-of-range tile can never ask for a blank corner', () => {
  assert.equal(spriteFrame(9, 40).tile, 0);
  assert.equal(spriteFrame(-1, 40).tile, 8);
  assert.equal(spriteFrame(-10, 40).tile, 8);
  assert.equal(spriteFrame(2.7, 40).tile, 2, 'fractional indices truncate rather than NaN out');
});

test('every tile lands inside the sheet', () => {
  for (let n = 0; n < SPRITE_TILES; n++) {
    const f = spriteFrame(n, 120);
    assert.ok(f.col >= 0 && f.col < SPRITE_COLS);
    assert.ok(f.row >= 0 && f.row < SPRITE_ROWS);
    // Shifts are whole tiles and never positive: the image only ever moves up/left
    // into the clip box. (Compared by magnitude so the unshifted 0 is not a -0.)
    assert.ok(f.left <= 0 && f.top <= 0);
    assert.equal(Math.abs(f.left), f.col * 120);
    assert.equal(Math.abs(f.top), f.row * 120);
  }
});

test('artTile is stable — the same event keeps the same artwork', () => {
  const first = artTile('evt-42', 'music');
  for (let i = 0; i < 5; i++) assert.equal(artTile('evt-42', 'music'), first);
});

test('artTile only ever picks a real tile', () => {
  const ids = ['a', 'b', 'evt-1', 'evt-2', '0000', '', '🎉'];
  const categories = ['music', 'tech', 'sports', 'comedy', 'faith', 'unknown', null, undefined];
  for (const id of ids) {
    for (const category of categories) {
      const tile = artTile(id, category);
      assert.ok(Number.isInteger(tile) && tile >= 0 && tile < SPRITE_TILES, `${id}/${category} → ${tile}`);
    }
  }
});

test('artTile stays inside the tiles chosen for its category', () => {
  const allowed: Record<string, number[]> = {
    music: [0, 4, 7], tech: [8, 3], sports: [1, 3], comedy: [2, 4], faith: [6, 8],
  };
  for (const [category, tiles] of Object.entries(allowed)) {
    for (let i = 0; i < 60; i++) {
      assert.ok(tiles.includes(artTile(`${category}-${i}`, category)), `${category} id ${i} fell outside its set`);
    }
  }
});

test('a feed of same-category events does not show one photograph', () => {
  const seen = new Set(Array.from({ length: 40 }, (_, i) => artTile(`evt-${i}`, 'music')));
  assert.ok(seen.size > 1, 'music tiles collapsed to a single image');
});

test('an organiser banner always outranks the placeholder', () => {
  assert.equal(artKind('https://cdn.example/banner.jpg'), 'banner');
  assert.equal(artKind(null), 'sprite');
  assert.equal(artKind(undefined), 'sprite');
  assert.equal(artKind(''), 'sprite', 'an empty string is a missing banner, not a broken url');
});
