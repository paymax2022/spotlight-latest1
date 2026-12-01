// @vitest-environment node
/**
 * The vendored geometry module must be the file frontend-web runs.
 *
 * There is no shared package in this repo that both deployed images can import:
 * each app is built from its own Railway Docker context (frontend-web/Dockerfile:6
 * copies package*.json, :33 copies `.`), so the console's copy is produced by
 * scripts/sync-template-layout.sh and this test is what keeps it honest. A
 * byte difference means the admin is drawing a slot the server will not place,
 * and the admin's geometry is exactly the thing P3 could not show visually.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const AUTHORED = resolve(__dirname, '../../../../frontend-web/src/lib/rendering/blend/layout-core.ts');
const VENDORED = resolve(__dirname, '../../../src/lib/template-layout/vendor/layout-core.ts');

describe('vendored layout-core', () => {
  it('exists', () => {
    expect(() => readFileSync(VENDORED, 'utf8')).not.toThrow();
  });

  it('is byte-identical to the file the compositor runs', () => {
    expect(readFileSync(VENDORED, 'utf8')).toBe(readFileSync(AUTHORED, 'utf8'));
  });

  it('imports nothing, so the copy cannot reference a module the admin lacks', () => {
    const source = readFileSync(VENDORED, 'utf8');
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\brequire\(/);
  });
});
