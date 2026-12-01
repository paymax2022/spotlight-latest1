/**
 * The studio's newest-wins sequence guard, at both of its layers.
 *
 * The executable layer is `isCurrent` — a pure function, because the page's
 * async callbacks have no runnable test on this machine (jsdom cannot boot on
 * Node 22.14.0 / undici 8.12.3; see the header of template-studio.test.tsx).
 *
 * The source-scan layer is the house pattern for exactly that blind spot
 * (template-studio.test.tsx pins the panel's purity the same way): it asserts
 * the page actually routes its writes through the guard. Without it, deleting
 * `isCurrent` from page.tsx would leave this file green while the race it
 * found — a slow publish of row A stamping its stored slots into row B's
 * draft, and the next save writing A's values into B — reopens.
 */
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { isCurrent } from '../../../app/admin/voting/templates/studio-sequence';

describe('isCurrent', () => {
  it('accepts a response whose token is still the newest one issued', () => {
    expect(isCurrent(7, 7)).toBe(true);
  });

  it('rejects a response the admin has moved past — newer intents bumped the counter', () => {
    expect(isCurrent(9, 7)).toBe(false);
  });

  it('rejects an impossible token from the future', () => {
    expect(isCurrent(3, 4)).toBe(false);
  });
});

describe('page.tsx routes its studio writes through the guard (source scan)', () => {
  const source = readFileSync(
    new URL('../../../app/admin/voting/templates/page.tsx', import.meta.url),
    'utf8',
  );

  it('refreshStudioRow checks the token before writing draft state', () => {
    const fn = source.slice(source.indexOf('async function refreshStudioRow'), source.indexOf('async function uploadArt'));
    expect(fn).toContain('isCurrent(studioSeq.current, op)');
    // The check must sit between the re-read and the first setState, or the
    // stale write still happens.
    const awaitPos = fn.indexOf('await getContestTemplate');
    const guardPos = fn.indexOf('isCurrent(studioSeq.current, op)');
    const firstSet = fn.indexOf('setStudioDraft');
    expect(guardPos).toBeGreaterThan(awaitPos);
    expect(guardPos).toBeLessThan(firstSet);
  });

  it('opening a row invalidates every studio write still in flight', () => {
    const fn = source.slice(source.indexOf('function openTemplate'), source.indexOf('async function saveDetails'));
    expect(fn).toContain('studioSeq.current += 1;');
  });

  it('every refreshStudioRow call site passes the op that issued it', () => {
    const bare = [...source.matchAll(/refreshStudioRow\((t\.id)\)/g)].length;
    expect(bare).toBe(0);
  });

  it('each studio action draws its own token before its first await', () => {
    for (const fn of ['saveStudio', 'runPreview', 'runPublish', 'runDuplicate', 'runArchive', 'showHistory']) {
      const start = source.indexOf(`async function ${fn}`);
      const firstAwait = source.slice(start).indexOf('await ');
      const token = source.slice(start).indexOf('++studioSeq.current');
      expect(token, `${fn} never draws a sequence token`).toBeGreaterThan(-1);
      expect(token, `${fn} draws its token after its first await`).toBeLessThan(firstAwait);
    }
  });
});
