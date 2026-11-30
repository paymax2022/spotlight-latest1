# Mobile release via EAS — activation runbook

The lane exists in CI but has never run: `.github/workflows/mobile-eas.yml` opens with
`if: vars.EAS_ENABLED == 'true'`, and as of 2026-11-30 this repository has no
`EAS_ENABLED` variable, no `EXPO_TOKEN` secret, no `mobile-v*` tag, and
`gh run list --workflow mobile-eas.yml` returns an empty list. This page is the shortest
path from that to a first build, plus the two decisions that are not code.

Verified locally on 2026-11-30 against the repo's `eas.json`, `app.json` and
`eas-cli` 27.3.0 (`eas <cmd> --help` output quoted below is that CLI's own text).
Nothing here has been run against the Expo project — there is no `EXPO_TOKEN` in
this repository yet, so every Expo-side statement is "what the config says", not
"what the server says".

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
brake, and 8 is the first run.

**1. Give yourself access to the Expo project.** `extra.eas.projectId` is already set
(`c69cdff3-1818-47f8-9d72-658a2c83832d`), so `eas init` is done — what is unknown is
whether it belongs to an account you can reach:

```bash
eas whoami                                   # expect the account that owns the project
eas project:info                             # slug paymax-react-native-app
eas project:status                           # recent builds, submissions, updates — what exists today
```

If either says you are not logged in, `eas login`. If the project is not under that
account, do not run `eas project:init` to paper over it — it creates or links a project,
and the easy outcome of that is a second one. Set `extra.eas.projectId` to the project you
can actually access, or move that project into the account.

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

**3. Create the update branches and channels, and check the pairing.** `eas.json` names
a `channel` per profile (`development`, `staging`, `preview`, `production`);
`eas update --branch <profile>` needs a branch of that name, and a device only receives
what its channel points at:

```bash
for n in development staging preview production; do eas branch:create "$n"; done
for n in development staging preview production; do eas channel:create "$n"; done
for n in development staging preview production; do eas channel:edit "$n" --branch "$n"; done
for n in development staging preview production; do echo "-- $n"; eas channel:view "$n"; done
```

Each `channel:view` should list its own branch. A channel pointing at nothing means an
update you publish is invisible to the app that declares that channel.

The `--help` signatures behind those lines, from eas-cli 27.3.0:
`eas branch:create [NAME] [--json] [--non-interactive]`,
`eas channel:create [NAME]`, `eas channel:edit [NAME] --branch <value>`.

**4. Decide the iOS bundle identifier — a one-way door.** `app.json` still ships
`com.anonymous.paymaxreactnativeapp`; Android is already real (`com.spotlight.paymax`).
The App Store record is keyed on it, so change it before the first iOS build, in
`app.json` only (`eas.json` does not carry it).

**5. Store credentials for `--auto-submit`.** Tag pushes add `--auto-submit`, so submitting
needs them. `eas credentials` manages both: an App Store Connect API key for iOS and a Play
service-account JSON for Android.

**6. Sentry source maps (optional, one-time).** `SENTRY_ORG`, `SENTRY_PROJECT`,
`SENTRY_AUTH_TOKEN` as EAS secrets, per the workflow header and
`docs/launch/OBSERVABILITY.md`.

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

**`autoIncrement: false` on `production`, `staging` and `production-apk`.** With
`cli.appVersionSource: "remote"` the build number lives on Expo's servers and EAS raises it
only when the profile sets `autoIncrement: true`; with `false` a rebuilt artifact carries
the same `versionCode`/`buildNumber`, and Expo names a duplicate version number as "one
common cause for app store rejections". Set `autoIncrement: true` on the profiles you submit
from. To seed the remote counter from what is already in the stores, run
`eas build:version:set -p android` (and `-p ios`), which asks for the last released number;
`eas build:version:sync` goes the other way, writing the server value back into native code.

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
