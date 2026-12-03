# Mobile release via EAS — activation runbook

The lane exists in CI but has never run: `.github/workflows/mobile-eas.yml` opens with
`if: vars.EAS_ENABLED == 'true'`, and as of 2026-11-30 this repository has no
`EAS_ENABLED` variable, no `EXPO_TOKEN` secret, no `mobile-v*` tag, and
`gh run list --workflow mobile-eas.yml` returns an empty list. Re-measured 2026-12-03: still no
variable, still no secret, still no `mobile-v*` tag, and `total_count = 0` for workflow id
329583165 — which the 90-day retention caps as "no run in the window", not "no run in history".
This page is the shortest path from that to a first build, plus the two decisions that are not code.

Verified locally on 2026-11-30 against the repo's `eas.json`, `app.json` and
`eas-cli` 27.3.0 (`eas <cmd> --help` output quoted below is that CLI's own text).

**The Expo-side statements are no longer inferred.** Earlier revisions of this page said "nothing
here has been run against the Expo project, so every Expo-side statement is *what the config says*,
not *what the server says*." On 2026-12-03 the project was queried read-only — `eas whoami`,
`eas project:info`, `eas channel:list`, `eas branch:list`, `eas build:list --json` — from a machine
already logged in as the owning account, and the answers are in the next section. What is *still*
unmeasured is the lane itself: zero runs of `mobile-eas.yml` inside the 90-day retention window and
no `mobile-v*` tag, so nothing on this page has been executed **by CI**.

## State on the Expo server (measured 2026-12-03, read-only)

| What | Measured answer | How to re-read it |
|---|---|---|
| Owning account | `@specng/paymax-react-native-app`; every build row's `app.ownerAccount.name` is `specng`, and `eas whoami` on the workstation is that same account | `eas whoami`, `eas project:info` |
| Is `eas init` needed | **No** — `extra.eas.projectId` (`c69cdff3-1818-47f8-9d72-658a2c83832d`) resolves to a real project you can reach | `eas project:info` |
| Channels | 3 exist: `staging`, `preview`, `production`. **`development` does not**, although `eas.json` declares a `development` channel | `eas channel:list --json` |
| Branch pairing | Each existing channel points at its own same-named branch; `isPaused=false` and `isProtected=false` on all three | `eas channel:view <name>` |
| OTA ever published | **Never.** `update_groups = 0` on all three channels | `eas channel:list --json` |
| Builds | 12, dated 2026-09-08 → 2026-11-03, **all `ANDROID`, zero iOS** (`--platform ios` returns `[]`) | `eas build:list --limit 50 --json` |
| Outcomes | 5 `FINISHED` / 7 `ERRORED`. Per profile: `staging-aab` 3✓/2✗, `preview` 1✓/3✗, `staging` 1✓, `production` 0✓/2✗ | same JSON, counted by `buildProfile` × `status` |
| Has `production` ever built | **No** — two attempts (2026-09-08, 2026-09-10), both `ERRORED`. Newest build of any kind is `staging`, 2026-11-03 | `build:list` filtered on `buildProfile` |
| Recurring failure | `EAS_BUILD_UNKNOWN_GRADLE_ERROR` ("see logs for the *Run gradlew* step"), plus one `UNKNOWN_ERROR` in the *Bundle JavaScript* phase | `build:list --json` `error` field |
| Runtime and versions | `runtime.version = "1.0.0"` on **all 12** rows; `sdkVersion 54.0.0`; `appVersion 1.0.0` | `build:list --json` |
| Android identifier | `com.anonymous.paymaxreactnativeapp` on 10 rows, `com.spotlightng.superapp` on 2. **`com.spotlight.paymax`, which `app.json` declares today, appears zero times** | `build:list --json` `appIdentifier` |

Four consequences, in the order they bite:

1. **An OTA published to `production` reaches no device today.** Updates are only offered to an
   install whose channel and runtime pair exists, and there is no finished production build and no
   iOS build at all. Until a production artifact is actually installed, the audience for an update
   is the `staging`/`preview` APKs people sideloaded.
2. **Expect the first CI build to fail the way six of the twelve manual ones did** — the same
   `Run gradlew` step, in the same profile family. That is a build-side fault, not a workflow bug:
   read the EAS build log the job links rather than re-dispatching the lane.
3. **The Android application id has already moved twice** (`com.anonymous.*` → `com.spotlightng.superapp`
   → today's `com.spotlight.paymax`, unbuilt). This page used to call iOS the one-way door and treat
   Android as settled; it is the reverse. A build from current `app.json` installs *beside* the old
   app instead of over it, and once a build is in a Play track the identifier cannot be undone.
   `com.spotlightng.superapp` matches nothing in this repository (grep: 0 hits), so those two builds
   took their identifier from outside the tree.
4. **The server's `appBuildVersion` is at 19** (3, 4, 5, 9, 13, 14, 15, 16, 17, 19 under the
   anonymous id; a separate 2, 3 under `com.spotlightng.superapp`). Two counters for one project is
   the state to settle with `eas build:version:set` *before* a submit, not after.

## What the lane does

| Trigger | Effect |
|---|---|
| push of a `mobile-v*` tag | `eas build --platform all --profile production --non-interactive --no-wait --auto-submit` |
| `workflow_dispatch`, `ota_only=true` | exports the profile's env, then `eas update --branch <profile> --message <sha>` |
| `workflow_dispatch`, `ota_only=false` | `eas build --platform <platform> --profile <profile> --non-interactive --no-wait` |

Profiles live in `mobile-app/reactnative/eas.json`: `development`, `staging`,
`preview` (extends `staging`), `staging-aab` (extends `staging`), `production`,
`production-apk` (extends `production`). The dispatch form offers `preview` and
`production`.

## Fixed in-repo, before you spend a token on it

1. **Inherited profiles now resolve.** `scripts/export-eas-profile-env.mjs` read
   `build[profile].env` and stopped, so `preview`, `staging-aab` and `production-apk`
   all exited 1 with "no build profile with an env block" — the OTA path was dead for
   one of the two dispatch choices. It walks `extends` now, parents first, child keys
   winning, and a cycle or a missing parent is an error rather than an empty profile.
   `node scripts/export-eas-profile-env.mjs preview` now prints staging's ten
   `EXPO_PUBLIC_` lines, byte-identical to the `staging` profile; `production-apk`
   prints production's six; `development` still exits 1.
2. **The whole lane is pinned in CI.** `scripts/ci/check-rn-env-plane.mjs` runs in the
   required `hygiene (client secrets + live-DB test gate + migration versions)` lane
   (`.github/required-checks.txt`) and asserts: inherited profiles resolve, a child
   override wins, a broken chain is named, a cycle fails instead of hanging, a key
   inherited from `production` is still screened by the `EXPO_PUBLIC_LOCAL_*` ban, the
   `development` profile stays off the OTA path, every profile in the dispatch form's
   options list actually exports, and the workflow still runs the exporter *before*
   `eas update`.
3. **A missing token fails fast.** The job's first run step checks `EXPO_TOKEN` and
   prints the exact `gh secret set` command, so the failure names itself instead of
   surfacing as a generic authentication error partway through the job.

## Owner steps

Run from `mobile-app/reactnative` unless stated. Steps 1-2 unblock the job, step 3 is what
makes an update reach a device, 4-6 are one-time project and store setup, 7 flips the
brake, 8 is the first run, and 9 is the first build. Step 1 is now verification, not setup.

**1. Confirm the Expo project is the one you can reach — and do not run `eas init`.** Measured
2026-12-03: `eas whoami` answers `specng`, and `eas project:info` returns
`@specng/paymax-react-native-app` / `c69cdff3-1818-47f8-9d72-658a2c83832d` — the id already in
`app.json`. So the project exists, is owned by a reachable account, and needs nothing:

```bash
eas whoami                                   # expect specng — the account that owns the project
eas project:info                             # expect the projectId from app.json
eas project:status                           # builds, submissions and updates as of when you run it
```

`eas init` is **not** an owner step here. Its flags are `--account`, `--id <uuid>`, `--force`,
`--icon`, `--json`, `--non-interactive`, and the only correct use is a deliberate re-point:
`eas init --id c69cdff3-1818-47f8-9d72-658a2c83832d --force`. Run bare, under a different account,
it creates a second project that nothing in this repo points at — which is the failure mode this
step used to warn about without knowing it had already been avoided.

**2. Mint an Expo access token and store it as a repo secret.** Go to
<https://expo.dev/settings/access-tokens> → **New access token**. Turn on **Limit access**
and choose **Only selected accounts** with the account that owns
`paymax-react-native-app` — the default grants every organization you belong to.
(`EXPO_TOKEN` is the variable name the CLI and `expo/expo-github-action` read, and it
takes precedence over `eas login`; a token is revocable on the same page without touching
your password.) Then, from the repo root:

```bash
gh secret set EXPO_TOKEN --repo paymax2022/spotlight-latest1   # paste it, do not echo it
gh secret list --repo paymax2022/spotlight-latest1 | grep EXPO_TOKEN
```

**3. Create what is missing — only `development`.** `eas.json` names a `channel` per profile
(`development`, `staging`, `preview`, `production`), and `eas update --branch <profile>` needs a
branch of that name. Measured 2026-12-03, three of the four already exist *and are already paired
with their own branch*, so this is an add-one rather than the four-way loop this page first
published:

```bash
eas branch:create development
eas channel:create development
eas channel:edit development --branch development
eas channel:view development
```

Then re-read the whole set instead of trusting the create calls:

```bash
eas channel:list --json | python3 -c 'import sys,json;[print(c["name"],[b["name"] for b in c["updateBranches"]]) for c in json.load(sys.stdin)["currentPage"]]'
```

Every channel must name its own branch. A channel pointing at nothing makes an update you publish
invisible to the app that declares that channel.

The `--help` signatures behind those lines, from eas-cli 27.3.0:
`eas branch:create [NAME] [--json] [--non-interactive]`,
`eas channel:create [NAME]`, `eas channel:edit [NAME] --branch <value>`.

**4. Decide both store identifiers — these are the one-way doors.** `app.json` ships
`ios.bundleIdentifier: com.anonymous.paymaxreactnativeapp` (a placeholder) and
`android.package: com.spotlight.paymax` (set 2026-11-04 in `f27262d01`, "Build Android releases with
incrementing version codes"). **Neither has ever been built by EAS**: the 12 rows on record carry
`com.anonymous.paymaxreactnativeapp` (10) or `com.spotlightng.superapp` (2) as `appIdentifier`. So
Android is not "already real" — it is unsettled, and the first build from current `app.json` yields
an `applicationId` no installed device has, which installs beside the old app rather than updating
it. Settle the Android id before the first Play track upload and the iOS id before the first iOS
build; `app.json` is the only file that carries either (`eas.json` does not).

**5. Store credentials for `--auto-submit`.** Tag pushes add `--auto-submit`, so submitting
needs them. `eas credentials` manages both: an App Store Connect API key for iOS and a Play
service-account JSON for Android.

**6. Sentry source maps (optional, one-time).** `SENTRY_ORG`, `SENTRY_PROJECT`,
`SENTRY_AUTH_TOKEN` as **EAS** secrets — not GitHub secrets — per the workflow header and
`docs/launch/OBSERVABILITY.md`. `eas secret:push` takes them from an env file:

```bash
printf 'SENTRY_ORG=...\nSENTRY_PROJECT=...\nSENTRY_AUTH_TOKEN=...\n' > /tmp/sentry.env
eas secret:push --scope project --env-file /tmp/sentry.env && rm -f /tmp/sentry.env
```

Flags, from eas-cli 27.3.0: `eas secret:push [--scope account|project] [--env-file <value>]
[--force] [--non-interactive]`, default scope `project`, and `--force` means "delete and recreate
existing secrets". There is **no** `--environment` flag — per-environment secret values are a
build-profile concern, not a `secret:push` one.

**7. Turn the lane on.**

```bash
gh variable set EAS_ENABLED --repo paymax2022/spotlight-latest1 --body true
```

**8. First run — OTA only, on `preview`, no store side effects.**

```bash
gh workflow run mobile-eas.yml --repo paymax2022/spotlight-latest1 \
  -f profile=preview -f platform=android -f ota_only=true
gh run list --repo paymax2022/spotlight-latest1 --workflow mobile-eas.yml --limit 3
gh run watch <run-id> --repo paymax2022/spotlight-latest1
```

A green run publishes an update group; `eas update:list --branch preview` should then
name this commit SHA, because the workflow passes `--message ${{ github.sha }}`.
Run it twice in your head before running it once: with `update_groups = 0` everywhere and no
production or iOS build on record, this first update is visible only to a `preview`/`staging` APK
someone installed by hand.

**9. Then a build from CI, still without submitting.** `ota_only=false` takes the other branch of the
workflow — `eas build --platform <platform> --profile <profile> --non-interactive --no-wait`, with no
`--auto-submit` (only a `mobile-v*` tag push adds it):

```bash
gh workflow run mobile-eas.yml --repo paymax2022/spotlight-latest1 --ref main \
  -f profile=preview -f platform=android -f ota_only=false
```

Given that 6 of the 12 historical builds died with `EAS_BUILD_UNKNOWN_GRADLE_ERROR` — the *Run
gradlew* step — treat a red here as that known fault until the EAS build log says otherwise; the
Actions log only links the build, the real output is on `expo.dev`.

**10. The store path, last.** `eas credentials -p android` / `-p ios`, the two decisions below, then
`git tag mobile-v1 && git push origin mobile-v1`. Tagging is the only auto-submit trigger, so it
submits whatever identifier `app.json` carries — see step 4 before you do it.

## The two decisions this page cannot make for you

**`runtimeVersion` is a constant today.** `app.json` sets `runtimeVersion.policy:
"appVersion"` but no `version`, and `@expo/config-plugins` resolves that as
`config.version ?? '1.0.0'` (`node_modules/@expo/config-plugins/build/utils/Updates.js`).
So every build — staging or production, any native change — reports runtime `1.0.0`, and
an update published to the `production` branch is offered to installs whose native binary
predates the JS it assumes. Two ways out: add `"version": "1.0.0"` to `app.json` and bump it
whenever native code changes (this is also what the store-facing version should be, per
Expo's recommended workflow), or move the policy to `"fingerprint"`, which derives the
runtime from the native inputs. Do **not** switch to `"nativeVersion"` while
`cli.appVersionSource` is `"remote"` — Expo documents those two as incompatible ("It's not
supported if you are using Expo Update and runtime policy set to `nativeVersion`… use the
`appVersion` policy instead"), and that is precisely why this file chose `appVersion`.
Either change alters what old installs are served, so it is a release decision, not a fix.

Not hypothetical: `runtime.version = "1.0.0"` on **all 12** builds measured 2026-12-03, spanning
2026-09-08 to 2026-11-03 and the `production`, `preview`, `staging` and `staging-aab` profiles alike.
Installs made eight weeks apart are already indistinguishable to the update server.

**`autoIncrement: false` on `production`, `staging` and `production-apk`.** With
`cli.appVersionSource: "remote"` the build number lives on Expo's servers and EAS raises it
only when the profile sets `autoIncrement: true`; with `false` a rebuilt artifact carries
the same `versionCode`/`buildNumber`, and Expo names a duplicate version number as "one
common cause for app store rejections". Set `autoIncrement: true` on the profiles you submit
from. To seed the remote counter from what is already in the stores, run
`eas build:version:set -p android` (and `-p ios`), which asks for the last released number;
`eas build:version:sync` goes the other way, writing the server value back into native code.

Measured on the server 2026-12-03: `appBuildVersion` climbs 3, 4, 5, 9, 13, 14, 15, 16, 17, 19 under
`com.anonymous.paymaxreactnativeapp`, and a **second** sequence (2, 3) runs under
`com.spotlightng.superapp`. Two counters for one project is exactly what `eas build:version:set` is
for, and it must be settled before a submit — Play rejects a duplicate `versionCode` for the same
application id, and the id itself is the step-4 question.

## Brakes and recovery

- `gh variable delete EAS_ENABLED --repo paymax2022/spotlight-latest1` parks the whole
  lane again; nothing else reads that variable.
- `eas channel:pause production` stops an OTA from reaching devices without a rebuild
  (`eas channel:resume production` puts it back). Publish a corrected update on the
  branch as the actual fix.
- `eas channel:protect production` restricts publishing to Release Managers, Admins and
  Owners — worth it once more than one person can dispatch this workflow.
- Tag pushes are the only auto-submit path. A `workflow_dispatch` with
  `profile=production` and `ota_only=false` builds without submitting, which is the
  safer way to validate step 5.

## Sharp edge worth knowing before you enable it

`.github/workflows/mobile-eas.yml` installs `eas-version: latest`. Every `--help` signature quoted above
came from the CLI on this machine (27.3.0, with 27.11.0 already offered), so on a future runner the
subcommand surface can differ from this page without anything in the repo changing. Pinning it
(`eas-version: 27.3.0`) trades currency for reproducibility — say so deliberately, since a pinned CLI also
pins whatever store-submit bug the lane would otherwise pick up a fix for.

## Still not covered

`EAS_ENABLED` also gates the full-build legs on any tag push, so activating the lane
activates store submission for `mobile-v*`. The RN suites still do not run in CI — this
lane's guard is `scripts/ci/check-rn-env-plane.mjs`, which inspects the profiles and the
exporter, not app code. And as ADR-PR1026 records, a local `.env.production` can still
disagree with `eas.json` on a `build-aab.sh` / `build-apk.sh` run; `check-env-plane.mjs`
is what stops that build.

## How to re-measure this page

Every Expo number above came from five read-only calls made from `mobile-app/reactnative` with
eas-cli 27.3.0 while logged in as `specng`: `eas whoami`, `eas project:info`,
`eas channel:list --json`, `eas branch:list --json`, `eas build:list --limit 50 --json`. None of
them publishes, submits, or writes a secret, so re-running them before acting is free. Two habits
make the difference: write the JSON to a file and print `wc -c` before parsing it (`eas build:list
--limit 100` printed output that would not parse as JSON; `--limit 50` did), and read an empty
result only after you have seen its byte count — a 3-byte `[]` from `--platform ios` is a real
answer ("no iOS build has ever run"), a 0-byte file is a call that never happened.
