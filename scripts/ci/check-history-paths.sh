#!/usr/bin/env bash
# Snapshot-path guard — keeps runbook Step 2 (SECRET-ROTATION.md) closed.
#
# On 2026-11-30 the .history/ and .agentwork/ trees were removed from every ref of this
# repository with `git filter-repo`. That rewrite is only durable if nothing puts those
# paths back, and it can easily come back: before the rewrite, 202 remote heads could
# reach the leak, so any branch cut from the old history still *adds* those paths as far
# as a merge into the new main is concerned. One such merge re-attaches the purged objects
# and makes a GitHub object-removal request ungrantable.
#
# Two layers, and the script always says which ones ran:
#   1. tip   — no .history/ or .agentwork/ path may be tracked at HEAD. Needs one commit,
#              so it works at CI's default checkout depth and is the load-bearing layer:
#              merging an un-rebased branch into rewritten main has no side that deleted
#              the paths, so the merged tree contains them.
#   2. range — no commit/diff in <base>..HEAD may add one. Needs the base commit present;
#              when it is not, this layer reports that it skipped instead of pretending.
#
# Why not `git rev-parse --verify` to test the base: it returns 0 for a well-formed OID
# that is absent from the store, which is what made the `which modules changed` lane die
# at exit 128 after this very rewrite (PR #1211). `git cat-file -e "${X}^{commit}"` is the
# existence test, and reachability is `git merge-base --is-ancestor`.
set -uo pipefail

PAT='^(\.history|\.agentwork)/'
BASE="${1:-${BASE_SHA:-}}"

if ! git rev-parse --verify HEAD >/dev/null 2>&1; then
  echo "::error:: history-path guard: HEAD does not resolve — refusing to report a pass"
  exit 1
fi

# -- layer 1: the tree that would be published -------------------------------
TIP_HITS=$(git ls-tree -r --name-only HEAD | grep -Ec "$PAT" || true)
if [ "${TIP_HITS:-0}" -gt 0 ]; then
  echo "::error:: $TIP_HITS snapshot path(s) are tracked at HEAD — the 2026-11-30 purge is being undone"
  git ls-tree -r --name-only HEAD | grep -E "$PAT" | head -5
  exit 1
fi
echo "history-path guard layer 1 passed: 0 snapshot paths tracked at $(git rev-parse --short HEAD)"

# -- layer 2: what this change introduces ------------------------------------
# With no usable base, skip *loudly*: a silent skip is how a guard becomes decoration.
resolve() { [ -n "$1" ] && git cat-file -e "${1}^{commit}" 2>/dev/null && echo "$1"; }
[ -n "$BASE" ] && BASE=$(resolve "$BASE")
if [ -z "${BASE:-}" ]; then
  # A pull_request checkout lands on refs/pull/N/merge, whose second parent is the base.
  BASE=$(resolve "$(git rev-parse --verify --quiet 'HEAD^2' 2>/dev/null)")
fi
if [ -z "${BASE:-}" ] || ! git merge-base --is-ancestor "$BASE" HEAD 2>/dev/null; then
  echo "history-path guard layer 2 SKIPPED: no base commit in this checkout (fetch it with fetch-depth>=2, or pass BASE_SHA)"
  exit 0
fi

ADDED=$(git diff --name-only "$BASE" HEAD | grep -E "$PAT" | sort -u || true)
N=$(printf '%s' "$ADDED" | grep -c . || true)
if [ "${N:-0}" -gt 0 ]; then
  echo "::error:: $N snapshot path(s) added in ${BASE:0:9}..HEAD — rebase onto the rewritten main"
  printf '%s\n' "$ADDED" | head -5
  exit 1
fi
echo "history-path guard layer 2 passed: 0 snapshot paths added in ${BASE:0:9}..HEAD"
