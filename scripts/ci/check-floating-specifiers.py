#!/usr/bin/env python3
"""Every dependency a workspace declares must name a range, not a moving label.

WHY
`"@react-native-community/cli": "latest"` sat in the mobile manifest from 2026-11-04
(638302acd) until this guard's introducing PR removed it. `npm ci` was never affected -
the lock wins - but `npm install` is not: it re-resolves the dist-tag against the live
registry every time. On 2026-12-03 the registry's `latest` for that package was 21.1.1,
published 2026-12-02, while our lock installed 21.0.0. So any developer or lane that
reached for `npm install` - which this repo does, see docs/audit/E2E_TEST_MATRIX.md:121 -
silently retargeted a build tool to a version nothing had built with, and rewrote the
lock to match. That is the same class of defect as the two override regressions behind
scripts/ci/check-npm-override-contracts.py (#1228) and the 636 unverifiable lock entries
behind scripts/ci/check-lockfile-integrity.py (#1239): a dependency that changes without
a commit saying so.

RULE
A declared range in `dependencies`, `devDependencies`, `peerDependencies` or
`optionalDependencies` may not be a bare dist-tag or wildcard. Rejected, after
whitespace stripping:

    latest  next  beta  alpha  rc  *  (empty string)

Comparison is on the WHOLE normalized string, never a substring: `^1.0.0-rc.1` and
`~2.0.0-next.0` are pre-release RANGES and stay legal. That distinction is pinned in
both directions by scripts/ci/test-floating-specifiers.py.

SCOPED OUT ON PURPOSE
  * `overrides` values. An override's `*` means "every copy of this package in the
    tree", which is the mechanism's point; a dependency's `*` means "whatever the
    registry calls current". The override question is already answered by
    check-npm-override-contracts.py, which additionally pins that the substituted
    version still satisfies every consumer's declared range.
  * `package-lock.json` files. Their root `packages[""]` mirrors the manifest, so a
    stale mirror is noise rather than intent - and npm rewrites it on the next
    `npm install --package-lock-only`. Only the manifest is the contract.

FAILS CLOSED. An unparseable manifest, or a discovery step that finds no manifest at
all, exits 2 instead of 0: a check that inspects nothing must not read as a pass.

Usage:
  python3 scripts/ci/check-floating-specifiers.py [package.json ...]
With no arguments the manifests come from `git ls-files -- '*package.json'`.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

SECTIONS = ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies")
FLOATING = {"latest", "next", "beta", "alpha", "rc", "*", ""}
HARNESS_FAIL = 2


def discover() -> list[str]:
    try:
        out = subprocess.run(
            ["git", "ls-files", "-z", "--", "*package.json"],
            capture_output=True,
            check=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError) as exc:
        print(f"::error::git ls-files failed, nothing was checked: {exc}")
        return []
    files = [
        f
        for f in out.decode("utf-8", "replace").split("\0")
        if f
        and f.endswith("package.json")
        and f != "package-lock.json"
        and not f.endswith("package-lock.json")
        and "/node_modules/" not in f
        and not f.startswith("node_modules/")
    ]
    return sorted(files)


def check_file(manifest: str) -> tuple[int, int, list[str]]:
    """Returns (violations, declared, notes). Raises on a harness failure."""
    text = Path(manifest).read_text()
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"{manifest}: unparseable JSON ({exc})") from exc
    if not isinstance(data, dict):
        raise ValueError(f"{manifest}: top level is {type(data).__name__}, not an object")
    violations: list[str] = []
    declared = 0
    for section in SECTIONS:
        deps = data.get(section) or {}
        if not isinstance(deps, dict):
            raise ValueError(f"{manifest}: `{section}` is {type(deps).__name__}, not an object")
        for name, rng in deps.items():
            declared += 1
            if not isinstance(rng, str):
                # Aliases (`npm:pkg@1.2.3`), `workspace:` and `file:` forms are not
                # floating tags; only strings can name a dist-tag, and an object
                # here would be malformed anyway. Treat non-strings as checked.
                continue
            if rng.strip() in FLOATING:
                violations.append(
                    f"{manifest}: {section}[{name}] = {rng!r} - a moving label, not a range"
                )
    notes = [f"  {manifest}: declared={declared} floating={len(violations)}"]
    return len(violations), declared, notes + [f"    {v}" for v in violations]


def main(argv: list[str]) -> int:
    targets = argv or discover()
    if not targets:
        print("::error::no package.json discovered - the check inspected nothing, which is a failure")
        return HARNESS_FAIL
    print(f"manifests: {len(targets)}")
    total = 0
    declared_total = 0
    for manifest in targets:
        try:
            violations, declared, notes = check_file(manifest)
        except (OSError, ValueError) as exc:
            print(f"::error::{exc}")
            return HARNESS_FAIL
        for line in notes:
            print(line)
        total += violations
        declared_total += declared
    if total:
        print(f"::error::{total} dependency{' is' if total == 1 else 's are'} declared as a dist-tag or `*` "
              "- `npm install` will re-resolve those against whatever the registry calls current and "
              "rewrite the lock. Pin the version the lock already installs, or a range you mean to allow.")
        return 1
    print(f"OK {len(targets)} manifests: all {declared_total} declared ranges are semver ranges.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
