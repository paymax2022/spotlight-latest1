// One rule for every contestant picture this app draws.
//
// The stored `contestants.photo_url` is not an address a phone can open: it is the
// registration upload response, that response's private preview route, or a pasted
// external URL. Resolving those shapes is the API's job, and it does it in
// `backend/internal/connect/voting/contestant_photo.go` by naming frontend-web's
// reader (`/api/v1/contestants/<id>/photo`) — the plane that holds the bytes, bucket
// or its own disk. Every read of the column in the voting package leaves through that
// one seam: the roster and the voter's receipts since #1172, the winners list and the
// stage roster since #1193. What reaches the phone is therefore one of:
//
//   https://<web origin>/api/v1/contestants/<id>/photo   deployment has a media base
//   /api/v1/contestants/<id>/photo                       …and has not
//   https://external.example/a.jpg                       admin pasted one
//   ''                                                   nothing renderable
//
// The second shape is the one that silently produces a blank hero: handed to
// `<Image source={{uri}}>` as-is it resolves against the bundle's own origin, which
// serves JS, not JPEGs. Same defect class the song URL beside it already avoids by
// going through `mediaUrl()`, and the same fix — the reader adds its origin, and so
// does whoever reads a path.
//
// `''` and a value that is neither a URL nor a root-relative path (a raw
// `registration/<id>/…` key, a half-written upload blob) resolve to `undefined`, and
// `undefined` is the screen's signal to draw its initials placeholder. A broken image
// is not a valid answer to "what does this contestant look like"; the placeholder is.
// Since #1193 no voting endpoint should hand out that blob shape at all, because the
// server refuses it at the read — so this branch is a fence rather than an expected
// path. If it starts producing placeholders again, the regression is an unwired
// `photo_url` read in Go, not a hole in this helper.

import { absolutise, isAbsoluteUrl, isPlayableHttpUrl } from '@/features/openmic/absolute-url';

/**
 * A wire photo value → a URL `<Image>` can load, or `undefined` for the placeholder.
 *
 * `origin` is the web app origin this device can reach — `appOrigin()` from
 * `@/features/openmic/media`, which already rewrites loopback to the Metro host so a
 * handset is not sent to its own `localhost`. Passed in rather than read here keeps
 * the rule pure, so `node --test` can pin it: `@/features/openmic/media` needs
 * expo-constants and cannot load under the unit runner.
 */
export function contestantPhotoUri(
  value: string | null | undefined,
  origin: string,
): string | undefined {
  const stored = String(value ?? '').trim();
  if (!stored) return undefined;
  // An object key or an upload blob is not a location. Gluing the origin onto a
  // `registration/…` key would invent a route no plane serves and hide the reason
  // the row has no picture.
  if (!isAbsoluteUrl(stored) && !stored.startsWith('/')) return undefined;
  const uri = absolutise(origin, stored);
  return uri && isPlayableHttpUrl(uri) ? uri : undefined;
}

/**
 * Whether a picture slot should draw its image, given the address it last failed on.
 *
 * The other half of the contract above: `contestantPhotoUri` says whether the wire
 * value is loadable in principle, and this says whether THIS slot should still try
 * after a load has already failed. Failure is remembered as the uri rather than as a
 * boolean so that a re-sorted leaderboard, or a navigation that hands the same
 * mounted instance a different contestant, retries instead of keeping the previous
 * person's failure.
 *
 * It lives here for the same reason as the resolver: the component that uses it
 * imports `react-native` and cannot load under `node --test`, and the retry rule is
 * the part of this feature a regression actually breaks silently — a 404 from the
 * reader otherwise leaves an empty circle with no error anywhere to report.
 */
export function shouldDrawPhoto(
  uri: string | undefined,
  failedUri: string | null,
): boolean {
  return !!uri && uri !== failedUri;
}
