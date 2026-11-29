import { contentTypeForKey, readLocalUploadRange, statLocalUpload } from '@/src/lib/storage/local-uploads';
import { assertR2ObjectExists, createR2DownloadUrl, hasR2Config } from '@/src/lib/storage/r2';
import { parseByteRange, resolveByteRange } from '@/src/server/openmic/song-stream';

/**
 * Serving a contestant's uploaded video profile to voters.
 *
 * Same rule as `contestant-photo.ts`, and for the same reason: what
 * `contestants.video_url` holds is whatever the registration upload route
 * returned — the whole `{"fileName","previewUrl","storageKey"}` blob, that blob's
 * private previewUrl, a bare key, or a URL the applicant pasted. None of the
 * upload forms renders for a voter: the preview route is readable only by the
 * member who uploaded (`registration/<userId>/` also holds their identity
 * documents), and a presigned URL signed by a plane that never received the bytes
 * is a 404. So the API names this app's reader
 * (`app/api/v1/contestants/[id]/video`) and only this app resolves the key against
 * the bucket or its own disk.
 *
 * Video differs from a photo in one way that changes the answering half: a player
 * seeks, so requests carry `Range`, and a video can be tens of megabytes. A
 * redirect to a presigned GET keeps R2 the one answering with slices (it honours
 * Range itself); the local-disk fallback reads only the requested bytes through
 * the same range math the Open Mic song reader uses, rather than buffering a
 * whole file into a Response.
 */

const UPLOADS_ROUTE_PREFIX = '/api/registration/uploads/';

/** Bucket prefixes that hold a member's own uploaded media. */
const VIDEO_PREFIXES = ['registration/', 'contestants/videos/'];

/**
 * Long enough that a voter who leaves the page open mid-video is not pointing at a
 * dead URL; the reader re-checks the row on every request, so this is a fetch
 * window, not a grant.
 */
export const IN_APP_VIDEO_TTL_SECONDS = 6 * 60 * 60;

function decodeKeySegment(segment: string): string | null {
  for (const encoding of ['base64url', 'base64'] as const) {
    try {
      const decoded = Buffer.from(segment, encoding).toString('utf8');
      if (decoded && !decoded.includes('\ufffd')) return decoded;
    } catch {
      /* try the next encoding */
    }
  }
  return null;
}

function parseUploadBlob(value: string): string | null {
  try {
    const blob = JSON.parse(value) as { storageKey?: unknown; previewUrl?: unknown };
    for (const field of [blob?.storageKey, blob?.previewUrl]) {
      if (typeof field === 'string' && field.trim()) return field.trim();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * The storage key inside a stored video value, or null when the value is not ours
 * to resolve — an external URL, unparseable JSON, or a key outside the upload
 * prefixes. Never returns a path that could reach a private document sharing the
 * bucket.
 */
export function contestantVideoObjectKey(stored: string | null | undefined): string | null {
  const value = (stored ?? '').trim();
  if (!value) return null;

  const candidate = value.startsWith('{') ? parseUploadBlob(value) : value;
  if (candidate === null) return null;

  let key = candidate;
  const routeAt = key.indexOf(UPLOADS_ROUTE_PREFIX);
  if (routeAt >= 0) {
    const tail = key.slice(routeAt + UPLOADS_ROUTE_PREFIX.length).split(/[?#]/)[0];
    const decoded = decodeKeySegment(decodeURIComponent(tail));
    if (!decoded) return null;
    key = decoded;
  } else if (key.includes('://')) {
    return null;
  }

  key = key.replace(/^\/+/, '');
  if (key.includes('..') || !VIDEO_PREFIXES.some((prefix) => key.startsWith(prefix))) return null;
  return key;
}

/** True for any value the upload flow wrote, including ones whose key is unreadable. */
function storedUploadValue(stored: string): boolean {
  if (stored.startsWith('{') || stored.includes(UPLOADS_ROUTE_PREFIX)) return true;
  return VIDEO_PREFIXES.some((prefix) => stored.replace(/^\/+/, '').startsWith(prefix));
}

/**
 * The address a voter's `<video src>` can point at: this app's reader for a key we
 * own (the reader, not the caller, decides R2 versus disk), the pasted URL itself
 * when the value is already reachable, and null when there is nothing playable —
 * callers hide the player rather than point it at a 403 or at raw JSON.
 */
export function resolveContestantVideoUrl(
  stored: string | null | undefined,
  readerPath: string,
): string | null {
  const value = (stored ?? '').trim();
  if (!value) return null;
  if (contestantVideoObjectKey(value)) return readerPath;
  if (storedUploadValue(value)) return null;
  return value.includes('://') || value.startsWith('/') ? value : null;
}

function videoNotFound(message: string): Response {
  return new Response(JSON.stringify({ success: false, error: message }), {
    status: 404,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * A `Response` for one contestant's video: a redirect to a presigned GET whose
 * object the bucket has, the requested byte slice from local disk, or a 404 the
 * player renders as "no video". The key always comes from the row the caller read,
 * never from the request.
 */
export async function serveContestantVideo(
  stored: string | null | undefined,
  rangeHeader?: string | null,
): Promise<Response> {
  const value = (stored ?? '').trim();
  const key = contestantVideoObjectKey(value);

  if (!key) {
    if (/^https?:\/\//i.test(value)) {
      return new Response(null, { status: 307, headers: { Location: value } });
    }
    return videoNotFound('No contestant video on record');
  }

  if (hasR2Config()) {
    try {
      await assertR2ObjectExists(key);
    } catch {
      return videoNotFound('Contestant video not found in storage');
    }
    const url = await createR2DownloadUrl({
      key,
      fileName: key.split('/').pop(),
      disposition: 'inline',
      expiresIn: IN_APP_VIDEO_TTL_SECONDS,
    });
    return new Response(null, { status: 307, headers: { Location: url } });
  }

  // No bucket on this deployment: the upload route wrote the bytes to its own
  // disk, so answer from there — sliced, because a player seeks.
  const stat = await statLocalUpload(key);
  if (!stat) return videoNotFound('Contestant video not found on this server');

  const resolved = resolveByteRange(parseByteRange(rangeHeader), stat.sizeBytes);
  if (resolved.kind === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${stat.sizeBytes}` },
    });
  }

  const slice = await readLocalUploadRange(key, {
    start: resolved.kind === 'partial' ? resolved.start : 0,
    end: resolved.kind === 'partial' ? resolved.end : undefined,
  });
  if (!slice) return videoNotFound('Contestant video not found on this server');

  // An ArrayBuffer of the slice's own, not a view over Node's pooled buffer:
  // `new Uint8Array(slice.buffer)` (and `buffer.slice`, which shares its pool)
  // both hand the Response a view whose byteLength the runtime mis-reads, so the
  // headers promise five bytes and the body carries none. Same copy
  // `serveContestantPhoto` makes and explains.
  const body = new Uint8Array(slice.buffer.length);
  body.set(slice.buffer);

  return new Response(body, {
    status: resolved.kind === 'partial' ? 206 : 200,
    headers: {
      'Content-Type': contentTypeForKey(key),
      'Content-Length': String(slice.buffer.length),
      ...(resolved.kind === 'partial'
        ? { 'Content-Range': `bytes ${slice.start}-${slice.end}/${slice.totalBytes}` }
        : {}),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
    },
  });
}
