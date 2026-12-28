/**
 * The shared page banner must reach the browser through the image optimizer.
 *
 * `components/layout/Breadcrumb.jsx` is the banner on every route that passes a
 * `breadcrumbTitle` to `Layout`, and `Layout` is imported by 37 files under `app/`.
 * Measured with the 87-route crawl on 2026-12-18: `/assets/img/shape/banner-home.png`
 * (1,266,120 B, 1280x480) is fetched on 29 of those 87 routes, raw, because a bare
 * `<img>` gives Next nothing to optimise and nothing to size.
 *
 * The file is `.jsx`, not `.js` like the rest of the legacy theme, for exactly one
 * reason: Vite 8 transforms with oxc, which reads `ts`/`tsx`/`jsx` and refuses
 * JSX in a `.js` file — so this spec could not import it. Widening `oxc.include`
 * to `.js` was tried and only changes *which* files are visited, not how they are
 * parsed, and it also silently removed the default list, so plain `.spec.ts`
 * stopped parsing as TypeScript. The import in Layout.js is extension-less.
 *
 * Rendered through renderToStaticMarkup — vitest runs in the `node` environment
 * here, so this pins the SSR payload, which is what a first visit parses. The
 * stylesheet, not the element, owns the box: src/styles/tailwind.css:1127 sets
 * `.banner-wrapper .page-heading img { width:100%; height:100%; object-fit:cover }`
 * inside `.page-heading { aspect-ratio: 1280 / 480; max-height: 420px }`, which is
 * why an intrinsic-size `<Image>` is geometry-neutral here and why `fill` is not
 * used (`.page-heading` itself is not positioned, so absolute inset-0 would resolve
 * against `.banner-wrapper` instead).
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Breadcrumb from '../../../components/layout/Breadcrumb';

// Breadcrumb.jsx is JavaScript, so `tsc --noEmit` (allowJs) infers every destructured
// prop without a default as required; headingPadding is genuinely optional at runtime
// (Layout.js passes an undefined breadcrumbPadding) but has to be named here.
const html = (props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(Breadcrumb, { breadcrumbTitle: 'Spotlight FAQs', headingPadding: undefined, ...props }),
  );

/** The `src` of the banner <img>, decoded from the optimizer URL if there is one. */
function banner(markup: string) {
  const m = /<img[^>]*>/.exec(markup);
  if (!m) throw new Error(`no <img> in ${markup}`);
  return m[0];
}

/** The generated <link rel="preload"> block, which sits outside the banner div. */
function preloads(markup: string) {
  return markup.match(/<link[^>]*rel="preload"[^>]*>/g) ?? [];
}

/**
 * renderToStaticMarkup keeps the JSX prop casing (`srcSet`, `fetchPriority`), which
 * is not what the browser's own `outerHTML` shows — so these lookups are
 * case-insensitive. React lowercases nothing for unknown-but-serialised attributes.
 */
function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(tag);
  return m ? m[1] : null;
}

describe('Breadcrumb page banner', () => {
  it('renders exactly one banner image', () => {
    expect(html().match(/<img\b/g) ?? []).toHaveLength(1);
  });

  it('serves banner-home.png through the Next image optimizer, not raw', () => {
    const tag = banner(html());
    expect(tag).toContain('/_next/image?url=%2Fassets%2Fimg%2Fshape%2Fbanner-home.png');
    expect(tag).not.toMatch(/src="\/assets\/img\/shape\/banner-home\.png"/);
  });

  it('declares the intrinsic box so the banner cannot shift layout', () => {
    const tag = banner(html());
    // 1280x480 is the file's real size, and .page-heading repeats it as
    // aspect-ratio; a mismatch would letterbox or stretch the crop.
    expect(attr(tag, 'width')).toBe('1280');
    expect(attr(tag, 'height')).toBe('480');
  });

  it('tells the browser how wide the banner actually paints', () => {
    const tag = banner(html());
    const sizes = attr(tag, 'sizes');
    // Measured on the built container with /tmp/img-geom.mjs: the strip is
    // 1440x420 at a 1440 viewport and 390x146 at 390 — the full viewport width at
    // both, because .banner-wrapper is full-bleed and .page-heading is width:100%.
    // Stating it makes the browser pick from a width-descriptor srcset (the tag
    // below carries w=640…3840) instead of trusting a default.
    expect(sizes).toBe('100vw');
    const srcset = attr(tag, 'srcset') ?? '';
    expect(srcset, 'srcset must offer more than one derivative').toContain(',');
    // 3840 is in the srcset list but the file is 1280 wide, so the optimizer
    // answers any candidate above that with the original size.
    expect(srcset).toContain('w=1200');
  });

  it('marks the banner as an eager, high-priority fetch', () => {
    const tag = banner(html());
    // priority, not lazy: measured top of 140 px (92 px at 390) — the banner is
    // above the fold on every route that renders it, and the bare <img> it
    // replaces had no loading attribute at all, i.e. it fetched eagerly.
    expect(attr(tag, 'loading'), 'an eager image must not carry loading="lazy"').toBeNull();
    const list = preloads(html());
    expect(list, 'priority must emit an image preload link').toHaveLength(1);
    expect(list[0]).toContain('as="image"');
    expect(list[0]).toContain('banner-home.png');
    // Next 16.4.6 does NOT derive fetchpriority from `priority` — getImgProps only
    // forwards an explicit prop (node_modules/next/dist/shared/lib/get-img-props.js:465),
    // so the LCP hint has to be asked for. Without it the browser sees no
    // precedence signal once the preload and the img race each other.
    expect(attr(tag, 'fetchpriority'), 'priority alone is not enough').toBe('high');
  });

  it('keeps the alt text and the caller-supplied padding', () => {
    expect(attr(banner(html()), 'alt')).toBe('Spotlight FAQs banner');
    const padded = html({ headingPadding: '180px 0 90px' });
    expect(padded).toContain('padding:180px 0 90px');
    expect(padded).toContain('breadcrumb-wrapper banner-wrapper');
  });

  it('passes a caller className through to the wrapper', () => {
    expect(html({ className: 'style-2' })).toContain('breadcrumb-wrapper banner-wrapper style-2');
  });
});
