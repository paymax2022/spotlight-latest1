# A GitHub setup that cannot generate a bill

Design + evidence for replacing the current CI/release configuration of
`paymax2022/spotlight-latest1` with a repository that keeps every good practice
and removes every meter. Written 2026-12-27 against measured state, not memory.

---

## 0. Where the account stands today (all of this was read from the API)

The org plan is **free**, with **7 public and 73 private** repositories.

Every Actions job in `spotlight-latest1` currently ends in about six seconds with
zero steps executed. Its own annotation says why:

> `The job was not started because your account is locked due to a billing issue.`

measured on run `52024448128` (created 2026-12-26T23:23:47Z, all 9 `security`
jobs: `steps=0`, `run_duration=null`, `conclusion=failure`) and on a
`Railway token class probe` job (`check-run 160856069138`, same text).
**Re-checked while writing this: still locked.** The newest run at
2026-12-27T11:23Z is `completed/failure` with `steps=0` and the identical
annotation, and the token-probe file is still dispatching one such run every
fifteen minutes — so the lock and the churn are both live, not historical.

Three consequences that matter more than the money:

1. **Nothing can merge to `main`.** Branch protection requires 14 contexts
   (`gh api repos/…/branches/main/protection`), and every one of them is an
   Actions job. With Actions locked, the enforced set is permanently red —
   so since ~Dec 22 the protected branch is sealed, including for an emergency fix.
2. **The site still publishes anyway, from the plane that got locked.** On the
   *private* mirror `spotlight-latest`, `Deploy to Namecheap cPanel (SSH)` shows
   `completed/success` at 2026-12-22T12:03:20Z while its `integration-verify` and
   `CI — CLAUDE.md gates` legs failed on the mirror's own defects. So the
   customer-visible deploy path is (a) ungated and (b) living on the metered repo.
3. **$6.91 of unpaid usage froze ~109k minutes/month of engineering.** The whole
   outage costs the org far more than the invoice that caused it. That asymmetry
   is the thing the new design has to eliminate, not the cents.

---

## 1. GitHub only has four meters that can reach this account

| Surface | Who pays | Free-plan allowance (read from docs, 2026-12-27) | This repo today |
|---|---|---|---|
| Actions compute, **public** repo, standard Linux runners | nobody | free and unlimited | 30k–109k min/month, `$0` net — every month `discountAmount == grossAmount` |
| Actions compute, **private** repo | the org | included compute credit = **$12/month** (`$0.006`/Linux min ⇒ **2,000 min**), then billed | July drew **exactly 2,000 min**; November exceeded the credit by **1,151 min = $6.906** |
| Actions **storage** (artifacts + logs) | the org | **500 MB**, 90-day default retention | 1 artifact — not a driver |
| Actions **cache** | the org | **10 GB per repository**, then billed; entries unaccessed for 7 days are evicted | **8.01 GB in 44 caches** (≈80 % of the cap), largest are ~200 MB CodeQL trap/overlay DBs |
| Git LFS, Packages, Codespaces | the org | tiny | `git_lfs` budget is **$0 with `prevent_further_usage=true`** — a hard stop on any LFS push |

Two structural facts drive everything below:

* Public Linux minutes are free *and uncapped*, so the giant numbers in the usage
  table are not the invoice. **Only private GitHub-hosted minutes are billable.**
  "Free" covers *standard* runners only — larger runners are billed even on a public
  repository — and the included compute is officially a **dollar amount ($12), not a
  minute quota**; the 2,000-minute figure is arithmetic ($12 ÷ $0.006/min for
  2-core Linux, $0.002 for 1-core `ubuntu-slim`), which is why a Windows or macOS
  leg would burn the same credit 1.7× / 10× faster.
* A billing lock is **account-wide, not plane-scoped**: the $6.91 came from the
  private plane and it stopped the free public plane completely. The mechanism is
  documented, not inferred — *"If your account does not have a valid payment method
  on file, usage is blocked once you consume the included compute usage."* Without a
  card, exhausting the credit is a hard stop rather than a bill; with a card it is a
  bill and no stop. The lock here produced both: a $6.906 invoice and a frozen plane.

---

## 2. The spike, month by month (org `settings/billing/usage`)

```
month      SKU             minutes   gross$    discount$   net$     attribution label
2026-01    Actions Linux        76     0.456       0.456     0.000  Investment-Service
2026-02    Actions Linux       153     0.918       0.918     0.000  Restaurant
2026-03    Actions Linux        21     0.126       0.126     0.000  All-in-one
2026-04    Actions Linux        12     0.072       0.072     0.000  All-in-one
2026-05    Actions Linux        19     0.114       0.114     0.000  spotlight-new
2026-06    Actions Linux        21     0.126       0.126     0.000  spotlight-latest
2026-07    Actions Linux     2,000    12.000      12.000     0.000  spotlight-latest   <- exactly the credit
2026-08    Actions Linux    30,664   183.984     183.984     0.000  spotlight-latest1
2026-09    Actions Linux    32,613   195.678     195.678     0.000  spotlight-latest1
2026-10    Actions Linux   108,669   652.014     652.014     0.000  spotlight-latest1  <- peak
2026-11    Actions Linux    74,330   445.980     439.074     6.906  spotlight-latest1  <- the invoice
2026-12    Actions Linux    30,717   184.302     184.302     0.000  spotlight-latest1  <- post-lock stubs
```

Reading it: the public monorepo's consumption grew 5× between August and October
while costing nothing, and the *only* payable month is November, where 1,151
minutes of private-plane usage sat above the $12 credit. Six hundred and fifty
dollars of gross October usage was discounted to zero; seven dollars of private
usage became a lock. The `repositoryName` column is an attribution label, not a
breakdown, so the per-workflow table below comes from run/job data instead.

**Runs per month, measured per workflow.** The repo-wide run list is unusable for
this: `total_count` saturates at 2,500 and the `created` filter honours only its
`>=` half (a trailing `created:<date` is ignored, a second `created` key is
rejected). The exact instrument is `…/actions/workflows/{id}/runs?created=>=BOUND`
per workflow, subtracting consecutive bounds — 67 workflows × 5 bounds, cross
checked against the repo-wide figure for December (both 2,006).

```
workflow                                   Sep   Oct     Nov   Dec 1-27
security                                    0   >=1,359   793      348   push+PR+cron, 5 jobs
CI — CLAUDE.md gates (ci.yml)               0   >=1,488   728      284   28 jobs each
CI (Zero-Billing Optimized)                 0   >=1,489   722      289    5 jobs each
integration-verify                         77     1,505   621      297
Deploy to Namecheap cPanel (SSH)          190       547   280       77
Railway token class probe (read-only)       0         0     9      280   dispatch-only file
Release (main -> development/staging/prod)  0         0   165       81   10 jobs, 6 matrix
Utility vend retry      (cron */5)          0       115   107       78
Utility intent sweep    (cron */15)         0       119   105       78
Dependabot Updates                        102       193    84       76
Spotlight Frontend Web Safe Merge           0         0    81       20
adr guard                                  28       190    37       49
deploy                                     69       267    55       17
Ops DB Push (scoped)                        0         0    29        0
DB Migrate (Supabase db push)              76       155    23        3
Release lag watch                           0         0     0       26
-------------------------------------------------------------------------------------------
TOTAL, all 67 workflows                   615    >=7,620 3,931    2,006
```

(67 workflow entries in `GET /actions/workflows`, 55 `.yml` files in
`.github/workflows` on disk — the API keeps the run history of files that have since
been deleted, and those ghosts are part of the census.)

Read the last line together with the minute column above: **November = 3,931 runs
for 74,330 minutes = 18.9 min/run** (December 15.3, October ≤14.3 — the October
figures are censored lower bounds because three files exceeded the query cap). The
account does not have a long-run problem, it has a **run-count** problem, and three
files own it: `security`, `ci.yml` and `ci-optimized.yml` produced **2,243 of
November's 3,931 runs — 57 %** of the queue. Add `integration-verify` and `Release`
and it is **3,029 of 3,931 — 77 %** from five files (§8 shows the same five files
carrying 99 % of executed minutes).

`ci.yml` at 728 runs × 28 jobs is ~20,400 job-runs in one month (680/day), because
every push *and* every PR event re-runs the whole fan-out. The
`Railway token class probe` loop is a **December** incident artefact (280 of 2,006
runs, 14 %) — nine runs in November — so it is churn under pressure, not a standing
cost.

**Trigger mix, December 1–27** (streamed every run in the window and counted
client-side; the stream totals 2,007 against the census's 2,006, so the two
instruments agree):

```
pull_request      970   48 %
push              481   24 %   <- with the 970 above, this is the double gate on item 2
workflow_dispatch 295   15 %
schedule          185    9 %
dynamic            76    4 %
```

**Runs per pull request, which is the ratio the design attacks.** PR creation for
the same months, from `GET /repos/…/pulls?state=all&sort=created` (800 newest PRs
cover the window): Oct 466 created, Nov 239, Dec 1–27 95 created / 79 merged.

```
month     PRs     runs    runs per PR
2026-10    466   >=7,620        >=16.4
2026-11    239    3,931          16.4
2026-12    95     2,006          21.1     <- dispatch churn raises it, not more work
```

One PR costs ~20 workflow runs and ~20 × its job fan-out in queue entries, because
the same commit is gated by `push` *and* `pull_request`, on every module file, and
`ci-optimized.yml` re-runs a subset of the same legs. The design target in this
directory is **2 runs per PR** (`ci.yml` + the filtered `security.yml` gitleaks leg),
i.e. a 10× reduction in run count from trigger discipline alone — before any lane is
scoped by the classifier.



---

## 3. The ten settings that make the bill (and the queue) go up

Ranked by measured run volume × job fan-out (§2). Per-workflow *minutes* are not
exposed for the public plane — only dollars per month for the whole org — so the
rank is by generator, not by billed cost. File:line refers to this checkout.

1. **Eleven cron entries, two of them at 5- and 15-minute intervals.**
   `.github/workflows/utility-vend-retry.yml:22` → `*/5 * * * *`,
   `utility-intent-sweep.yml:27` → `*/15 * * * *`, `security.yml:12` → weekly.
   Measured: the two utility files produced **212 runs in November** (107 + 105)
   and 156 in the 27 days since, against a design intent of 8,640 + 2,880 per day.
   **Not one of those December runs held a runner for longer than 30 seconds** (§8
   census B: zero entries in the executed set) — GitHub queues and then discards
   scheduled runs under load, so the crons buy row-count and scheduling pressure, not
   coverage. Nothing on the release path needs a cron.
2. **`ci.yml` runs 28 jobs on both `push` and `pull_request`**
   (`.github/workflows/ci.yml:68-81`) with only a `paths-ignore` list of two
   entries. **728 runs in November** — 24/day, **~20,400 job-runs** in one month,
   and ≥1,488 in the October peak (censored). The same commit is gated twice
   (branch push + PR synchronize), and 15 of the 28 jobs are per-module legs
   (`association … visitor-election`) that fan out on every unfiltered change.
3. **136 of 141 jobs declare no `timeout-minutes`.** GitHub's default is **360**
   per job, so the theoretical worst case of one `ci.yml` run is 28 × 360 =
   **10,080 minutes** — five months' worth of the entire private-plan credit
   (2,000 min/month) from a single PR. One hung `npm ci` is enough. Only
   `ci-optimized.yml` (10/10/10/5/3) and the two `ops-railway-*` files (45) cap
   anything.
4. **24 workflow files have no `concurrency:` block** — including `deploy.yml`,
   `adr-guard.yml` and every `*-ci.yml` reusable caller. Rapid push sets therefore
   run N copies of the same gate to completion instead of superseding each other.
5. **Dependabot: 8 ecosystems, weekly, `open-pull-requests-limit: 5` each, no
   `groups:`** (`.github/dependabot.yml:4-156`). That is up to ~40 dependency PRs
   per cycle — **193 `Dependabot Updates` runs in October, 84 in November**. The
   Dependabot runs themselves are free (GitHub's billing page lists Dependabot
   alongside public repos and Pages as usage that "remains free independently and
   does not reduce the included compute usage"); the cost is downstream — each PR
   it opens re-triggers the full fan-out from items 2–4. Grouping and lowering the
   limit buys minutes by reducing PR count, not by removing Dependabot's own legs.
   The `npm_and_yarn in /mobile-app/vue-quasar` runs are visible in the run census.
6. **Automation churn with no gate value.** **280 runs of
   `Railway token class probe (read-only)` in the 27 days of December** (nine in
   November) from a file whose only trigger is `workflow_dispatch` — a loop driven
   by the incident, and 14 % of the whole month's runs. Plus **547 runs of
   `Deploy to Namecheap cPanel (SSH)` in October and 280 in November** on the
   public repo, where the same workflow has 0 successes in 843 historical runs
   (documented in `docs/devops/deployment-matrix.md`): a fully dead lane, still
   firing on every push to main — and in the §8 December census it executed **zero**
   runs, i.e. 77 run rows in 27 days that never held a runner. Cheap on the public
   plane, and exactly the pattern that becomes money the moment the repo flips
   private — which is the worst thing that could happen to this setup, because
   October's 108,669 minutes would then have been a **$652/month** bill.
7. **CI exists on the private plane at all.** `spotlight-latest` is private and
   its `integration-verify` / `CI — CLAUDE.md gates` legs fail on mirror-local
   defects (invalid YAML at `deploy.yml:50`, Node-20 vitest crash, stale
   contracts, non-postgis image) — 277/367/364 historical failures, 0 successes.
   Red noise *plus* metered minutes: the worst of both, and it is what generated
   the November invoice.
8. **Cache without a key strategy.** 8.01 GB / 44 caches, ~200 MB of them CodeQL
   trap and overlay databases, cap 10 GB then billed. CodeQL-on-every-PR is the
   generator; the cap is the meter.
9. **14 required contexts, advisory lanes included.**
   `backend, frontend-admin, frontend-web, migrations, secrets-scan,
   backend (go build + vet) / verify, frontend-admin (type-check) / typecheck,
   frontend-web (…) / verify, hygiene (…) / guard, mobile (whole-app tsc),
   openapi (validate all contracts), which modules changed, workflows (actionlint)`.
   This is a *stability* problem, not a cost one: a required lane that is red on
   main's tip (5 advisory security legs were, 2026-12-22) blocks an unrelated
   merge, and a locked Actions plane blocks *all* of them.
10. **Posture settings that turn an incident into an invoice:**
    `allowed_actions: all`, `sha_pinning_required: false`,
    `default_workflow_permissions: write`, `can_approve_pull_request_reviews: false`
    (`gh api repos/…/actions/permissions{,/workflow}`). Unpinned third-party
    actions on a metered plane are minutes you did not authorise, and a write
    token lets a workflow re-trigger itself.

---

## 4. The free contract — rules the new repo is built from

Anything that violates one of these is out of scope by construction.

**R1 — Zero metered compute on the critical path.** Every job either runs on a
public repository (free, unlimited Linux) or on a self-hosted runner (free by
policy). Nothing on the release path may be a private-repo GitHub-hosted job.
Two exceptions to "public = free", straight from GitHub's billing page, are the
only ways a public repo can still produce a line item: **larger runners are billed
even for public repositories** (`ubuntu-24.04-16core` etc. — banned here, only
`ubuntu-latest` / `ubuntu-slim` appear), and **artifact + cache storage** are
account-level allowances, not per-repo freebies. Rate spread matters if R1 is ever
broken: `actions_linux_slim` (1-core) is $0.002/min against `actions_linux`
(2-core) at $0.006 — three times cheaper for the same lane, which is why the cheap
gates in `workflows/ci.yml` run on slim.

**R2 — One trigger per event.** PR → gates. Tag/dispatch → deploy. Never both for
the same commit.

**R3 — Every job has an explicit `timeout-minutes`.** The bound is a design
output, not a default. Total worst case per PR run is the sum of the ceilings; in
`workflows/ci.yml` that is **88 minutes**, i.e. 115× tighter than the 10,080 the
current `ci.yml` permits, with 2 triggers instead of 1 and 9 jobs instead of 28.

**R4 — Scope before you run.** One cheap classifier job decides which lanes
matter; untouched modules cost nothing. Reuse the asset that already exists
(`scripts/ci/changed-modules.py` + `.github/module-filters.json`, fail-open by
design) — do not write a second list of paths in YAML.

**R5 — One required context.** Branch protection lists `ci verdict`, an
aggregator. Advisory work (CodeQL, trivy, govulncheck) runs weekly and reports; it
never gates.

**R6 — Expensive engines run weekly, not per PR.** CodeQL, image scans, deep
secret scans. Cheaper on minutes, faster PRs, same coverage over a week.

**R7 — No schedule except bookkeeping.** Two weekly lanes at most — `security.yml`
(60 min across its three jobs; only the 10-minute gitleaks leg is per-PR) and
`hygiene.yml` (10) — and neither is in the required set.
`*/5` crons are banned outright.

**R8 — Storage is bounded by default.** No lane uploads an artifact at all; if one
is ever added it carries `retention-days: 1` and `if: failure()`. Cache keys are
scoped per workspace + lockfile hash, and stale caches are pruned on the weekly
lane. LFS, Packages and Codespaces stay off; the `git_lfs` budget currently has
`prevent_further_usage=true`, so one stray binary would hard-block a push.

**R9 — Metered planes are alert-only.** Budgets must never be able to stop
shipping (`prevent_further_usage=false`), *and* metered usage is structurally zero
so the budget is a smoke detector, not a fuse.

**R10 — The gate must assert.** The existing `ci-optimized.yml` reaches its low
cost by appending `|| true` to `npm run lint` and `npm run type-check`
(`.github/workflows/ci-optimized.yml:34,50`). That is not optimisation, it is
deletion of the check. Cut scope and frequency, never the assertion.

**R11 — The supply chain is closed, so a minute cannot arrive by surprise.**
`allowed_actions=selected` with an explicit four-entry `patterns_allowed`
allowlist, `sha_pinning_required=true`, and every `uses:` in these workflows
pinned to a full commit SHA with the human tag in the comment. An unpinned
third-party action is the one vector that adds minutes without a diff anyone
reviewed. Verified field names: `allowed_actions` is `all | local_only | selected`
— `local_only` would also ban `actions/checkout`, so it is not the answer here.

---

## 5. Good practice from this repo that the new one must copy verbatim

* **Fail-closed gates.** Unwired provider → 503; unpriced rail → 503 naming the
  key; CAC "no such number" → 404. A missing role row books the migration version
  and grants nothing, so grants are probed by result:
  `scripts/db/probe-rbac-grants.sh --mode apply --expect …`.
* **Deploy proof, not deploy intent.** `GET /api/v1/public/build` returns the
  served commit (`backend/BUILD_COMMIT` + `-ldflags`); the **401 vs 404**
  differential proves a route is mounted behind auth; the migrate job's own log
  lines (`Applying migration …`, `Finished supabase db push.`) are the
  applied-migration proof. `workflows/release.yml` in this directory encodes all
  three as the smoke step.
* **The `release-gates.py` classification** (`noop_docs_only` etc.) so a docs
  merge cannot redeploy production — kept, and extended so classification also
  *prevents a run from starting* (paths) instead of only cancelling its deploy.
* **Tree/blob landing proofs** and CAS merges for shared branches;
  `required-checks.py` for the enforced-set census.
* **`actionlint` + workflow lint** as a required lane (cheap, catches the class of
  bug that made the mirror permanently red).
* **Secret hygiene that prints names and lengths, never values**, and never dumps
  a container environment.
* **Migration guard** (additive-only, unique version prefix) — this is the one
  gate that prevents an unrecoverable database event.

---

## 6. What is dropped, and why

| Dropped | Why |
|---|---|
| 11 cron entries → 1 weekly | R7; crons are pure run-count with no gate value |
| 28-job `ci.yml` fan-out → 9 jobs (classifier + 7 scoped lanes + verdict) | R2/R4/R5 |
| Separate `*-ci.yml` reusable callers per module (15 files) | module lanes move into one workflow gated by the classifier; same coverage, one file to audit |
| the 280-run December probe loop | dispatch loop replaced by a 1-shot script run locally; a probe that must be repeatable belongs in the hygiene lane |
| `ci-optimized.yml` | R10 — its trailing shell-OR on lint and type-check is a fake gate |
| `deploy.yml` + `deploy-cpanel.yml` on the private mirror | the meter that locked the account; publish moves to `release.yml` |
| 14 required contexts → 1 | R5; and an emergency push must remain possible while Actions is down |
| Unpinned actions, `allowed_actions: all`, `write` token | R11 (supply chain) + R9 (token policy) |
| CodeQL per PR | weekly (R6); releases 200 MB+ caches per PR |
| 360-minute implicit job timeouts | R3 |

---

## 7. Files in this directory

```
tools/free-github/
  README.md                      this document
  bootstrap.sh                   DRY-RUN setup: permissions, environments, protection, mirror off (--apply to run)
  module-filters.planes.json     plane keys to merge into .github/module-filters.json
  actionlint.yaml                -> .github/actionlint.yaml: ubuntu-slim + paymax label allowlist
  workflows/ci.yml               the PR gate (9 jobs: classifier + 7 lanes + verdict; 88 min ceiling)
  workflows/security.yml         weekly CodeQL/trivy/govulncheck + per-PR gitleaks
  workflows/release.yml          tag/dispatch, sha-pinned, runner from vars.SHIP_RUNNER, read-only smoke
  workflows/hygiene.yml          weekly cache prune + free-tier meter readout
  scripts/free_guard.py          usage/budget/cache verdict (0/1/2 exit codes)
  scripts/prune_caches.py        dry-run-first cache deleter
```

`release.yml` calls the scripts that already exist here
(`scripts/ci/railway-deploy.sh`, `scripts/ci/railway-smoke.sh`). Its ship leg does not
need an edit to change runners: `runs-on: ${{ fromJSON(vars.SHIP_RUNNER || '["ubuntu-latest"]') }}`
reads a repository variable, so the self-hosted cutover of §9 is one
`gh variable set SHIP_RUNNER --body '["self-hosted","linux","paymax"]'` and the rollback
is `gh variable delete SHIP_RUNNER`. (`jobs.<job_id>.runs-on` allows the `vars` context
per the contexts table, and an unset variable dereferences to the empty string, which is
why the `||` fallback is needed rather than optional.)

---

## 8. Steady-state budget math

With R1 satisfied, metered minutes are 0, so the numbers below are the *free*
plane's load (which is capped at 20 concurrent jobs on the Free plan, so a
large fan-out queues rather than bills) and the exposure if the rule is ever
broken.

**Where today's minutes actually go.** Two instruments, because neither alone is
honest. (A) *Runner-minutes per run* — job-sum medians (`Σ completed_at − started_at`
over jobs with steps, which is what a bill charges) sampled from pre-lock runs.
(B) *Share of executed work* — the **complete population** of runs in the pre-lock
December window (Dec 1–21), read off `updated_at − run_started_at` from the run
objects themselves: 1,529 runs in window, **1,238 of them executed a measurable job**,
17,791 wall-minutes total, no sampling.

| workflow | Nov runs | (A) runner-min/run | ≈ Nov runner-min | (B) Dec 1–21 executed | (B) share of wall-min |
|---|---|---|---|---|---|
| `integration-verify.yml` | 621 | 8.4 | 5,220 | 246 | 43 % |
| `ci.yml` — CI — CLAUDE.md gates | 728 | 23.1 | 16,820 | 271 | 25 % |
| `Release (main → dev/staging/prod)` | 165 | 25.0 median / 37.1 mean (wall) | 4,100–6,100 | 74 | 15 % |
| `security.yml` | 793 | 9.4 | 7,450 | 295 | 11 % |
| `ci-optimized.yml` | 722 | 5.2 | 3,750 | 276 | 6 % |
| **the five above** | **3,029 (77 %)** | — | **37,300–39,300** | **1,162 (94 %)** | **99 %** |
| 61 other files, incl. both crons and the cPanel deploy | 902 | ≤ 1.2 tail average | ≤ 1,100 | 76 (6 %) | 1 % |

Reading (B): five of 66 files that executed anything own **94 % of executed runs and
99 % of executed minutes**. The tail is not small-but-numerous, it is small-and-real:
`Utility vend retry`, `Utility intent sweep` and `Deploy to Namecheap cPanel (SSH)`
have **zero** entries in the executed set — their 233 December run rows are queue
entries that never held a runner for more than 30 seconds, which is the whole case for
§6's cron deletion.

The org recorded 74,330 Linux minutes for November against a ~39,000-minute median
reconstruction from this repo. The gap is distribution skew, not missing files: the
median under-counts a bimodal population (the wall census has median 6.6 against mean
14.4 and p90 39.2), and `repositoryName` in the usage report is an attribution label,
so part of the month belongs to other repos. Run **counts** here are exact; per-file
**minutes** are a sampled median and a complete-population wall census, and no API
exposes per-workflow runner minutes on the public plane.

**Forward budget, from measured PR volume** (§2: 466 PRs in Oct, 239 in Nov, 95 in
the 27 days of December):

| Scenario | runs/month | min/run | minutes/month | if it were a private repo |
|---|---|---|---|---|
| Today, November (measured) | 3,931 | 18.9 org-average | 74,330 | $445.98 gross → **$6.91 net + a lock** |
| Today, Dec 1–27 (measured) | 2,006 | 15.3 org-average | 30,717 | $184.30 (discounted to $0) |
| **This design at December volume** (95 PRs × 2 files + 8 bookkeeping) | **~200** | **~6** (classifier + 1–2 scoped lanes + verdict) | **~1,200** | $7.20 — 60 % of the credit |
| This design at October volume (466 PRs) | ~940 | ~6 | ~5,600 | $33.60 — 2.8× the credit |
| Worst case at December volume: every PR hits every ceiling | 190 | 98 per PR (88 ci + 10 gitleaks) | ~9,300 (+70 weekly) | $55.86 |

The 6 min/run figure is not a guess dressed up: it is the measured median of the
repo's own 5-job lane file (`ci-optimized.yml`, 5.2 min) plus the classifier and
verdict jobs. **R3 is what makes the last row survivable** — 88 minutes is the
ceiling, not the expectation, and the aggregate is bounded by the sum of the nine
`timeout-minutes` values (verified: 5+15+15+10+10+15+5+10+3 = 88) rather than by
GitHub's 360-minute default. Note what the table is *for*: on a public repository
all of these columns cost **$0 actual**; the dollar figures exist to show how much
damage one visibility flip would do, and the October row is the reason the flip is
the thing R1 forbids rather than something to budget around.

The target is not "few minutes on the public plane" — those are free and
unlimited. The target is **private-plane minutes = 0 forever**, so the $12 credit
is never touched, no invoice can be raised, and no lock can occur. The guard
workflow (`free_guard.py`) fails at 70 % of the credit so a regression that
breaks R1 shows up as a red hygiene lane within a week instead of an invoice at
month end.

The sensitivity is worth stating exactly, because it is the argument for R1 rather
than for thrift: **23 runs at the 88-minute ceiling (2,024 min) consume the whole
$12 credit.** Volume is not what breaks a free plan — an unbounded lane on a private
repository is. Without a payment method on file, that is where every workflow in the
account stops, on the public repos too.

---

## 9. Resilience: never stop because of billing (or anything else)

Four independent layers, ordered so the last one has no external dependency at
all:

**Layer 1 — free-plane gates (public repo, GitHub-hosted).** All PR checks.
Unmetered, so it cannot be the thing that runs out.

**Layer 2 — self-hosted release lane.** Deploy legs run on a runner on a host you
already pay for. Self-hosted usage is free per GitHub's policy and is not what
generates the invoice. **This needs one measurement before you rely on it:**
dispatch a single `echo` job to the self-hosted label *today*, while the org is
locked, and see whether it executes. If it runs, shipping is billing-proof. If it
does not (a lock can be enforced at the "no job is scheduled" layer), Layer 3 is
your only escape and you should treat that result as important news.

**Layer 3 — the workstation is a first-class runner.** `make ci`
(`Makefile:143` → `build tsc migrate-up test`) is already the local mirror of the
verify job, and `make rls-check`, `make flag-parity`, `make contract-check`,
`make pending-list` cover the rest of the gate set without GitHub. Publishing is
the same script the workflow calls:

```
SERVICE=backend RAILWAY_ENV_NAME=production SHA=$(git rev-parse HEAD) \
RAILWAY_PROJECT=e7dca861-3667-4d9a-8090-6d2f4d179ec2 RAILWAY_TOKEN=… \
  bash scripts/ci/railway-deploy.sh
```

This is the layer that would have kept Spotlight shipping through the last five
days. Requirements: no step may depend on a GitHub-hosted runner existing, and the
deploy script must take the SHA as an argument rather than reading `github.sha` —
which `railway-deploy.sh` already does.

**Layer 4 — the escape hatch, documented where you will look for it.**
With Actions locked and a protected branch:

```
# 1. Prove it is the lock, not your code (the annotation is the evidence):
gh api repos/OWNER/REPO/actions/runs/<id>/jobs -q '.jobs[0].check_run_url' |
  sed 's#.*/##' | xargs -I{} gh api repos/OWNER/REPO/check-runs/{}/annotations -q '.[].message'
# 2. Ship from Layer 3 instead of waiting for the meter to be fixed.
# 3. Clear the lock: Settings -> Billing -> pay the balance / add a method, then
#    set an Actions budget that does NOT tick "prevent further usage".
#    (Docs: setting a budget can immediately unblock workflows failing with
#     billing/storage errors.)
# 4. Verify the plane, not the pipeline: a run whose jobs have steps>0 means the
#    lock lifted. Re-run the 14 (now 1) required contexts on the tip before merging.
```

Additional standing rules for never-stopping:

* **Never let a red advisory lane become a required context** — that is how you
  get locked out by something that was never a gate.
* **`enforce_admins=false` + `allow_force_pushes=false`.** Admins keep an
  emergency path; history stays the deploy audit trail (force-push also silently
  re-triggers `on.push.paths` lanes and defeats SHA-keyed allowlists).
* **No LFS, no Packages, no Codespaces** in this org's critical path. LFS already
  has a hard `prevent_further_usage=true` budget at $0 — a stray binary would
  block pushes repo-wide.
* **The mirror is not a deploy target with CI.** If it must exist, Actions off and
  the publish lane lives on the public repo (or the self-hosted lane).
* **Second remote** (`git remote add backup …` on a host you control) so a GitHub
  account problem is an inconvenience rather than an outage.

---

## 10. Migration for Spotlight, in the order that cannot break production

1. **Clear the lock first** (Layer 4 step 3). Nothing else is verifiable until a
   job executes a step.
2. **Kill the meters, cheaply, before building anything:** delete the 11 cron
   entries, add `timeout-minutes` to every job in place, add `concurrency` to the
   24 files that lack it. Those three edits are minutes-only and reversible.
3. **Disable Actions on `spotlight-latest`** (one workflow, `deploy.yml`, is
   already disabled by API). *Do not push a fix commit to the mirror*: its
   `deploy-cpanel.yml` has `on: push: branches: [main]` with **no `paths:`
   filter**, so a repair commit redeploys the live site.
4. **Create the new repo** (public, same org) with `bootstrap.sh --apply` and the
   files in this directory; merge the plane keys into `module-filters.json`.
5. **Move the required check** to `ci verdict` on the new repo, prove the four
   deploy planes with the build/401-404 differential, then retire the old
   workflow set. Keep the `release-gates.py` classification and the migration
   guard untouched — they are the parts that earn their keep.

Owner-side items this does not solve, unchanged from before: `CAC_API_KEY` /
`CAC_VAS_API_KEY` on Railway staging+production, CAC/Oasis entitlement per rail
(prod answers 403), wallet balance for the ₦100,000 debit, and EAS credentials for
the mobile plane (`vars.EAS_ENABLED` unset, 0 runs ever).

---

## 11. What I measured vs what needs your token

Read from the API with the session token: org plan and repo counts, all 17 usage
rows, budgets (incl. `prevent_further_usage`), 55 workflow files + 141 job
definitions + triggers + timeouts + concurrency, December/November run censuses,
per-workflow `total_count`, job steps/durations and the lock annotation, cache
usage (8.01 GB / 44), artifacts (1), branch protection's 14 contexts, Actions
permissions, Dependabot config, mirror visibility and its Dec 22 successes.

Not readable with this token (needs `admin:org`, which I did not refresh):
`GET /orgs/…/settings/billing/actions` (410 — the route is gone; its replacement is
an Enterprise-only report), the invoices list (404), org-level runner inventory
(403), repo `actions/cache/usage-policy` (404), and whether a payment method /
past-due flag is set — the billing *page* is the only instrument for that, so
confirm it by eye before trusting step 1 above.

**The measurement instruments, since three of them lie.** Anyone who repeats this
audit should know which queries are trustworthy:

* `GET /repos/…/actions/runs?…` — repo-wide `total_count` **saturates at 2,500**, and
  the `created` qualifier honours only its `>=` half: a trailing `created:<date` is
  silently ignored, and a second `created` key is rejected outright. Month buckets
  therefore come from *per-workflow* `…/workflows/{id}/runs?created=>=BOUND` totals with
  consecutive bounds subtracted, never from one repo-wide query.
* `run_duration` is **null** even on jobs that really executed. Duration =
  Σ over jobs of (`completed_at` − `started_at`), filtered to jobs with `steps > 0`,
  otherwise the billing-lock stubs (≈6 s, zero steps) are counted as runs and drag the
  average to nothing. `GET /actions/runs/{id}/timing` is *not* a substitute on locked
  runs: it returns `run_duration_ms: 0` and an empty `billable` map.
* Run lists are newest-first, so a November sample lives several pages deep; paging
  stops early by default (`per_page=30`, no `--paginate`), which is how a "November"
  figure can silently be a since-Nov-1-or-later subset.
* The lock reason is readable, but only from
  `GET /repos/…/check-runs/{id}/annotations` — the run and job objects themselves
  carry no failure message.
* The cheapest census of *executed* work needs no extra calls: the run objects in
  `GET /repos/…/actions/runs` already carry `run_started_at` and `updated_at`, so
  21 paged requests gave the complete Dec 1–21 population (1,238 executed runs,
  17,791 wall-minutes). **Wall clock is not billable minutes** — it under-counts a
  multi-job run (parallel legs sum) and over-counts a queued one, which is why
  `integration-verify` reads 35.8 min wall against 8.4 min of job-summed runner time.
  Use the job-sum for money and the wall census for share-of-work.

---

## 12. What is actually installed (spotlightng/spotlight)

The design is now a repository, not only a document. `spotlightng/spotlight` was
created from `origin/main`'s *tree* as a single initial commit — the same clean-slate
shape as `git init` + one first commit — rather than a mirror of the 3,791-commit
history. That choice is deliberate and has one consequence worth stating: the old
history contains the 2026-11-30 purged `.history/` snapshots, and republishing a
million-object history into a different org's public repository is not something to do
as a side effect of a migration. Blob sizes were checked first: the tip tree is 0.21 GB,
its largest blob is 9.7 MB, and there is no LFS, so the push itself is small.

Committed in the new repo, beyond the application code:

| path | what it is |
|---|---|
| `.github/workflows/` | exactly the four files of §4 — 57 legacy workflow files are absent |
| `.github/module-filters.json` | plane-only: the seven keys of `module-filters.planes.json` |
| `.github/actionlint.yaml` | allowlist for `ubuntu-slim` and `paymax` |
| `.github/required-checks.txt` | `@main` → `ci verdict`, one context |
| `scripts/ci/test-changed-modules.py` | pins re-pointed at the plane model |
| `.githooks/pre-push` | passes `-config-file` so the hook and CI read the same labels |
| `tools/free-github/` | this document, the workflows, `bootstrap.sh`, the two guard scripts |

Local verification before any push caught two defects that would each have cost real
money or real time, and both are the reason §5's "reuse the existing scripts" rule is
not free — a reused script has a calling contract:

1. **The classifier was being asked to fail open.** `ci.yml` passed
   `--base "origin/${{ github.base_ref }}"`, but `changed-modules.py` prepends
   `origin/` itself (`git rev-parse --verify origin/<base>`). The result is
   `origin/origin/main`, an unresolvable revision, and — because an unknown diff is a
   deliberate fail-open — every PR would have routed to all seven planes and cost the
   full ~88-minute ceiling regardless of what it touched. Nothing would have gone red.
   It now passes the bare branch name, which is what the replaced `ci.yml`'s `Route`
   step did, and the `workflow_dispatch` path diffs `HEAD^` instead of describing no
   diff at all.
2. **`actionlint` was invoked in three ways that cannot work.** `-color=never` is a
   parse error (the flag is boolean; `-no-color`), a *directory* argument exits 3 with
   "is a directory", and — the expensive one — passing *file* arguments makes actionlint
   skip `.github/actionlint.yaml`, so the allowlist for `ubuntu-slim` is ignored and
   every job in the redesign reports an unknown runner label. All three reproduced on
   v1.7.12 before the fix; the CI step now downloads the pinned version into
   `$RUNNER_TEMP` and runs it with no arguments, and `bootstrap.sh` step 3 says so.

Also removed on the way in: `filter: blob:none` on the `changes`, `migrations` and
gitleaks checkouts. In a one-commit repository it buys nothing, every lazy blob fetch is
a round-trip paid from the job's own timeout, and for the secret scanner it is actively
wrong — a scanner that cannot read history reports a clean repo.

The gates these lanes execute were each run against the new tree and pass:
`scripts/ci/test-changed-modules.py` (7 filter sets, permissions audit 4 files / 0
findings), `scripts/ci/required-checks.py --branch main` (→ `ci verdict`),
`scripts/check-client-secrets.sh`, `scripts/ci/check-live-db-gate.sh`, actionlint 1.7.12
(rc 0), `bash -n` on every shell file touched.

Two facts about the target account changed the plan on the way in, and both were only
visible from the API:

* **`spotlightng` is a personal account, not an organization**
  (`gh api repos/spotlightng/spotlight -q .owner.type` → `User`). That is the real
  explanation for the `orgs/spotlightng` 404 that the December investigation logged as a
  scope problem. It costs one thing and saves another: there is no
  `/orgs/…/settings/billing/*` surface to script, but there is also no org member seat to
  pay for. `free_guard.py` now resolves the owner type itself (`GET /users/{login}` answers
  for both) instead of assuming `org`, because a wrong route and a missing permission are
  both 404 and the weekly readout would otherwise be unreadable noise. Budgets stay UI-only
  for this account — `docs.github.com/rest/billing/budgets` lists organization and
  enterprise routes and nothing for a user; measured,
  `users/<login>/settings/billing/budgets` 404s with the *generic* docs URL, i.e. no such
  route, whereas `users/<login>/settings/billing/usage` 404s with the named
  "get-billing-usage-report-for-a-user" doc and gh's own hint that the token needs the
  `user` scope. Route exists, permission does not: that distinction is the difference
  between "fix the token" and "fix the URL".
* **The acting token cannot push.** `specng-patrick` measures
  `admin=false push=false pull=true` on `spotlightng/spotlight`, and
  `git push` returns `remote: Permission to spotlightng/spotlight.git denied to
  specng-patrick`. The initial commit therefore exists locally (`.worktrees/spotlight-ng`,
  one commit from `git init -b main` + a single `git add -A && git commit`) and the push is
  the one step that needs the owner: either add `specng-patrick` as a write collaborator
  on the repository, or authenticate `gh` as `spotlightng`. Nothing else about the design
  is gated on it — the repository already exists and is empty
  (`size=0KB`, `Git Repository is empty` on every read), which is exactly the state the
  push expects.

One trap in the squash is worth recording because it is invisible in the diff. `git add -A`
honours `.gitignore`, but a repository can *track* files that a later ignore rule covers —
they were added before the rule existed. Copying a tree and re-committing it therefore
silently drops them. Three were caught here by comparing the staged path list against
`git ls-tree -r origin/main`: `mobile-app/reactnative/android/settings.gradle`
(`mobile-app/reactnative/.gitignore:7: android/`), `backend/cmd/fxsmoke/main.go`
(`backend/.gitignore:11: fxsmoke`) and `mobile-app/reactnative/docs/association/task-tracker.json`
(root `.gitignore:139`). Two of the three are build files, so the mobile lane would have
failed on a repository that "contains the same code". Any history-free re-commit must diff
its file *list* against the source tip, not just its contents.

What still needs an owner-capable token after the push: `bootstrap.sh --apply` steps 1,
3b and 4 (Actions allowlist, environments, branch protection), the three `RAILWAY_TOKEN`
environment secrets, the runner registration of §9, and disabling Actions on the private
mirror — each of which is a consequential external write and is left for explicit
go-ahead.

The remaining sequence, in the only order that cannot strand a checkout:

```bash
# 1. give this machine's token write on the new repo (as spotlightng, in the UI):
#    github.com/spotlightng/spotlight/settings/access -> Add teams/people -> specng-patrick -> Write
#    (or authenticate gh as spotlightng:  gh auth login  -> it keeps both accounts)

# 2. push the verified initial commit
cd .worktrees/spotlight-ng
git config core.hooksPath .githooks      # per-clone: .githooks/pre-push is inert without it
GIT_TERMINAL_PROMPT=0 git push -u origin main

# 3. settings, environments, protection — dry run first, it prints every call
REPO=spotlightng/spotlight bash tools/free-github/bootstrap.sh
REPO=spotlightng/spotlight bash tools/free-github/bootstrap.sh --apply

# 4. zero-cost proof the plane executes (public repo => GitHub-hosted minutes unmetered)
gh workflow run hygiene.yml -R spotlightng/spotlight
gh run list -R spotlightng/spotlight --workflow hygiene.yml --limit 1

# 5. only now repoint the working checkout: origin must not be an empty repository,
#    or scripts/ci/changed-modules.py cannot resolve origin/main and fails open
git remote rename origin legacy
git remote add origin https://github.com/spotlightng/spotlight.git
git fetch origin main
```

Step 5 is last on purpose. Roughly twenty local branches still track the legacy remote,
and the pre-push hook's object-exclusion pass (`--not --remotes=origin`) is what keeps a
push cheap; both are silently wrong while `origin` names a repository with no commits.
