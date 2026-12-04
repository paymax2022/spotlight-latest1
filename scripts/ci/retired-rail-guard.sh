#!/usr/bin/env bash
# retired-rail-guard.sh — refuse to hand-upload a tree that still contains a money rail
# this repository has retired.
#
# WHY THIS EXISTS
# docs/e2e/results/prod-payment-verification-2026-12-02.md, D13 and §7.18, measured
# 2026-12-04 ~04:45Z:
#   * `git grep -il monnify` over backend/ returns 15 files on origin/prod and 0 on origin/main as of
#     2026-12-04 ~04:45Z — today main reports 2, and both are #1258's own provider_guard_test.go and a
#     comment in decision.go, i.e. code that REJECTS the rail. The prod lineage still registers it in the
#     disbursement registry (internal/app/finance_routes.go:279) and still serves
#     POST /api/webhooks/monnify/go (:941-950), and it still carries 12 maplerad files.
#   * Production ships main (release.yml triggers on push:[main] and resolves refs/heads/main),
#     so that lineage is a latent hazard, not a live one.
#   * The door next to it is ops-railway-upload.yml: workflow_dispatch, `inputs.sha`
#     validated for LENGTH only, checked out verbatim, uploaded to the chosen environment.
#     Any SHA — including a `prod` SHA — reaches production behind one confirm string.
#
# WHY THE RULE IS CONTENT, NOT ANCESTRY
# Ancestry is the obvious check and it is wrong here. The 2026-11-30 history purge (docs/runbooks/
# SECRET-ROTATION.md Step 2) rewrote every published ref, so legitimately deployed SHAs are not
# ancestors of main today: merge-base --is-ancestor f3407986d origin/main exits non-zero, and
# f3407986d / 1002ec24e are this lane's own two most recent SUCCESSFUL production uploads.
# A lineage guard would reject the rollbacks this file exists to perform. The tree itself is the
# only durable fact, so this script reads the tree.
#
# WHY AN OVERRIDE EXISTS INSTEAD OF A HARD REFUSAL
# Measured with the rule below (git archive + this script, not a word grep): f3407986d (2026-11-23) carries
# 1 retired path + 2 wiring lines, b9c21b534 (2026-11-21) 4 + 3, origin/prod 4 + 3, origin/main 0 + 0.
# So a rule that only refuses would make every pre-2026-12-02 main SHA unshippable — and rolling back to a
# known-good older build is the lane's stated purpose. The default is therefore refuse, and
# ALLOW_PRE_REMOVAL_TREE=true turns that into a loud, logged warning. Two deliberate inputs (the typed
# confirm plus this flag) stay between the operator and a production tree that contains a dead rail; one
# accidental paste does not.
#
# WHY THE RULE IS SCOPED TO THE UPLOADED SERVICE
# `railway up "$SERVICE" --path-as-root --no-gitignore` ships one directory, not the repo, so the only
# question the gate may ask is whether THAT directory carries the rail. The first draft of this script asked
# it of the whole tree, which would have refused both of the lane's two recorded successful production
# uploads — run 45178191329 and 45022257571, each `frontend-web -> production` from a pre-removal SHA whose
# backend/ does contain the adapter. Those Go bytes never left the runner.
#
# The asymmetry is deliberate, and so is the "informational" answer for the frontend planes. Measured
# 2026-12-04 ~05:10Z with `git grep -il monnify` per directory:
#   origin/main   backend=2  frontend-web=4  frontend-admin=3   (all inert: 1 comment, 1 rejection test —
#                 #1258's own provider_guard_test.go — plus read-only legacy unions, route comments, and
#                 two specs that assert the value is REJECTED)
#   origin/prod   backend=15 frontend-web=1  frontend-admin=5   (the executable rail: adapter, registry
#                 wiring, webhook mount, config fields, .env.example)
# A content rule cannot separate "the app may still DISPLAY provider='monnify' on a legacy row" from a bug,
# because main keeps that union on purpose (frontend-web/src/features/voting/payment-provider.ts:41,
# commented "Read only"; frontend-admin renders it through statusBadge.tsx:25). On prod the same name also
# appears in fixture arrays and in a filter <select> (app/admin/finance/transfers/page.tsx:21 rendered at
# :91) — never in a payout request builder. So refusing a frontend upload would block correct builds on both
# lineages. The gate therefore enforces on service=backend and reports, without a verdict, on the others.
#
# USAGE
#   retired-rail-guard.sh --environment <development|staging|production>
#                         [--service <backend|frontend-web|frontend-admin|mobile-app>] [--root <dir>]
#   ALLOW_PRE_REMOVAL_TREE=true  optional, production only
#   --service omitted = unscoped, i.e. the backend rule still applies (fail closed).
#
# EXIT CODES
#   0  clean tree, or a retired rail outside the uploaded service, or a retired tree on a non-production
#      environment, or a production retired tree with the override set — in the last three cases a warning
#      is printed
#   1  production environment, backend upload, retired rail present, no override (fail closed)
#   2  usage error, or the audit could not run (unknown environment or service, unreadable root).
#      2 is deliberately distinct from 0: a broken probe must not read as a clean tree.
#
# Pinned by scripts/ci/test-retired-rail-guard.sh, which runs in the required
# "hygiene (client secrets + live-DB test gate + migration versions)" lane and asserts
# every rule above in both directions, plus the real-history counts named here.

set -uo pipefail

ENVIRONMENT=""
SERVICE=""
ROOT="."
OVERRIDE="${ALLOW_PRE_REMOVAL_TREE:-false}"

usage() {
  printf 'usage: %s --environment <development|staging|production> [--service <backend|frontend-web|frontend-admin|mobile-app>] [--root <dir>]\n' "$0" >&2
  printf '       ALLOW_PRE_REMOVAL_TREE=true to ship a retired tree to production anyway\n' >&2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --environment) ENVIRONMENT="${2:-}"; shift 2 ;;
    --service) SERVICE="${2:-}"; shift 2 ;;
    --root) ROOT="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 2 ;;
    *) printf 'retired-rail-guard: unknown argument %s\n' "$1" >&2; usage; exit 2 ;;
  esac
done

case "$ENVIRONMENT" in
  development|staging|production) ;;
  *) printf 'retired-rail-guard: --environment must be development|staging|production, got "%s"\n' "$ENVIRONMENT" >&2; exit 2 ;;
esac

# "" means the caller did not say, which is treated as the backend rule (fail closed) rather than as a
# free pass. An unknown service is an error, not a skip: a typo in that field must not disable the gate.
case "$SERVICE" in
  ""|backend|frontend-web|frontend-admin|mobile-app) ;;
  *) printf 'retired-rail-guard: --service must be backend|frontend-web|frontend-admin|mobile-app (or omitted), got "%s"\n' "$SERVICE" >&2; exit 2 ;;
esac

if [ ! -d "$ROOT" ]; then
  printf 'retired-rail-guard: root is not a directory: %s\n' "$ROOT" >&2
  exit 2
fi

# Directory-or-file paths whose mere existence means the tree predates the removal.
# monnify: #1224 (c6cc15ed6) deleted the adapter, #1256 (de0d6bad6) deleted the last remnant.
# maplerad: ADR-PR884, retired before this arc and still absent from main (0 files).
RETIRED_PATHS="backend/internal/provider/monnify
backend/internal/provider/maplerad
backend/internal/finance/maplerad
backend/internal/orchestration/adapters/maplerad.go"

# Wiring literals in files that exist on BOTH lineages, so path existence alone cannot see
# them: a tree can have the adapter deleted and the registry entry kept. Patterns are exact
# call shapes, verified to hit on origin/prod (finance_routes.go:279 and :949) and to be
# absent from origin/main (0 hits in backend/internal/app).
#
# The literal parens are escaped because grep -E treats "(" as a group opener: an unescaped
# pattern is an unbalanced-paren ERROR, not a non-match, and it silently reports zero hits.
# Measured on the first draft of this script against f3407986d, which does contain
# disbursement.NewLive("monnify", monnifyDisb) at finance_routes.go:282: it printed
# "0 retired wiring line(s)" and passed. The probe was broken, and a broken probe looks
# exactly like a clean tree. Pinned by test-retired-rail-guard.sh case 6.
RETIRED_WIRING='disbursement\.NewLive\("monnify"|webhooks\.NewMonnifyHandler|disbursement\.NewLive\("maplerad"|webhooks\.NewMapleradHandler'

found_paths=""
while IFS= read -r p; do
  [ -n "$p" ] || continue
  if [ -e "$ROOT/$p" ]; then
    found_paths="$found_paths$p
"
  fi
done <<EOF
$RETIRED_PATHS
EOF

path_count=0
if [ -n "$found_paths" ]; then
  path_count=$(printf '%s' "$found_paths" | grep -c .)
fi

# Content probe. grep exits 0 on match, 1 on "no match", >1 on error. Only 1 is a clean
# negative; >1 must exit 2, because "the probe broke" and "the tree is clean" otherwise
# print the same zero. `if ! cmd; then rc=$?` CANNOT capture it — the negation resets $? to
# 0 — so the status is read on its own line here.
wiring_hits=""
wiring_err=""
if [ -d "$ROOT/backend/internal/app" ]; then
  wiring_err=$(mktemp)
  wiring_hits=$(grep -rEn "$RETIRED_WIRING" "$ROOT/backend/internal/app" 2>"$wiring_err")
  grep_rc=$?
  if [ "$grep_rc" -gt 1 ]; then
    printf 'retired-rail-guard: content probe FAILED (grep rc=%s) — refusing to report clean\n' "$grep_rc" >&2
    sed 's#^#  grep: #' "$wiring_err" >&2
    rm -f "$wiring_err"
    exit 2
  fi
  rm -f "$wiring_err"
  if [ "$grep_rc" -eq 1 ]; then
    wiring_hits=""
  fi
fi

wiring_count=0
if [ -n "$wiring_hits" ]; then
  wiring_count=$(printf '%s\n' "$wiring_hits" | grep -c .)
fi

total=$((path_count + wiring_count))

printf 'retired-rail audit (root=%s environment=%s service=%s): %s retired path(s), %s retired wiring line(s)\n' \
  "$ROOT" "$ENVIRONMENT" "${SERVICE:-unscoped}" "$path_count" "$wiring_count"

if [ "$total" -eq 0 ]; then
  echo "retired-rail audit: clean — no monnify/maplerad adapter directory and no registry or webhook wiring"
  exit 0
fi

if [ -n "$found_paths" ]; then
  printf '%s' "$found_paths" | sed 's#^#  path: #'
fi
if [ -n "$wiring_hits" ]; then
  printf '%s\n' "$wiring_hits" | sed -e 's#^#  wiring: #' -e "s#$ROOT/##"
fi

# Scope: `railway up <service> --path-as-root` ships one directory. Everything above lives under
# backend/, so for any other service it is context, not the artifact. Warn rather than stay silent —
# the operator should still learn the lineage they picked carries a dead Go rail.
case "$SERVICE" in
  frontend-web|frontend-admin|mobile-app)
    echo "::warning::retired rail present in this tree's backend/ (paths=$path_count wiring=$wiring_count) but the upload is $SERVICE, which ships $SERVICE/ only — not refused. If the intent is to roll the Go backend back too, that is a separate service=backend run and it will need ALLOW_PRE_REMOVAL_TREE=true."
    echo "retired-rail audit: not applicable to service=$SERVICE (rule scopes to the uploaded directory)"
    exit 0
    ;;
esac

if [ "$ENVIRONMENT" != "production" ]; then
  echo "::warning::retired rail present in the tree for $ENVIRONMENT (paths=$path_count wiring=$wiring_count) — non-production, so not refused"
  exit 0
fi

if [ "$OVERRIDE" = "true" ]; then
  echo "::warning::ALLOW_PRE_REMOVAL_TREE=true — shipping $total retired rail location(s) to PRODUCTION. This tree predates #1224/#1256 (monnify) and ADR-PR884 (maplerad): it registers a disbursement provider with no adapter on main and serves POST /api/webhooks/monnify/go. Record why in the run title."
  echo "retired-rail audit: override accepted for production ($total location(s))"
  exit 0
fi

echo "::error::refusing to ship a tree that still contains retired money rails to production: $path_count path(s) and $wiring_count wiring line(s), listed above."
echo "This SHA predates the Monnify removal (#1224 c6cc15ed6, #1256 de0d6bad6) and/or the maplerad retirement (ADR-PR884)."
echo "Prefer a post-removal main SHA. If a pre-removal rollback is genuinely required, set ALLOW_PRE_REMOVAL_TREE=true and say why in the run title."
echo "Context: docs/e2e/results/prod-payment-verification-2026-12-02.md D13 / §7.18, and §7.18's note that an ancestry guard is NOT the fix (the lane's own successful uploads f3407986d, 1002ec24e are pre-purge and not ancestors of main)."
exit 1
