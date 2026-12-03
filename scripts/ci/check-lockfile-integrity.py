#!/usr/bin/env python3
"""Every lockfile entry must say where its bytes come from and what they hash to.

WHY
`npm ci` installs a package WITHOUT VERIFYING IT when its lockfile entry has no
`integrity` field, and installs it from whatever the resolver reaches for when
there is no `resolved`. That is not theoretical here: on 2026-12-03 the mobile
workspace carried 636 such entries out of 1133 - 56% of its dependency graph
installed unverified, on a rail that ships the Paystack card charge. All 636 were
introduced by one Dependabot commit (359765da4, PR #634), which rewrote the lock
without the registry metadata; the same commit also created the out-of-range
nested `react-dom/node_modules/scheduler@0.28.0` that PR #1236 removes. npm will
not backfill the fields on its own (`npm install --package-lock-only` and the
installed `node_modules/.package-lock.json` both leave them absent), so the hole
survived every subsequent `npm ci` and no lane looked at it.

This is the sibling of scripts/ci/check-npm-override-contracts.py: that guard
pins the versions npm resolves, this one pins the PROVENANCE of those versions.
Both are cheap, offline, and live in the required `hygiene` lane.

RULE
Every key of `packages` except the root "" must carry a non-empty `resolved` and
`integrity`, with exactly two exemptions:

  * `link: true` - a workspace/file link, which has no registry tarball.
  * a child of an entry that lists it in `bundleDependencies` - the bytes ship
    inside the parent tarball, so there is no separate URL or SRI. This is real:
    frontend-web's 6 remaining entries are all children of
    @tailwindcss/oxide-wasm32-wasi, whose own entry lists exactly those six.

FAILS CLOSED. An unreadable lock, a lockfileVersion that predates `packages`
(< 3), or a discovery step that finds no lockfile at all is reported as a harness
failure (exit 2) rather than a pass - a check that silently inspects nothing is
worse than no check, which is the lesson from the `which modules changed` lane.

Usage:
  python3 scripts/ci/check-lockfile-integrity.py [package-lock.json ...]
With no arguments the lockfiles come from `git ls-files -- '*package-lock.json'`.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT_KEY = ""
HARNESS_FAIL = 2


def discover() -> list[str]:
    try:
        out = subprocess.run(
            ["git", "ls-files", "-z", "--", "*package-lock.json"],
            capture_output=True,
            check=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError) as exc:
        print(f"::error::git ls-files failed, nothing was checked: {exc}")
        return []
    files = [f for f in out.decode("utf-8", "replace").split("\0") if f and "/node_modules/" not in f and not f.startswith("node_modules/")]
    return sorted(files)


def bundled_children(packages: dict) -> set[tuple[str, str]]:
    """(parent path, package name) pairs that legitimately have no URL/SRI."""
    pairs: set[tuple[str, str]] = set()
    for path, entry in packages.items():
        if not isinstance(entry, dict):
            continue
        bundle = entry.get("bundleDependencies")
        if not bundle:
            continue
        names = bundle if isinstance(bundle, list) else list(bundle)
        for name in names:
            if isinstance(name, str):
                pairs.add((path, name))
    return pairs


def is_bundled(path: str, name: str, bundles: set[tuple[str, str]]) -> bool:
    for parent, child in bundles:
        if path != parent and path.startswith(f"{parent}/node_modules/"):
            tail = path[len(f"{parent}/node_modules/"):]
            # A scoped package occupies two path segments.
            head = "/".join(tail.split("/")[:2]) if tail.startswith("@") else tail.split("/")[0]
            if head == child:
                return True
    return False


def package_name(path: str, entry: dict) -> str:
    declared = entry.get("name")
    if isinstance(declared, str) and declared:
        return declared
    tail = path.split("node_modules/")[-1]
    return "/".join(tail.split("/")[:2]) if tail.startswith("@") else tail.split("/")[0]


def check_file(lock: str) -> tuple[int, int, list[str]]:
    """Returns (violations, checked, notes). Raises on a harness failure."""
    text = Path(lock).read_text()
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"{lock}: unparseable JSON ({exc})") from exc
    version = data.get("lockfileVersion")
    packages = data.get("packages")
    if not isinstance(packages, dict):
        raise ValueError(
            f"{lock}: has no `packages` map (lockfileVersion={version!r}); "
            "this guard reads lockfileVersion 3+ only"
        )
    bundles = bundled_children(packages)
    violations: list[str] = []
    checked = 0
    exempt = 0
    for path, entry in packages.items():
        if path == ROOT_KEY or not isinstance(entry, dict):
            continue
        if entry.get("link") is True:
            exempt += 1
            continue
        name = package_name(path, entry)
        if is_bundled(path, name, bundles):
            exempt += 1
            continue
        checked += 1
        missing = [key for key in ("resolved", "integrity") if not str(entry.get(key) or "").strip()]
        if missing:
            violations.append(f"{lock}: {path} ({name}@{entry.get('version', '?')}) missing {' + '.join(missing)}")
    notes = [f"  {lock}: entries={len(packages)} checked={checked} exempt(bundled/link)={exempt} violations={len(violations)}"]
    return len(violations), checked, notes + [f"    {v}" for v in violations]


def main(argv: list[str]) -> int:
    targets = argv or discover()
    if not targets:
        print("::error::no package-lock.json discovered - the check inspected nothing, which is a failure")
        return HARNESS_FAIL
    print(f"lockfiles: {len(targets)}")
    total = 0
    for lock in targets:
        try:
            violations, checked, notes = check_file(lock)
        except (OSError, ValueError) as exc:
            print(f"::error::{exc}")
            return HARNESS_FAIL
        for line in notes:
            print(line)
        total += violations
    if total:
        print(f"::error::{total} lockfile entr{'y' if total == 1 else 'ies'} without resolved+integrity "
              "- npm ci installs those packages unverified. Backfill them (registry dist.tarball + "
              "dist.integrity, version-preserving) or justify each as a bundled/link entry.")
        return 1
    print(f"OK {len(targets)} lockfiles: every non-bundled entry carries resolved+integrity.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
