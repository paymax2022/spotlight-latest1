// Signature Studio sub-theme (spec D4). Two guarantees:
//   1. `AcademyColors` holds exactly the approved D4 hexes — kit components and
//      screens read it as a contract, so a recolored token must fail here first.
//   2. The sub-theme never leaks past the academy. Walk the two source roots and
//      fail on any file outside the academy surfaces that reaches for it.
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

// Two files legitimately hold the name and are exempt from the reference rule:
//   - `src/constants/tokens.ts`          — the sub-theme's own definition site
//   - `src/features/academy/constants.ts`— pre-existing, UNRELATED same-named
//     legacy palette (JAMB/BECE colors built on `Colors.*`); the retire-never-
//     delete rule forbids renaming it, and nothing imports it today.
const EXEMPT = new Set(['src/constants/tokens.ts', 'src/features/academy/constants.ts']);

// Block and line comments are stripped first: the legacy tree mentions the name
// only in prose comments, and a comment neither binds nor reads the value.
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|\s)\/\/[^\n]*/g, '$1');

// A whole-module re-export of the token barrel hands the sub-theme over without
// ever spelling its name, so it is caught on its own (and even for the two
// exempt files, which never do this today).
const reexportsTokensBarrel = (code: string) =>
  /\bexport\s+\*(?:\s+as\s+\w+)?\s+from\s*['"][^'"]*constants\/tokens['"]/.test(code);

// A leak is any code (comments stripped) outside the academy surfaces that
// reaches for the sub-theme. After the D4 tightening we no longer require an
// import/export *binding* — any remaining occurrence of the literal token name
// counts, so these all fail:
//   import { AcademyColors } from '@/constants/tokens'        (named import)
//   export { AcademyColors } from '@/constants/tokens'        (re-export)
//   import * as T from '@/constants/tokens'; T.AcademyColors   (namespace access)
//   const m = await import('@/constants/tokens'); m.AcademyColors  (dynamic import)
//   require('@/constants/tokens').AcademyColors                (require access)
//   const c = T['AcademyColors']                                (bracket, full literal)
// `export * from '@/constants/tokens'` is caught by the barrel rule above.
//
// Accepted residual blind spot: reaching the value through a member whose string
// is assembled at runtime and never spells the name contiguously, e.g.
// `import * as T` then `T['Acad' + 'emyColors']` or `T[key]`. Closing that needs
// a real module resolver; a blanket "no import from the tokens module" ban is
// wrong because non-academy code legitimately imports OTHER tokens from it.
const leaksAcademyColors = (rel: string, src: string) => {
  if (ALLOWED.some((p) => rel.startsWith(p))) return false;
  const code = stripComments(src);
  if (reexportsTokensBarrel(code)) return true;
  if (EXEMPT.has(rel)) return false;
  return code.includes('AcademyColors');
};

// Self-tests for the matcher so the tightening is proven independently of the
// tree's current contents (a future empty repo must still fail these leaks).
test('containment matcher flags every reachable leak form', () => {
  const leak = (rel: string, body: string) => leaksAcademyColors(rel, body);
  // must fail
  assert.equal(leak('src/features/shop/x.ts', `import { AcademyColors } from '@/constants/tokens';`), true, 'named import');
  assert.equal(leak('src/features/shop/x.ts', `import { Colors, AcademyColors } from '@/constants/tokens';`), true, 'named import in list');
  assert.equal(leak('src/features/shop/x.ts', `export { AcademyColors } from '@/constants/tokens';`), true, 're-export binding');
  assert.equal(leak('src/features/shop/x.ts', `import * as T from '@/constants/tokens';\nexport const c = T.AcademyColors.primary;`), true, 'namespace access');
  assert.equal(leak('src/features/shop/x.ts', `const m = await import('@/constants/tokens');\nexport const c = m.AcademyColors;`), true, 'dynamic import access');
  assert.equal(leak('src/features/shop/x.ts', `const m = require('@/constants/tokens');\nmodule.exports = m.AcademyColors;`), true, 'require access');
  assert.equal(leak('src/features/shop/x.ts', `import * as T from '@/constants/tokens';\nconst c = T['AcademyColors'];`), true, 'bracket with full literal');
  assert.equal(leak('src/features/shop/barrel.ts', `export * from '@/constants/tokens';`), true, 'barrel re-export (name unspoken)');
  // must pass
  assert.equal(leak('src/features/shop/x.ts', `import { Colors } from '@/constants/tokens';\nexport const c = Colors.primary;`), false, 'other tokens are legal');
  assert.equal(leak('src/features/shop/x.ts', `// mirrors AcademyColors only in prose\nexport const c = 1;`), false, 'line comment mention');
  assert.equal(leak('src/features/shop/x.ts', `/* AcademyColors is documented here */\nexport const c = 1;`), false, 'block comment mention');
  assert.equal(leak('src/constants/tokens.ts', `export const AcademyColors = { primary: '#6C3BFF' } as const;`), false, 'definition site');
  assert.equal(leak('src/features/academy/constants.ts', `import { Colors } from '@/constants/tokens';\nexport const AcademyColors = { brand: Colors.primary };`), false, 'legacy palette file');
  assert.equal(leak('src/features/filmAcademy/kit/tokens.ts', `import { AcademyColors } from '@/constants/tokens';`), false, 'inside allowed surface');
  assert.equal(leak('app/film-academy/screen.tsx', `import { AcademyColors } from '@/constants/tokens';`), false, 'inside allowed app surface');
});

test('AcademyColors is imported only inside the academy surfaces', () => {
  const offenders: string[] = [];
  let seen = 0;
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      if (!/\.(ts|tsx)$/.test(name)) continue;
      seen += 1;
      const rel = relative(RN_ROOT, full).split(sep).join('/');
      if (leaksAcademyColors(rel, readFileSync(full, 'utf8'))) offenders.push(rel);
    }
  };
  for (const root of ['app', 'src']) {
    const dir = join(RN_ROOT, root);
    if (existsSync(dir)) walk(dir);
  }
  // MN-2 (final-review round): the walk must prove it walked. A root rename
  // (app/ or src/ moving) would turn the containment guard into a green no-op
  // over zero files. Measured 3319 .ts/.tsx files at authoring; the floor sits
  // far below that so ordinary churn cannot trip it, but silence can.
  assert.ok(
    seen > 2000,
    `theme walk saw only ${seen} .ts/.tsx files under app/ and src/ — measured 3319 at authoring; a root rename is silently disarming this guard`,
  );
  assert.deepEqual(offenders, []);
});
