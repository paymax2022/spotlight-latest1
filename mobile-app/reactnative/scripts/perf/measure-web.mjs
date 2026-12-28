#!/usr/bin/env node
/*
 * Measures a production web export and prints a JSON byte report.
 *
 * This is the deterministic half of the perf gate (docs/performance/
 * PERFORMANCE_BUDGETS.md §1 rule 1): it needs no browser, no Lighthouse, and no
 * network, so it can run in any CI lane that can run `expo export`.
 *
 * Anti-pattern this guards (PERFORMANCE_BUDGETS.md §3): a failed export that
 * yields an empty directory reads as "0 bytes, budget met". A missing or empty
 * JS set is therefore a hard error here, never a zero.
 *
 *   node scripts/perf/measure-web.mjs <exportDir> [--pretty]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node scripts/perf/measure-web.mjs <exportDir> [--pretty]');
  process.exit(2);
}
if (!fs.existsSync(dir)) {
  console.error(`FATAL: export dir does not exist: ${dir} (run: npx expo export --platform web --output-dir <dir>)`);
  process.exit(2);
}

/** All files under a directory, as paths relative to the export root. */
function walk(root, rel = '', out = []) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) return out;
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const r = rel ? path.join(rel, e.name) : e.name;
    if (e.isDirectory()) walk(root, r, out);
    else out.push(r);
  }
  return out;
}

const files = walk(dir);
const abs = (r) => path.join(dir, r);
const size = (r) => fs.statSync(abs(r)).size;

// Metro writes the bundles under _expo/static/js/web; fall back to a global
// sweep so a layout change surfaces as a different count rather than zero.
let js = files.filter((f) => f.startsWith(path.join('_expo', 'static', 'js', 'web')) && f.endsWith('.js'));
let fallback = false;
if (!js.length) { js = files.filter((f) => f.endsWith('.js')); fallback = true; }
if (!js.length) {
  console.error(`FATAL: no .js in ${dir} — ${files.length} files present. The export did not produce a bundle;`
    + ' refusing to report a passing byte budget for an empty build.');
  process.exit(1);
}

const sizes = js.map((f) => [f, size(f)]).sort((a, b) => b[1] - a[1]);
const [entryFile, entryBytes] = sizes[0];
const totalJsBytes = sizes.reduce((a, [, s]) => a + s, 0);

const gzip = (r) => zlib.gzipSync(fs.readFileSync(abs(r))).length;
const brotli = (r) => zlib.brotliCompressSync(fs.readFileSync(abs(r))).length;

const byExt = {};
for (const f of files) {
  const ext = path.extname(f).slice(1) || '(none)';
  byExt[ext] = byExt[ext] || { count: 0, bytes: 0 };
  byExt[ext].count++;
  byExt[ext].bytes += size(f);
}

// What the browser is told to fetch for the shell route: every `defer` script in
// the exported index.html, in document order. This is the honest boot payload
// once route splitting is on — a monolithic export lists one file (the entry),
// an asyncRoutes export lists the runtime, the shared `__common` chunk and the
// entry. A shell with no scripts is reported as `null`, never as 0: an unreadable
// index.html must not look like a passing budget.
const shellScripts = [];
const shellMissing = [];
const html = files.filter((f) => f.endsWith('index.html'));
if (html.length) {
  const src = fs.readFileSync(abs(html[0]), 'utf8');
  for (const m of src.matchAll(/<script\b[^>]*\bsrc="([^"]+?\.js)"[^>]*><\/script>/g)) {
    const rel = m[1].replace(/^\.\//, '').replace(/^\//, '');
    if (files.includes(rel)) shellScripts.push(rel);
    else shellMissing.push(m[1]);
  }
}
const boot = shellScripts.length
  ? {
      scripts: shellScripts.map((f) => ({ chunk: f, bytes: size(f) })),
      bootJsBytes: shellScripts.reduce((a, f) => a + size(f), 0),
      bootGzipBytes: shellScripts.reduce((a, f) => a + gzip(f), 0),
      bootBrotliBytes: shellScripts.reduce((a, f) => a + brotli(f), 0),
      bootNote: html.length ? `${shellScripts.length} defer scripts in ${html[0]}` : 'no index.html',
    }
  : {
      scripts: [], bootJsBytes: null, bootGzipBytes: null, bootBrotliBytes: null,
      bootNote: html.length
        ? `index.html referenced ${shellMissing.length} script(s), none found on disk: ${shellMissing.join(', ') || '(none at all)'}`
        : 'no index.html in the export',
    };

const report = {
  generatedAt: new Date().toISOString(),
  exportDir: dir,
  scan: { files: files.length, jsChunks: js.length, scannedFallback: fallback },
  // `initialJsBytes` is the largest emitted chunk: with a monolithic bundle it IS
  // the initial payload, and once asyncRoutes is on it is still the shared root
  // chunk every route pays for first. `bootJsBytes`/`bootGzipBytes` beside it are
  // the exact shell cost, which is what the §2.1 transfer budget is about.
  initialJsBytes: entryBytes,
  entryChunk: entryFile,
  gzippedEntryBytes: gzip(entryFile),
  brotliEntryBytes: brotli(entryFile),
  ...boot,
  totalJsBytes,
  largestChunks: sizes.slice(0, 6).map(([f, b]) => ({ chunk: f, bytes: b, gzip: gzip(f), brotli: brotli(f) })),
  assets: byExt,
  indexHtmlBytes: files.filter((f) => f.endsWith('.html')).reduce((a, f) => a + size(f), 0),
};

console.log(process.argv.includes('--pretty') ? JSON.stringify(report, null, 2) : JSON.stringify(report));
