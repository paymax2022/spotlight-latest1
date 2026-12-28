/**
 * The remaining megabyte images that a bare `<img>` served raw, pinned at the
 * element level so a future edit cannot quietly drop the optimizer or the box.
 *
 * These files are asserted statically rather than rendered, unlike
 * breadcrumb-banner.spec.ts, because of what they are: `app/faq/page.js` and
 * `components/sections/Faq1.js` hold JSX in a `.js` file, which vitest's oxc
 * transform refuses to parse (the reason Breadcrumb was renamed to `.jsx`), and
 * `app/about/page.tsx` is a `'use client'` page that pulls in the whole Layout.
 * Renaming or importing those was a bigger change than the image work calls
 * for. The rendered contract is proven separately, in the built container:
 * /tmp/img-geom.mjs compares fetched bytes, element rects and parent-box
 * screenshots for these same assets before and after.
 *
 * Sizes and intrinsic boxes are measured, not guessed — /tmp/geom-before.json,
 * captured on the built prune image at viewports 1440 and 390:
 *   season1-7.png        rect 633x427 @1440, 366x247 @390 (94vw), natural 2110x1424
 *   supporters-larry.jpg rect 295x295 @1440, 176x176 @390,           natural 1500x1500
 *   sponsor1.png (card)  rect 238x160 @1440, 340x160 @390,           natural 1060x938
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { imageConfigDefault } from 'next/dist/shared/lib/image-config';
import nextConfig from '../../../next.config.mjs';
import {
  GALLERY_SIZES,
  LIGHTBOX_SIZES,
  MONTAGE_LIGHTBOX_SIZES,
  MONTAGE_SIZES,
  SEASON2_DIMS,
  finalePhotos,
  guestPhotos,
  lookBackPhotos,
  mansionChapters,
  overviewPhotos,
  patronPhotos,
  type SeasonPhoto,
} from '../../../components/season2/content';

const root = path.resolve(__dirname, '../../..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');

/**
 * Every `<Image … />` element in a source file, as its raw attribute text.
 * Non-greedy up to the first `/>`: these sites have no nested elements and no
 * `/>` inside an attribute value, so a balanced-parse is not needed here.
 */
function imageElements(text: string): string[] {
  return [...text.matchAll(/<Image\b([\s\S]*?)\/>/g)].map((m) => m[1]);
}

/**
 * The value of `name="…"`, `name={…}`, or a bare boolean prop — none when absent.
 *
 * The brace form is matched by counting braces rather than with `[^}]*`, because a
 * reel src is a template literal (`{`/assets/img/about/${slide.src}.webp`}`) and a
 * negated-class pattern stops at the `}` that closes the interpolation. That is the
 * exact bug that made the first dynamic-src census report 20 sites instead of 37.
 */
function attrOf(region: string, name: string): string | null {
  const str = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(region);
  if (str) return str[1];
  const open = new RegExp(`\\b${name}\\s*=\\s*\\{`).exec(region);
  if (open) {
    let depth = 0;
    let quote: string | null = null;
    for (let i = open.index + open[0].length - 1; i < region.length; i += 1) {
      const c = region[i];
      if (quote) {
        if (c === '\\') i += 1;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth += 1;
      else if (c === '}') {
        depth -= 1;
        if (depth === 0) return region.slice(open.index + open[0].length, i).trim();
      }
    }
    return null;
  }
  return new RegExp(`\\b${name}(?=[\\s/])`).test(region) ? 'true' : null;
}

/** The single `<Image>` in `text` whose `src` names `asset`, or the test fails. */
function elementFor(rel: string, asset: string): string {
  const found = imageElements(read(rel)).filter((el) => (attrOf(el, 'src') ?? '').includes(asset));
  expect(found, `${rel}: expected exactly one <Image> for ${asset}`).toHaveLength(1);
  return found[0];
}

/**
 * `key: 'value'` / `key: 1080` pairs from one object literal in a data array.
 *
 * `attrOf` reads JSX attributes; a gallery built by `.map()` over a local array declares
 * its per-image src and intrinsic box in that array instead, and the guard has to read
 * both halves to prove the mapping is real rather than assumed.
 */
function objKeys(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of line.matchAll(/\b([A-Za-z][\w]*)\s*:\s*(?:'([^']*)'|"([^"]*)"|(\d+))/g)) {
    out[m[1]] = m[2] ?? m[3] ?? m[4];
  }
  return out;
}

/**
 * The candidate ladder a `sizes` list is snapped to, assembled the way
 * `next/dist/shared/lib/get-img-props.js` does it: `imageSizes` then `deviceSizes`,
 * ascending, with the repo's `deviceSizes` replacing Next's. Read from the shipped
 * config instead of restated here, so this cannot drift from what the server uses.
 */
const RUNGS: number[] = [
  ...(nextConfig.images?.imageSizes ?? imageConfigDefault.imageSizes),
  ...(nextConfig.images?.deviceSizes ?? imageConfigDefault.deviceSizes),
].sort((a, b) => a - b);

/** Next's own nearest-rung rule (`findClosest`), including its `<=` on ties. This is the
 *  rule that picks the `src` fallback — what a client with JS disabled downloads. It is
 *  NOT the rule that picks the download for a JS client; see `chosenRung`. */
function closestRung(target: number): number {
  let result = RUNGS[0];
  let diff = Math.abs(target - result);
  for (const value of RUNGS) {
    const d = Math.abs(target - value);
    if (d <= diff) {
      result = value;
      diff = d;
    } else break;
  }
  return result;
}

/**
 * The rule a browser actually applies to a `width`-descriptor srcset: the smallest
 * candidate that is at least the needed width, falling back to the largest when none is.
 * Next documents it in its own `sizes` section — "when the browser chooses, it does not
 * yet know the size of the image on the page, so it selects an image that is the same
 * size or larger than the viewport" — and it was confirmed against the running server:
 * declaring 2090 px downloads `w=3840` and declaring 890 px downloads `w=1080`, where
 * `closestRung` predicts 2048 and 828. `needed` is the declared band px times the device
 * pixel ratio, which is why the same list costs more on a DPR2 phone than in these DPR1
 * assertions.
 */
function chosenRung(needed: number): number {
  return RUNGS.find((value) => value >= needed) ?? RUNGS[RUNGS.length - 1];
}

/**
 * The declared px values of a `sizes` list, widest breakpoint first. Every band must
 * be a plain `(min-width: Npx) Mpx` pair or a bare `Mpx`: a `calc()`/`vw` band would
 * silently skip this parser, so the shape is asserted rather than assumed.
 */
function declaredPx(sizes: string, label: string): number[] {
  const bands = sizes.split(',').map((b) => b.trim());
  for (const band of bands) {
    expect(band, `${label}: band "${band}" is not a plain px value`).toMatch(
      /^(\(min-width: \d+px\) )?\d+px$/,
    );
  }
  const widths = bands.map((band) => Number((/(\d+)px$/.exec(band) as RegExpExecArray)[1]));
  // A NaN here would make closestRung return the smallest rung, i.e. every snap
  // assertion below would fail as a mystery instead of as a broken parser. (NaN is
  // `expect.any(Number)`, so the finiteness check has to be explicit.)
  for (const w of widths) expect(Number.isFinite(w), `${label}: parsed width ${w}`).toBe(true);
  return widths;
}

const FAQ_PAGE = 'app/faq/page.js';
const FAQ_SECTION = 'components/sections/Faq1.js';
const ABOUT_PAGE = 'app/about/page.tsx';
const SPONSOR_PAGE = 'app/sponsor/page.tsx';
const SME_PAGE = 'app/service-details/sme-pitch-contest/page.tsx';
const SEASON = '/assets/img/faq/season1-7.png';
const LARRY = '/assets/img/about/supporters-larry.jpg';

describe('image optimizer sites', () => {
  it('finds an <Image> element in every file it claims to inspect', () => {
    // Without this the per-asset lookups below could pass on an empty scan.
    for (const rel of [FAQ_PAGE, FAQ_SECTION, ABOUT_PAGE, SPONSOR_PAGE, SME_PAGE]) {
      expect(imageElements(read(rel)), rel).not.toHaveLength(0);
    }
  });

  it('routes the FAQ hero photo through the optimizer at its measured box', () => {
    const el = elementFor(FAQ_PAGE, SEASON);
    // 5,582,529 B raw — the heaviest single image the crawl fetched.
    expect(attrOf(el, 'width')).toBe('2110');
    expect(attrOf(el, 'height')).toBe('1424');
    expect(attrOf(el, 'sizes')).toBe('(min-width: 992px) 633px, 94vw');
    // Below lg the bootstrap column is full width; the section is not the LCP
    // candidate on /faq (the banner above it is), so it stays lazy.
    expect(attrOf(el, 'priority'), 'below-the-fold image must not preload').toBeNull();
  });

  it('routes the same photo in the legacy one-page section through the optimizer', () => {
    const el = elementFor(FAQ_SECTION, SEASON);
    expect(attrOf(el, 'width')).toBe('2110');
    expect(attrOf(el, 'height')).toBe('1424');
    expect(attrOf(el, 'sizes')).toBe('(min-width: 992px) 633px, 94vw');
    expect(attrOf(el, 'priority')).toBeNull();
  });

  it('routes the about-page supporter portrait through the optimizer, still lazy', () => {
    const el = elementFor(ABOUT_PAGE, LARRY);
    // naturalWidth/Height are 1500x1500 in the browser; the JPEG header scan in
    // /tmp/raw-img-census.mjs reads 769x1500 because of an EXIF orientation tag,
    // so the element uses what the browser paints.
    expect(attrOf(el, 'width')).toBe('1500');
    expect(attrOf(el, 'height')).toBe('1500');
    expect(attrOf(el, 'sizes')).toBe('(min-width: 992px) 295px, 176px');
    // The bare <img> it replaces had loading="lazy"; a portrait 2,830 px down the
    // page must not turn into a preloaded request.
    expect(attrOf(el, 'priority')).toBeNull();
    expect(attrOf(el, 'loading')).toBe('lazy');
  });

  it('routes the sponsor sector-card tile through fill at the measured card width', () => {
    // This src is `{sector.image}`, so raw-image-weight.spec.ts (literal src only)
    // cannot see that sponsor1.png, 1,808,305 B, is the 1.8 MB entry among the
    // fourteen ~9 KB tiles this map renders.
    const el = elementFor(SPONSOR_PAGE, 'sector.image');
    expect(attrOf(el, 'fill'), 'a variable src has no intrinsic box to declare').toBe('true');
    expect(attrOf(el, 'sizes')).toBe('(min-width: 1280px) 238px, 340px');
    expect(attrOf(el, 'className')).toContain('object-cover');
    expect(attrOf(el, 'priority')).toBeNull();
  });

  it('leaves no bare <img> pointing at a converted asset', () => {
    for (const [rel, asset] of [
      [FAQ_PAGE, SEASON],
      [FAQ_SECTION, SEASON],
      [ABOUT_PAGE, LARRY],
    ] as const) {
      expect(read(rel), `${rel} still renders ${asset} raw`).not.toMatch(
        new RegExp(`<img[^>]*src="${asset.replace(/[/.]/g, (c) => `\\${c}`)}"`),
      );
    }
    expect(read(SPONSOR_PAGE)).not.toMatch(/<img[^>]*src=\{sector\.image\}/);
    expect(read(ABOUT_PAGE)).not.toMatch(/<img[^>]*src=\{`\/assets\/img\/about\//);
    expect(read(SME_PAGE)).not.toMatch(/<img[^>]*src=\{banner\.src\}/);
  });

  // --- The two carousels that a literal-src scan cannot see -------------------
  //
  // /tmp/dyn-img-census.mjs (v2) finds 37 `<img src={expression}>` sites; the crawl
  // proves which of them are real weight. Both reels below paint a ~1210 x 605 box on
  // desktop from a 1774 x 887 source and fetch it whole:
  //   /about                       campaign-1/2/3.webp  874,980 B raw
  //   /service-details/sme-pitch   pitch-1/2/3.webp     784,328 B raw
  // The element's own CSS (`width: 100%` inside a `min(1210px, 100% - 88px)` wrapper
  // with a 1 px border) is what the sizes list below restates, per breakpoint, from
  // /tmp/reel-ctl.json: rect 1208x604 @1440 and 360x180 @390 for /about, 1238x619
  // @1440 and 360x180 @390 for the SME pitch page.
  //
  // The conditional props are written as three ternaries rather than the spread the
  // old <img> used, so this file can read `priority` / `loading` by name; a
  // `{...(i === 0 ? {…} : {…})}` spread is invisible to attrOf.

  it('routes the about-page campaign reel through the optimizer at its CSS box', () => {
    const el = elementFor(ABOUT_PAGE, 'slide.src');
    expect(attrOf(el, 'src'), 'the reel must still build the path from SLIDES').toBe(
      '`/assets/img/about/${slide.src}.webp`',
    );
    expect(attrOf(el, 'width')).toBe('1774');
    expect(attrOf(el, 'height')).toBe('887');
    expect(attrOf(el, 'sizes')).toBe(
      '(min-width: 801px) min(1208px, calc(100vw - 90px)), (min-width: 621px) calc(100vw - 48px), calc(100vw - 30px)',
    );
    // Slide 0 is the LCP candidate and had fetchPriority="high"; the two off-screen
    // slides were lazy and must stay lazy, or a hidden carousel frame preloads.
    expect(attrOf(el, 'priority')).toBe('i === 0');
    expect(attrOf(el, 'fetchPriority')).toBe("i === 0 ? 'high' : 'auto'");
    expect(attrOf(el, 'loading')).toBe("i === 0 ? 'eager' : 'lazy'");
  });

  it('routes the SME pitch reel through the optimizer at its CSS box', () => {
    const el = elementFor(SME_PAGE, 'banner.src');
    expect(attrOf(el, 'src')).toBe('banner.src');
    expect(attrOf(el, 'width')).toBe('1774');
    expect(attrOf(el, 'height')).toBe('887');
    expect(attrOf(el, 'sizes')).toBe(
      '(min-width: 901px) min(1238px, calc(100vw - 82px)), (min-width: 641px) calc(100vw - 46px), calc(100vw - 30px)',
    );
    expect(attrOf(el, 'priority')).toBe('i === 0');
    expect(attrOf(el, 'fetchPriority')).toBe("i === 0 ? 'high' : 'auto'");
    expect(attrOf(el, 'loading')).toBe("i === 0 ? 'eager' : 'lazy'");
    // The page asks for a synchronous decode on the first frame only; keep it.
    expect(attrOf(el, 'decoding')).toBe("i === 0 ? 'sync' : 'async'");
  });

  // --- The four that a literal-src census also cannot see ----------------------
  //
  // These are the over-budget images the 87-route crawl still fetched RAW after the
  // six conversions above (truth list: /tmp/truth-raw.json). Three of the four are
  // reached through a module constant or a data-array field, so no `<img src="…">`
  // scanner can name them; the fourth is a template literal. Their `sizes` strings are
  // arithmetic on the CSS that sizes the box, cross-checked against
  // /tmp/size-curve.json, which records the painted box at twelve viewport widths
  // (360/390/576/621/768/901/992/1201/1280/1440/1600/1920). Every band below is
  // stated with the rule it comes from in the comment.

  it('routes the landing hero composite through the optimizer at its CSS box', () => {
    // components/landing/Hero.tsx renders `${LANDING_IMG}/spotlight-worlds.webp`
    // (318,030 B) inside `.hero-frame { width: min(1450px, calc(100% - 40px)) }`,
    // overridden at ≤640 px to `calc(100% - 20px)`; the frame has a 1 px border, so
    // the box is min(1448px, 100vw - 42px) — 1398 px measured at 1440, 368 at 390.
    // The ×1.06 is not padding: `.hero-image>img` carries `hero-drift … to
    // {transform: scale(1.055)}`, so the animation paints the frame up to 5.5 %
    // larger than its layout box and the derivative has to cover that, not just the
    // box. Declared inline rather than as a constant so this assertion reads the CSS
    // the browser gets.
    const el = elementFor('components/landing/Hero.tsx', 'spotlight-worlds.webp');
    expect(attrOf(el, 'width')).toBe('1774');
    expect(attrOf(el, 'height')).toBe('887');
    expect(attrOf(el, 'sizes')).toBe(
      '(min-width: 1490px) 1535px, (min-width: 641px) calc((100vw - 42px) * 1.06), calc((100vw - 22px) * 1.06)',
    );
    // The bare <img> had fetchPriority="high" and no loading attribute, i.e. eager.
    // This is the homepage LCP element, so it keeps both.
    expect(attrOf(el, 'priority')).toBe('true');
    expect(attrOf(el, 'fetchPriority')).toBe('high');
    expect(read('components/landing/Hero.tsx'), 'Hero.tsx still has a bare <img>').not.toMatch(/<img\b/);
  });

  it('routes the academy opportunity card through the optimizer, still lazy', () => {
    // `<section className="opportunities wrap">` → `.sp-home .wrap { min(1280px,
    // calc(100% - 96px)) }`, `calc(100% - 64px)` at ≤1180, `calc(100% - 38px)` at ≤640;
    // `.opportunity-grid` is `1fr 1fr` with `gap: 22px` (one column, gap 20, at ≤640)
    // and the card has a 1 px border, so the box is (wrap - 22)/2 - 2 above 640 and
    // wrap - 2 below. Measured: 627 @1440, 579 @1280, 451 @992, 339 @768, 350 @390.
    //
    // 2026-12-19: the src moved from `${LANDING_IMG}/film-academy.jpg` to
    // `/assets/img/film-academy/on-set.jpg`, the name the Film Academy page already
    // uses. The two files were byte-identical (368,184 B), so this is a naming change
    // over the same pixels — the box and the sizes list are untouched.
    const el = elementFor('components/landing/Opportunities.tsx', 'on-set.jpg');
    expect(attrOf(el, 'width')).toBe('1536');
    expect(attrOf(el, 'height')).toBe('1024');
    expect(attrOf(el, 'sizes')).toBe(
      '(min-width: 1376px) 627px, (min-width: 1181px) calc(50vw - 61px), (min-width: 641px) calc(50vw - 45px), calc(100vw - 40px)',
    );
    // It had loading="lazy" 2,100 px down the page; it must stay lazy or the homepage
    // preloads a film-set photo above the fold budget.
    expect(attrOf(el, 'loading')).toBe('lazy');
    expect(attrOf(el, 'priority')).toBeNull();
    // The Open Mic card beside it uses the same grid box but is 140,046 B, under the
    // 250,000 B raw budget in raw-image-weight.spec.ts, and is deliberately untouched.
    expect(read('components/landing/Opportunities.tsx')).toMatch(/<img[^>]*music\.webp/);
  });

  it('routes the season-2 montage through the optimizer and keeps its box in CSS', () => {
    // components/season2/SeasonHero.tsx builds `MONTAGE` from the imported
    // SEASON2_IMG prefix, so the path never appears in a src attribute.
    // `.sp-season2 .wrap { min(1280px, calc(100% - 88px)) }`, `calc(100% - 54px)` at
    // ≤1000, `calc(100% - 34px)` at ≤700; `.montage` has a 1 px border. Measured
    // 1278 @1440, 1111 @1201, 936 @992, 585 @621, 354 @390.
    const el = elementFor('components/season2/SeasonHero.tsx', 'MONTAGE');
    expect(attrOf(el, 'src')).toBe('MONTAGE');
    expect(attrOf(el, 'width')).toBe('1774');
    expect(attrOf(el, 'height')).toBe('887');
    // The box itself is the hero's 1278 px, but the hero is not allowed to be the only
    // consumer of that number: see the montage single-derivative test below.
    expect(attrOf(el, 'sizes')).toBe('MONTAGE_SIZES');
    // Route hero: eager + high priority, as the <img> had it.
    expect(attrOf(el, 'priority')).toBe('true');
    expect(attrOf(el, 'fetchPriority')).toBe('high');
    // The CSS contract this depends on: `.montage img` sized the box with
    // `aspect-ratio` alone, which worked while the <img> had no width/height
    // attributes. Now it has both, and a `height` attribute is a presentational hint
    // that aspect-ratio will not override — without `height: auto` the frame would be
    // 887 px tall instead of 522. Same rule in the ≤700 media query.
    const css = read('components/season2/season2.css');
    expect(css).toMatch(/\.sp-season2 \.montage img \{\s*width: 100%;\s*height: auto;\s*aspect-ratio: 2\.45;/);
    expect(css).toMatch(/\.sp-season2 \.montage img \{\s*width: 100%;\s*height: auto;\s*aspect-ratio: 2;/);
  });

  // --- /season-2's gallery bands ---------------------------------------------------
  //
  // This is the route the parity crawl measured *heavier* after the first round of
  // conversions: 1,318,260 → 1,408,300 B (+6.8 %) warm @1440, 1,493,060 → 1,508,762
  // (+1.1 %) @390 (fw-prune :3100 vs fw-img2 :3104). Cause, from the same run's
  // per-request table: `mansion-hero.webp` arrived twice — raw, 303,810 B, because
  // PhotoBand still renders `<img>`, and as a 90,040 B w=1280 derivative for the
  // hero. Boxes are from /tmp/band-geom.json, captured on :3104 at 1440x1000 and
  // 390x844 with every lazy tile scrolled into view:
  //   .gallery-frame, two-photo band   630x406 @1440 · 172x111 @390
  //   .mansion-chapters .gallery-frame 418x270 @1440 · 162x104 @390, and `.scene-crop
  //     img { width: 500% }` makes the painted box 2090x1045 @1440 · 808x404 @390
  //   .photo-dialog-frame (photo)      890x600 @1440 · 322x411 @390, object-fit: contain
  //   .photo-dialog-frame.scene-crop   680x439 → img 3400x1700 @1440 · 322x208 → 1610x805
  //
  // The lightbox gets its own `sizes` because it has its own box, and that is safe
  // rather than free-looking: Chromium does not fetch a lazy image inside a closed
  // <dialog>. Probed on :3104 by injecting three `loading="lazy"` images — one in a
  // closed dialog, one in an open one, one in a `display:none` div — of which only the
  // open dialog's request arrived. PhotoBand's old bare `<img>`s were eager, so all ten
  // closed dialogs downloaded their full-size files at page load.

  const BAND = 'components/season2/PhotoBand.tsx';

  it('routes the season-2 gallery tiles through the optimizer at their measured frames', () => {
    const text = read(BAND);
    expect(text, 'next/image is not imported').toMatch(/import Image from 'next\/image'/);
    expect(text, 'a bare <img> is back in the band').not.toMatch(/<img\b/);
    const el = elementFor(BAND, 'photo.src');
    expect(attrOf(el, 'src')).toBe('photo.src');
    // Intrinsic from the data row, painted box from CSS: `.gallery-frame img` sets
    // width/height 100% and `object-fit: cover`, and a scene-crop row overrides width
    // to 500% — attribute hints, so both rules keep winning. `fill` could not be used
    // for the crop frames: it writes an inline width:100%, and get-img-props throws on
    // fill with a style width that is not 100%.
    expect(attrOf(el, 'width')).toBe('photo.width');
    expect(attrOf(el, 'height')).toBe('photo.height');
    expect(attrOf(el, 'sizes')).toBe('photo.crop ? MONTAGE_SIZES : GALLERY_SIZES');
    // The old tag was lazy except for an eager first frame (`eager` is set by the
    // above-the-fold bands); keep that, or a below-the-fold grid preloads.
    expect(attrOf(el, 'loading')).toBe("eager && position === 0 ? 'eager' : 'lazy'");
    expect(attrOf(el, 'decoding')).toBe('async');
    expect(attrOf(el, 'priority'), 'no tile is a route LCP candidate but the hero').toBeNull();
  });

  it('routes the season-2 lightbox through the optimizer without preloading it', () => {
    const el = elementFor(BAND, 'current.src');
    expect(attrOf(el, 'src')).toBe('current.src');
    expect(attrOf(el, 'width')).toBe('current.width');
    expect(attrOf(el, 'height')).toBe('current.height');
    expect(attrOf(el, 'sizes')).toBe('current.crop ? MONTAGE_LIGHTBOX_SIZES : LIGHTBOX_SIZES');
    // Explicit, not defaulted: this is the line that keeps ten full-size files out of
    // the first visit, and an unannotated <Image> would read as an accident.
    expect(attrOf(el, 'loading')).toBe('lazy');
    expect(attrOf(el, 'priority')).toBeNull();
  });

  it('gives the montage one derivative per viewport, not one per consumer', () => {
    const hero = chosenRung(declaredPx(MONTAGE_SIZES, 'MONTAGE_SIZES')[0]);
    const lightbox = chosenRung(declaredPx(MONTAGE_LIGHTBOX_SIZES, 'MONTAGE_LIGHTBOX_SIZES')[0]);
    // Two `sizes` strings that resolve to the same candidate are the same request. Both
    // land on w=3840, which Next clamps to the 1774 px source: 146,758 B, byte-identical
    // to what w=1920 and w=2048 return for that file. Declaring the crop dialog's real
    // 3400 px box instead would pick a different `w=` for those same pixels, and two
    // URLs never share a cache entry — the exact double-fetch this conversion exists to
    // remove.
    expect(lightbox, 'the crop lightbox must reuse the tiles\' montage derivative on desktop').toBe(hero);
    expect(hero).toBe(3840);
    // At/above the source width means the 5x crop window is never upscaled beyond what
    // the file holds, and the clamp means asking for more buys nothing.
    expect(hero).toBeGreaterThanOrEqual(SEASON2_DIMS['mansion-hero.webp'].width);
    expect(SEASON2_DIMS['mansion-hero.webp'].width).toBe(1774);
    // On a phone the lightbox is the only consumer asking, and it is lazy, so it is
    // allowed the widest useful answer: 1610 rounds up to 1920, clamped to the source,
    // because `.scene-crop` shows one fifth of the montage at 1:1 and the crop window is
    // the only place in this set where the extra pixels are visible.
    expect(chosenRung(declaredPx(MONTAGE_LIGHTBOX_SIZES, 'MONTAGE_LIGHTBOX_SIZES')[1])).toBe(1920);
    expect(chosenRung(declaredPx(MONTAGE_SIZES, 'MONTAGE_SIZES')[1])).toBe(828);
  });

  it('snaps each gallery and lightbox band to the rung the browser really picks', () => {
    // These are the byte model for the route, read off the running server at DPR 1:
    // 640/256 for the tiles and 1080/384 for the (lazy, so click-paid) lightbox.
    expect(chosenRung(declaredPx(GALLERY_SIZES, 'GALLERY_SIZES')[0])).toBe(640);
    expect(chosenRung(declaredPx(GALLERY_SIZES, 'GALLERY_SIZES')[1])).toBe(256);
    expect(chosenRung(declaredPx(LIGHTBOX_SIZES, 'LIGHTBOX_SIZES')[0])).toBe(1080);
    expect(chosenRung(declaredPx(LIGHTBOX_SIZES, 'LIGHTBOX_SIZES')[1])).toBe(384);
  });

  it('prices the same lists at device-pixel-ratio 2, which is where phones live', () => {
    // The declared px is a CSS width, so a DPR2 device needs it doubled, and the round-up
    // rule then crosses rungs. Measured with /tmp/band-geom-dpr.mjs at deviceScaleFactor 2
    // (tiles download w=1280 on desktop and w=640 on a phone; the phone's crop strip
    // downloads the same clamped 146,758 B body the desktop does). Recorded here because
    // a DPR1-only measurement is what made the previous version of this file predict 828
    // and 2048 for requests that were really 1080 and 3840.
    const [desk, phone] = declaredPx(GALLERY_SIZES, 'GALLERY_SIZES');
    expect(chosenRung(desk * 2)).toBe(1280);
    expect(chosenRung(phone * 2)).toBe(640);
    expect(chosenRung(declaredPx(MONTAGE_SIZES, 'MONTAGE_SIZES')[1] * 2)).toBe(1920);
    expect(chosenRung(declaredPx(LIGHTBOX_SIZES, 'LIGHTBOX_SIZES')[0] * 2)).toBe(1920);
    // The crop strip is already at the source width at DPR2, so the file's clamp caps the
    // cost: this is why an oversized `sizes` band on the montage cannot inflate the phone
    // download past one full-size derivative.
    expect(chosenRung(declaredPx(MONTAGE_SIZES, 'MONTAGE_SIZES')[1] * 2)).toBe(
      chosenRung(SEASON2_DIMS['mansion-hero.webp'].width),
    );
  });

  it('proves the nearest-rung model would have predicted a different download', () => {
    // A guard for the guard: if the ladder or the rule ever changes so that both models
    // agree, this fails and says so, instead of leaving a spec that silently documents
    // Next's server-side fallback as browser behaviour.
    expect(chosenRung(890)).toBe(1080);
    expect(closestRung(890)).toBe(828);
    expect(chosenRung(2090)).toBe(3840);
    expect(closestRung(2090)).toBe(2048);
  });

  it('keeps every season-2 sizes list in content.ts, where the boxes are documented', () => {
    // One place declares the boxes, so a second literal cannot quietly create a second
    // candidate for an asset that already has one.
    const offenders = readdirSync(path.join(root, 'components/season2'))
      .filter((f) => f.endsWith('.tsx'))
      .flatMap((f) => [...read(`components/season2/${f}`).matchAll(/\bsizes\s*=\s*(["']|\{\s*["'`])/g)].map(() => f))
      .filter((f, i, all) => all.indexOf(f) === i);
    expect(offenders, `inline sizes literals in components/season2: ${offenders.join(', ')}`).toEqual([]);
  });

  it('declares the intrinsic box every season-2 photo really has', async () => {
    const files = Object.keys(SEASON2_DIMS);
    expect(files.length, 'SEASON2_DIMS census (an empty map passes every loop below)').toBeGreaterThanOrEqual(8);
    for (const file of files) {
      const meta = await sharp(path.join(root, 'public/assets/img/season-2', file)).metadata();
      expect(meta.width, `${file} width`).toBe(SEASON2_DIMS[file].width);
      expect(meta.height, `${file} height`).toBe(SEASON2_DIMS[file].height);
    }
    // Every row PhotoBand can render carries one, so no tile falls back to an
    // attribute-less <Image>, which would be an unstyled 300x150 box until CSS lands.
    const rows: SeasonPhoto[] = [
      ...overviewPhotos,
      ...guestPhotos,
      ...patronPhotos,
      ...finalePhotos,
      ...lookBackPhotos,
      ...mansionChapters.flatMap((c) => c.photos),
    ];
    expect(rows.length, 'season-2 photo census').toBeGreaterThan(15);
    for (const row of rows) {
      expect(row.width, `${row.src} width`).toBeGreaterThan(0);
      expect(row.height, `${row.src} height`).toBeGreaterThan(0);
    }
  });

  it('routes the sports hero carousel through the optimizer at its CSS box', () => {
    // `slides[0].src` is futsal-duel.webp, 262,962 B; the array also feeds two
    // ~200 KB slides that the same element renders. `.sports .wrap { min(1230px,
    // calc(100% - 88px)) }` with 46/30 px gutters at ≤820/≤620, and `.carousel-window`
    // adds a 1 px border. Measured 1228 @1440, 1111 @1201, 722 @768, 575 @621, 360 @390.
    const el = elementFor('app/service-details/sports/page.tsx', 'slide.src');
    expect(attrOf(el, 'width')).toBe('slide.width');
    expect(attrOf(el, 'height')).toBe('slide.height');
    expect(attrOf(el, 'sizes')).toBe(
      '(min-width: 1318px) 1228px, (min-width: 821px) calc(100vw - 90px), (min-width: 621px) calc(100vw - 44px), calc(100vw - 28px)',
    );
    expect(attrOf(el, 'fetchPriority')).toBe('slide.fetchPriority');
    expect(attrOf(el, 'decoding')).toBe("i === 0 ? 'sync' : 'async'");
    // Frame 0 was eager; frames 1-2 were eager too, because a bare <img> is. They
    // become lazy on purpose — the track auto-advances, so the off-screen frames are
    // fetched seconds later and not at first paint.
    expect(attrOf(el, 'priority')).toBe('i === 0');
    expect(attrOf(el, 'loading')).toBe("i === 0 ? 'eager' : 'lazy'");
    // Not `not.toMatch(/<img\b/)` over the whole file. `.profile`, further down the
    // same page, also paints a bare `<img>` — team.webp at 212,526 B, which is under
    // the 250,000 B raw-weight budget that raw-image-weight.spec.ts enforces and
    // already carries intrinsic width/height, so it stays raw on purpose. The guard
    // therefore names its exception: a second bare `<img>` here, or a different src in
    // that slot, reddens this test.
    const stillRaw = [...read('app/service-details/sports/page.tsx').matchAll(/<img\b([\s\S]*?)\/>/g)];
    expect(stillRaw.map((m) => attrOf(m[1], 'src'))).toEqual(['/service-details/sports/team.webp']);
  });

  it('routes the five /services/<slug> hero banners through the optimizer', () => {
    // `ServicePageTemplate.tsx:17` painted `service.bannerImage` as a bare `<img>`
    // with `absolute inset-0 h-full w-full object-cover` inside a
    // `relative … min-h-[320px] md:min-h-[520px]` section. Measured on :3103 with
    // /tmp/svc-curve.mjs: the element's rect width equals the viewport width at all
    // twelve widths from 360 to 1920 (320 tall below md, 520 above), so the box is
    // exactly 100vw — the section's px-4/md:px-8 padding never shrinks an inset-0
    // child, because the containing block is the padding box.
    //
    // This is the conversion the 87-route crawl could not see: while `params` was read
    // off the un-awaited Promise, all five routes answered 404, so nothing fetched the
    // banners. The fix makes 3,952,547 B of raw PNG reachable, and a real first visit to
    // each route downloads 255,368 B at a 1440 viewport (−93.5 %) and 113,908 B at 390
    // (−97.1 %) — /tmp/wire-bytes.mjs, raw control on :3103 vs the conversion on :3104,
    // counting each distinct optimizer response once after a warm pass. Those are WebP
    // derivatives; an earlier curl pass without an `Accept: image/webp` header measured
    // 861,901 B for the same five w=1440 requests, because Next answers that request with
    // image/png (stem.png: 455,525 B PNG vs 134,868 B WebP). Page totals including the
    // raw logo (16,086 B, unchanged) are 4,032,977 → 335,798 B and → 194,338 B.
    const rel = 'src/components/spotlight/ServicePageTemplate.tsx';
    const text = read(rel);
    expect(text, 'next/image is not imported').toMatch(/import Image from 'next\/image'/);
    expect(text, 'a bare <img> is back in the shared template').not.toMatch(/<img\b/);
    // `src={banner}` is the hoisted `const banner = service.bannerImage`, not the
    // property read: ServiceItem declares `bannerImage?: string`, and only the local
    // is narrowed by the `banner ? …` branch, so the property form would be a
    // `string | undefined` passed to a required prop.
    const el = elementFor(rel, 'banner');
    expect(attrOf(el, 'src')).toBe('banner');
    // `fill` rather than width/height: the five assets are 672x705, 760x470,
    // 1672x941, 1500x500 and 247x271, and the element is sized by the section, so
    // intrinsic-attribute aspect hints would be wrong for four of the five.
    expect(attrOf(el, 'fill'), 'must fill the relative section').toBe('true');
    expect(attrOf(el, 'sizes')).toBe('100vw');
    expect(attrOf(el, 'className'), 'cover crop is the designed behaviour').toContain('object-cover');
    // The banner is the first thing in the document and the LCP candidate.
    expect(attrOf(el, 'priority')).toBe('true');
    expect(attrOf(el, 'fetchPriority'), 'Next 16 does not derive this from priority').toBe('high');
  });

  it('keeps the megabyte fallback banner behind /service-details/[slug] unreachable', () => {
    // That page's `<img src={program.bannerImage || '/assets/img/shape/banner2.png'}>`
    // (banner2.png is 1,962,396 B) is left raw on purpose: Next prefers a static
    // segment over the dynamic one, and every key in `programPageBySlug` has its own
    // directory under app/service-details/, so the route that would render it is
    // shadowed — which is why no crawl fetched it. If a slug ever loses its directory,
    // that 1.9 MB PNG goes live, so this pins the shadowing rather than the markup.
    const data = read('src/data/programPages.js');
    const slugs = [...data.matchAll(/^\s*slug:\s*'([^']+)'/gm)].map((m) => m[1]);
    expect(slugs.length, 'programPages.js yielded no slugs (parser broken, not a pass)').toBeGreaterThanOrEqual(5);
    const dirs = readdirSync(path.join(root, 'app/service-details'), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    for (const slug of slugs) {
      expect(dirs, `${slug} is no longer shadowed — its raw banner becomes reachable`).toContain(slug);
    }
  });

  it('gives the srcset a device width between 1200 and 1920', () => {
    // Every desktop hero above paints 1228-1448 CSS px. With Next's default
    // `deviceSizes` — [640, 750, 828, 1080, 1200, 1920, 2048, 3840] — the smallest
    // candidate that fits is 1920, which is why the reel conversions only reached
    // −40 % on desktop where they hit −92 % on mobile. The three added widths turn
    // that gap into a ladder so a 1398 px box downloads 1440, not 1920.
    //
    // `nextConfig` is imported at module scope rather than `await import()`ed here:
    // the config pulls in @sentry/nextjs/config, which cost 873 ms alone but blew the
    // 5 s per-test timeout once the other 311 unit files were running in parallel.
    const devices: number[] = nextConfig.images?.deviceSizes ?? [];
    expect(devices, 'no deviceSizes on the resolved config').toHaveLength(11);
    for (const w of [1280, 1440, 1600]) expect(devices).toContain(w);
    // The defaults stay in place: dropping one would resize the srcset every existing
    // <Image> depends on, including the six already converted.
    for (const w of [640, 750, 828, 1080, 1200, 1920, 2048, 3840]) expect(devices).toContain(w);
    expect(devices, 'deviceSizes must stay ascending').toEqual([...devices].sort((a, b) => a - b));
  });

  // --- /service-details/reality-tv-show: one photo, one URL ---------------------------
  //
  // This route shipped as a standalone mock and kept its own copy of five Season 1
  // photographs. `/tmp/rts-geom.mjs` against the built image (:3104,
  // /tmp/rts-geom-3104.json) shows what that costs: the five files arrive whole —
  // 140,046 + 130,372 + 223,252 + 132,190 + 224,292 = 850,152 B — and md5 proves they
  // are byte-identical to `/assets/img/landing/music.webp` and the four
  // `/assets/img/season-2/*` photos that /season-2 already serves through the
  // optimizer. So the saving here is two-fold: the raw fetches become derivatives, and
  // a visitor who reads /season-2 and then this page stops paying for the same pixels
  // twice under a second URL.
  //
  // Boxes from the same probe, at device-pixel-ratio 1:
  //   hero     1440x715 @1440, 390x648 @390  (`.reality-tv-hero > img`, inset:0 + cover)
  //   tiles     295x354 @1440, 174x209 @390  (repeat(4,1fr) → 1fr 1fr at ≤620)
  //
  // The phone hero band is 972 px rather than the 390 px box width because
  // `object-fit: cover` puts a 1536x1024 source into a 390x648 window: the scale is
  // governed by height, so 648 x 1.5 = 972 source px are consumed per row of screen.
  // Declaring 100vw would hand that box the 640 rung — 1.5x short. The desktop band
  // stays at the measured 1440 rather than 100vw: at 1920 wide, 100vw rounds to the
  // 1920 rung, which clamps at the 1536 px source and returns the whole file for a
  // strip the gradient overlay (`:after`, opaque to 24 %) already softens.
  const RTS_PAGE = 'app/service-details/reality-tv-show/page.tsx';
  const RTS_LAYOUT = 'app/service-details/reality-tv-show/layout.tsx';
  const RTS_HERO_SIZES = '(min-width: 1001px) 1440px, 972px';
  const RTS_GALLERY_SIZES = '(min-width: 1001px) 295px, 174px';
  const RTS_GALLERY = [
    ['/assets/img/season-2/house.jpg', 'house.jpg'],
    ['/assets/img/season-2/patron-visit.webp', 'patron-visit.webp'],
    ['/assets/img/season-2/faze.webp', 'faze.webp'],
    ['/assets/img/season-2/stage.jpg', 'stage.jpg'],
  ] as const;

  it('routes the reality-tv-show hero through the optimizer at its measured box', () => {
    const el = elementFor(RTS_PAGE, 'music.webp');
    expect(attrOf(el, 'src')).toBe('/assets/img/landing/music.webp');
    expect(attrOf(el, 'width')).toBe('1536');
    expect(attrOf(el, 'height')).toBe('1024');
    expect(attrOf(el, 'sizes')).toBe(RTS_HERO_SIZES);
    // It was `fetchPriority="high"` above the fold; <Image priority> is what sets that
    // attribute now, and a lazy hero would defer the largest paint on the page.
    expect(attrOf(el, 'priority')).toBe('true');
    expect(attrOf(el, 'loading')).toBeNull();
  });

  it('routes the reality-tv-show gallery through the optimizer, sharing /season-2 bytes', () => {
    const page = read(RTS_PAGE);
    // A mapped gallery declares its per-image data in the array, so both halves are
    // checked: the one <Image> in the JSX, and the four rows that feed it.
    expect(page, 'the route must not keep a raw <img>').not.toMatch(/<img\b/);
    const el = imageElements(page).find((e) => (attrOf(e, 'src') ?? '').includes('item.src'));
    expect(el, 'expected the four tiles to render through one mapped <Image>').toBeTruthy();
    expect(attrOf(el as string, 'sizes')).toBe(RTS_GALLERY_SIZES);
    // Lazy: four tiles sit ~2,000 px down a 5,680 px page.
    expect(attrOf(el as string, 'loading')).toBe('lazy');
    expect(attrOf(el as string, 'priority')).toBeNull();

    const rows = (/\bconst galleryItems = \[([\s\S]*?)\n\];/.exec(page)?.[1] ?? '')
      .split('\n')
      .filter((line) => line.includes('src:'))
      .map(objKeys);
    expect(rows, 'expected four gallery rows').toHaveLength(4);
    for (const [i, [src, key]] of RTS_GALLERY.entries()) {
      // The canonical name, not a fifth copy: this is what makes a visitor who read
      // /season-2 first reuse the derivative already in cache.
      expect(rows[i].src, `row ${i}`).toBe(src);
      expect(rows[i].width, `row ${i} width`).toBe(String(SEASON2_DIMS[key].width));
      expect(rows[i].height, `row ${i} height`).toBe(String(SEASON2_DIMS[key].height));
    }
  });

  it('snaps the reality-tv-show bands to rungs that still cover the crop', () => {
    // The declared box must land on a rung at least as wide as the *consumed* source
    // width, or the tile is an upscale and the conversion bought bandwidth with blur.
    // Read back from the page, so this guards the declaration and not a copy of it.
    const hero = declaredPx(attrOf(elementFor(RTS_PAGE, 'music.webp'), 'sizes') ?? '', 'rts hero');
    const tileEl = imageElements(read(RTS_PAGE)).find((el) => (attrOf(el, 'src') ?? '').includes('item.src'));
    const tile = declaredPx(attrOf(tileEl ?? '', 'sizes') ?? '', 'rts tile');
    const cases: Array<[string, number, number, number]> = [
      // [label, declared px, box height, aspect of the widest source behind that box]
      ['hero@desktop', hero[0], 715, 1.5],
      ['hero@phone', hero[1], 648, 1.5],
      ['tile@desktop', tile[0], 354, 1.0],
      ['tile@phone', tile[1], 209, 1.0],
    ];
    for (const [label, declared, boxH, aspect] of cases) {
      const rung = chosenRung(declared);
      expect(rung, `${label}: rung for ${declared}px`).toBeGreaterThan(0);
      expect(rung, `${label}: ${rung} < cover need ${Math.ceil(boxH * aspect)}`).toBeGreaterThanOrEqual(
        Math.ceil(boxH * aspect),
      );
    }
    // Pinned expectations, so a ladder change cannot silently move these.
    expect(hero).toEqual([1440, 972]);
    expect(tile).toEqual([295, 174]);
    expect(chosenRung(1440)).toBe(1440);
    expect(chosenRung(972)).toBe(1080);
    expect(chosenRung(295)).toBe(384);
    expect(chosenRung(174)).toBe(256);
    // device-pixel-ratio 2 — the tiles still land one rung up, not two.
    expect(chosenRung(295 * 2)).toBe(640);
    expect(chosenRung(174 * 2)).toBe(384);
  });

  it('retires the /assets/reality-tv-show/ copies and the duplicate film-academy card', () => {
    // Nothing may read the second name any more, or deleting it 404s.
    // Nothing may *read* the second name any more, or deleting it 404s. Comment lines are
    // dropped first: the route explains what was removed, and prose must not be able to
    // fail this guard (nor hide a real href behind an explanation).
    const codeLines = (rel: string) =>
      read(rel)
        .split('\n')
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join('\n');
    for (const rel of [RTS_PAGE, RTS_LAYOUT]) {
      expect(codeLines(rel), `${rel} still references the copied directory`).not.toMatch(
        /['"`]\/assets\/reality-tv-show\//,
      );
    }
    // The Open Mic card's `landing/film-academy.jpg` is a third name for the photo the
    // Film Academy page already serves from /assets/img/film-academy/on-set.jpg.
    expect(read('components/landing/Opportunities.tsx')).not.toMatch(/film-academy\.jpg/);
    for (const gone of [
      'public/assets/reality-tv-show',
      'public/assets/img/landing/film-academy.jpg',
    ]) {
      expect(existsSync(path.join(root, gone)), `${gone} should be deleted with its last reader`).toBe(false);
    }
    // The OG image is fetched by crawlers from the same file, so it moves too.
    expect(read(RTS_LAYOUT)).toMatch(/url: '\/assets\/img\/landing\/music\.webp'/);
  });
});
