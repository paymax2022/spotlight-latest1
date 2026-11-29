#!/usr/bin/env python3
"""Pins scripts/ci/check-branch-protection.py. Runs in ci.yml's secret-hygiene job.

The check compares two sets, and both directions of disagreement have different,
expensive failure modes: a declared-but-unenforced context means a merge that looks
gated and is not, and an enforced-but-undeclared one means every PR sits forever on
"Expected". So each direction gets its own case, plus the two ways this could be
faked green — treating an empty enforced set as "unreadable", and passing while
GitHub refuses the read at all. Sub-second: `fetch` is injected, no network.
"""

import contextlib
import importlib.util
import io
import os
import pathlib
import sys
import tempfile
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location(
    "cbp", ROOT / "scripts/ci/check-branch-protection.py")
cbp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cbp)

failures = []
ran = 0
CHECKS_FILE = ROOT / ".github/required-checks.txt"


def check(name, got, want):
    global ran
    ran += 1
    if got != want:
        failures.append(f"{name}: got {got!r}, want {want!r}")


def decl(text):
    """A throwaway declaration file, so branch fixtures need no repo edits. It lives
    in the temp dir the caller made, so it is cleaned up with it."""
    path = tmp[0] / f"fixture-{len(tmp)}-checks.txt"
    path.write_text(text, encoding="utf-8")
    tmp.append(path)
    return path


def run(argv, fetch):
    """main() with both streams captured; returns (rc, stdout, stderr)."""
    out, err = io.StringIO(), io.StringIO()
    saved = {k: os.environ.pop(k, None) for k in ("GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY")}
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = cbp.main(argv, fetch=fetch)
    finally:
        for k, v in saved.items():
            if v is not None:
                os.environ[k] = v
    return rc, out.getvalue(), err.getvalue()


def declared_main():
    return cbp.required_checks.contexts_for(
        cbp.required_checks.load(CHECKS_FILE), "main", CHECKS_FILE.name)


# --- compare() is pure set arithmetic ----------------------------------------
A, B, C = "backend (go build + vet) / verify", "secrets-scan", "workflows (actionlint)"

# Order is the FILE's business (it is what apply-branch-protection.sh sends), not
# GitHub's. Would break if compare() diffed lists: tidying the file would read as drift.
check("reorder is not drift",
      cbp.compare([A, B], [B, A]),
      {"readable": True, "declared": 2, "enforced": 2, "missing": [], "extra": []})
# THE 5-vs-14 CASE: nine gates exist on paper only.
check("declared-not-enforced lands in missing",
      cbp.compare([A, B, C], [A, B])["missing"], [C])
# The other direction blocks merges, and is invisible to the apply script.
check("enforced-not-declared lands in extra",
      cbp.compare([A], [A, C])["extra"], [C])
# An empty enforced set is GitHub ANSWERING: the branch has no gate. Collapsing it
# into None (the "could not read" value) would report it as merely unchecked.
check("empty enforced set is readable", cbp.compare([A], [])["readable"], True)
check("None enforced is unreadable", cbp.compare([A], None)["readable"], False)

# --- the status line distinguishes the three states ---------------------------
check("ok line", "status=ok" in cbp.line("main", cbp.compare([A], [A])), True)
check("unprotected is named, not counted as unreadable",
      "status=UNPROTECTED" in cbp.line("main", cbp.compare([A], [])), True)
check("unreadable never claims a count it does not have",
      "status=unreadable" in cbp.line("main", cbp.compare([A], None)), True)

# --- main() exit codes, with the API replaced ---------------------------------
with tempfile.TemporaryDirectory() as td:
    tmp = [pathlib.Path(td)]
    one = decl("@main\nbackend\nfrontend-web\n")

    rc, out, _ = run(["--repo", "x/y", "--file", str(one)],
                     lambda b: ["frontend-web", "backend"])
    check("matching set -> 0", rc, 0)
    check("matching set prints ok", "status=ok declared=2 enforced=2" in out, True)

    rc, out, err = run(["--repo", "x/y", "--file", str(one)],
                       lambda b: ["backend"])
    check("a missing gate -> 1", rc, 1)
    check("drift names the context", "frontend-web" in out + err, True)
    check("drift tells you the fix", "apply-branch-protection.sh" in err, True)

    rc, out, err = run(["--repo", "x/y", "--file", str(one)],
                       lambda b: ["backend", "frontend-web", "ghost-lane"])
    check("an undeclared requirement -> 1", rc, 1)
    check("names the ghost", "ghost-lane" in out + err, True)

    # Both directions at once still reports both; a first-match return would hide one.
    rc, out, err = run(["--repo", "x/y", "--file", str(one)],
                       lambda b: ["backend", "ghost-lane"])
    check("missing + extra -> 1", rc, 1)
    check("missing still named when there is also an extra",
          "declared but NOT enforced" in out + err, True)
    check("extra still named when something is also missing",
          "enforced but NOT declared" in out + err, True)

    rc, out, err = run(["--repo", "x/y", "--file", str(one)], lambda b: [])
    check("unprotected branch -> 1", rc, 1)
    check("says it merges with no gate", "no required contexts" in out + err, True)

    # A refused read must not look like a green gate. Default: loud warning, exit 0.
    rc, out, err = run(["--repo", "x/y", "--file", str(one)], lambda b: None)
    check("unreadable without --strict -> 0", rc, 0)
    check("unreadable warns it is UNCHECKED", "UNCHECKED" in err, True)
    check("unreadable is not printed as ok", "status=ok" in out, False)
    # --strict is the owner cron's setting, where the token really does have
    # administration:read and a refusal is itself the incident.
    rc, out, err = run(["--repo", "x/y", "--file", str(one), "--strict"],
                       lambda b: None)
    check("unreadable with --strict -> 1", rc, 1)

    # Every declared branch is checked, and one clean branch must not mask a dirty one.
    two = decl("@main\nbackend\n@develop\nfrontend-web\n")
    rc, out, err = run(["--repo", "x/y", "--file", str(two)],
                       lambda b: ["backend"] if b == "main" else [])
    check("second branch is still compared", rc, 1)
    check("first branch still printed ok", "branch=main status=ok" in out, True)
    check("second branch reported unprotected",
          "branch=develop status=UNPROTECTED" in out, True)

    # A malformed declaration cannot be compared, and half a list is how a gate goes
    # missing. This must be louder than --strict, not a skip.
    bad = decl("backend\n@main\nfrontend-web\n")
    rc, out, err = run(["--repo", "x/y", "--file", str(bad)], lambda b: ["backend"])
    check("context before any section -> 2", rc, 2)
    check("names the line", ":1:" in err, True)
    orphan = decl("@all\nbackend\n")
    rc, out, err = run(["--repo", "x/y", "--file", str(orphan)], lambda b: ["backend"])
    check("file with no @<branch> sections -> 2", rc, 2)

# --- the real repo's declaration still resolves -------------------------------
check("main declares 14 contexts", len(declared_main()), 14)
check("main's declared set is unique", len(set(declared_main())), 14)
check("the secrets gate is in main's set", "secrets-scan" in declared_main(), True)

# The live read-back that makes this whole file worth running: today GitHub's enforced
# set equals the declaration (applied 2026-11-29), so a fixture-free pass is possible
# only when the token can read it. Here the fetcher is the declaration itself, which
# proves main() agrees with the parser rather than re-deriving the list.
rc, out, _ = run(["--repo", "x/y", "--file", str(CHECKS_FILE)],
                 lambda b: declared_main())
check("main() on the real file with a matching read -> 0", rc, 0)

# --- wiring: a test that nothing runs is a test that protects nothing ---------
# Read the workflow STRUCTURALLY, not with a substring grep. A grep for
# "administration: read" is satisfied by prose containing that phrase — the job's own
# comment says it twice — so the first draft of this assertion passed with the grant
# deleted from `permissions:` (mutation-proven). Same for a comment naming a script
# instead of running it. Parsing the YAML is the only way these three claims mean what
# they say. PyYAML is already a dependency of this job: test-release-summary.sh reads
# ci.yml with yaml.safe_load, so an ImportError here would fail that step first.
import yaml  # noqa: E402  (kept next to its use so the wiring block reads as one unit)

ci_text = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
job = yaml.safe_load(ci_text)["jobs"]["secret-hygiene"]

check("the lane that hosts this check is itself a required context",
      job["name"] in declared_main(), True)
perms = job.get("permissions") or {}
check("its job grants administration:read (the endpoint needs it)",
      perms.get("administration"), "read")
check("and keeps contents:read", perms.get("contents"), "read")

steps = {s.get("name", ""): s for s in job["steps"]}
run_all = "\n".join(str(s.get("run", "")) for s in job["steps"])
check("the required job RUNS the drift check",
      "scripts/ci/check-branch-protection.py" in run_all, True)
check("the required job RUNS this test too",
      "scripts/ci/test-branch-protection-check.py" in run_all, True)
# Without a token `gh api` cannot authenticate, and the check degrades to its own
# amber forever — a lane that is permanently "unchecked" is worse than a missing one,
# because it looks like it exists. Pin the env on the step that does the read.
read_step = next((s for s in job["steps"]
                  if "check-branch-protection.py" in str(s.get("run", ""))), None)
check("the read step is given the runner token",
      "github.token" in str((read_step or {}).get("env", {})), True)
check("the read step is not --strict (a permission gap must not fake a red)",
      "--strict" in str((read_step or {}).get("run", "")), False)
check("both steps are named, like every other step in this job",
      [s.get("name") for s in job["steps"] if "branch-protection" in str(s.get("run", ""))],
      ["Test the branch-protection drift check",
       "Check branch protection matches required-checks.txt"])
check("steps dict sanity: the two new steps exist",
      all(k in steps for k in ("Test the branch-protection drift check",
                               "Check branch protection matches required-checks.txt")), True)


if failures:
    print("FAIL")
    for f in failures:
        print("  " + f)
    sys.exit(1)
print(f"ok — branch-protection drift check pinned ({ran} checks: "
      f"both drift directions, unprotected vs unreadable, the strict split, "
      f"{len(declared_main())} declared contexts for main, and the ci.yml wiring)")
