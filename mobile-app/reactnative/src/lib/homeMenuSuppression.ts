/**
 * Which routes the global home-menu button is not allowed to appear on.
 *
 * `app/_layout.tsx` mounts `<HomeMenuHost/>` (src/components/HomeMenu.tsx) so that a person buried
 * four screens deep inside a module can always get back to the landing grid. On the screens before
 * sign-in that promise is empty: there is no session to return to, and the button — a white 40px
 * circle at `top: insets.top + 52, right: 20`, `zIndex: 900` — lands on top of the design instead
 * of beside it. It did exactly that on the welcome hero and on the Terms sheet, both found only by
 * looking at rendered pixels; every locator-based test stayed green because none of them was
 * looking for the button's absence.
 *
 * Written as a pure function over a pathname, rather than left inside the hook, for the same reason
 * `authRoutes.ts` exists: this repo has no component-render harness, so a rule that lives in a hook
 * can only be tested by booting a browser.
 */

/** First screen after login. `(tabs)` is a route group, so the pathname for `/(tabs)/home` is "/home". */
const HOME_PATHNAME = '/home';

/**
 * Screens where "go to the home grid" is meaningless or actively wrong: the person is not past
 * login yet, or is already standing on the destination.
 *
 * Matched on the pathname, which is why route groups do not appear — `/signup` is
 * `app/(auth)/signup.tsx`, and `/reset-code` is `app/(auth)/reset-code.tsx`.
 */
const SUPPRESSED_PATHS = new Set([
  '/',
  HOME_PATHNAME,
  '/login',
  '/signup',
  '/register',
  '/onboarding',
  '/verify-otp',
  '/forgot-password',
  '/reset-code',
  '/reset-password',
  '/module-unavailable',
  // The pre-auth landing screen. Added with the redesign: it is the first thing a signed-out
  // visitor sees, and the kit's hero has exactly one control at its top-right — "Take a tour".
  '/welcome',
]);

/**
 * Route families, for screens whose last segment is a parameter. `app/legal/[doc].tsx` renders as
 * `/legal/terms` and `/legal/privacy`, and any document added later; an exact-match set would have
 * to be edited with every new document, which is how `/legal/*` ended up unlisted in the first place.
 */
const SUPPRESSED_PREFIXES = ['/legal/'];

export function isHomeMenuSuppressed(pathname: string | undefined): boolean {
  if (!pathname) return true;
  if (SUPPRESSED_PATHS.has(pathname)) return true;
  return SUPPRESSED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}
