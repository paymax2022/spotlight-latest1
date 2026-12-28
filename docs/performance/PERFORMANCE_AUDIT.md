# Mobile app performance audit — measured Lighthouse baseline

**Date:** 2026-12-16 (UTC)
**Scope:** `mobile-app/reactnative` (Expo SDK 54.0.38, expo-router 6.0.24, react-native-web 0.21.4, Metro 0.83.3, Hermes)
**Machine-readable evidence:** [data/mobile-lighthouse-2026-12-16.json](./data/mobile-lighthouse-2026-12-16.json)
**Status:** audit only — no application code was changed to produce these numbers
**Follow-on:** budgets in [PERFORMANCE_BUDGETS.md](./PERFORMANCE_BUDGETS.md)

---

## 1. Verdict

The app ships **one 19.97 MB JavaScript file (4.15 MB gzipped) that contains every screen in the product**, and the browser must download and evaluate all of it before it can paint a login form. On the Lighthouse simulated mid-range-mobile profile (Slow 4G + 4× CPU), that costs:

| Symptom | Measured |
|---|---|
| Largest Contentful Paint, mobile | **25.7 – 26.0 s** (target ≤ 2.5 s) |
| First Contentful Paint on `/login` | **24.3 s** |
| Time to Interactive | **27.6 – 28.1 s** |
| JavaScript never executed on the route | **78.3 %** (3,178 of 4,058 KiB) — still **77.3 %** after Steps 1–4 (1,454 of 1,881 KiB); see §12.4 |
| Longest main-thread task | **1,685 ms** (one 4.06 MB script) |
| Performance score, mobile | **26 – 30** |

Three things are **not** the problem, and that matters for where to spend effort: the server (`server-response-time` 1.4 ms in this harness, and the mobile client's API work happens after boot anyway), layout stability (CLS 0.01, 76 DOM nodes), and third-party code (third-party transfer **0 bytes** — everything is first-party bundle).

Two config-level findings change the plan:

1. **Route-based bundle splitting is available on the installed SDK and works.** Setting it through the plugin prop — `["expo-router", { "asyncRoutes": { "web": true } }]` in `app.json`, which lands in `extra.router.asyncRoutes` — cut first-load transfer **4,523 → 2,962 KiB (−34.5 %)**, dropped unused JavaScript **78.3 → 61.7 %**, `/login` FCP **24.3 s → 3.3 s** and LCP **25.7 → 20.0 s**. It did **not** reduce script evaluation (5.6 → 5.2 s) or Total Blocking Time (3,540 → 3,600 ms — slightly worse). Details and caveats in §7; the landed result with all four steps in is §12.3.
2. **Native does not get this for free.** The Android export of the same tree emits a single `entry-*.hbc` (31,637,022 B before the fixes, **29,494,888 B after** — §12.6) with no chunks, and Expo's own CLI sets `splitChunks: false` for embedded native bundles ("TODO: Re-enable when we get bytecode chunk splitting working again"). So lazy imports / async routes must **not** be presented as an APK-size fix. Deleting code does reduce the APK; deferring it does not — measured, not asserted: the two steps that delete code took 2,142,134 B out of the `.hbc`, and the two that defer cannot touch it — `babel-preset-expo` forces `asyncRoutes` off for non-web production builds, and native still initialises Sentry synchronously (`strings -a` Sentry references 53 → 54).

The single most important number for the roadmap: the JS payload inside the release APK grew from **18,978,500 B (Nov 3 build) to 31,637,022 B (tree as audited) = +66.7 % in six weeks**. Hermes bytecode is now the largest single component of the app binary — bigger than WebRTC (12.29 MB) and MapLibre (11.59 MB) individually. Steps 1–4 gave back 2,142,134 B of that growth (→ 29,494,888 B, §12.6) and the `.hbc` is a ratcheted budget row now, so the remaining +55 % versus November is a tracked number rather than an unmeasured drift.

---

## 2. What was measured, and why this target

Per the engineering brief, development-mode numbers are not acceptable as production evidence, so the measurement target is the **production web export**:

```
npx expo export --platform web        # the same command the app Dockerfile runs
```

served by a local static server that reproduces the deployed shape — gzip on text, `cache-control: public, max-age=31536000, immutable` on hashed `/_expo/static/*`, and SPA fallback to `index.html` (equivalent to `serve -s public` in `mobile-app/reactnative/Dockerfile`).

Lighthouse 12.8.2 CLI, Chrome headless (`--headless=new`), `--throttling-method=simulate`, `--max-wait-for-load=180000`:

- **mobile** form factor = Lighthouse default preset: Slow 4G (1.6 Mbps, 150 ms RTT) + 4× CPU throttle — the proxy for a mid-range Android handset.
- **desktop** form factor = `--preset=desktop` (1× CPU, 40 ms RTT, 10.4 Mbps) for contrast.

Ten runs: `/`, `/onboarding`, `/login`, `/voting`, `/wallet`, `/` repeated three times for variance, one desktop run, and two runs against a source-map-enabled export (`--source-maps`) so used/unused JavaScript could be attributed per module.

---

## 3. Baseline results (monolithic bundle, as shipped today)

| Run | Perf | FCP | LCP | Speed Index | TBT | CLS | TTI | Script eval | Main thread |
|---|---|---|---|---|---|---|---|---|---|
| `/` mobile | 30 | 3.3 s | 25.9 s | 13.6 s | 3,540 ms | 0.01 | 28.1 s | 5.6 s | 6.3 s |
| `/` mobile (repeat 2) | 30 | 3.3 s | 25.7 s | 13.3 s | 3,220 ms | 0.01 | 27.8 s | 5.2 s | 5.7 s |
| `/` mobile (repeat 3) | 30 | 3.3 s | 25.7 s | 13.3 s | 3,210 ms | 0.01 | 27.8 s | 5.2 s | 5.8 s |
| `/onboarding` mobile | 30 | 3.3 s | 25.7 s | 13.1 s | 3,000 ms | 0.01 | 27.6 s | 4.9 s | 5.5 s |
| `/login` mobile | **26** | **24.3 s** | 25.7 s | 24.3 s | 2,940 ms | 0.01 | 27.6 s | 4.8 s | 5.3 s |
| `/voting` mobile | 26 | 24.8 s | 26.0 s | 24.8 s | 2,650 ms | 0.01 | 27.7 s | 5.2 s | 5.8 s |
| `/wallet` mobile | 30 | 3.3 s | 25.8 s | 13.3 s | 3,160 ms | 0.01 | 27.8 s | 5.2 s | 5.7 s |
| `/` desktop preset | 46 | 0.6 s | 4.4 s | 3.3 s | 610 ms | 0.006 | 4.9 s | 1.3 s | 1.4 s |

Read of the table:

- **Repeat runs are stable** (LCP ±0.2 s, TBT ±320 ms), so a 3–5 point score delta in CI is signal, not noise.
- **`/login` and `/voting` never paint until the script is done** (FCP 24.3 / 24.8 s), while `/` and `/wallet` report FCP 3.3 s. Both cases end at the same LCP ≈ 26 s: the entry script is the gate for real content on every route.
- **Even unthrottled, the same code takes 4.4 s LCP on desktop** with a 1.4 ms server. That isolates the cause as payload + evaluation, not network or backend.
- Observed (unthrottled) FCP in the traces: 1.80–1.91 s.

Non-performance audits, same runs: Accessibility **85** (`aria-required-parent` ×2, `color-contrast` ×1), Best Practices **96** (console errors — 2 on most routes, 4 on `/voting` and `/wallet`; missing source maps for large first-party JS), SEO **82** (no meta description; `robots.txt` invalid — 35 rows). The HTML shell is 1,225 bytes with `<title>Paymax React Native</title>`, an empty `#root`, no `preconnect`/`preload`, and no prerendered markup. Nine network requests in total per route load — one HTML, one script, five fonts, favicon.

---

## 4. Where the bytes are

Source-map attribution over the 19,972,224-byte entry bundle (94.4 % of minified bytes mapped to original files):

| Bucket | Minified bytes | Share | Note |
|---|---|---|---|
| `/app/**` route files | 7,858,014 | 39.3 % | all 1,646 screens in one chunk |
| npm vendors | 6,535,447 | 32.7 % | §5 table |
| `/src/**` (features 3,467,053) | 3,937,423 | 19.7 % | shared code, also unsplit |
| virtual / Metro plumbing | 525,652 | 2.6 % | |
| unmapped | ~1,116,000 | 5.6 % | generated/runtime |

Largest vendors inside that 6.5 MB:

| Package | Bytes | Share of bundle | Why it is there |
|---|---|---|---|
| `lucide-react-native` 1.71.0 | **1,895,877** | 9.5 % | **2,061 icon modules** bundled; app code imports **376** distinct icon names from **1,648** barrel import sites |
| `@sentry/*` (9 packages) | **1,537,259** | 7.7 % | includes `@sentry/replay`, `@sentry/replay-canvas`, `@sentry/feedback`; `Sentry.init()` runs at module scope in `app/_layout.tsx` |
| `livekit-client` | 610,422 | 3.1 % | browser SDK, 4 importing files, loaded for every route |
| `zod` | 511,959 | 2.6 % | |
| `react-native-web` + `react-dom` + `expo-router` | 608,785 | 3.0 % | framework floor — keep |
| `@supabase/*` (incl. `realtime-js`, phoenix) | 254,600 | 1.3 % | auth + realtime in a client that also talks to Go/BFF |
| `axios` | 75,610 | 0.4 % | 6 files, alongside 997 `fetch(` call sites |

Heaviest route groups (all in the startup bundle today): `(doctor)` 948,445 · `connect` 590,146 · `health` 588,140 · `learn` 510,706 · `crowdfunding` 433,158 · `association` 416,774 · `mobility` 396,100.

**Roughly 11.8 MB (59 %) of what the browser downloads before first paint belongs to screens and modules the user has not opened.**

---

## 5. Structural causes found in the source

Each of these was read in the repo, not inferred from the trace. Three of them are now **fixed in the working tree** and marked as such — see §12 for the measured before/after.

- `app/_layout.tsx` declares **49 `<Stack.Screen>`** entries in the root stack and is wrapped by `Sentry.wrap(...)`; `Sentry.init()` executes at module scope, so the whole Sentry family is on the critical path even when no DSN is configured. — **FIXED 2026-12-16**: the init and the wrapper moved behind a platform pair (`src/lib/errorTracking.ts` / `.web.ts`) and two screens that imported the SDK for `captureException` were routed through the same shim. The 49-entry screen list is unchanged (that is a render-cost item, not a byte item).
- `app/_layout.tsx` renders `if (!fontsReady) return null`, and `src/lib/brandFonts.ts` eagerly loads **5 Plus Jakarta Sans weights**. Result: **474,827 bytes of TTF** are a hard precondition for the first pixel, and TTF is served uncompressed. — **PARTLY FIXED 2026-12-16**: four weights stay eager, weight 800 loads in the background, and the emitted set dropped from 14 TTF files / 1,342,944 B to 5 / 473,952 B. The font *transfer* barely moved (464 KiB before and after) because the four needed weights are the bulk; `woff2` subsetting is still open work, and the root still gates paint on `fontsReady`.
- `app/index.tsx` holds the entry screen for a fixed **2,600 ms** (`setTimeout(() => router.replace('/onboarding'), 2600)`) before any real content, on top of the boot cost. — **FIXED 2026-12-16**: 1,200 ms, kept as a deliberate brand beat rather than removed.
- **0 `React.memo` / `memo()` usages** across 1,646 screens (the only `memo` matches in the tree are a crypto transaction-memo field), **3,680 inline `onPress={() => ...}`** closures, **3,943 `ScrollView`** references vs **443 `FlatList`**, and **173 built-in `<Image>`** usages vs 11 files using `expo-image`. That combination is what turns "the bundle finally booted" into a janky first minute. — *open (Step 6)*
- **34 dynamic `import()` sites across `app/` and `src/`** (38 including tests, 22 files) against 1,646 screens — a few features already opt out (`src/lib/serverProfileStore.ts` ×7, `src/lib/resetUserScopedState.ts` ×6), but nothing is split at the route level in the shipped export, so every screen is inlined.
- `src/api/dashboard.api.ts` does the aggregation in the client: `supabase.auth.getUser()` then `Promise.allSettled([user_profiles.select(...), getWallet(), utility_transactions.select("*, biller:..., product:...").limit(5)])` — a `*` column select plus two joins, straight to PostgREST, on the dashboard's first frame.
- Duplicate capability in `package.json`: `html2canvas` **and** `html2canvas-pro` (both appear as web chunks; `html2canvas-pro` is pulled in by `react-native-view-shot`, so it is transitive, not dead), `axios` alongside `fetch`, two Supabase clients, `@react-native-community/cli: latest` (unpinned).
- `app.json` sets `android.usesCleartextTraffic: true`, and R8/resource shrinking, ABI filtering (arm64 only) and locale filtering (`en`) are already in place via `plugins/withAndroidSizeOptimizations.js`.
- Release-lane reality check: `.github/workflows/mobile-eas.yml` gates on `vars.EAS_ENABLED == 'true'`, so there is no CI-produced mobile build — a fix is verifiable on the web export long before it exists on a handset.

---

## 6. Native (Android) corroboration

Web Lighthouse measures the same **JavaScript weight** the phone carries, but not the same **execution profile**: Hermes runs precompiled bytecode, so 26 s of simulated web LCP is not 26 s of app startup. The byte evidence, however, transfers directly.

| Item | Size |
|---|---|
| `entry-*.hbc`, tree as audited (`expo export --platform android`) | **31,637,022 B** |
| `entry-*.hbc`, after Steps 1–4 (same command, final tree — §12.6) | **29,494,888 B** (−2,142,134 B, −6.8 %) |
| Font assets named by the export's `metadata.json` | 14 TTF → **5 TTF** (−868,992 B shipped) |
| `assets/index.android.bundle`, reference release APK | 18,978,500 B (**+66.7 % growth to the audited tree**) |
| Reference APK file (`build-1793726564842.apk`, arm64-v8a only) | 64,985,503 B on disk / 85,534,013 B uncompressed |
| `assets/index.android.bundle` inside `release-artifacts/app-release-production.apk` (2026-11-10) | 19,054,516 B raw / 8,522,572 B in-container — measured 2026-12-17, §12.7 |
| Same entry in the 2026-11-15 vc21 AAB and its `.apks` | 19,067,844 B raw, i.e. +13,328 over the Nov 10 build: two real builds five days apart, and the census reads both identically |
| APK file (`app-release-production.apk`, sha256 `7bbca8b3841d1f35`) | 65,024,079 B container / 1,276 entries / `[arm64-v8a]` / all 24 `.so` **Stored**, so the raw total is what the container carries and the device installs — **not** the transfer figure, which §12.7 measures at 36,620,888 B for this same file |
| AAB upload (`app-release-production-vc21.aab`) | 43,455,330 B — **not** a smaller install: 9 `BUNDLE-METADATA` files inside it hold 49,613,075 raw / 6,214,336 compressed (14.3 % of the container: proguard.map + `.sym`), which no device ever receives |
| Split set (bundletool 1.18.3 `build-apks` of that AAB) | 93,924,399 B / 10 splits. One arm64 + xxhdpi device installs `base-arm64_v8a.apk` 44,931,791 + **one** master + `base-xxhdpi.apk` 197,538 = **64,597,490 – 73,585,186 B** (−0.7 % to +13.2 % against the single APK). The band is not sloppiness: the set ships two *alternative* masters carrying the same 989 paths, differing only in Deflated (6,147,746 B) vs Stored (15,135,436 B) dex. Which one installs is **not** a guess: `bundletool extract-apks --device-spec` returns `base-master.apk` for sdkVersion 27 and `base-master_2.apk` for sdkVersion 34 across every density tried, reproducing this row's endpoints byte-for-byte (§12.7) |
| `lib/arm64-v8a/` total | 44,777,936 B |
| — WebRTC (`liblkjingle_peerconnection_so.so`) | 12,290,928 B |
| — MapLibre (`libmaplibre.so`) | 11,591,368 B |
| — `libreactnative.so` | 5,878,432 B |
| — MLKit barcode (`libbarhopper_v3.so`) | 4,946,720 B |
| — Hermes | 2,136,264 B |
| — SQLite / Sentry / avif / image-transcoder | 1,096,032 / 881,672 / 899,752 / 585,376 B |
| DEX (3 files) | 15,135,424 B |
| `res/` | 3,405,524 B |

The 50–80 MB "base download" objective is therefore **already inside the band at 62.0 MB APK** (65,024,079 B = 62.01 MiB for the 2026-11-10 container — 95.40 % of the 68,157,440 B (65 MiB) ceiling in `budgets.json`, so 3,133,361 B of headroom, which is smaller than any one native library and therefore reads as a fail rather than a note), and it will leave the band through JS growth, not through native libraries: the `.hbc` this tree exports is 29,494,888 B against the 19,054,516 B that actually shipped, so the next build adds ~10.4 MB to that container unless something else moves. If the base must shrink, the three levers are, in order of bytes: the JS bundle (29.5 MB after Steps 1–4, 31.6 MB before), the call/RTC + map + scanner native libs (**29,742,448 B = 66.4 % of all native bytes**, measured 2026-12-17 — the 28,829,016 B this table previously quoted omitted `libimage_processing_util_jni.so` 32,544 B and the 880,888 B of `.tflite` models from the same three features; candidates for on-demand/feature delivery, analysed in [ANDROID_FEATURE_DELIVERY.md](./ANDROID_FEATURE_DELIVERY.md)), and DEX (15.1 MB raw, and the split set proves the storage method alone moves it by 8,987,690 B).

---

## 7. Experiment: route-based bundle splitting (measured, now adopted)

One line was added to `app.json` (`extra.router.asyncRoutes = true`), the production web export was re-run and re-measured, and `app.json` was restored byte-for-byte (sha256 verified identical to the pre-experiment hash). Nothing else changed.

**Status after §12: adopted.** The setting now lives as an `expo-router` plugin prop (`["expo-router", { "asyncRoutes": { "web": true } }]`), which `withRouter` merges into the same `extra.router` field the CLI reads, and `npx expo config --type prebuild --json` confirms `extra.router = {"asyncRoutes":{"web":true}}`.

Two things this section's first pass got wrong, both corrected by reading installed code and by measurement:

1. **"Web-only" is stronger than a caveat — it is how the transform works.** `babel-preset-expo`'s `getAsyncRoutes(caller)` returns `false` whenever `platform !== 'web' && mode === 'production'`. A production native bundle therefore cannot be affected by this flag, and the CLI separately sets `splitChunks:false` for native. Point 4 below stands, but it is structural, not a risk to be monitored.
2. **`__common` is a shared-module chunk, not an eager-import chunk.** Every module consumed by two or more route chunks lands in it, and `index.html` defers it, so every route pays for it before paint. That is why removing the root layout's `Sentry.init` alone left `__common` at exactly the same 7,875,113 bytes: two screens still imported the SDK statically. The budget in §2.1 therefore measures the scripts the shell defers, not "the entry chunk".

```
@expo/cli 54.0.28  reads exp.extra.router.asyncRoutes   (verified in installed source)
@expo/metro-runtime 6.1.2 is present                    (required for chunk loading)
```

Bundle shape: **1 chunk → 1,648 chunks** (mean 12,837 B). The HTML now loads three scripts (`__expo-metro-runtime` 4,167 B + `__common` 10,015,948 B + `entry` 1,276,046 B) instead of one 19,972,224 B file. All-chunks bytes rise 5.9 % (21,156,714 B) because of per-chunk overhead; what matters is the *initial* set: **11.30 MB minified / 2.42 MB gzipped vs 19.97 MB / 4.15 MB**.

| Metric (mobile) | Before | After asyncRoutes | Δ |
|---|---|---|---|
| Total transfer, `/` | 4,523 KiB | 2,962 KiB | **−34.5 %** |
| Script transfer | 4,058 KiB | 2,497 KiB | **−38.5 %** |
| Unused JavaScript | 3,178 KiB | 1,487 KiB | **−53.2 %** |
| FCP, `/login` | 24.3 s | 3.3 s | **−86 %** |
| LCP, `/` | 25.9 s | 20.2 s | −22.0 % |
| LCP, `/login` | 25.7 s | 20.0 s | −22.2 % |
| Speed Index, `/login` | 24.3 s | 7.4 s | −69.5 % |
| TTI, `/` | 28.1 s | 20.3 s | −27.8 % |
| Longest task, `/` | 1,685 ms | 884 ms | −47.5 % |
| Performance score `/login` | 26 | 32 | +6 |
| Performance score `/` | 30 | 31 | +1 |
| Script evaluation (`bootup-time`) | 5.6 s | 5.2 s | −0.4 s |
| Total Blocking Time | 3,540 ms | 3,600 ms | **no gain** |
| Requests | 9 | 101 | +92 |

Honest interpretation:

1. Splitting converts one 4-second blocking eval into many ~700–880 ms tasks and removes a third of the bytes. It is real, cheap and web-only.
2. **It does not make the app fast.** Nothing was deleted; `__common` is still 10 MB of shared vendor + `src` code, so the browser still evaluates essentially the same program. TBT and script-eval barely move, and LCP is still 20 s — 8× the target.
3. The router pulls **92 chunk requests** at boot (88 of them under 3 KB, ~137 KB total). That is consistent with the 49 eagerly declared `<Stack.Screen>` entries requesting their route modules up front. Byte-cheap, round-trip-expensive — acceptable on an HTTP/2 host, and a reason to trim the eager screen list.
4. On Android/iOS there is **no equivalent effect today**: the export emits one `.hbc`, and the CLI has chunk splitting disabled for native. Per Expo docs, "when bundling for production on native platforms, all suspense boundaries will be disabled" and Hermes apps "will not benefit as much from bundle splitting". Enabling `asyncRoutes` must therefore be presented as a **web/OTA payload change**, never as an APK-size win. Confirmed on the final tree: `asyncRoutes` is forced off for non-web production by `babel-preset-expo`, and the `.hbc` shrink in §12.6 is fully attributable to Steps 1 and 3.

---

## 8. Recommended approach

Ordered by (measured bytes freed × effort × risk). Steps 1–4 need no architecture change. **They are now implemented and measured (§12), and the honest outcome is LCP 25.9 → 17.4 s, not "under 10 s"** — that original sentence was written off the experiment's byte math and it was wrong: the freed bytes bought delivery (total transfer 4,523 → 2,433 KiB, longest task 1,685 → 933 ms), while LCP on the simulated preset stays dominated by script evaluation and by `fontsReady` gating the first paint (§5). Steps 5–9 below are the ones that address what is left.

### Step 1 — Delete code that should never have been in the bundle (days)

| Action | Measured prize | Native APK effect |
|---|---|---|
| Replace `lucide-react-native` barrel imports with a project-owned icon module (`src/ui/icons.tsx`) re-exporting only the 376 used icons, plus an ESLint `no-restricted-imports` rule banning the barrel | 1,895,877 B minified attributed today | **Yes, confirmed by measurement** — the shipped icon registry removed 2,063,382 raw JS bytes and the Android `.hbc` fell 2,142,134 B with it (§12.6) |
| Load Sentry behind a DSN check, and drop `replay` / `replay-canvas` / `feedback` unless the product uses them | up to 1,537,259 B | **Partly, and differently than planned** — the DSN check already existed; the boot cost came from Metro hoisting the SDK into `__common`. Moving all three import sites behind `src/lib/errorTracking(.web).ts` took a 1,609,639 B chunk off the boot path (−386,477 B gz). Nothing was deleted, so native size is unchanged and native init stays synchronous |
| Delete `axios` (6 files, 997 `fetch` sites already exist) | 75,610 B + one dependency | Yes |
| Defer `livekit-client` (610,422 B) and maplibre (6 files) behind the call/map features | ~0.6–1 MB | Deferred eval on native; verify before claiming size |
| Pin `@react-native-community/cli` and re-check the two html2canvas copies | small | Hygiene |

Verify each by re-running the export and diffing `entry-*.js` bytes; keep the icon change as its own commit so the 1.9 MB delta is attributable.

### Step 2 — Stop making the first pixel wait on fonts and on a timer (hours)

Ship 2 weights instead of 5, in `woff2`/subset form, and change the root gate from `return null` to "render with fallback, swap when ready" (`fontStrategy: 'optional'` equivalent). Delete the 2,600 ms `setTimeout` in `app/index.tsx` — show the splash only while the auth/session check is genuinely pending. Today those two items are 474,827 bytes plus 2.6 s of *self-inflicted* delay in front of the login form.

### Step 3 — Turn on route splitting for web, and fix what it exposes (a day)

Adopt `extra.router.asyncRoutes = true`, confirm each route renders in a browser, then reduce the eager `<Stack.Screen>` list in `app/_layout.tsx` so boot fetches the shell + the landing route, not 92 chunks. `experiments.chunking.mode = 'granular'` (shared deps grouped per route instead of one `__common`) is documented for SDK 58+ and is **not** available in the installed 54.0.28 CLI — record it as an SDK-upgrade follow-up, not a current option.

### Step 4 — Shrink `__common`, which is the real first paint cost (1–2 weeks)

After Step 1, the remaining ~10 MB shared chunk is `src/**` (3.94 MB) plus framework. Attack it as a boundary problem, which is what the brief asks for: a small core (auth, wallet, home, navigation) plus feature modules registered at runtime. Concretely: move heavy feature code out of files that the core imports, keep `src/features/*` reachable only through route chunks, and let the existing module-visibility response decide which routes are registered — which also removes today's CORS-refused `/api/v1/modules/visibility` call from the client path by serving it through the same origin as the app.

### Step 5 — One aggregated startup request (Go/BFF)

Replace the client fan-out in `src/api/dashboard.api.ts` with the brief's `GET /api/v1/app/home`: one round trip returning profile, wallet summary, recent activity, visible modules and pending-attention counts, with the joins done server-side and no `*` selects. Keep the existing BFF/Go plane (no new services). This is the step that turns "boot finished" into "data on screen", and it is where the p95 < 500 ms target lives.

**Landed 2026-12-17 as `GET /api/v1/home`** — the route name differs from the brief's, and two payload items were decided against: the four service tiles stay static because `airtime`/`data`/`electricity`/`cableTv` are not module-registry keys, and pending-attention counts are an admin concept rather than a consumer dashboard one. The wallet keeps a client-side escape hatch (`needsWalletFallback` → one conditional `getWallet()`), because `src/api/wallet.api.ts` has a Supabase RLS read the BFF cannot make and dropping it would turn real balances into "unavailable". What is *not* done is the timing: the route has never been measured, so the p95 clause above is still a target and not a result. See `PERFORMANCE_BUDGETS.md` §3 (Step 7) and §4.4.

### Step 6 — Render efficiency on the now-fast shell

`expo-image` instead of RN `<Image>` (173 vs 11 files today) with disk cache + prefetch; `FlatList`/`recycleItems` for the 3,943 `ScrollView` sites that hold long lists; extract inline `onPress={() => ...}` closures into memoized children where a list re-renders; and evaluate `experiments.reactCompiler` — the installed CLI already threads `reactCompiler` into the Metro transform, so this is an opt-in flag, not an upgrade. Measure with the app's own Playwright/Metro web lane plus React Profiler rather than assuming gains, since the brief explicitly warns against claiming wins the build cannot produce.

### Step 7 — Low-network mode and delivery

Brotli at the host (4.15 MB gzip today → typically ~20 % smaller), immutable caching for `/_expo/static/*` (the filenames are already content-hashed), a data-saver toggle that skips image prefetch and realtime, and an explicit degraded path when the visibility call fails — which is the code path every run in this audit actually exercised.

### Step 8 — Native size and the release lane

Keep arm64-only + `en` locale filtering (already done — and now *verified* rather than trusted: `check-budgets.mjs --artifact` walks a real upload and exits 1 on the 2026-11-10 vc20 AAB, which still carries `[arm64-v8a, armeabi-v7a]` and 48 `.so` / 74,637,140 B raw, i.e. arm64-only is worth 29,859,204 raw native bytes). For the **29,742,448 B** of WebRTC/MapLibre/MLKit `.so` files (66.4 % of native bytes, §6), the only real lever is feature delivery (Play Feature Delivery / on-demand modules) for calls, maps and scanning — decide deliberately, since it changes install UX. That decision is weighed in [ANDROID_FEATURE_DELIVERY.md](./ANDROID_FEATURE_DELIVERY.md), which recommends **against** adopting it on this tree today and records the measured reason (the split set this session built does not beat the single APK for one device: 64.6–73.6 MB band vs 65,024,079 B) plus the Expo CNG blocker and the conditions that would flip the answer. Wire an EAS build so the `.hbc` number in §6 becomes a tracked artifact instead of a guess — the census half of that is done (§12.7); the build lane is the open item (budgets §4.6).

### Step 9 — Guardrails so this does not regress

Budgets and a CI gate are specified in [PERFORMANCE_BUDGETS.md](./PERFORMANCE_BUDGETS.md). The JS payload trend (§6: +66.7 % in six weeks) is the reason this step is not optional.

---

## 9. Targets vs. measured

| Brief target | Baseline (monolithic) | After Steps 1–4 (§12) | Verdict |
|---|---|---|---|
| Cold launch 1–2 s, warm < 1 s | not measured (needs a device) | not measured | **gap: no evidence either way** |
| LCP ≤ 2.5 s | 25.9 s mobile / 4.4 s desktop | **17.4 s mobile / 3.3 s desktop** | still ~7× over on mobile; desktop is 0.8 s over on a server with ~1 ms TTFB |
| INP ≤ 200 ms | longest task 1,685 ms, TBT 3,540 ms | **longest task 933–1,000 ms, TBT 3,010–3,200 ms** | task shape fixed, total blocking not; real INP still needs field data |
| CLS ≤ 0.1 | 0.01 | **0.00 mobile / 0.006 desktop** | met |
| 60 FPS | not measured | not measured | gap |
| One aggregated startup request | client `Promise.allSettled` fan-out to Supabase + separate visibility call | **`GET /api/v1/home`** (2026-12-17) — profile + wallet + activity + visible modules in one body, named columns only, feature-flag and KYC gates preserved, and the client still falls through to the old reads when the body is not recognisably the aggregate | request count **met** (4 dashboard reads → 1); **p95 < 500 ms not met — the route has never been timed** |
| Base download 50–80 MB | 62.0 MB APK (arm64, Nov 3) | `.hbc` 29.5 MB (−2.1 MB); **APK not rebuilt** | APK in band at 95.40 % of the 65 MiB ceiling; the JS growth trend is ratcheted rather than reversed. Newly measured on four real containers (§12.7): the 2026-11-10 APK is 65,024,079 B = 95.40 % of 68,157,440 B, and the bundletool split set installs at **64,475,046 to 73,664,664 B = 94.60 % to 108.08 % of that ceiling** — the lightest device fits, the heaviest does not, and the gate now prints that as WARN instead of `informational` |
| Dashboard p95 < 500 ms | not measured | not measured | gap |

---

## 10. What this audit does **not** establish

- **The authenticated dashboard was not measured.** Session state comes from Supabase via `useAuthStore.init()`, and logging in requires real credentials, which I do not enter. Every number here is a logged-out route; the logged-in first screen is likely *worse* because it adds the `getDashboard()` fan-out.
- **No real device, no iOS.** Simulated 4× CPU throttle is a proxy; Hermes startup, bridge traffic and frame rate need a handset or simulator run.
- **No field data.** Lighthouse measures a lab load; INP, actual cold-launch time and p95 API latency require RUM/server metrics.
- **The app ran its fail-open module path.** `frontend-web-staging-new.up.railway.app/api/v1/modules/visibility` is CORS-refused from `127.0.0.1`, so no registry filtering was applied during these runs (visible in the 2 console errors).
- **Steps 1–4 are now measured before/after, but only in the lab.** §12.2 is a byte ladder from four real exports, §12.3 is 25 Lighthouse runs, §12.6 is the Android export. What is still attribution-only: the `__common` composition breakdown (§12.4, source-map derived) and every figure in §7's icon census that predates the codemod.
- **No APK or AAB was rebuilt after these changes.** The 62.0 MB reference build is the Nov 3 artifact and the newest container on disk is the Nov 10 build (65,024,079 B), both of which predate Steps 1–4; the `.hbc` in §12.6 is from `expo export`, which is the JS payload an APK would carry, not the binary itself. §12.7 therefore measures existing containers and a bundletool run against the Nov 15 upload — the +2.5 MB of bytecode the next real build brings has never been through Gradle.
- **The unit of the 65 MiB ceiling is unresolved.** The same split set is 64,475,046–73,664,664 B of APK file bytes and a 36,058,295–36,307,135 B download by `bundletool get-size total` (§12.7), and the store's pre-download warning reports one of them. The gate scores file bytes; a Play Console read of the displayed figure is the cheapest thing that could change the verdict from WARN to PASS without moving a byte.
- **Nothing here is a cold-launch or frame-rate measurement**, so §9's first and fifth rows stay open.

---

## 11. How to reproduce

```bash
# 1. production export of the RN app
cd mobile-app/reactnative
npx expo export --platform web --output-dir /tmp/lh-dist
npx expo export --platform web --source-maps --output-dir /tmp/lh-dist-map   # for attribution

# 2. serve it with the deployed shape (gzip + immutable cache + SPA fallback)
node /tmp/lh-server.mjs /tmp/lh-dist 8099 &

# 3. Lighthouse
export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
lighthouse http://127.0.0.1:8099/ --form-factor=mobile --throttling-method=simulate \
  --output=json --output-path=/tmp/lh-out/run.report.json \
  --chrome-flags="--headless=new --disable-gpu --hide-scrollbars" \
  --max-wait-for-load=180000 --locale=en-US

# 4. byte attribution per source file over the map export
node /tmp/lh-attr.mjs /tmp/lh-dist-map/_expo/static/js/web/entry-*.js.map \
                      /tmp/lh-dist-map/_expo/static/js/web/entry-*.js /tmp/lh-attr.json

# 5. byte ladder — measure-web.mjs takes a positional export dir and prints the report
node scripts/perf/measure-web.mjs /tmp/perf-sentry > /tmp/mw-perf-sentry.json
node scripts/perf/check-budgets.mjs --web /tmp/perf-sentry

# 6. native payload (no gradle, no device — .hbc + asset manifest only)
npx expo export --platform android --output-dir /tmp/perf-native-final
ls -l /tmp/perf-native-final/_expo/static/js/android/*.hbc
node scripts/perf/check-budgets.mjs --web /tmp/perf-sentry \
  --hbc /tmp/perf-native-final/_expo/static/js/android/entry-*.hbc

# 7. reports -> the committed run records (this step was /tmp-only until 2026-12-16)
node scripts/perf/extract-lighthouse.mjs /tmp/lh-out > /tmp/runs.json
```

The byte side of the harness lives in the repo (`mobile-app/reactnative/scripts/perf/measure-web.mjs`, `check-budgets.mjs`, `budgets.json` + the two codemods, and `npm run test:perf`) and so does the report-extraction step (`scripts/perf/extract-lighthouse.mjs`, field contract pinned by `tests/unit/perf/lighthouseExtract.spec.ts`) — see [PERFORMANCE_BUDGETS.md](./PERFORMANCE_BUDGETS.md) §3. Raw reports: 26 files in `/tmp/lh-out/*.report.json`. Twenty-five are committed as run records in [data/mobile-lighthouse-2026-12-16.json](./data/mobile-lighthouse-2026-12-16.json), ten of them tabulated in §12.3; the 26th (`test.report.json`) is the harness smoke run on the baseline `/` — same `fetchTime` and same byte counts as `mobile-index` — deliberately left out.

Putting the extractor in the repo paid for itself immediately. Diffing its output against the committed array, which had been assembled by a `/tmp` script, found three classes of error, all now corrected and the array rewritten from the reports:

- **Eight records carried a port the report never used** (`icons-*` were served on 8099, not 8096; the Steps 1+3 `async-*` runs on 8098, not 8097 — and 8097 is the port the *first-experiment* runs used, so the wrong values made two different trees look like one server).
- **All 25 records stored `transferBytes.thirdParty` as `null` when the reports measure 0**, which contradicted §1's "third-party transfer **0 bytes**" — an unmeasured value and a measured zero are not the same thing to a budget.
- **`observedUnthrottledMs.LCP` was not an observed value at all.** It held 17,360.7 ms, which is the *simulated* LCP (`largest-contentful-paint.numericValue` under `--throttling-method=simulate`), while the trace's own unthrottled reading — 2,298 ms on the same run — was never recorded. The record set now separates the three views of a simulated run: `simulated` (displayValue strings), `simulatedMs` (the same throttled metrics as numbers, which is what `budgets.json`'s `lcpMs`/`tbtMs` are written against), and `observedUnthrottledMs` (the `metrics`-audit trace numbers). The spec gained a test that fails if the two LCPs are ever conflated again.

Re-running the comparison after the fix: 25/25 records agree with the extractor on every field except the hand-written `variant` label. `data.*.runsNote` records the port/timeline mapping and the three-block convention.

Still in `/tmp` only: the Lighthouse *harness* (`lh-server.mjs`, `lh-run*.sh`, `lh-attr.mjs`). Promoting those is the unfinished part of Step 9 — the numbers are now reproducible from a checkout given the reports, but the reports themselves still require a local Chrome and the throwaway gzip server. The `/tmp/perf-*` export directories and `/tmp/lh-out` are ephemeral, which is the reason the committed JSON and the in-repo scripts exist at all.


---

## 12. Implementation log — measured results (same day)

Steps 1–4 and 9 of §8 were implemented and re-measured. Every number below comes from a script run against a production export on 2026-12-16; the deltas are attributable one change at a time because each step was exported and measured before the next was written.

### 12.1 What changed

| Step | Files | Change |
|---|---|---|
| 1 | 1,764 import sites across `app/` + `src/`, `src/lib/icons/byName.ts` (generated), `scripts/perf/rewrite-lucide-imports.mjs`, `rewrite-icon-lookups.mjs`, `gen-icon-registries.mjs` | lucide barrel → deep per-icon import; dynamic `Icon[name]` → generated registry |
| 2 | `src/lib/errorTracking.ts` (new), `src/lib/errorTracking.web.ts` (new), `app/_layout.tsx`, `app/association/create/branding.tsx`, `app/food/restaurant/kyb.tsx`, `tests/unit/perf/sentryCriticalPath.spec.ts` (new) | all `@sentry/*` reached through one shim; web loads it with `import()` after first paint, native keeps the synchronous `init()` |
| 3 | `app/_layout.tsx`, `src/lib/brandFonts.ts`, `app.json` | splash floor 2,600 → 1,200 ms; weight 800 moved off the eager set; emitted font set 14 TTF / 1,342,944 B → 5 / 473,952 B |
| 4 | `app.json` (`"expo-router"` → `["expo-router", { "asyncRoutes": { "web": true } }]`) | route-level chunks on web only, 1 → 1,649 emitted chunks |
| 9 | `scripts/perf/{measure-web.mjs,check-budgets.mjs,budgets.json,extract-lighthouse.mjs}`, `tests/unit/perf/*` (3 specs, 16 tests), 5 npm scripts | budgets as code, bytes hard / timings warn-only; the evidence array is now machine-reproducible from a checkout |

### 12.2 The byte ladder

`measure-web.mjs` reads `index.html`, takes every `<script>` it defers, and reports that sum — this is the boot payload, and it is the only column here that a naive "largest chunk" check cannot be gamed by.

| Step (cumulative) | Export | JS chunks | Boot `<script>`s | Boot JS raw | **Boot JS gzip** | Boot brotli | Δ boot gzip vs baseline | Largest chunk raw | Total JS in export | TTF files |
|---|---|---|---|---|---|---|---|---|---|---|
| baseline (nothing landed) | `/tmp/perf-base` | 3 | 1 | 19,972,224 | **4,155,592** | 2,885,895 | — | 19,972,224 | 20,395,789 | 14 / 1,342,944 B |
| + Step 1 lucide deep imports | `/tmp/perf-icons` | 3 | 1 | 17,908,842 | **4,044,520** | 2,800,005 | −2.7 % | 17,908,842 | 18,332,407 | 14 / 1,342,944 B |
| + Step 3 fonts + splash | `/tmp/perf-fonts` | 3 | 1 | 17,904,125 | **4,043,482** | 2,798,882 | −2.7 % | 17,904,125 | 18,327,690 | 5 / 473,952 B |
| + Step 4 `asyncRoutes` (web) | `/tmp/perf-async` | 1,648 | 3 | 9,155,356 | **2,265,248** | 1,702,969 | −45.5 % | 7,875,113 | 19,091,163 | 5 / 473,952 B |
| **+ Step 2 Sentry off the boot path** | `/tmp/perf-sentry` | 1,649 | 3 | 7,546,387 | **1,878,771** | 1,400,082 | **−54.8 %** | 6,266,144 | 19,091,222 | 5 / 473,952 B |

Read the last two columns together with the boot column, because they separate the three kinds of win:

- **Step 1 removed code from the graph** (2,063,382 raw bytes, all of it the lucide barrel) and it shows in *total* JS as well as boot — 20,395,789 → 18,332,407. That is the only step here that makes the whole app smaller, not just the first screen.
- **Step 3 moved bytes out of the assets folder, not out of the JS graph** (14 TTF → 5, 1,342,944 → 473,952 B). Its boot-JS delta is 1,038 B, which is why it is a paint-and-memory win and a non-event for the JS budget.
- **Steps 4 and 2 moved code out of the *critical set*, not out of the app** — total JS barely changes (19,091,163 → 19,091,222 between them) while the payload a phone must download before first paint halves. `asyncRoutes` alone takes boot gzip 4,043,482 → 2,265,248 (−1,778,234 B, 1,645 new route chunks); the Sentry shim takes it 2,265,248 → 1,878,771 (−386,477 B). The SDK did not disappear — it is emitted as a lazy 1,609,639 B chunk (`index-d78867ca…​.js`, present in `/tmp/perf-sentry`, absent from `/tmp/perf-async`) that exists only because it stopped being shared, and its removal from `__common` (7,875,113 → 6,266,144) accounts for the boot gain almost byte for byte.


### 12.3 The Lighthouse ladder

Same machine, same `lh-server.mjs` (gzip, immutable cache, SPA fallback), mobile preset, `--throttling-method=simulate`, logged-out routes. `final-index` was run twice on purpose. "Longest task" and "unused %" are from the `long-tasks` and `unused-javascript` audits. "Script (B)" is the browser's total script transfer, which is 12.2's boot-gzip sum **plus** the route chunks the landing screen fetches afterwards (final: 1,878,771 boot + ≈137 KB route chunks = 2,015,791); on the monolithic rows they are the same set, and the 280-byte difference is gzip framing per response.

| Tree | Export | Run | Score | FCP | LCP | Speed Index | TBT | Longest task | CLS | Script (B) | Total (KiB) | Unused JS |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline | `/tmp/perf-base` | `mobile-index` | 30 | 3.3 s | 25.9 s | 13.6 s | 3,540 ms | 1,685 ms | 0.01 | 4,155,872 | 4,537 | 78.3 % |
| baseline | `/tmp/perf-base` | `mobile-login` | 26 | **24.3 s** | 25.7 s | 24.3 s | 2,940 ms | 1,496 ms | 0.01 | 4,155,872 | 4,537 | — |
| + Step 1 icons | `/tmp/perf-icons` | `icons-index` | 30 | 3.3 s | 25.3 s | 13.8 s | 3,400 ms | 1,341 ms | 0.01 | 4,044,800 | 4,429 | 86.2 % |
| + Steps 1–3 | `/tmp/perf-fonts` | *(no timing run — byte-only step, see 12.2)* | — | — | — | — | — | — | — | — | — | — |
| + Step 4 asyncRoutes | `/tmp/perf-async` | `async-index` | 31 | 3.3 s | 19.5 s | 8.3 s | 3,640 ms | 956 ms | 0.01 | 2,402,322 | 2,825 | 73.5 % |
| + Step 4 asyncRoutes | `/tmp/perf-async` | `async-login` | 32 | 3.3 s | 19.2 s | 7.7 s | 3,600 ms | 978 ms | 0.00 | 2,400,985 | 2,824 | — |
| **+ Step 2 Sentry (final)** | `/tmp/perf-sentry` | `final-index` | 32 | 3.3 s | **17.4 s** | 7.7 s | 3,040 ms | **933 ms** | 0.00 | 2,015,791 | **2,448** | 77.3 % |
| final | `/tmp/perf-sentry` | `final-index-2` | 32 | 3.3 s | 17.4 s | 7.5 s | 3,200 ms | 1,000 ms | 0.00 | 2,015,791 | 2,448 | 77.3 % |
| final | `/tmp/perf-sentry` | `final-login` | 32 | 3.3 s | 17.4 s | 7.3 s | 3,010 ms | 943 ms | 0.00 | 2,014,454 | 2,446 | 77.6 % |
| final, desktop preset | `/tmp/perf-sentry` | `final-desktop` | 57 | 0.6 s | 3.3 s | 2.2 s | 470 ms | 238 ms | 0.01 | 2,015,791 | 2,448 | 77.3 % |

The `mobile-login` row is the single largest per-screen improvement in the set: its FCP was **24.3 s** when the whole app had to parse before anything could paint, and it is now **3.3 s**, the same first paint as `/`.

What the timings say, read carefully:

- **Delivery is fixed, execution is not.** Total byte weight 4,537 → 2,448 KiB and LCP 25.9 → 17.4 s are far outside the run-to-run noise measured in §2; TBT 3,540 → 3,040/3,200 ms is not (repeat spread on the baseline was ±320 ms), so the CPU claim is "consistent with", not "proven by", two replicates.
- **The task shape did change**, which is the part that matters for INP: longest single task 1,685 → 933–1,000 ms and max-potential-FID 1,690 → 930–1,000 ms, i.e. the monolithic 1.7 s parse block is gone, replaced by several sub-second ones. That is a deferral effect (smaller scripts, evaluated separately), and it is why §2.2's long-task gate now passes M1 while TBT does not.
- **`/login` FCP 24.3 s → 3.3 s.** The baseline login route painted only after the whole bundle parsed; it now paints at the same FCP as `/`. That is the strongest single argument in this table.
- **Desktop LCP 4.4 → 3.3 s with TBT 470 ms** still misses the brief's 2.5 s on an unthrottled connection. Remaining cost is script evaluation plus `fontsReady` gating paint (§5), not transfer.
- **The CLS column is not a signal.** `async-login` measured exactly 0 (numericValue 0), so its cell reads 0.00 rather than the 0.01 copied down from the row above; and its own tree is inconsistent — `async-index` recorded 0.0097 while the repeat `async-index-2` recorded 0 for the same route and export. Baseline CLS was 0.0097 on all five routes, final-tree CLS is 0 on all three mobile runs (`/`, its repeat, and `/login`), which is why §9 calls the CLS gate "met" on a threshold of 0.10 instead of claiming an improvement of 0.01.
- **Unused JavaScript barely moved (78.3 → 77.3 %).** Halving the boot payload did not make `__common` *used*: 1,324,401 of its 1,531,540 audited bytes are unused on `/`. Route splitting cannot fix this — see 12.4.
- **No functional regression signal:** console errors 2 in every run, identical messages (the CORS refusal on `api/v1/modules/visibility` that §10 already records), DOM size 76 → 77, accessibility 85 / best-practices 96 / SEO 82 unchanged.

### 12.4 What is left in `__common`, and the mechanism that put it there

Source-mapped attribution of the final tree's `__common` chunk (6,266,284 B emitted, 5,965,456 attributed, 5,854,099 mapped). Grouped the same way as §4: one row per npm package or per `src/` subtree.

| Group | Bytes | Share of chunk |
|---|---|---|
| `npm:livekit-client` | 610,422 | 9.74 % |
| `npm:zod` | 511,959 | 8.17 % |
| `src:features/doctor` | 307,884 | 4.91 % |
| `npm:lucide-react-native` | 265,876 | 4.24 % |
| `src:api` | 250,234 | 3.99 % |
| `src:features/mobility` | 202,587 | 3.23 % |
| `src:features/association` | 200,797 | 3.20 % |
| `src:features/health` | 189,158 | 3.02 % |
| `src:features/academy` | 169,905 | 2.71 % |
| `src:features/connect` | 157,901 | 2.52 % |
| `src:features/insurance` | 147,963 | 2.36 % |
| `src:components` | 133,852 | 2.14 % |
| `npm:@supabase/auth-js` | 126,577 | 2.02 % |
| `src:features/marketplace` | 106,833 | 1.70 % |
| `src:features/referral` | 104,303 | 1.66 % |
| `src:features/crowdfunding` | 103,709 | 1.66 % |

Totals across all 80 groups: **`src:features/*` 2,965,540 B (45 feature directories, 47 % of the chunk)**, `src/` as a whole 3,423,709 B (55 %), npm packages 2,178,773 B (35 %). The lucide row is what remains after Step 1: the shared per-icon modules, down from 1,895,877 B attributed (−86 %).

Two findings rewrite the plan:

1. **`__common` is a shared-module chunk, not an eager-import chunk.** Metro gives a module its own chunk only when exactly one chunk consumes it; two or more static importers hoist it into `__common`, which `index.html` defers. Proof, run on 2026-12-16: deleting the root layout's `import * as Sentry` changed nothing — the chunk stayed byte-for-byte 7,875,113 B because two screens still imported the SDK statically. Migrating those two was what moved it to 6,266,144 B, and the new SDK chunk (1,609,639 B) accounts for the difference 1:1.
2. **The majority of the boot chunk is the app's own feature code, hoisted because it is genuinely shared.** 45 `src/features/*` directories put 2.97 MB into `__common`; each is imported by more than one route (e.g. 221 files reference `features/doctor`, spanning `app/(doctor)/**`, `app/(merchant)/apply/[typeId].tsx`, four `app/fx/**` screens and three `app/health/*/provider/onboarding.tsx`). Reducing that means splitting every feature into a thin shared core (types, mappers, api) and a lazily-rendered UI layer — a 45-directory refactor, not a config change, and it trades boot bytes for waterfall depth on the routes that do need the code. It is deliberately **not** done in this pass, and §10's "no device, no authenticated route" limits apply to any prediction about it.

The two npm items at the top are different in kind and are the next real targets: **`livekit-client` 610,422 B (9.74 %)** is in the boot chunk although it is reached from only two areas — `src/features/consult/useConsultMedia.ts` (+ the `.native` twin) consumed by `src/features/calls/*` and `src/features/consult/ConsultRoom.tsx`, and `src/features/academy/live/useLiveRoom.ts` consumed by `app/learn/academy/live/room/[id].tsx` — and **`zod` 511,959 B (8.17 %)** is in it because 11 modules across the api layer validate responses with it. Deferring LiveKit is the higher-value change; unlike the Sentry shim it sits on the telemedicine call path, so it needs a verified live-room run (credentials + device) before it can be claimed, which this session cannot perform.

### 12.5 Proofs that the gate actually gates

- `npm run test:perf` → 16/16 green across three specs (`lucideBarrel`, `sentryCriticalPath`, `lighthouseExtract`). Each was written before the thing it guards and observed red: `sentryCriticalPath.spec.ts` against the two un-migrated screens — it fails on a static `@sentry/*` import or `require('@sentry/` anywhere in `app/`/`src/` except `src/lib/errorTracking.ts` — and `lighthouseExtract.spec.ts` against a module that did not exist yet (`not ok 1`, `failureType: 'testCodeFailure'`, suite 7 pass / 1 fail), which is also how the simulated/observed LCP conflation in §11 was caught — the added test fails if `observedUnthrottledMs.LCP` ever again equals the throttled estimate.
- `node scripts/perf/extract-lighthouse.mjs /tmp/lh-out` reproduces all 25 committed run records field-for-field, `variant` excepted. That comparison is what exposed the three classes of bad data described in §11 — the reason the extraction step was promoted into the repo rather than left in `/tmp`.
- `check-budgets.mjs --web /tmp/perf-sentry --hbc <final .hbc>` → exit 0 (5 pass, 1 warn = axios still present, 1 not-measured = no APK).
- `check-budgets.mjs --web /tmp/perf-fonts` → exit 1. That tree is identical except `asyncRoutes: false`, so the failure is the regression this budget exists to catch: boot gzip 1,878,771 → 4,043,482 B against a 1,972,710 B ceiling.
- `check-budgets.mjs --web /tmp/perf-sentry --hbc <pre-fix .hbc>` → exit 1, `FAIL Android entry-*.hbc 31,637,022 B (+7.26 % vs baseline) budget: 29,789,837 B`. Same web input, different artifact — so the native row demonstrably reads the bundle rather than echoing the budget file.
- `npx expo config --type prebuild --json` reads back `extra.router = {"asyncRoutes":{"web":true}}` (§7), and `babel-preset-expo` forces `asyncRoutes` false when `platform !== 'web' && isProduction`, which is why §7 calls the change web-only by construction rather than by intention.

### 12.6 The native side, measured rather than predicted

§7's fourth interpretation point and PERFORMANCE_BUDGETS §1 rule 4 both say deferral cannot shrink the Android bundle. To avoid publishing that as an untested assertion, the final tree was exported the same way the audited tree had been:

```
npx expo export --platform android --output-dir /tmp/perf-native-final   # rc=0
entry-d35f0b64d0f3b7139c2cf46e5aced1de.hbc    29,494,888 B
entry-f10a6b48084013690935aa4e0433db5f.hbc    31,637,022 B   (tree as audited)
```

**−2,142,134 B (−6.8 %)**, and the export's own `metadata.json` asset manifest drops from 72 entries (14 TTF) to 63 (5 TTF) — the Step 3 font change is a native win too, worth 868,992 B of font files that an APK would carry.

The attribution matters more than the total. Only Steps 1 and 3 can move this number: Step 4 is forced off on non-web production builds, and Step 2 deliberately keeps `@sentry/react-native` initialising synchronously on native (a crash in the first frame is exactly what the native SDK is for). The bundle says so — `strings -a … | grep -c sentry` is 53 before and 54 after. The removed JS on web was 2,063,382 + 4,717 = 2,068,099 raw bytes; the `.hbc` fell 2,142,134 B, a 3.6 % difference that is Hermes bytecode encoding, not missing work.

What this does **not** say: it is not an APK size and not a launch time. No gradle build and no device were run (budgets §4 item 2 — `mobile-eas.yml` is gated off, so CI has no mobile build to attach this to), so §9's cold-launch and FPS rows stay open, the 62.0 MB reference APK is still the Nov 3 artifact, and the newest container on disk (65,024,079 B) is Nov 10 — both older than Steps 1–4. §12.7 closes the next layer: what those on-disk containers actually hold, measured entry by entry.

### 12.7 Step 8 — the artifact layer, and three false greens it removed

`scripts/perf/apk-inventory.mjs` (no dependencies; ZIP central-directory reader, sizes taken from the CD only,
data descriptors handled, ZIP64 refused) plus `check-budgets.mjs --artifact <apk|aab|apks>` now score real
containers. Four were measured on 2026-12-17: the Nov 10 APK, the Nov 15 vc21 AAB, the vc20 AAB, and
`bundletool build-apks` output of vc21. A dependency-free reader was chosen over `aapt2`/`apkanalyzer` because
neither is on `PATH` in this checkout (§5 of [`ANDROID_FEATURE_DELIVERY.md`](./ANDROID_FEATURE_DELIVERY.md)
records the bundletool form that *is* available).

**Three false greens, all of them the same failure mode — a verdict derived from a measurement that ran but
found nothing.**

1. The `.apks` top level holds ten nested containers and no `.so`, so the first wired run printed **six `OK`
   native rows off a zero census**, including `0 ABI(s) [] · 0 .so files` against `abis.allowed = [arm64-v8a]`.
   An empty list satisfies "no unlisted ABI". Fixed by rolling the census up across splits, with a test whose
   fixture *is* a split set (`the census of a split set is rolled up across its members, because an empty one
   reads as green`).
2. Summing the members of a split set is equally wrong in the other direction: `base-master.apk` (19,468,161 B)
   and `base-master_2.apk` (28,455,857 B) carry the **identical 989 paths and identical 40,201,827 raw bytes**,
   differing only in whether three dex files are Deflated (6,147,746 B) or Stored (15,135,436 B). An additive
   fold reported 28 fonts and two MLKit model sets — a WARN and a FAIL no device can receive. A split set is a
   menu, so the fold is a **union over entry paths, largest raw wins** (`install is only computed for a split
   set, and a summed split set is refused as a device install`).
3. `Split set downloads` used to be `informational / pass`. The same container now reads **WARN** —
   `APK file bytes: lightest device 64,475,046 B · heaviest device 73,664,664 B` against the 68,157,440 B
   ceiling, i.e. 94.60 %–108.08 %, the heaviest shape 5,507,224 B over. Inside the ceiling on the lightest
   shape alone is not a pass, which is why the row scores a band and not a point.

**The gate's proof is a real upload, not a fixture.** `check-budgets.mjs --artifact
release-artifacts/app-release-production-vc20.aab` exits **rc=1 with three fail rows** (ABI census, native
libraries, feature payload): 2 ABIs `[arm64-v8a, armeabi-v7a]`, 48 `.so`, 74,637,140 raw B. arm64-only was
adopted between vc20 (2026-11-10) and vc21 (2026-11-15), so the second ABI's price is measured, not argued:
**29,859,204 raw bytes** — more than the entire splittable feature payload. The rule that spends that money has
no ADR; the delivery doc §3.e recommends writing one.

**Which master a device gets is now resolved without a phone.** `bundletool extract-apks --device-spec` accepts
a partial spec and picked `base-master.apk` for sdkVersion 27 and `base-master_2.apk` for 34 in every density
tested — 27/mdpi 64,475,046 · 27/xxhdpi 64,597,490 · 27/xxxhdpi 64,676,968 · 34/mdpi 73,462,742 · 34/xxhdpi
73,585,186 · 34/xxxhdpi 73,664,664 B, matching the gate's band byte-for-byte. An earlier draft of this section
said that choice "cannot be observed on this machine"; it can, and the sentence was wrong.

**"Download" is two numbers, and the budget does not say which one it means.** `bundletool get-size total` on
the same set reports MIN 36,058,295 / MAX 36,307,135 B — 52.90 %–53.27 % of the ceiling, every shape inside.
Its definition was pinned by reproduction: for three shapes the sum of `gzip -6` of exactly the matched APK
files equals bundletool's output **byte-for-byte** (36,058,295 · 36,119,858 · 36,307,135), so it deflates each
APK as a stream and credits back what `useLegacyPackaging=false` deliberately leaves uncompressed. Applying the
same measure to the standalone APK gives 36,620,888 B, which reverses the comparison: the bundle is **0.86 %
smaller as a download** and **13.2 % larger in file bytes** than the APK it replaced. Both rows now name their
unit (the census line no longer says `raw ≈ download`, and the band row prints `APK file bytes:`), and the
open question — which figure the store's warning band uses — is written into
`budgets.json` → `$artifact.downloadMetric` rather than assumed away.

**Feature payload corrected and placed.** 29,742,448 raw B, not the 28,829,016 B earlier drafts quoted (that
read dropped `libimage_processing_util_jni.so` 32,544 and the three `.tflite` models 880,888). Per-entry
deflates, measured inside the splits: the four libraries 28,861,560 → 11,711,976 B, all in
`base-arm64_v8a.apk`; the models 880,888 → 620,530 B, in the **master** — so an ABI split cannot defer them and
module work must relocate `assets/mlkit_barcode_models/**` separately. The scanner census that decides whether
they can be trimmed at all: three `CameraView` mounts, each `barcodeTypes: ['qr']`
(`app/guard/scan.tsx:65`, `app/events/steward/scan.tsx:99`, `app/mobility/bus/provider/scan.tsx:85`), and
`app/association/join/scan.tsx` ships no camera at all (its line 19 says so). That makes the two `oned_*`
models — 490,432 raw / 330,259 deflated — dead bytes with no caller in `app/`.

**Test and mutation record.** 9 perf specs / 99 tests (`npm run test:perf`, rc=0; the same 99 when each spec is
run alone), of which apkInventory 24 and checkBudgetsCli 24. Five mutation sweeps applied 46 runs — 42 distinct mutants (one round-1 anchor was mistyped
and never applied) — and 38 turned red. Every survivor is accounted for: G4 replaced with a reachable mutant and
killed; G8 killed by an at-ceiling fixture; G5 closed by the `--budgets` fallback tests; N2, N7, G11 closed by
fixtures written in rounds 4–5; and `cdOffset + cdSize > buf.length` stays open **on purpose**, because the arm
only changes an error message and the exit code is already pinned by the row above it. Restores were verified by
sha256 of the script after every sweep, not by `git checkout` (these files are untracked).

**What this still is not.** Not a device measurement: no install time, no first-use latency, no OTA behaviour,
and no Play Console read of the displayed download figure. The recommendation for on-demand modules is
therefore *deferred*, with the reasons and the acceptance test written in
[`ANDROID_FEATURE_DELIVERY.md`](./ANDROID_FEATURE_DELIVERY.md) rather than as an ADR — an ADR records a boundary
change, and this records why the boundary stayed put.
