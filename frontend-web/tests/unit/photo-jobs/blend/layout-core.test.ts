// @vitest-environment node
/**
 * The geometry core must be vendorable.
 *
 * frontend-admin cannot import from frontend-web: each app is its own Railway
 * Docker build context (frontend-web/Dockerfile:6,33), so the module is copied
 * instead — and a copy is only safe if the file has nothing to carry with it.
 * `placement.ts` could not be copied as it stands: it imports `sharp` (:26) and
 * three `@/src/...` type paths (:27-29) that do not resolve under the admin's
 * `@` → `./src`. Hence this file, and hence this test: an added import is a
 * silent break of the vendored copy, and the drift pin lives in the other app.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as core from '@/src/lib/rendering/blend/layout-core';
import * as placement from '@/src/lib/rendering/blend/placement';

const SRC = resolve(__dirname, '../../../../src/lib/rendering/blend/layout-core.ts');

describe('layout-core is vendorable', () => {
  it('declares no imports at all', () => {
    const source = readFileSync(SRC, 'utf8');
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\brequire\(/);
  });

  it('stays the authority behind placement.ts re-exports', () => {
    expect(placement.planPlacement).toBe(core.planPlacement);
    expect(placement.CANONICAL_HEAD_SHARE).toBe(core.CANONICAL_HEAD_SHARE);
    expect(placement.BLEED_PAD).toBe(core.BLEED_PAD);
    expect(placement.HEADROOM).toBe(core.HEADROOM);
  });
});
