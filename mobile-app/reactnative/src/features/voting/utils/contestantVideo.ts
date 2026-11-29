// The contestant's uploaded video profile, from the wire value to something a
// phone can point a player at.
//
// Same posture the picture keeps: `contestants.video_url` is not an address. It is
// the registration upload response, that response's private preview route, a bare
// object key, or a URL an admin pasted. `backend/internal/connect/voting/contestant_video.go`
// sorts those
// out and hands clients frontend-web's reader — `/api/v1/contestants/<id>/video` —
// because that is the plane holding the bytes (R2 when it has credentials, its own
// disk otherwise) and, unlike a photo, the plane that answers a player's `Range`
// requests with slices. What reaches the phone is therefore one of:
//
//   https://<web origin>/api/v1/contestants/<id>/video   deployment has a media base
//   /api/v1/contestants/<id>/video                       …and has not
//   https://external.example/clip.mp4                    admin pasted one
//   ''                                                   nothing playable
//
// The root-relative shape is the one that fails silently: a `<video>` pointed at it
// resolves against whatever origin the bundle is on — the Metro server on a device —
// so the voter sees a player that never loads and no error anywhere. Hence the phone
// glues on its own origin, and refuses anything that is still a key rather than a URL.
//
// Video adds one thing a photo never needed: not every loadable address is a file.
// A pasted YouTube watch page is a real URL that a `<video>` element cannot open, so
// the source carries a kind and the player picks its shell from it — the same
// embed form `src/features/filmAcademy/youtube.ts` already derives for lessons.

import { youtubeEmbedUrl } from '@/features/filmAcademy/youtube';
import { absolutise, isAbsoluteUrl, isPlayableHttpUrl } from '@/features/openmic/absolute-url';

/**
 * A wire video value → an address a player can be aimed at, or `undefined` when
 * there is nothing to play.
 *
 * `origin` is the web origin this device can reach (`appOrigin()` from
 * `@/features/openmic/media`, which rewrites loopback to the Metro host — a phone's
 * `localhost` is the phone). It is passed in, not read here, so the rule stays pure
 * and `node --test` can pin it; `media.ts` needs expo-constants and cannot load
 * under the unit runner.
 */
export function contestantVideoUri(
  value: string | null | undefined,
  origin: string,
): string | undefined {
  return resolveReaderAddress(value, origin);
}

/**
 * The rule underneath that, stated once because the photo arrives in the same shape.
 *
 * Every media column this product resolves through frontend-web answers with either
 * an absolute reader URL or the same path root-relative, so gluing on the origin and
 * allowlisting the scheme is one rule with two subjects, not two rules. A caller
 * naming the subject (`contestantVideoUri` above, or the picture's poster still below)
 * reads better than a caller passing a flag.
 */
export function resolveReaderAddress(
  value: string | null | undefined,
  origin: string,
): string | undefined {
  const stored = String(value ?? '').trim();
  if (!stored) return undefined;
  // An object key or an upload blob is not a location. Gluing the origin onto a
  // `registration/…` key would invent a route no plane serves; the reader URL is
  // the API's to mint, and it already declined when it had nothing to hand out.
  if (!isAbsoluteUrl(stored) && !stored.startsWith('/')) return undefined;
  const uri = absolutise(origin, stored);
  // Allowlist, not denylist: `javascript:`, `file:` and `data:` in a column that
  // any applicant could once write must never reach a native player.
  return uri && isPlayableHttpUrl(uri) ? uri : undefined;
}

/**
 * `file` is a clip the player loads directly; `embed` is a page (YouTube) that has
 * to be framed, because no `<video>` element can open a watch URL.
 */
export type ContestantVideoSource =
  | { kind: 'file'; uri: string }
  | { kind: 'embed'; uri: string };

/** Hosts `youtube.ts` speaks for, used to rule a non-video YouTube link out. */
const YOUTUBE_HOST_RE = /^(?:www\.|m\.)?(?:youtu\.be|youtube\.com|youtube-nocookie\.com)$/i;

/**
 * The two rules in one call: resolve the address, then choose the shell.
 *
 * `''`, a raw key, an unreadable blob and a non-http scheme all come back `null`,
 * which is the screen's signal to draw no player at all.
 */
export function contestantVideoSource(
  value: string | null | undefined,
  origin: string,
): ContestantVideoSource | null {
  const uri = contestantVideoUri(value, origin);
  if (!uri) return null;
  const embed = youtubeEmbedUrl(uri);
  if (embed) return { kind: 'embed', uri: embed };
  // A YouTube address with no video in it — a channel, a search, a playlist the id
  // rules rejected — is a page, and a `<video>` pointed at a page shows a dead box.
  // The one host we can recognise is the one we can rule out, so it draws no player
  // rather than a broken one.
  try {
    if (YOUTUBE_HOST_RE.test(new URL(uri).hostname)) return null;
  } catch {
    // Not parseable as a URL: `isPlayableHttpUrl` already cleared the scheme, and
    // anything else is somebody else's file server.
  }
  return { kind: 'file', uri };
}

/**
 * Attribute-context escaping for the injected document.
 *
 * The address is interpolated into an HTML attribute, and a presigned redirect
 * target carries `&` legally — without the entity the parser ends the attribute at
 * the first `&x`, and a value containing a quote would close it and let the rest of
 * the string write new attributes into the page.
 */
function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * The page the native player loads for a direct clip.
 *
 * `playsinline` (plus the WebKit and Android WebView spellings) is the whole point:
 * without it a tap hands the clip to the system full-screen player, or to the
 * browser, which is the "leaves the app" behaviour this component exists to remove.
 * `controlslist="nodownload"` keeps the stock menu from offering to save a file whose
 * address is a short-lived signed redirect, and `preload="metadata"` means a profile
 * someone scrolls past costs the voter a header fetch, not a clip.
 */
export function videoPlayerDocument(src: string, poster?: string): string {
  const safeSrc = escapeHtmlAttribute(src);
  const posterAttr = poster ? ` poster="${escapeHtmlAttribute(poster)}"` : '';
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">',
    '<style>html,body{margin:0;padding:0;background:#000;height:100%}',
    'video{width:100%;height:100vh;object-fit:contain;background:#000;outline:none}</style>',
    '</head>',
    '<body>',
    `<video src="${safeSrc}"${posterAttr} controls playsinline webkit-playsinline x5-playsinline preload="metadata" controlslist="nodownload"></video>`,
    '</body>',
    '</html>',
  ].join('');
}
