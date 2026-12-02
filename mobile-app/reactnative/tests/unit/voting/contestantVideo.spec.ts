// Pure-logic tests for the contestant video profile on the phone.
//
// Two things are worth pinning by execution rather than by eye:
//
//  1. WHICH value becomes a player. A stored `video_url` is not an address — the API
//     resolves it to frontend-web's reader, which arrives absolute on one deployment
//     and root-relative on another. Point a player at the root-relative form and it
//     silently targets the Metro host; point one at a bare object key and it targets a
//     route that does not exist. Both read as "the video is broken" to a voter, so the
//     rule that decides them is under test, not a screenshot.
//  2. WHAT THE PLAYER IS BUILT FROM. The native half injects an HTML document with the
//     address inside an attribute, so the escaping is the whole safety story: a value
//     with a quote in it must not be able to close the attribute and add one.
//
// `mapContestant` is included because it is the seam that either carries the field or
// quietly drops it, and a dropped field looks identical to a contestant with no clip.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  contestantVideoSource,
  contestantVideoUri,
  resolveReaderAddress,
  videoPlayerDocument,
} from '@/features/voting/utils/contestantVideo';
import { mapContestant, type BackendRosterEntry } from '@/features/voting/api/connectVoting.mapper';

const ORIGIN = 'https://www.spotlightng.com';
const READER = '/api/v1/contestants/6f1c/video';

function rosterRow(over: Partial<BackendRosterEntry> = {}): BackendRosterEntry {
  return {
    contestant_id: '6f1c',
    name: 'Adaeze Okafor',
    stage_name: 'Queen Ada',
    category: 'Afrobeats',
    state: 'Lagos',
    bio: '',
    photo_url: 'https://cdn.example/a.jpg',
    media_url: '',
    status: 'active',
    is_active: true,
    free_votes: 1,
    paid_votes: 0,
    total_votes: 10,
    rank: 1,
    ...over,
  } as BackendRosterEntry;
}

describe('contestantVideoUri — a wire value becomes a loadable address', () => {
  it('glues this device’s origin onto the root-relative reader path', () => {
    assert.equal(contestantVideoUri(READER, ORIGIN), `${ORIGIN}${READER}`);
  });

  it('leaves an address the API already made absolute alone', () => {
    const absolute = `${ORIGIN}${READER}`;
    assert.equal(contestantVideoUri(absolute, 'http://192.168.1.9:3000'), absolute);
  });

  it('leaves a URL an admin pasted alone too', () => {
    assert.equal(contestantVideoUri('https://cdn.example/clip.mp4', ORIGIN), 'https://cdn.example/clip.mp4');
  });

  it('accepts a trailing slash on the origin without inventing a double slash', () => {
    assert.equal(contestantVideoUri(READER, `${ORIGIN}/`), `${ORIGIN}${READER}`);
  });

  it('is idempotent, so a screen may resolve twice', () => {
    const once = contestantVideoUri(READER, ORIGIN);
    assert.equal(contestantVideoUri(once, ORIGIN), once);
  });

  // The silent failures. Each of these must be "no player", never "a player that
  // cannot load", because the section is gated on the resolved value.
  for (const [label, value] of [
    ['empty string', ''],
    ['whitespace only', '   '],
    ['null', null],
    ['undefined', undefined],
    ['a bare object key', 'registration/9b2f/clip.mp4'],
    ['the contestants/videos/ prefix', 'contestants/videos/9b2f.mp4'],
    ['an upload response as a JSON string', '{"url":"https://x/preview","key":"registration/a.mp4"}'],
    ['a data URI', 'data:video/mp4;base64,AAAA'],
    ['a file URI', 'file:///sdcard/Download/clip.mp4'],
    ['a javascript: URI', 'javascript:alert(1)'],
  ] as Array<[string, string | null | undefined]>) {
    it(`draws no player for ${label}`, () => {
      assert.equal(contestantVideoUri(value, ORIGIN), undefined);
    });
  }

  it('resolveReaderAddress is the same rule the photo poster leans on', () => {
    assert.equal(resolveReaderAddress('https://cdn.example/a.jpg', ORIGIN), 'https://cdn.example/a.jpg');
    assert.equal(resolveReaderAddress('/api/v1/contestants/6f1c/photo', ORIGIN), `${ORIGIN}/api/v1/contestants/6f1c/photo`);
    assert.equal(resolveReaderAddress('registration/9b2f/clip.mp4', ORIGIN), undefined);
  });
});

describe('contestantVideoSource — the player shell follows the address', () => {
  it('streams a direct clip', () => {
    assert.deepEqual(contestantVideoSource(`${ORIGIN}${READER}`, ORIGIN), {
      kind: 'file',
      uri: `${ORIGIN}${READER}`,
    });
  });

  it('frames a pasted YouTube watch page instead of pointing a <video> at it', () => {
    // 11 characters because that is what a YouTube id is; `youtubeVideoId` refuses
    // anything shorter, and a refused id must not silently become an embed.
    const src = contestantVideoSource('https://www.youtube.com/watch?v=Q7T-m0bB1Ax', ORIGIN);
    if (src?.kind !== 'embed') return assert.fail(`expected an embed source, got ${JSON.stringify(src)}`);
    // The embed form is the one that plays inside a frame and, with playsinline,
    // inside the app rather than the YouTube app.
    assert.match(src.uri, /^https:\/\/www\.youtube-nocookie\.com\/embed\/Q7T-m0bB1Ax\?playsinline=1/);
  });

  it('frames a youtu.be short link too', () => {
    assert.equal(contestantVideoSource('https://youtu.be/Q7T-m0bB1Ax', ORIGIN)?.kind, 'embed');
  });

  it('treats any other host as a file, not as an embed it cannot build', () => {
    assert.equal(contestantVideoSource('https://cdn.example/clip.mp4', ORIGIN)?.kind, 'file');
  });

  it('draws no player for a YouTube link that holds no video', () => {
    // A channel or a search page is not a clip: an embed would be an empty frame and
    // a `<video>` would be a dead box, so the honest answer is "nothing to show".
    assert.equal(contestantVideoSource('https://www.youtube.com/results?search_query=ada', ORIGIN), null);
    assert.equal(contestantVideoSource('https://www.youtube.com/@queenada', ORIGIN), null);
  });

  it('is null when there is nothing to play', () => {
    assert.equal(contestantVideoSource('', ORIGIN), null);
  });
});

describe('videoPlayerDocument — the injected player', () => {
  it('asks for inline playback in every spelling a WebView needs', () => {
    const doc = videoPlayerDocument('https://cdn.example/clip.mp4');
    assert.match(doc, /<video[^>]*\bcontrols\b/);
    for (const attr of ['playsinline', 'webkit-playsinline', 'x5-playsinline']) {
      assert.ok(doc.includes(attr), `missing ${attr}`);
    }
    // A profile someone scrolls past should not have downloaded a clip first.
    assert.match(doc, /preload="metadata"/);
    // The signed redirect address is short-lived; the stock menu must not offer it.
    assert.match(doc, /controlslist="nodownload"/);
  });

  it('carries the poster through when there is one', () => {
    assert.match(videoPlayerDocument('https://cdn.example/clip.mp4', 'https://cdn.example/a.jpg'), /poster="https:\/\/cdn\.example\/a\.jpg"/);
    assert.ok(!videoPlayerDocument('https://cdn.example/clip.mp4').includes('poster='));
  });

  it('escapes an address so it cannot close its own attribute', () => {
    const hostile = 'https://cdn.example/a.mp4?x=1&sig=" autofocus onerror="boom';
    const doc = videoPlayerDocument(hostile);
    const match = /src="([^"]*)"/.exec(doc);
    assert.ok(match, 'the src attribute must be present and self-closed');
    const [, value] = match;
    assert.ok(!value.includes('"'), 'no raw quote may survive inside the attribute');
    assert.ok(value.includes('&quot;'), 'the quote becomes an entity');
    assert.ok(value.includes('&amp;'), 'and so does the ampersand a signed URL really carries');
    assert.ok(!doc.includes(' onerror="boom"'), 'so it cannot arrive as a second attribute');
  });

  it('escapes the poster the same way', () => {
    const posterMatch = /poster="([^"]*)"/.exec(videoPlayerDocument('https://c/a.mp4', 'https://c/a.jpg?q="x'));
    assert.ok(posterMatch, 'the poster attribute must be present and self-closed');
    assert.ok(!posterMatch[1].includes('"'));
    assert.ok(posterMatch[1].includes('&quot;'));
  });

  it('keeps an ampersand in a query legal', () => {
    // A presigned URL's `&` is data, and `&amp;` is how HTML says so; a browser
    // re-reads the entity and requests the right bytes.
    assert.match(videoPlayerDocument('https://c/a.mp4?X-Amz-Signature=ab&sig=cd'), /X-Amz-Signature=ab&amp;sig=cd/);
  });
});

describe('mapContestant — the field survives the wire', () => {
  it('carries the reader address the roster resolved', () => {
    const c = mapContestant(rosterRow({ video_url: `${ORIGIN}${READER}` }), 'c1');
    assert.equal(c.videoUrl, `${ORIGIN}${READER}`);
  });

  it('maps an empty wire value to no video rather than an empty player', () => {
    assert.equal(mapContestant(rosterRow({ video_url: '' }), 'c1').videoUrl, undefined);
  });

  it('maps a row from a backend predating the column to no video', () => {
    assert.equal(mapContestant(rosterRow(), 'c1').videoUrl, undefined);
  });
});
