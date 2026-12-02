#!/usr/bin/env python3
"""GitHub's Actions-schema facts this repo asserts against its own workflow files.

ONE home for the list, like .github/required-checks.py is for the required contexts. Two
readers so far, both in ci.yml's hygiene job:

  scripts/ci/test-changed-modules.py      audits every file in .github/workflows/
  scripts/ci/test-branch-protection-check.py  audits the job that hosts the protection
                                              read-back, by name

WHY THIS EXISTS. On 2026-11-29 a job in ci.yml gained `permissions: {administration:
read}` — a scope that reads plausibly and does not exist. GitHub does not ignore an
unknown scope and does not fail the step that used it: it refuses to load the FILE. The
run that appears is named by the file path, has ZERO jobs, produces no check-run and no
annotation, and so every required context that workflow reports simply never shows up.
PRs then hang on "Expected — waiting for status" with nothing red to read, and the
release gate has no lanes to wait on. The lane that would have named the typo —
`workflows (actionlint)` — is a job of ci.yml, so it went down with the file it lints.

That last part is the honest limit of this module: an audit that runs INSIDE ci.yml cannot
report ci.yml's own load failure. It protects the other 54 workflow files, and it protects
ci.yml for any edit that is valid YAML but schema-wrong AFTER the file loads again. For
the file itself the reliable guard is local, and .githooks/pre-push runs it before a push
of changed workflow files leaves the machine.
"""

from __future__ import annotations

import pathlib

# The scopes GitHub accepts under `permissions:`. Verified 2026-11-30 two ways: the list
# actionlint v1.7.12 prints when it rejects a key, and docs.github.com's GITHUB_TOKEN
# reference ("if you need a token that requires permissions that aren't available in the
# GITHUB_TOKEN, create a GitHub App or use a PAT as a secret"). `administration` is
# noticeably absent — repo admin is not grantable to a workflow token at all, which is
# why scripts/ci/check-branch-protection.py reads protection with a maintainer token.
LEGAL_SCOPES = frozenset({
    "actions", "artifact-metadata", "attestations", "checks", "contents", "deployments",
    "discussions", "id-token", "issues", "models", "packages", "pages", "pull-requests",
    "repository-projects", "security-events", "statuses",
})

# `permissions: read-all` / `write-all` are the documented shorthand for the whole set.
LEGAL_SHORTHAND = frozenset({"read-all", "write-all"})

LEGAL_LEVELS = frozenset({"read", "write", "none"})

WORKFLOWS_DIR = pathlib.Path(".github/workflows")


def permissions_findings(doc, label: str) -> list[str]:
    """Schema findings for one parsed workflow document.

    `label` names the file (plus a job when relevant) so a finding is actionable without
    opening anything. Returns [] for a workflow that sets no `permissions:` at all —
    inheriting the workflow level is the common case, not a defect.

    A mapping is the normal shape; a scalar is only legal as read-all/write-all; anything
    else (a list, a nested mapping) is a typo that GitHub refuses the same way it refuses
    an unknown scope.
    """
    findings: list[str] = []
    holders = [(f"{label} workflow", (doc or {}).get("permissions"))]
    for job_id, job in ((doc or {}).get("jobs") or {}).items():
        holders.append((f"{label} job {job_id}", (job or {}).get("permissions")))
    for where, perms in holders:
        if perms is None:
            continue
        if isinstance(perms, str):
            if perms not in LEGAL_SHORTHAND:
                findings.append(f"{where}: permissions is the string {perms!r}; only "
                                f"{'/'.join(sorted(LEGAL_SHORTHAND))} are legal")
            continue
        if not isinstance(perms, dict):
            findings.append(f"{where}: permissions must be a mapping or "
                            f"read-all/write-all, got {type(perms).__name__}")
            continue
        for key, value in perms.items():
            if key not in LEGAL_SCOPES:
                findings.append(
                    f"{where}: unknown permission scope {key!r} — GitHub refuses the "
                    "ENTIRE file, which yields a run with zero jobs and no check-run, so "
                    "every required context from this workflow stops reporting. Legal "
                    "scopes: " + ", ".join(sorted(LEGAL_SCOPES)))
            elif str(value) not in LEGAL_LEVELS:
                findings.append(f"{where}: {key}: {value!r} — a scope's value must be "
                                "one of " + ", ".join(sorted(LEGAL_LEVELS)))
    return findings


def scope_count(doc) -> int:
    """How many `permissions:` keys the document declares (so a scan that found nothing
    cannot be mistaken for a scan that passed)."""
    n = 0
    for holder in [doc] + list(((doc or {}).get("jobs") or {}).values()):
        perms = (holder or {}).get("permissions")
        if isinstance(perms, dict):
            n += len(perms)
        elif isinstance(perms, str):
            n += 1
    return n


def audit(root: pathlib.Path):
    """(files read, scope keys seen, findings) for every workflow in root.

    A file that is not parseable YAML is itself a finding: that is the same class of
    failure (GitHub will not load it), and it must not be skipped as "nothing to check".
    """
    import yaml  # local: audit() is the only path that needs it, and the import belongs
                 # with the parse it enables

    files = keys = 0
    findings: list[str] = []
    for wf in sorted((root / WORKFLOWS_DIR).glob("*.yml")):
        try:
            doc = yaml.safe_load(wf.read_text(encoding="utf-8"))
        except yaml.YAMLError as exc:
            findings.append(f"{wf.name}: not parseable YAML ({type(exc).__name__}) — "
                            "GitHub refuses the whole file")
            continue
        if not isinstance(doc, dict):
            findings.append(f"{wf.name}: top level is "
                            f"{type(doc).__name__}, not a mapping")
            continue
        files += 1
        keys += scope_count(doc)
        findings.extend(permissions_findings(doc, wf.name))
    return files, keys, findings


if __name__ == "__main__":
    import sys
    root = pathlib.Path(__file__).resolve().parents[2]
    files, keys, findings = audit(root)
    print(f"{files} workflow files, {keys} permission scope keys")
    for f in findings:
        print("  - " + f)
    sys.exit(1 if findings else 0)
