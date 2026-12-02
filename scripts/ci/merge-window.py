#!/usr/bin/env python3
"""merge-window.py — ask, before merging, whether the release gate can reuse.

The problem is arithmetic, not a bug. Measured on 2026-12-01: `integration-verify`
takes 30.1-47.7 min when it is allowed to finish, and merges landed on main every
21-32 min during the burst, so 7 of 13 `event=push` verifies were cancelled
mid-flight by their own concurrency group. A train that waits for its own push run
is stale before it can turn green, and `scripts/ci/release-gates.py` answers
`superseded` — nothing deploys, nothing breaks, and ~35 runner-minutes are spent to
get there. Relaxing `cancel-in-progress` does not help: the run then finishes and
still loses the tip-drift rule.

The way out is the tree key #1214/#1217 shipped: the gate accepts the PR's own
`pull_request` verify when the tree the merge will LAND equals the tree that verify
proved. Both sides of that equality are knowable BEFORE the merge —

    git merge-tree --write-tree <main-tip> <pr-head>

reproduced GitHub's landed squash tree for 20/20 real merges (12 with tree == head,
8 drifted), so this script can say either "merge now, reuse is open" or "run
`gh pr update-branch` first, the landed tree was never verified".

It is an ADVISORY. It never blocks a merge, writes no ref outside
refs/merge-window/<n>, and exits 0 for every verdict it can compute; exit 2 means
"I could not read the data", which is not the same claim as "not eligible".

Usage: merge-window.py [--repo-dir PATH] [--repo owner/name] <PR-number>
"""

import argparse
import json
import os
import re
import subprocess
import sys

INTEG_WORKFLOW = ".github/workflows/integration-verify.yml"
TREE_RE = re.compile(r"^[0-9a-f]{40}$")
RED = frozenset({"failure", "timed_out", "action_required", "startup_failure"})


def trees_match(left, right):
    """True only for two identical, non-empty tree identifiers.

    A pair of empty strings is NOT a match: an unreadable tree must never be
    mistaken for proof that two trees agree, because that is the exact condition
    that opens the reuse window.
    """
    return bool(left) and bool(right) and left == right


def verify_evidence(rows):
    """The newest integration-verify run for the PR head, as green/red/pending/none.

    Only `success` counts as green here, even though the gate's own GREEN set also
    excuses `skipped` and `neutral`. Those two mean "this lane did not fail"; here
    the question is "was this tree actually verified", and a skipped run verified
    nothing.
    """
    cands = [r for r in (rows or ())
             if r.get("path") == INTEG_WORKFLOW and r.get("event") == "pull_request"]
    if not cands:
        return "none", None
    latest = max(cands, key=lambda r: int(r.get("id") or 0))
    if latest.get("status") != "completed":
        return "pending", latest
    conclusion = latest.get("conclusion")
    if conclusion == "success":
        return "green", latest
    if conclusion in RED:
        return "red", latest
    return "pending", latest


def decide_window(pr, main_tip, head_tree, predicted_tree, rows):
    """Return (verdict, why) for PR `pr` about to merge onto `main_tip`."""
    if pr.get("merged") or pr.get("merged_at"):
        return "merged", "the PR is already merged; the gate decides from the push run"
    if pr.get("state") == "closed":
        return "closed", "the PR is closed without merging"

    if not head_tree or not predicted_tree:
        return "unknown", (
            f"could not read the PR head tree or predict the landed tree; fetch "
            f"refs/pull/{pr.get('number')}/head and re-run against a fresh origin/main")

    state, run = verify_evidence(rows)
    if state == "red":
        return "verify-red", (
            f"integration-verify run #{run.get('id')} came back {run.get('conclusion')}, "
            f"so reusing it would release a tree the gate would reject anyway")
    if state != "green":
        seen = f"run #{run.get('id')} is {run.get('status')}" if run else "none"
        return "verify-pending", (
            f"no completed integration-verify pull_request run for this head yet "
            f"({seen}); the train would wait for its own push verify")
    if not trees_match(head_tree, predicted_tree):
        return "update-branch", (
            f"merge would land tree {predicted_tree} but run #{run.get('id')} verified "
            f"{head_tree} — main has moved (tip {main_tip}), so `gh pr update-branch` "
            f"first or the gate answers superseded")
    return "merge-now", (
        f"tree {predicted_tree} is the tree run #{run.get('id')} verified, so the gate "
        f"reuses it at t~0 and no later merge can strand this train")


def gh(api_path):
    """One read-only `gh api` call -> parsed JSON, or None."""
    exe = os.environ.get("MERGE_WINDOW_GH", "gh")
    proc = subprocess.run([exe, "api", api_path], capture_output=True, text=True)
    if proc.returncode != 0:
        sys.stderr.write(f"gh api {api_path}: {proc.stderr.strip()[:300]}\n")
        return None
    try:
        return json.loads(proc.stdout or "null")
    except ValueError:
        sys.stderr.write(f"gh api {api_path}: not JSON\n")
        return None


def git(repo_dir, *args):
    proc = subprocess.run(("git", "-C", str(repo_dir)) + args,
                          capture_output=True, text=True)
    return proc.returncode, proc.stdout.strip(), proc.stderr.strip()


def slug_from_origin(repo_dir):
    rc, url, _ = git(repo_dir, "config", "--get", "remote.origin.url")
    if rc != 0 or not url:
        return None
    tail = re.split(r"[/:]", url.rstrip("/"))
    tail = [p for p in tail if p]
    if len(tail) >= 2:
        return "%s/%s" % (tail[-2], re.sub(r"\.git$", "", tail[-1]))
    return None


def head_tree_of(repo_dir, number, sha):
    """The PR head's tree, fetching it under refs/merge-window/ if need be."""
    rc, _, _ = git(repo_dir, "cat-file", "-e", f"{sha}^{{commit}}")
    if rc != 0:
        git(repo_dir, "fetch", "-q", "origin",
            f"+refs/pull/{number}/head:refs/merge-window/{number}")
    rc, out, _ = git(repo_dir, "rev-parse", f"{sha}^{{tree}}")
    return out if rc == 0 and TREE_RE.match(out) else None


def predicted_tree_of(repo_dir, tip, sha):
    """What `git merge-tree --write-tree` says will land (rc 1 = conflicts, still
    prints the tree, and a conflicted merge is not this script's problem)."""
    rc, out, _ = git(repo_dir, "merge-tree", "--write-tree", tip, sha)
    if rc > 1 or not out:
        return None
    first = out.splitlines()[0].strip()
    return first if TREE_RE.match(first) else None


def main(argv=None):
    ap = argparse.ArgumentParser(prog="merge-window.py")
    ap.add_argument("--repo-dir", default=".")
    ap.add_argument("--repo", help="owner/name; defaults to remote.origin.url")
    ap.add_argument("number", type=int)
    args = ap.parse_args(argv)

    slug = args.repo or slug_from_origin(args.repo_dir)
    if not slug:
        sys.stderr.write("cannot derive owner/repo from remote.origin.url; pass --repo\n")
        return 2

    pr = gh(f"repos/{slug}/pulls/{args.number}")
    if not isinstance(pr, dict) or "head" not in pr:
        sys.stderr.write(f"could not read PR {args.number} from repos/{slug}\n")
        return 2
    head_sha = pr["head"].get("sha")
    pr.setdefault("number", args.number)

    git(args.repo_dir, "fetch", "-q", "origin", "main")
    rc, tip, _ = git(args.repo_dir, "rev-parse", "origin/main")
    tip = tip if rc == 0 and TREE_RE.match(tip) else None

    head_tree = head_tree_of(args.repo_dir, args.number, head_sha)
    predicted = predicted_tree_of(args.repo_dir, tip, head_sha) if tip and head_sha else None
    runs = gh(f"repos/{slug}/actions/runs?head_sha={head_sha}") or {}
    rows = runs.get("workflow_runs") or ()

    verdict, why = decide_window(pr, tip, head_tree, predicted, rows)

    print(f"pr={args.number} state={pr.get('state')} head={head_sha}")
    print(f"main={tip or 'unknown'}")
    print(f"head_tree={head_tree or 'unavailable'}")
    print(f"predicted={predicted or 'unavailable'}")
    state, run = verify_evidence(rows)
    print("verify=" + (f"#{run.get('id')} {run.get('status')}/{run.get('conclusion')}"
                       if run else "none"))
    print(f"verdict={verdict} — {why}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
