#!/usr/bin/env python3
"""Gate the lockfile-provenance guard itself.

check-lockfile-integrity.py parses JSON and reasons about path nesting, so its
failure mode is a rule that quietly stops biting - the same class of bug that made
the override guard need test-npm-override-contracts.py. Every case here asserts
BOTH directions: an exemption must pass with its marker and fail once the marker
is removed, so a typo in the exemption predicate cannot turn the lane green.

Runs offline against fixtures in a temp dir; the repo's real lockfiles are covered
by the same script inside the `hygiene` lane.
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

GUARD = str(Path(__file__).resolve().parent / "check-lockfile-integrity.py")
results: list[tuple[str, bool, str]] = []


def write_lock(root: Path, name: str, packages: dict, version: int = 3) -> str:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w") as fh:
        json.dump({"name": "fixture", "lockfileVersion": version, "requires": True, "packages": packages}, fh, indent=2)
    return str(path)


def run(target: str) -> tuple[int, str]:
    proc = subprocess.run([sys.executable, GUARD, target], capture_output=True, text=True)
    return proc.returncode, proc.stdout + proc.stderr


def case(label: str, want: int, target: str) -> None:
    got, out = run(target)
    ok = got == want
    results.append((label, ok, "" if ok else f"exit {got}, want {want}\n{out}"))


def entry(version: str, resolved: bool = True, integrity: bool = True, **extra) -> dict:
    row = {"version": version}
    if resolved:
        row["resolved"] = f"https://registry.npmjs.org/x/-/x-{version}.tgz"
    if integrity:
        row["integrity"] = "sha512-" + "A" * 80 + "=="
    row.update(extra)
    return row


with tempfile.TemporaryDirectory() as td:
    root = Path(td)

    # 1. A complete lock passes.
    case("complete lock passes", 0, write_lock(root, "good/package-lock.json", {
        "": {"name": "fixture"},
        "node_modules/a": entry("1.0.0"),
    }))

    # 2/3. Each missing half on its own is a violation - proves the guard checks
    # both fields rather than only one.
    case("missing integrity is caught", 1, write_lock(root, "no-int/package-lock.json", {
        "": {"name": "fixture"},
        "node_modules/a": entry("1.0.0", integrity=False),
    }))
    case("missing resolved is caught", 1, write_lock(root, "no-res/package-lock.json", {
        "": {"name": "fixture"},
        "node_modules/a": entry("1.0.0", resolved=False),
    }))
    case("empty-string metadata is caught", 1, write_lock(root, "blank/package-lock.json", {
        "": {"name": "fixture"},
        "node_modules/a": {"version": "1.0.0", "resolved": "", "integrity": ""},
    }))

    # 4. Bundled children are exempt - and the exemption is really the marker.
    bundles = {
        "": {"name": "fixture"},
        "node_modules/parent": entry("2.0.0", bundleDependencies=["child", "@scope/boxed"]),
        "node_modules/parent/node_modules/child": entry("1.1.0", resolved=False, integrity=False),
        "node_modules/parent/node_modules/@scope/boxed": entry("3.3.3", resolved=False, integrity=False),
    }
    case("bundled children exempt", 0, write_lock(root, "bundled/package-lock.json", bundles))
    loosened = json.loads(json.dumps(bundles))
    loosened["node_modules/parent"]["bundleDependencies"] = ["unrelated"]
    case("bundled exemption is not vacuous", 1, write_lock(root, "bundled-loose/package-lock.json", loosened))

    # 5. link entries are exempt, and only while flagged.
    links = {
        "": {"name": "fixture"},
        "node_modules/local": {"version": "file:../local", "link": True},
    }
    case("link entry exempt", 0, write_lock(root, "link/package-lock.json", links))
    unlinked = json.loads(json.dumps(links))
    unlinked["node_modules/local"].pop("link")
    case("link exemption is not vacuous", 1, write_lock(root, "link-loose/package-lock.json", unlinked))

    # 6. Harness failures exit 2, never 0.
    bad = root / "broken/package-lock.json"
    bad.parent.mkdir(parents=True, exist_ok=True)
    bad.write_text('{"lockfileVersion": 3, "packages": {')
    case("unparseable JSON fails closed", 2, str(bad))
    # A pre-`packages` lock cannot be inspected at all, so it must not read as clean.
    legacy = root / "legacy/package-lock.json"
    legacy.parent.mkdir(parents=True, exist_ok=True)
    legacy.write_text(json.dumps({"name": "fixture", "lockfileVersion": 1,
                                  "dependencies": {"a": {"version": "1.0.0"}}}))
    case("lock with no packages map fails closed", 2, str(legacy))

    # 7. Discovery finding nothing is a failure, not a green board.
    empty = root / "emptydir"
    empty.mkdir()
    proc = subprocess.run([sys.executable, GUARD], capture_output=True, text=True, cwd=empty)
    results.append(("no lockfiles discovered fails closed", proc.returncode == 2, proc.stdout + proc.stderr))

    # 8. The real repository: the census line must name every tracked lockfile, so
    # "0 discovered" can never read as a pass, and the tree must be clean.
    repo = Path(GUARD).resolve().parents[2]
    proc = subprocess.run([sys.executable, str(GUARD)], capture_output=True, text=True, cwd=repo)
    discovered = 0
    listed = set()
    for line in proc.stdout.splitlines():
        if line.startswith("lockfiles: "):
            discovered = int(line.split(": ", 1)[1])
        if line.startswith("  ") and "package-lock.json:" in line:
            listed.add(line.strip().split(":", 1)[0].strip())
    expected = {
        "package-lock.json",
        "frontend-web/package-lock.json",
        "frontend-admin/package-lock.json",
        "mobile-app/reactnative/package-lock.json",
    }
    results.append(("repo discovery finds every workspace lockfile", expected <= listed and discovered == len(listed),
                    f"discovered={discovered} listed={sorted(listed)}"))
    results.append(("repo lockfiles are clean", proc.returncode == 0, proc.stdout + proc.stderr))

failed = [r for r in results if not r[1]]
for label, ok, detail in results:
    print(f"{'ok  ' if ok else 'FAIL'} {label}")
    if not ok and detail:
        print("     " + detail.strip().replace("\n", "\n     ")[:900])
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
