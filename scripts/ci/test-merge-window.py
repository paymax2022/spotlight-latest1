#!/usr/bin/env python3
"""Pins scripts/ci/merge-window.py — the pre-merge answer to "will this train reuse?".

Why this tool exists, measured on 2026-12-01 rather than guessed:

  * integration-verify runs 30.1-47.7 min when allowed to finish (six completed
    `event=push` runs), while merges onto main arrived every 21-32 min during the
    burst. Seven of thirteen push verifies were therefore CANCELLED, at 21-32 min
    in. The merge cadence is faster than the verify, so a train that must wait for
    its own push run is stale before it can be green — arithmetic, not a workflow
    bug. Relaxing `cancel-in-progress` would let those runs finish and then reach
    the gate's tip-drift rule, which answers `superseded` anyway, at ~35 runner
    minutes each plus a queue behind it.
  * The path that escapes the arithmetic is the tree-keyed reuse shipped by
    #1214/#1217: if the tree the merge will LAND equals the tree a `pull_request`
    verification already proved, the gate settles at t~0 and no later merge can
    strand it. That tree is knowable BEFORE the merge, and `git merge-tree
    --write-tree <main-tip> <pr-head>` reproduced GitHub's landed squash tree for
    20/20 real merges (12 with tree == head, 8 drifted).

So this script answers the merge-time question with the same predicates the gate
uses. It is an ADVISORY: it never blocks, it writes no ref outside its own
namespace, and it exits 0 for every verdict it can compute. Cases are pinned in
both directions where a naive implementation could pass by accident — a constant
`merge-now` fails five, a constant `update-branch` fails four, and forgetting that
only `completed/success` proves anything fails the skipped, cancelled, and
red-then-green cases.
"""

import importlib.util
import os
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/ci/merge-window.py"

failures = []


def check(name, got, want):
    if got != want:
        failures.append(f"{name}: got {got!r}, want {want!r}")


try:
    spec = importlib.util.spec_from_file_location("mw", SCRIPT)
    mw = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mw)
    have_module = True
except Exception as exc:                                    # noqa: BLE001
    failures.append(f"load {SCRIPT.name}: got {type(exc).__name__}: {exc}")
    have_module = False

INTEG = ".github/workflows/integration-verify.yml"
HEAD = "h" * 40
TIP = "t" * 40


def run(status="completed", conclusion="success", event="pull_request", path=INTEG,
        id=1, head=HEAD):
    """One row shaped like GitHub's `actions/runs?head_sha=` entries."""
    return {"id": id, "path": path, "event": event, "status": status,
            "conclusion": conclusion, "head_sha": head}


def pr(state="open", merged=False, head=HEAD, base=TIP):
    return {"state": state, "merged": merged, "head": head, "base": base}


if have_module:
    # --- 1. the fast path is open ------------------------------------------------
    # Nothing moved on main since the branch was cut, and the PR-side verification
    # of exactly that tree is green: the gate will reuse it, so merge now.
    v, why = mw.decide_window(pr(), TIP, head_tree="T1", predicted_tree="T1",
                              rows=[run(id=4269)])
    check("driftless + green PR verify merges now", v, "merge-now")
    check("…and names the run the gate will borrow", "4269" in why, True)

    # --- 2. drifted: the tree that would land has never been verified -----------
    v, why = mw.decide_window(pr(base="OLD"), TIP, head_tree="T1",
                              predicted_tree="T2", rows=[run()])
    check("drifted branch cannot reuse", v, "update-branch")
    check("…and says the landed tree differs", "tree" in why.lower(), True)

    # --- 3. eligible tree, verification still running ---------------------------
    v, _ = mw.decide_window(pr(), TIP, head_tree="T1", predicted_tree="T1",
                            rows=[run(status="in_progress", conclusion=None)])
    check("in-flight verify is not evidence", v, "verify-pending")

    # --- 4. a RED verify must never read as an invitation -----------------------
    v, _ = mw.decide_window(pr(), TIP, head_tree="T1", predicted_tree="T1",
                            rows=[run(conclusion="failure")])
    check("failed verify is not a green window", v, "verify-red")

    # --- 5. skipped and cancelled prove nothing ---------------------------------
    v, _ = mw.decide_window(pr(), TIP, head_tree="T1", predicted_tree="T1",
                            rows=[run(conclusion="skipped")])
    check("skipped verify is not a green window", v, "verify-pending")
    v, _ = mw.decide_window(pr(), TIP, head_tree="T1", predicted_tree="T1",
                            rows=[run(conclusion="cancelled")])
    check("cancelled verify is not a green window", v, "verify-pending")

    # --- 6. latest attempt decides, so a re-run cannot hide the failure ---------
    v, _ = mw.decide_window(pr(), TIP, head_tree="T1", predicted_tree="T1",
                            rows=[run(id=2, conclusion="success"),
                                  run(id=1, conclusion="failure")])
    check("newer green beats older red", v, "merge-now")
    v, _ = mw.decide_window(pr(), TIP, head_tree="T1", predicted_tree="T1",
                            rows=[run(id=2, conclusion="failure"),
                                  run(id=1, conclusion="success")])
    check("newer red beats older green", v, "verify-red")

    # --- 7. only integration-verify's pull_request run opens the window ---------
    v, _ = mw.decide_window(pr(), TIP, head_tree="T1", predicted_tree="T1",
                            rows=[run(event="push")])
    check("push-event evidence does not open the window", v, "verify-pending")
    v, _ = mw.decide_window(pr(), TIP, head_tree="T1", predicted_tree="T1",
                            rows=[run(path=".github/workflows/ci.yml")])
    check("a green ci.yml run is not integration-verify", v, "verify-pending")

    # --- 8. merged / closed: report, do not advise ------------------------------
    v, _ = mw.decide_window(pr(state="closed", merged=True), TIP,
                            head_tree="T1", predicted_tree="T1", rows=[])
    check("merged PR has its own verdict", v, "merged")
    v, _ = mw.decide_window(pr(state="closed"), TIP, head_tree="T1",
                            predicted_tree="T1", rows=[])
    check("closed PR has its own verdict", v, "closed")

    # --- 9. tree comparison must never match on junk ---------------------------
    check("equal trees match", mw.trees_match("T1", "T1"), True)
    check("empty never matches", mw.trees_match("", ""), False)
    check("truncated never matches", mw.trees_match("T1", "T"), False)
    check("None never matches", mw.trees_match(None, "T1"), False)


# --- executed end to end, against a real throwaway remote + a stub `gh` ------- #
# The load-bearing primitive is the real `git merge-tree`, so this does not fake
# it: the clone's origin is a bare repo, the PR head exists ONLY at
# refs/pull/<n>/head there (so the script must fetch it), and main moves by a
# second push for the drift case.
ENV = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t",
           GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t",
           GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_SYSTEM="/dev/null")


def g(cwd, *cmd):
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, env=ENV)
    assert r.returncode == 0, f"{cmd}: {r.stderr.strip()[:300]}"
    return r.stdout.strip()


def commit(cwd, name, msg):
    (pathlib.Path(cwd) / name).write_text(msg + "\n")
    g(cwd, "git", "add", name)
    g(cwd, "git", "commit", "-qm", msg)


def sh_quote(s):
    return "'" + s.replace("'", "'\\''") + "'"


def build(tmp, drift):
    # The bare repo doubles as the slug source: the script derives `owner/repo`
    # from remote.origin.url, and a path ending acme/widget.git is what
    # `gh api repos/acme/widget/…` has to become. Real file remote, fake name.
    origin = os.path.join(tmp, "acme", "widget.git")
    repo = os.path.join(tmp, "repo")
    g(tmp, "git", "init", "-q", "--bare", "-b", "main", origin)
    g(tmp, "git", "clone", "-q", origin, repo)
    commit(repo, "a.txt", "base")
    g(repo, "git", "push", "-q", "-u", "origin", "main")
    base = g(repo, "git", "rev-parse", "HEAD")
    g(repo, "git", "checkout", "-qb", "feature")
    commit(repo, "b.txt", "feature")
    head = g(repo, "git", "rev-parse", "HEAD")
    head_tree = g(repo, "git", "rev-parse", "HEAD^{tree}")
    g(repo, "git", "push", "-q", "origin", f"{head}:refs/pull/7/head")
    g(repo, "git", "checkout", "-q", "main")
    # Drop every local copy of the head commit so the script cannot answer from
    # the checkout alone: refs/pull/7/head on the remote is its only source.
    g(repo, "git", "branch", "-D", "feature")
    g(repo, "git", "reflog", "expire", "--all", "--expire=now")
    g(repo, "git", "gc", "-q", "--prune=now")
    if drift:
        commit(repo, "c.txt", "someone else landed first")
        g(repo, "git", "push", "-q", "origin", "main")

    pr_json = ("{\"number\": 7, \"state\": \"open\", \"merged_at\": null, "
               f"\"head\": {{\"sha\": \"{head}\"}}, "
               f"\"base\": {{\"sha\": \"{base}\"}}}}")
    runs_json = ("{\"workflow_runs\": [{\"id\": 4269, "
                 f"\"path\": \"{INTEG}\", \"event\": \"pull_request\", "
                 "\"status\": \"completed\", \"conclusion\": \"success\", "
                 f"\"head_sha\": \"{head}\"}}]}}")
    stub = pathlib.Path(tmp) / "gh"
    stub.write_text("\n".join([
        "#!/bin/sh",
        'case "$*" in',
        f'  *"pulls/7"*) printf %s {sh_quote(pr_json)};;',
        f'  *"actions/runs?head_sha="*) printf %s {sh_quote(runs_json)};;',
        "  *) printf '{}';;",
        "esac",
        "",
    ]))
    stub.chmod(0o755)
    tip = g(repo, "git", "rev-parse", "main")
    return repo, head, head_tree, tip, str(stub)


def cli(tmp, drift):
    repo, head, head_tree, tip, stub = build(tmp, drift)
    env = dict(ENV, MERGE_WINDOW_GH=stub)
    r = subprocess.run([sys.executable, str(SCRIPT), "--repo-dir", repo, "7"],
                       cwd=repo, capture_output=True, text=True, env=env)
    return r, head, head_tree, tip


# Not gated on have_module: these exercise the CLI as a subprocess, so a broken
# import must not silently skip the end-to-end evidence (an all-skip run prints ok).
with tempfile.TemporaryDirectory() as tmp:
    r, head, head_tree, tip = cli(tmp, drift=False)
    out = r.stdout + r.stderr
    check(f"clean merge advises merge-now (rc={r.returncode}):\n{out}",
          "merge-now" in out, True)
    check("…and exits 0 as an advisory", r.returncode, 0)
    check(f"…and prints the tree merge-tree predicted ({head_tree}, tip {tip}):\n{out}",
          f"predicted={head_tree}" in out, True)
    check("…and names the run id it relied on", "4269" in out, True)

with tempfile.TemporaryDirectory() as tmp:
    r, head, head_tree, tip = cli(tmp, drift=True)
    out = r.stdout + r.stderr
    check(f"drifted merge advises update-branch (rc={r.returncode}):\n{out}",
          "update-branch" in out, True)
    check("…and still exits 0", r.returncode, 0)
    check("…and does NOT claim the fast path", "merge-now" in out, False)
    check("…and predicts a landed tree that is NOT the head tree",
          f"predicted={head_tree}" in out, False)

print("\n".join(f"FAIL {f}" for f in failures)
      or "ok — merge-window verdict logic pinned (9 groups, 2 executed scenarios)")
sys.exit(1 if failures else 0)
