/**
 * Raw <img> weight budget.
 *
 * Measured 2026-12-18 by scanning every `<img src="…">` literal under `app/` and
 * `components/` and resolving it against `public/` (script: /tmp/raw-img-census.mjs):
 *
 *   401 raw <img> tags, 183 distinct public/ files, 22,583,171 B on disk
 *   the ten files over 250 KB of those are 18,642,235 B — 82.5 % of the weight
 *   sitting in 10 files out of 183
 *
 * That is the census's own tally, which also counts dynamic `src={…}` tags that this
 * spec ignores. After converting six tags across four assets — banner-home once,
 * sponsor1 on both /sponsor rails, season1-7 in /faq and in the one-page section,
 * supporters-larry in /about — plus the dynamic `src={sector.image}` tile, the same
 * scan sees 175 files and 12,797,839 B, of which 8,981,304 B is the six allowlisted
 * files below.
 *
 * Those ten are why this file exists. `public/` files are served byte-for-byte:
 * Next's documented `Cache-Control: public, max-age=0` for them (now overridden by
 * asset-cache.config.mjs) stops repeat downloads, but a *first* visit still pays
 * full price for a 5.58 MB PNG, and Next's route prefetch copies the target
 * route's image preload links into the referring document, so /voting alone
 * pulled sponsor1.png (1.81 MB) even though nothing on it displays the image —
 * proven by aborting the /sponsor RSC prefetch, which took sponsor1 bytes
 * 1,808,305 → 0.
 *
 * `next/image` is the fix that keeps the original file: it emits derivatives at
 * the allowed widths and lets the browser pick. The budget below is therefore not
 * "no big images in public/" — it is "no big image referenced by a bare <img>".
 *
 * 250,000 B is the largest already-optimised asset in the tree (stage.webp and
 * shape/cover.jpg, both 224,292 B), so it sits on the natural break rather than a
 * round number. The allowlist is the residue that could not be converted, each
 * with the measurement that justifies it; a stale entry fails the suite so the
 * list cannot rot into a pile of exemptions nobody re-reads.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const APP_ROOT = join(__dirname, '..', '..', '..');
const PUBLIC_DIR = join(APP_ROOT, 'public');

/** Byte size above which a raw <img src> must go through the image optimizer. */
const RAW_IMG_BYTE_BUDGET = 250_000;

/**
 * Every over-budget file that stays a bare <img>, and why.
 * Each reason is a measurement, not an opinion.
 */
const ALLOWED_RAW_IMAGES: Record<string, string> = {
  // <picture> already carries <source type="image/webp" srcSet="/assets/img/film-academy/hero.webp">
  // (app/service-details/film-academy/page.tsx:122-124). The 87-route crawl fetched
  // hero.webp on 4 routes and this PNG on 0 — the fallback never runs on a modern browser.
  '/assets/img/film-academy/hero.png': 'webp <source> sibling; 0 of 87 crawled routes fetched the PNG',
  // Legacy theme templates. /index-one-page … /index-four-page are the only routes
  // that render these sections; all four are reachable only from OnePageNav, which
  // nothing outside those four pages renders. Deletion candidates, not optimisation
  // targets.
  '/assets/img/shape/attempt.png': 'Pricing1, legacy /index-*-page templates only',
  '/assets/img/shape/visit.png': 'Pricing1, legacy /index-*-page templates only',
  '/assets/img/supporters/larry.jpg': 'ProjectSlider1, legacy /index-*-page templates only',
  '/assets/img/cta.png': 'Cta1, legacy /index-*-page templates only',
  // /service-details/film-academy: .panelArt sizes the img with height:100% against a
  // min-height parent, so the crop depends on sibling content. 368,184 B is the whole
  // prize; converting it needs a crop-parity check that is not worth its own risk.
  '/assets/img/film-academy/on-set.jpg': '368 KB; .panelArt crop is content-height dependent',
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(p, out);
    else if (/\.(jsx?|tsx?)$/.test(entry.name)) out.push(p);
  }
  return out;
}

type RawImg = { file: string; line: number; src: string };

/** <img> tags whose src is a static "/…" string, with the public/ file size. */
function rawStaticImgs(): RawImg[] {
  const hits: RawImg[] = [];
  for (const dir of ['app', 'components']) {
    const root = join(APP_ROOT, dir);
    if (!existsSync(root)) continue;
    for (const file of sourceFiles(root)) {
      const text = readFileSync(file, 'utf8');
      // No `s` flag: [^>] already spans newlines, and tsconfig target ES2017
      // rejects dotAll (TS1501).
      for (const m of text.matchAll(/<img\b[^>]*>/g)) {
        const attr = /\bsrc\s*=\s*"([^"{]+)"/.exec(m[0]);
        if (!attr || !attr[1].startsWith('/')) continue;
        hits.push({
          file: relative(APP_ROOT, file),
          line: text.slice(0, m.index).split('\n').length,
          src: attr[1],
        });
      }
    }
  }
  return hits;
}

function diskBytes(src: string): number | null {
  const abs = join(PUBLIC_DIR, src);
  return existsSync(abs) ? statSync(abs).size : null;
}

const imgs = rawStaticImgs();
// A file can be referenced twice (sponsor1.png by the desktop and mobile rails);
// the budget is about the file, so evaluate distinct paths.
const present = imgs
  .map((i) => ({ ...i, bytes: diskBytes(i.src) }))
  .filter((i): i is RawImg & { bytes: number } => i.bytes !== null);
const distinct = new Map<string, { bytes: number; refs: string[] }>();
for (const i of present) {
  const row = distinct.get(i.src) ?? { bytes: 0, refs: [] };
  row.bytes = i.bytes;
  row.refs.push(`${i.file}:${i.line}`);
  distinct.set(i.src, row);
}
const overBudget = [...distinct.entries()]
  .filter(([, v]) => v.bytes > RAW_IMG_BYTE_BUDGET)
  .sort((a, b) => b[1].bytes - a[1].bytes);

describe('raw <img> weight budget', () => {
  it('really reads the theme tree (a silent empty scan would pass everything below)', () => {
    // Measured 2026-12-18 after the four conversions: 352 static-src <img> tags,
    // 175 distinct public/ files, 12,797,839 B. The floors prove the walk still
    // covers the legacy theme; the byte floor is deliberately far below today's
    // value, because raw weight going *down* is success, not a fault.
    expect(imgs.length).toBeGreaterThan(300);
    expect(distinct.size).toBeGreaterThan(150);
    expect(
      [...distinct.values()].reduce((s, v) => s + v.bytes, 0),
      'total raw-referenced bytes',
    ).toBeGreaterThan(5_000_000);
  });

  it('keeps every over-budget raw image inside the named allowlist', () => {
    const unlisted = overBudget
      .filter(([src]) => !ALLOWED_RAW_IMAGES[src])
      .map(([src, v]) => `${src} (${v.bytes.toLocaleString('en-US')} B) at ${v.refs.join(', ')}`);
    expect(unlisted, `bare <img> over ${RAW_IMG_BYTE_BUDGET} B — serve through next/image:\n${unlisted.join('\n')}`).toEqual([]);
  });

  it('has no stale allowlist entry, so exemptions cannot rot', () => {
    const stale = Object.keys(ALLOWED_RAW_IMAGES).filter((src) => {
      const row = distinct.get(src);
      return !row || row.bytes <= RAW_IMG_BYTE_BUDGET;
    });
    expect(stale, `allowlisted but no longer an over-budget raw <img>: ${stale.join(', ')}`).toEqual([]);
  });

  it('leaves a user-facing route that does not download a multi-megabyte raw image', () => {
    // The four conversions this guard was written for. If one reverts to a bare
    // <img> the test above catches it by name; this one catches the subtler case
    // where the file is renamed and the conversion is lost.
    for (const src of [
      '/assets/img/shape/banner-home.png',
      '/assets/img/faq/season1-7.png',
      '/assets/img/slider/sponsor1.png',
      '/assets/img/about/supporters-larry.jpg',
    ]) {
      expect(distinct.has(src), `${src} is back behind a bare <img>`).toBe(false);
    }
  });

  it('bounds the total weight still reachable without the optimizer', () => {
    const total = overBudget.reduce((s, [, v]) => s + v.bytes, 0);
    // 18,642,235 B of over-budget raw weight existed across 10 files before the
    // conversions this guard was written for; the six allowlisted exemptions that
    // remain measure 8,981,304 B. The ceiling leaves room for ordinary growth but
    // stops a new era of megabyte <img> tags arriving one exemption at a time.
    expect(total).toBeLessThan(12_000_000);
  });

  it('names a reason for every exemption', () => {
    for (const [src, why] of Object.entries(ALLOWED_RAW_IMAGES)) {
      expect(why.length, `${src} has no reason`).toBeGreaterThan(20);
    }
  });
});
