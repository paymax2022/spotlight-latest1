# B3 — CI lane for `frontend-web/tests/integration/**` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make "the nine live Supabase specs ran for real" a CI verdict instead of a laptop habit, by adding `frontend-integration-ci.yml` plus a canary that turns an all-skipped run red.

**Architecture:** One new workflow boots Supabase in the runner with the repo's existing retry shim, applies `supabase/migrations/`, runs `npm run test:integration` under vitest's JSON reporter, and hands the report to `scripts/ci/frontend-integration-canary.py`, which fails the job on the dead-lane signatures a green tick currently hides. The canary is pure and node-free so it can be tested against fixture reports without a database; the workflow is thin so the canary carries the logic.

**Tech Stack:** GitHub Actions (ubuntu-latest, Docker), Supabase CLI, vitest JSON reporter, Python 3 stdlib, bash.

**Spec:** `docs/superpowers/specs/2026-11-29-contest-template-authoring-design.md` — D9 (the lane, and why it is not added to `.github/required-checks.txt`), §6 B3 (the canary gets its own test), §7 (dependencies may only be added in CI), §9 ("B3 done when a PR run executes all nine integration specs against a real Supabase, and a deliberately skipped file turns the lane red").

**Branch:** `feat/contest-integration-ci`, stacked on B2 (`feat/contest-template-overlays` @ `43d6729ec`) so the chain stays linear — #1180 → #1181 → #1189 → #1190 → #1199 → B3. Dependency-wise B3 is independent; stacking buys it a run against B2's overlay schema.

## Global Constraints

- No merge to `main`. No deploy. No environment variable written to any environment.
- No write to the shared local dev database (`localhost:54322`): the local proof in this plan runs the suite **without** `NEXT_PUBLIC_SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`, which makes every spec self-skip — that is the report the canary must reject, so the safest possible run is also the most useful one.
- The lane is **not** added to `.github/required-checks.txt`; widening a required context changes branch protection for every PR in the repo and is an owner action. The PR body states the command instead.
- Migrations are additive-only (the arc's iron rule); this PR adds no migration.
- TDD red-first: each script's red is recorded before the code that clears it.
- New dependencies in CI only, with the reason written down: the Supabase CLI (npm package `supabase`) inside the new job; nothing is added to any app's `package.json`.

## Why the canary is the whole task

Measured on this branch before any code was written, with the env vars removed:

```
env -u NEXT_PUBLIC_SUPABASE_URL -u SUPABASE_SERVICE_ROLE_KEY -u NEXT_PUBLIC_SUPABASE_ANON_KEY \
  npx vitest run --config vitest.integration.config.ts --reporter=json --outputFile=/tmp/b3-skipreport.json
vitest rc=0
```

`rc=0` with **zero tests executed**. The report confirms it: 9 `testResults`, **43** `assertionResults`, every one `status: "skipped"`, `numPassedTests: 0`, and `success: true`. So the exit code of the obvious lane cannot be the gate — a runner that forgets to boot the database, or a rename of `NEXT_PUBLIC_SUPABASE_URL`, would produce a green check that proves nothing. This is the same class of bug `integration-verify.yml:106-113` documents for Go ("a package whose live-DB tests all SKIP still reports `ok`… savings (9 tests) and the admin console (24) sat dead here for months"), and the same cure: name the files, demand the passes.

Two more shape facts the report gave, both of which the canary must respect rather than assume:

- `testResults[].name` is an **absolute** path (`/Users/…/frontend-web/tests/integration/photo-jobs.test.ts`), so a required-file list matches by suffix, not equality.
- A file whose every test is skipped reports `status: "passed"`. The per-file status is therefore not evidence; only `assertionResults[].status` is.
- Partial skips are legitimate: `photo-jobs.test.ts:360,375` are `it.skipIf(!ANON)`, so they skip when no anon key is set. The canary requires **at least one passed** per file and reports skip counts without failing on them; requiring zero skips would red a healthy run.

---

## Task 1: The canary, red first

**Files:**
- Create: `scripts/ci/frontend-integration-canary.py`
- Test: `scripts/ci/test-frontend-integration-canary.sh`

**Interfaces:**
- Consumes: a vitest JSON report (`--report PATH`), a list of required spec files (`--require-file`, repeatable), a floor on collected files (`--min-files`).
- Produces: exit `0` healthy, `1` a spec did not run or a test failed, `2` the probe itself is broken (missing file, empty bytes, unparseable JSON, or a report without the keys it reads). stderr carries `::error::` annotations; stdout carries one `FILE <path> passed=N skipped=M failed=K` line per file.

- [ ] **Step 1: Write the failing self-test.** Fixtures are written by the test itself so it is hermetic; scenario names mirror what each one protects. The optional `CANARY_REAL_REPORT` scenario replays the captured env-less report so the synthetic shapes are anchored to the tool's real output.

- [ ] **Step 2: Run it, record the red.** `bash scripts/ci/test-frontend-integration-canary.sh` must fail with "canary not found" before Step 3 exists.

- [ ] **Step 3: Implement `frontend-integration-canary.py`** per the rules above (suffix match, per-file ≥1 pass, any failure red, broken input loud at rc=2).

- [ ] **Step 4: Run the self-test green, then mutation-prove it.** Two mutants: (a) `passed == 0` → `False` (accepts an all-skipped file) and (b) the rc-2 path → rc-0 (silently passes a broken report). Each must turn the suite red, and the restore must be proven by a hash, not by eye.

- [ ] **Step 5: Prove it against the real captured report** (`/tmp/b3-skipreport.json`): expect `rc=1` naming all nine files as "every test skipped".

- [ ] **Step 6: Commit** both files.

---

## Task 2: The workflow

**Files:**
- Create: `.github/workflows/frontend-integration-ci.yml`

**Interfaces:**
- Consumes: `scripts/ci/with-retry.sh`, `scripts/ci/start-postgres-service.sh` (not used — Supabase manages its own containers; recorded so the next reader knows it was considered), `frontend-web`'s `test:integration`, `supabase/migrations/**`, the canary from Task 1.
- Produces: a check named `frontend-web integration (live Supabase)`; the job writes the vitest JSON report to `/tmp/integration.json` and fails before the canary ever runs if `supabase start` did not come up healthy.

- [ ] **Step 1: Write the workflow** — triggers `pull_request` (any base, so it runs on this stacked chain) + `workflow_dispatch`; `paths-ignore: '**.md', 'docs/**'` because the lane is not a required check, so a path-skipped run cannot hang a merge; `supabase start` wrapped in `with-retry.sh`; health gate before `db push`; both reporters so the log stays readable and the JSON exists; `supabase stop` under `if: always()`.

- [ ] **Step 2: Validate the YAML with the lane's own tool** — find the `workflows (actionlint)` job's command in `ci.yml` and run that exact command against this file.

- [ ] **Step 3: Prove the canary invocation line** by running the same shell pipeline locally against the captured all-skipped report: the step must exit non-zero, which is what the runner will do before it ever reaches a database.

- [ ] **Step 4: Commit.**

---

## Task 3: Wire the self-test into the hygiene job

**Files:**
- Modify: `.github/workflows/ci.yml` (the `hygiene` job, next to the other `scripts/ci/test-*.sh` calls)

**Interfaces:**
- Consumes: `scripts/ci/test-frontend-integration-canary.sh`.
- Produces: the canary is guarded on every PR, so a later edit to either file that breaks the contract is caught without needing a Supabase boot.

- [ ] **Step 1: Add the step**, following the surrounding comment style: why the test runs in `hygiene` rather than in the new lane.

- [ ] **Step 2: Run the edited workflow's hygiene logic locally** where it is cheap (`bash -n` on every script, `python3 -m py_compile`, plus actionlint on `ci.yml`), and record the tails.

- [ ] **Step 3: Commit.**

---

## Task 4: Gates, plan record, push, PR

- [ ] **Step 1: Run the gates this branch can run** — actionlint (the `workflows (actionlint)` lane's own command), the hygiene scripts' self-tests touched, `git diff --check`, and the canary suite.
- [ ] **Step 2: Append an execution record** to this file: what the real report proved, what the first runner trip proved or failed to prove, and the fallback if `supabase start` does not work in a runner.
- [ ] **Step 3: Push, open the PR against `feat/contest-template-overlays`,** hand-dispatch `ci.yml --ref feat/contest-integration-ci` (base is not `main`), report the head sha, run ids, the paginated check census, and what CI does not prove.
- [ ] **Step 4: Do not merge, do not deploy.** Report owner actions, including the branch-protection command that would make the new check required.

---

## Execution record (2026-11-29)

Branch `feat/contest-integration-ci`, base `feat/contest-template-overlays` @ `43d6729ec`.
PR: **#1200** — https://github.com/paymax2022/spotlight-latest1/pull/1200 (planned as
"the B3 PR"; the number was unknown until it was opened, same as B2's #1191 → #1199).

| Commit | What |
|---|---|
| `b0b049eac` | `frontend-integration-canary.py` + its 17-scenario self-test |
| `3f5a79720` | `frontend-integration-ci.yml` + `start-supabase-stack.sh` |
| `88b1091bc` | the canary self-test wired into `ci.yml`'s `hygiene` job |
| `3fb7a9a1e` | `supabase-status-env.py` + its 18-check self-test, after the first runner trip |
| `1fc636e39` | `db push --local --yes` and the qualified history read-back, after the second runner trip |
| `4654cd380` | this execution record — and the push that cancelled trip three, which is what the "Trip three" section is about |
| (lane head) | Node 22 for this job, the real rc stash, the length-only env probe, and the two corrected comments — the fixes trip four produced |

### Task 1 — the canary, red first

The red is the premise, measured before any code: with the Supabase env vars
removed, `npm run test:integration`'s own command (`vitest run --config
vitest.integration.config.ts`, `frontend-web/package.json:19`) exits **0** while
writing a 16,985-byte JSON report holding **9 files / 43 assertions, all
`skipped`**, `numPassedTests: 0`, `success: true`. Every one of the nine reports
file-level `status: "passed"` anyway, which is why the canary counts
`assertionResults` and never reads that field.

Pointed at that same report, the finished canary returns **rc=1 with 9 problems**,
one per file, each `every test skipped — the live database is absent, or the gate
variables changed names`. That is the green-lie turned red, on real output.

Self-test: `17 passed, 0 failed`. Mutation controls (in-place edit, restored by byte
copy, sha256 prefix `fdbf86e95760`, `git status` clean afterwards):

| Mutant | Result |
|---|---|
| `if passed == 0:` → `if False:` | **15 passed, 2 FAILED** — `all-skipped` and `one-dead` read green |
| `matches()` → full-path equality | **12 passed, 5 FAILED** — `green`/`abs`/`win`/`mixed`/`min-files-equal` all say "not collected", proving the suffix match is load-bearing |

### Task 2 — the workflow

`actionlint -no-color -oneline -shellcheck= -pyflakes=` (the `workflows (actionlint)`
lane's own command) rc=0; `bash -n` clean on the new script; `python3 -m py_compile`
clean. The dual-reporter command line was executed locally and produced the
16,985-byte report above, so the `--outputFile.json=` form is the CLI's real spelling
rather than a guess.

### Task 3 — hygiene wiring

One step added, `Test the frontend integration canary`, immediately after
`Test the doctor/vet boundary guard`. Why there and not in the new lane: the new lane
is non-required and Docker-dependent, so it is exactly the lane that can be skipped or
time out unread; the canary's rules need a step that runs on every push.

### Task 4 — the first runner trip, and what it proved

`frontend-integration-ci.yml` fired by itself on the `pull_request` event (it triggers on
any base, so unlike `ci.yml` it needed no hand dispatch). Run **46295588784**, head
`88b1091bc`, job `141448711963`: **failure**, and the answer to spec D9's open question
is split in two:

- **The stack DOES boot in a GitHub runner.** Step 6's log shows every migration
  applying — including `20272400000000_template_text_overlay_rules.sql`, i.e. B2's
  migration ran against a real local Postgres for the first time anywhere — then
  `Starting containers…`, `Waiting for health checks…`, `Started supabase local
  development setup.` The `error from registry: Rate exceeded` lines inside that step
  were survived by attempt 1, so the retry ladder never fired and Docker Hub
  throttling is **not** what killed the run.
- **The script killed it.** `::error::supabase status returned no api_url`, with the
  keys it did see printed beside it: `API_URL`, `DB_URL`, `ANON_KEY`,
  `SERVICE_ROLE_KEY`, … Supabase CLI 2.114.0 emits UPPER_SNAKE. The inline
  `.get("api_url")` returned `""` with rc 0.
- **The canary earned its keep immediately.** Step 10, running under `if: always()`
  after a failed predecessor, exited **2** — `integration canary cannot judge this run:
  /tmp/integration.json: No such file or directory` — instead of certifying an empty
  lane. Steps 7–9 skipped; step 11 printed the stack logs; step 12 tore down.

Fix (`3fb7a9a1e`): `scripts/ci/supabase-status-env.py`, a one-field reader that
normalises key case and refuses (rc 2, nothing on stdout) on absent/empty/whitespace/
newline-bearing values, non-JSON stdout, or a non-object top level. Its self-test is
**18 passed, 0 failed**, and two mutation controls run through its `READER` override
(never the file itself): dropping the lowercasing → **9 / 9 FAILED**, which is the
production bug reproduced; `fail()` exiting 0 instead of 2 → **8 / 10 FAILED**. The
pre-fix script, replayed offline against a stub `supabase` and the captured key
spelling, prints the same error and rc=1; the fixed script exits 0 and writes exactly
four lines to `$GITHUB_ENV`, with the key values in no other stream.

### Task 5 (found by the runner, not the plan) — trip two, `db push` targets a remote

Run `46296674163`, head `3fb7a9a1e`, job `141452118933`: **failure**, but it moved the
answer forward in two places.

- **The status fix worked.** Step 6 `Start the local Supabase stack` went **success**, and
  its log is the strongest evidence in this whole arc: `status keys seen: ['ANON_KEY',
  'API_URL', 'DB_URL', …]`, `auth healthy at http://127.0.0.1:54321 after 1s`, and — inside
  that same step — **763 `Applying migration …` lines running from `20260101000000_enable_extensions.sql`
  to `20272400000000_template_text_overlay_rules.sql`**, then the three seed files, then
  `Started supabase local development setup.` B2's overlay CHECK constraints have now
  executed against a real Postgres somewhere other than one laptop.
- **Step 7 killed the run in 0.9 s** with `Cannot find project ref. Have you run supabase link?`
  Root cause, taken from the pinned CLI rather than assumed:
  `npx -y supabase@2.114.0 db push --help` describes the command as "Push new migrations to
  **the remote** database" and offers `--local  Pushes to the local database.` plus
  `--yes` in its global flags. Bare `db push` therefore tries to reach a linked project, and
  this job deliberately has no access token. My own step comment had it exactly backwards.
- **The canary earned its keep a second time**: step 10 exited **2** — `integration canary
  cannot judge this run: /tmp/integration.json: No such file or directory` — because vitest
  never started. Same behaviour as trip one, which is the point: the verdict comes from the
  report, and no report is loudly not-a-pass.

Fix (`1fc636e39`): `supabase db push --local --yes`, and the read-back now names the table
it reads. That second change is not cosmetic — the previous query was
`from schema_migrations`, and a read-only probe of this repo's dev database shows there is
**no** `public.schema_migrations`: the relations are `auth.schema_migrations`,
`realtime.schema_migrations`, `_realtime.schema_migrations` and
`supabase_migrations.schema_migrations`, and the first three also carry a `version` column,
so an unqualified name is a habit that eventually reads the wrong table. The CLI's own
history is `supabase_migrations.schema_migrations` (columns `version`, `name`, `statements`);
on the laptop stack it holds **759** rows with head `20272100000000`, which independently
confirms that `202722/23/24` are still unapplied locally, as B1/B2 recorded. The step prints
the count beside the head so "the database the specs use holds the branch's schema" is
evidence in the log rather than an assumption.

Also worth recording from that log: `supabase start` prints the stack's publishable/secret
keys and S3 credentials into the Actions log by itself. Those are the CLI's shared local
defaults — the CLI's own banner says "API keys and JWT secrets are shared defaults. Do not
use in production" — and the runner is ephemeral, so nothing real leaks; but the reason
`start-supabase-stack.sh` keeps its two keys in shell variables instead of echoing them is
that the script's own output stays clean.

### Trip three, cancelled by this file

The commit before this one (`1fc636e39`) started lane run **`46297351538`**. This plan
document was then pushed as `4654cd380` on the premise, written into the workflow's own
comment, that `paths-ignore: '**.md', 'docs/**'` makes a docs push cheap on this lane.
**That premise is false, and the run proved it in the act:** `paths-ignore` is evaluated
against the whole PR diff rather than the pushed commit, so the markdown-only commit started
run **`46297471658`**, which entered `concurrency: fe-integration-${{ github.ref }}` with
`cancel-in-progress: true` and killed trip three mid-step-5 (`Install deps`,
`completed cancelled`; steps 6–9 `skipped`; step 10 `failure`, step 12 tore down).

Two corrections, both now in the workflow's comment so the next reader does not repeat it:
the filter only thrifts a PR whose diff is *entirely* documents, and while this PR carries
code, every push — including a sentence in a plan file — restarts a ~10 minute lane. Batch
prose into the commit that needs it. The claim in `4654cd380`'s message ("does not refire or
cancel the in-flight lane run") was wrong as it was written; it is being retracted here
rather than amended away, because the evidence that refutes it is a run id anyone can open.

### Trip four — the migration half is now proven; the suite half met a Node 20 wall

Run `46297471658` on head `4654cd380`, job `141454653250`: **failure**, but steps 6–8 went
green and they settle spec D9's first question outright.

- Step 6 `Start the local Supabase stack` — success.
- Step 7 `Migrations current (db push --local)` — success, i.e. `--local` was the whole
  problem and the CLI considers the local history current.
- Step 8 printed the proof rather than asserting it:

  ```
  history: 763 recorded, head 20272400000000
  applied: 20272400000000
  applied: 20272300000000
  applied: 20272200000000
  applied: 20272100000000
  applied: 20271800000000
  ```

  So B2's `20272400000000_template_text_overlay_rules.sql` — and B1's `20272300000000` and
  P1/P2's `20272100000000`/`20272200000000` — replay in order from empty on a throwaway
  Postgres in a GitHub runner, with `supabase_migrations.schema_migrations` agreeing at 763
  rows. That is the first such proof anywhere outside one laptop, and it is now recorded in
  a log line rather than in prose.
- **Step 9 died on the runtime, not on the database.** vitest 5.1.0 collected all nine files,
  every one of them failed at import, and then the reporter itself threw:

  ```
  ⎯⎯⎯⎯⎯⎯ Failed Suites 9 ⎯⎯⎯⎯⎯⎯⎯
  ⎯⎯⎯⎯⎯⎯ Unhandled Error ⎯⎯⎯⎯⎯⎯⎯
  TypeError: Map.groupBy is not a function or its return value is not iterable
   ❯ formatErrorAttempts node_modules/vitest/dist/chunks/cli-api.COfZo8lK.js:9184:17
   ❯ DefaultReporter.printTaskErrors … :9158:26
   ❯ DefaultReporter.onTestRunEnd … :8397:9
  ```

  `Map.groupBy` is Node 21+; the job pinned `node-version: '20'`. The crash happened while
  formatting the nine collection errors, so **their text was never printed**, and it happened
  inside `onTestRunEnd` before the json reporter wrote its file — which is why step 10 exited
  **2** for the third consecutive trip (`/tmp/integration.json: No such file or directory`).
  Beside each import the log also carried supabase-js's own `⚠️ Node.js 20 and below are
  deprecated` warning, so the dependency these specs sit on wants 22 too.
- **A reading trap worth naming for the next person:** the tally printed
  `(13 tests | 13 skipped)` for `photo-jobs.test.ts` and the same shape for the others. That is
  *not* evidence that `live = Boolean(URL && KEY)` was false — a suite that errors at import
  reports its tests as skipped. Chasing env names from that line would have been a wasted trip;
  the env dump two screens earlier already showed both variables present.

Two more lane bugs found in the same step while reading that log:

1. The step's shell is `bash --noprofile --norc -e -o pipefail` (GitHub's default for
   `shell: bash`), so under `-e` a non-zero vitest aborted before `echo "$?" > /tmp/vitest-rc`
   ran. Step 10's `cat /tmp/vitest-rc 2>/dev/null || echo 1` then silently used its fallback —
   right answer, wrong reason, and the cross-check between vitest and the canary was inert.
2. The `paths-ignore` claim corrected above.

Fixes in the next commit: `node-version: '22'` for this job only (ci.yml:143,162 already raise
22 for the mobile suites on the same logic, and `_reusable-frontend-web.yml:36` stays at 20 —
the required lane is not this lane's problem to move); `set +e` around vitest so the rc is
stashed for real; a `node -e` presence probe that prints each variable's **length or ABSENT**
and never a token; and the pin comment rewritten to the census this branch actually matches.

**Trip five, in flight:** whether the nine specs *pass* against the live stack is still
unobserved — trip four never produced a legible suite error. If they fail on Node 22 the log
will now say why instead of crashing on the way to saying it, and the D9 fallback (a scheduled
lane against the development environment with the same canary) stays the documented alternative.

### Incident, disclosed

The first attempt at that offline replay left `/tmp/b3-stub/supabase` non-executable, so
`PATH` fell through to the real CLI and `supabase start` ran against this laptop's shared
local stack (project `spotlight`). Read-only checks afterwards: `supabase_db_spotlight`
and the auth/kong/rest/storage/realtime/pg-meta/edge-runtime/studio containers are all
still `Up 4 days`, `information_schema.tables` for `public` still counts **1420**, and
`supabase db push` was never invoked — nothing was written to the dev database. Four
optional containers (`imgproxy`, `analytics`, `vector`, `pooler`) were stopped by that
call and are not back up. The harness now refuses to run unless `command -v supabase`
resolves to the stub, and runs from `/tmp` where there is no `supabase/config.toml`.

### What this PR does not prove

- `frontend-web (regression + money + contract + tsc + lint)` and every existing lane are
  untouched by this diff: `git diff --stat origin/feat/contest-template-overlays..HEAD`
  is **7 files, +943**, all of them CI-side — two workflows and five `scripts/ci` files.
- Nothing ships. No merge, no deploy, no environment variable written, no migration
  applied to any environment; `20272400000000` remains unapplied everywhere (that is
  B2's owner action, and the runner trips applied it only to a throwaway runner-local
  database that was destroyed with the job). The laptop's own stack still heads at
  `20272100000000` — measured, not remembered.
- Whether the nine specs pass against a live stack is unobserved until trip three reaches
  steps 9–10. The suite has never been green anywhere except one laptop.
- The lane is not required, so a PR can merge with it red. Promotion is an owner action;
  the command is in the PR body.

### Follow-ups deliberately not taken here

`_reusable-db-apply.yml:150-152` says "Bump all four together" about the 2.114.0 pin; this
PR makes five carry it — the four found by `grep -rn -A2 supabase/setup-cli@v3 .github/workflows`
(`_reusable-db-apply.yml:153`, `maps-ci.yml:66`, `ops-db-push.yml:83`,
`ops-db-push-scoped.yml:73`) plus `frontend-integration-ci.yml:92`. Editing that
comment would cancel the in-flight lane run (`concurrency: fe-integration-${{ github.ref }}`,
`cancel-in-progress: true`), so it waits for the next code-bearing change.
