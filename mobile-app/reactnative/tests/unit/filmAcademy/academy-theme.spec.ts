// Signature Studio sub-theme (spec D4). Two guarantees:
//   1. `AcademyColors` holds exactly the approved D4 hexes — kit components and
//      screens read it as a contract, so a recolored token must fail here first.
//   2. The sub-theme never leaks past the academy. Walk the two source roots and
//      fail on any file outside the academy surfaces that imports it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcademyColors } from '@/constants/tokens';

test('AcademyColors locks the D4 palette', () => {
  assert.deepEqual(AcademyColors, {
    primary: '#6C3BFF', pressed: '#5126D8', deep: '#251450',
    lavender: '#F0EBFF', cloud: '#F8F9FC', ink: '#101828', muted: '#667085',
  });
});

// Rooted at this file's package (mobile-app/reactnative) rather than process.cwd()
// so the guard walks the same tree however the runner is invoked.
const RN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ALLOWED = ['app/film-academy/', 'src/features/filmAcademy/'];

// A leak is an import (or a re-export) that binds the name. Comments that merely
// mention it do not leak it — `src/features/academy/constants.ts` exports an
// unrelated same-named palette that predates this sub-theme, and the definition
// itself lives in `src/constants/tokens.ts`, outside both allowed surfaces.
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|\s)\/\/[^\n]*/g, '$1');

const bindsAcademyColors = (src: string) => {
  const code = stripComments(src);
  return (
    /(?:^|[\s;])import\s+(?:type\s+)?[^;]*?\bAcademyColors\b[^;]*?\bfrom\b/.test(code) ||
    /\bexport\s+\{[^}]*\bAcademyColors\b[^}]*\}\s*from\b/.test(code) ||
    // a barrel that re-exports the whole token module hands the sub-theme over too
    /\bexport\s+\*(?:\s+as\s+\w+)?\s+from\s*['"][^'"]*constants\/tokens['"]/.test(code)
  );
};

test('AcademyColors is imported only inside the academy surfaces', () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      if (!/\.(ts|tsx)$/.test(name)) continue;
      const rel = relative(RN_ROOT, full).split(sep).join('/');
      if (ALLOWED.some((p) => rel.startsWith(p))) continue;
      if (bindsAcademyColors(readFileSync(full, 'utf8'))) offenders.push(rel);
    }
  };
  for (const root of ['app', 'src']) {
    const dir = join(RN_ROOT, root);
    if (existsSync(dir)) walk(dir);
  }
  assert.deepEqual(offenders, []);
});
