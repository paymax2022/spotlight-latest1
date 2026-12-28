#!/usr/bin/env bash
# Make a repository structurally incapable of generating a GitHub invoice.
#
# DRY RUN by default: it prints every call it would make. Nothing is written
# until you re-run with --apply.
#
# Credentials: every write below is a repository-admin or owner-admin call. With
# the token this investigation used (`gh api user` -> specng-patrick, scopes
# gist/repo/read:org/workflow) the repo reads fine and the writes answer 403/404,
# which is the expected shape of "right calls, wrong identity", not of a broken
# route. Run it as the account that owns the repository, or grant this one admin
# on it first. `spotlightng` is a personal account (measured:
# `gh api repos/spotlightng/spotlight -q .owner.type` -> "User"), so it has no
# org-admin surface at all — see step 6 for what that removes.
#
#   REPO=spotlightng/spotlight ./bootstrap.sh                 # read-only dry run
#   REPO=spotlightng/spotlight ./bootstrap.sh --apply
#   REPO=... MIRROR=paymax2022/spotlight-latest ./bootstrap.sh --apply   # + step 5
#
# Order matters: settings before protection, protection before the first push,
# so no commit ever lands on a branch whose checks cannot vote.
set -euo pipefail

REPO="${REPO:?set REPO=owner/name}"
MIRROR="${MIRROR:-}"
APPLY=0
[ "${1:-}" = "--apply" ] && APPLY=1

say() { printf '%s\n' "$*"; }
run() {
  if [ "$APPLY" = 1 ]; then eval "$*"; else say "DRY  $*"; fi
}

# Use the repo-scoped REST prefix for both owner/org-shaped names.
P="repos/${REPO}"

say "== 0. preconditions ===================================================="
run "gh api user -q .login"                                  # who is acting
run "gh api ${P} -q '\"visibility=\\(.visibility) private=\\(.private) owner_type=\\(.owner.type) admin=\\(.permissions.admin) push=\\(.permissions.push)\"'"
say "  owner_type decides step 6 (an Organization has /orgs/<owner>/settings/billing/*;"
say "  a User has no budgets route at all) and admin decides everything else here."
say "  Measured on spotlightng/spotlight with the investigation token:"
say "    owner_type=User admin=false push=false  ->  the push and every write below 403s."

say
say "== 1. the metered surfaces are switched off at the source ==============="
# 1a. Only an explicit allowlist of actions may run, and every ref must be a
#     full commit SHA. Field names verified against docs.github.com REST on
#     2026-12-27: allowed_actions is one of all | local_only | selected — "local"
#     is NOT a value, and "local_only" would break these workflows because it
#     forbids actions/checkout too.
run "gh api -X PUT ${P}/actions/permissions -f allowed_actions=selected -f sha_pinning_required=true"
# 1b. The allowlist itself (GET returns 409 while allowed_actions=all, so read it
#     back only after 1a). patterns_allowed takes owner/repo or owner/repo@ref.
#     This is exactly the inventory used by tools/free-github/workflows/*.yml —
#     adding an action means adding a line here, which is the point.
run "gh api -X PUT ${P}/actions/permissions/selected-actions \
  -F github_owned_allowed=true -F verified_allowed=false \
  -f 'patterns_allowed[]=actions/*' \
  -f 'patterns_allowed[]=github/codeql-action@107d1bed955603d0450c957e04541fd3660ec063' \
  -f 'patterns_allowed[]=gitleaks/gitleaks-action@ff98106e4c7b2bc287b24eaf42907196329070c7' \
  -f 'patterns_allowed[]=aquasecurity/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25'"
# 1c. Least privilege for GITHUB_TOKEN. The current repo is default_workflow_permissions=write,
#     which lets any workflow push a commit or approve its own PR.
run "gh api -X PATCH ${P}/actions/permissions/workflow -f default_workflow_permissions=read -f can_approve_pull_request_reviews=false"
# 1d. Storage is metered at 500 MB (artifacts, 90-day default retention) /
#     10 GB (cache) on the free plan. There is no documented REST route for the
#     repo default, so it is a UI setting; per-upload retention is set in the
#     workflow with `retention-days` (see ci.yml — nothing uploads unless a lane
#     failed). Measured on the current repo: 1 artifact, 8.01 GB of cache.
say "  UI: Settings -> Actions -> General -> 'Retention period for workflow run logs/artifacts' = 1 day"
say "  UI: cache retention ('Remove older cache entries' policy) — the repo-level"
say "      GET /actions/cache/usage-policy returned 404 for the investigation token"
say "      because it needs admin rights on the repo, so read it after this runs."

say
say "== 2. one path-filter source of truth ==================================="
# Merge tools/free-github/module-filters.planes.json into .github/module-filters.json,
# dropping keys that start with '_'. Do NOT let a second copy of these lists live
# in a workflow file: two sources drift, and the drift shows up as a green lane
# that tested nothing.
run "python3 - <<'PY'
import json,os
# The plane list lives in THIS tool directory, not next to the filter file: a
# second copy under .github/ is a second source, and two sources drift.
f='.github/module-filters.json'; n='tools/free-github/module-filters.planes.json'
d=json.load(open(f)) if os.path.exists(f) else {}
add={k:v for k,v in json.load(open(n)).items() if not k.startswith('_')}
missing={k:v for k,v in add.items() if k not in d}
d.update(missing)
# Insertion order is kept and the file ends with a newline, so re-running this step
# on a repo that is already plane-only writes a byte-identical file. A merge that
# reformats on every run makes the "did bootstrap change anything?" diff useless.
open('/tmp/module-filters.merged.json','w').write(json.dumps(d, indent=2)+"\n")
print('merged keys:', sorted(d))
print('added:', sorted(missing) or 'none — the filter file is already plane-only')
PY"
say "  then commit /tmp/module-filters.merged.json -> .github/module-filters.json by hand"
say "  (the plane KEYS must match the outputs: block of ci.yml's \`changes\` job, which is"
say "   pinned by scripts/ci/test-changed-modules.py — an unwired key is dead config.)"

say
say "== 3. install the free-tier workflows ====================================="
# tools/free-github/actionlint.yaml is not decoration. ci.yml's hygiene lane runs
# actionlint with NO file arguments, and the label allowlist it needs for
# `ubuntu-slim` is only read from .github/actionlint.yaml — without it the lane
# goes red on a label GitHub accepts, which is precisely the advisory false
# negative that made this repo's merge gate ignorable.
run "mkdir -p .github/workflows \
  && cp tools/free-github/workflows/{ci,release,security,hygiene}.yml .github/workflows/ \
  && cp tools/free-github/actionlint.yaml .github/actionlint.yaml"
# Three measured traps (actionlint v1.7.12, 2026-12-27) make the obvious lint call
# wrong: a DIRECTORY argument dies with "is a directory" (rc 3); FILE arguments skip
# .github/actionlint.yaml, so the label allowlist is silently ignored; and `-color`
# is a boolean flag, so `-color=never` is a parse error (the negation is -no-color).
# Bare invocation from the repo root discovers .github/workflows/ AND reads the config.
run "if command -v actionlint >/dev/null 2>&1; then actionlint -no-color; else echo '  actionlint absent here; CI runs the pinned v1.7.12 (go install github.com/rhysd/actionlint/cmd/actionlint@v1.7.12)'; fi"
# The tracked .githooks/pre-push is the only place the workflow-schema check can run
# BEFORE a push, and a tracked hooks directory is inert until a clone points at it
# (measured on the old checkout: core.hooksPath named .git/hooks and no pre-push was
# installed there, so the guard never fired). Per-clone config, so it belongs here.
run "git config core.hooksPath .githooks && bash -n .githooks/pre-push && echo 'hooks wired'"

say
say "== 3b. GitHub environments: one home per RAILWAY_TOKEN ===================="
# release.yml's ship leg is `environment: <name>`, so the deploy credential exists
# once per environment instead of three times in a workflow file. Creating them
# before the first dispatch also turns a bad `environment:` choice into an error at
# dispatch time rather than a deploy that silently picks up nothing.
for env_name in development staging production; do
  run "gh api -X PUT ${P}/environments/${env_name}"
done
# Secrets are write-only over the REST API — GET returns 404 whether or not a secret
# is set, and there is no copy route — so no script can migrate them, and printing a
# value would defeat the point. Exactly one name is read by the free-tier workflows:
say "    gh secret set RAILWAY_TOKEN --env development   # stdin prompt, echoes nothing"
say "    gh secret set RAILWAY_TOKEN --env staging"
say "    gh secret set RAILWAY_TOKEN --env production"
say "  Everything else uses github.token (security.yml:53, hygiene.yml:39/46/51/58)."
say "  Optional, and only if the weekly meter readout should show numbers rather than"
say "  a warning: hygiene.yml's billing step falls back to github.token when this is"
say "  absent, and a workflow token cannot read any billing route."
say "    gh secret set FREE_GUARD_PAT   # a token of the OWNER account, `user` scope for a"
say "                                   # personal account or admin:org/read:billing for an org"
say "  Do NOT bulk-copy the old repo's secret list: a credential whose consumer no longer"
say "  exists is still a leakable credential. Add a name back when a workflow in"
say "  tools/free-github/workflows/ actually reads it."

say
say "== 4. branch protection: exactly one required context ==================="
# The replaced repo requires 14 contexts. Every one of them is a way for an
# unrelated red to stop a release; one aggregate verdict removes that class.
# required_status_checks.contexts = ["ci verdict"] (the job name in ci.yml).
run "gh api -X PUT ${P}/branches/main/protection \
  -f required_status_checks[strict]=true \
  -F 'required_status_checks[contexts][]=ci verdict' \
  -f required_pull_request_reviews[required_approving_review_count]=0 \
  -f enforce_admins=false \
  -f required_linear_history=false \
  -f allow_force_pushes=false \
  -f required_conversation_resolution=true"
say "  (enforce_admins=false is deliberate: an admin emergency push must survive a"
say "   locked Actions plane. allow_force_pushes stays false — main is the deploy audit trail.)"

say
say "== 5. the private mirror must not be able to bill ======================="
# Private GitHub-hosted minutes are the ONLY thing that draws the included credit,
# and they are what produced the payable invoice behind the current lock.
# Measured: spotlight-latest burned exactly 2,000 min in July and its CI legs are
# red on their own defects; only deploy-cpanel.yml ever succeeded there.
if [ -n "$MIRROR" ]; then
  run "gh api -X PUT repos/${MIRROR}/actions/permissions -f enabled=false"
  say "  mirror Actions disabled: the cPanel publish moves to release.yml (public repo, or a self-hosted runner)"
fi

say
say "== 6. budgets: alert, never block ======================================="
# A $0 budget with prevent_further_usage=true is a hard stop on the API surface —
# that is the setting behind the current lock. Keep every budget alert-only so a
# surprise can never be the thing that freezes shipping; the real protection is
# that metered usage is structurally zero.
#
# Measured route availability (docs.github.com/rest/billing/budgets, 2026-12-27, and
# a live 404 with the generic docs URL from users/<login>/settings/billing/budgets):
# budgets exist for ORGANIZATIONS and ENTERPRISES only. There is no user-scope
# budgets route to script, so on a personal account this step is UI work:
#   github.com/settings/billing -> Actions -> set a monthly budget, alert only.
# Do not set it to $0. Contrast /settings/billing/usage, which DOES exist for a user
# (docs.github.com/rest/billing/usage#get-billing-usage-report-for-a-user) and returns
# 404 for this token only because it needs the owner's own `user`-scoped token.
run "gh api orgs/${REPO%%/*}/settings/billing/budgets 2>/dev/null || say '  (no org budgets for this identity — expected when the owner is a User account; do it in the UI)'"
say "  Budgets that DO exist are read here; the dangerous field is prevent_further_usage:"
say "    gh api orgs/ORG/settings/billing/budgets -q '.budgets[]|{sku:.budget_product_sku,amount:.budget_amount,prevent:.prevent_further_usage}'"
say "  (measured on paymax2022: actions/codespaces/packages amount=0 prevent=false,"
say "   git_lfs amount=0 prevent=TRUE — a true there is a hard stop, not an alert.)"

say
say "== 7. self-hosted lane (optional, and the only true billing firewall) ===="
say "  Register a runner on a host you already pay for (a Railway service or the"
say "  cPanel VPS). Get a one-time registration token, then install:"
say "    gh api -X POST ${P}/actions/runners/registration-token -q .token"
say "    # on the host: download actions-runner-linux-x64-<ver>.tar.gz from"
say "    # https://github.com/actions/runner/releases , ./config.sh --url https://github.com/${REPO} --token <T> --labels paymax --unattended, ./run.sh (or svc.sh install)"
say "  Then verify the ONE claim this design depends on: a job on a self-hosted"
say "  runner must execute while the account is billing-locked. Test it now — the"
say "  lock is live today, so the experiment costs nothing. A workflow with"
say "  runs-on: [self-hosted, linux, paymax] and one echo step is the whole test."
say
say "  release.yml picks its runner from a repository VARIABLE, so adopting the runner"
say "  is one command and no workflow edit (an unset variable reads as the empty"
say "  string and the job falls back to a GitHub-hosted runner, which is unmetered on"
say "  a public repository — tools/free-github/README.md §2):"
say "    gh variable set SHIP_RUNNER --body '[\"self-hosted\",\"linux\",\"paymax\"]'"
say "    gh variable delete SHIP_RUNNER        # back to GitHub-hosted"
run "gh api ${P}/actions/variables 2>/dev/null || true   # readback: [] before the first set"

say
say "== 8. what to confirm by hand after the push ============================"
cat <<'EOF'
  gh api REPO/actions/permissions                     -> allowed_actions=selected sha_pinning_required=true
  gh api REPO/actions/permissions/selected-actions    -> github_owned_allowed=true, 4 patterns_allowed
  gh api REPO/actions/permissions/workflow            -> default_workflow_permissions=read
  gh api REPO/branches/main/protection -q .required_status_checks.contexts   -> ["ci verdict"]
  gh api REPO/actions/workflows                       -> exactly 4 files
  gh api REPO/environments                            -> development, staging, production
  gh api REPO/actions/variables                       -> [] until SHIP_RUNNER is set on purpose
  test -f .github/actionlint.yaml                     -> present, or the hygiene lane fails on ubuntu-slim
  gh api "orgs/ORG/settings/billing/usage" -q '[.usageItems[]|select(.sku|test("Actions"))|{date,quantity,netAmount}]'  -> netAmount always 0
  (a User-owned repository: same read via "users/LOGIN/settings/billing/usage", which
   needs that account's own token with the `user` scope; free_guard.py picks the route
   from the owner type, and hygiene.yml reads it when FREE_GUARD_PAT is set)
EOF
say "  Zero-cost execution proof for all of the above: dispatch the hygiene plane"
say "  (workflow_dispatch on hygiene.yml). One job, a 10-minute ceiling, and on a"
say "  public repository GitHub-hosted minutes are unmetered — so a green run there"
say "  shows the org, the settings, the runner allowlist and the classifier all work"
say "  without spending anything."

[ "$APPLY" = 1 ] && say "applied" || say "dry run only — add --apply to change anything"
