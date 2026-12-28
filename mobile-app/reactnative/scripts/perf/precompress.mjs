#!/usr/bin/env node
/**
 * Step 5 — turns the brotli number in PERFORMANCE_BUDGETS.md §2.1 into bytes on disk.
 *
 * The budget already records both encodings for the boot payload (1,878,771 B gzipped
 * vs 1,400,082 B brotli on the 2026-12-16 tree: 25.5 % fewer bytes for no code change),
 * but that saving is only arithmetic until something writes the compressed files and a
 * server hands them out. This script writes them; `scripts/perf/serve-export.mjs` hands
 * them out. Neither touches the sources: every output is a sibling with a `.br` / `.gz`
 * suffix, so an export dir stays servable by any static server even after this runs.
 *
 * The compressor calls are deliberately the same two lines measure-web.mjs:60-61 uses —
 * `zlib.gzipSync(buf)` and `zlib.brotliCompressSync(buf)` with Node defaults (gzip default
 * level, brotli quality 11). Using a different level here would produce a second set of
 * numbers that disagree with the budget, which is the failure this repo has been careful
 * about all week: a gate and a measurement must not disagree about what a byte is.
 *
 *   node scripts/perf/precompress.mjs <exportDir>            # JSON report to stdout
 *   node scripts/perf/precompress.mjs <exportDir> --quiet     # exit code only
 *
 * exit 0 = pass written · 1 = the directory has nothing servable · 2 = bad input
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/**
 * Text-shaped export assets. Everything a browser parses or reflows: JS, CSS, HTML,
 * SVG, JSON source maps, and raw TTF (which is uncompressed and gives up ~50 %).
 *
 * Excluded on purpose: png/jpeg/webp/gif/woff2/mp4 are already entropy-coded, so
 * compressing them spends CPU for ~0 bytes and would pad the savings column with
 * non-wins; `.hbc` is Hermes bytecode shipped inside the native binary, never over
 * HTTP here; `.br`/`.gz` are this script's own siblings (see planTargets).
 */
const COMPRESSIBLE_EXT = new Set(['.js', '.mjs', '.cjs', '.css', '.html', '.htm', '.svg', '.json', '.map', '.txt', '.ttf', '.woff']);
const ALREADY_COMPRESSED = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.ico', '.woff2', '.mp4', '.webm', '.mov', '.hbc', '.br', '.gz', '.zip', '.ttf.zip']);

export function isCompressible(rel) {
  const ext = path.extname(rel).toLowerCase();
  return COMPRESSIBLE_EXT.has(ext);
}

/** Every compressible source in the tree, sorted, siblings excluded. */
export function planTargets(dir) {
  const out = [];
  const walk = (abs) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(abs, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      const rel = path.relative(dir, p).split(path.sep).join('/');
      // a previous pass leaves `main.js.br` next to `main.js`; recompressing a
      // compressed file would double-count its bytes in every total below.
      if (rel.endsWith('.br') || rel.endsWith('.gz')) continue;
      if (isCompressible(rel)) out.push(rel);
    }
  };
  walk(dir);
  return out.sort();
}

function allFiles(dir) {
  const out = [];
  const walk = (abs) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(abs, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(dir, p).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

const pct = (a, b) => (b ? Number(((100 * a) / b).toFixed(1)) : null);

/**
 * Write `.br` / `.gz` siblings for every compressible file that shrinks.
 *
 * A sibling is only written when it is smaller than its source. Brotli and gzip both
 * add framing, so a 10-byte file "compresses" to something larger; serving that behind
 * `Content-Encoding` would transfer more bytes than the raw file it replaces. Such files
 * are reported under `skipped` with reason `no-gain` rather than silently dropped, so an
 * operator can tell "nothing to do" apart from "nothing found".
 */
/**
 * `br`/`gz` are absent on a row when that encoding lost to the raw file, so they are optional
 * rather than nullable — the reason the totals are `number|null` (see the "nothing to do" case
 * in the doc block above). Declared for consumers: the ratchet gate and tests/unit/perf.
 *
 * @typedef {{ file: string, raw: number, br?: number, gz?: number, emitted?: string[] }} TargetRow
 * @typedef {{ files: number, raw: number|null, gz: number|null, br: number|null,
 *   brVsGzipPct: number|null, savedVsRawBytes: number|null }} Totals
 * @typedef {{ dir: string, generatedAtUtc: string, targets: TargetRow[],
 *   skipped: Array<{ file: string, reason: string, raw?: number }>, totals: Totals }} PrecompressReport
 *
 * @param {string} dir
 * @param {{ encodings?: string[] }} [options]
 * @returns {PrecompressReport}
 */
export function precompress(dir, { encodings = ['br', 'gz'] } = {}) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    const err = new Error(`not a directory: ${dir}`);
    err.code = 'ENODIR';
    throw err;
  }

  const targets = [];
  const skipped = [];

  for (const rel of allFiles(dir)) {
    if (rel.endsWith('.br') || rel.endsWith('.gz')) continue;
    if (!isCompressible(rel)) {
      const ext = path.extname(rel).toLowerCase();
      if (ALREADY_COMPRESSED.has(ext)) skipped.push({ file: rel, reason: 'already-compressed' });
      continue;
    }
    const abs = path.join(dir, rel);
    const buf = fs.readFileSync(abs);
    const raw = buf.length;

    /** @type {TargetRow} */
    const row = { file: rel, raw };
    const written = [];
    if (encodings.includes('br')) {
      const out = zlib.brotliCompressSync(buf);
      if (out.length < raw) { fs.writeFileSync(`${abs}.br`, out); row.br = out.length; written.push('br'); }
    }
    if (encodings.includes('gz')) {
      const out = zlib.gzipSync(buf);
      if (out.length < raw) { fs.writeFileSync(`${abs}.gz`, out); row.gz = out.length; written.push('gz'); }
    }

    if (!written.length) {
      skipped.push({ file: rel, reason: 'no-gain', raw });
      continue;
    }
    row.emitted = written;
    targets.push(row);
  }

  const sum = (k) => targets.reduce((s, t) => s + (t[k] ?? 0), 0);
  const totals = {
    files: targets.length,
    raw: targets.length ? sum('raw') : null,
    gz: targets.length ? sum('gz') : null,
    br: targets.length ? sum('br') : null,
  };
  totals.brVsGzipPct = totals.br != null && totals.gz ? pct(totals.br, totals.gz) : null;
  totals.savedVsRawBytes = totals.raw != null ? totals.raw - totals.br : null;

  return { dir, generatedAtUtc: new Date().toISOString(), targets, skipped, totals };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const quiet = args.includes('--quiet');
  const dir = args.find((a) => !a.startsWith('--'));
  if (!dir) {
    console.error('usage: precompress.mjs <exportDir> [--quiet]');
    process.exit(2);
  }
  let report;
  try {
    report = precompress(path.resolve(dir));
  } catch (e) {
    if (e.code === 'ENODIR') { console.error(e.message); process.exit(2); }
    throw e;
  }
  if (!quiet) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  const { totals, skipped } = report;
  if (!totals.files) {
    console.error(`no compressible files found under ${dir} — the export is empty or the path is wrong`);
    process.exit(1);
  }
  console.error(
    `${totals.files} files compressed · ${totals.raw.toLocaleString()} B raw → `
    + `${totals.gz.toLocaleString()} B gz → ${totals.br.toLocaleString()} B br `
    + `(${totals.brVsGzipPct} % of gzip) · ${skipped.length} skipped`,
  );
  process.exit(0);
}
