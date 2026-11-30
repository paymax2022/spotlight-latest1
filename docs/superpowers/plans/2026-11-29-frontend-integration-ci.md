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

- [x] **Step 1: Write the failing self-test.** Fixtures are written by the test itself so it is hermetic; scenario names mirror what each one protects. The optional `CANARY_REAL_REPORT` scenario replays the captured env-less report so the synthetic shapes are anchored to the tool's real output.

- [x] **Step 2: Run it, record the red.** `bash scripts/ci/test-frontend-integration-canary.sh` must fail with "canary not found" before Step 3 exists.

- [x] **Step 3: Implement `frontend-integration-canary.py`** per the rules above (suffix match, per-file ≥1 pass, any failure red, broken input loud at rc=2).

- [x] **Step 4: Run the self-test green, then mutation-prove it.** Two mutants: (a) `passed == 0` → `False` (accepts an all-skipped file) and (b) the rc-2 path → rc-0 (silently passes a broken report). Each must turn the suite red, and the restore must be proven by a hash, not by eye.

- [x] **Step 5: Prove it against the real captured report** (`/tmp/b3-skipreport.json`): expect `rc=1` naming all nine files as "every test skipped".

- [x] **Step 6: Commit** both files.

---

## Task 2: The workflow

**Files:**
- Create: `.github/workflows/frontend-integration-ci.yml`

**Interfaces:**
- Consumes: `scripts/ci/with-retry.sh`, `scripts/ci/start-postgres-service.sh` (not used — Supabase manages its own containers; recorded so the next reader knows it was considered), `frontend-web`'s `test:integration`, `supabase/migrations/**`, the canary from Task 1.
- Produces: a check named `frontend-web integration (live Supabase)`; the job writes the vitest JSON report to `/tmp/integration.json` and fails before the canary ever runs if `supabase start` did not come up healthy.

- [x] **Step 1: Write the workflow** — triggers `pull_request` (any base, so it runs on this stacked chain) + `workflow_dispatch`; `paths-ignore: '**.md', 'docs/**'` because the lane is not a required check, so a path-skipped run cannot hang a merge; `supabase start` wrapped in `with-retry.sh`; health gate before `db push`; both reporters so the log stays readable and the JSON exists; `supabase stop` under `if: always()`.

- [x] **Step 2: Validate the YAML with the lane's own tool** — find the `workflows (actionlint)` job's command in `ci.yml` and run that exact command against this file.

- [x] **Step 3: Prove the canary invocation line** by running the same shell pipeline locally against the captured all-skipped report: the step must exit non-zero, which is what the runner will do before it ever reaches a database.

- [x] **Step 4: Commit.**

---

## Task 3: Wire the self-test into the hygiene job

**Files:**
- Modify: `.github/workflows/ci.yml` (the `hygiene` job, next to the other `scripts/ci/test-*.sh` calls)

**Interfaces:**
- Consumes: `scripts/ci/test-frontend-integration-canary.sh`.
- Produces: the canary is guarded on every PR, so a later edit to either file that breaks the contract is caught without needing a Supabase boot.

- [x] **Step 1: Add the step**, following the surrounding comment style: why the test runs in `hygiene` rather than in the new lane.

- [x] **Step 2: Run the edited workflow's hygiene logic locally** where it is cheap (`bash -n` on every script, `python3 -m py_compile`, plus actionlint on `ci.yml`), and record the tails.

- [x] **Step 3: Commit.**

---

## Task 4: Gates, plan record, push, PR

- [x] **Step 1: Run the gates this branch can run** — actionlint (the `workflows (actionlint)` lane's own command), the hygiene scripts' self-tests touched, `git diff --check`, and the canary suite.
- [x] **Step 2: Append an execution record** to this file: what the real report proved, what the first runner trip proved or failed to prove, and the fallback if `supabase start` does not work in a runner.
- [x] **Step 3: Push, open the PR against `feat/contest-template-overlays`,** hand-dispatch `ci.yml --ref feat/contest-integration-ci` (base is not `main`), report the head sha, run ids, the paginated check census, and what CI does not prove.
- [x] **Step 4: Do not merge, do not deploy.** Report owner actions, including the branch-protection command that would make the new check required.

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
| `793401a00` | Node 22 for this job, the real rc stash, the length-only env probe, and the two corrected comments — the fixes trip four produced |
| `a0a681260` | `supabase-privilege-parity.sh` + its 14-check self-test, the new workflow step, the `ci.yml` wiring, and the trip-five record below — the fixes trip five produced, **whose diagnosis trip six refuted** |
| `b323be484` (trip seven) | the parity step deleted and replaced by `supabase-data-api-exposure.sh` (20-check self-test), `SUPABASE_API_AUTO_EXPOSE_NEW_TABLES: 'true'` on the boot step, the academy spec self-seeding its batch, the trip-six record below — and, pushed as its own docs follow-up, the trip-seven verdict that made the lane green |
| `a8d048a16` | the trip-seven record, the measured 220 s that refuted this file's own "~10 minute lane" claim, the `strict: false` protection reading, and the landing-conflict census |
| `a498fc1fb` | the promotion recipe proven by experiment (three coordinated edits: rc 1 → rc 1 → rc 0), the `46430367862` job census (30 jobs, all `success`), the 27-open-PRs-to-`main` count, and the `paths-ignore` mechanism that explains why a markdown push reruns the lane |
| `c7567aad7` | lane sample three (`46433663487`, 238 s) and the ~38-minute `integration-verify` cost that makes push-batching mandatory on this chain |
| `a87d318a0` | lane sample four (`46438263588`, 189 s, which widens the spread to 49 s), the first verify run to finish green on a head this PR carries (`46438263545`, 42 min 16 s), and the promotion recipe's fourth edit — `paths-ignore` on a required lane, a rule `ci.yml` and `integration-verify.yml` both already state in their own trigger comments |
| this commit | lane sample five (`46453261371`, 212 s, on the head this PR now carries), and the corrected cancellation lag — sixteen seconds between `a8d048a16`'s push and the verify run it discarded, not the eleven first written here |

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
code, every push — including a sentence in a plan file — restarts the lane (3½ minutes as measured in
trip seven, and it cancels whatever is mid-flight). Batch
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
  P1/P2's `20272100000001`/`20272200000000` — replay in order from empty on a throwaway
  Postgres in a GitHub runner, with `supabase_migrations.schema_migrations` agreeing at 763
  rows. That is the first such proof anywhere outside one laptop, and it is now recorded in
  a log line rather than in prose. The paste above is verbatim and keeps `20272100000000`, the version P1 held when that run happened; P1 is `20272100000001_contest_photo_assets_and_jobs.sql` now, and P1's plan, Task 10 Step 3, holds both renumber transcripts.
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

**Trip five — run `46298324125`, head `793401a00`, `failure`, and the first legible verdict.**
Every lane bug trips one–four carried is now gone, and the log proves it rather than the diff
promising it:

```
NEXT_PUBLIC_SUPABASE_URL: 22 chars
NEXT_PUBLIC_SUPABASE_ANON_KEY: 153 chars
SUPABASE_SERVICE_ROLE_KEY: 164 chars
SUPABASE_DB_URL: 55 chars
 Test Files  9 failed (9)
      Tests  2 failed | 41 skipped (43)
vitest exited 1; report is 17069 bytes
canary: numTotal : 43 (passed 0, failed 2, pending 41) success=False
canary: required : 9 spec file(s), min collected 9, report holds 9
```

Node 22 fixed the reporter — the json file exists, so the canary exited **1** ("the specs did
not pass") instead of the **2** ("the probe is broken") that trips one, two and four printed.
The rc stash worked (`vitest exited 1` is the script's own line, not the canary's fallback).
The env probe shows all four variables present, so `live = Boolean(URL && KEY)` was true and
the specs reached the database. The nine files each got a verdict: eight appear as
`Failed Suites 8`, and `profile/partial-update.test.ts` ran its two tests and both failed.

What they failed on was not the application. Twenty-two lines of one class:

```
AssertionError: permission denied for table registrations: expected { code: '42501', … } to be null
  hint: 'Grant the required privileges to the current role with:
         GRANT SELECT, INSERT ON public.registrations TO service_role;'
```

across six tables — `registrations` (6), `user_profiles` (8), `contests` (3),
`connect_contests` (2), `finance_referral_codes` (2), `academy_applications` (1). Zero
assertions about contest templates, photo jobs or referral outbox ran. This is a distinct false
green from the one the canary guards: not "nothing ran", but "the lane tested its own grants
and reported them as the app".

Four hypotheses were killed before the mechanism was accepted:

1. **The env vars** — the length probe above, and `NEXT_PUBLIC_SUPABASE_URL: 22 chars` is
   `http://127.0.0.1:54321` exactly.
2. **App code** — this PR's diff against its base is CI files only (see "What this PR does not
   prove"), and the same nine specs pass on a laptop.
3. **A migration that revokes** — none of the 763 files executes `ALTER DEFAULT PRIVILEGES`;
   two only *discuss* it in comments (`20272100000001_contest_photo_assets_and_jobs.sql:360`,
   `20272300000000_contest_template_studio.sql:306`), and both of those comments are the repo
   telling itself the defaults exist.
4. **A skipped migration** — the read-back printed `history: 763 recorded, head
   20272400000000`, and the suite ran after it.

### Task 6 (found by the runner, not the plan) — privilege parity

> **This section's diagnosis was wrong, and trip six proved it.** It is kept verbatim because the
> measurements in it are real and because the way it went wrong is the reason the replacement step
> measures privilege *bits* instead of reading ACL text. The corrected mechanism is in the trip-six
> section below; the script this section justifies, `supabase-privilege-parity.sh`, is deleted in
> trip seven.

The mechanism is per-database, and it was measured rather than inferred. Two databases, one
container, read-only:

```
postgres db pg_default_acl rows     = 27
parity_scratch4 pg_default_acl rows = 0
```

`pg_default_acl` is **not** a cluster-wide catalog. The Supabase image's bootstrap
(`/docker-entrypoint-initdb.d/init-scripts/0000000000-initial-schema.sql`) runs

```
alter default privileges in schema public grant all on tables
    to postgres, anon, authenticated, service_role;
```

inside the database it boots, and those 27 rows are exactly that — nine role/namespace
combinations × three object types (`postgres`/public, `postgres`/storage, and
`supabase_admin` over extensions, graphql, graphql_public, public, realtime,
supabase_functions, plus `supabase_auth_admin`/auth). A database created afterwards inherits
nothing, so every table a migration makes lands with a NULL `relacl`: owner-only, which is
Postgres's spelling of "deny `service_role`". The laptop's own `postgres` database has **0**
owner-only public objects and its six named tables read

```
registrations  postgres=arwdDxtm/postgres;anon=arwdDxtm/postgres;authenticated=…;service_role=…
```

which is why the identical nine specs are green there. The runner's stack (image
`supabase/postgres:17.6.1.158`, pulled by CLI 2.114.0) reached the opposite state; the laptop's
is `public.ecr.aws/supabase/postgres:17.6.1.084` per `supabase/config.toml`. Whatever the image
difference is, a lane whose suites die on 42501 needs the contract restored, so
`scripts/ci/supabase-privilege-parity.sh` restores it and prints what it found.

Why the repair is scoped to **NULL-ACL objects only**: a non-null `relacl` means a migration
wrote it, and in this repository a REVOKE is exactly what writes one — 78 `revoke … from
public` statements across 26 migration files (58 files hold at least one REVOKE, 166 in all;
counted with comments stripped and statements bounded by `;`, because a single-line grep returns
1 and the statements wrap). Re-granting over those would undo a deliberate security decision, so
the script lists them under `left alone (explicit ACL without service_role):` instead of fixing
them. `--check-only` applies nothing, which the first draft of the file got backwards.

Executed against scratch databases on the local stack, then dropped (`remaining parity_scratch
dbs = 0`, `ci_other role present = 0`, the dev stack's 1411 public relations untouched):

```
check-only: public objects with no ACL recorded at all (owner-only) = 3     → rc 1, names 42501
connected as postgres database parity_scratch4
default-privilege rows in THIS database: 0 (relations in public: 0)
owner census: postgres kind=S count=1 owner_only=1
owner census: postgres kind=r count=2 owner_only=1
before: function total=1 explicit_acl=0 no_service_role=1
before: relation total=2 explicit_acl=1 no_service_role=2
before: sequence total=1 explicit_acl=0 no_service_role=1
NOTICE:  parity: repaired tables=1 sequences=1 functions=1 skipped_not_owned=0
after: function total=1 explicit_acl=1 no_service_role=0
after: relation total=2 explicit_acl=2 no_service_role=1
after: sequence total=1 explicit_acl=1 no_service_role=0
left alone (explicit ACL without service_role): relation t_revoked
after repair: public objects with no ACL recorded at all (owner-only) = 0   → rc 0
-- second run: repaired tables=0 sequences=0 functions=0  (idempotent), check-only = 0, rc 0
```

`t_revoked` is the point of the whole design: it survived the repair with its revocation
intact, and the step said so out loud.

`scripts/ci/test-supabase-privilege-parity.sh` (14 checks, stub psql, no database) is wired
into `ci.yml`'s `hygiene` job beside the canary's and the status reader's. Three mutations ran
against the committed script and it restored byte-identically at sha256 `8fe4d2d75d67…`:
`--check-only` falling through to the repair → 12 passed / **2 FAILED**; `, public` appended to
a table grantee list → 13 / **1 FAILED**; a function granted `to public` → 13 / **1 FAILED**.
One of those was itself a lesson: the first draft of the grantee assertion grepped for the
phrase `to public`, and the `, public` mutation passed it with 14 green. The check now parses
the grantee list and asserts it saw three grants, so neither a text-match miss nor an
over-stripped scan can go vacuously true.

**Trip six, run `46321605492` on head `a0a681260`: refuted, and it said so.** The other three
lanes went green (`CI — CLAUDE.md gates` 46321788677, integration-verify 46321605519, security
46321605490), the parity step printed its repair summary — and all nine specs still died on
`permission denied for table registrations`, code 42501. Two facts from that log kill the Task 6
story: the step's own census reported `no_service_role=0`, and the tables were not owner-only. A
non-null `relacl` means something wrote it, and the runner's stack had written this:

```
{postgres=arwdDxtm/postgres, anon=Dxtm/postgres, authenticated=Dxtm/postgres,
 service_role=Dxtm/postgres}
```

The grantee names are all present, so a predicate matching on the name
(`array_to_string(relacl,' ') not like '%service_role=%'`) is satisfied by a table the API cannot
write to: what disappeared is the `a/r/w/d` bit group — SELECT, INSERT, UPDATE, DELETE — while
`Dxtm` (TRUNCATE, REFERENCES, TRIGGER, MAINTAIN) stayed. That is a confident wrong verdict, which
is the same failure family the canary exists to refuse, just pointed at the guard instead of the
tests. The NULL-ACL loop the repair keyed on had nothing to repair.

**The real mechanism, reproduced rather than inferred.** Supabase stopped auto-exposing new tables
to the Data API: announced 2026-04-28, default for new projects 2026-05-30, enforced on every
existing project 2026-10-30 ([org discussion #45329](https://github.com/orgs/supabase/discussions/45329)).
CLI 2.114.0 implements it locally. In the binary (`@supabase/cli-darwin-x64/bin/supabase`) the boot
sequence is gated on `api.auto_expose_new_tables` and otherwise runs an embedded
`revoke-api-privileges.sql`, quoted verbatim from the variable `bmL`:

```
alter default privileges for role postgres in schema public
  revoke select, insert, update, delete on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke usage, select on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated, service_role;
```

with caller `if ($.isSome(I) && I.value) return; yield* L8H(…, "revoke-api-privileges.sql", bmL)` —
unset means the revoke **runs**. `supabase/config.toml` declares no such key, so the runner revoked
role `postgres`'s defaults in schema `public` *before* `db push` created its 1,410 tables, and every
table inherited the revocation. The `Grant the required privileges … TO service_role;` hint is the
patched image's own (`supabase/postgres:17.6.1.158`), not PostgREST's and not ours — and it is a
heuristic: inside the container an INSERT that lacked only INSERT was answered with `HINT: … GRANT
SELECT ON public.hint_probe_h TO service_role;`. A second reason to measure bits, not read hints.

**Proof, on a throwaway replica built to match the job.** Project `repro158` in `/tmp/sb-repro`: CLI
2.114.0, image `public.ecr.aws/supabase/postgres:17.6.1.158`, PostgREST 16.1, this repository's 763
migrations, `[analytics]` disabled because logflare would not go healthy.

| boot posture | the new guard prints | `npm run test:integration` |
|---|---|---|
| default (knob unset) | `defaults: tables expose 0 of 12`, `verdict: not exposed`, rc **1**, and `POST /rest/v1/registrations` answers 403 `{"code":"42501"}` | 9 files dead on 42501 |
| `SUPABASE_API_AUTO_EXPOSE_NEW_TABLES=true` | `defaults: tables expose 12 of 12`, `tables: total=1410 missing-service-insert=0 missing-service-select=0 missing-anon-select=284`, `sequences: total=13 missing-service-usage=0`, `functions: total=1157 missing-service-exec=1`, `verdict: exposed`, rc **0** | **9 files / 43 tests / 0 skipped in 21.29s, zero occurrences of 42501** |

The two surviving gaps are the proof the knob is safe: the one function without EXECUTE is
`reject_contest_photo_asset_mutation` (`20272100000001_contest_photo_assets_and_jobs.sql:375` revokes
it from `public, anon, authenticated, service_role`), and the 284 anon-restricted tables are the
deliberate lockdowns — 31 `REVOKE … ON TABLE … FROM …;` statements in 7 migrations plus 5
`rls_backend_only_lockdown`-family migrations that revoke inside a `DO $…$` loop. Migrations apply
after boot, so a migration's own REVOKE always outranks the restored default. The reverse direction
was also verified live: `alter default privileges … revoke select, insert, update, delete on tables
from anon, authenticated, service_role;` plus one new table produced exactly the runner's
`Dxtm` residual and moved the guard to rc **1** with `missing-service-insert=1`; restoring the
default returned it to rc **0**.

**Why the replacement measures instead of repairing.** A blanket grant over every table would undo
the lockdowns above and turn refusal-asserting specs into false greens.
`frontend-web/tests/integration/photo-jobs.test.ts` asserts both directions on the same objects:
`:371` requires anon's four RPC calls to fail with `42501|permission denied`, while `:375-386`
requires anon's SELECT on `contest_photo_assets` and `contest_photo_jobs` to return an empty set
with `error === null` — and an RLS deny-by-omission looks identical to a missing privilege unless
the error is asserted. A repair cannot see that difference. So `supabase-data-api-exposure.sh`
issues one statement, writes nothing, and refuses with the remedy in its message. Its 20-check
stub-psql suite is wired into `ci.yml`'s hygiene job: run against the predecessor recovered with
`git show HEAD:scripts/ci/supabase-privilege-parity.sh` it scores **5 passed / 15 failed** (only the
four refusals were shared — which is exactly why the old suite could not have caught this), and three
mutants, each built as a copy in `/tmp` and selected with `SCRIPT=` so the shipped file was never
modified, are each caught by exactly one assertion at **19 passed / 1 failed**: an injected
`grant all on table …` line, a re-added `not like '%service_role=%'`, and a decision made on
`$word` instead of the two numbers.

**Trip six also found a real spec bug.** `academy/acting-level-assessment.test.ts` hardcoded
`BATCH_ID = '90008aaa-…'`, a row that exists only in the laptop's development database, so a fresh
`db push` stack answered the application insert with `academy_applications_batch_id_fkey` and the
file's four specs skipped — zero assertions, which the canary refuses by design. The spec now inserts
its own batch (no programme attached, `training_fee_ngn: 0`, the two properties the enrolment logic
depends on) and deletes it in `afterAll`. Verified on the replica: 4 tests pass in 4.7s inside the
full-suite run. Its header and the two sibling headers that claimed the suite is "local only" now
name the lane.

**Trip seven, run `46428616901` on head `b323be484`: green — the lane's first, and the hosted runner
does honour the env knob.** Job `frontend-web integration (live Supabase)` (id `141882041061`) ran
13:27:42Z → 13:31:22Z: thirteen steps `success`, step 12 `Stack logs (failure only)` `skipped`,
which is the designed shape of a passing run.

- Step 6 echoes its own env, and the line is there: `SUPABASE_API_AUTO_EXPOSE_NEW_TABLES: true`.
  Inside that same step the CLI applied **763** migrations, from
  `Applying migration 20260101000000_enable_extensions.sql` to
  `20272400000000_template_text_overlay_rules.sql`.
- Step 7 (`supabase db push --local --yes`) therefore had nothing left to do — `Local database is up
  to date.` That is the mechanism confirmed on the runner, not inferred: boot creates the schema, so
  boot is also the only place the revoke-vs-expose decision can be made.
- Step 8 read the history back from the qualified table: `history: 763 recorded, head
  20272400000000`, then the five newest versions — `20272400000000`, `20272300000000`,
  `20272200000000`, `20272100000000`, `20271800000000`.
- Step 9, the guard, printed the same bit-level census the laptop replica printed with the knob on,
  on a different machine: `defaults: tables expose 12 of 12 Data API privileges`,
  `tables: total=1410 missing-service-insert=0 missing-service-select=0 missing-anon-select=284`,
  `sequences: total=13 missing-service-usage=0`, `functions: total=1157 missing-service-exec=1`,
  four `probe:` rows (contest_photo_assets, contest_photo_jobs, registrations, user_profiles) all
  `true`, `verdict: exposed (defaults=12 of 12, tables-missing-service-insert=0)`, and
  `data-api exposure: OK — anon, authenticated and service_role reach every migrated table`.
- Step 10: `Test Files 9 passed (9)`, `Tests 43 passed (43)`, `Duration 10.56s`, and the step's own
  cross-check line `vitest exited 0; report is 18052 bytes`.
- Step 11, the canary: `numTotal : 43 (passed 43, failed 0, pending 0) success=True`,
  `required : 9 spec file(s), min collected 9, report holds 9`, nine `FILE … passed=N skipped=0
  failed=0` lines — 4, 5, 5, 13, 2, 2, 3, 3, 6 = 43 — then `integration canary passed`. The nine
  per-file counts are the same distribution the local run produced; only the machine differs.
- Summed over all eighteen entries of the run's log archive: **0** occurrences of `42501` or
  `permission denied`. Six trips of that string and it is absent from the runner's log.

**Cost, which is the number the required-check decision actually needs.** 220 s end to end: checkout
7 s, CLI install 4 s, `npm ci` 57 s, stack boot 119 s (image pulls included), `db push` 1 s, guard 0 s,
vitest 12 s, canary 0 s, teardown 12 s. Trips five and six each measured 213 s (same boot, then the
42501 wall). So the lane is a **3½-minute** check, not the "~10 minute" this file and the workflow's
own comment asserted while every trip was red — both claims are corrected here against those three
measurements. Spec §5 / decision D9 justified keeping the lane non-required partly on cold-start
length; that part of the argument is now false, and what remains is only hosted-egress contention —
worth re-deciding rather than inheriting.

**What trip seven reveals about the other gates.** `CI — CLAUDE.md gates` did not run on this PR at
all. Read the triggers with `yaml.safe_load`: `ci.yml` has `on.pull_request.branches: ['main']`, and
this PR's base is `feat/contest-template-overlays`. Only `security.yml` and `integration-verify.yml`
(broad `pull_request` triggers) fired, plus this lane. The consequence is structural, not accidental:
in a stack this deep — #1200 → overlays → #1199 → canvas → #1190 → studio → #1189 → blend → #1181 —
no PR above the bottom has base `main`, so the fourteen required contexts are never evaluated for any
of them, and feature branches carry no protection here to evaluate them either. The gate arrives in
one place: the bottom PR into `main`, whose diff carries the whole chain. So the honest CI statement
for this PR is: the lane is green on the final head, and the fourteen contexts exist only as manual
`workflow_dispatch` runs — `46321788677` (`success`) on the predecessor head `a0a681260`,
`46430367862` on `a8d048a16`, and `46434855850` on this head `a498fc1fb`. Both of the last two close at
**30 jobs, all `success`**, including `hygiene (client secrets + live-DB test gate + migration
versions)`, `openapi (validate all contracts) / validate`, `migrations (additive-only guard) / guard`,
`live-DB suites (Postgres + migrations)` (925 s) and `frontend-web (regression + money + contract + tsc
+ lint)`. A dispatch is still not a PR vote — it runs the same jobs but reports under a different event,
so `required` checks stay unmet for merging until the chain's bottom PR into `main` is what carries
them. `gh workflow run ci.yml --ref <branch>` is how the dispatch is made — `--ref` takes a branch or
tag name only, so a raw commit SHA is refused with `HTTP 422: No ref found for: <sha>` — and
re-dispatching on the landing head is the pre-merge step.

**The repeats, which are the samples the plan asked for.** The docs-only push `a8d048a16` retriggered the
lane (run `46430345356`, `event: pull_request`): `success` in **227 s**, with `Live integration suite`
and `Canary` both `success`; `a498fc1fb`'s push did it again — `46433663487`, **238 s** — and
`c7567aad7`'s a fourth time — `46438263588`, **189 s** — and this head's a fifth, `46453261371`, **212 s**
(job windows 13:27:42→13:31:22, 13:37:57→13:41:44, 13:57:17→14:01:15, 14:22:42→14:25:51,
15:41:44→15:45:16Z). Five cold starts, **220 / 227 / 238 / 189 / 212 s**, forty-nine seconds of spread around
a mean of about 217 s, no retries — so cold-start length is no longer
an argument, and five runs are still not a reliability record either, so D9's nightly fallback stays open
until there are enough samples to price the flake rate. Worth
recording why a markdown commit fired a lane whose trigger says `paths-ignore: ['**.md', 'docs/**']`:
on `pull_request` that filter is evaluated against the **whole PR diff**, not the pushed commit, so any
branch that contains workflow or test files re-runs every lane on every push. That is the same mechanism
that would leave a *docs-only PR* hanging at "Expected — waiting for status" if the lane were ever made
required — one filter, two opposite consequences.

Two other numbers from the same re-read, because the owner action in the PR body depends on them:
`gh api …/branches/main/protection` returns **14** contexts with **`strict: false`**, and
`scripts/ci/apply-branch-protection.sh:24-26,59` sets that `false` deliberately — so promoting this
lane means appending to `.github/required-checks.txt` and running that script, never hand-PUT-ing an
object that could silently flip `strict`. Rehearsed on a copy with the parser's own `--file` override
(`required-checks.py:105`): `--branch main` resolves **14** contexts today and **15** with the appended
line, and the repo's declaration file was left untouched. `gh pr list --state open` counts **37** open
PRs, **27** of them targeting `main` — the census the promotion write has to survive.

**And what promotion really takes: four coordinated edits, not one — three visible to the validator.**
That is not a guess — it was run, on copies, with the hygiene test as the instrument. Appending the context to
`.github/required-checks.txt` alone makes `python3 scripts/ci/test-changed-modules.py` return
**rc=1**:

```
- required check 'frontend-web integration (live Supabase)' has no job reporting 'frontend-web integration (live Supabase)' in ci.yml or ci-optimized.yml — renaming a required job blocks every PR
```

because `GATED_WORKFLOWS` at `test-changed-modules.py:125` is still `("ci.yml", "ci-optimized.yml")`.
Adding `frontend-integration-ci.yml` to that tuple is not sufficient either — **rc=1** again, with two
new lines:

```
- frontend-integration-ci.yml: cannot read its pull_request branch list
- frontend-integration-ci.yml is required on 'main' but its workflow only starts PRs on []
```

`pull_request_branches()` (lines 168–180) matches an inline `branches: [...]` flow list and otherwise
returns `None` — its own comment says "block-style or absent list: not something to guess at" — so a
`pull_request:` key carrying only `paths-ignore:` reads as "starts PRs on nothing". With all three in
place (declaration appended, the lane added to `GATED_WORKFLOWS`, and `branches: ['*']` written
inline under `pull_request:`) the same command returns **rc=0**, `ok — 15 module filter sets, all
assertions passed`, zero failure lines. `'*'` is the literal the validator treats as the wildcard, and
GitHub reads it the same as today's absent filter, so that edit buys readability without changing when
the lane runs — which matters here, because `branches: ['main']` would stop the lane firing on this
stacked chain entirely. All three files were then restored and hash-proven
(`173f1da3bb953b2d`, `ecdbf8fc5f4e6a30`, `8228c41c9961c580`), leaving `git status --porcelain` with
nothing but this plan file.

**The fourth edit no script checks.** The validator's own failure text names the hazard it can see — a
required context whose workflow does not start PRs on the gated branch "would wait forever on
'Expected — waiting for status'" (`test-changed-modules.py:222-227`) — but the lane can hang a merge for
the sibling reason, which line 221 cannot read: its `pull_request:` trigger carries
`paths-ignore: ['**.md', 'docs/**']`, and a **path-skipped** required check never reports either. The
repository has already written this rule down twice — `integration-verify.yml`'s trigger comment: "if this
is ever made a REQUIRED check, drop the pull_request paths-ignore (a path-skipped required check reports as
perpetually pending)", and `ci.yml`'s: "`pull_request` deliberately has NO paths-ignore … GitHub reports a
path-SKIPPED required check as perpetually 'Expected — waiting for status', not as passed". So promotion is
**four** edits: the three above, plus dropping that filter from this workflow's `pull_request:` block.
The same reading settles the branch-list choice: line 221 accepts `['main']` exactly as it accepts
`['*']`, and `['main']` is the house style — `ci.yml` filters `pull_request: branches: [main]`, which is
also why none of the 14 required contexts have ever reported for this PR's head and why the dispatches
above are the substitute evidence. The tradeoff is coverage, not correctness: `['main']` stops the lane
voting on stacked PRs whose base is not `main`, `'*'` keeps them.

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

- "`frontend-web` and every existing lane are untouched by this diff" is the softer version of a
  harder fact recorded above: those lanes **never ran on this PR**, because `ci.yml` filters
  `pull_request` to base `main` and this base is `feat/contest-template-overlays`. Read as diff, not
  as verdict: `git diff --stat origin/feat/contest-template-overlays..HEAD`
  is **13 files, +2,496/−9** (re-measured at this head; `+2,182` was the count before the execution-record
  commits) — two workflows, this plan file, seven `scripts/ci` files, and
  three files under `frontend-web/tests/integration/`. No `frontend-web/src` path, no
  `backend/` path, no migration. The three test files carry comment corrections, except
  `academy/acting-level-assessment.test.ts`, whose 37-line diff replaces a hardcoded
  laptop-only `BATCH_ID` with a batch the spec seeds and cleans up (trip six proved the
  literal cannot resolve on a fresh stack).
- Nothing ships. No merge, no deploy, no environment variable written, no migration
  applied to any environment; `20272400000000` remains unapplied everywhere (that is
  B2's owner action, and the runner trips applied it only to a throwaway runner-local
  database that was destroyed with the job). The laptop's own stack still heads at
  `20272100000000` with 759 rows recorded — re-read from
  `supabase_migrations.schema_migrations`, not remembered. The `SUPABASE_API_AUTO_EXPOSE_NEW_TABLES`
  knob is set **only** in this workflow's boot step; no hosted environment receives it here.
- Whether the nine specs pass **in a runner** is no longer unobserved: trip seven, run
  `46428616901`, is `9 files / 43 tests / 0 skipped in 10.56s` with zero `42501`s in the whole job
  log. Locally the same tree produced **9 files / 43 tests / 0 skipped in 21.29s** against a replica
  of this job's stack (project `repro158`, CLI 2.114.0, image `supabase/postgres:17.6.1.158`,
  PostgREST 16.1, the 763 migrations, the knob on), and the same tree with the knob off reproduces the
  runner's old 42501 wall. What remains unobserved is **repeatability**: one green cold start is not a
  reliability record, which is why the nightly fallback (spec D9) is still an open owner action.
- The exposure guard's SQL was executed against a real Postgres, not only the stubs: ON posture
  rc 0 with `defaults: tables expose 12 of 12` and `total=1410 missing-service-insert=0`; a live
  `alter default privileges … revoke select, insert, update, delete on tables …` plus one new table
  → rc 1, `0 of 12`, `total=1411 missing-service-insert=1`, both remedy lines; restored → rc 0.
- The lane is not required, so a PR can merge with it red. Promotion is an owner action;
  the command is in the PR body.
- **`integration-verify` costs 38–42 minutes, and any push inside that window cancels it.** Its
  concurrency group is ref-scoped — `integ-${{ github.ref }}` with `cancel-in-progress: true`. Of the 10
  runs recorded against `feat/contest-integration-ci`, **7 ended `cancelled`** and 3 completed green:
  `46298324169` (18:59:44→19:38:05Z), `46321605519` (23:07:56→23:45:46Z) and `46438263545`
  (14:22:56→15:05:12Z, **42 min 16 s**). It is
  this branch's own pushes doing the cancelling, in a one-to-one chain: the push of `a8d048a16` at
  13:37:54Z cancelled `46428616959` sixteen seconds later (13:38:10Z), `a498fc1fb` at 13:57:14Z cancelled
  `46430345240` at 13:57:32Z, and `c7567aad7` at 14:22:39Z cancelled `46433663482` at 14:22:53Z — that last
  one still in step 11 of 20 (`go test ./... -race`) after nearly an hour, with no `timeout-minutes` on the
  job to bound it; this lane declares 45, at `frontend-integration-ci.yml:80`. The operational rule this
  chain has to follow, for every lane and not just this one: batch the pushes. What leaving a window to
  close buys is visible in the third completion: `46438263545` is the first verify to reach a green finish
  on a head this PR carries, so the tree that has the green lane (`46438263588`) and 13 green check-runs is
  the same tree that passed the Postgres-backed `go test -race`, the full tsc sweep and the build-once
  image end to end. This record stops at five samples for the same reason it was written in two commits and
  not five: `a87d318a0`'s push started `46453261438`, another 42-minute window for a markdown-only delta, so
  the numbers after it go in the PR body and the trip comment, which move no head.

### The finding that outruns this PR

The platform stopped auto-exposing new tables on 2026-10-30, and the knob above fixes the **local**
stack only: there is no env var on the hosted plane. So any table this repository creates in dev,
staging or production after that date is unreachable through that environment's Data API unless a
migration granted it explicitly. Supabase-js surfaces are the ones that break — the BFF's
`createClient`, storage RLS reads, the academy flows; the Go suites are unaffected because they
connect as `postgres` through the pooler.

Two measurements bound the risk. The laptop's own stack (`localhost:54322`, read-only, booted before
the cutover) is healthy in exactly the shape the knob restores:

```
total=1411  missing-service-insert=0  missing-anon-select=284
```

and the repository already carries the durable pattern — 31 `GRANT … ON TABLE … TO service_role;`
statements, in the same 7 migrations that hold the 31 `REVOKE … ON TABLE … FROM …;` statements
(`20271073000000_pin_tables_postgrest_lockdown.sql:49-52` is the clearest example: revoke from
`PUBLIC, anon, authenticated`, then hand `ALL` to `service_role`). Post-cutover tables should follow
that pairing rather than rely on a default.

This is an owner action on three environments, and it is read-only to check first — run it per
environment through the scoped ops workflow, never against the shared dev database from a laptop:

```
psql "$SUPABASE_DB_URL" -t -A -c "select count(*) filter (where not
  has_table_privilege('service_role', c.oid,'insert')) || ' of ' || count(*)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p')"
```

Any non-zero first number is a table the API cannot write. The durable remedy is explicit GRANTs in
a migration per table the Data API must serve, which also keeps the deliberate lockdowns intact.
This PR does not apply it anywhere; it records the query and the reason.

### Landing this chain onto `main` — one known conflict, and it is a duplicate

Measured with `git merge-tree --write-tree origin/main origin/feat/contest-integration-ci`: rc **1**,
one conflicted path — `frontend-web/src/lib/config/index.ts` — while `.github/workflows/ci.yml` and
`frontend-web/src/server/registration/supabase-store.ts` auto-merge. The cause is not drift but
duplication: this chain carries `43828bc4f fix(contest-studio): trust the configured Supabase origin
for template images`, and `main` later received `b60c4e2c7 fix(photos): trust the configured Supabase
origin when reading template images (#1188)` — the same gate, landed by the owner independently. With
block comments, line comments and blanks stripped, both files are **103 lines**, and their normalized
diff is **four lines of declaration order**: `TEMPLATE_STORAGE_BUCKETS` and `PUBLIC_OBJECT_PATH_PREFIX`
sit before `configuredSupabaseOrigin()` in the chain and after it on `main`. Same exports, same bodies,
same behaviour; the two test files (`tests/unit/config/trusted-image-origin.test.ts` vs
`tests/unit/config/remote-image-allowlist.spec.ts`) do not collide, so both survive.

The reconciliation, when the chain is promoted — deliberately not performed here, because it means
rewriting a branch below this PR:

```bash
git checkout origin/main -- frontend-web/src/lib/config/index.ts   # keep #1188's ordering
cd frontend-web && npx vitest run tests/unit/config                # both spec files should pass
```

For scale, `git rev-list --count origin/feat/contest-photo-assets-jobs..origin/main` is **124** with
merge-base `b926c8b4b`, and that single file is the whole reconciliation cost measured so far.

### Follow-ups deliberately not taken here

The canary explains an all-skipped file as "the live database is absent, or the gate variables
changed names". Trip five showed that sentence is a heuristic, not a diagnosis: the variables
were present and the cause was a suite-level hook dying on 42501. The wording stays until a
code-bearing trip can also show the phrasing holding up, because editing
`frontend-integration-canary.py` means re-running its 17-scenario self-test, and that file is
already covered by the hygiene lane.

`_reusable-db-apply.yml:150-152` says "Bump all four together" about the 2.114.0 pin; this
PR makes five carry it — the four found by `grep -rn -A2 supabase/setup-cli@v3 .github/workflows`
(`_reusable-db-apply.yml:153`, `maps-ci.yml:66`, `ops-db-push.yml:83`,
`ops-db-push-scoped.yml:73`) plus `frontend-integration-ci.yml:92`. Editing that
comment would cancel the in-flight lane run (`concurrency: fe-integration-${{ github.ref }}`,
`cancel-in-progress: true`), so it waits for the next code-bearing change.
