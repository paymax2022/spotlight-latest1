/**
 * Which screens a person with NO session is allowed to stand on.
 *
 * Kept out of app/_layout.tsx so it can be tested as a function rather than as a
 * navigation side effect, and so the rule is written once instead of being implied by
 * an inline `segments[0] === 'onboarding'` comparison.
 *
 * Two sets, deliberately separate:
 *
 *  - landing routes — the splash, the welcome screen, the onboarding carousel. Nothing
 *    here needs a session, and a person who HAS one has no business being here, so the
 *    gate sends them on to the home grid.
 *  - legal routes — the Terms and Privacy modal. Reachable in both directions: a
 *    signed-out visitor reads the Terms before accepting them, and a signed-in user
 *    re-reads them from Settings. Being a document, not a step, it must never be
 *    redirected away from.
 *
 * Collapsing the two into one "pre-auth" list is the tempting simplification and it is
 * wrong twice over: it either bounces a signed-in reader out of a modal they opened, or
 * leaves the welcome screen guarding a session it does not need.
 */

/** First segment of every screen in the landing flow. `index` is the splash route. */
const LANDING_SEGMENTS = new Set(['index', 'welcome', 'onboarding']);

/** First segment of the legal-document routes (`app/legal/[doc].tsx`). */
const LEGAL_SEGMENTS = new Set(['legal']);

/**
 * The route the person is on, as a first segment.
 *
 * `segments` is authoritative once the router has resolved. While a cold boot or a deep
 * link is still resolving it is empty, and the address bar — which is already correct at
 * that moment — is the only evidence available.
 */
function firstSegment(segments: string[], pathname: string | undefined): string {
  const settled = segments[0];
  if (typeof settled === 'string' && settled) return settled;

  const path = pathname ?? '';
  // Nothing resolved and nothing in the address bar: this is the boot frame, and the
  // boot frame is the splash. Failing open here costs one extra render of a screen the
  // next effect will redirect anyway; failing closed would bounce every cold launch
  // straight past the welcome screen.
  if (!path) return 'index';
  // A protocol-relative value ("//host/legal") names a different host, not a route in
  // this app. It must not be read as one.
  if (!path.startsWith('/') || path.startsWith('//')) return '';
  const fromUrl = path.slice(1).split('/')[0];
  // No path at all is the root, which is the splash.
  return fromUrl || 'index';
}

export function isLandingRoute(segments: string[], pathname?: string): boolean {
  return LANDING_SEGMENTS.has(firstSegment(segments, pathname));
}

export function isLegalRoute(segments: string[], pathname?: string): boolean {
  return LEGAL_SEGMENTS.has(firstSegment(segments, pathname));
}

/** True when the screen is legitimately open to someone with no session. */
export function isPreAuthRoute(segments: string[], pathname?: string): boolean {
  return isLandingRoute(segments, pathname) || isLegalRoute(segments, pathname);
}
