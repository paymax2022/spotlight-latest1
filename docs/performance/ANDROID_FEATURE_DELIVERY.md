# Android feature delivery — what on-demand modules would buy, measured

**Date:** 2026-12-17, amended 2026-12-18 (bundletool `extract-apks` / `get-size` measurements, and the unit of the ceiling)
**Status:** Analysis with a recommendation, **not** an accepted decision record
**Related:** [PERFORMANCE_BUDGETS.md](./PERFORMANCE_BUDGETS.md) §2.3 · [PERFORMANCE_AUDIT.md](./PERFORMANCE_AUDIT.md) §8 and §12.7 · [ADR-007 — Provider-agnostic MapService abstraction](../adr/ADR-007-maps-abstraction.md)

This is deliberately not `docs/adr/ADR-PR…-….md`. The template at
[`docs/adr/ADR-000-template.md`](../adr/ADR-000-template.md) says *"DO NOT PICK A NUMBER"* and requires the
filename to carry this PR's number, because `adr-guard.yml` fails a PR that carries a hand-picked number or a
PR number that is not its own; the real number is allocated on merge by `adr-assign.yml`. No PR exists for this
subject yet, so no ADR file may exist for it. If this analysis is ever adopted, the ADR is written at that
point with the placeholder form and a measured before/after. The recommendation below is *not to change the
packaging today*, which is a reason to keep it out of the ADR sequence on its own too: an ADR records a
boundary change, and this records why a boundary is being left alone, with the numbers that would change it.

---

## 1. The payload in question

Measured 2026-12-17 with `scripts/perf/apk-inventory.mjs` (a dependency-free ZIP central-directory reader)
against four containers on disk. Raw bytes are the uncompressed size of each `lib/**/*.so`; in the APK every
one of the 24 libraries is **Stored**, not Deflated, so raw *is* what the container carries and what the phone
installs — which is why the arithmetic below is quotable at the byte level. Whether it is what a phone
*downloads* turns on which of the two figures the store charges the ceiling against, and §2 measures both.

| Feature | Raw bytes | Carrier | Where the bytes sit today |
|---|---:|---|---|
| Call / video (WebRTC) | 12,290,928 | `@livekit/react-native-webrtc` 150.1.1 + `@config-plugins/react-native-webrtc` ^13.0.0 | `lib/arm64-v8a/liblkjingle_peerconnection_so.so` |
| Maps (MapLibre) | 11,591,368 | `@maplibre/maplibre-react-native` ^10.4.2, abstracted by ADR-007 | `lib/arm64-v8a/libmaplibre.so` |
| Scanner (MLKit) | 5,860,152 | `com.google.mlkit:barcode-scanning:17.3.0`, pulled transitively by `expo-camera` ~17.0.10 (`node_modules/expo-camera/android/build.gradle:31` — nothing in `package.json` names MLKit) | `libbarhopper_v3.so` 4,946,720 + `libimage_processing_util_jni.so` 32,544 **in the ABI split**, and three `.tflite` models 880,888 **in the master** (`assets/mlkit_barcode_models/`) |
| **Splittable subtotal** | **29,742,448** | | **66.4 % of the 44,777,936 B of native libraries** |

Three corrections this table carries. The audit previously quoted 28,829,016 B for the same three features;
that read missed the JNI helper and the models. And `PERFORMANCE_AUDIT.md` §8 describes the scanner payload
without the `.tflite` assets, which are the part an on-demand module is *worst* at delivering lazily, because
they are needed the moment the viewfinder opens — measured here, they do not even sit in the ABI split: all
three models ride in `base-master.apk`/`base-master_2.apk`, so an ABI split cannot defer them and module work
would have to move `assets/mlkit_barcode_models/**` out of the master as its own change.

The scanner's consumer census, which the first draft of this document got wrong in both directions: exactly
three `CameraView` mounts request the decoder, and every one asks for QR only —
`app/guard/scan.tsx:65`, `app/events/steward/scan.tsx:99`, `app/mobility/bus/provider/scan.tsx:85`, each
`barcodeScannerSettings={{ barcodeTypes: ['qr'] }}`. `app/association/join/scan.tsx` is *not* one of them: it
renders a fake viewfinder and a "Simulate scan" button, and its own comment at line 19 says *"Camera/barcode
capture is not wired in this build (no camera dependency)"*. So 5,860,152 B buys a QR-only decoder on three
screens, and the two 1D models (`oned_auto_regressor_mobile.tflite` 213,880 +
`oned_feature_extractor_mobile.tflite` 276,552 = **490,432 raw, 330,259 deflated**) have no caller in `app/`.

## 2. What a device downloads, and what a module would remove

The AAB is not the download, and "the download" is two different numbers depending on who computes it. Both are
below, both from `bundletool` 1.18.3 on `/tmp/vc21.apks` (a 10-split set: 93,921,629 B of nested APKs inside a
93,924,399 B container, every member `Stored`). A phone installs **one master + one ABI + one density**, and
which master is not a mystery — it keys on the SDK dimension, and `extract-apks` with a partial device spec
resolves it without a phone attached:

```
SDK 24–28  →  base-master.apk   (classes.dex Deflated)
SDK 29+    →  base-master_2.apk (classes.dex Stored)   — same 989 paths, 40,201,827 raw B

base-arm64_v8a 44,931,791 is in every shape; it is the only ABI split and carries all 24 .so

APK FILE BYTES A DEVICE RECEIVES            vs ceiling 68,157,440 B (native.apkBytes.limit)
  sdk27 / mdpi      19,468,161 + 44,931,791 +  75,094 = 64,475,046 B   94.60 %
  sdk27 / xxhdpi    19,468,161 + 44,931,791 + 197,538 = 64,597,490 B   94.78 %
  sdk34 / mdpi      28,455,857 + 44,931,791 +  75,094 = 73,462,742 B  107.78 %
  sdk34 / xxxhdpi   28,455,857 + 44,931,791 + 277,016 = 73,664,664 B  108.08 %   5,507,224 B OVER
```

`bundletool get-size total --apks=/tmp/vc21.apks` — its own help calls it "the min and max download sizes of
APKs served to different device configurations" — prints a completely different band:

```
MIN,MAX  →  36,058,295 … 36,307,135 B  =  52.90 % … 53.27 % of the same ceiling (31,850,305 B of headroom)
```

The two bands are not in conflict; they measure different things, and the second is reproducible on this
machine, which is how its definition was pinned: for three device shapes the sum of `gzip -6` of each matched
APK file equals bundletool's figure **byte-for-byte** (sdk27/mdpi 36,058,295 · sdk34/mdpi 36,119,858 ·
sdk34/xxxhdpi 36,307,135). So `get-size` deflates the whole APK as a stream and therefore credits back the
bytes that `useLegacyPackaging=false` deliberately refuses to compress inside the container. The **same**
measure applied to the standalone release APK (`gzip -6 release-artifacts/app-release-production.apk`) gives
36,620,888 B — so the bundle wins by 313,753 B, **−0.86 %**, where the file-byte band makes the same bundle
look 5.5 MB worse than the APK.

Which of the two numbers the 65 MiB ceiling was set against is a store-side question this session cannot
answer (no Play Console access), and it is the single highest-value open item in this document: it decides
whether today's split set passes or fails, and it is why the gate row prints the file-byte band — the budget
was written against an APK *file* size of 64,985,503 B.

Module arithmetic, both metrics, same 29,742,448 raw B moved out — of which 11,711,976 B deflated sits in the
ABI split (the libraries) and 620,530 B deflated sits in the master (the models):

```
file bytes   64,475,046 − 29,742,448 = 34,732,598 B (50.96 %) … 73,664,664 − 29,742,448 = 43,922,216 B (64.44 %)
download     36,058,295 − 12,332,506 = 23,725,789 B (34.81 %) … 36,307,135 − 12,332,506 = 23,974,629 B (35.18 %)
```

Those are large, real numbers, and they are also **not a saving**: an install-time or on-demand module still
ships the same bytes to the same phone, one interaction later. It moves the cost from the store listing to the
first call, first map, or first scan. What it buys is a smaller base only on the metric the ceiling is finally
shown to mean — and on the file-byte metric, it is the only way the SDK-29-and-newer shapes come back inside
68,157,440 B at all.

## 3. Why not today

**a. Clean Node Modules is not expressible through this build path without new generated code.** The app has no
committed Gradle module: `.gitignore:7` ignores `android/` entirely (one file, `android/settings.gradle`, was
force-added in `64cb5da76` on 2026-09-22 and is the only tracked path under it), and both build scripts run
`npx expo prebuild --platform android --no-install --clean` — `build-apk.sh:298` and `build-aab.sh:275`. A
hand-written
`<feature-module>/build.gradle` with `androidPlugin` / `deliveryGroup` entries would be deleted by the next
build. The migration therefore needs a config plugin that *generates* the module, wires
`dist:module{Delivery,InstallTime}.dist` and the `assetPacks` block into the generated app module, and keeps
`bundletool`'s `--local-dependencies-for-bundle-module` path working. `plugins/withAndroidSizeOptimizations.js`
and `plugins/withAndroidReleaseSigning.js` are the precedent for writing into the generated tree from
`app.json`, but both only patch existing files; neither creates a module, so the precedent is weaker than it
looks.

**b. The JS side cannot be made lazy by packaging alone.** WebRTC, MapLibre and MLKit are reached from
`app/` screens through native view managers and Turbo modules that Metro resolves at bundle time. A deferred
module changes when the `.so` arrives, not when the JS class loads, so a screen that imports the module
unconditionally will still fail — the real work is a runtime boundary (load-on-first-use plus a loading state
in each of the three surfaces), which is app code, not build config.

**c. Nothing measures a build in CI.** `budgets.json` says it in `native.$artifact.whyUntracked`, and
`PERFORMANCE_BUDGETS.md` §4 item 6 is the open action: `mobile-eas.yml` stops at `eas build --no-wait` behind an
unset `vars.EAS_ENABLED`, with no `EXPO_TOKEN`, so there is no lane that produces an artifact, runs
`build-apks`, and scores it. A module migration shipped into that pipeline would be verified by nobody until a
human runs four commands on a laptop. Do the lane first; then the band becomes a number a PR can be measured
against.

**d. The packaging flag that makes these numbers mean anything is an SDK default, not a repo decision.**
`expo.useLegacyPackaging=false` appears in the generated `android/gradle.properties:60-61`, under a comment
that reads *"Use legacy packaging to compress native libraries in the resulting APK"* — and nowhere in tracked
source (grep `useLegacyPackaging` finds only this audit's own tooling and docs). That single boolean is what
keeps the 24 `.so` Stored, so the raw total equals the bytes the container carries and the phone installs — not
the transfer figure §2 measures separately. Flip it in an SDK upgrade and the container shrinks while the
device's install grows, and every raw-byte row in this gate would read the change as improvement. The census
row `native libraries (.so)` prints `24 Stored / 0 Deflated` precisely so that drift is visible; pinning the
property in a plugin is the cheap fix that should land *before* any module work.

**e. The rule the gate enforces has no ADR either.** `native.abis.allowed = ["arm64-v8a"]` and the CLI detail
say *"adding an ABI needs an ADR"*. Of the 144 files in `docs/adr/`, none records that decision; the only
records are `plugins/withAndroidSizeOptimizations.js` and `build-apk.sh:310`. The measurement that justifies
it is now available though: the vc20 AAB (2026-11-10) ships `[arm64-v8a, armeabi-v7a]`, 48 libraries,
74,637,140 raw bytes — the second ABI is worth **29,859,204 raw bytes**, which is more than the entire
splittable subtotal. That is the strongest argument in this document, and it is a reason to write the ADR for
the ABI rule rather than for module delivery.

## 4. Cheapest bytes first

Ordered by bytes per unit of risk, all of it measured on the containers above:

1. **Keep arm64-only.** Worth 29,859,204 raw bytes versus the vc20 build, and it is already enforced and now
   *verified* at the artifact layer — the vc20 AAB fails the gate with `rc=1` and three red rows, which is the
   proof that the check works rather than a description of one.
2. **Settle which metric `native.apkBytes.limit` means.** Zero bytes, one Play Console screen: the store listing
   reports one figure per device shape, and §2 shows the same bundle at 108.08 % (file bytes) and 53.27 %
   (`bundletool get-size`). Until that is written down, the WARN row is a statement about a container, not
   about a download, and any module work would be justified by the wrong number. Carried as
   `PERFORMANCE_BUDGETS.md` §4 item 7.
3. **Pin `expo.useLegacyPackaging=false` in a config plugin** so the 42.7 MB of native libraries cannot silently
   change storage method on an SDK bump. No bytes today; it protects the meaning of every byte above.
4. **Ratchet `native.featurePayloadRawBytes`** (already fail-severity at 29,742,448 + 1 %). The ratchet costs
   nothing and makes any growth in the three features a decision instead of a merge.
5. **Drop the two 1D barcode models** — `oned_auto_regressor_mobile.tflite` 213,880 +
   `oned_feature_extractor_mobile.tflite` 276,552 = 490,432 raw / 330,259 deflated. Measured, not assumed: all
   three scanner mounts request `barcodeTypes: ['qr']` (§1), so no caller can reach a 1D symbology. Two caveats
   keep this small rather than free — the files arrive inside `com.google.mlkit:barcode-scanning`, so excluding
   them means an AGP packaging exclusion in a config plugin, and MLKit's behaviour with its own asset files
   deleted is a device question, not a ZIP question. The `barcode_ssd_mobilenet_v1_dmp25_quant.tflite` (390,456 B)
   is the QR detector and must stay.
6. Only then: module delivery, with a build lane in place and the runtime boundary in the three surfaces — and
   with `assets/mlkit_barcode_models/**` moved out of the master split, which an ABI split cannot defer (§1).

## 5. The acceptance test, if module work is ever done

Run from `mobile-app/reactnative/`. These are owner-run commands; nothing here is wired into CI, and the last
line is the only one that has to change verdict:

```bash
npm run build:apk:production          # -> release-artifacts/app-release-production.apk
npm run build:aab:production          # -> release-artifacts/app-release-production-vc<code>.aab

# bundletool 1.18.3 is in the Gradle cache but is NOT runnable the obvious way: it is not on PATH, there is
# no --help flag (`build-apks --help` dies with "Missing the required --bundle flag."), and `java -jar`
# refuses the cached jar with "no main manifest attribute" — it is a thin jar whose manifest Class-Path names
# versions this cache does not even hold (aapt2-proto-7.3.0-alpha07-8248216.jar vs the cached
# aapt2-proto-8.11.0-12782657.jar), so a manifest-driven path resolves 1 of 16 jars. What worked is the jar
# plus the 16 runtime jars Gradle actually resolved, colon-joined (17 entries in /tmp/bt-cp2.txt here):
BT=com.android.tools.build.bundletool.BundleToolMain
java -cp "$(cat /tmp/bt-cp2.txt)" $BT version                    # -> 1.18.3
java -cp "$(cat /tmp/bt-cp2.txt)" $BT build-apks \
  --bundle=release-artifacts/app-release-production-vc21.aab --output=/tmp/vc21.apks
java -cp "$(cat /tmp/bt-cp2.txt)" $BT help build-apks | grep -- '--mode'   # default|universal|system|…

# Which splits one configuration receives, and what it costs, without a phone attached. Partial specs are
# allowed; the field names are flat — sdkVersion/screenDensity/supportedAbis/supportedLocales (locale entries
# are strings; the nested `screenConfiguration`/`supportedLocale` forms are rejected outright):
printf '{ "sdkVersion": 34, "screenDensity": 480, "supportedAbis": ["arm64-v8a"], "supportedLocales": ["en"] }\n' >/tmp/spec.json
java -cp "$(cat /tmp/bt-cp2.txt)" $BT extract-apks --apks=/tmp/vc21.apks --output-dir=/tmp/ex --device-spec=/tmp/spec.json
java -cp "$(cat /tmp/bt-cp2.txt)" $BT get-size  total --apks=/tmp/vc21.apks --device-spec=/tmp/spec.json
node scripts/perf/check-budgets.mjs --artifact /tmp/vc21.apks --census
```

(`aapt2` is likewise absent from `PATH`; the `extract-apks` output dir is the ground truth for the file-byte
band, and measured here it reproduced `check-budgets.mjs` exactly: sdk27/mdpi 64,475,046 B and
sdk34/xxxhdpi 73,664,664 B.)

Passing means, in this order:

- `ABI census` still reads `1 ABI(s) [arm64-v8a]`, and the row says *rolled up across N splits* — proof the
  census read the nested containers and not an empty top level.
- `Split set downloads` prints a band whose **heaviest** figure is under 68,157,440 B. Inside the ceiling on the
  lightest device alone is not success; that is today's WARN. Cross-check it with `extract-apks` for both SDK
  groups rather than trusting one shape, and record `get-size total` beside it — a module migration can move
  one of those two numbers and not the other, which is exactly the ambiguity §4 item 2 asks to close.
- `native libraries (.so)` keeps `24 Stored / 0 Deflated`, and its raw total drops by roughly the bytes that
  moved out — if the raw total drops while the *container* does not, the storage method changed instead of the
  delivery type.
- A device test exists for the deferral: install, then exercise the first call, the first map and the first
  scan, and record what each one waited for. `bundletool` now settles which *bytes* a configuration receives;
  it says nothing about install time, first-use latency, or whether the store displays the file-byte or the
  deflated figure, and no number in this document came from a phone.

To dry-run a tighter ceiling before editing the shipped file — which is what `--budgets` is for:

```bash
node -e "const b=require('./scripts/perf/budgets.json');b.native.apkBytes.limit=60*1024*1024;require('fs').writeFileSync('/tmp/tighter.json',JSON.stringify(b))"
node scripts/perf/check-budgets.mjs --artifact /tmp/vc21.apks --budgets /tmp/tighter.json
```

## 6. What would change this recommendation

- A second ABI being requested. It costs 29,859,204 raw bytes (§3.e) — larger than every splittable feature
  combined, and at that point module delivery stops being optional.
- A release lane landing (§4 item 6 of the budgets doc). With a lane, the band is printed on every release and
  a deferral's effect is measurable in the log instead of argued here.
- The heaviest device install crossing the ceiling *after* the base shrinks — i.e. the deferral no longer
  explains the breach.
- A Play Console read of the figure the store actually shows per device shape. `bundletool get-size` already
  contradicts the raw≈download shortcut for the split set (36,058,295–36,307,135 B against 64,475,046–73,664,664
  B of APK file bytes — §2), so the assumption survives only if the ceiling was meant as a container budget.
- A device measurement of the deferred first use: a call, a map and a scan that each make the user wait for a
  module download are worse than a bigger install, and no number here can detect that.
