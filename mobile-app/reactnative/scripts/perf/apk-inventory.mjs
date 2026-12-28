#!/usr/bin/env node
/**
 * Step 8 — read what actually shipped, not what the build was asked to produce.
 *
 * `budgets.json` has carried `native.abis.allowed = ["arm64-v8a"]` with the note "adding an ABI
 * needs an ADR" since the gate was written, and no code ever opened an APK to evaluate it. The
 * `--apk` row in `check-budgets.mjs` read `fs.statSync().size` alone. Both are the hole §2.3 of the
 * budget doc was written to close, one layer down: a budget nobody can measure is a sentence, not a
 * gate.
 *
 * This module answers, with no dependency beyond Node (no bundletool, no unzip, no zipinfo):
 *
 *   1. which ABIs are inside, and how many `.so` bytes each costs;
 *   2. which of those bytes belong to a splittable feature (WebRTC / MapLibre / MLKit) versus the
 *      unavoidable runtime, and — because Play charges the *device APK* — whether the entries are
 *      Stored or Deflated;
 *   3. how much JS bundle and how many font assets the container really carries;
 *   4. for an `.apks`/split set, the per-split download, which is the number a user's data plan sees.
 *
 * Design notes that the tests exist to protect:
 *
 * - Sizes come from the **central directory**. A local header written with a data descriptor says
 *   0 bytes; a reader that scans local headers reports "this build has no native libraries", which
 *   is indistinguishable from the truth.
 * - ZIP64 is **refused, not guessed**. Silently reading a saturated 16-bit count as a real count
 *   under-reports an archive, and an under-reported census passes every budget.
 * - A truncated container **throws**. An empty census is the most dangerous possible output because
 *   it is green.
 * - Nested `.apk` members of an `.apks` are parsed recursively when Stored, and inflated first when
 *   Deflated, so the split view matches the base+ABI arithmetic a device performs.
 *
 * @typedef {object} ZipEntryView
 * @property {string} name                       entry path inside the container
 * @property {number} rawBytes                    uncompressed size from the central directory
 * @property {number} storedBytes                 compressed size as it occupies the container
 * @property {number} method                     raw ZIP compression-method number
 * @property {string} methodName                  "Stored" | "Deflated" | "method-N"
 * @property {number} offset                      local-header offset
 * @property {boolean} dataDescriptor             local header withheld sizes (0 CRC/sizes there)
 *
 * @typedef {object} Bucket
 * @property {number} count
 * @property {number} rawBytes
 * @property {number} storedBytes
 *
 * @typedef {object} FeatureBucket
 * @property {number} count
 * @property {number} rawBytes
 * @property {number} storedBytes
 * @property {string[]} matched                    entry names attributed to this feature
 *
 * @typedef {object} SplitView
 * @property {string} name
 * @property {number} containerBytes               bytes this split contributes to the download
 * @property {number} rawBytes                     uncompressed payload of the split
 * @property {string[]} abis
 * @property {Bucket} nativeLibs
 * @property {Bucket & { name?: string }} jsBundle
 * @property {Bucket} dex
 * @property {string} [error]                      set when the member could not be parsed
 *
 * @typedef {object} InstallBand
 * @property {{ master: SplitView[], abi: SplitView[], density: SplitView[] }} groups
 * @property {SplitView[]} unknown                 splits in no dimension every device picks from
 * @property {number} minBytes                     lightest install: the smallest of every group
 * @property {number} maxBytes                     heaviest install: the largest of every group, plus every unknown
 *
 * @typedef {object} Inventory
 * @property {string} file
 * @property {'apk' | 'aab' | 'apks' | 'zip'} kind
 * @property {number} containerBytes               on-disk size of the artifact
 * @property {number} entryCount
 * @property {number} entriesRawBytes              sum of central-directory raw sizes
 * @property {number} entriesStoredBytes           sum of central-directory compressed sizes
 * @property {string[]} abis
 * @property {Bucket & { storedCount: number, deflatedCount: number, byAbi: Record<string, Bucket>, largest: Array<{ name: string, rawBytes: number, methodName: string }> }} nativeLibs
 * @property {{ webrtc: FeatureBucket, maplibre: FeatureBucket, mlkit: FeatureBucket & { assetsRawBytes: number }, runtime: FeatureBucket, unattributed: FeatureBucket }} features
 * @property {Bucket & { name?: string, entries: string[] }} jsBundle
 * @property {Bucket} metadata                      BUNDLE-METADATA/** (upload-only)
 * @property {Bucket & { names: string[] }} fonts
 * @property {Bucket} dex
 * @property {Bucket} other
 * @property {number} splitsRawBytes
 * @property {SplitView[]} splits
 * @property {InstallBand | null} install              one device's download, only for a split set
 * @property {Rollup} rollup                        every bucket folded across the split set too
 */

/**
 * @typedef {object} Rollup
 * @property {string[]} abis                        union across the container and its nested APKs
 * @property {Inventory['nativeLibs']} nativeLibs
 * @property {Inventory['fonts']} fonts
 * @property {Inventory['dex']} dex
 * @property {Inventory['metadata']} metadata
 * @property {Inventory['features']} features
 * @property {Inventory['jsBundle'] & { split: string | null }} jsBundle
 * @property {Inventory['other']} other                       unclassified payload in the same set
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const EOCD64_LOCATOR_SIG = 0x07064b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;
const SENTINEL16 = 0xffff;
const SENTINEL32 = 0xffffffff;

/** Bucket names produced by `classifyName`; every entry lands in exactly one of them. */
export const BUCKETS = /** @type {const} */ ([
  'nativeLibs', 'jsBundle', 'fonts', 'mlkitAssets', 'dex', 'splits', 'metadata', 'other',
]);

/**
 * Feature attribution by file name. Deliberately wide on the library name and narrow on the
 * runtime, because a runtime match that swallows `libc++_shared.so` moves bytes from
 * "unattributed" into "not splittable" and quietly changes the Play Feature Delivery argument.
 */
const FEATURE_RULES = /** @type {const} */ ([
  { key: /** @type {'webrtc'} */ ('webrtc'), re: /lkjingle|jingle_peerconnection|libwebrtc|livekit|streaming-rtc/i },
  { key: /** @type {'maplibre'} */ ('maplibre'), re: /maplibre|mapbox|gormaps|vector_tile/i },
  { key: /** @type {'mlkit'} */ ('mlkit'), re: /barhopper|mlkit|libimage_processing_util_jni|google_ml|tflite|zxing/i },
  { key: /** @type {'runtime'} */ ('runtime'), re: /^lib(?:reactnative|hermes|jsi|fbjni|yoga|reactnativeblob)\.so$/i },
]);

/** @returns {Bucket} */
function emptyBucket() {
  return { count: 0, rawBytes: 0, storedBytes: 0 };
}

/** @param {Bucket} bucket @param {number} raw @param {number} stored */
function add(bucket, raw, stored) {
  bucket.count += 1;
  bucket.rawBytes += raw;
  bucket.storedBytes += stored;
}

/**
 * Which census row an entry belongs to, plus the ABI and base name when the path carries them.
 *
 * AAB paths are prefixed with the module (`base/lib/arm64-v8a/…`), so the patterns anchor on a path
 * separator rather than the start of the string; the same classifier therefore serves APK, AAB and
 * split members.
 *
 * @param {string} name
 * @returns {{ bucket: typeof BUCKETS[number], abi: string | null, base: string }}
 */
export function classifyName(name) {
  const base = name.slice(name.lastIndexOf('/') + 1);
  // Play metadata is upload-only: the proguard map and the .so.sym debug symbols never reach a
  // device, so they must not sit in the same bucket as payload. Checked first because their paths
  // contain library-shaped segments.
  if (/^BUNDLE-METADATA\//i.test(name)) {
    return { bucket: 'metadata', abi: null, base };
  }
  const lib = /(?:^|\/)lib\/([^/]+)\/([^/]+)$/.exec(name);
  if (lib && /\.so$/i.test(lib[2])) {
    return { bucket: 'nativeLibs', abi: lib[1], base: lib[2] };
  }
  if (/(?:^|\/)assets\/index(?:\.[a-z0-9]+)?\.bundle$/i.test(name) || /\.hbc$/i.test(name)) {
    return { bucket: 'jsBundle', abi: null, base };
  }
  if (/(?:^|\/)assets\/mlkit_barcode_models\//i.test(name) || /\.tflite$/i.test(name)) {
    return { bucket: 'mlkitAssets', abi: null, base };
  }
  // AGP's resource shortening rewrites assets/fonts/Inter.ttf to res/4B.ttf in a release build, so
  // anchoring on `assets/` reports zero fonts for a build that ships fourteen of them.
  if (/(?:^|\/).*\.(?:ttf|otf|woff2?)$/i.test(name)) {
    return { bucket: 'fonts', abi: null, base };
  }
  if (/(?:^|\/)classes\d*\.dex$/.test(name)) {
    return { bucket: 'dex', abi: null, base };
  }
  if (/\.apk$|\.dex\.jar$/i.test(name)) {
    return { bucket: 'splits', abi: null, base };
  }
  return { bucket: 'other', abi: null, base };
}

/**
 * Locate the end-of-central-directory record by scanning backwards through the comment window.
 * @param {Buffer} buf
 * @returns {{ eocd: number, entries: number, cdSize: number, cdOffset: number }}
 */
function findEocd(buf) {
  const size = buf.length;
  if (size < EOCD_MIN) throw new Error(`not a zip: ${size} bytes is shorter than an end-of-central-directory record`);
  const earliest = Math.max(0, size - EOCD_MIN - MAX_COMMENT);
  for (let i = size - EOCD_MIN; i >= earliest; i--) {
    if (buf.readUInt32LE(i) !== EOCD_SIG) continue;
    const commentLen = buf.readUInt16LE(i + 20);
    // A real EOCD is the last structure in the file; a signature that lands anywhere else is
    // compressed payload that happens to spell PK\x05\x06.
    if (i + EOCD_MIN + commentLen !== size) continue;
    const entries = buf.readUInt16LE(i + 10);
    const cdSize = buf.readUInt32LE(i + 12);
    const cdOffset = buf.readUInt32LE(i + 16);
    return { eocd: i, entries, cdSize, cdOffset };
  }
  // Starts like a zip but has no tail: a truncated download, not a foreign format. Say so, because
  // the caller's alternative is to report an empty census.
  if (buf.readUInt32LE(0) === LOCAL_SIG) {
    throw new Error('truncated zip: local headers present but no end-of-central-directory (EOCD) record');
  }
  throw new Error('not a zip: no end-of-central-directory (EOCD) record found');
}

/**
 * Parse the central directory of an in-memory container.
 *
 * @param {Buffer} buf
 * @param {string} label                used in messages so a nested failure names its member
 * @returns {ZipEntryView[]}
 */
function parseCentralDirectory(buf, label) {
  const { eocd, entries, cdSize, cdOffset } = findEocd(buf);
  const diskEntries = buf.readUInt16LE(eocd + 8);
  const diskWithCd = buf.readUInt16LE(eocd + 6);
  const zip64 = entries === SENTINEL16 || diskEntries === SENTINEL16 || diskWithCd === SENTINEL16
    || cdSize === SENTINEL32 || cdOffset === SENTINEL32;
  if (zip64) {
    const locator = eocd >= 20 && buf.readUInt32LE(eocd - 20) === EOCD64_LOCATOR_SIG;
    throw new Error(
      `zip64 in ${label}: the archive${locator ? ' carries a ZIP64 record' : ' saturates its 16-bit entry count'} `
      + 'and this reader refuses to guess sizes it cannot read',
    );
  }
  if (cdOffset + cdSize > buf.length) {
    throw new Error(`truncated zip: ${label} central directory claims ${cdSize} bytes at ${cdOffset}, file is ${buf.length}`);
  }

  /** @type {ZipEntryView[]} */
  const list = [];
  let p = cdOffset;
  const end = cdOffset + cdSize;
  for (let n = 0; n < entries; n++) {
    if (p + 46 > end || buf.readUInt32LE(p) !== CD_SIG) {
      throw new Error(`corrupt central directory in ${label}: record ${n} is not a directory entry at ${p}`);
    }
    const method = buf.readUInt16LE(p + 10);
    const storedBytes = buf.readUInt32LE(p + 20);
    const rawBytes = buf.readUInt32LE(p + 24);
    if (storedBytes === SENTINEL32 || rawBytes === SENTINEL32) {
      throw new Error(`zip64 in ${label}: entry sizes at record ${n} are saturated`);
    }
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const flags = buf.readUInt16LE(p + 8);
    list.push({
      name,
      rawBytes,
      storedBytes,
      method,
      methodName: method === 0 ? 'Stored' : method === 8 ? 'Deflated' : `method-${method}`,
      offset,
      // Bit 3 of the general purpose flag means the local header deliberately omits crc/sizes.
      dataDescriptor: (flags & 0x08) === 0x08,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (p !== end) {
    throw new Error(`corrupt central directory in ${label}: parsed ${list.length} entries and stopped at ${p}, expected ${end}`);
  }
  return list;
}

/**
 * @param {string} file
 * @returns {ZipEntryView[]}
 */
export function readZipEntries(file) {
  return parseCentralDirectory(fs.readFileSync(file), path.basename(file));
}

/**
 * Extract one member's bytes. Requires the local header for the true data offset, which is not the
 * central-directory offset plus a fixed size: names and extra fields vary per entry.
 *
 * @param {Buffer} buf
 * @param {ZipEntryView} entry
 * @returns {Buffer | null}   null when the local header disagrees with the directory
 */
function extract(buf, entry) {
  const o = entry.offset;
  if (o + 30 > buf.length || buf.readUInt32LE(o) !== LOCAL_SIG) return null;
  const nameLen = buf.readUInt16LE(o + 26);
  const extraLen = buf.readUInt16LE(o + 28);
  const start = o + 30 + nameLen + extraLen;
  const stop = start + entry.storedBytes;
  if (stop > buf.length) return null;
  const raw = buf.subarray(start, stop);
  if (entry.method === 0) return Buffer.from(raw);
  if (entry.method === 8) {
    try {
      return zlib.inflateRawSync(raw);
    } catch {
      return null;
    }
  }
  return null;
}

/** bundletool's own vocabulary; `_` in a split name is the same `-` in an ABI directory. */
const ABI_TOKENS = ['arm64-v8a', 'armeabi-v7a', 'armeabi', 'x86', 'x86_64', 'riscv64'];
const DPI_TOKENS = ['ldpi', 'mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi', 'tvdpi', 'nodpi', 'anydpi'];

/**
 * Fold a split set into the two installs a device could receive.
 *
 * `rollup` answers "what payload does this set contain" (union over paths). This answers the other
 * question — "how much does a phone download" — which is one split per dimension, so summing the set
 * is wrong twice over: it adds the alternative masters, and it adds densities no handset matches.
 * bundletool names the dimensions (`base-arm64_v8a.apk`, `base-xxhdpi.apk`, `base-master_2.apk`); a
 * name it does not use (`config.en.apk`, a feature module's split) may or may not reach a given
 * device, so it raises the ceiling only, never the floor.
 *
 * @param {SplitView[]} splits
 * @returns {InstallBand}
 */
function installBand(splits) {
  /** @type {{ master: SplitView[], abi: SplitView[], density: SplitView[] }} */
  const groups = { master: [], abi: [], density: [] };
  /** @type {SplitView[]} */
  const unknown = [];
  for (const s of splits) {
    const base = (s.name.split('/').pop() || s.name).replace(/\.apk$/i, '');
    const token = /^base-(.+)$/i.exec(base)?.[1] || base;
    const norm = token.replace(/_/g, '-').toLowerCase();
    if (/^master/i.test(token)) groups.master.push(s);
    // Content beats the name where they disagree: a split holding `.so` files is an ABI split.
    else if (ABI_TOKENS.includes(norm) || s.abis.length) groups.abi.push(s);
    else if (DPI_TOKENS.includes(norm)) groups.density.push(s);
    else unknown.push(s);
  }
  /** @param {SplitView[]} list */
  const smallest = (list) => (list.length ? Math.min(...list.map((s) => s.containerBytes)) : 0);
  /** @param {SplitView[]} list */
  const largest = (list) => (list.length ? Math.max(...list.map((s) => s.containerBytes)) : 0);
  const unknownBytes = unknown.reduce((a, s) => a + s.containerBytes, 0);
  return {
    groups,
    unknown,
    minBytes: smallest(groups.master) + smallest(groups.abi) + smallest(groups.density),
    maxBytes: largest(groups.master) + largest(groups.abi) + largest(groups.density) + unknownBytes,
  };
}

/**
 * @param {ZipEntryView[]} entries
 * @param {string} label
 * @param {number} containerBytes
 * @param {Buffer} buf                 the container these entries live in, for nested members
 * @param {boolean} [asRollup]         true when building the rolled-up census itself, so it does not
 *                                     recurse into a rollup of its own rollup
 * @returns {Inventory}
 */
function summarise(entries, label, containerBytes, buf, asRollup = false) {
  /** @type {Inventory['nativeLibs']} */
  const nativeLibs = Object.assign(emptyBucket(), {
    storedCount: 0,
    deflatedCount: 0,
    byAbi: /** @type {Record<string, Bucket>} */ ({}),
    largest: /** @type {Array<{ name: string, rawBytes: number, methodName: string }>} */ ([]),
  });
  /** @type {Inventory['features']} */
  const features = {
    webrtc: Object.assign(emptyBucket(), { matched: /** @type {string[]} */ ([]) }),
    maplibre: Object.assign(emptyBucket(), { matched: /** @type {string[]} */ ([]) }),
    mlkit: Object.assign(emptyBucket(), { matched: /** @type {string[]} */ ([]), assetsRawBytes: 0 }),
    runtime: Object.assign(emptyBucket(), { matched: /** @type {string[]} */ ([]) }),
    unattributed: Object.assign(emptyBucket(), { matched: /** @type {string[]} */ ([]) }),
  };
  /** @type {Inventory['jsBundle']} */
  const jsBundle = Object.assign(emptyBucket(), { entries: /** @type {string[]} */ ([]), split: null });
  /** @type {Inventory['fonts']} */
  const fonts = Object.assign(emptyBucket(), { names: /** @type {string[]} */ ([]) });
  const dex = emptyBucket();
  const metadata = emptyBucket();
  const other = emptyBucket();
  /** @type {SplitView[]} */
  const splits = [];
  /** Entries of each nested `.apk` member, with the member they came from, for the `rollup`. */
  /** @type {Array<{ name: string, entries: ZipEntryView[] }>} */
  const nested = [];

  const abiSet = new Set();
  let entriesRawBytes = 0;
  let entriesStoredBytes = 0;
  let splitsRawBytes = 0;

  for (const e of entries) {
    entriesRawBytes += e.rawBytes;
    entriesStoredBytes += e.storedBytes;
    const { bucket, abi, base } = classifyName(e.name);

    if (bucket === 'nativeLibs') {
      add(nativeLibs, e.rawBytes, e.storedBytes);
      if (e.method === 0) nativeLibs.storedCount += 1; else nativeLibs.deflatedCount += 1;
      if (abi) {
        abiSet.add(abi);
        nativeLibs.byAbi[abi] = nativeLibs.byAbi[abi] || emptyBucket();
        add(nativeLibs.byAbi[abi], e.rawBytes, e.storedBytes);
      }
      nativeLibs.largest.push({ name: e.name, rawBytes: e.rawBytes, methodName: e.methodName });
      /** @type {FeatureBucket | null} */
      let hit = null;
      for (const rule of FEATURE_RULES) {
        if (rule.re.test(base)) {
          hit = /** @type {FeatureBucket} */ (features[rule.key]);
          break;
        }
      }
      if (hit) {
        add(hit, e.rawBytes, e.storedBytes);
        hit.matched.push(e.name);
      } else {
        add(features.unattributed, e.rawBytes, e.storedBytes);
        features.unattributed.matched.push(e.name);
      }
      continue;
    }

    if (bucket === 'jsBundle') {
      if (!jsBundle.name || e.rawBytes > (jsBundle.rawBytes || 0)) jsBundle.name = e.name;
      add(jsBundle, e.rawBytes, e.storedBytes);
      jsBundle.entries.push(e.name);
      continue;
    }

    if (bucket === 'fonts') {
      add(fonts, e.rawBytes, e.storedBytes);
      fonts.names.push(e.name);
      continue;
    }

    // MLKit's models are part of the scanning feature's cost, not "other" assets. They are counted
    // here and reported through features.mlkit so a Feature Delivery proposal quotes one number.
    if (bucket === 'mlkitAssets') {
      add(features.mlkit, e.rawBytes, e.storedBytes);
      features.mlkit.assetsRawBytes += e.rawBytes;
      features.mlkit.matched.push(e.name);
      continue;
    }

    if (bucket === 'dex') {
      add(dex, e.rawBytes, e.storedBytes);
      continue;
    }

    if (bucket === 'metadata') {
      add(metadata, e.rawBytes, e.storedBytes);
      continue;
    }

    if (bucket === 'splits') {
      splitsRawBytes += e.rawBytes;
      const bytes = extract(buf, e);
      /** @type {SplitView} */
      const view = {
        name: e.name,
        containerBytes: e.storedBytes,
        rawBytes: e.rawBytes,
        abis: [],
        nativeLibs: emptyBucket(),
        jsBundle: Object.assign(emptyBucket(), {}),
        dex: emptyBucket(),
        fonts: emptyBucket(),
        metadata: emptyBucket(),
      };
      if (!bytes) {
        view.error = 'member is not a readable stored/deflated zip';
      } else {
        try {
          const inner = parseCentralDirectory(bytes, e.name);
          const sub = summarise(inner, e.name, e.storedBytes, bytes);
          view.abis = sub.abis;
          view.nativeLibs = sub.nativeLibs;
          view.jsBundle = sub.jsBundle;
          view.dex = sub.dex;
          view.fonts = sub.fonts;
          view.metadata = sub.metadata;
          nested.push({ name: e.name, entries: inner });
        } catch (error) {
          view.error = error instanceof Error ? error.message : String(error);
        }
      }
      splits.push(view);
      continue;
    }

    add(other, e.rawBytes, e.storedBytes);
  }

  nativeLibs.largest.sort((a, b) => b.rawBytes - a.rawBytes);
  // Two AAB shapes matter: the legacy JSON descriptor and the AGP 8 layout, which has only
  // BUNDLE-METADATA/com.android.tools.build.* and base/manifest/AndroidManifest.xml.
  const aab = entries.some((e) => /(?:^|\/)BundleConfig\.json$/.test(e.name)
    || /^BUNDLE-METADATA\/com\.android\.tools\.build/i.test(e.name)
    || /^(?:base|feature[^/]*|config)\/manifest\/AndroidManifest\.xml$/i.test(e.name));
  const kind = aab ? 'aab'
    : splits.length > 0 ? 'apks'
    : /\.apk$/i.test(label) ? 'apk' : 'zip';

  // A split set is a *menu*, not a bundle: base-master.apk and base-master_2.apk each carry the same
  // fonts, models and bundle, and a device installs one of them. Summing the splits therefore
  // double-counted 14 fonts and 880,888 model bytes into breaches no phone can see. The rollup is the
  // UNION over entry paths (the larger entry wins when one path differs between density splits), which
  // keeps the bytes unique to one split — every `.so` — while refusing to add alternatives together.
  /** @type {Map<string, ZipEntryView>} */
  const union = new Map();
  /** @type {Map<string, string>} entry path -> the member that carried it */
  const origin = new Map();
  /** @param {ZipEntryView[]} list @param {string | null} from */
  const absorb = (list, from) => {
    for (const e of list) {
      // The nested containers themselves are not payload; their contents are counted instead.
      if (classifyName(e.name).bucket === 'splits') continue;
      const prev = union.get(e.name);
      if (prev && prev.rawBytes >= e.rawBytes) continue;
      union.set(e.name, e);
      origin.set(e.name, from || '');
    }
  };
  absorb(entries, null);
  for (const n of nested) absorb(n.entries, n.name);
  const rollup = asRollup
    ? { abis: [...abiSet].sort(), nativeLibs, fonts, dex, metadata, jsBundle, features, other }
    : summarise([...union.values()], `${label} (rolled up)`, containerBytes, buf, true);
  if (!asRollup) rollup.jsBundle.split = origin.get(rollup.jsBundle.name || '') || null;
  return {
    rollup,
    file: label,
    kind,
    containerBytes,
    entryCount: entries.length,
    entriesRawBytes,
    entriesStoredBytes,
    abis: [...abiSet].sort(),
    nativeLibs,
    features,
    jsBundle,
    fonts,
    dex,
    metadata,
    other,
    splitsRawBytes,
    splits,
    // Only a split set has dimensions to fold. An APK installs whole, and an AAB is an upload: a band
    // for either would describe bytes no device receives.
    install: kind === 'apks' && splits.length ? installBand(splits) : null,
  };
}

/**
 * Full census of one artifact file.
 *
 * @param {string} file
 * @returns {Inventory}
 */
export function inventoryArtifact(file) {
  const buf = fs.readFileSync(file);
  const label = path.basename(file);
  const entries = parseCentralDirectory(buf, label);
  return summarise(entries, label, buf.length, buf);
}

const mb = (n) => `${(n / (1024 * 1024)).toFixed(2)} MB`;
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;

/**
 * Human-readable census, sized for a CI log line budget.
 * @param {Inventory} inv
 * @param {number} top
 * @returns {string}
 */
export function formatInventory(inv, top = 8) {
  const lines = [];
  lines.push(`${inv.file}  ${inv.kind}  container ${mb(inv.containerBytes)} (${inv.containerBytes.toLocaleString('en-US')} B)`);
  lines.push(`  entries        ${inv.entryCount}  raw ${mb(inv.entriesRawBytes)}  in-container ${mb(inv.entriesStoredBytes)}`);
  lines.push(`  ABIs           ${inv.abis.length ? inv.abis.join(', ') : '(none found)'}`);
  lines.push(
    `  native libs    ${inv.nativeLibs.count} files  raw ${mb(inv.nativeLibs.rawBytes)}  `
    + `${inv.nativeLibs.storedCount} Stored / ${inv.nativeLibs.deflatedCount} Deflated`
    + (inv.nativeLibs.storedCount > 0 && inv.nativeLibs.deflatedCount === 0
      ? '  → extractNativeLibs=false: raw = installed bytes (get-size deflates the transfer smaller)' : ''),
  );
  for (const abi of Object.keys(inv.nativeLibs.byAbi).sort()) {
    const b = inv.nativeLibs.byAbi[abi];
    lines.push(`      ${abi.padEnd(14)} ${String(b.count).padStart(3)} files  ${kb(b.rawBytes)}`);
  }
  for (const key of /** @type {(keyof Inventory['features'])[]} */ (['webrtc', 'maplibre', 'mlkit', 'runtime', 'unattributed'])) {
    const f = inv.features[key];
    if (!f.count) continue;
    lines.push(`      ${key.padEnd(14)} ${String(f.count).padStart(3)}  ${kb(f.rawBytes)}  ${f.matched.slice(0, 3).map((m) => m.split('/').pop()).join(' ')}${f.matched.length > 3 ? ' …' : ''}`);
  }
  lines.push(`  js bundle      ${inv.jsBundle.count} entries  raw ${mb(inv.jsBundle.rawBytes)}  stored ${kb(inv.jsBundle.storedBytes)}  ${inv.jsBundle.name || '(none)'}`);
  lines.push(`  fonts          ${inv.fonts.count} files  raw ${kb(inv.fonts.rawBytes)}`);
  lines.push(`  dex            ${inv.dex.count} files  raw ${kb(inv.dex.rawBytes)}`);
  lines.push(`  metadata       ${inv.metadata.count} files  raw ${kb(inv.metadata.rawBytes)}  stored ${kb(inv.metadata.storedBytes)}  (upload-only, never downloaded)`);
  lines.push(`  other          ${inv.other.count} entries  raw ${kb(inv.other.rawBytes)}`);
  const partition = inv.nativeLibs.rawBytes + inv.jsBundle.rawBytes + inv.dex.rawBytes
    + inv.fonts.rawBytes + inv.features.mlkit.assetsRawBytes + inv.splitsRawBytes
    + inv.metadata.rawBytes + inv.other.rawBytes;
  lines.push(`  reconcile      ${partition === inv.entriesRawBytes ? 'ok' : `MISMATCH ${partition} vs ${inv.entriesRawBytes}`}`);
  if (inv.splits.length) {
    lines.push(`  splits         ${inv.splits.length}`);
    for (const s of inv.splits) {
      lines.push(
        `      ${s.name}  download ${mb(s.containerBytes)}  native ${kb(s.nativeLibs.rawBytes)}  `
        + `bundle ${kb(s.jsBundle.rawBytes)}  dex ${kb(s.dex.rawBytes)}`
        + (s.error ? `  (${s.error})` : ''),
      );
    }
  }
  if (inv.nativeLibs.largest.length > top) lines.push(`  (top ${top} of ${inv.nativeLibs.largest.length} libraries shown)`);
  lines.push(`  largest libs   ${inv.nativeLibs.largest.slice(0, top).map((l) => `${l.name.split('/').pop()} ${kb(l.rawBytes)}/${l.methodName}`).join('\n                 ')}`);
  return lines.join('\n');
}

/** CLI: `node scripts/perf/apk-inventory.mjs <artifact> [--json] [--top N]` */
function main(argv) {
  const file = argv.find((a) => !a.startsWith('--'));
  if (!file) {
    process.stderr.write('usage: apk-inventory.mjs <artifact.apk|.aab|.apks> [--json] [--top N]\n');
    return 2;
  }
  const inv = inventoryArtifact(file);
  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(inv, null, 2)}\n`);
    return 0;
  }
  const at = argv.indexOf('--top');
  const top = at >= 0 ? Number(argv[at + 1]) || 8 : 8;
  process.stdout.write(`${formatInventory(inv, top)}\n`);
  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) {
  process.exitCode = main(process.argv.slice(2));
}
