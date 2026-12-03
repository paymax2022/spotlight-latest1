#!/usr/bin/env python3
"""Gate the floating-specifier guard itself.

check-floating-specifiers.py decides with a set membership test over a stripped string,
so its two failure modes are both silent: a rule that stops biting (the set loses an
entry, the strip disappears) and a rule that bites too wide (substring matching would
flag `^1.0.0-rc.1`, an honest pre-release range). Every case below therefore asserts a
direction AND its opposite - each rejected label is re-run in a legal guise, and each
accepted range is re-run in the guise that must fail.

Runs offline against fixtures in a temp dir; the repository's own manifests are covered
by the same script inside the `hygiene` lane.
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

GUARD = str(Path(__file__).resolve().parent / "check-floating-specifiers.py")
results: list[tuple[str, bool, str]] = []


def write_manifest(root: Path, name: str, body: dict) -> str:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"name": "fixture", "version": "1.0.0", **body}, indent=2))
    return str(path)


def write_raw(root: Path, name: str, text: str) -> str:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return str(path)


def run(target: str, cwd: Path | None = None) -> tuple[int, str]:
    proc = subprocess.run([sys.executable, GUARD, target], capture_output=True, text=True, cwd=cwd)
    return proc.returncode, proc.stdout + proc.stderr


def case(label: str, want: int, target: str, cwd: Path | None = None) -> None:
    got, out = run(target, cwd)
    ok = got == want
    results.append((label, ok, "" if ok else f"exit {got}, want {want}\n{out}"))


with tempfile.TemporaryDirectory() as td:
    root = Path(td)

    # 1. A fully ranged manifest passes.
    case("ranged manifest passes", 0, write_manifest(root, "good/package.json", {
        "dependencies": {"a": "^1.2.3", "b": "2.0.0", "react-native": "~0.81.6"},
        "devDependencies": {"c": ">=1.0.0 <2"},
    }))

    # 2-5. Every rejected label, in each section the guard reads.
    for i, (section, label_value) in enumerate([
        ("dependencies", "latest"),
        ("devDependencies", "*"),
        ("peerDependencies", "next"),
        ("optionalDependencies", "beta"),
    ]):
        case(f"{label_value!r} in {section} is caught", 1, write_manifest(root, f"float{i}/package.json", {
            section: {"a": label_value},
        }))
    case("whitespace-only range is caught", 1, write_manifest(root, "blank/package.json", {
        "dependencies": {"a": "  "},
    }))
    case("empty-string range is caught", 1, write_manifest(root, "empty/package.json", {
        "dependencies": {"a": ""},
    }))

    # 6. The whole-string comparison, not a substring search: a pre-release range that
    #    CONTAINS a rejected tag name must stay legal.
    case("prerelease ranges are not caught by substring match", 0, write_manifest(root, "pre/package.json", {
        "dependencies": {"a": "^1.0.0-rc.1", "b": "~2.0.0-next.0", "c": "1.1.0-beta.2", "d": "0.9.0-alpha.4"},
    }))
    # ...and the same four keys do fail once each value is the bare tag, so case 6 cannot
    # be passing because the guard ignores those sections.
    case("the bare tags of case 6 do fail", 1, write_manifest(root, "pre-loose/package.json", {
        "dependencies": {"a": "rc", "b": "next", "c": "beta", "d": "alpha"},
    }))

    # 7. `overrides` is scoped out on purpose (check-npm-override-contracts.py owns it)...
    case("overrides wildcards are out of scope", 0, write_manifest(root, "ovr/package.json", {
        "dependencies": {"a": "^1.0.0"},
        "overrides": {"b": "*", "c": {"d": "latest"}},
    }))
    # ...but the scope-out must not be the parser missing `*` in general.
    case("the same '*' does fail in dependencies", 1, write_manifest(root, "ovr-loose/package.json", {
        "dependencies": {"b": "*"},
        "overrides": {"b": "*"},
    }))

    # 8. Non-range string forms npm accepts must not crash or trip the rule.
    case("alias and file forms are not floating", 0, write_manifest(root, "alias/package.json", {
        "dependencies": {"alias": "npm:real-pkg@^2.1.0", "local": "file:../pkg", "git": "github:owner/repo#v1.2.3"},
    }))

    # 9. Harness failures exit 2, never 0.
    broken = root / "broken/package.json"
    broken.parent.mkdir(parents=True, exist_ok=True)
    broken.write_text('{"name": "fixture", "dependencies": {')
    case("unparseable JSON fails closed", 2, str(broken))
    case("non-object top level fails closed", 2, write_raw(root, "array/package.json", "[1, 2, 3]"))
    case("dependencies as a list fails closed", 2, write_raw(root, "list/package.json", '{"name":"f","dependencies":["a","b"]}'))

    # 10. Discovery finding nothing is a failure, not a green board.
    empty = root / "emptydir"
    empty.mkdir()
    proc = subprocess.run([sys.executable, GUARD], capture_output=True, text=True, cwd=empty)
    results.append(("no manifests discovered fails closed", proc.returncode == 2, proc.stdout + proc.stderr))

    # 11. The real repository: every tracked manifest is inspected, no lockfile sneaks in
    #     (the `*package.json` glob matches package-lock.json), and the tree is clean.
    repo = Path(GUARD).resolve().parents[2]
    proc = subprocess.run([sys.executable, GUARD], capture_output=True, text=True, cwd=repo)
    discovered = 0
    listed = set()
    for line in proc.stdout.splitlines():
        if line.startswith("manifests: "):
            discovered = int(line.split(": ", 1)[1])
        if line.startswith("  ") and not line.startswith("   ") and ": declared=" in line:
            listed.add(line.strip().split(":", 1)[0].strip())
    expected = {
        "package.json",
        "frontend-web/package.json",
        "frontend-admin/package.json",
        "mobile-app/reactnative/package.json",
        "mobile-app/vue-quasar/package.json",
    }
    results.append(("repo discovery finds every manifest and no lockfile",
                    expected <= listed and discovered == len(listed)
                    and not any(p.endswith("package-lock.json") for p in listed),
                    f"discovered={discovered} listed={sorted(listed)}"))
    results.append(("repo manifests are clean", proc.returncode == 0, proc.stdout + proc.stderr))
    results.append(("the mobile CLI pin is what main now declares",
                    '"@react-native-community/cli"' in (repo / "mobile-app/reactnative/package.json").read_text()
                    and '"@react-native-community/cli": "latest"' not in (repo / "mobile-app/reactnative/package.json").read_text(),
                    "package.json still declares the dist-tag"))

failed = [r for r in results if not r[1]]
for label, ok, detail in results:
    print(f"{'ok  ' if ok else 'FAIL'} {label}")
    if not ok and detail:
        print("     " + detail.strip().replace("\n", "\n     ")[:900])
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
