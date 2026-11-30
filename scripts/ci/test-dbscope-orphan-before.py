#!/usr/bin/env python3
"""Executes ci.yml's live-DB scope step and pins that it can never die on a diff.

Runs in ci.yml's hygiene job. Written after train 46468538482 (2026-11-30): the
required context `which modules changed` went red with
`fatal: bad object c099ebf39… / exit code 128`, because the step's own guard —
`git rev-parse --verify "$BEFORE"` — returns 0 for a syntactically valid 40-hex
that is simply not in the object database. It only rejects malformed input. So
the elif was taken, `git diff --name-only "$BEFORE" …` then failed for real, and
`bash -e {0}` ended the job. An orphaned `before` is exactly what a rewritten
history produces, so the lane was unre-runnable for that commit — and the step's
comment promises the opposite: it "Mirrors changed-modules.py's range logic
INCLUDING its fail-open behaviour — if the diff cannot be established we run the
job rather than silently skip the only thing that executes the live-DB suites."
changed-modules.py honoured that promise on the same push (it caught the
CalledProcessError and routed every lane); the inline step did not.

This is an executable test, not a text scan: it extracts the real `run:` body
from the YAML and runs it in a throwaway repo, so it cannot go green by matching
nothing once the wording moves. Five cases, and every non-hit case is asserted
in both directions so a step that always answers `hit=true` (or always dies) is
still caught.
"""

import os
import pathlib
import subprocess
import sys
import tempfile

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[2]
CI = ROOT / ".github/workflows/ci.yml"

failures = []


def check(name, got, want):
    if got != want:
        failures.append(f"{name}: got {got!r}, want {want!r}")


# --- read the step out of the workflow, loudly ------------------------------- #
doc = yaml.safe_load(CI.read_text())
steps = [
    s
    for s in doc["jobs"]["changes"]["steps"]
    if isinstance(s, dict) and s.get("id") == "dbscope"
]
# A selector that finds nothing would make every case below "pass" by running no
# script at all, so the extraction itself is the first assertion.
check("exactly one step with id: dbscope", len(steps), 1)
BODY = steps[0]["run"]
check("the extracted body is the real step", len(BODY) > 400, True)
check("the body writes the live_db output", 'hit=' in BODY, True)

GIT_ENV_EXTRA = {
    "GIT_AUTHOR_NAME": "ci", "GIT_AUTHOR_EMAIL": "ci@invalid",
    "GIT_COMMITTER_NAME": "ci", "GIT_COMMITTER_EMAIL": "ci@invalid",
    "GIT_AUTHOR_DATE": "2026-01-01T00:00:00+00:00",
    "GIT_COMMITTER_DATE": "2026-01-01T00:00:00+00:00",
}


def git(repo, *args):
    return subprocess.run(
        ["git", *args], cwd=repo, check=True,
        env={**os.environ, **GIT_ENV_EXTRA},
        stdout=subprocess.PIPE, text=True,
    ).stdout.strip()


def build_repo():
    """Two commits in a throwaway repo: <parent> touches docs only, <head> adds
    backend/service.go. refs/remotes/origin/main is placed at the parent so a
    pull_request event has a base ref to diff against.
    """
    repo = tempfile.mkdtemp(prefix="dbscope-")
    git(repo, "init", "-q", "-b", "main")
    git(repo, "config", "user.name", "ci")
    git(repo, "config", "user.email", "ci@invalid")
    (pathlib.Path(repo) / "docs").mkdir()
    (pathlib.Path(repo) / "docs/readme.md").write_text("intro\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "parent: docs only")
    parent = git(repo, "rev-parse", "HEAD")
    (pathlib.Path(repo) / "backend").mkdir()
    (pathlib.Path(repo) / "backend/service.go").write_text("package main\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "head: adds a backend file")
    head = git(repo, "rev-parse", "HEAD")
    git(repo, "update-ref", "refs/remotes/origin/main", parent)
    return repo, parent, head


def run_step(repo, event, before, base, sha):
    """Invoke the workflow body the way the runner does: bash -e, GITHUB_OUTPUT."""
    out = pathlib.Path(repo) / "gh_output"
    out.write_text("")
    proc = subprocess.run(
        ["bash", "-e", "-c", BODY],
        cwd=repo, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        env={**os.environ, "EVENT": event, "BEFORE": before,
             "BASE": base, "GITHUB_SHA": sha, "GITHUB_OUTPUT": str(out)},
    )
    outputs = {}
    for line in out.read_text().splitlines():
        if "=" in line:
            k, _, v = line.partition("=")
            outputs[k] = v
    return proc.returncode, proc.stdout, outputs


ZERO = "0" * 40
# A well-formed SHA that is not in the repository — a rewritten history leaves
# github.event.before pointing at exactly this. Proven below to be accepted by
# `git rev-parse --verify` and rejected by `git diff`, which is the asymmetry
# that broke the lane.
ORPHAN = "c0" + "9" * 38

repo, parent, head = build_repo()

# 0. the measurement the whole fix rests on, re-proved here rather than asserted
#    in a comment: a guard built on rev-parse --verify cannot see this case.
rev = subprocess.run(["git", "rev-parse", "--verify", ORPHAN], cwd=repo,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
check("rev-parse --verify accepts an absent 40-hex", rev.returncode, 0)
diff = subprocess.run(["git", "diff", "--name-only", ORPHAN, head], cwd=repo,
                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
check("git diff rejects it", diff.returncode, 128)

# 1. an ordinary push that touches Go -> run the live-DB job
rc, log, outs = run_step(repo, "push", parent, "", head)
check("backend push exit", rc, 0)
check("backend push hit", outs.get("hit"), "true")

# 2. an ordinary push that touches neither Go, migrations nor the machinery
rc, log, outs = run_step(repo, "push", parent, "", parent)
check("docs-only push exit", rc, 0)
check("docs-only push hit (must not be vacuous)", outs.get("hit"), "false")

# 3. the force-push / rewritten-history case: `before` is not an object
rc, log, outs = run_step(repo, "push", ORPHAN, "", head)
check("ORPHAN before exit (fail-open, never 128)", rc, 0)
check("ORPHAN before hit", outs.get("hit"), "true")
check("ORPHAN before says so in the log",
      "could not determine changed files" in log, True)

# 4. a brand-new branch: `before` is all zeros
rc, log, outs = run_step(repo, "push", ZERO, "", head)
check("zero before exit", rc, 0)
check("zero before hit", outs.get("hit"), "true")
check("zero before warns", "could not determine changed files" in log, True)

# 5. a pull request with a fetched base ref
rc, log, outs = run_step(repo, "pull_request", "", "main", head)
check("pull_request exit", rc, 0)
check("pull_request hit", outs.get("hit"), "true")

if failures:
    print("FAIL")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ok — dbscope step fail-opens on an unresolvable diff and still routes "
      "backend, docs-only, new-branch and pull_request cases")
