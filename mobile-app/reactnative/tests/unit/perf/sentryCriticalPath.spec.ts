// Pins the "Sentry is not on the web boot path" rule from
// docs/performance/PERFORMANCE_AUDIT.md §8 Step 1 (row 2) and §5 bullet 1.
//
// Why a structural rule and not a byte threshold: measured on the 2026-12-16
// production web export, `@sentry/react-native` sat in the `__common` chunk that
// index.html defers — 7,875,113 raw bytes downloaded before first paint on every
// route. It got there through the *shared-module* rule, not the eager-import
// rule: Metro gives a module its own chunk only when one chunk consumes it, so
// two statically importing routes are enough to pull the SDK into `__common`.
// Deleting the root-layout import alone therefore changed nothing (verified: the
// `__common` byte count was identical before and after that edit).
//
// The allowed shape is exactly one: a static SDK import inside
// `src/lib/errorTracking.ts`, the native variant, which must init before the
// first tick because an Android/iOS launch can crash there. Everything else
// goes through the shim, whose web variant reaches the SDK with `import()`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const NATIVE_SHIM = path.join('src', 'lib', 'errorTracking.ts');
const WEB_SHIM = path.join('src', 'lib', 'errorTracking.web.ts');

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx|ts|jsx|js)$/.test(e.name) && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const sources = [...walk(path.join(APP, 'app')), ...walk(path.join(APP, 'src'))]
  .filter((p) => !p.includes(`${path.sep}scripts${path.sep}perf${path.sep}`));

// Comments quote an import to explain why it must not be there; the rule is about
// emitted module references, so strip comments before matching.
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

const STATIC_SDK = [
  /import\s+(?:\{[^}]*\}|\*\s+as\s+[A-Za-z0-9_$]+|[A-Za-z0-9_$]+)\s+from\s*['"]@sentry\//g,
  /require\(\s*['"]@sentry\//g,
];

test('only the native error-tracking variant may statically import the Sentry SDK', () => {
  const offenders: string[] = [];
  for (const p of sources) {
    const rel = path.relative(APP, p);
    if (rel === NATIVE_SHIM) continue;
    const src = code(fs.readFileSync(p, 'utf8'));
    for (const re of STATIC_SDK) if (re.test(src)) offenders.push(rel);
  }
  assert.deepEqual(
    offenders,
    [],
    `${offenders.join(', ')} reach @sentry/* at module scope. On web that makes the SDK a `
    + 'shared module and lands it in the eagerly deferred __common chunk. Use reportError() '
    + `from '@/lib/errorTracking' instead — see ${WEB_SHIM}.`,
  );
});

test('the web variant reaches the SDK only through a dynamic import', () => {
  const src = code(fs.readFileSync(path.join(APP, WEB_SHIM), 'utf8'));
  for (const re of STATIC_SDK) {
    assert.equal(re.test(src), false, 'errorTracking.web.ts must hold no static SDK import');
  }
  assert.match(src, /import\(\s*['"]@sentry\/react-native['"]\s*\)/,
    'the web variant must still be able to load the SDK off the critical path');
});

test('the shim exports the three entry points the root layout and the screens use', () => {
  for (const rel of [NATIVE_SHIM, WEB_SHIM]) {
    const src = fs.readFileSync(path.join(APP, rel), 'utf8');
    for (const fn of ['initErrorTracking', 'wrapRoot', 'reportError']) {
      assert.match(src, new RegExp(`export function ${fn}\\b`), `${rel} does not export ${fn}`);
    }
  }
});
