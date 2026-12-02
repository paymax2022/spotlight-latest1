// @vitest-environment node
/**
 * The vendored shared modules must be the files frontend-web runs.
 *
 * There is no shared package in this repo that both deployed images can import:
 * each app is built from its own Railway Docker context (frontend-web/Dockerfile:6
 * copies package*.json, :33 copies `.`), so the console's copies are produced by
 * scripts/sync-template-layout.sh and this test is what keeps them honest. A byte
 * difference means the admin is drawing something the server will not place.
 *
 * Two files are pinned for two different failure stories, which is why the cases
 * loop instead of the assertions being written twice:
 *
 *   layout-core.ts   a drifted geometry makes the editor's box disagree with the
 *                    composite — visible, and the reason P3 needed Task 12.
 *   overlay-core.ts  a drifted *rule* is worse, because it is silent. If the admin's
 *                    copy still allows `color: "red"` while the server refuses it, the
 *                    operator paints in a colour the PUT rejects; if it still allows a
 *                    field type the renderer ignores, the overlay exists everywhere
 *                    except the portrait. Both directions come from one enum living in
 *                    two places, so one enum must live in one place.
 *
 * The import check is the copy's own safety property, not style: a vendored file that
 * reached for `@/lib/...` would resolve in frontend-web and not in the console, and
 * `tsc` alone would only catch it on whichever side happened to type-check the copy.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const VENDORED_DIR = resolve(__dirname, '../../../src/lib/template-layout/vendor');
const WEB_ROOT = resolve(__dirname, '../../../../frontend-web');

const cases = [
  {
    name: 'layout-core',
    authored: resolve(WEB_ROOT, 'src/lib/rendering/blend/layout-core.ts'),
    vendored: resolve(VENDORED_DIR, 'layout-core.ts'),
  },
  {
    name: 'overlay-core',
    authored: resolve(WEB_ROOT, 'src/lib/rendering/overlay-core.ts'),
    vendored: resolve(VENDORED_DIR, 'overlay-core.ts'),
  },
];

for (const { name, authored, vendored } of cases) {
  describe(`vendored ${name}`, () => {
    it('exists', () => {
      expect(() => readFileSync(vendored, 'utf8')).not.toThrow();
    });

    it('is byte-identical to the file the compositor runs', () => {
      expect(readFileSync(vendored, 'utf8')).toBe(readFileSync(authored, 'utf8'));
    });

    it('imports nothing, so the copy cannot reference a module the admin lacks', () => {
      const source = readFileSync(vendored, 'utf8');
      expect(source).not.toMatch(/^\s*import\s/m);
      expect(source).not.toMatch(/\brequire\(/);
    });
  });
}
