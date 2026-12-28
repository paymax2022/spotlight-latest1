#!/usr/bin/env node
/*
 * Compares a measured export against scripts/perf/budgets.json.
 *
 * Verdicts follow PERFORMANCE_BUDGETS.md §1: a deterministic byte budget is a
 * `fail`, a soft one is a `warn`. Anything the lane cannot measure is printed as
 * `not-measured` and never counted as a pass — an absent probe reads like green
 * otherwise, which is the exact failure mode this gate exists to avoid.
 *
 *   node scripts/perf/check-budgets.mjs --web <exportDir> [--hbc <file>] [--apk <file>]
 *       [--artifact <apk|aab|apks>] [--budgets <budgets.json>] [--census]
 *   exit 0 = budgets met (warnings allowed) · 1 = a fail-severity budget broke · 2 = bad input
 *
 * `--budgets` exists so a proposed ratchet can be dry-run before anyone edits the shipped file, and so
 * a test can prove the *file* decides a verdict rather than a `|| 'fail'` fallback in this script. A
 * path that does not resolve exits 2: scoring an artifact against budgets nobody asked for is worse
 * than not scoring it.
 *
 * Step 8 added the artifact census. Before it, `--apk` compared one number — `fs.statSync().size`
 * — while `budgets.json` carried a `native.abis` row that no code read. An APK that grew a second
 * ABI, or that started deflating its `.so` entries (which changes what a phone downloads), or that
 * shipped a 30 MB JS bundle instead of the 19 MB one it shipped, scored the same pass. The rows
 * below read the container's central directory instead of its inode.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { inventoryArtifact, formatInventory } from './apk-inventory.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : null;
};
const DEFAULT_BUDGETS = path.join(ROOT, 'scripts/perf/budgets.json');
const budgetsArg = arg('--budgets');
const budgetsPath = budgetsArg ? path.resolve(budgetsArg) : DEFAULT_BUDGETS;
if (!fs.existsSync(budgetsPath)) {
  console.error(`--budgets "${budgetsArg}" is not a file — refusing to score this artifact against ${DEFAULT_BUDGETS}, which nobody asked for`);
  process.exit(2);
}
/** @type {any} */
let BUDGETS;
try {
  BUDGETS = JSON.parse(fs.readFileSync(budgetsPath, 'utf8'));
} catch (error) {
  console.error(`--budgets "${budgetsPath}" is not readable JSON: ${error instanceof Error ? error.message : error}`);
  process.exit(2);
}

const webDir = arg('--web');
const hbcFile = arg('--hbc');
const apkFile = arg('--apk');
// `--apk` predates the census and stays accepted. Hoisted above the guard because the native rows are
// reachable with no other probe: a release lane that only wants the artifact census must not exit 2
// and print zero rows, which reads exactly like a green gate.
const artifactArg = arg('--artifact') || apkFile;
if (!webDir && !hbcFile && !apkFile && !artifactArg) {
  console.error('usage: check-budgets.mjs [--web <exportDir>] [--hbc <entry.hbc>] [--artifact <app.apk|app.aab|app.apks>] [--census]');
  process.exit(2);
}

const rows = [];
let failures = 0;
const record = (name, budget, verdict, detail) => {
  rows.push({ name, budget, verdict, detail });
  if (verdict === 'fail') failures++;
};

/* ------------------------------------------------------- web payload */

let report = null;
if (webDir) {
  let out;
  try {
    out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/perf/measure-web.mjs'), webDir],
      { encoding: 'utf8', maxBuffer: 64 << 20 });
  } catch (e) {
    console.error(`measure-web.mjs failed for ${webDir}:\n${e.stderr || e.message}`);
    process.exit(e.status === 1 ? 1 : 2);
  }
  report = JSON.parse(out);

  const b = BUDGETS.web.initialJsBytes;
  const limit = Math.round(b.baseline * b.ratchetTolerance);
  const pct = ((report.initialJsBytes / b.baseline - 1) * 100).toFixed(2);
  record('web largest chunk', `${limit.toLocaleString()} B`,
    report.initialJsBytes > limit ? b.severity : 'pass',
    `${report.initialJsBytes.toLocaleString()} B vs baseline ${b.baseline.toLocaleString()} B (${pct > 0 ? '+' : ''}${pct} %)`
    + ` · gzip ${report.gzippedEntryBytes.toLocaleString()} B · brotli ${report.brotliEntryBytes.toLocaleString()} B`);

  // The shell transfer is the number the §2.1 budget is actually about: after
  // route splitting the entry stops being the whole payload, and what a phone
  // downloads before it can paint is the set of scripts index.html defers.
  const bj = BUDGETS.web.bootJsGzipBytes;
  if (bj) {
    if (report.bootGzipBytes == null) {
      record('web boot JS (shell transfer)', `${Math.round(bj.baseline * bj.ratchetTolerance).toLocaleString()} B`,
        bj.unmeasuredSeverity || 'warn', report.bootNote);
    } else {
      const blimit = Math.round(bj.baseline * bj.ratchetTolerance);
      const bpct = ((report.bootGzipBytes / bj.baseline - 1) * 100).toFixed(2);
      record('web boot JS (shell transfer)', `${blimit.toLocaleString()} B gzipped`,
        report.bootGzipBytes > blimit ? bj.severity : 'pass',
        `${report.bootGzipBytes.toLocaleString()} B gzipped vs baseline ${bj.baseline.toLocaleString()} B`
        + ` (${bpct > 0 ? '+' : ''}${bpct} %) · ${report.bootJsBytes.toLocaleString()} B raw`
        + ` · ${report.scripts.length} scripts · brotli ${report.bootBrotliBytes.toLocaleString()} B`);
    }
  }

  const rc = BUDGETS.web.routeChunks;
  // Mirror @expo/cli's getAsyncRoutesFromExpoConfig (start/server/middleware/
  // metroOptions.js) and expo-router's withRouter merge order
  // ({...config.extra.router, ...pluginProps}): an enabled web setting is either
  // the literal `true` or the current mode string, per platform key or scalar.
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8')); } catch { /* fall through to "off" */ }
  const expo = cfg.expo || cfg;
  const pluginEntry = (expo.plugins || []).find((p) => Array.isArray(p) && p[0] === 'expo-router');
  const rawSetting = pluginEntry?.[1]?.asyncRoutes ?? expo?.extra?.router?.asyncRoutes;
  const webSetting = rawSetting && typeof rawSetting === 'object'
    ? (rawSetting.web ?? rawSetting.default)
    : rawSetting;
  const asyncRoutes = webSetting === true || webSetting === 'production';
  if (!asyncRoutes) {
    record('web route chunks', `>= ${rc.min} once asyncRoutes is on`, 'not-measured',
      'extra.router.asyncRoutes is off; one monolithic chunk is expected by design');
  } else if (report.scan.jsChunks >= rc.min) {
    record('web route chunks', `>= ${rc.min}`, 'pass', `${report.scan.jsChunks} emitted chunks`);
  } else {
    record('web route chunks', `>= ${rc.min}`, rc.severity, `${report.scan.jsChunks} emitted chunks`);
  }

  // Source census, not a byte threshold: Metro does not tree-shake, so a single
  // surviving barrel import means the whole 2,046-module icon set is bundled.
  const barrelRe = [/import\s+\{[^}]*\}\s+from\s*['"]lucide-react-native['"]/g,
    /import\s+\*\s+as\s+[A-Za-z0-9_$]+\s+from\s*['"]lucide-react-native['"]/g,
    /require\(\s*['"]lucide-react-native['"]\s*\)/g];
  const walk = (dir, out2 = []) => {
    if (!fs.existsSync(dir)) return out2;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out2);
      else if (/\.(tsx|ts|jsx|js)$/.test(e.name) && !p.endsWith('.d.ts')) out2.push(p);
    }
    return out2;
  };
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  let barrelHits = 0;
  for (const p of [...walk(path.join(ROOT, 'app')), ...walk(path.join(ROOT, 'src'))]) {
    const src = strip(fs.readFileSync(p, 'utf8'));
    if (p.includes(`${path.sep}scripts${path.sep}perf${path.sep}`)) continue;
    for (const re of barrelRe) for (const m of src.matchAll(re)) {
      if (/\btype\b/.test(m[0])) continue; // `import type { LucideIcon }` emits no module reference
      barrelHits++;
    }
  }
  const lb = BUDGETS.web.lucideBarrelImports;
  record('runtime lucide barrel imports', `<= ${lb.max}`,
    barrelHits > lb.max ? lb.severity : 'pass', `${barrelHits} found in app/ + src/`);

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const ab = BUDGETS.web.axiosDependency;
  const hasAxios = Boolean((pkg.dependencies && pkg.dependencies.axios) || (pkg.devDependencies && pkg.devDependencies.axios));
  record('axios dependency', 'absent', hasAxios === ab.present ? 'pass' : ab.severity,
    hasAxios ? 'present in package.json' : 'absent');
} else {
  record('web payload', '—', 'not-measured', 'no --web export dir passed');
}

/* ------------------------------------------------------- native artifacts */

const native = BUDGETS.native;
if (hbcFile && fs.existsSync(hbcFile)) {
  const bytes = fs.statSync(hbcFile).size;
  const limit = Math.round(native.hbcBytes.baseline * native.hbcBytes.ratchetTolerance);
  const pct = ((bytes / native.hbcBytes.baseline - 1) * 100).toFixed(2);
  record('Android entry-*.hbc', `${limit.toLocaleString()} B`, bytes > limit ? native.hbcBytes.severity : 'pass',
    `${bytes.toLocaleString()} B (${pct > 0 ? '+' : ''}${pct} % vs baseline)`);
} else {
  // A passed-but-unreadable path must not read as "nobody asked for this row": an
  // unexpanded shell glob lands here too, and an exit 0 with the native row unmeasured
  // looks exactly like a green native gate.
  record('Android .hbc', `${native.hbcBytes.baseline.toLocaleString()} B baseline`, 'not-measured',
    hbcFile ? `--hbc "${hbcFile}" is not a file — the row was NOT measured (an unexpanded glob reads like this)`
            : 'no --hbc passed (needs a release export; a dev bundle is not a production number)');
}
const mb = (n) => `${(n / (1024 * 1024)).toFixed(2)} MB`;
const kbs = (n) => `${Math.round(n / 1024).toLocaleString('en-US')} KB`;
if (artifactArg && fs.existsSync(artifactArg)) {
  const containerBytes = fs.statSync(artifactArg).size;
  const apkLimit = native.apkBytes.limit.toLocaleString();

  /** @type {Record<string, string>} */
  const bLabel = {
    nativeLibsRawBytes: 'native libraries (.so)',
    featurePayloadRawBytes: 'splittable feature payload',
    bundleBytesInArtifact: 'JS bundle inside artifact',
  };

  /** @param {string} key @param {number} value @param {string} detail @param {string} unit */
  const ratchet = (key, value, detail, unit) => {
    const b = native[key];
    if (!b) {
      record(bLabel[key], '—', 'not-measured', `${detail} · no \`native.${key}\` row in budgets.json`);
      return;
    }
    const limit = Math.round((b.baseline ?? b.max ?? b.limit) * (b.ratchetTolerance ?? 1));
    record(bLabel[key], `${limit.toLocaleString()} ${unit}`, value > limit ? (b.severity || 'fail') : 'pass',
      `${detail}${value > limit ? ` — over by ${(((value / limit) - 1) * 100).toFixed(1)} %` : ''}`);
  };

  let inv = null;
  let censusError = null;
  try {
    inv = inventoryArtifact(artifactArg);
  } catch (error) {
    // An unreadable artifact is a gate failure, not a skipped row: the alternative is a green
    // release lane whose native census silently never ran.
    censusError = error instanceof Error ? error.message : String(error);
    record('Artifact census', 'parses', native.artifactParses?.severity || 'fail',
      `${artifactArg}: ${censusError}`);
  }

  // Only an APK is a download. An AAB container is an upload whose biggest member is a ProGuard map
  // no device ever receives, and an .apks is a set a device installs three files from — scoring
  // either under the install ceiling turns a byte the store never counts into an OK.
  if (censusError) {
    record('Reference APK', `${apkLimit} B`, 'not-measured',
      `${containerBytes.toLocaleString()} B on disk, but the container does not parse — `
      + 'the install figure is unknown, not within budget');
    record('ABI census', (native.abis?.allowed || []).join(' | '), 'not-measured',
      'the census could not read this artifact, so the ABI row is unevaluated');
  } else if (inv.kind !== 'apk') {
    record('Reference APK', `${apkLimit} B`, 'not-measured',
      inv.kind === 'aab'
        ? `${mb(containerBytes)} is an AAB *upload*, not a download: ${inv.metadata.count} BUNDLE-METADATA `
          + `files hold ${mb(inv.metadata.storedBytes)} of it that never reaches a device. Pass the `
          + 'bundletool-built .apks (or the standalone APK) for the install figure this budget is about'
        : `${mb(containerBytes)} is a split set; one device installs one master + one density + one ABI `
          + '— see the Split set downloads row below for those numbers');
  } else {
    record('Reference APK', `${apkLimit} B`,
      containerBytes > native.apkBytes.limit ? native.apkBytes.severity : 'pass',
      `${containerBytes.toLocaleString()} B container (${mb(containerBytes)})`);
  }

  if (inv) {
    // Read the rollup, never the outer entries: the top level of an .apks holds ten nested APKs and
    // no `.so`, so the outer census reports 0 native bytes and every native budget passes on nothing.
    const r = inv.rollup;
    const folded = inv.kind === 'apks' && inv.splits.length > 0
      ? ` · rolled up across ${inv.splits.length} splits` : '';
    /** A census with no native code cannot certify the native rows. */
    const bare = r.nativeLibs.count === 0;
    const allowed = (native.abis?.allowed || []).join(' | ');

    if (bare) {
      record('ABI census', allowed, 'not-measured',
        `no .so anywhere in ${inv.kind === 'apks' ? `the ${inv.splits.length} splits of` : 'this'} `
        + `${inv.file} — an empty native census is not a pass`);
      record('native libraries (.so)', '—', 'not-measured',
        'no `.so` entries measured, so the ratchet has nothing to compare');
      record('splittable feature payload', '—', 'not-measured',
        'no native payload attributed to webrtc/maplibre/mlkit');
    } else {
      const extra = r.abis.filter((a) => !(native.abis?.allowed || []).includes(a));
      record('ABI census', allowed, extra.length ? (native.abis?.severity || 'fail') : 'pass',
        `${r.abis.length} ABI(s) [${r.abis.join(', ') || 'none'}] · ${r.nativeLibs.count} .so files${folded}`
        + (extra.length ? ` · unlisted: ${extra.join(', ')} (adding an ABI needs an ADR)` : ''));

      ratchet('nativeLibsRawBytes', r.nativeLibs.rawBytes,
        `${mb(r.nativeLibs.rawBytes)} raw across ${r.nativeLibs.count} libraries · `
        + `${r.nativeLibs.storedCount} Stored / ${r.nativeLibs.deflatedCount} Deflated`
        + (r.nativeLibs.deflatedCount === 0
          ? ' (extractNativeLibs=false → raw = installed bytes; get-size calls the transfer smaller)'
          : ' (deflated: container understates the install)') + folded,
        'B');

      const feat = r.features;
      const splittable = feat.webrtc.rawBytes + feat.maplibre.rawBytes + feat.mlkit.rawBytes;
      ratchet('featurePayloadRawBytes', splittable,
        `webrtc ${kbs(feat.webrtc.rawBytes)} + maplibre ${kbs(feat.maplibre.rawBytes)} + mlkit ${kbs(feat.mlkit.rawBytes)}`
        + ` (models ${kbs(feat.mlkit.assetsRawBytes)}) = ${mb(splittable)}, i.e. `
        + `${((splittable / Math.max(1, r.nativeLibs.rawBytes)) * 100).toFixed(0)} % of native bytes${folded}`,
        'B');
    }

    ratchet('bundleBytesInArtifact', r.jsBundle.rawBytes,
      `${mb(r.jsBundle.rawBytes)} raw / ${kbs(r.jsBundle.storedBytes)} in-container at ${r.jsBundle.name || '(no bundle found)'}`
      + (r.jsBundle.split ? ` inside ${r.jsBundle.split}` : ''),
      'B');

    const fb = native.fontsInArtifact;
    if (fb) {
      record('Font assets inside artifact', `<= ${fb.max}`,
        r.fonts.count > fb.max ? (fb.severity || 'warn') : 'pass',
        `${r.fonts.count} files ${kbs(r.fonts.rawBytes)} (${r.fonts.names.slice(0, 2).map((n) => n.split('/').pop()).join(', ')}${r.fonts.count > 2 ? ', …' : ''})`
        + ' — AGP ships these as res/XX.ttf or base/res/raw/*, so an assets/fonts/ glob finds none of them');
    } else {
      record('Font assets inside artifact', '—', 'not-measured', `${r.fonts.count} files, no budget row`);
    }

    if (r.metadata.count) {
      record('Bundle metadata (upload-only)', 'informational', 'pass',
        `${r.metadata.count} files · ${mb(r.metadata.rawBytes)} raw / ${mb(r.metadata.storedBytes)} of the `
        + `${mb(inv.containerBytes)} container (${((r.metadata.storedBytes / Math.max(1, inv.containerBytes)) * 100).toFixed(1)} %)`
        + ' — proguard.map + .sym; no device ever receives these');
    }
    if (inv.splits.length) {
      const top = [...inv.splits].sort((a, b) => b.containerBytes - a.containerBytes).slice(0, 3);
      const band = inv.install;
      const nm = (s) => s.name.split('/').pop();
      const alt = band.groups.master.length > 1
        ? ` · ${band.groups.master.length} alternative masters (a device gets ONE): `
          + `${band.groups.master.map((s) => `${nm(s)} ${mb(s.containerBytes)}`).join(', ')}` : '';
      const uncl = band.unknown.length
        ? ` · ${band.unknown.length} split(s) in no known dimension: ${band.unknown.map(nm).join(', ')}` : '';
      // The ceiling is scored here against APK FILE BYTES: one master + one ABI split + one density, summed as
      // they sit in the .apks. That is the unit the reference APK row (64,985,503 B) was written in, and it is
      // what extract-apks reproduces byte-for-byte — but it is NOT the transfer figure. `bundletool get-size
      // total` answers 36,058,295–36,307,135 B for the same container because it deflates each APK, and which
      // of the two the 65 MiB store band means is unresolved (budgets.json $artifact.downloadMetric). If even
      // the lightest device cannot fit in this unit, no shape can: that is a fail, not a note.
      record('Split set downloads', `${apkLimit} B`,
        band.minBytes > native.apkBytes.limit ? native.apkBytes.severity
          : band.maxBytes > native.apkBytes.limit ? 'warn' : 'pass',
        `APK file bytes: lightest device ${band.minBytes.toLocaleString('en-US')} B · heaviest device `
        + `${band.maxBytes.toLocaleString('en-US')} B · ${inv.splits.length} splits, one device installs `
        + `one master + one density + one ABI · largest: ${top.map((x) => `${nm(x)} ${mb(x.containerBytes)}`).join(' · ')}`
        + `${alt}${uncl} · ceiling ${apkLimit} B`);
    }
    if (process.argv.includes('--census')) console.log(formatInventory(inv, 12));
  }
} else {
  record('APK', `${native.apkBytes.limit.toLocaleString()} B`, 'not-measured',
    artifactArg ? `--artifact "${artifactArg}" is not a file — the row was NOT measured` : 'no --artifact/--apk passed');
  record('ABI census', (native.abis?.allowed || []).join(' | '), 'not-measured',
    'no artifact passed — the ABI row is unevaluated, which is the hole Step 8 closed');
}

/* --------------------------------------------------------------- report */

const w = Math.max(...rows.map((r) => r.name.length));
console.log('PERFORMANCE BUDGETS — docs/performance/PERFORMANCE_BUDGETS.md §2');
console.log('-'.repeat(w + 60));
for (const r of rows) {
  const mark = { pass: 'OK  ', warn: 'WARN', fail: 'FAIL', 'not-measured': 'N/A ' }[r.verdict];
  console.log(`${mark}  ${r.name.padEnd(w)}  ${r.detail}`);
  if (r.budget !== '—' && r.verdict !== 'not-measured') console.log(`      ${' '.repeat(w)}  budget: ${r.budget}`);
}
console.log('-'.repeat(w + 60));
const warns = rows.filter((r) => r.verdict === 'warn').length;
const nas = rows.filter((r) => r.verdict === 'not-measured').length;
console.log(`${rows.length - warns - nas - failures} pass · ${warns} warn · ${failures} fail · ${nas} not-measured`);
if (report) {
  console.log(`largest chunks: ${report.largestChunks.map((c) => `${c.bytes.toLocaleString()} B ${path.basename(c.chunk)}`).join(' · ')}`);
}
process.exit(failures ? 1 : 0);
