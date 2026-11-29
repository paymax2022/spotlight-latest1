#!/usr/bin/env python3
"""Assert that what GitHub ENFORCES for a branch equals what this repo DECLARES.

.github/required-checks.txt says of itself: "Listing a check here changes nothing on
GitHub until someone runs the apply script for that branch. That gap is how this file
and `main`'s live protection drifted apart (AUD-TEST-003)." This is the other half of
that sentence — the read-back. It asks GitHub, for every branch the file declares,
which contexts it actually requires, and goes red when the two sets disagree in
either direction:

  declared but not enforced   a gate that exists on paper only. This is the shape
                              `main` was in: 14 contexts declared, 5 enforced, so nine
                              lanes — including the secrets scan — voted on nothing.
  enforced but not declared   protection that requires a context no workflow is
                              obliged to produce. Every PR then sits forever on
                              "Expected — waiting for status", which is indistinguishable
                              from a hung release, and the fix someone reaches for is
                              to delete the requirement.
  enforced set is empty       the branch is unprotected. Reported as drift, never as
                              "nothing to compare", because an empty list is GitHub
                              ANSWERING.

A refused read is NOT drift and is not silence. `GITHUB_TOKEN` needs `administration:
read` for this endpoint, and a runner whose token lacks it gets 403/404 back. Then the
default is a `::warning::` and exit 0, because a lane that turns red for a permission
it was never granted teaches people to ignore the red that means something. Pass
`--strict` (owner cron, or any token that does have admin read) and an unreadable
branch becomes a failure instead.

Usage:
  python3 scripts/ci/check-branch-protection.py
  python3 scripts/ci/check-branch-protection.py --repo owner/name --strict
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]

# Same single parser the apply script uses, so this check and the thing it would fix
# can never disagree about what the file means.
_rc_spec = importlib.util.spec_from_file_location(
    "required_checks_parser", ROOT / "scripts/ci/required-checks.py"
)
required_checks = importlib.util.module_from_spec(_rc_spec)
_rc_spec.loader.exec_module(required_checks)


def compare(declared: list[str], enforced) -> dict:
    """Pure set arithmetic. `enforced is None` means GitHub would not answer.

    `declared` arrives as a list because ORDER is the file's business (it is what the
    apply script sends), but membership is GitHub's, so both sides are compared as
    sets: a reordered file is not drift, and treating it as drift would make this lane
    cry every time someone tidies the list.
    """
    d, e = set(declared), set(enforced or ())
    return {
        "readable": enforced is not None,
        "declared": len(d),
        "enforced": len(e) if enforced is not None else 0,
        "missing": sorted(d - e),   # declared, not enforced
        "extra": sorted(e - d),     # enforced, not declared
    }


def line(branch: str, res: dict) -> str:
    if not res["readable"]:
        return (f"branch={branch} status=unreadable declared={res['declared']} "
                "enforced=? (GitHub refused the protection read)")
    if res["enforced"] == 0:
        state = "UNPROTECTED"
    elif res["missing"] or res["extra"]:
        state = "DRIFT"
    else:
        state = "ok"
    return (f"branch={branch} status={state} declared={res['declared']} "
            f"enforced={res['enforced']} missing={len(res['missing'])} "
            f"extra={len(res['extra'])}")


def summarize(branch: str, res: dict) -> list[str]:
    """Human lines naming the actual contexts — a count alone is not actionable."""
    out: list[str] = []
    if not res["readable"]:
        return out
    for ctx in res["missing"]:
        out.append(f"  {branch}: declared but NOT enforced -> `{ctx}`")
    for ctx in res["extra"]:
        out.append(f"  {branch}: enforced but NOT declared -> `{ctx}`")
    if res["enforced"] == 0:
        out.append(f"  {branch}: GitHub reports no required contexts, so this branch "
                   "merges with no gate at all")
    return out


def make_reader(repo: str):
    def fetch_enforced(branch: str):
        """GitHub's enforced set, or None when the read was refused.

        `gh api` exits non-zero on 403/404; an empty ARRAY is a successful read and
        must not be collapsed into that None, or an unprotected branch would look
        merely unreadable.
        """
        try:
            proc = subprocess.run(
                ["gh", "api", f"repos/{repo}/branches/{branch}/protection",
                 "-q", ".required_status_checks.contexts"],
                capture_output=True, text=True, timeout=60,
            )
        except (OSError, subprocess.SubprocessError):
            return None
        if proc.returncode != 0:
            return None
        try:
            rows = json.loads(proc.stdout or "null")
        except json.JSONDecodeError:
            return None
        return rows if isinstance(rows, list) else None

    return fetch_enforced


def main(argv: list[str] | None = None, fetch=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    ap.add_argument("--file", type=pathlib.Path,
                    default=required_checks.DEFAULT_FILE)
    ap.add_argument("--strict", action="store_true",
                    help="treat an unreadable protection read as failure (needs "
                         "administration:read; off by default so a permission gap "
                         "cannot fake a green gate or a false red)")
    args = ap.parse_args(argv)

    if not args.repo and fetch is None:
        print("::error::--repo or GITHUB_REPOSITORY is required", file=sys.stderr)
        return 2

    try:
        sections = required_checks.load(args.file)
    except required_checks.ChecksFileError as exc:
        # A malformed declaration cannot be compared, and half a list is how a gate
        # disappears quietly. Loud, always, strict or not.
        print(f"::error::{exc}", file=sys.stderr)
        return 2

    branches = [name for name in sections if name != "all"]
    if not branches:
        print(f"::error::{args.file.name} declares no @<branch> sections, so nothing "
              "in this repo is gated by it", file=sys.stderr)
        return 2

    fetch = fetch or make_reader(args.repo)
    drift = unreadable = 0
    for branch in branches:
        declared = required_checks.contexts_for(sections, branch, args.file.name)
        res = compare(declared, fetch(branch))
        print(line(branch, res))
        for text in summarize(branch, res):
            print(text)
        if not res["readable"]:
            unreadable += 1
            continue
        if res["missing"] or res["extra"] or res["enforced"] == 0:
            drift += 1

    if drift:
        print(f"::error::{drift} branch(es) have branch protection that disagrees with "
              f"{args.file.name}. Fix: GITHUB_TOKEN=<admin token> "
              f"scripts/ci/apply-branch-protection.sh <branch>  (it PUTs the whole "
              "object, so preview with scripts/ci/required-checks.py --branch <branch>)",
              file=sys.stderr)
        return 1
    if unreadable:
        if args.strict:
            print(f"::error::{unreadable} branch(es) could not be read and --strict was "
                  "passed: grant the token administration:read or drop --strict",
                  file=sys.stderr)
            return 1
        print(f"::warning::protection for {unreadable} branch(es) could not be read with "
              "this token (needs `administration: read`), so drift on them is UNCHECKED "
              "rather than absent", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
