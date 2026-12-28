/**
 * Public-asset cache policy contract.
 *
 * Measured 2026-12-18 with `curl -I` on both production surfaces:
 *
 *   frontend-web-production-9259.up.railway.app /assets/img/faq/season1-7.png
 *     → Cache-Control: public, max-age=0            (Next's documented default)
 *   www.spotlightng.com                          /assets/img/faq/season1-7.png
 *     → Cache-Control: public, max-age=604800       (added by the edge, not the app)
 *
 * So the same build re-downloads ~77 MB of /public images and webfonts on every
 * navigation on one plane and caches them for a week on the other. The policy
 * lives in asset-cache.config.mjs — the same reason security-headers.config.mjs
 * exists — so the rule is testable without importing next.config.mjs, which
 * pulls in @sentry/nextjs/config.
 *
 * The shape that matters is that a long max-age may ONLY cover paths with no app
 * route behind them. `public/service-details/` holds 31 images and `app/
 * service-details/` holds real pages, under the SAME first segment
 * (/service-details/stem-contest is both a page and a directory), so that entry
 * has to be extension-scoped or it would cache HTML.
 */
import { describe, it, expect } from 'vitest';

import {
  ASSET_CACHE_MAX_AGE,
  CACHEABLE_IMAGE_EXTENSIONS,
  buildAssetCacheHeaders,
} from '../../../asset-cache.config.mjs';

const bySource = Object.fromEntries(
  buildAssetCacheHeaders().map((entry) => [entry.source, entry.headers]),
);

function cacheControl(source: string): string | undefined {
  return bySource[source]?.find((h) => h.key === 'Cache-Control')?.value;
}

/** Next anchors the pattern of a named param, so `^…$` is what it compiles to. */
function patternOf(source: string): RegExp {
  const m = /:file\((.+)\)$/.exec(source);
  if (!m) throw new Error(`no :file(...) pattern in ${source}`);
  return new RegExp(`^${m[1]}$`);
}

describe('public asset cache policy', () => {
  it('caches the whole /assets prefix for the edge-proven week', () => {
    expect(ASSET_CACHE_MAX_AGE).toBe(604800);
    expect(cacheControl('/assets/:path*')).toBe(`public, max-age=${ASSET_CACHE_MAX_AGE}`);
  });

  it('caches /icons too, which is only ever static files', () => {
    expect(cacheControl('/icons/:path*')).toBe(`public, max-age=${ASSET_CACHE_MAX_AGE}`);
  });

  it('has no prefix rule for /service-details, where pages and images share a prefix', () => {
    expect(bySource['/service-details/:path*']).toBeUndefined();
  });

  it('scoped the /service-details rule to image extensions only', () => {
    const sources = Object.keys(bySource).filter((s) => s.startsWith('/service-details/'));
    expect(sources).toHaveLength(1);
    const re = patternOf(sources[0]);
    for (const file of [
      'photo-robot.webp',
      'slider-dstv.jpeg',
      'supporters-ay.jpg',
      'hero-rack.png',
      'team.ico',
    ]) {
      expect(re.test(`/service-details/stem-contest/${file}`), file).toBe(true);
    }
    // the pages that live under the same prefix, and the bare directory route
    for (const path of [
      '/service-details/stem-contest',
      '/service-details/sports',
      '/service-details/film-academy',
      '/service-details/reality-tv-show',
      '/service-details/',
    ]) {
      expect(re.test(path), path).toBe(false);
    }
  });

  it('lists every extension the crawl actually fetched from public/', () => {
    // public/ holds only these; a new type would otherwise ship silently uncached.
    expect([...CACHEABLE_IMAGE_EXTENSIONS].sort()).toEqual(
      ['avif', 'gif', 'ico', 'jpeg', 'jpg', 'png', 'svg', 'webp'].sort(),
    );
  });

  it('emits exactly the three rules, so the loops below are not vacuous', () => {
    expect(Object.keys(bySource).sort()).toEqual([
      '/assets/:path*',
      '/icons/:path*',
      Object.keys(bySource).find((s) => s.startsWith('/service-details/')),
    ].sort());
    expect(Object.keys(bySource)).toHaveLength(3);
  });

  it('never emits a Set-Cookie-visible private directive', () => {
    for (const headers of Object.values(bySource)) {
      expect(cacheControlFor(headers)).toContain('public');
      expect(cacheControlFor(headers)).not.toMatch(/private|no-store/);
    }
  });
});

function cacheControlFor(headers: Array<{ key: string; value: string }>) {
  return headers.find((h) => h.key === 'Cache-Control')?.value ?? '';
}
