#!/usr/bin/env python3
"""Prove the required ci-optimized contexts can actually fail.

Runs in ci.yml's hygiene job. Why this exists, in the order it was found:

  * `backend`, `frontend-admin`, `frontend-web`, `migrations`, `secrets-scan` are five of
    the fourteen contexts that gate `main`, and all five are ci-optimized.yml JOBS
    (.github/required-checks.txt: "the last five are ci-optimized.yml's, which is what
    main is protected by today"). Two of them ended their only verification step in
    `|| true`, so the context could report success for a check that never happened.
    docs/full_audit.md had already caught the earlier form of both steps (a phantom
    `npm run lint:fast`, and `npx tsc` after `npm ci --only=prod` with typescript absent)
    and docs/audit/agent5-notes.md closed them as "documented soft lanes" - the commands
    were fixed, the neutering was kept.
  * Both migration-detection steps swallowed a failing `git diff` into an empty file list,
    which the next step reads as "no migrations changed, guard passes". Train 46468538482
    (2026-11-30) is the measurement: after the history rewrite, `git diff` died with
    `fatal: bad object` (exit 128) on the orphaned pre-rewrite `before`.

This is an executable test, not a text scan, for the reason scripts/ci/test-dbscope-orphan-before.py
gives: a grep can go green by matching nothing once the wording moves. Every step body is
read OUT of the YAML and run - against a stub `npm`/`git` on PATH where the point is that a
command fails, and against a throwaway git repo where the point is what the range logic
resolves to. Each "green" case is paired with the mutation that must make it red, so a rule
that stops biting is itself a failure.
"""

from __future__ import annotations

import os
import pathlib
import subprocess
import sys
import tempfile

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[2]
failures: list[str] = []


def check(name: str, got, want) -> None:
    if got != want:
        failures.append(f"{name}: got {got!r}, want {want!r}")


def step_body(workflow: str, job: str, match, *, by_id: str | None = None) -> str:
    """One step's `run:` body, selected by id or a predicate on its name.

    Raises instead of returning "" - a selector that matches nothing would turn every
    case below into a vacuous pass.
    """
    doc = yaml.safe_load((ROOT / ".github/workflows" / workflow).read_text())
    steps = (doc["jobs"][job].get("steps") or [])
    hits = []
    for s in steps:
        if not isinstance(s, dict):
            continue
        if by_id is not None:
            if s.get("id") == by_id:
                hits.append(s)
        elif match(s.get("name") or s.get("run") or ""):
            hits.append(s)
    if len(hits) != 1:
        raise SystemExit(f"FATAL: {workflow} job {job}: expected 1 step, found {len(hits)} "
                         f"(id={by_id!r}) - the selector no longer names a real step, so this "
                         "test would be checking nothing")
    run = hits[0].get("run")
    if not isinstance(run, str) or not run.strip():
        raise SystemExit(f"FATAL: {workflow} job {job}: the matched step has no run body")
    return run


GIT_ENV = {
    "GIT_AUTHOR_NAME": "ci", "GIT_AUTHOR_EMAIL": "ci@invalid",
    "GIT_COMMITTER_NAME": "ci", "GIT_COMMITTER_EMAIL": "ci@invalid",
    "GIT_AUTHOR_DATE": "2026-01-01T00:00:00+00:00",
    "GIT_COMMITTER_DATE": "2026-01-01T00:00:00+00:00",
}
ZERO = "0" * 40
# A syntactically valid 40-hex that is not in the object database: what a rewritten
# history leaves github.event.before pointing at.
ORPHAN = "c0" + "9" * 38


def run_shell(body: str, cwd: str, env: dict[str, str]) -> tuple[int, str, dict[str, str]]:
    """Invoke a workflow step body the way the runner does: bash -e -o pipefail."""
    out = pathlib.Path(cwd) / "github_output"
    out.write_text("")
    proc = subprocess.run(
        ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", "-c", body],
        cwd=cwd, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        env={**os.environ, "GITHUB_OUTPUT": str(out), "PATH": env.get("PATH", os.environ["PATH"])},
    )
    outputs = {}
    for line in out.read_text().splitlines():
        if "=" in line:
            k, _, v = line.partition("=")
            outputs[k] = v
    return proc.returncode, proc.stdout, outputs


def with_stub_npm(bin_dir: pathlib.Path, exit_code: int) -> None:
    bin_dir.mkdir(parents=True, exist_ok=True)
    (bin_dir / "npm").write_text(
        "#!/bin/bash\n"
        'echo "STUB-NPM args=$*"\n'
        f"exit {exit_code}\n"
    )
    (bin_dir / "npm").chmod(0o755)


# --- 1. the two verification steps must be able to fail ---------------------- #
VERIFY = [
    ("frontend-web", lambda n: "npm run lint" in n, "lint"),
    ("frontend-admin", lambda n: "npm run type-check" in n, "type-check"),
]
with tempfile.TemporaryDirectory() as td:
    root = pathlib.Path(td)
    for job, match, label in VERIFY:
        body = step_body("ci-optimized.yml", job, match)
        check(f"{label}: step body runs the real npm script", f"npm run" in body, True)
        check(f"{label}: no neutering in the body", "||" in body, False)
        for ws in ("frontend-web", "frontend-admin"):
            (root / ws).mkdir(exist_ok=True)
        stub = root / f"bin-{label}"
        env_ok = {"PATH": f"{stub}:/usr/bin:/bin"}
        env_bad = {"PATH": f"{stub}:/usr/bin:/bin"}
        with_stub_npm(stub, 0)
        rc, log, _ = run_shell(body, str(root), env_ok)
        check(f"{label}: passes when the command exits 0", rc, 0)
        check(f"{label}: stub actually ran", "STUB-NPM" in log, True)
        with_stub_npm(stub, 1)
        rc, log, _ = run_shell(body, str(root), env_bad)
        check(f"{label}: FAILS when the command exits 1 (the whole point)", rc != 0, True)
        check(f"{label}: the failure is the stub's, not a missing dir", "STUB-NPM" in log, True)

# --- 2. install steps stay bare (the #1241 class) --------------------------- #
for job in ("frontend-web", "frontend-admin"):
    doc = yaml.safe_load((ROOT / ".github/workflows" / "ci-optimized.yml").read_text())
    ci_steps = [s for s in doc["jobs"][job]["steps"]
                if isinstance(s, dict) and (s.get("run") or "").strip().endswith("npm ci")]
    check(f"{job}: exactly one npm ci step", len(ci_steps), 1)
    check(f"{job}: npm ci has no fallback", "||" in (ci_steps[0]["run"] if ci_steps else "||"), False)

# --- 3. ci-optimized's migration detection, executed ------------------------ #
DETECT = step_body("ci-optimized.yml", "migrations", lambda n: "Detect changed migrations" in n,
                   by_id="diff")


def build_repo(extra_commit: bool = True) -> tuple[str, str, str]:
    """A repo with a base migration, then a head commit that adds one more."""
    repo = tempfile.mkdtemp(prefix="migrange-")
    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=repo, check=True, env={**os.environ, **GIT_ENV})
    subprocess.run(["git", "config", "user.name", "ci"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.email", "ci@invalid"], cwd=repo, check=True)
    (pathlib.Path(repo) / "supabase" / "migrations").mkdir(parents=True)
    (pathlib.Path(repo) / "supabase" / "migrations" / "20260101000000_a.sql").write_text("CREATE TABLE a(id int);\n")
    subprocess.run(["git", "add", "-A"], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-q", "-m", "base"], cwd=repo, check=True, env={**os.environ, **GIT_ENV})
    base = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo, capture_output=True, text=True).stdout.strip()
    head = base
    if extra_commit:
        (pathlib.Path(repo) / "supabase" / "migrations" / "20260102000000_b.sql").write_text("CREATE TABLE b(id int);\n")
        subprocess.run(["git", "add", "-A"], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "adds a migration"], cwd=repo, check=True, env={**os.environ, **GIT_ENV})
        head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo, capture_output=True, text=True).stdout.strip()
    return repo, base, head


def detect(repo: str, body: str, *, event: str, before: str = "", pr_base: str = "",
           sha: str = "", git_stub: pathlib.Path | None = None) -> tuple[int, str, dict[str, str]]:
    env = {
        "EVENT_NAME": event,
        "PR_BASE": pr_base,
        "PUSH_BEFORE": before,
        "GITHUB_SHA": sha,
    }
    if git_stub is not None:
        git_stub.mkdir(parents=True, exist_ok=True)
        (git_stub / "git").write_text(
            "#!/bin/bash\n"
            'if [ "$1" = "diff" ]; then echo "fatal: bad object HEAD" >&2; exit 128; fi\n'
            'exec /usr/bin/git "$@"\n'
        )
        (git_stub / "git").chmod(0o755)
        env["PATH"] = f"{git_stub}:/usr/bin:/bin"
    out = pathlib.Path(repo) / "github_output"
    out.write_text("")
    proc = subprocess.run(
        ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", "-c", body],
        cwd=repo, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        env={**os.environ, "GITHUB_OUTPUT": str(out), **env},
    )
    outputs = {}
    for line in out.read_text().splitlines():
        if "=" in line:
            k, _, v = line.partition("=")
            outputs[k] = v
    return proc.returncode, proc.stdout, outputs


repo, base, head = build_repo()

rc, log, outs = detect(repo, DETECT, event="push", before=base, sha=head)
check("push with a new migration: exit", rc, 0)
check("push with a new migration: changed=true", outs.get("changed"), "true")

same_repo, same_base, same_head = build_repo(extra_commit=False)
rc, log, outs = detect(same_repo, DETECT, event="push", before=same_base, sha=same_head)
# BASE == the pushed commit is a genuinely empty range, not a broken one: honest answer is
# changed=false, exit 0. Asserting this keeps the fail-closed guard from being a blanket
# "always red" and proves it only fires when the range is unresolvable.
check("push where BASE equals HEAD: exit", rc, 0)
check("push where BASE equals HEAD: changed=false", outs.get("changed"), "false")

rc, log, outs = detect(repo, DETECT, event="push", before=base + "deadbeef", sha=head)
check("push with an unresolvable before: exit", rc, 0)
check("push with an unresolvable before: still finds the migration via HEAD^",
      outs.get("changed"), "true")

rc, log, outs = detect(repo, DETECT, event="pull_request", pr_base=base, sha=head)
check("pull_request exit", rc, 0)
check("pull_request changed=true", outs.get("changed"), "true")

# The 2026-11-30 shape: a resolvable-looking range whose diff dies.
stub = pathlib.Path(tempfile.mkdtemp(prefix="gitstub-"))
rc, log, outs = detect(repo, DETECT, event="push", before=base, sha=head, git_stub=stub)
check("failing git diff: step exits non-zero", rc != 0, True)
check("failing git diff: names itself", "::error::" in log, True)
check("failing git diff: does not claim changed=false", outs.get("changed"), None)

# A root commit: no BASE and no parent to fall back to.
root_repo = tempfile.mkdtemp(prefix="rootcommit-")
subprocess.run(["git", "init", "-q", "-b", "main"], cwd=root_repo, check=True, env={**os.environ, **GIT_ENV})
(pathlib.Path(root_repo) / "supabase" / "migrations").mkdir(parents=True)
(pathlib.Path(root_repo) / "supabase" / "migrations" / "20260101000000_a.sql").write_text("CREATE TABLE a(id int);\n")
subprocess.run(["git", "add", "-A"], cwd=root_repo, check=True)
subprocess.run(["git", "commit", "-q", "--allow-empty", "-m", "only commit"], cwd=root_repo, check=True,
               env={**os.environ, **GIT_ENV})
root_sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=root_repo, capture_output=True, text=True).stdout.strip()
rc, log, outs = detect(root_repo, DETECT, event="push", before=ZERO, sha=root_sha)
check("root commit with no range: fails closed instead of 'no migrations'", rc != 0, True)
check("root commit: names itself", "cannot establish a diff range" in log, True)

# --- 4. the canonical guard's detection, same treatment --------------------- #
CANON = step_body("_reusable-migration-guard.yml", "guard", lambda n: "Determine changed migration files" in n,
                  by_id="changed")

rc, log, outs = detect(repo, CANON, event="push", before=base, sha=head)
check("canonical guard: exit", rc, 0)
# The step emits `files<<EOF`, so the value never appears as a `k=v` line; the step also
# echoes the list to stdout ("Changed migrations:"), which is what these assert on.
check("canonical guard: lists the new migration", "20260102000000_b.sql" in log, True)
check("canonical guard: does not list the base migration", "20260101000000_a.sql" in log, False)

rc, log, outs = detect(repo, CANON, event="pull_request", pr_base=base, sha=head)
check("canonical guard pull_request: exit", rc, 0)
check("canonical guard pull_request: lists the new migration", "20260102000000_b.sql" in log, True)

rc, log, outs = detect(repo, CANON, event="pull_request", pr_base=ORPHAN, sha=head)
check("canonical guard with an orphaned PR base: exit", rc, 0)
check("canonical guard with an orphaned PR base: falls back to HEAD^, keeps checking",
      "20260102000000_b.sql" in log, True)

stub2 = pathlib.Path(tempfile.mkdtemp(prefix="gitstub2-"))
rc, log, outs = detect(repo, CANON, event="push", before=base, sha=head, git_stub=stub2)
check("canonical guard with a dying git diff: exits non-zero", rc != 0, True)
check("canonical guard with a dying git diff: names itself", "::error::" in log, True)
check("canonical guard with a dying git diff: emits no file list",
      "Changed migrations:" in log, False)

if failures:
    print("FAIL")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ok — ci-optimized's lint/type-check steps fail when their command fails, both "
      "migration-detection steps die loudly on a broken range instead of reporting a clean "
      "tree, and every install step stays a bare npm ci")
