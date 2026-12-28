/**
 * Public-asset caching policy.
 *
 * Why this file exists: the same build answers with two different cache policies
 * depending on which plane is in front of it. Measured with `curl -I` on
 * 2026-12-18 against `/assets/img/faq/season1-7.png` (5,582,529 B):
 *
 *   https://frontend-web-production-9259.up.railway.app → public, max-age=0
 *   https://www.spotlightng.com                         → public, max-age=604800
 *
 * `max-age=0` is Next's documented default for files served out of `public/`; the
 * week on the cPanel side is added by LiteSpeed, not by this app. The consequence
 * is that a returning visitor on the Railway plane re-downloads the ~77 MB of
 * images and webfonts under /app/public on every navigation, while the other
 * plane caches them for a week and has not shown a staleness problem. This module
 * makes the app itself state that policy, so both planes agree regardless of what
 * the edge does.
 *
 * The value is deliberately the number the second production surface already
 * sends rather than a new one. The cost of a week is real: `/public` files are
 * path-stable (no content hash in the name), so an admin who replaces
 * `assets/img/slider/sponsor1.png` in place leaves returning visitors on the old
 * logo for up to seven days. Filenames must not be reused for different art
 * while this rule is in force.
 *
 * Scope is the part that needs care. `app/` has no `assets` or `icons` route, so
 * those two prefixes are pure static files and can take a blanket rule.
 * `/service-details/` cannot: `public/service-details/` holds 31 images while
 * `app/service-details/` holds real pages, and they share the first segment —
 * `/service-details/stem-contest` is simultaneously a page and a directory. That
 * entry is therefore extension-scoped, or it would put HTML on a week cache.
 *
 * Tested by tests/unit/config/asset-cache.spec.ts. Because a path-to-regexp that
 * silently matches nothing still passes a unit test, the rule is also proven live
 * with `curl -I` against the built container on both sides: an image under
 * /service-details/ must get the header, the page at the same prefix must not.
 */

/** Seven days — the value www.spotlightng.com already serves for these files. */
export const ASSET_CACHE_MAX_AGE = 604800;

/** Every raster/vector extension present under frontend-web/public today. */
export const CACHEABLE_IMAGE_EXTENSIONS = ['webp', 'jpeg', 'jpg', 'png', 'avif', 'gif', 'svg', 'ico'];

const IMAGE_PATTERN = `.+\\.(?:${CACHEABLE_IMAGE_EXTENSIONS.join('|')})`;

function cacheHeader(maxAge) {
  return [{ key: 'Cache-Control', value: `public, max-age=${maxAge}` }];
}

/**
 * Entries for next.config.mjs `headers()`. Order is not significant; Next applies
 * every matching rule, and these three prefixes are disjoint.
 */
export function buildAssetCacheHeaders({ maxAge = ASSET_CACHE_MAX_AGE } = {}) {
  return [
    { source: '/assets/:path*', headers: cacheHeader(maxAge) },
    { source: '/icons/:path*', headers: cacheHeader(maxAge) },
    // Pages and images share this prefix — see the module note.
    { source: `/service-details/:file(${IMAGE_PATTERN})`, headers: cacheHeader(maxAge) },
  ];
}
