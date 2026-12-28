# CI gates — what runs on every PR

> Source of truth: `.github/workflows/`. This doc maps CLAUDE.md's required
> commands to the workflow jobs that enforce them. `ci.yml` is the repo-wide
> always-on gate; the per-module `*-ci.yml` files are scoped fast lanes that
> stay as-is.

## The always-on gate: `ci.yml`

`ci.yml` runs on every push and PR and calls five reusable workflows so jobs are
DRY and individually re-runnable:

| Job | Reusable workflow | Enforces (CLAUDE.md command) |
|---|---|---|
| frontend-web | `_reusable-frontend-web.yml` | `test:regression` (golden-path), `test:money`, `contract:check`, `tsc --noEmit`, `npm run lint` (`eslint app components lib src tests`) |
| frontend-admin | `_reusable-node-typecheck.yml` | `cd frontend-admin && npm run type-check` |
| frontend-admin-tests | `_reusable-node-typecheck.yml` (Node 22) | `cd frontend-admin && npm run test` — the admin vitest suite, with a guard that the suite really collected files |
| backend | `_reusable-go-verify.yml` | `go build ./...` + `go vet ./...` (Go 1.25) |
| openapi | `_reusable-openapi-validate.yml` | YAML validity for every `contracts/*.yaml`; Redocly structural lint for the 7 files the workflow lists (see `contracts/CONTRACTS_STATUS.md`) |
| migration-guard | `_reusable-migration-guard.yml` | additive-only: rejects DROP / RENAME / type-narrowing in changed `supabase/migrations/*.sql` |

A merge to `main` should be blocked unless the jobs above are green. Configure
these as **required status checks** on the protected branch (branch-protection is
a GitHub setting, not committed config — set it in repo settings).

## `frontend-admin (vitest)` — why its own job, and why Node 22

Until this job existed, no workflow under `.github/workflows/` ran
`frontend-admin`'s vitest suite. Two greps prove it on `origin/main`:
`git grep -l vitest origin/main -- .github/workflows/` answers with one file,
`_reusable-frontend-web.yml`, and every `npm run test` hit — `test:regression` /
`test:money` in the web lanes, and `test:modules` / `test:voting` / `test:dues` /
`test:crowdfunding` in `ci.yml` — has a `working-directory` other than
`frontend-admin`. So the console's specs were laptop-only guarantees.
Type-checking cannot see a wrong number reaching the DOM, which is most of what
those specs assert.

It is a separate job from `frontend-admin (type-check)` because the two need
different Node versions, and the type-check lane is a **required** context named in
`.github/required-checks.txt` — raising a required lane's runtime to add an
optional test is the bigger risk. Node 22 is what the suite's own dependencies
demand: `vitest@5.1.2` declares `^22.12.0 || ^24.0.0 || >=26.0.0`, and `jsdom@31`
pulls `undici@8.12.3` (`>=22.19.0`), `whatwg-url@17` and `w3c-xmlserializer@6`.
Measured in CI's own images at the same commit: `node -e 'typeof Map.groupBy'` is
`undefined` on 20.20.2 and `function` on 22.24.0, and vitest 5.1's
`formatErrorAttempts` calls `Map.groupBy` — so on Node 20 a failing admin suite
dies inside the reporter and prints **no `Test Files` summary at all**, which is a
red nobody can attribute.

The job also asserts that the suite *ran*. `vitest run` can exit without collecting
anything, and a green lane that executed zero tests is worse than no lane because it
retires the question. So the real exit code is preserved **and** the `Test Files` summary
line must name at least one collected file — the parenthesised total, so a genuinely red run
(`Test Files  2 failed | 104 passed (106)`) fails on vitest's own code with its reasons
printed, while `Test Files  no tests` and `Test Files  0 passed (0)` trip the guard. The claim was
re-checked by extracting the command from the YAML itself (`yaml.safe_load` of `ci.yml` →
`jobs.frontend-admin-tests.with.typecheck-command`, 430 bytes) and running it over eight fixtures with
nothing but the npm invocation replaced by a fixture copy: green summary exits 0; `no tests`,
`0 passed (0)`, an empty log, an ANSI-coloured summary (the shape a forgotten `NO_COLOR` yields) and a
`sh: vitest: command not found` log each exit 1 carrying the guard's message; partial-red and
all-failed exit 1 on vitest's own code with the guard silent. Then the pattern was mutated in place —
`\(([1-9][0-9]*)\)` → `\(([0-9]+)\)` — and the `0 passed (0)` fixture flipped from exit 1 to exit 0.
That is what shows the leading `[1-9]`, not the line anchors around it, is doing the work.

The same pair of runs is why the lane pins Node 22 rather than only trusting the engines
fields: at this commit the node:20 container's log ends in the `Map.groupBy` `Unhandled Error`
with no summary at all, while the node:22 container of the identical tree reaches the end and
prints both totals (`Test Files  … (106)`, `Tests  … (1095)`). A red you cannot read is not a
gate.

Non-required, like the mobile suite lanes in `ci.yml`. Promoting it means adding its
check-run name — `frontend-admin (vitest) / typecheck`, the `caller / inner-job` form
GitHub records for a reusable-workflow call — to the `@main` section of
`.github/required-checks.txt`, then running `scripts/ci/apply-branch-protection.sh`,
which needs a repo-admin token and is an owner action.

## How this lane gets exercised at all

`ci.yml`'s `pull_request` trigger is filtered to `branches: [main]`. A pull request whose **base is an
integration branch starts zero runs of this workflow**, so a stacked PR carrying a new gate can be
opened, reviewed, and even approved without that gate ever executing once. Measured on #1298: with the
base set to `fix/admin-stale-tests` the only checks on the head commit were the `security` and
`integration-verify` trains; retargeting the base to `main` recorded the issue event
`base_ref_changed` at 08:27:17Z and still created no `ci.yml` run (that trigger answers the events a
new push or a fresh PR produces, not a base edit). The first `frontend-admin (vitest) / typecheck`
report therefore needs a push to a PR based on `main`.

So #1298 targets `main` and carries #1295's commits rather than staying stacked on the branch: the
run it produces is over the same content the lane will gate after #1295 lands. If #1295 merges as a
squash first, re-point this branch at `origin/main` (`git rebase --onto origin/main <old-base>`) so
the diff shrinks back to the two files here.

## The red this lane was about to inherit

The first CI run of this job (`156139458302`, at head `8783ea580`) was honestly green: 106 files /
1095 tests. That tree predated `e85b3b258`, so it did not contain
`src/services/tradingAdminRoutesSync.test.ts`. Rebasing onto current `main` pulls that spec in, and the
same command at the merged tree reported `Test Files 1 failed | 109 passed (110)` /
`Tests 3 failed | 1138 passed (1141)` — three cases in one file, one cause: the spec parses
`func Register(...)` with a regex, and `e85b3b258` both added the spec and gave it a leading
`ctx context.Context`, so the run of `\w+` before `*gin.RouterGroup` swallowed the type tail
(`["Context","member","admin"]`) and threw. The contract test that exists to prevent a vacuous green
was itself red from the day it landed, because no lane ran this package. Fixed by parsing the
parameter list instead of matching it, in #1295.

Two things worth pinning before this gate is trusted. **A green lane result is a statement about a
tree, not about a workflow** — `106/1095` and `110/1141` are both correct readings of the same job on
different bases, and only the second describes what a merge would ship. And the guard is fail-closed in
the field, not only in fixtures: with the package's `node_modules` absent, the lane's own command
produced a 73-byte log (`sh: vitest: command not found`), no `Test Files` line, and exited 1 with the
guard's message instead of reporting green.

## The 5 s ceiling, and why the budget lives in the config

The container investigation above found 79 of 90 local reds reading `Test timed out in 5000ms`, blamed
the 16-fork oversubscription, and left vitest's default budget alone. The same shape then reproduced
without Docker: at `e85b3b258`, a whole-package run on a loaded host (load average 214, the load owned
by `corespotlightd` at 231 % CPU rather than by anything in this repo) reddened **7 of 110 files** with
`Test timed out in 5000ms` — `merchant-onboarding/page`, `AdminDashboard`, `contest-locality`,
`leaderboard-links`, `crypto/deposits`, `trading/fund/fund-wire`, `navigation-funnel` — and those same
seven files reported **7 passed / 44 tests** in isolation minutes later at the same commit, the slowest
single test costing 1892 ms warm. A ceiling 2.6× the warm cost of one render test is a false-red
generator on a shared runner, which is precisely the unreadable red this job exists to avoid.

So `frontend-admin/vitest.config.ts` carries `testTimeout: 20000`, with the measurement in its comment.
The budget belongs to the suite, not to the lane command: keeping `npm run test` byte-identical is what
keeps the eight-fixture proof above valid against the bytes GitHub actually runs. The line is load-bearing
rather than decorative, proven with a throwaway 7 s spec and three states — no `testTimeout` → rc 1,
`Test timed out in 5000ms`; with the line → rc 0, `1 passed (1)`; config restored byte-identically
(sha256 `ca654a0b44b3`) → rc 1 at 5000 ms again. The probe file was deleted and
`git status --porcelain -- vitest.config.ts src` read 0 lines before the commit. With both changes in the
tree, on a host still carrying load 38/176/135, the lane's own extracted command reads
`Test Files 110 passed (110)` / `Tests 1141 passed (1141)` and exits 0 in 60.39 s.

Recorded, deliberately not done here: vitest's own summary says the jsdom environment was created 110
times and cost 450.78 s — 59 % of tracked time — and suggests `pool: 'vmThreads'` or `isolate: false`.
Either changes cross-file state sharing, which is a guarantee this suite currently gets for free, so that
is a separate measured change and not a line to slip into a gate PR.

## Resolved: `test:regression` now exists

`frontend-web/package.json` defines:

```json
"test:regression": "vitest run tests/unit/golden-path"
```

so CLAUDE.md's `npm run test:regression` is a real command (run it from
`frontend-web` — there is no root `package.json`). The reusable workflow's
fallback to invoking `tests/unit/golden-path` directly is retained on purpose, so
the gate still holds on branches predating the script.

## Contract gates: what `contract:check` actually compares

Two gates share the word "contract", and neither one diffs routes against
`contracts/openapi.yaml`:

| Gate | Runs on | Compares |
|---|---|---|
| `npm run contract:check` | every frontend-web PR + `make verify` | (a) every `contracts/*.yaml` parses and carries `openapi` + `paths`; (b) for each entry in the `MODULES` map inside `frontend-web/scripts/contract-check.mjs`: the exported handlers under `app/api/v1/<route>` ↔ the operations in `contracts/<spec>`, in both directions |
| `_reusable-openapi-validate.yml` | `ci.yml` | Redocly structural lint, over its own hard-coded file list |

`MODULES` covers `estate` (`contracts/estate.openapi.yaml`) and `home`
(`contracts/home.openapi.yaml`). Every other namespace under `app/api/v1` is
syntax-gated only — measured 2026-12-18, **59** of them — and the run prints that
count each time, so an undocumented route is visible instead of silently passing.

Adding a namespace takes one `MODULES` entry plus its contract file.
`frontend-web/tests/unit/config/contract-check.spec.ts` asserts the registry
itself: dropping an entry leaves `contract:check` **green** (nothing fails when a
module is unregistered) while the spec goes red, which is the only thing standing
between this gate and quietly becoming estate-only again.

## Build-once / promote (DevOps skill)

Current deploy (`deploy-cpanel.yml`) rebuilds frontend-web on push to `main`.
For true "build once, promote many", a future change should build a single
artifact in `ci.yml`, publish it, and have deploy consume that exact artifact
across staging→prod. Tracked as a follow-up (no staging env exists yet — risk
INF-2). Not done here to avoid changing the live deploy path without a staging
target.

## What CI deliberately does NOT do

- No `supabase db push` to cloud (migrations are applied by a human DBA — see
  `docs/runbooks/go-live.md`).
- No flipping `FEATURE_*` to `true`.
- No production deploy from `ci.yml` (deploy is a separate, `main`-only workflow).
- No secrets consumed by the verification jobs.
