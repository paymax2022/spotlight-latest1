// `serveContestantVideo` is the video half of the photo rule: the bytes live
// wherever THIS deployment's upload route put them (R2 with credentials, its own
// disk without), and a player seeks, so the answer has to respect `Range` instead
// of handing back one dead signature or one whole 40 MB file.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hasR2Config = vi.hoisted(() => vi.fn(() => true));
const assertR2ObjectExists = vi.hoisted(() => vi.fn(async () => undefined));
const createR2DownloadUrl = vi.hoisted(() => vi.fn());
const statLocalUpload = vi.hoisted(() => vi.fn());
const readLocalUploadRange = vi.hoisted(() => vi.fn());
const contentTypeForKey = vi.hoisted(() => vi.fn(() => 'video/mp4'));

vi.mock('@/src/lib/storage/r2', () => ({ hasR2Config, assertR2ObjectExists, createR2DownloadUrl }));
vi.mock('@/src/lib/storage/local-uploads', () => ({ statLocalUpload, readLocalUploadRange, contentTypeForKey }));

import {
  contestantVideoObjectKey,
  resolveContestantVideoUrl,
  serveContestantVideo,
} from '@/src/lib/storage/contestant-video';

const KEY = 'registration/4762acdb-e3c6-4d03-92e7-b5d9411b82e3/7cf1a204.mp4';
const BLOB = JSON.stringify({
  fileName: '7cf1a204.mp4',
  previewUrl: `/api/registration/uploads/${Buffer.from(KEY).toString('base64url')}`,
  storageKey: KEY,
});
const ID = '5af2241f-ddf0-44be-b9f9-39f7a48b15a7';

beforeEach(() => {
  hasR2Config.mockReturnValue(true);
  assertR2ObjectExists.mockReset();
  assertR2ObjectExists.mockImplementation(async () => undefined);
  createR2DownloadUrl.mockReset();
  createR2DownloadUrl.mockImplementation(async ({ key }: { key: string }) => `https://r2.example/${key}?sig=abc`);
  statLocalUpload.mockReset();
  readLocalUploadRange.mockReset();
  contentTypeForKey.mockReturnValue('video/mp4');
});

describe('contestantVideoObjectKey', () => {
  it('reads the key out of every form the upload route can leave behind', () => {
    const seg = Buffer.from(KEY).toString('base64url');
    expect(contestantVideoObjectKey(BLOB)).toBe(KEY);
    expect(contestantVideoObjectKey(`/api/registration/uploads/${seg}`)).toBe(KEY);
    expect(contestantVideoObjectKey(`/api/registration/uploads/${seg}?x=1`)).toBe(KEY);
    expect(contestantVideoObjectKey(KEY)).toBe(KEY);
  });

  // The key always comes from a row this app read, and only from media prefixes:
  // registration/<userId>/ also holds identity documents.
  it('refuses foreign and unsafe values', () => {
    expect(contestantVideoObjectKey('https://cdn.example/profile.mp4')).toBeNull();
    expect(contestantVideoObjectKey('{"fileName":')).toBeNull();
    expect(contestantVideoObjectKey('contests/banners/x.mp4')).toBeNull();
    expect(
      contestantVideoObjectKey(
        `/api/registration/uploads/${Buffer.from('registration/../../etc/passwd').toString('base64url')}`,
      ),
    ).toBeNull();
    expect(contestantVideoObjectKey('')).toBeNull();
    expect(contestantVideoObjectKey(null)).toBeNull();
  });
});

describe('resolveContestantVideoUrl', () => {
  it('names the reader for an uploaded video', () => {
    const reader = `https://www.spotlightng.com/api/v1/contestants/${ID}/video`;
    expect(resolveContestantVideoUrl(BLOB, reader)).toBe(reader);
    expect(resolveContestantVideoUrl(KEY, reader)).toBe(reader);
  });

  it('passes a pasted address through and hides the rest', () => {
    expect(resolveContestantVideoUrl('https://cdn.example/profile.mp4', 'reader')).toBe('https://cdn.example/profile.mp4');
    // An unusable upload value must never reach a player: it points at the
    // uploader-only preview route or at raw JSON.
    expect(resolveContestantVideoUrl('{"fileName":', 'reader')).toBeNull();
    expect(resolveContestantVideoUrl('', 'reader')).toBeNull();
    expect(resolveContestantVideoUrl(null, 'reader')).toBeNull();
  });
});

describe('serveContestantVideo with the bucket configured', () => {
  it('redirects to a signed GET once it has confirmed the object', async () => {
    const res = await serveContestantVideo(BLOB, null);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(`https://r2.example/${KEY}?sig=abc`);
    expect(assertR2ObjectExists).toHaveBeenCalledWith(KEY);
  });

  it('404s instead of signing an object the bucket does not have', async () => {
    assertR2ObjectExists.mockRejectedValue(new Error('NotFound'));
    const res = await serveContestantVideo(BLOB, null);
    expect(res.status).toBe(404);
    expect(createR2DownloadUrl).not.toHaveBeenCalled();
  });
});

describe('serveContestantVideo without bucket credentials', () => {
  const bytes = Buffer.from('0123456789abcdefghijklmn');

  beforeEach(() => {
    hasR2Config.mockReturnValue(false);
    statLocalUpload.mockResolvedValue({ sizeBytes: bytes.length });
  });

  it('answers a plain request with the whole object', async () => {
    readLocalUploadRange.mockResolvedValue({
      buffer: bytes, start: 0, end: bytes.length - 1, totalBytes: bytes.length,
    });
    const res = await serveContestantVideo(KEY, null);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('video/mp4');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('content-range')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.text()).toBe(bytes.toString());
  });

  // A player that receives 200 where it asked for a slice simply cannot scrub, so
  // the seek bar dies without any error anywhere.
  it('answers a Range request with 206 and the matching Content-Range', async () => {
    readLocalUploadRange.mockImplementation(async (_key: string, range: { start: number; end?: number }) => {
      const slice = bytes.subarray(range.start, (range.end ?? bytes.length - 1) + 1);
      return {
        buffer: Buffer.from(slice),
        start: range.start,
        end: range.end ?? bytes.length - 1,
        totalBytes: bytes.length,
      };
    });
    const res = await serveContestantVideo(KEY, 'bytes=5-9');
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 5-9/24');
    expect(res.headers.get('content-length')).toBe('5');
    expect(await res.text()).toBe('56789');
    expect(readLocalUploadRange).toHaveBeenCalledWith(KEY, { start: 5, end: 9 });
  });

  it('reports 416 for a range past the end', async () => {
    const res = await serveContestantVideo(KEY, 'bytes=100-200');
    expect(res.status).toBe(416);
    expect(res.headers.get('content-range')).toBe('bytes */24');
    expect(readLocalUploadRange).not.toHaveBeenCalled();
  });

  it('404s when neither store has it', async () => {
    statLocalUpload.mockResolvedValue(null);
    expect((await serveContestantVideo(BLOB, null)).status).toBe(404);
  });

  it('redirects a pasted external URL and 404s an unusable value', async () => {
    const external = await serveContestantVideo('https://cdn.example/profile.mp4');
    expect(external.status).toBe(307);
    expect(external.headers.get('location')).toBe('https://cdn.example/profile.mp4');
    expect((await serveContestantVideo('{"fileName":')).status).toBe(404);
    expect((await serveContestantVideo(null)).status).toBe(404);
  });
});
