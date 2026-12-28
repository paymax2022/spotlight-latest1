/**
 * Step 8 — the native artifact census.
 *
 * `budgets.json` has carried a `native.abis` row ("adding an ABI needs an ADR") since the gate was
 * written, and nothing in the repository ever read an APK to evaluate it. The APK row itself read
 * only `fs.statSync().size`, so a build that quietly grew `armeabi-v7a` next to `arm64-v8a`, or
 * that stopped storing native libs uncompressed, passed. That is the same hole §2.3 was written to
 * close, one layer down: a budget nobody can measure is a sentence, not a gate.
 *
 * `scripts/perf/apk-inventory.mjs` reads an APK/AAB/APKS with no dependency (no bundletool, no
 * unzip) and answers the four questions the release lane actually asks. This spec builds real ZIP
 * containers in memory — including the traps that make hand-rolled ZIP readers lie: a local header
 * whose sizes are zero because a data descriptor was used, an entry list long enough to need
 * ZIP64, and a truncated file.
 *
 * Raw byte values below are chosen so every sum is checkable by hand: each is a distinct small
 * number. The one *compressed* column cannot be — deflate length is data-dependent, and a run of
 * identical bytes compresses to almost nothing — so `BUNDLE_STORED` is measured from the same
 * `deflateRawSync` the fixture writes, which pins the reader against the container without
 * inventing a round number.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { inventoryArtifact, readZipEntries, classifyName } from '../../../scripts/perf/apk-inventory.mjs';
import { buildZip, bytes } from './fixtures/zip-writer.mjs';


const BUNDLE_RAW = 4_000;
const BUNDLE_STORED = zlib.deflateRawSync(Buffer.from('B'.repeat(BUNDLE_RAW))).length;

/**
 * A split lookup that returned `undefined` would make the assertion below it a TypeError rather than a
 * failure that names what the census produced, so the miss is reported with the split list.
 */
function findSplit(inv: ReturnType<typeof inventoryArtifact>, suffix: string) {
  const hit = inv.splits.find((sp) => sp.name.endsWith(suffix));
  if (!hit) throw new Error(`no split ending "${suffix}" in [${inv.splits.map((sp) => sp.name).join(', ')}]`);
  return hit;
}

/** A production-shaped APK: 24 .so files stored, a bundle, fonts, three ABIs' worth of names. */
function apkBuffer() {
  /** @type {ZipEntry[]} */
  const entries = [
    { name: 'AndroidManifest.xml', data: bytes('<manifest/>'), deflate: true },
    { name: 'classes.dex', data: bytes('D'.repeat(1_000)), dataDescriptor: true },
    { name: 'classes2.dex', data: bytes('D'.repeat(500)), dataDescriptor: true },
    { name: 'resources.arsc', data: bytes('R'.repeat(250)) },
    { name: 'res/layout.xml', data: bytes('<l/>') },
    { name: 'assets/app.config', data: bytes('{}'), deflate: true },
    { name: 'assets/index.android.bundle', data: bytes('B'.repeat(BUNDLE_RAW)), deflate: true, dataDescriptor: true },
    { name: 'assets/fonts/Inter.ttf', data: bytes('F'.repeat(700)) },
    { name: 'assets/fonts/SpaceMono.ttf', data: bytes('F'.repeat(300)) },
    { name: 'assets/mlkit_barcode_models/barcode_ssd.tflite', data: bytes('M'.repeat(900)) },
    { name: 'lib/arm64-v8a/liblkjingle_peerconnection_so.so', data: bytes('W'.repeat(6_000)) },
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(5_000)) },
    { name: 'lib/arm64-v8a/libbarhopper_v3.so', data: bytes('S'.repeat(4_000)) },
    { name: 'lib/arm64-v8a/libimage_processing_util_jni.so', data: bytes('s'.repeat(100)) },
    { name: 'lib/arm64-v8a/libreactnative.so', data: bytes('N'.repeat(3_000)) },
    { name: 'lib/arm64-v8a/libhermes.so', data: bytes('H'.repeat(2_000)) },
    { name: 'lib/armeabi-v7a/libmaplibre.so', data: bytes('k'.repeat(1_000)) },
    { name: 'META-INF/CERT.SF', data: bytes('sig') },
  ];
  return buildZip(entries);
}

function writeArtifact(name: string, buf: Buffer): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-inv-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, buf);
  return file;
}

/* ------------------------------------------------------------------ the census */

test('reads sizes from the central directory, not the local headers', () => {
  const file = writeArtifact('app.apk', apkBuffer());
  const entries = readZipEntries(file);
  // Three entries were written with a data descriptor, so their local headers say 0 bytes.
  const bundle = entries.find((e) => e.name === 'assets/index.android.bundle');
  assert.equal(bundle?.rawBytes, 4_000, 'the central directory is the only trustworthy size source');
  assert.equal(entries.length, 18);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('counts native libraries per ABI and names the ABIs it found', () => {
  const inv = inventoryArtifact(writeArtifact('app.apk', apkBuffer()));
  assert.deepEqual(inv.abis, ['arm64-v8a', 'armeabi-v7a']);
  assert.equal(inv.nativeLibs.count, 7);
  assert.equal(inv.nativeLibs.rawBytes, 6_000 + 5_000 + 4_000 + 100 + 3_000 + 2_000 + 1_000);
  // Everything not written with `deflate` must read as Stored: extractNativeLibs=false is what
  // makes the install download cost the raw byte count, so the method is part of the answer.
  assert.equal(inv.nativeLibs.storedCount, 7);
  assert.equal(inv.nativeLibs.deflatedCount, 0);
});

test('buckets the three splittable features and does not miss MLKit satellites', () => {
  const inv = inventoryArtifact(writeArtifact('app.apk', apkBuffer()));
  assert.equal(inv.features.webrtc.rawBytes, 6_000, 'liblkjingle_peerconnection_so.so');
  assert.equal(inv.features.maplibre.rawBytes, 5_000 + 1_000, 'both ABIs of libmaplibre.so');
  // MLKit is the .so plus its JNI helper plus the TFLite models in assets; a bucket that matches
  // only libbarhopper_v3.so understates the scanning feature by the models.
  assert.equal(inv.features.mlkit.rawBytes, 4_000 + 100 + 900);
  assert.deepEqual(inv.features.mlkit.matched.sort(), [
    'assets/mlkit_barcode_models/barcode_ssd.tflite',
    'lib/arm64-v8a/libbarhopper_v3.so',
    'lib/arm64-v8a/libimage_processing_util_jni.so',
  ]);
  assert.equal(inv.features.runtime.rawBytes, 3_000 + 2_000, 'react-native + hermes are not splittable');
});

test('reports the shipped JS bundle and the font assets inside the artifact', () => {
  const inv = inventoryArtifact(writeArtifact('app.apk', apkBuffer()));
  assert.equal(inv.jsBundle.name, 'assets/index.android.bundle');
  assert.equal(inv.jsBundle.rawBytes, BUNDLE_RAW);
  assert.equal(inv.jsBundle.storedBytes, BUNDLE_STORED, 'the container size, not the source size');
  assert.equal(inv.fonts.count, 2);
  assert.equal(inv.fonts.rawBytes, 1_000);
});

test('totals reconcile against the container so an unclassified entry cannot vanish', () => {
  const inv = inventoryArtifact(writeArtifact('app.apk', apkBuffer()));
  assert.equal(inv.dex.rawBytes, 1_500);
  assert.ok(inv.other.rawBytes > 0, 'manifest, assets, res, fonts, models, signature');
  assert.equal(
    inv.nativeLibs.rawBytes + inv.jsBundle.rawBytes + inv.dex.rawBytes + inv.fonts.rawBytes
    + inv.features.mlkit.assetsRawBytes + inv.splitsRawBytes + inv.metadata.rawBytes + inv.other.rawBytes,
    inv.entriesRawBytes,
    'every entry is counted exactly once',
  );
});

test('an .apks exposes each split, because the ABI split is the download', () => {
  const inner = buildZip([
    { name: 'lib/arm64-v8a/liblkjingle_peerconnection_so.so', data: bytes('W'.repeat(3_000)) },
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(2_000)) },
  ]);
  const outer = buildZip([
    { name: 'toc.pb', data: bytes('toc') },
    { name: 'splits/base-master.apk', data: buildZip([{ name: 'assets/index.android.bundle', data: bytes('B'.repeat(900)) }]) },
    { name: 'splits/base-arm64_v8a.apk', data: inner },
  ]);
  const inv = inventoryArtifact(writeArtifact('app.apks', outer));
  assert.equal(inv.kind, 'apks');
  assert.deepEqual(inv.splits.map((s) => s.name).sort(), ['splits/base-arm64_v8a.apk', 'splits/base-master.apk']);
  const abi = findSplit(inv, 'arm64_v8a.apk');
  assert.equal(abi.nativeLibs.rawBytes, 5_000);
  assert.equal(abi.containerBytes, inner.length, 'the stored member is the device download for that split');
});

test('an AAB is identified by BundleConfig.json, not by its extension', () => {
  const buf = buildZip([
    { name: 'BundleConfig.json', data: bytes('{"optimizations":{}}'), deflate: true },
    { name: 'base/manifest/AndroidManifest.xml', data: bytes('<m/>') },
    { name: 'base/lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(1_200)), deflate: true },
  ]);
  const inv = inventoryArtifact(writeArtifact('app-release.aab', buf));
  assert.equal(inv.kind, 'aab');
  assert.equal(inv.nativeLibs.rawBytes, 1_200);
  // AAB entries are deflated in the container even when the served APK stores them, so the two
  // columns must never be collapsed into one — quoting an AAB number as a download would understate it.
  assert.equal(inv.nativeLibs.deflatedCount, 1);
});

test('a truncated or unparseable container throws instead of reporting an empty census', () => {
  const buf = apkBuffer();
  const broken = writeArtifact('trunc.apk', buf.subarray(0, buf.length - 8));
  assert.throws(() => inventoryArtifact(broken), /EOCD|central directory|truncated/i);
  const garbage = writeArtifact('junk.apk', bytes('this is not a zip file at all, not even close'));
  assert.throws(() => readZipEntries(garbage), /not a zip/i);
});

test('refuses a ZIP64 archive it cannot read rather than mis-counting it', () => {
  const entries = Array.from({ length: 65_536 }, (_, i) => ({
    name: `res/z${i}`,
    data: bytes('x'),
  }));
  const file = writeArtifact('many.apk', buildZip(entries));
  // 65,536 entries overflow the 16-bit count, so the writer above stamps 0 and a real archiver
  // would add a ZIP64 record. Either way the reader must not silently report what it finds.
  assert.throws(() => readZipEntries(file), /zip64|too many entries|unsupported/i);
});

test('classifyName puts every entry in exactly one bucket', () => {
  assert.equal(classifyName('lib/arm64-v8a/libmaplibre.so').bucket, 'nativeLibs');
  assert.equal(classifyName('lib/arm64-v8a/libmaplibre.so').abi, 'arm64-v8a');
  assert.equal(classifyName('assets/index.android.bundle').bucket, 'jsBundle');
  assert.equal(classifyName('assets/fonts/Inter.ttf').bucket, 'fonts');
  assert.equal(classifyName('assets/mlkit_barcode_models/m.tflite').bucket, 'mlkitAssets');
  assert.equal(classifyName('classes.dex').bucket, 'dex');
  assert.equal(classifyName('resources.arsc').bucket, 'other');
  assert.equal(classifyName('META-INF/CERT.SF').bucket, 'other');
});

/* ------------------------------------------------- shapes the real artifacts showed

   The four tests below exist because the tool was run against `release-artifacts/` and got them
   wrong. Each one is a claim the *measured* build makes that the synthetic fixture above did not:
   AGP shortens asset paths, the Play Feature Delivery metadata lives outside `base/`, and a modern
   AAB has no `BundleConfig.json` at all. A census that reports 0 fonts for a build shipping 14 of
   them is the false-green this whole step is about.                                */

test('fonts are found at the shortened res/ paths AGP rewrites them to', () => {
  // `release-artifacts/app-release-production.apk` ships assets/fonts/*.ttf as res/Qz.ttf and
  // friends: 14 files, ~1.3 MB, none of them under `assets/`.
  assert.equal(classifyName('res/Qz.ttf').bucket, 'fonts');
  assert.equal(classifyName('assets/fonts/Inter.ttf').bucket, 'fonts');
  const inv = inventoryArtifact(writeArtifact('short.apk', buildZip([
    { name: 'res/Qz.ttf', data: bytes('F'.repeat(94_780)) },
    { name: 'res/4B.ttf', data: bytes('f'.repeat(97_000)) },
    { name: 'res/drawable/splash.png', data: bytes('P'.repeat(113_661)) },
  ])));
  assert.equal(inv.fonts.count, 2, 'two .ttf files, whatever directory they landed in');
  assert.equal(inv.fonts.rawBytes, 94_780 + 97_000);
  assert.equal(inv.other.rawBytes, 113_661, 'the png is not a font');
});

test('upload-only bundle metadata is its own bucket, never payload', () => {
  // The largest single entry in app-release-production-vc21.aab is a 46,232,824-byte ProGuard map
  // under BUNDLE-METADATA/. Counting it as app content would report a 41 MB AAB as if ~46 MB of it
  // were bytes a device receives, which inverts the upload-vs-download distinction §2.3 exists for.
  const inv = inventoryArtifact(writeArtifact('app.aab', buildZip([
    { name: 'base/manifest/AndroidManifest.xml', data: bytes('<m/>') },
    { name: 'base/lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(5_000)) },
    { name: 'BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map', data: bytes('M'.repeat(46_232)) },
    { name: 'BUNDLE-METADATA/com.android.tools.build.debugsymbols/arm64-v8a/libexpo.so.sym', data: bytes('D'.repeat(1_942)) },
  ])));
  assert.equal(inv.metadata.rawBytes, 46_232 + 1_942);
  assert.equal(inv.metadata.count, 2);
  assert.equal(inv.other.rawBytes, 4, 'payload "other" is the 4-byte manifest alone');
  assert.equal(inv.nativeLibs.rawBytes, 5_000);
  assert.equal(
    inv.nativeLibs.rawBytes + inv.metadata.rawBytes + inv.other.rawBytes,
    inv.entriesRawBytes,
  );
});

test('the modern AAB layout is recognised without a BundleConfig.json', () => {
  // bundletool / AGP 8 emit app-metadata.properties and dependencies.pb instead. Keying only on the
  // legacy JSON made the real vc21 bundle read as a plain zip in the census.
  const inv = inventoryArtifact(writeArtifact('app-release.aab', buildZip([
    { name: 'BUNDLE-METADATA/com.android.tools.build.gradle/app-metadata.properties', data: bytes('minSdkVersion=24') },
    { name: 'BUNDLE-METADATA/com.android.tools.build.libraries/dependencies.pb', data: bytes('p'.repeat(40)) },
    { name: 'base/manifest/AndroidManifest.xml', data: bytes('<m/>') },
    { name: 'base/dex/classes.dex', data: bytes('D'.repeat(7_428)) },
  ])));
  assert.equal(inv.kind, 'aab');
  assert.equal(inv.dex.rawBytes, 7_428, 'AAB dex lives under base/dex/, not the container root');
});

test('each split reports the payload that makes it the download', () => {
  // In vc21.apks, base-master.apk is the JS bundle plus both dex files and base-arm64_v8a.apk is
  // every .so. Reading only the ABI split — or only the container size — is what let the ~62 MB
  // total go unexplained in the audit.
  const abi = buildZip([{ name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(5_000)) }]);
  const master = buildZip([
    { name: 'assets/index.android.bundle', data: bytes('B'.repeat(9_000)) },
    { name: 'classes.dex', data: bytes('D'.repeat(4_000)) },
  ]);
  const outer = buildZip([
    { name: 'toc.pb', data: bytes('t'.repeat(1_464)) },
    { name: 'splits/base-arm64_v8a.apk', data: abi },
    { name: 'splits/base-master.apk', data: master },
  ]);
  const inv = inventoryArtifact(writeArtifact('app.apks', outer));
  const m = findSplit(inv, 'base-master.apk');
  const a = findSplit(inv, 'arm64_v8a.apk');
  assert.equal(m.jsBundle.rawBytes, 9_000);
  assert.equal(m.dex.rawBytes, 4_000, 'the code split carries the dex, so its download is not just assets');
  assert.equal(a.nativeLibs.rawBytes, 5_000);
  assert.equal(a.dex.rawBytes, 0);
  assert.deepEqual(a.abis, ['arm64-v8a']);
  assert.equal(inv.metadata.rawBytes, 0, 'toc.pb is a split-set file, not bundle metadata');
});
/* ------------------------------------------------- the split set is the artifact
   A top-level census of an .apks sees ten nested containers and no `.so` at all, because every
   native byte lives inside a split. Rows that read those zeros as "within budget" are the same
   false green Step 8 exists to close, one level up: an empty census and a clean census print the
   same table. `rollup` is the answer the budget rows must quote.                          */

test('an .apks rolls each bucket up across its splits instead of reporting zero', () => {
  const abi = buildZip([
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(5_000)) },
    { name: 'assets/fonts/Inter.ttf', data: bytes('F'.repeat(900)) },
  ]);
  const master = buildZip([
    { name: 'assets/index.android.bundle', data: bytes('B'.repeat(9_000)) },
    { name: 'classes.dex', data: bytes('D'.repeat(4_000)) },
  ]);
  const inv = inventoryArtifact(writeArtifact('app.apks', buildZip([
    { name: 'toc.pb', data: bytes('t'.repeat(1_464)) },
    { name: 'splits/base-arm64_v8a.apk', data: abi },
    { name: 'splits/base-master.apk', data: master },
  ])));
  assert.equal(inv.nativeLibs.count, 0, 'the top level genuinely holds no .so');
  assert.equal(inv.rollup.nativeLibs.count, 1);
  assert.equal(inv.rollup.nativeLibs.rawBytes, 5_000);
  assert.equal(inv.rollup.fonts.count, 1);
  assert.equal(inv.rollup.dex.rawBytes, 4_000);
  assert.deepEqual(inv.rollup.abis, ['arm64-v8a']);
  // Master splits are alternatives (base-master vs base-master_2), so the bundle is the largest one
  // a device could receive, never a sum — adding them would invent bytes no install transfers.
  assert.equal(inv.rollup.jsBundle.rawBytes, 9_000);
  assert.equal(inv.rollup.jsBundle.split, 'splits/base-master.apk');
});

test('a second ABI hiding in a split name is still an unlisted ABI', () => {
  // Play servesarmeabi-v7a from its own split; if the census only looked at the top level, the ABI
  // budget would read "0 ABIs, all allowed" for a build that ships two.
  const v7 = buildZip([{ name: 'lib/armeabi-v7a/libmaplibre.so', data: bytes('k'.repeat(2_000)) }]);
  const inv = inventoryArtifact(writeArtifact('two.apks', buildZip([
    { name: 'splits/base-armeabi_v7a.apk', data: v7 },
    { name: 'splits/config.en.us.apk', data: buildZip([{ name: 'assets/dexopt/baseline.prof', data: bytes('p') }]) },
  ])));
  assert.deepEqual(inv.rollup.abis, ['armeabi-v7a']);
  assert.equal(inv.rollup.nativeLibs.rawBytes, 2_000);
});

test('rollup of a plain APK mirrors the top level so consumers read one shape', () => {
  const inv = inventoryArtifact(writeArtifact('app.apk', apkBuffer()));
  assert.equal(inv.rollup.nativeLibs.rawBytes, inv.nativeLibs.rawBytes);
  assert.deepEqual(inv.rollup.abis, inv.abis);
  assert.equal(inv.rollup.jsBundle.rawBytes, inv.jsBundle.rawBytes);
});
test('alternative master splits contribute each path once, because a device installs one', () => {
  // vc21.apks ships base-master.apk AND base-master_2.apk, each carrying the same 14 fonts, the same
  // three .tflite models and the same 19,067,844-byte bundle. Summing the split set reported 28 fonts
  // (a breach of a 14-font budget that no device can see) and 1,761,776 model bytes (a breach of the
  // feature ratchet). A split set is a *menu*, so the rollup is a union over entry paths.
  const shared = [
    { name: 'assets/mlkit_barcode_models/a.tflite', data: bytes('M'.repeat(880_888)) },
    { name: 'assets/fonts/Inter.ttf', data: bytes('F'.repeat(94_780)) },
    { name: 'classes.dex', data: bytes('D'.repeat(4_000)) },
  ];
  const master = () => [...shared, { name: 'assets/index.android.bundle', data: bytes('B'.repeat(9_000)) }];
  const inv = inventoryArtifact(writeArtifact('alt.apks', buildZip([
    { name: 'toc.pb', data: bytes('t') },
    { name: 'splits/base-master.apk', data: buildZip(master()) },
    { name: 'splits/base-master_2.apk', data: buildZip(master()) },
    { name: 'splits/base-arm64_v8a.apk', data: buildZip([
      { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(5_000)) },
    ]) },
  ])));
  assert.equal(inv.rollup.fonts.rawBytes, 94_780, 'the same font in both masters is one font');
  assert.equal(inv.rollup.fonts.count, 1);
  assert.equal(inv.rollup.features.mlkit.assetsRawBytes, 880_888);
  assert.equal(inv.rollup.dex.rawBytes, 4_000);
  assert.equal(inv.rollup.jsBundle.rawBytes, 9_000);
  assert.equal(inv.rollup.nativeLibs.rawBytes, 5_000, 'a byte unique to one split is still counted');
});

test('the same path at different sizes rolls up to the larger, never both', () => {
  // Density splits legitimately carry different bytes under the same resource path. The device gets
  // one of them; the census quotes the worst case a device could receive rather than the sum.
  const inv = inventoryArtifact(writeArtifact('den.apks', buildZip([
    { name: 'splits/base-mdpi.apk', data: buildZip([{ name: 'res/mipmap/ic.png', data: bytes('a'.repeat(1_000)) }]) },
    { name: 'splits/base-xxhdpi.apk', data: buildZip([{ name: 'res/mipmap/ic.png', data: bytes('b'.repeat(2_500)) }]) },
  ])));
  assert.equal(inv.rollup.other.rawBytes, 2_500);
});

test('a central-directory extra field is stepped over, not read as the next header', () => {
  // Info-ZIP writes an extended-timestamp TLV into every directory record. The AGP containers measured
  // in §Step 8 happen to carry none (verified: 0 of 1,276 APK records, 0 of 1,289 AAB records), so this
  // fixture is the only thing proving the walk adds extraLen. A reader that does not lands inside the
  // padding and either throws "corrupt central directory" or, worse for a gate, counts fewer entries.
  const ts = new Uint8Array([0x55, 0x54, 0x04, 0x00, 0x01, 0x02, 0x03, 0x04]);   // tag 0x5555, len 4
  const inv = inventoryArtifact(writeArtifact('extra.apk', buildZip([
    { name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(6_000)), cdExtra: ts },
    { name: 'assets/index.android.bundle', data: bytes('B'.repeat(BUNDLE_RAW)), cdExtra: ts },
    { name: 'res/4B.ttf', data: bytes('F'.repeat(1_000)), cdExtra: ts },
    { name: 'classes.dex', data: bytes('d'.repeat(4_000)), cdExtra: ts },
  ])));
  assert.equal(inv.entryCount, 4, 'four records, not one before the parser walks off the rail');
  assert.equal(inv.nativeLibs.rawBytes, 6_000);
  assert.equal(inv.fonts.count, 1);
  assert.equal(inv.jsBundle.name, 'assets/index.android.bundle');
  assert.equal(inv.dex.rawBytes, 4_000, 'the last record is still reachable');
});

/*
   The question a release lane asks is not "how big is the menu" but "how big is the meal": a device
   installs ONE master + ONE density + ONE ABI out of the set. `rollup` answers the payload questions
   (union over paths); `install` answers the download question as a band, because which alternative
   master a phone receives is a bundletool/Play decision nothing on this machine can observe.
*/

test('a split set reports the lightest and heaviest single-device install, not the sum of the set', () => {
  const filler = (n: number) => buildZip([{ name: 'assets/f.bin', data: bytes('x'.repeat(n)) }]);
  const inv = inventoryArtifact(writeArtifact('band.apks', buildZip([
    { name: 'toc.pb', data: bytes('t'.repeat(12)) },
    { name: 'splits/base-master.apk', data: filler(9_000) },
    { name: 'splits/base-master_2.apk', data: filler(21_000) },
    { name: 'splits/base-arm64_v8a.apk', data: filler(30_000) },
    { name: 'splits/base-xxhdpi.apk', data: filler(400) },
    { name: 'splits/base-mdpi.apk', data: filler(300) },
  ])));
  const size = (suffix: string) => {
    const s = inv.splits.find((x) => x.name.endsWith(suffix));
    assert.ok(s, `fixture lost ${suffix}`);
    return s!.containerBytes;
  };
  const band = inv.install;
  assert.ok(band, 'a split set always gets an install band');
  assert.equal(band.groups.master.length, 2, 'base-master and base-master_2 are alternatives in one group');
  assert.equal(band.groups.abi.length, 1);
  assert.equal(band.groups.density.length, 2);
  assert.equal(band.minBytes, size('base-master.apk') + size('base-arm64_v8a.apk') + size('base-mdpi.apk'),
    'the lightest device takes the smallest of every group');
  assert.equal(band.maxBytes, size('base-master_2.apk') + size('base-arm64_v8a.apk') + size('base-xxhdpi.apk'),
    'the heaviest takes the largest, still one per group');
  const menu = inv.splits.reduce((a, s) => a + s.containerBytes, 0);
  assert.ok(band.maxBytes < menu, `heaviest device ${band.maxBytes} must be below the whole menu ${menu}`);
  assert.deepEqual(band.unknown, [], 'every name in this fixture maps to a dimension');
});

test('a split in no known dimension is listed, and only raises the heaviest install', () => {
  // `config.en.apk` is a language split. Adding it to the floor would overstate every download (a
  // device already carrying that locale does not fetch it), dropping it silently would understate the
  // ceiling. It goes in `unknown` and contributes to the high end only.
  const inv = inventoryArtifact(writeArtifact('lang.apks', buildZip([
    { name: 'splits/base-arm64_v8a.apk', data: buildZip([{ name: 'lib/arm64-v8a/libmaplibre.so', data: bytes('K'.repeat(3_000)) }]) },
    { name: 'splits/base-master.apk', data: buildZip([{ name: 'assets/index.android.bundle', data: bytes('B'.repeat(9_000)) }]) },
    { name: 'splits/config.en.apk', data: buildZip([{ name: 'assets/f.bin', data: bytes('l'.repeat(5_000)) }]) },
  ])));
  const band = inv.install;
  assert.ok(band, 'a split set always gets an install band');
  assert.equal(band.unknown.length, 1);
  assert.match(band.unknown[0].name, /config\.en\.apk$/);
  assert.equal(band.minBytes,
    band.groups.master[0].containerBytes + band.groups.abi[0].containerBytes);
  assert.equal(band.maxBytes, band.minBytes + band.unknown[0].containerBytes);
});

test('an ABI split is classified by what is inside it when its name does not match a known token', () => {
  // The floor of the band is the number that turns a breach into a `fail`, so a misgrouped split is not
  // cosmetic. bundletool names an ABI split after the ABI, but an ABI it knows and this list does not
  // (`armeabi_v7a_neon`, a vendor build, a future riscv variant) would land in `unknown` on name alone —
  // which empties the ABI group, drops its 3 MB from the floor, and lets a set that no phone can fit
  // report "lightest device is inside the ceiling". The `.so` paths are the ground truth.
  const inv = inventoryArtifact(writeArtifact('odd-abi.apks', buildZip([
    { name: 'splits/base-master.apk', data: buildZip([{ name: 'assets/index.android.bundle', data: bytes('B'.repeat(9_000)) }]) },
    { name: 'splits/base-weird_neon.apk', data: buildZip([{ name: 'lib/armeabi-v7a/libmaplibre.so', data: bytes('K'.repeat(30_000)) }]) },
    { name: 'splits/base-mdpi.apk', data: buildZip([{ name: 'assets/f.bin', data: bytes('l'.repeat(400)) }]) },
  ])));
  const band = inv.install;
  assert.ok(band, 'a split set always gets an install band');
  assert.deepEqual(band.unknown.map((s) => s.name.split('/').pop()), [],
    'a split holding native libraries is an ABI split whatever its filename says');
  assert.equal(band.groups.abi.length, 1);
  assert.equal(band.minBytes,
    band.groups.master[0].containerBytes + band.groups.abi[0].containerBytes + band.groups.density[0].containerBytes,
    'the only ABI split is in every device install, so it belongs to the floor');
});

test('install is only computed for a split set — an APK and an AAB have no menu to fold', () => {
  assert.equal(inventoryArtifact(writeArtifact('app.apk', apkBuffer())).install, null,
    'a single APK installs whole; a band would invent dimensions it does not have');
  const aab = inventoryArtifact(writeArtifact('app-release.aab', buildZip([
    { name: 'BundleConfig.json', data: bytes('{}') },
    { name: 'base/manifest/AndroidManifest.xml', data: bytes('<manifest/>') },
  ])));
  assert.equal(aab.kind, 'aab');
  assert.equal(aab.install, null);
  // The `kind` test, not just `splits.length`, is what makes that promise hold for a container that is
  // both shapes at once: an AAB stores modules as plain paths, so a nested `.apk` inside one means the
  // file is not a bundletool split set and its members are not alternatives a device chooses between.
  const hybrid = inventoryArtifact(writeArtifact('mixed.aab', buildZip([
    { name: 'base/manifest/AndroidManifest.xml', data: bytes('<manifest/>') },
    { name: 'splits/base-master.apk', data: buildZip([{ name: 'assets/index.android.bundle', data: bytes('B'.repeat(9_000)) }]) },
    { name: 'splits/base-xxhdpi.apk', data: buildZip([{ name: 'assets/f.bin', data: bytes('l'.repeat(500)) }]) },
  ])));
  assert.equal(hybrid.kind, 'aab', 'the AAB marker outranks the presence of nested APKs');
  assert.ok(hybrid.splits.length > 0, 'fixture sanity: this container does hold nested APKs');
  assert.equal(hybrid.install, null, 'an upload is not a menu; a band over its members would be fiction');
});
