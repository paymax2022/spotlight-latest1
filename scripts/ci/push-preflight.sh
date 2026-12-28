#!/usr/bin/env bash
# push-preflight.sh — prove the COMMITS you are about to push compile, before they leave.
#
# WHY THIS EXISTS. The release train is this repo's only compile gate, so a tree that cannot
# build costs a runner start, a deploy queue — and because `migrate <env>` sits at the head of
# that chain, a half-release: train 50666034675 on 2026-12-20 shipped development and left
# staging and production undeployed. Some failures are visible in five seconds on a laptop and
# in twenty minutes in CI. This closes that gap.
#
# DOCTRINE 1 — build the pushed COMMIT, not the working tree. `git push` uploads commits, so an
# uncommitted local fix would read green here while GitHub still builds the broken tree. That is
# why .githooks/pre-push lints `git archive "$sha"` rather than the checkout; this script exports
# the target SHA into a throwaway detached worktree and builds THERE. A dirty tree is announced.
#
# DOCTRINE 2 — run CI's OWN commands, scoped to what the push touches. Each target below is
# quoted from the lane that enforces it (_reusable-go-verify.yml, _reusable-frontend-web.yml,
# ci.yml's frontend-admin and mobile jobs). A local check running a different command than CI
# proves nothing; a check that always runs everything gets switched off by the next person.
#
# DOCTRINE 3 — an unavailable tool is a NOTE, never a silent pass, and a green run states which
# gates it did NOT apply. A gate that quietly stopped detecting is worse than no gate.
#
# Usage:
#   scripts/ci/push-preflight.sh                        # upstream..HEAD, else main..HEAD
#   scripts/ci/push-preflight.sh --range <base>..<head>
#   scripts/ci/push-preflight.sh --sha <ref>            # that commit's own diff
#   scripts/ci/push-preflight.sh --files-from <file>    # explicit path list
#   echo backend/x | scripts/ci/push-preflight.sh --files-from -
#
# Environment:
#   PUSH_PREFLIGHT_ALL=1    run every target regardless of scope
#   PUSH_PREFLIGHT_QUICK=1  skip `npm run build` (next build) — keeps tsc, go build/vet, guards
#   PUSH_PREFLIGHT_LOCAL=1  build this checkout instead of the pushed commit's tree
# Each accepts any value except empty/0/false/no/off; `PUSH_PREFLIGHT_QUICK=0` means
# "do run next build", not "skip it".

set -uo pipefail

# Recursion depth. A behaviour test may itself invoke this gate (test-push-preflight.sh must,
# to prove the scoping), and that test can carry a `scripts/ci/…` path in its scope — which at
# depth 0 would re-enter the behaviour-test loop below and spawn an unbounded chain of builds
# from a single `git push`. App targets still run at every depth; only the test fan-out stops.
PREFLIGHT_DEPTH="${PUSH_PREFLIGHT_DEPTH:-0}"
export PUSH_PREFLIGHT_DEPTH=$((PREFLIGHT_DEPTH + 1))

cd "$(git rev-parse --show-toplevel)" || exit 2
REPO="$PWD"
RANGE=""
TARGET_SHA=""
FILES_FROM=""

while [ $# -gt 0 ]; do
  case "$1" in
    --range) RANGE="${2:-}"; shift 2 ;;
    --sha)   TARGET_SHA="${2:-}"; shift 2 ;;
    --files-from) FILES_FROM="${2:--}"; shift 2 ;;
    -h|--help) sed -n '2,42p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

pass=0; fail=0; skip=0
rows=()
record() { rows+=("$1|$2|$3"); }
skip_target() { echo "── $1: skipped — $2"; record "SKIP" "$1" "$2"; skip=$((skip+1)); }
# A knob is ON only when it holds something other than empty / 0 / false / no. Plain `[ -n "$X" ]`
# made `PUSH_PREFLIGHT_QUICK=0` SKIP next build — the exact inverse of what the line reads as, and
# found by test-push-preflight.sh's control run, where the "no QUICK" case passed QUICK=0.
on() { case "${1:-}" in ''|0|false|no|off) return 1 ;; *) return 0 ;; esac; }
applied() { on "${PUSH_PREFLIGHT_ALL:-}" || printf '%s\n' "$CHANGED" | grep -qE "^$1"; }

# ── resolve what changed ──────────────────────────────────────────────────────────
resolve() {
  if [ -n "$FILES_FROM" ]; then
    if [ "$FILES_FROM" = "-" ]; then CHANGED="$(cat)"; else CHANGED="$(cat "$FILES_FROM")"; fi
    TARGET_SHA="${TARGET_SHA:-HEAD}"
    return 0
  fi
  if [ -n "$RANGE" ]; then
    TARGET_SHA="${RANGE#*..}"
    CHANGED="$(git diff --name-only "$RANGE" 2>/dev/null)" || { echo "bad range: $RANGE" >&2; return 3; }
    return 0
  fi
  if [ -n "$TARGET_SHA" ]; then
    # `|| true`: an empty commit (a merge with no conflict resolution) makes grep exit 1,
    # which resolve() would report as a failure of the whole gate rather than an empty scope.
    CHANGED="$(git show --name-only --pretty=format: "$TARGET_SHA" 2>/dev/null | grep . || true)"
    return 0
  fi
  local base=""
  for ref in '@{upstream}' origin/main origin/master main; do
    git rev-parse --verify --quiet "$ref" >/dev/null 2>&1 && { base="$ref"; break; }
  done
  [ -n "$base" ] || { echo "no upstream and no main ref — pass --range or --sha" >&2; return 3; }
  RANGE="$base..HEAD"; TARGET_SHA="HEAD"
  CHANGED="$(git diff --name-only "$RANGE")"
}
resolve || exit 1
# One path per line: `applied` anchors with ^, so a space-joined line would match only the first.
on "${PUSH_PREFLIGHT_ALL:-}" && CHANGED="$(printf '%s\n' backend/x frontend-web/x frontend-admin/x mobile-app/x supabase/migrations/x .github/workflows/x scripts/ci/x)"

n_changed="$(printf '%s\n' "$CHANGED" | grep -c . || true)"
echo "scope: ${n_changed:-0} changed path(s)${RANGE:+ in $RANGE}"
printf '%s\n' "$CHANGED" | grep . | head -20 | sed 's/^/   /'

# ── materialise the tree that will actually be built ──────────────────────────────
cleanup() { :; }
if on "${PUSH_PREFLIGHT_LOCAL:-}"; then
  BUILD_ROOT="$REPO"
  echo "build tree: THIS CHECKOUT (PUSH_PREFLIGHT_LOCAL=1) — uncommitted edits are included."
else
  [ -n "$TARGET_SHA" ] || { echo "no target commit resolved — pass --sha or --range"; exit 2; }
  TARGET_SHA="$(git rev-parse --verify --quiet "${TARGET_SHA}^{commit}")" \
    || { echo "unresolvable commit: ${TARGET_SHA:-<empty>}" >&2; exit 2; }
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/push-preflight.XXXXXX")"
  BUILD_ROOT="$WORK/tree"
  git worktree add --detach "$BUILD_ROOT" "$TARGET_SHA" >/dev/null 2>&1 \
    || { echo "FAIL: could not export $TARGET_SHA into a throwaway worktree"; exit 1; }
  # Symlink, never copy: these graphs are gigabytes, and a link keeps the build resolving the
  # lockfile this checkout installed. `rm -rf` deletes a symlink, it does not follow it.
  links=0
  for d in frontend-web frontend-admin mobile-app; do
    if [ -e "$REPO/$d/node_modules" ] && [ -d "$BUILD_ROOT/$d" ] && [ ! -e "$BUILD_ROOT/$d/node_modules" ]; then
      ln -s "$REPO/$d/node_modules" "$BUILD_ROOT/$d/node_modules" && links=$((links+1))
    fi
  done
  cleanup() {
    for l in "$BUILD_ROOT"/frontend-web/node_modules "$BUILD_ROOT"/frontend-admin/node_modules "$BUILD_ROOT"/mobile-app/node_modules; do
      [ -L "$l" ] && rm -f "$l"
    done
    [ -n "${WORK:-}" ] && rm -rf "$WORK"
    git worktree prune >/dev/null 2>&1
  }
  trap cleanup EXIT
  echo "build tree: $(git rev-parse --short "$TARGET_SHA") — clean export, $links dependency graph(s) linked"
  dirty="$(git -C "$REPO" status --porcelain | grep -c . || true)"
  [ "${dirty:-0}" = 0 ] || echo "note: your checkout has $dirty uncommitted path(s). They are NOT in this build, because they are not in the push."
fi

run_target() {  # run_target <name> <subdir|-> <cmd…>
  local name="$1" dir="$2"; shift 2
  local cwd="$BUILD_ROOT"; [ "$dir" != "-" ] && cwd="$BUILD_ROOT/$dir"
  if [ ! -d "$cwd" ]; then skip_target "$name" "no $dir in the build tree"; return; fi
  echo "── $name: $*"
  # pipefail (set above) is what makes this report the BUILD's status and not tail's.
  if ( cd "$cwd" && "$@" ) 2>&1 | tail -25; then
    echo "   ok"; record "PASS" "$name" "$*"
    pass=$((pass+1))
  else
    echo "   FAILED"; record "FAIL" "$name" "$*"
    fail=$((fail+1))
  fi
}

# ── the scoped gates ──────────────────────────────────────────────────────────────
if applied 'backend/'; then
  if command -v go >/dev/null 2>&1; then
    run_target "backend build" backend go build ./...
    # go vet type-checks _test.go as well, so this also proves the tests compile.
    run_target "backend vet" backend go vet ./...
  else
    skip_target "backend" "go is not installed"
  fi
fi

if applied 'frontend-web/'; then
  NM="$BUILD_ROOT/frontend-web/node_modules"
  if [ -e "$NM" ]; then
    run_target "frontend-web tsc" frontend-web npx tsc --noEmit
    # `next build` is the one target a symlinked dependency graph cannot serve. Turbopack refuses
    # to compile anything outside its filesystem root, so when node_modules is a link pointing out
    # of the build tree — which is what the clean-export mode creates by design, and what a
    # superpowers worktree usually has — the build dies with "Could not find the Next.js package
    # (next/package.json)" no matter what the pushed commit contains. Measured 2026-12-21 in
    # .worktrees/release-lane-resilience. Reporting that as FAIL would block every frontend-web
    # push on an environment fact, so it is a NAMED SKIP with the way to get the real build.
    if [ -L "$NM" ]; then
      skip_target "frontend-web build" "node_modules is a symlink out of the tree — Turbopack cannot compile it; build in a full checkout"
    elif on "${PUSH_PREFLIGHT_QUICK:-}"; then
      skip_target "frontend-web build" "PUSH_PREFLIGHT_QUICK=1"
    else
      run_target "frontend-web build" frontend-web npm run build
    fi
  else
    skip_target "frontend-web" "no installed dependency graph — run: npm ci --prefix frontend-web"
  fi
fi

if applied 'frontend-admin/'; then
  if [ -e "$BUILD_ROOT/frontend-admin/node_modules" ]; then
    # The exact chained command ci.yml passes as typecheck-command, so the two cannot drift.
    run_target "frontend-admin" frontend-admin \
      sh -c 'npm run type-check && NODE_ENV=production npm run check:mock-flags'
  else
    skip_target "frontend-admin" "no installed dependency graph — run: npm ci --prefix frontend-admin"
  fi
fi

if applied 'mobile-app/'; then
  if [ -d "$BUILD_ROOT/mobile-app/reactnative" ] && [ -e "$BUILD_ROOT/mobile-app/node_modules" ]; then
    run_target "mobile tsc" mobile-app/reactnative npx tsc --noEmit -p tsconfig.json
  else
    skip_target "mobile-app" "no installed dependency graph — run: npm ci --prefix mobile-app"
  fi
fi

if applied 'supabase/migrations/'; then
  # Two migrations sharing a 14-digit version abort `db push` partway — the collision is invisible
  # to the author until a downstream job replays the chain.
  run_target "migration versions" - bash scripts/ci/check-migration-versions.sh
fi

if applied '\.github/workflows/' && ! command -v python3 >/dev/null 2>&1; then
  skip_target "workflows" "python3 is not installed — the schema guard cannot run"
fi
if applied '\.github/workflows/' && command -v python3 >/dev/null 2>&1; then
  run_target "workflow schema" - python3 scripts/ci/workflow-schema.py
  while read -r f; do
    case "$f" in
      .github/workflows/*.yml|.github/workflows/*.yaml)
        [ -f "$BUILD_ROOT/$f" ] || continue
        if ( cd "$BUILD_ROOT" && python3 -c 'import yaml,sys;yaml.safe_load(open(sys.argv[1]))' "$f" ) >/dev/null 2>&1; then
          echo "   yaml loads: $f"
        else
          echo "   YAML PARSE ERROR: $f"; record "FAIL" "yaml load" "$f"; fail=$((fail+1))
        fi ;;
    esac
  done <<<"$CHANGED"
  if command -v actionlint >/dev/null 2>&1; then
    run_target "actionlint" - sh -c 'actionlint -no-color -oneline -shellcheck= -pyflakes= .github/workflows/*.yml'
  else
    echo "note: actionlint is not installed, so the shell-in-workflow lint ran on CI only."
    echo "      Pin of CI's version: go install github.com/rhysd/actionlint/cmd/actionlint@v1.7.12"
  fi
fi

if applied 'scripts/ci/'; then
  # A workflow run: block and a shell guard are programs nothing parses until they execute.
  bad=0; checked=0
  while read -r f; do
    case "$f" in
      *.sh) [ -f "$BUILD_ROOT/$f" ] || continue
            checked=$((checked+1))
            bash -n "$BUILD_ROOT/$f" || { echo "   SYNTAX ERROR: $f"; bad=1; } ;;
    esac
  done <<<"$CHANGED"
  if [ "$bad" = 0 ] && [ "$checked" != 0 ]; then
    record "PASS" "shell syntax" "$checked script(s)"; pass=$((pass+1)); echo "── shell syntax: ok ($checked)"
  elif [ "$bad" = 0 ]; then
    skip_target "shell syntax" "no changed .sh file in this push"
  else
    record "FAIL" "shell syntax" "$checked script(s)"; fail=$((fail+1))
  fi
  # Run the behaviour test belonging to each changed script (test-<name>.sh) and each changed
  # test itself — only those. The whole suite belongs in CI, not in a hook.
  seen=""; ran=0
  while read -r f; do
    case "$f" in
      scripts/ci/*.sh)
        b="$(basename "$f" .sh)"; cand=""
        case "$b" in test-*) cand="scripts/ci/$b.sh" ;; *) cand="scripts/ci/test-$b.sh" ;; esac
        [ -f "$BUILD_ROOT/$cand" ] || continue
        case " $seen " in *" $cand "*) continue ;; esac
        seen="$seen $cand"; ran=$((ran+1))
        run_target "behaviour test" - bash "$cand" ;;
    esac
  done <<<"$CHANGED"
  if [ "$ran" = 0 ]; then
    if [ "$PREFLIGHT_DEPTH" != 0 ]; then
      echo "   (behaviour tests not fanned out: this run is already inside push-preflight, depth $PREFLIGHT_DEPTH)"
    else
      echo "   (no scripts/ci behaviour test matched the changed files)"
    fi
  fi
fi

echo
printf '%-24s %-6s %s\n' TARGET RESULT NOTE
for r in ${rows+"${rows[@]}"}; do
  IFS='|' read -r res name detail <<<"$r"
  printf '%-24s %-6s %s\n' "$name" "$res" "${detail:0:56}"
done
echo "── push-preflight: $pass passed, $fail failed, $skip skipped ──"

if [ "$fail" -ne 0 ]; then
  echo
  echo "Fix the failure, then push. To iterate against your working tree instead:"
  echo "  PUSH_PREFLIGHT_LOCAL=1 bash scripts/ci/push-preflight.sh"
  echo "Escape hatch — CI remains the real gate, so use this only for a build you have proven:"
  echo "  SKIP_BUILD_GUARD=1 git push"
  exit 1
fi
echo "pre-push: every APPLICABLE build gate green for $(git rev-parse --short "${TARGET_SHA:-HEAD}")."
# An `&&` here would BE the exit status: a docs-only push (n_changed != 0) returned 1 while
# reporting every gate green, which in a pre-push hook blocks a push that passed.
if [ "${pass}" = 0 ]; then
  echo "note: no build gate applied to these paths — the table above is the whole scope."
fi
exit 0
