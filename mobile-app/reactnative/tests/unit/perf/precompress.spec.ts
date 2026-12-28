// PERFORMANCE_BUDGETS.md §2.1 measures the boot payload twice: gzip (what the
// server transfers today) and brotli (what it could transfer). The gap is the
// whole point of Step 5 — 1,878,771 B gz vs 1,400,082 B br on the 2026-12-16 tree,
// −25.5 % for zero code change — but a budget that describes a compression the
// server does not perform is an aspiration, not a gate.
//
// scripts/perf/precompress.mjs turns that number into bytes on disk. The contract
// this spec pins, in order of how each one would bite:
//   - The compressor is `zlib.brotliCompressSync` / `zlib.gzipSync` with Node
//     DEFAULTS, because measure-web.mjs:60-61 budgets against exactly those. A
//     precompressor at a different level produces a second, disagreeing number.
//   - Siblings are never re-compressed. `.gz`/`.br` files live in the tree the walk
//     visits, so a naive glob feeds its own output back in and inflates every total.
//   - A sibling larger than its source is not emitted. Brotli on a 40-byte file
//     costs bytes; serving it would make the "compression" slower than the raw file.
//   - Already-compressed types (png, jpeg, woff2, mp4) are skipped, not silently
//     included at a ~0 % ratio that reads as a win in the totals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { precompress, planTargets, isCompressible } from '../../../scripts/perf/precompress.mjs';

/** A throwaway export tree. Returned path is removed on process exit. */
function fixture(files: Record<string, string | Buffer>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-precompress-'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  }
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const js = (n: number) => 'const x = "' + 'a'.repeat(n) + '";\n';

test('a compressible file gets .br and .gz siblings of the exact bytes Node defaults produce', () => {
  const body = js(4000);
  const dir = fixture({ 'main.js': body });
  const report = precompress(dir);

  const buf = Buffer.from(body);
  assert.equal(report.totals.files, 1, 'one source file compressed');
  const [row] = report.targets;
  assert.equal(row.file, 'main.js');
  assert.equal(row.raw, buf.length);
  assert.equal(row.br, zlib.brotliCompressSync(buf).length, 'must match measure-web.mjs brotli()');
  assert.equal(row.gz, zlib.gzipSync(buf).length, 'must match measure-web.mjs gzip()');

  assert.equal(fs.readFileSync(path.join(dir, 'main.js.br')).length, row.br);
  assert.equal(fs.readFileSync(path.join(dir, 'main.js.gz')).length, row.gz);
  // the siblings must decode back to the source, or the server would ship corrupt JS
  assert.equal(zlib.brotliDecompressSync(fs.readFileSync(path.join(dir, 'main.js.br'))).toString(), body);
  assert.equal(zlib.gunzipSync(fs.readFileSync(path.join(dir, 'main.js.gz'))).toString(), body);
});

test('the source files are never modified and the siblings are the only additions', () => {
  const dir = fixture({ 'a.js': js(2000), 'styles/app.css': '.x{color:red}'.repeat(200) });
  const before = new Map(['a.js', 'styles/app.css'].map((f) => [f, fs.readFileSync(path.join(dir, f))]));

  precompress(dir);

  for (const [f, body] of before) {
    assert.deepEqual(fs.readFileSync(path.join(dir, f)), body, `${f} must be byte-identical after the pass`);
  }
  assert.deepEqual(
    [...planTargets(dir)].sort(),
    ['a.js', 'styles/app.css'].sort(),
    'planTargets must not list the siblings it just wrote',
  );
});

test('a second pass re-compresses from the source, so totals do not drift', () => {
  const dir = fixture({ 'main.js': js(4000) });
  const first = precompress(dir);
  const second = precompress(dir);
  assert.deepEqual(second.targets, first.targets, 'running the gate twice must be idempotent');
  assert.equal(second.totals.br, first.totals.br);
});

test('a sibling that would be larger than its source is not emitted', () => {
  // 12 bytes: brotli and gzip both add framing, so the "compressed" file is bigger
  // than the raw one. Emitting it would let a server advertise a transfer larger
  // than the file it stands for.
  const dir = fixture({ 'tiny.js': 'var a=1;\n' });
  const report = precompress(dir);
  assert.equal(report.targets.length, 0, 'nothing to gain, nothing emitted');
  assert.equal(report.skipped.length, 1);
  assert.equal(report.skipped[0].reason, 'no-gain');
  assert.equal(fs.existsSync(path.join(dir, 'tiny.js.br')), false);
  assert.equal(fs.existsSync(path.join(dir, 'tiny.js.gz')), false);
});

test('already-compressed formats are skipped rather than counted as a win', () => {
  const dir = fixture({
    'hero.png': Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(3000, 7)]),
    'intro.mp4': Buffer.alloc(2000, 3),
    'f.woff2': Buffer.alloc(2000, 5),
    'app.js': js(4000),
  });
  const report = precompress(dir);
  assert.deepEqual(report.targets.map((t) => t.file), ['app.js'], 'only the text asset is compressed');
  assert.deepEqual(report.skipped.map((s) => s.file).sort(), ['f.woff2', 'hero.png', 'intro.mp4']);
  assert.ok(report.skipped.every((s) => s.reason === 'already-compressed'), 'with the reason recorded');
});

test('isCompressible accepts text types and rejects image and media types', () => {
  for (const f of ['a.js', 'a.mjs', 'a.css', 'index.html', 'i.svg', 'm.json', 'f.ttf', 'a.js.map']) {
    assert.ok(isCompressible(f), `${f} is text-shaped and compresses well`);
  }
  for (const f of ['a.png', 'a.jpg', 'a.jpeg', 'a.webp', 'a.gif', 'a.woff2', 'a.mp4', 'a.hbc', 'a.br', 'a.gz']) {
    assert.ok(!isCompressible(f), `${f} is already compressed or is a sibling`);
  }
});

test('totals are the sum of the rows, and br is reported as a share of gz', () => {
  const dir = fixture({ 'a.js': js(6000), 'b.css': '.q{margin:0}'.repeat(900) });
  const { targets, totals } = precompress(dir);
  assert.equal(totals.files, 2);
  assert.equal(totals.raw, targets.reduce((s, t) => s + t.raw, 0));
  assert.equal(totals.gz, targets.reduce((s, t) => s + (t.gz ?? 0), 0));
  assert.equal(totals.br, targets.reduce((s, t) => s + (t.br ?? 0), 0));
  // Both encodings won on this input, so the totals are figures rather than null; assert.fail is
  // typed never, which is what lets the two lines below use them without a "possibly null" cast.
  if (totals.br === null || totals.gz === null) assert.fail(`totals lost their figures: ${JSON.stringify(totals)}`);
  assert.equal(totals.brVsGzipPct, Number(((100 * totals.br) / totals.gz).toFixed(1)));
  assert.ok(totals.br < totals.gz, 'on real text brotli beats gzip; the budget row depends on it');
});

test('an empty export dir yields zero rows instead of a vacuous pass', () => {
  const dir = fixture({});
  const report = precompress(dir);
  assert.deepEqual(report.targets, []);
  assert.equal(report.totals.files, 0);
  assert.equal(report.totals.raw, null, 'null, not 0 — the same rule measure-web.mjs uses for a missing payload');
});
