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

A refused read is NOT drift, and it is not one single thing either.
`GET /repos/{owner}/{repo}/branches/{branch}/protection` is an admin-only endpoint: the
runner's `GITHUB_TOKEN` cannot be granted it — there is no `administration` permission
scope for a workflow, so the strongest token CI holds is the one that answers
`403 Resource not accessible by integration`. Asking that token makes the read a
standing "could not tell", so the checker first asks the repo view
(`.permissions.admin`, the same predicate GitHub applies here) who it is holding:

  admin=false               `status=NOT_AUTHORISED`, exit 0, no amber. The read is
                            unavailable by design; a warning on every push to main is
                            noise, and noise is what makes people ignore the reds.
  admin=true, read refused  `status=unreadable` + `::warning::`. The token can see the
                            endpoint and did not get an answer, which IS news. GitHub
                            also answers 404 for "this branch has no protection", and an
                            admin token means that 404, so it is reported as an EMPTY
                            enforced set — i.e. `UNPROTECTED`, which is drift, not a shrug.
  --strict                  either refusal is a failure (an owner cron that expects the
                            read to work should hear when it does not).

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


def line(branch: str, res: dict, reason: str = "") -> str:
    if not res["readable"]:
        # Two different refusals, and only one of them is worth an operator's attention.
        if reason == "not-authorised":
            return (f"branch={branch} status=NOT_AUTHORISED declared={res['declared']} "
                    "enforced=? (this token has no repo admin, so protection is not "
                    "readable by it — set BRANCH_PROTECTION_READ_TOKEN to make this real)")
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


def gh_api(*args) -> subprocess.CompletedProcess | None:
    try:
        return subprocess.run(["gh", "api", *args], capture_output=True, text=True,
                              timeout=60)
    except (OSError, subprocess.SubprocessError):
        return None


def make_admin_probe(repo: str):
    """A cached yes/no/unknown for "can this token read branch protection".

    `.permissions.admin` on the repo view is the authenticated viewer's own flag, which is
    the predicate GitHub applies to the protection endpoint, so this settles the 404
    ambiguity without parsing status strings. None means the question itself could not be
    asked, and an unknown is treated as the louder case.
    """
    cache: dict[str, bool | None] = {}

    def probe() -> bool | None:
        if "v" not in cache:
            proc = gh_api(f"repos/{repo}", "-q", ".permissions.admin")
            cache["v"] = None if proc is None or proc.returncode != 0 \
                else proc.stdout.strip() == "true"
        return cache["v"]

    return probe


def make_reader(repo: str, probe=None):
    def fetch_enforced(branch: str):
        """GitHub's enforced set, or None when the read was refused.

        `gh api` exits non-zero on 403/404; an empty ARRAY is a successful read and
        must not be collapsed into that None, or an unprotected branch would look
        merely unreadable. A 404 to a token that IS admin means "no protection on this
        branch" (GitHub's documented answer), so it is reported as the empty set rather
        than a refusal — the difference is the whole point of the check. To a token that
        is not admin, 404 hides which of the two it was, so it stays a refusal and main()
        calls it NOT_AUTHORISED.
        """
        proc = gh_api(f"repos/{repo}/branches/{branch}/protection",
                      "-q", ".required_status_checks.contexts")
        if proc is None:
            return None
        if proc.returncode == 0:
            try:
                rows = json.loads(proc.stdout or "null")
            except json.JSONDecodeError:
                return None
            return rows if isinstance(rows, list) else None
        if probe is not None and probe() is True and "404" in (proc.stderr or ""):
            return []
        return None

    return fetch_enforced


def main(argv: list[str] | None = None, fetch=None, probe=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    ap.add_argument("--file", type=pathlib.Path,
                    default=required_checks.DEFAULT_FILE)
    ap.add_argument("--strict", action="store_true",
                    help="treat any unreadable protection read as failure (the read "
                         "needs repo admin; off by default so a token that was never "
                         "granted it cannot fake a red, and cannot fake a green either)")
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

    probe = probe or (make_admin_probe(args.repo) if args.repo else (lambda: None))
    fetch = fetch or make_reader(args.repo, probe)
    drift = refused = not_authorised = 0
    admin: bool | None = None
    for branch in branches:
        declared = required_checks.contexts_for(sections, branch, args.file.name)
        res = compare(declared, fetch(branch))
        reason = ""
        if not res["readable"]:
            # Ask who we are once, and only because a read was refused.
            if admin is None:
                admin = probe()
            reason = "not-authorised" if admin is False else ""
        print(line(branch, res, reason))
        for text in summarize(branch, res):
            print(text)
        if not res["readable"]:
            if reason == "not-authorised":
                not_authorised += 1
            else:
                refused += 1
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
    if refused:
        # The token should have been able to read this and did not: that is news, and it
        # stays an amber even off --strict, because drift could be hiding behind it.
        print(f"::warning::protection for {refused} branch(es) could not be read with a "
              "token that claims repo admin, so drift on them is UNCHECKED rather than "
              "absent", file=sys.stderr)
        if args.strict:
            return 1
    if not_authorised:
        if args.strict:
            print(f"::error::{not_authorised} branch(es) could not be read because this "
                  "token has no repo admin, and --strict was passed: run it with a "
                  "maintainer token (BRANCH_PROTECTION_READ_TOKEN in CI)",
                  file=sys.stderr)
            return 1
        print(f"protection for {not_authorised} branch(es) is not readable by this "
              "token (no repo admin), so it is UNVERIFIED here — run with a maintainer "
              "token or set BRANCH_PROTECTION_READ_TOKEN", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
