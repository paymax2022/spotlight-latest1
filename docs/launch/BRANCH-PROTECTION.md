# Branch protection & repo hardening

Requires repo admin. Branch protection cannot be set from a normal Actions run.

## Status, measured 2026-11-29

| Branch | Live protection | Can it ever be satisfied? |
|---|---|---|
| `main` | **all 14 contexts** in `.github/required-checks.txt` — applied 2026-11-29 with `scripts/ci/apply-branch-protection.sh main`, and read back as set-equal by `scripts/ci/check-branch-protection.py` | Yes — `test-changed-modules.py` asserts each name is still emitted by a workflow that starts on `main` |
| `develop` | none — `develop` is deliberately **undeclared** in `required-checks.txt`, so nothing here aims at it | n/a |

Before that apply, `main` enforced only five contexts (`backend`, `frontend-admin`,
`frontend-web`, `migrations`, `secrets-scan` — the state recorded here on 2026-11-17),
while the file declared fourteen. **That gap is the failure mode this page keeps
documenting, now caught by a lane instead of by an audit** — see "Reading the enforcement
back" below. The 2026-11-17 analysis is worth keeping, because it is why the file lists
two candidate sets at all:

So `main` was **under**-gated — it did not require `ci.yml`'s nine, which means a
mobile-only change could merge with `mobile (whole-app tsc) / typecheck` red — while
`develop` was **over**-gated with names that can no longer report. Both columns in that
table were GitHub-side state: the repo carries the lists, an admin token applies them, and
until 2026-11-29 nobody could see the difference from CI. Clearing or re-scoping `develop`
remains an operator action.

Apply or change a gated branch's set with:

```bash
GITHUB_TOKEN=<admin token> scripts/ci/apply-branch-protection.sh main
```

The required checks live in **`.github/required-checks.txt`** — one home, and one parser
(`scripts/ci/required-checks.py`) shared by the apply script, `test-changed-modules.py`
and `release-gates.py`. The file is sectioned by branch (`@all`, `@<branch>`) because the
candidate sets come from two workflows with different triggers and are not
interchangeable; `@main` currently carries **both** sets — `ci.yml`'s nine plus
`ci-optimized.yml`'s five — which is what lets `main` be applied without silently
dropping the `secrets-scan` gate. A branch with no section is a hard error rather than an
empty payload, because an empty list is an unprotected branch. Module lanes are
deliberately *not* required: they are gated on the router and report `skipped` when their
module did not change, so requiring them would couple branch protection to routing for no
gain.

**Those nine names only exist where `ci.yml` runs, and since 2026-11-15 it runs on
`main` alone** (`push: branches: [main]`, `pull_request: branches: [main]`). `develop`
still has them configured as required, so a PR targeting `develop` today would sit on
"Expected — waiting for status" forever with nothing explaining why. Measured 2026-11-16:
no open PR targets `develop`, which is the only reason that is latent rather than broken.
If `develop` is ever needed again, either drop its required-checks to a set something
actually emits on it, or add `develop` back to `ci.yml`'s triggers — do not re-apply
`apply-branch-protection.sh develop` as it stands.

The inconsistency this page used to record — `main` protected by five `ci-optimized.yml`
contexts while `ci.yml`'s nine were required nowhere — was resolved on 2026-11-29 by
requiring **both sets** on `main`, which is what `@main` in `required-checks.txt` declares.
Two branch protections naming different workflows was the symptom; the disease was that
nothing compared the declared list with the enforced one, and that is now a CI step.

| Setting | Value | Why |
|---|---|---|
| `enforce_admins` | **false** | Required checks block **direct pushes**, and the checks only run *after* a push lands. With admins enforced, the standing "rebase, one fast-forward `git push origin HEAD:develop`" workflow becomes impossible and every change would need a PR. Admins keep the bypass; the gate still applies to PRs and to everyone else. |
| `strict` | **false** | "Require branches to be up to date before merging" forces a rebase every time the base moves. `develop` moves several times an hour, so strict would mean a PR is rarely mergeable without a race. |
| `required_pull_request_reviews` | **none** | Not a status gate. Adding it would block the owner's own workflow — do it deliberately, not as a side effect. |
| force pushes / deletions | blocked | — |

### Two ways this configuration bites, both silent

- **`ci.yml`'s `pull_request` trigger must never regain `paths-ignore`.** GitHub
  reports a path-*skipped* required check as perpetually *"Expected — waiting for
  status"*, not as passed, so a docs-only PR would never start the workflow and
  could never merge. This is why the `paths-ignore` was removed from
  `pull_request` (it is still on `push`, where docs-only changes cost nothing).
- **Renaming a required job blocks every PR and every deploy.** Protection matches the
  check-run name exactly; the old context simply never reports again.
  `scripts/ci/test-changed-modules.py` asserts every name in `required-checks.txt` still
  exists as a reported check-run in `ci.yml` **or** `ci-optimized.yml`, *and* that its
  workflow actually starts PRs on the branch that requires it — so both a rename and a
  context filed under a branch that cannot report it fail CI loudly instead of hanging
  merges (and `release-gates.py`, which waits on the same list) silently. After any
  rename: update `required-checks.txt`, then re-run the apply script for each gated
  branch.

> Check-run names are `"<caller job name> / <job id inside the reusable>"` for
> reusable-workflow calls, and just the job's `name:` for inline jobs. You cannot
> require a *workflow* — only its checks.

## Reading the enforcement back: `scripts/ci/check-branch-protection.py`

The apply script WRITEs the declared set; nothing used to read it back. That asymmetry is
why `main`'s enforced set and its declaration disagreed until the 2026-11-29 apply — the
file has carried 14 `@main` contexts since #1063 (2026-11-18) and GitHub required five of
them (AUD-TEST-003's "main merges previously ran with no required gate at all" is the same
failure at an earlier point). Nothing here asked, which is the point:
`test-changed-modules.py` proves a declared name *can* report, and `release-gates.py` proves
the required names *did* go green — neither asks GitHub which contexts it actually requires.
So a merge that "passed all checks" could have been decided by five lanes while the other
nine were decoration.

`python3 scripts/ci/check-branch-protection.py` asks, for every `@<branch>` section in
`.github/required-checks.txt`, for `required_status_checks.contexts` on that branch, and
treats these as separate findings:

| GitHub's answer | Report | Exit |
|---|---|---|
| set equals the declared set | `status=ok` | 0 |
| declared but not enforced | `status=DRIFT` + each context named | 1 |
| enforced but not declared | `status=DRIFT` + each context named | 1 |
| an empty list | `status=UNPROTECTED` — GitHub answered, the branch has no gate | 1 |
| refused, and this token has no repo admin | `status=NOT_AUTHORISED`, a plain note | 0, or 1 with `--strict` |
| refused, and this token claims repo admin | `status=unreadable` + `::warning::` | 0, or 1 with `--strict` |

Three deliberate choices:

- **Order is not drift.** The file's order is the apply script's business; GitHub compares
  membership. `compare()` diffs sets, so tidying the list cannot redden the lane. The
  converse is pinned in the harness: an empty enforced set stays `readable`, because
  collapsing it into "could not read" is how an unprotected branch gets reported as merely
  unchecked and the gate disappears twice.
- **The two refusals are different news, so they print differently.** Who is asking is settled
  by `GET /repos/{repo}` → `.permissions.admin`, the same predicate GitHub applies to the
  protection endpoint, and it is asked once per run rather than once per branch. Without repo
  admin the read is unavailable *by design*, so it is a note: an always-amber required lane is
  an always-ignored lane. With repo admin a refusal IS news, and it stays amber even off
  `--strict`, because drift could be hiding behind it.
- **`administration` is not a permission scope, so no CI token can read this.** Granting it is
  not unavailable — it does not exist. Writing `administration: read` in a job's `permissions:`
  does not fail that step: GitHub refuses the whole *file*, the run comes up with zero jobs, no
  check-run and no annotation, and every required context from that workflow stops reporting.
  Measured 2026-11-29 on the commit that first added this read-back; the accepted scope list and
  the audit are in `scripts/ci/workflow-schema.py`. So the step reads
  `GH_TOKEN: ${{ secrets.BRANCH_PROTECTION_READ_TOKEN || github.token }}` — the same
  optional-privileged-token idiom as `adr-assign.yml`'s `ADR_ASSIGN_TOKEN`. With no such secret
  the lane states NOT_AUTHORISED; add a read-only maintainer secret and the read-back becomes
  real without touching the workflow. Until then the authoritative read is a human one:
  `python3 scripts/ci/check-branch-protection.py` from a shell whose `gh` is a repo admin.

`scripts/ci/test-branch-protection-check.py` pins all of the above against stubbed reads and
asserts the wiring **structurally** — it parses `ci.yml` with `yaml.safe_load` and checks the
job's `permissions` map against GitHub's accepted scopes, that the job is one of the enforced
contexts, that the step really runs the script, and that the read step carries a token and does
*not* carry `--strict`. Substring greps were the first draft and were mutation-proven to pass
with the grant deleted, because the job's own comment contains the phrase. Both I/O seams
(`fetch` and the admin `probe`) are injected, so the harness makes no network calls.

## Still-proposed extras for `main` (never applied)

`main` is protected today — the 14 contexts in the table at the top, all of them
`ci.yml`/`ci-optimized.yml` jobs — so this is no longer a proposal for an unprotected
branch, it is the list of *additional* rules that were never applied. One caveat before
using any name below: several of them do not exist as check-runs anymore (`secrets (no client-exposed secrets)`, `CodeQL (go)`,
`gitleaks (secret scan)`, `trivy (filesystem — deps + IaC misconfig)`). That ground is now
covered by the live `secrets-scan` context, `hygiene (client secrets + live-DB test gate +
migration versions)` and `workflows (actionlint)`. Re-derive any check name from a real
PR's checks list before requiring it — a name that never reports hangs every PR on
"Expected", which is the failure `test-changed-modules.py` exists to catch.

- Require a pull request before merging; **≥ 1 approval**.
- **Require review from Code Owners** (activates `.github/CODEOWNERS`).
- Dismiss stale approvals on new commits.
- **Require status checks to pass** (and be up to date) before merging:
  - `frontend-web (regression + money + contract + tsc + lint)`
  - `frontend-admin (type-check)`
  - `backend (go build + vet)`
  - `openapi (validate all contracts)`
  - `migrations (additive-only guard)`
  - `secrets (no client-exposed secrets)`
  - `CodeQL (go)`, `CodeQL (javascript-typescript)`
  - `govulncheck (Go)`, `gitleaks (secret scan)`, `trivy (filesystem — deps + IaC misconfig)`
- Require **linear history**; require **conversation resolution**.
- Block **force pushes** and **deletions**.
- Include administrators (no bypass).
- Recommended: require **signed commits**.

Also enable, at the repo/org level (Settings → Code security):
- **Secret scanning** + **push protection**.
- **Dependabot alerts** + security updates (config in `.github/dependabot.yml`).
- **CodeQL default/advanced** (this repo uses advanced via `security.yml`).

## Apply via `gh` (admin)

```bash
# Requires: gh auth login (as an admin of the repo)
OWNER=paymax2022          # TODO(you): confirm canonical org
REPO=spotlight-latest     # TODO(you): confirm canonical repo

gh api -X PUT "repos/$OWNER/$REPO/branches/main/protection" \
  -H "Accept: application/vnd.github+json" \
  -f "required_pull_request_reviews[required_approving_review_count]=1" \
  -F "required_pull_request_reviews[require_code_owner_reviews]=true" \
  -F "required_pull_request_reviews[dismiss_stale_reviews]=true" \
  -F "required_status_checks[strict]=true" \
  -f "required_status_checks[contexts][]=frontend-web (regression + money + contract + tsc + lint)" \
  -f "required_status_checks[contexts][]=frontend-admin (type-check)" \
  -f "required_status_checks[contexts][]=backend (go build + vet)" \
  -f "required_status_checks[contexts][]=openapi (validate all contracts)" \
  -f "required_status_checks[contexts][]=migrations (additive-only guard)" \
  -f "required_status_checks[contexts][]=secrets (no client-exposed secrets)" \
  -F "enforce_admins=true" \
  -F "required_linear_history=true" \
  -F "allow_force_pushes=false" \
  -F "allow_deletions=false" \
  -F "required_conversation_resolution=true" \
  -F "restrictions=null"
```

> The exact check names must match the job `name:` values GitHub reports. After the
> first `security.yml` run, add the CodeQL/govulncheck/gitleaks/trivy contexts too
> (their names appear in the PR checks list once they've run at least once).

## GitHub Environments (for deploy)

The environments the release chain names are `development`, `staging` and
`production` — declared by `release.yml`'s deploy jobs and, for the database apply, by
`_reusable-db-apply.yml`'s `environment: ${{ inputs.target }}`. `deploy.yml` uses its own
`staging`/`production` gate for the Cloud Run lane.

**No environment on the release path may have required reviewers.** Measured 2026-11-16:
`development`, `staging`, `production` and the legacy capital-`Production` all report
`reviewers: 0`, no wait timer, `can_admins_bypass: true`. The `Production` environment's two
required reviewers (`spec-ng`, `TheBraveByte`) were removed on 2026-11-15 (~16:34Z) — that
removal *is* the removal of the last human gate on a production release.

This is not cosmetic. A reusable-workflow job that declares `environment:` inherits that
environment's protection rules, so re-adding a reviewer to `production` would silently
re-gate `release.yml`'s automatic `db push` on every release — the chain would park at a
gate nobody is told to look at and read like a hang.

Rollback (only if you mean to re-gate every automatic production apply as well — this is a
PUT to a shared branch-protection surface, so it is a deliberate, reviewed action):

```bash
gh api -X PUT repos/paymax2022/spotlight-latest1/environments/Production --input - <<'JSON'
{"wait_timer":0,"prevent_self_review":false,"can_admins_bypass":true,
 "reviewers":[{"type":"User","id":18039055},{"type":"User","id":59900242}]}
JSON
```

Store per-env values as Environment secrets/variables — never in the repo, image, or logs.
Currently only `production` holds an environment secret (`SUPABASE_DB_PASSWORD`, which
overrides the repo-level copy of the same name for jobs in that environment); everything
else the chain reads is repo-level. `staging-Old` is not a GitHub environment — it 404s, and
survives only as a Railway environment name.

## Activation variables (deploys are OFF until set)

Deploy workflows **skip** (grey, not red) until you opt in with a repository/Environment
**variable**. This keeps checks green before the cloud accounts are wired:

| Workflow | Activate with variable | Plus secrets |
|---|---|---|
| `deploy.yml` (Cloud Run) | `GCP_PROJECT_ID` (+ `GCP_REGION`, `GCP_ARTIFACT_REGISTRY`) | `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOY_SERVICE_ACCOUNT` |
| `release.yml` (Railway, all three environments) | `RAILWAY_DEPLOY_ENABLED=true` — the ONLY brake. Set it to anything else and the chain stops at its first job. Nothing else has to be typed, dispatched, or approved. | `RAILWAY_TOKEN_DEVELOPMENT`, `RAILWAY_TOKEN_STAGING`, `RAILWAY_TOKEN_PRODUCTION` |
| `db-migrate.yml` + `release.yml` (Supabase apply) | `DB_MIGRATE_ENABLED=true` (production), `DB_MIGRATE_STAGING_ENABLED=true` (staging) — each environment's apply is gated on its own variable, so one can be disabled without touching the other | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_ID`, `SUPABASE_STAGING_PROJECT_ID`, and `SUPABASE_DB_PASSWORD` / `SUPABASE_STAGING_DB_PASSWORD` |
| `deploy-cpanel.yml` (Namecheap cPanel) | `CPANEL_DEPLOY_ENABLED=true` | see the workflow header |
| `mobile-eas.yml` (EAS) | `EAS_ENABLED=true` — never set on this repo; activation is `docs/devops/mobile-eas-release.md` | `EXPO_TOKEN` |

> **Retired 2026-08-13:** `deploy-web.yml` (Vercel) was deleted — see
> [ADR-027](../adr/ADR-027-deploy-target-cloud-run.md). It had never produced a successful run:
> a `matrix` expression in its workflow-level `concurrency.group` is not a valid context there,
> so every push created a jobless startup-failure run (198 of them) regardless of its
> `workflow_dispatch`-only trigger. The `VERCEL_*` secrets and `VERCEL_DEPLOY_ENABLED` are no
> longer read by any workflow. Recoverable from git history if Vercel is ever revived.

`security.yml` scans run **advisory** (report, don't block) during launch — flip the
`continue-on-error` flags to blocking once the dependency/secret backlog is clean.

## One pipeline per push

`ci.yml` is the only workflow a push or PR starts. The 14 per-module lanes
(`doctor-ci.yml`, `top5-ci.yml`, …) have no `push:`/`pull_request:` trigger of their
own — they are `workflow_call` reusables, invoked by `ci.yml` only when the change
touches them, so their jobs report inside that single run.

Routing lives in **one** place: `.github/module-filters.json`, read by
`scripts/ci/changed-modules.py`. Previously each lane repeated its path list under
both triggers — two hand-synced copies per lane, with nothing detecting drift.

Two properties worth keeping when editing this:

- **Fail-open.** If the changed-file set cannot be established (shallow clone,
  force-push, new branch, `workflow_dispatch`), *every* lane is selected. A gate
  that silently skips itself is worse than one that runs too much.
- **Fail-closed on bad config.** A malformed filter file aborts the run rather than
  routing to nothing. Brace patterns are rejected outright — GitHub does not expand
  them, so `{a,b}/**` silently matches nothing (see PR #115).

`scripts/ci/test-changed-modules.py` runs in the hygiene job and pins the glob
semantics, the fail-open path, that every filter set has a caller job, and that
`ci.yml` stays within GitHub's limit of **20 unique reusable workflows per caller**
(it currently uses 19 — one slot left, so a 15th lane needs a rethink, not a
one-line addition).

> Adding a module lane means: add its paths to `module-filters.json`, add a
> `changes` output, and add a gated `uses:` job in `ci.yml`. The test fails if you
> do only some of those.

## Keeping workflows startup-clean

`ci.yml` runs an **actionlint** job (`workflows (actionlint)`) over `.github/workflows/**`.
It exists because a workflow-level validation error — an invalid context in `concurrency`,
`permissions`, or `on` — produces a run with **zero jobs**, **no check-run and no annotation**.
Nothing in the PR UI explains the red X, so the failure can persist unnoticed. Statically
linting the files is the only pre-merge signal for that class.
