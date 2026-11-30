#!/usr/bin/env bash
# Snapshot-path guard — keeps runbook Step 2 (docs/runbooks/SECRET-ROTATION.md) closed.
#
# On 2026-11-30 `.history/` and `.agentwork/` were removed from every ref of this repository
# with `git filter-repo`. That rewrite is only durable if nothing puts those paths back, and
# it comes back easily: before the rewrite, 202 remote heads could reach the leak, so a branch
# cut from the old history can be merged into the new main and re-attach the purged objects —
# which also makes GitHub's object-removal request ungrantable.
#
# Three layers, and each one says whether it ran:
#   1. tip      — no snapshot path may be tracked at HEAD. Needs one commit, so it runs at
#                 CI's default checkout depth.
#   2. range    — no snapshot path may appear in `git diff base..HEAD`. Needs the base object.
#   3. ancestry — no commit reachable from HEAD may touch either path, which is the only layer
#                 that catches a branch carrying old history whose own tree looks clean
#                 (added-then-deleted, or a graft of the pre-rewrite main line).
#
# Layer 3 needs complete history. A shallow clone makes it under-report, and an under-reporting
# check that prints "passed" is worse than no check, so it declares itself SKIPPED when the
# clone is shallow. Wire this script into a lane that checks out with `fetch-depth: 0`
# (`.github/workflows/ci.yml`, job `changes`) to get the strong version enforced in CI.
#
# Why the base is tested with `git cat-file -e "${X}^{commit}"` and not `git rev-parse --verify`:
# rev-parse returns 0 for a well-formed OID that is absent from the store — the exact hole that
# killed the `which modules changed` lane at exit 128 after this rewrite (see PR #1211).
set -uo pipefail

PAT='^(\.history|\.agentwork)/'
PATHS='.history .agentwork'
BASE="${1:-${BASE_SHA:-}}"
REV="${CHECK_REV:-HEAD}"   # .githooks/pre-push sets this to each ref being pushed
FAIL=0

if ! git rev-parse --verify "$REV" >/dev/null 2>&1; then
  echo "::error:: history-path guard: $REV does not resolve — refusing to report a pass"
  exit 1
fi

# -- layer 1: the tree that would be published ----------------------------------------
TIP_HITS=$(git ls-tree -r --name-only "$REV" | grep -Ec "$PAT" || true)
if [ "${TIP_HITS:-0}" -gt 0 ]; then
  echo "::error:: $TIP_HITS snapshot path(s) are tracked at $REV — the 2026-11-30 purge is being undone"
  git ls-tree -r --name-only "$REV" | grep -E "$PAT" | head -5
  FAIL=1
else
  echo "history-path guard layer 1 passed: 0 snapshot paths tracked at $(git rev-parse --short "$REV")"
fi

resolve() { [ -n "${1:-}" ] && git cat-file -e "${1}^{commit}" 2>/dev/null && echo "$1"; }

# -- layer 2: what this change introduces ---------------------------------------------
[ -n "$BASE" ] && BASE=$(resolve "$BASE")
if [ -z "${BASE:-}" ]; then
  # A pull_request checkout lands on refs/pull/N/merge, whose second parent is the base tip.
  BASE=$(resolve "$(git rev-parse --verify --quiet "${REV}^2" 2>/dev/null)")
fi
# The anchor is `merge-base BASE REV`, not BASE: a PR's `base.sha` is the base *tip*, which is not an
# ancestor of the head whenever the branch is behind main — the normal state. Diffing a non-ancestor
# against the head compares two unrelated trees, so it would both hide real additions and report
# unrelated deletions. merge-base is exactly what GitHub shows as the PR's diff (three-dot), and for
# two commits in one history it always resolves to an ancestor of REV. It only fails to resolve when
# BASE is absent from this checkout (shallow) or the two lines have no common ancestor.
if [ -n "${BASE:-}" ]; then
  ANCHOR=$(git merge-base "$BASE" "$REV" 2>/dev/null || true)
else
  ANCHOR=""
fi
if [ -n "${ANCHOR:-}" ]; then
  # --no-renames: rename detection over this repo's ~11k-file tree prints "exhaustive rename detection
  # was skipped" and costs time for no benefit — an added snapshot path is an addition under any mode.
  ADDED=$(git diff --name-only --no-renames "$ANCHOR" "$REV" | grep -E "$PAT" | sort -u || true)
  N=$(printf '%s' "$ADDED" | grep -c . || true)
  if [ "${N:-0}" -gt 0 ]; then
    echo "::error:: $N snapshot path(s) added in ${ANCHOR:0:9}..$REV — rebase onto the rewritten main"
    printf '%s\n' "$ADDED" | head -5
    FAIL=1
  else
    echo "history-path guard layer 2 passed: 0 snapshot paths added in ${ANCHOR:0:9}..$REV"
  fi
else
  echo "history-path guard layer 2 SKIPPED: no merge-base between the base and $REV is resolvable in this checkout (pass BASE_SHA, or check out with fetch-depth>=2)"
fi

# -- layer 3: whose ancestry would be grafted onto main -------------------------------
if [ -e "$(git rev-parse --git-path shallow)" ]; then
  echo "history-path guard layer 3 SKIPPED: shallow clone would under-report; needs fetch-depth: 0"
else
  TOUCHERS=$(git log --format=%H --full-history "$REV" -- $PATHS 2>/dev/null || true)
  M=$(printf '%s' "$TOUCHERS" | grep -c . || true)
  if [ "${M:-0}" -gt 0 ]; then
    echo "::error:: $M commit(s) reachable from $REV touch the purged paths — this branch carries pre-rewrite history"
    git log --oneline --full-history -10 "$REV" -- $PATHS
    FAIL=1
  else
    echo "history-path guard layer 3 passed: 0 commits in $(git rev-list --count "$REV") touch $PATHS"
  fi
fi

exit "$FAIL"
