/**
 * Step 8, part 2 — the *gate* is what ships, not the tool.
 *
 * `check-budgets.mjs` grew an artifact census block, and every unit test for the reader passed while
 * the wired command printed nothing: the argument guard accepted `--apk` but not `--artifact`, so the
 * process exited 2 with a usage line on stderr and the census block was never reached. A gate that
 * cannot be invoked is not a gate, and a table with zero rows is indistinguishable from a table where
 * every row passed. These tests spawn the real CLI and read its real stdout and exit code.
 *
 * The fixtures stay small on purpose. Byte ratchets are exercised through the rows whose budget is a
 * *count* (`fontsInArtifact.max`) or a *set* (`abis.allowed`); the raw-byte rows are pinned by the
 * measurement recorded in budgets.json rather than by a 45 MB synthetic .so.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { buildZip, bytes } from './fixtures/zip-writer.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const GATE = path.join(ROOT, 'scripts/perf/check-budgets.mjs');

type GateRun = { rc: number | null; out: string; err: string };

function runGate(args: string[]): GateRun {
  const r = spawnSync(process.execPath, [GATE, ...args], { encoding: 'utf8', cwd: ROOT });
  return { rc: r.status, out: r.stdout, err: r.stderr };
}

const dirs: string[] = [];
function artifact(name: string, buf: Buffer): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'budgets-cli-'));
  dirs.push(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, buf);
  return file;
}

test.after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

/**
 * The single row whose verdict is the gate's decision about `name`. A missing row fails here with the
 * table attached: returning null would turn "the gate printed no rows at all" — the exact bug this spec
 * exists to catch — into an unhelpful TypeError on `.mark`.
 *
 */
function rowFor(out: string, name: string) {
  const lines = out.split('\n');
  const isRow = (l: string) => /^[A-Z/ ]{4}\s\s/.test(l);
  const i = lines.findIndex((l) => isRow(l) && l.slice(6).startsWith(name));
  if (i === -1) throw new Error(`no "${name}" row in the gate table:\n${lines.filter(isRow).join('\n') || out}`);
  return { mark: lines[i].slice(0, 4).trim(), detail: lines[i].slice(6 + name.length).trim(), raw: lines[i] };
}

/* ------------------------------------------------------------------ invocation */

test('--artifact alone runs the gate instead of exiting on the usage guard', () => {
  const file = artifact('app.apk', buildZip([
    { name: 'AndroidManifest.xml', data: bytes('<manifest/>') },
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(4_000)) },
  ]));
  const { rc, out, err } = runGate(['--artifact', file]);
  // rc 2 means "bad input": the census never ran, and an empty stdout looks like a clean gate.
  assert.notEqual(rc, 2, `gate rejected its own documented flag: ${err.trim()}`);
  assert.match(out, /PERFORMANCE BUDGETS/);
  const abi = rowFor(out, 'ABI census');
  assert.equal(abi.mark, 'OK', 'arm64-v8a is the allowed ABI');
  assert.match(abi.detail, /arm64-v8a/);
  assert.match(abi.detail, /1 \.so files/);
});

test('an unlisted ABI in the artifact fails the gate and names the ADR rule', () => {
  const file = artifact('two-abi.apk', buildZip([
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(4_000)) },
    { name: 'lib/armeabi-v7a/libmaplibre.so', data: bytes('k'.repeat(3_000)) },
  ]));
  const { rc, out } = runGate(['--artifact', file]);
  const abi = rowFor(out, 'ABI census');
  assert.equal(abi.mark, 'FAIL', 'native.abis.allowed is a fail-severity budget');
  assert.equal(rc, 1, 'a fail-severity breach must be visible in the exit code, not only the table');
  assert.match(abi.detail, /armeabi-v7a/);
  assert.match(abi.detail, /needs an ADR/);
});

test('a passed artifact that cannot be parsed is a failure, never a skipped row', () => {
  // The alternative is a release lane that prints a green native gate because the census silently
  // produced nothing — the same false green §2.3 was written to close one layer up.
  const good = buildZip([
    { name: 'AndroidManifest.xml', data: bytes('<manifest/>') },
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(4_000)) },
  ]);
  const file = artifact('trunc.apk', good.subarray(0, good.length - 10));
  const { rc, out } = runGate(['--artifact', file]);
  const census = rowFor(out, 'Artifact census');
  assert.equal(census.mark, 'FAIL');
  assert.equal(rc, 1);
  assert.match(out, /ABI census/, 'the container-level rows still render from the size that was readable');
});

test('--artifact pointing at a missing file prints N/A, not a silent omission', () => {
  const { rc, out } = runGate(['--artifact', path.join(os.tmpdir(), 'no-such-build.apk')]);
  assert.notEqual(rc, 2, 'a bad path is a measured-as-absent row, not a usage error');
  const abi = rowFor(out, 'ABI census');
  assert.equal(abi.mark, 'N/A');
  assert.match(abi.detail, /not-measured|no artifact|is not a file/);
  assert.equal(rc, 0, 'not-measured is never counted as a pass or a fail');
});

/* ------------------------------------------------- what each container can prove */

test('an AAB container is not scored against the APK download limit', () => {
  // 43,455,330 B is the real vc21 upload; the device download is ~64.6 MB. Passing the upload under
  // the 68,157,440 B install ceiling and printing OK would be a green light for the wrong number.
  const file = artifact('app.aab', buildZip([
    { name: 'BUNDLE-METADATA/com.android.tools.build.gradle/app-metadata.properties', data: bytes('minSdkVersion=24') },
    { name: 'base/manifest/AndroidManifest.xml', data: bytes('<m/>') },
    { name: 'base/lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(4_000)) },
  ]));
  const { rc, out } = runGate(['--artifact', file]);
  const apk = rowFor(out, 'Reference APK');
  assert.equal(apk.mark, 'N/A', 'an upload container cannot satisfy a download budget');
  assert.match(apk.detail, /upload|aab|not a download/i);
  assert.equal(rc, 0);
});

test('font count breaches warn rather than fail, because the row describes an artifact', () => {
  const entries = Array.from({ length: 15 }, (_, i) => ({ name: `res/f${i}.ttf`, data: bytes('F') }));
  entries.push({ name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(4_000)) });
  const file = artifact('many-fonts.apk', buildZip(entries));
  const { rc, out } = runGate(['--artifact', file]);
  const fonts = rowFor(out, 'Font assets inside artifact');
  assert.equal(fonts.mark, 'WARN', 'fontsInArtifact.severity is warn in budgets.json');
  assert.match(fonts.detail, /^15 files/);
  assert.equal(rc, 0, 'a warn-severity row must not break the release lane');
});

test('deflated native libraries change the wording, because the container stops equaling the install', () => {
  const stored = artifact('stored.apk', buildZip([
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(400_000)) },
  ]));
  const deflated = artifact('deflated.apk', buildZip([
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(400_000)), deflate: true },
  ]));
  const a = rowFor(runGate(['--artifact', stored]).out, 'native libraries (.so)');
  const b = rowFor(runGate(['--artifact', deflated]).out, 'native libraries (.so)');
  assert.match(a.detail, /2 Stored|1 Stored/);
  assert.match(a.detail, /extractNativeLibs=false/);
  // The row must not call container bytes a download. `bundletool get-size total` on the vc21 split set answers
  // 36,058,295–36,307,135 B for what this census describes as 64,475,046–73,664,664 B, because it deflates each
  // APK as a stream (reproduced byte-for-byte with `gzip -6`; see budgets.json $artifact.downloadMetric).
  assert.match(a.detail, /raw = installed/, 'name the unit the number is actually in');
  assert.doesNotMatch(a.detail, /raw ≈ download/, 'the transfer figure is a different, smaller number');
  assert.match(b.detail, /0 Stored \/ 1 Deflated/);
  assert.match(b.detail, /understates the install/, 'a Deflated .so means raw bytes are NOT the download');
});

test('--census dumps the per-entry table the audit quotes', () => {
  const file = artifact('app.apk', buildZip([
    { name: 'AndroidManifest.xml', data: bytes('<manifest/>') },
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(4_000)) },
    { name: 'assets/index.android.bundle', data: bytes('B'.repeat(9_000)) },
  ]));
  const plain = runGate(['--artifact', file]);
  const census = runGate(['--artifact', file, '--census']);
  assert.equal(census.rc, plain.rc);
  assert.ok(census.out.length > plain.out.length, '--census adds the inventory below the budget table');
  assert.match(census.out, /index\.android\.bundle/);
  // This census block is what the audit tables get transcribed from, so its unit has to be right: the stored
  // `.so` total is installed/container bytes, and `bundletool get-size total` deflates the same APK to roughly
  // 45 % of that (measured 2026-12-18). Printing "raw ≈ download" here seeded a claim §2 of the delivery doc
  // then had to walk back.
  assert.match(census.out, /native libs.*raw = installed/, 'the census names the unit it is counting');
  assert.doesNotMatch(census.out, /raw ≈ download/);
});
/* --------------------------------------------------------- the split set at the gate
   The top level of an .apks contains ten nested containers and no `.so`, so the first wired run
   printed six `OK` native rows derived from a zero census — including "0 ABIs, all allowed". A
   budget satisfied by an empty measurement is the exact hole Step 8 was written to close, so the
   gate has to read the rollup across splits.                                            */

test('an ABI that only exists inside a split still breaks the ABI budget', () => {
  const v7 = buildZip([{ name: 'lib/armeabi-v7a/libmaplibre.so', data: bytes('k'.repeat(200_000)) }]);
  const base = buildZip([{ name: 'assets/index.android.bundle', data: bytes('B'.repeat(50_000)) }]);
  const file = artifact('two-abi.apks', buildZip([
    { name: 'toc.pb', data: bytes('t'.repeat(1_464)) },
    { name: 'splits/base-master.apk', data: base },
    { name: 'splits/base-armeabi_v7a.apk', data: v7 },
  ]));
  const { rc, out } = runGate(['--artifact', file]);
  const abi = rowFor(out, 'ABI census');
  assert.match(abi.detail, /armeabi-v7a/, 'the split name and its contents both name the ABI');
  assert.equal(abi.mark, 'FAIL');
  assert.equal(rc, 1);
});

test('a split set reports the native bytes living in its splits, not zero', () => {
  const v8 = buildZip([
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(100_000)) },
    { name: 'lib/arm64-v8a/libhermes.so', data: bytes('H'.repeat(10_000)) },
  ]);
  const file = artifact('one-abi.apks', buildZip([
    { name: 'toc.pb', data: bytes('t') },
    { name: 'splits/base-arm64_v8a.apk', data: v8 },
    { name: 'splits/base-master.apk', data: buildZip([{ name: 'assets/index.android.bundle', data: bytes('B'.repeat(30_000)) }]) },
  ]));
  const { rc, out } = runGate(['--artifact', file]);
  const libs = rowFor(out, 'native libraries (.so)');
  assert.match(libs.detail, /2 libraries/, 'rolled up across the split set');
  assert.match(libs.detail, /0\.10 MB raw/);
  const bundle = rowFor(out, 'JS bundle inside artifact');
  // The bundle lives in base-master.apk, so the row has to name the split it folded it up from.
  assert.match(bundle.detail, /splits\/base-master\.apk/);
  assert.match(bundle.detail, /29 KB|0\.03 MB/, '30,000 raw bytes of JS bundle');
  assert.equal(rc, 0);
});

test('a split set with no measurable payload reads N/A instead of passing', () => {
  // Nothing in this container is native code, so the native rows have no figure — they must not be
  // `OK` because 0 <= budget.
  const file = artifact('empty.apks', buildZip([
    { name: 'toc.pb', data: bytes('t') },
    { name: 'splits/config.en.us.apk', data: buildZip([{ name: 'assets/dexopt/baseline.prof', data: bytes('p') }]) },
  ]));
  const { out } = runGate(['--artifact', file]);
  const libs = rowFor(out, 'native libraries (.so)');
  assert.equal(libs.mark, 'N/A', 'no native payload anywhere in the set is not-measured, not a pass');
  assert.match(libs.detail, /\.so.* measured|empty/i);
  const abi = rowFor(out, 'ABI census');
  assert.equal(abi.mark, 'N/A', 'an empty ABI census cannot certify the allowed-ABI budget');
  assert.match(abi.detail, /not a pass/i);
  assert.match(rowFor(out, 'splittable feature payload').detail, /no native payload/i);
});

/* ------------------------------------------------------- what the *budget file* is allowed to say
   Every severity below is read from budgets.json, not from the code, so an edit to that file can
   disarm the release lane without touching a script or turning a test red. Two holes the mutation
   sweep found: an off-by-one at the font ceiling survived (`>` → `>=` changed nothing anyone tested),
   and the `|| 'fail'` fallbacks survived because the keys they fall back from are present — which is
   only safe while a test pins the file.                                            */

test('a font count exactly at the ceiling reads OK, because the row promises "<= max"', () => {
  const max: number = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/perf/budgets.json'), 'utf8'))
    .native.fontsInArtifact.max;
  const entries = Array.from({ length: max }, (_, i) => ({ name: `res/f${i}.ttf`, data: bytes('F') }));
  entries.push({ name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(4_000)) });
  const { rc, out } = runGate(['--artifact', artifact('at-ceiling.apk', buildZip(entries))]);
  const fonts = rowFor(out, 'Font assets inside artifact');
  assert.equal(fonts.mark, 'OK', `${max} files is inside "<= ${max}"; only ${max + 1} breaches it`);
  assert.match(fonts.detail, new RegExp(`^${max} files`));
  assert.equal(rc, 0);
});

test('the artifact rows the gate depends on are declared fail-severity in budgets.json', () => {
  // `abis.severity` and `artifactParses.severity` decide whether a breach breaks the lane. The code's
  // `|| 'fail'` fallbacks are unreachable while these keys exist, so this is the assertion that makes
  // the file itself part of the contract rather than an unwatched input.
  const native: any = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/perf/budgets.json'), 'utf8')).native;
  assert.deepEqual(native.abis.allowed, ['arm64-v8a'], 'widening the allowlist is an ADR, not a quiet edit');
  assert.equal(native.abis.severity, 'fail');
  assert.equal(native.apkBytes.severity, 'fail');
  assert.equal(native.artifactParses.severity, 'fail', 'an unreadable artifact must break the lane, not skip');
  assert.equal(native.nativeLibsRawBytes.severity, 'fail');
  assert.equal(native.featurePayloadRawBytes.severity, 'fail');
  assert.equal(native.fontsInArtifact.severity, 'warn', 'the font ceiling describes an artifact, not the source tree');
});

/* ------------------------------------------------------- install band vs the APK ceiling */

/** Copy of the shipped budgets file with one value moved, so a ratchet can be dry-run without editing the repo. */
function budgetsPatch(mutate: (b: any) => void): string {
  const b = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/perf/budgets.json'), 'utf8'));
  mutate(b);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'budgets-cfg-'));
  dirs.push(dir);
  const file = path.join(dir, 'budgets.json');
  fs.writeFileSync(file, JSON.stringify(b, null, 2));
  return file;
}

/**
 * ~38 KB of real container. Two alternative masters on purpose: the difference between them is the
 * only thing that separates "every device breaches the ceiling" from "the heaviest one does", and an
 * install band built from a single master cannot tell those two verdicts apart.
 */
function splitSet(): Buffer {
  return buildZip([
    { name: 'toc.pb', data: bytes('t'.repeat(12)) },
    { name: 'splits/base-master.apk', data: buildZip([{ name: 'assets/index.android.bundle', data: bytes('B'.repeat(9_000)) }]) },
    { name: 'splits/base-master_2.apk', data: buildZip([{ name: 'assets/index.android.bundle', data: bytes('B'.repeat(16_000)) }]) },
    { name: 'splits/base-arm64_v8a.apk', data: buildZip([{ name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(12_000)) }]) },
    { name: 'splits/base-xxhdpi.apk', data: buildZip([{ name: 'assets/f.bin', data: bytes('d'.repeat(500)) }]) },
  ]);
}

test('a split set whose lightest device exceeds the ceiling fails the gate', () => {
  // The shipped row was `informational / pass` for every set, so an upload that no phone can download
  // inside the store-warning band still went green.
  const file = artifact('heavy.apks', splitSet());
  const budgets = budgetsPatch((b) => { b.native.apkBytes.limit = 20_000; });
  const { rc, out } = runGate(['--artifact', file, '--budgets', budgets]);
  const row = rowFor(out, 'Split set downloads');
  assert.equal(row.mark, 'FAIL', row.raw);
  assert.match(row.detail, /^APK file bytes: lightest device [\d,]+ B · heaviest device [\d,]+ B · 4 splits/,
    'the band is in container bytes, and the row has to say so — get-size would print ~36 MB for the same set');
  assert.match(row.detail, /ceiling 20,000 B$/, 'the number printed is the one from the patched file');
  assert.equal(rc, 1, 'a fail-severity breach of the install ceiling breaks the lane');
});

test('a set that only the heaviest device breaches reads WARN, not FAIL', () => {
  // One alternative master fits, the other does not. That is a decision to record, not a lane to break.
  const file = artifact('band.apks', splitSet());
  const budgets = budgetsPatch((b) => { b.native.apkBytes.limit = 25_000; });
  const { rc, out } = runGate(['--artifact', file, '--budgets', budgets]);
  assert.equal(rowFor(out, 'Split set downloads').mark, 'WARN');
  assert.equal(rc, 0, 'warnings are allowed at exit 0 (§1)');
});

test('the two alternative masters are named, because which one installs is not knowable here', () => {
  const { out } = runGate(['--artifact', artifact('alt.apks', splitSet())]);
  const d = rowFor(out, 'Split set downloads').detail;
  assert.match(d, /^APK file bytes: lightest device [\d,]+ B · heaviest device [\d,]+ B · 4 splits/);
  assert.match(d, /2 alternative masters \(a device gets ONE\): base-master\.apk [\d.]+ MB, base-master_2\.apk [\d.]+ MB/,
    'the reason the answer is a band has to be visible in the log, not only in the docs');
});

test('the same set inside the shipped ceiling reads OK', () => {
  const { rc, out } = runGate(['--artifact', artifact('fine.apks', splitSet())]);
  const row = rowFor(out, 'Split set downloads');
  assert.equal(row.mark, 'OK', row.raw);
  assert.match(row.detail, /ceiling 68,157,440 B$/);
  assert.equal(rc, 0);
});

/* ------------------------------------------------------- --budgets is the config contract, testable */

test('--budgets drives a severity the shipped file declares, which the fallback cannot', () => {
  // budgets.json pins `artifactParses.severity: "fail"`, so `|| 'fail'` in the code is unreachable and a
  // mutant that deletes it survives. Pointing the gate at a copy that says "warn" makes the file, not
  // the fallback, the thing under test — and lets a proposed ratchet be dry-run before anyone edits it.
  const junk = artifact('junk.apk', bytes('this is not a zip file at all, not even close'));
  const { rc, out } = runGate(['--artifact', junk, '--budgets', budgetsPatch((b) => { b.native.artifactParses.severity = 'warn'; })]);
  assert.equal(rowFor(out, 'Artifact census').mark, 'WARN', 'severity came from the passed file');
  assert.equal(rc, 0);
});

test('a --budgets path that does not exist exits 2 instead of silently reading the shipped file', () => {
  const { rc, err } = runGate(['--artifact', artifact('a.apk', buildZip([
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(4_000)) },
  ])), '--budgets', path.join(os.tmpdir(), 'no-such-budgets-file.json')]);
  assert.equal(rc, 2, 'falling back to the default config would score the artifact against budgets nobody asked for');
  // Asserting the guard's own wording, not just the exit code: a raw ENOENT from `readFileSync` also
  // exits 2, and a sweep that only checks rc cannot tell "refused" from "crashed on the way to refusing".
  assert.match(err, /is not a file — refusing to score this artifact against/,
    'the message has to name the default it declined to fall back to');
});

test('unparseable --budgets exits 2, and does not fall back to the shipped file', () => {
  // The existence guard above and this parse guard are two layers over the same mistake. Deleting either
  // one must still exit 2 — that redundancy is deliberate, and a mutant that removes one layer is only a
  // survivor if the test cannot see which message the process printed.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'budgets-bad-'));
  dirs.push(dir);
  const broken = path.join(dir, 'budgets.json');
  fs.writeFileSync(broken, '{ "native": { this is not json');
  const { rc, err } = runGate(['--artifact', artifact('b.apk', buildZip([
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(4_000)) },
  ])), '--budgets', broken]);
  assert.equal(rc, 2, 'a half-read config is a broken input, not a pass against the defaults');
  assert.match(err, /is not readable JSON/);
  assert.match(err, new RegExp(path.basename(dir)), 'the path in the error is the file that was passed');
});

/* ------------------------------------------------------- the || fallbacks, now reachable

   Two mutants survived the first sweeps because the code paths they broke could not be entered:
   `native.artifactParses?.severity || 'fail'` and `native.abis?.severity || 'fail'` only read the
   fallback when the budgets file omits the key, and the file shipped in the repo never did. `--budgets`
   makes that input reachable from a test, so the last line of defence is now a line a test can cut.   */

test('a budgets file with no artifactParses row still fails the lane', () => {
  const junk = artifact('fallback.apk', bytes('not a zip, not close to one'));
  const shipped = runGate(['--artifact', junk]);
  assert.equal(rowFor(shipped.out, 'Artifact census').mark, 'FAIL', 'control: the shipped file says fail');
  const stripped = runGate(['--artifact', junk,
    '--budgets', budgetsPatch((b) => { delete b.native.artifactParses; })]);
  assert.equal(rowFor(stripped.out, 'Artifact census').mark, 'FAIL',
    'an omitted severity must default to the strict verdict, never to pass');
  assert.equal(stripped.rc, 1);
});

test('an abis row that lost its severity still fails on an unlisted ABI', () => {
  const stripped = budgetsPatch((b) => { delete b.native.abis.severity; });
  const file = artifact('two-abi-fallback.apk', buildZip([
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(4_000)) },
    { name: 'lib/armeabi-v7a/libmaplibre.so', data: bytes('k'.repeat(3_000)) },
  ]));
  const { rc, out } = runGate(['--artifact', file, '--budgets', stripped]);
  assert.equal(rowFor(out, 'ABI census').mark, 'FAIL', 'the ADR rule does not soften because a key went missing');
  assert.equal(rc, 1);
});

test('a ratchet row with no severity still breaks the lane', () => {
  // `ratchet()` is the shared implementation behind native libraries, splittable payload and bundle
  // bytes, and its `b.severity || 'fail'` is one expression in three places. Deleting the key from a
  // copy of the config reaches it; tightening the baseline is what makes the row breach at all.
  const stripped = budgetsPatch((b) => {
    b.native.nativeLibsRawBytes.baseline = 1_000;
    delete b.native.nativeLibsRawBytes.severity;
  });
  const file = artifact('ratchet.apk', buildZip([
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(4_000)) },
  ]));
  const { rc, out } = runGate(['--artifact', file, '--budgets', stripped]);
  assert.equal(rowFor(out, 'native libraries (.so)').mark, 'FAIL',
    'a missing severity means the strict verdict, so a config typo cannot quietly disarm three rows at once');
  assert.equal(rc, 1);
});

test('the font row falls back to warn, which is the severity the row earned its name for', () => {
  // The last of the four fallbacks. `warn` rather than `fail` is a decision, not an accident: the ceiling
  // describes an artifact AGP produced, not a source-tree rule (§2.3), so a missing key must not turn a
  // font-count breach into either silence or a broken lane.
  const stripped = budgetsPatch((b) => {
    b.native.fontsInArtifact.max = 0;
    delete b.native.fontsInArtifact.severity;
  });
  const file = artifact('one-font.apk', buildZip([
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(4_000)) },
    { name: 'res/4B.ttf', data: bytes('F'.repeat(900)) },
  ]));
  const { rc, out } = runGate(['--artifact', file, '--budgets', stripped]);
  const row = rowFor(out, 'Font assets inside artifact');
  assert.equal(row.mark, 'WARN', `got ${row.mark}: ${row.detail}`);
  assert.equal(rc, 0, 'a warning is allowed at exit 0 (§1) — the fallback must not escalate to a lane break');
});
