/**
 * Heavy-asset *reference* registry: every over-budget image the browser really
 * downloads must be explainable from source, including the references a
 * `<img src="…">` census cannot see.
 *
 * Why this file exists next to raw-image-weight.spec.ts. That guard walks
 * `app/` + `components/` and only reads `<img>` tags whose src is a static quoted
 * string. Three whole classes of heavy download live outside that shape, each
 * measured rather than assumed (2026-12-18, container :3100, 87 routes):
 *
 *   1. dynamic src — `/assets/img/shape/search.png` (2,435,999 B) and
 *      `flyer3.png` (1,045,190 B) are fetched on /season-2 from
 *      `<img src={slide.src}>` in components/slider/HeroImageSlider.js:35, the
 *      paths being literals in the same file's `slides` array (lines 7, 9).
 *   2. CSS / inline `url()` — `/assets/img/supporters/vanny.png` (3,791,417 B),
 *      `abraham.png` (698,748 B) and `section-bg.jpg` (278,364 B) appear in no
 *      `<img>`/`<Image>` tag anywhere. They arrive through
 *      `style={{ backgroundImage: 'url("assets/img/supporters/vanny.png")' }}` in
 *      components/sections/Testimonial1.js:55 and Hero4.js:8. An `<img>` scanner
 *      reports zero for all three, which is how the single heaviest image in the
 *      tree stayed invisible to the weight budget.
 *   3. the `src/` root — src/components/spotlight/site/Sections.tsx:38 holds a bare
 *      `<img src={heroImage.src}>`, and that directory is not in the other guard's
 *      walk list at all.
 *
 * Ground truth is the crawl, not the scanner: the assets in CRAWLED_HEAVY are the
 * over-budget images a headless browser actually requested during the 87-route
 * pass, and this spec's job is to prove source can account for every one of them.
 * An asset a crawl finds that this scanner cannot explain is a bug in the scanner,
 * so the coverage assertion names the set rather than a threshold.
 *
 * Reference resolution is deliberately two-tier, and only the provable tier is
 * allowed to excuse weight. Same-file literals (a `src:` array feeding an
 * `src={slide.src}` tag) and inline `url()` are facts; a repo-wide same-field-name
 * guess is a candidate and gets no benefit of the doubt, because over-approximating
 * in the *protected* direction would let one tag excuse another file's raw bytes.
 * The concrete shape: components/season2/PhotoBand.tsx renders `<Image src={current.src}>`
 * over a `photos` prop, so it has no same-file literal to resolve and correctly
 * contributes nothing today. Widen the lookup to the whole
 * repository and that single tag would claim all 20 `src:` string literals found in
 * 6 files, including the sme-pitch-contest and sports webps that are only ever
 * fetched through `<Image>`. Where a registry entry lists a site, it lists the one
 * that provably fetches the asset.
 *
 * Block comments are masked before scanning (see maskBlockComments), because a
 * commented-out tag is not a download — and this asset cleanup is exactly the work
 * that writes such comments. Measured, not assumed: on the current tree the mask
 * removes nothing, since blanking every block comment in all 1,289 walked files drops
 * 0 tag, `url()` and path-literal matches. So no assertion over live repository
 * files can prove it, and the masking test feeds a synthetic source through the same
 * in-pipeline call instead. Line comments are deliberately not masked: a URL or
 * protocol-relative literal contains a double slash, and blanking from there to
 * end-of-line can eat a genuine reference on the same line.
 *
 * Mutation proof (/tmp/mut-ref.mjs; each mutant applied, run, reverted, sha256
 * compared): dropping the mask at its call site reddens only the masking test; making
 * maskBlockComments the identity function reddens that same test and no other;
 * deleting the inline `url()` scan loses vanny.png and abraham.png; dropping `src/`
 * from the walk list reddens the denominator and the banners test; deleting the
 * path-literal sweep reddens the banners test; resolving no candidate from a dynamic
 * src reddens the crawl-coverage, registry-site and Tier-1 tests. Six mutants, six
 * named reds, zero survivors.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..', '..', '..');
const PUBLIC_DIR = join(ROOT, 'public');
const RAW_IMG_BYTE_BUDGET = 250_000;

/** Roots the sibling guard misses: `src/` is not in raw-image-weight.spec.ts. */
const WALK_ROOTS = ['app', 'components', 'src'];
const OTHER_GUARD_ROOTS = ['app', 'components'];

const IMG_EXT = /\.(png|jpe?g|webp|avif|gif|svg)$/i;

/** Every path the crawl saw over budget, and the site that provably fetches it. */
const CRAWLED_HEAVY: Record<string, { why: string; sites: string[] }> = {
  // Tier 1 — a bare <img> with a static src. Also allowlisted by name in
  // raw-image-weight.spec.ts; carried here so the two guards cannot disagree.
  '/assets/img/shape/attempt.png': { why: 'Pricing1 bare img, legacy /index-*-page templates only', sites: ['components/sections/Pricing1.js'] },
  '/assets/img/shape/visit.png': { why: 'Pricing1 bare img, legacy /index-*-page templates only', sites: ['components/sections/Pricing1.js'] },
  '/assets/img/cta.png': { why: 'Cta1 bare img, legacy /index-*-page templates only', sites: ['components/sections/Cta1.js'] },
  '/assets/img/supporters/larry.jpg': { why: 'ProjectSlider1 bare img, legacy templates only', sites: ['components/slider/ProjectSlider1.js'] },
  '/assets/img/film-academy/on-set.jpg': { why: 'AreaExplorer bare img, content-height-dependent crop', sites: ['app/service-details/film-academy/AreaExplorer.tsx'] },
  '/assets/img/film-academy/hero.png': { why: '<picture> fallback; the webp <source> wins on a modern browser', sites: ['app/service-details/film-academy/page.tsx'] },
  // Tier 1 — dynamic src whose values are literals in the same file. Invisible to a
  // static-src census, which is the whole reason this file exists.
  '/assets/img/shape/search.png': { why: 'HeroImageSlider src={slide.src}; slides array is in the same file', sites: ['components/slider/HeroImageSlider.js'] },
  '/assets/img/shape/flyer3.png': { why: 'HeroImageSlider src={slide.src}; slides array is in the same file', sites: ['components/slider/HeroImageSlider.js'] },
  // Tier 1 — inline style url(). No <img>/<Image> tag references these at all.
  '/assets/img/supporters/vanny.png': { why: 'Testimonial1 style backgroundImage; heaviest asset in the tree', sites: ['components/sections/Testimonial1.js'] },
  '/assets/img/supporters/abraham.png': { why: 'Testimonial1 style backgroundImage', sites: ['components/sections/Testimonial1.js'] },
  '/assets/img/section-bg.jpg': { why: 'Hero4/News4/Testimonial4 style backgroundImage', sites: ['components/sections/Hero4.js'] },
  // Protected — a next/image reference exists, so disk size is not the wire cost.
  '/service-details/sme-pitch-contest/pitch-2.webp': { why: '<Image> banner on the SME page', sites: ['app/service-details/sme-pitch-contest/page.tsx'] },
  '/service-details/sme-pitch-contest/pitch-3.webp': { why: '<Image> banner on the SME page', sites: ['app/service-details/sme-pitch-contest/page.tsx'] },
  '/service-details/sports/futsal-duel.webp': { why: '<Image> carousel, converted 2026-12-18', sites: ['app/service-details/sports/page.tsx'] },
  '/assets/img/about/campaign-1.webp': { why: '<Image> carousel on /about', sites: ['app/about/page.tsx'] },
  '/assets/img/about/campaign-2.webp': { why: '<Image> carousel on /about', sites: ['app/about/page.tsx'] },
  '/assets/img/about/campaign-3.webp': { why: '<Image> carousel on /about', sites: ['app/about/page.tsx'] },
  '/assets/img/landing/spotlight-worlds.webp': { why: '<Image> landing hero, converted 2026-12-18', sites: ['components/landing/Hero.tsx'] },
  '/assets/img/season-2/mansion-hero.webp': { why: '<Image> season-2 hero, converted 2026-12-18', sites: ['components/season2/SeasonHero.tsx'] },
};

/**
 * The five /services/<slug> hero banners: 3,952,547 B of raw artwork total (four of
 * the five clear the 250,000 B budget; details-1.jpg is 10,244 B) that no crawl ever fetched,
 * because `params` was read off an un-awaited Promise and all five routes answered 404.
 * Once that was fixed they became the heaviest user-facing image group on the site, and
 * every one of their seven source references lives under `src/` — outside the roots
 * raw-image-weight.spec.ts walks. They are the clearest proof that the walk list itself
 * is a blind spot, so they are pinned here rather than folded into the crawl registry.
 */
const SERVICE_BANNER_ASSETS: Record<string, { bytes: number; sites: string[] }> = {
  '/assets/img/service/top17.png': { bytes: 535_878, sites: ['src/data/services.ts'] },
  '/assets/img/service/details-1.jpg': { bytes: 10_244, sites: ['src/data/services.ts'] },
  '/assets/img/shape/stem.png': { bytes: 1_996_381, sites: ['src/data/services.ts', 'src/data/programPages.js'] },
  '/assets/img/shape/sme.png': { bytes: 1_245_569, sites: ['src/data/services.ts', 'src/data/programPages.js'] },
  '/assets/img/shape/ring.png': { bytes: 164_475, sites: ['src/data/services.ts'] },
};

/** Assets whose only references are url() — an `<img>` census sees none of them. */
const URL_ONLY_REFERENCES = [
  '/assets/img/supporters/vanny.png',
  '/assets/img/supporters/abraham.png',
  '/assets/img/section-bg.jpg',
];

/**
 * Must never be filed as a bare-`<img>` reference. app/sponsor/page.tsx writes the
 * word `<img>` three times inside the block-comment rationale for its conversions,
 * and every mention is the bare word with no src attribute, so the tag scan skips it
 * whether comments are masked or not. This is a regression pin on how the asset is
 * attributed — through `<Image>`, not a raw tag — not the mask's proof; the mask has a
 * synthetic test of its own.
 */
const COMMENT_PROSE_GUARD = '/assets/img/slider/sponsor1.png';

type Ref = { kind: string; file: string; line: number; expr: string; bytes: number };

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(p, out);
    else if (/\.(jsx?|tsx?|css)$/.test(entry.name)) out.push(p);
  }
  return out;
}

/** Blank /* … *\/ runs in place, keeping every byte offset and line number. */
function maskBlockComments(text: string): string {
  const chars = text.split('');
  const blank = (from: number, to: number) => {
    for (let j = from; j < to; j += 1) if (chars[j] !== '\n') chars[j] = ' ';
  };
  let i = 0;
  let quote: string | null = null;
  while (i < text.length) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i += 2;
      else if (c === quote) quote = null;
      else i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      i += 1;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    i += 1;
  }
  return chars.join('');
}

/** Quote/brace-aware scan forward from an index, returning the inner text. */
function matchBlock(text: string, i: number, open: string, close: string): string | null {
  let depth = 0;
  let quote: string | null = null;
  for (let j = i; j < text.length; j += 1) {
    const c = text[j];
    if (quote) {
      if (c === '\\') j += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === open) depth += 1;
    else if (c === close) {
      depth -= 1;
      if (depth === 0) return text.slice(i + 1, j);
    }
  }
  return null;
}

const norm = (p: string) => (p.startsWith('/') ? p : `/${p}`);

function diskBytes(rel: string): number | null {
  const abs = join(PUBLIC_DIR, rel);
  return existsSync(abs) && statSync(abs).isFile() ? statSync(abs).size : null;
}

/** Repo-wide `const NAME = 'literal'` map, then a fixed point over template literals. */
function buildConstants(texts: Map<string, string>): Map<string, string> {
  const map = new Map<string, string>();
  const DECL = /\b(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*('([^'\n]*)'|"([^"\n]*)")/g;
  for (const text of texts.values()) {
    for (const m of text.matchAll(DECL)) map.set(m[1], m[3] !== undefined ? m[3] : m[4]);
  }
  const TDECL = /\b(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*`([^`\n]*)`/g;
  for (let pass = 0; pass < 3; pass += 1) {
    let changed = false;
    for (const text of texts.values()) {
      for (const m of text.matchAll(TDECL)) {
        if (!m[2].includes('${') && !map.has(m[1])) {
          map.set(m[1], m[2]);
          changed = true;
        }
      }
      for (const m of text.matchAll(TDECL)) {
        const prev = map.get(m[1]);
        const resolved = m[2].replace(/\$\{(\w+)\}/g, (s, n) => (map.has(n) ? String(map.get(n)) : s));
        if (!resolved.includes('${') && resolved !== prev) {
          map.set(m[1], resolved);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return map;
}

/** Values of `{ key: 'value' }` fields inside one file — Tier-1 evidence. */
function fieldValues(text: string, key: string): string[] {
  const re = new RegExp(`\\b${key}\\s*:\\s*['"\`]([^'"\`\n]{1,140})['"\`]`, 'g');
  return [...text.matchAll(re)].map((m) => m[1]);
}

/** Resolve one src expression to the public/ paths provably reachable from this file. */
function resolveExpr(expr: string, text: string, CONST: Map<string, string>): string[] {
  const out = new Set<string>();
  const trimmed = expr.trim();

  const bare = /^[A-Za-z_$][\w$]*$/.exec(trimmed);
  if (bare && CONST.has(bare[0])) {
    const v = norm(String(CONST.get(bare[0])));
    if (IMG_EXT.test(v)) out.add(v);
  }

  // Template literal: split into literal runs and holes, then expand each hole with
  // the values this file actually assigns. Needed for the two shapes the crawl proved:
  //   `${LANDING_IMG}/spotlight-worlds.webp`  — hole is a prefix constant
  //   `/assets/img/about/${slide.src}.webp`   — hole is a same-file row field
  const tmpl = /^`([\s\S]*)`$/.exec(trimmed);
  if (tmpl) {
    const parts: Array<{ lit: string } | { hole: string }> = [];
    let rest = tmpl[1];
    for (;;) {
      const dollar = rest.indexOf('${');
      if (dollar < 0) {
        parts.push({ lit: rest });
        break;
      }
      parts.push({ lit: rest.slice(0, dollar) });
      const inner = matchBlock(rest, dollar + 1, '{', '}');
      if (inner === null) break;
      parts.push({ hole: inner });
      // inner excludes the braces, so the char after `}` is dollar + 2 + inner + 1
      rest = rest.slice(dollar + inner.length + 3);
    }
    let combos: string[] = [''];
    for (const part of parts) {
      const next: string[] = [];
      if ('lit' in part) {
        for (const c of combos) next.push(c + part.lit);
      } else {
        const cands = new Set<string>();
        const ident = /^[A-Za-z_$][\w$]*$/.exec(part.hole.trim());
        if (ident && CONST.has(ident[0])) {
          cands.add(String(CONST.get(ident[0])).replace(/^\//, ''));
        } else {
          const prop = /(?:^|\.)([A-Za-z_$][\w$]*)\s*$/.exec(part.hole)?.[1];
          if (prop) {
            for (const v of fieldValues(text, prop)) {
              cands.add(v);
              cands.add(basename(v));
              cands.add(basename(v).replace(IMG_EXT, ''));
            }
          }
        }
        for (const c of combos) for (const v of cands) next.push(c + v);
      }
      combos = next;
    }
    for (const c of combos) {
      const n = norm(c);
      if (IMG_EXT.test(n) && diskBytes(n) !== null) out.add(n);
    }
  }

  // `foo.bar` / `foo?.bar` / `current.src` — a field of that name, declared in this file.
  const prop = /([A-Za-z_$][\w$]*)\s*$/.exec(trimmed)?.[1];
  if (prop) {
    for (const v of fieldValues(text, prop)) {
      const n = norm(v);
      if (IMG_EXT.test(n) && diskBytes(n) !== null) out.add(n);
    }
  }

  // A literal written inside the expression is exact: `src={a.b || '/x.png'}` really
  // can fetch /x.png. This is how the 1,962,396 B banner2.png fallback is caught.
  for (const m of expr.matchAll(/['"`]([^'"`\n]{2,140}?\.(?:png|jpe?g|webp|avif|gif|svg))['"`]/gi)) {
    const n = norm(m[1]);
    if (diskBytes(n) !== null) out.add(n);
  }
  return [...out];
}

/** Every <img>/<Image>/url() reference to a file that exists under public/. */
type DynamicSite = { file: string; line: number; expr: string; resolved: number };
function scan(
  roots: string[],
  extra = new Map<string, string>(),
): { refs: Map<string, Ref[]>; files: number; cssFiles: number; dynamic: DynamicSite[] } {
  const files: string[] = [];
  for (const d of roots) {
    const abs = join(ROOT, d);
    if (existsSync(abs)) sourceFiles(abs, files);
  }
  // `extra` values are RAW source text and go through the same maskBlockComments call as
  // files on disk — that is what lets the synthetic masking test exercise the pipeline
  // rather than a duplicated copy of it.
  const texts = new Map<string, string>();
  for (const f of [...files, ...extra.keys()]) texts.set(f, maskBlockComments(extra.get(f) ?? readFileSync(f, 'utf8')));
  const CONST = buildConstants(texts);
  const refs = new Map<string, Ref[]>();
  const dynamic: DynamicSite[] = [];
  const add = (p: string, kind: string, file: string, line: number, expr: string) => {
    const bytes = diskBytes(p);
    if (bytes === null) return;
    const list = refs.get(p) ?? [];
    list.push({ kind, file: relative(ROOT, file), line, expr: expr.replace(/\s+/g, ' ').slice(0, 90), bytes });
    refs.set(p, list);
  };

  let cssFiles = 0;
  for (const file of texts.keys()) {
    const text = texts.get(file) as string;
    const lineAt = (i: number) => text.slice(0, i).split('\n').length;

    if (file.endsWith('.css')) {
      cssFiles += 1;
      for (const m of text.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
        const u = m[1].split('?')[0];
        if (IMG_EXT.test(u) && !u.startsWith('data:')) add(norm(u), 'css-url', file, lineAt(m.index), m[0]);
      }
      continue;
    }

    // Brace-aware tag extraction: a `src={{ a: 1 }}` must not end the tag at its first
    // `>`. No `s` flag — [^>]/[\s\S] already span lines and tsconfig target ES2017
    // rejects dotAll (TS1501).
    for (const m of text.matchAll(/<(img|Image)\b/g)) {
      let tagEnd = -1;
      let depth = 0;
      let quote: string | null = null;
      for (let j = m.index + m[0].length; j < text.length; j += 1) {
        const c = text[j];
        if (quote) {
          if (c === '\\') j += 1;
          else if (c === quote) quote = null;
          continue;
        }
        if (c === '"' || c === "'" || c === '`') quote = c;
        else if (c === '{') depth += 1;
        else if (c === '}') depth -= 1;
        else if (c === '>' && depth === 0) {
          tagEnd = j;
          break;
        }
      }
      if (tagEnd < 0) continue;
      const tag = text.slice(m.index, tagEnd + 1);
      const at = tag.search(/\bsrc\s*=/);
      if (at < 0) continue;
      const valStart = tag.indexOf('=', at) + 1;
      const raw = tag.slice(valStart).trim();
      const kind = `${m[1]}-src`;
      if (raw[0] === '{') {
        const expr = matchBlock(tag, valStart + raw.indexOf('{'), '{', '}');
        if (expr === null) continue;
        const hits = resolveExpr(expr, text, CONST);
        // Census of the shape a static-src guard cannot see, counted inside the shipped
        // scan rather than in a scratch script, so any number quoted from it describes
        // the code that actually runs in CI.
        dynamic.push({
          file: relative(ROOT, file),
          line: lineAt(m.index),
          expr: expr.replace(/\s+/g, ' ').slice(0, 70),
          resolved: hits.length,
        });
        for (const p of hits) add(p, kind, file, lineAt(m.index), expr);
      } else {
        const lit = /^['"`]([^'"`]+)['"`]/.exec(raw);
        if (lit && IMG_EXT.test(lit[1])) add(norm(lit[1]), kind, file, lineAt(m.index), lit[1]);
      }
      const ss = /\bsrcSet\s*=\s*"([^"]*)"/.exec(tag);
      if (ss) {
        for (const c of ss[1].split(',')) {
          const u = c.trim().split(/\s+/)[0];
          if (u && IMG_EXT.test(u)) add(norm(u), `${kind}-srcset`, file, lineAt(m.index), u);
        }
      }
    }

    // A path literal anywhere in the file, including the data modules: the five
    // /services/<slug> banners are declared as `bannerImage: '/assets/img/…'` in
    // src/data/services.ts and nowhere else in the tree, so without this sweep a
    // heavy asset reached through a data field has no reference for the scanner to
    // find. Duplicates are fine — the kind separates a mention from a tag.
    for (const m of text.matchAll(/['"`]([^'"`\n${}]{2,140}?\.(?:png|jpe?g|webp|avif|gif|svg))['"`]/gi)) {
      const n = norm(m[1]);
      if (diskBytes(n) !== null) add(n, 'path-literal', file, lineAt(m.index), m[1]);
    }

    // inline style={{ backgroundImage: 'url("…")' }} — the only way vanny.png is referenced.
    for (const m of text.matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/g)) {
      const u = m[1].split('?')[0];
      if (IMG_EXT.test(u) && !u.startsWith('data:')) add(norm(u), 'inline-url', file, lineAt(m.index), m[0]);
    }

    // <source srcSet=…> and <link rel=preload href=…>
    for (const m of text.matchAll(/<(source|link)\b[^>]*>/g)) {
      for (const attr of ['srcSet', 'href']) {
        const mm = new RegExp(`\\b${attr}\\s*=\\s*"([^"]*)"`, 'i').exec(m[0]);
        if (!mm) continue;
        for (const c of mm[1].split(',')) {
          const u = c.trim().split(/\s+/)[0];
          if (u && IMG_EXT.test(u)) add(norm(u), `${m[1]}-${attr}`, file, lineAt(m.index), u);
        }
      }
    }
  }
  return { refs, files: files.length, cssFiles, dynamic };
}

// Both scans at module scope, like the sibling spec's next.config import: each walk is
// ~1,300 files and a measured 5,981 ms when run inside a test, which exceeds vitest's
// 5 s testTimeout. Module load is not bounded by it, so a slow machine cannot turn this
// guard into a flake.
const full = scan(WALK_ROOTS);
const twoRoot = scan(OTHER_GUARD_ROOTS);
const overBudget = new Map<string, Ref[]>();
for (const [p, list] of full.refs) {
  if (list.some((r) => r.bytes > RAW_IMG_BYTE_BUDGET)) overBudget.set(p, list);
}
const kindsOf = (p: string) => new Set((overBudget.get(p) ?? []).map((r) => r.kind.replace(/-srcset$/, '')));

describe('heavy-asset reference registry', () => {
  it('scans all three source roots and the stylesheets (an empty walk passes everything)', () => {
    // Measured 2026-12-18: 1,289 files, 18 .css, 261 distinct refs, 27 over budget.
    expect(full.files, 'files walked').toBeGreaterThan(1200);
    expect(full.cssFiles, 'css files walked — the <img>-only guard reads none').toBeGreaterThan(10);
    expect(full.refs.size, 'distinct image refs').toBeGreaterThan(240);
    expect(overBudget.size, 'over-budget refs').toBeGreaterThanOrEqual(Object.keys(CRAWLED_HEAVY).length);
    console.log(
      `[raw-image-reference] files=${full.files} css=${full.cssFiles} refs=${full.refs.size} overBudget=${overBudget.size}`,
    );
  });

  it('reports the dynamic-src population the Tier-1 rule can and cannot resolve', () => {
    const sites = full.dynamic;
    const resolved = sites.filter((d) => d.resolved > 0);
    console.log(
      `[raw-image-reference] dynamic-src sites=${sites.length} files=${new Set(sites.map((d) => d.file)).size} resolved=${resolved.length} unresolved=${sites.length - resolved.length}`,
    );
    // A floor, not a ceiling: the claim worth pinning is that the scan sees the shape at
    // all, and that same-file resolution really lands on the sites the crawl proved
    // (search.png and flyer3.png arrive through HeroImageSlider's src={slide.src}).
    expect(sites.length, 'dynamic src sites seen').toBeGreaterThan(20);
    expect(resolved.map((d) => `${d.file}:${d.line}`)).toContain('components/slider/HeroImageSlider.js:35');
    // The honest limit of the same-file rule: PhotoBand renders src={current.src} over a
    // `photos` prop, so nothing resolves and its weight stays unexplained by source.
    const band = sites.filter((d) => d.file === 'components/season2/PhotoBand.tsx');
    expect(band.length, 'PhotoBand tag not seen by the scan').toBeGreaterThan(0);
    expect(band.every((d) => d.resolved === 0), 'a prop-fed src must not resolve same-file literals').toBe(true);
  });

  it('accounts for every heavy asset the 87-route crawl actually downloaded', () => {
    const unexplained = Object.keys(CRAWLED_HEAVY).filter((p) => !full.refs.has(p));
    expect(unexplained, `crawled assets with no source reference: ${unexplained.join(', ')}`).toEqual([]);
  });

  it('finds each crawled asset in the file its registry entry names', () => {
    // Pins the prose: an entry may not claim a site the scanner does not read.
    const mismatches: string[] = [];
    for (const [p, v] of Object.entries(CRAWLED_HEAVY)) {
      const seen = [...new Set((full.refs.get(p) ?? []).map((r) => r.file))];
      if (!v.sites.some((site) => seen.includes(site))) {
        mismatches.push(`${p}: registry says ${v.sites.join('/')}, scanner sees ${seen.join('/') || 'nothing'}`);
      }
    }
    expect(mismatches, mismatches.join('\n')).toEqual([]);
  });

  it('names the assets no <img> tag references, so the tag census cannot see them', () => {
    for (const p of URL_ONLY_REFERENCES) {
      expect(full.refs.has(p), `${p} vanished from the reference scan entirely`).toBe(true);
      const tagRefs = (full.refs.get(p) ?? []).filter((r) => r.kind === 'img-src' || r.kind === 'Image-src');
      expect(tagRefs.map((r) => `${r.file}:${r.line}`), `${p} is now reached by a tag as well`).toEqual([]);
      expect([...kindsOf(p)], `${p} should be reached through url()`).toContain('inline-url');
    }
    // The heaviest image in the tree is one of them: 3,791,417 B, and the raw-<img>
    // weight budget reports zero for it because it never appears in an <img> tag.
    expect(diskBytes('/assets/img/supporters/vanny.png'), 'vanny.png').toBeGreaterThan(3_000_000);
  });

  it('masks block comments in the scan pipeline itself, on a synthetic source', () => {
    // The repo has no commented-out image reference today, so no assertion over live
    // files can prove the mask does anything (measured 2026-12-19: blanking every
    // block comment removes 0 of the 1,289 files' tag, url(), or path-literal
    // matches). A synthetic source run through the same code path does prove it:
    // mutant M-A in /tmp/mut-ref.mjs drops the maskBlockComments call inside scan and
    // this test is the only one that goes red.
    //
    // Both halves are needed. Without the second assertion this test would also pass
    // on a scan that found nothing at all.
    const probe = join(ROOT, 'app', '__mask_probe__.tsx');
    const sample = [
      'export const Probe = () => (',
      '  <div>',
      '    {/* the old <img src="/assets/img/supporters/vanny.png"> was 3,791,417 B */}',
      '    <img src="/assets/img/cta.png" alt="cta" />',
      '  </div>',
      ');',
    ].join('\n');
    const idx = scan([], new Map([[probe, sample]]));
    expect(
      [...idx.refs.keys()].sort(),
      'a <img src> inside a block comment was filed as a live reference',
    ).toEqual(['/assets/img/cta.png']);
    const live = (idx.refs.get('/assets/img/cta.png') ?? []).filter((r) => r.kind === 'img-src');
    expect(live.length, 'the un-commented tag must still be scanned — proves the fixture reached the scanner').toBe(1);
    expect(live[0].file, 'synthetic path must stay out of public/ resolution').toBe('app/__mask_probe__.tsx');
  });

  it('attributes the sponsor hero to its <Image> reference, never to a bare img tag', () => {
    const raw = (full.refs.get(COMMENT_PROSE_GUARD) ?? []).filter((r) => r.kind === 'img-src');
    expect(
      raw.map((r) => `${r.file}:${r.line} ${r.expr}`),
      'app/sponsor/page.tsx mentions the word <img> three times in prose; none of them is a tag with a src',
    ).toEqual([]);
    // …and the asset is still accounted for, through the tag that really references it.
    expect([...kindsOf(COMMENT_PROSE_GUARD)], 'sponsor1.png should still be seen via <Image>').toContain('Image-src');
  });

  it('sees the five /services banners only because src/ is in the walk list', () => {
    const missed = Object.keys(SERVICE_BANNER_ASSETS).filter((p) => twoRoot.refs.has(p));
    expect(missed, `a two-root walk unexpectedly finds these: ${missed.join(', ')}`).toEqual([]);
    for (const [p, v] of Object.entries(SERVICE_BANNER_ASSETS)) {
      const seen = [...new Set((full.refs.get(p) ?? []).map((r) => r.file))];
      expect(seen.length, `${p} is referenced nowhere in the tree`).toBeGreaterThan(0);
      for (const site of v.sites) {
        expect(seen, `${p} should be declared in ${site}`).toContain(site);
      }
    }
    // Sum pinned from the raw files: 535,878 + 10,244 + 1,996,381 + 1,245,569 + 164,475.
    expect(Object.values(SERVICE_BANNER_ASSETS).reduce((s, v) => s + v.bytes, 0)).toBe(3_952_547);
  });

  it('keeps every registry entry live, so exemptions cannot rot', () => {
    for (const [p, v] of Object.entries(CRAWLED_HEAVY)) {
      const bytes = diskBytes(p);
      expect(bytes, `${p} is missing from public/`).not.toBeNull();
      expect((bytes as number) > RAW_IMG_BYTE_BUDGET, `${p} is no longer over budget: ${bytes} B`).toBe(true);
      expect(v.why.length, `${p} has no reason`).toBeGreaterThan(20);
    }
  });

  it('bounds the over-budget weight reachable through a Tier-1 bare img src', () => {
    const tier1 = [...overBudget.entries()].filter(([, list]) => list.some((r) => r.kind === 'img-src'));
    const total = tier1.reduce((s, [, list]) => s + Math.max(...list.map((r) => r.bytes)), 0);
    console.log(`[raw-image-reference] Tier-1 bare-img assets=${tier1.length} total=${total.toLocaleString('en-US')} B`);
    // Measured 2026-12-18: these 9 assets, 14,424,889 B on disk. What this list pins
    // is over-approximation in the *excusing* direction. A repo-wide same-field guess
    // would add webps that are only ever fetched through <Image> (pitch-2, pitch-3,
    // futsal-duel), because PhotoBand's prop-fed src={current.src} would then match
    // every `src:` literal in the tree. The masking test holds the other half: a
    // commented-out tag must not join this list either.
    expect(tier1.map(([p]) => p).sort()).toEqual([
      '/assets/img/cta.png',
      '/assets/img/film-academy/hero.png',
      '/assets/img/film-academy/on-set.jpg',
      '/assets/img/shape/attempt.png',
      '/assets/img/shape/banner2.png',
      '/assets/img/shape/flyer3.png',
      '/assets/img/shape/search.png',
      '/assets/img/shape/visit.png',
      '/assets/img/supporters/larry.jpg',
    ]);
    expect(total, 'Tier-1 bare-img on-disk weight').toBeLessThan(16_000_000);
  });
});
