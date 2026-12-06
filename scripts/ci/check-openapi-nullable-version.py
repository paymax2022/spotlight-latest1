#!/usr/bin/env python3
"""A contract that declares OpenAPI 3.1 must not use `nullable`.

WHY
OpenAPI 3.1 is defined against JSON Schema 2020-12, where the `nullable` keyword does not exist;
3.0's `{type: string, nullable: true}` became `{type: [string, "null"]}`. So in a document that
DECLARES 3.1 the keyword is inert: a validator conforming to the version the file itself states
treats the field as non-nullable, and the spec silently means something narrower than the author
wrote. Redocly prints the symptom as ``Property `nullable' is not expected here``; it was 50 of
the 67 struct errors in the publishing repository's `openapi (validate all contracts)` lane.

MEASURED at `f524dcbb6` on 2026-12-06 (main is `1c7e098a3`; the flow-description fix changed no
nullable count): **310 `nullable` keys in 3 of the 46 contracts** - `academy` (280), `transport`
(23), `property` (7) - and every one of them sits in a file that declares `openapi: 3.1.0`. The
other **471 keys are legal and this guard must not touch them**: they live in 19 of the 30 files
declaring `openapi: 3.0.3`, and all 471 hold scalar `true`. That split is the whole rule: the defect
is the version declaration, not the keyword. All three files now lint clean with the CLI the
pipeline pins (`@redocly/cli@1.34.24`, uncapped: 280/23/7 errors -> 0/0/0 each), which is why the
fix is `type: [X, "null"]` rather than a downgrade of the declaration: downgrading 16 files to
3.0.3 to keep a dead keyword would forfeit the 3.1 idioms that `associations`,
`health-vet-admin-governance`, `intake`, `property` and `visitor` already use - those five declare
3.1 and write `type: [...]` today (93/2/1/9/2 such arrays). Two of the 310 sites had no `type` to
widen - `{ allOf: [ { $ref: … } ], nullable: true }` - and became
`anyOf: [ { $ref: … }, { type: 'null' } ]` instead.

RULE
Reject a mapping key `nullable` whose value is a scalar, when the document declares `openapi` 3.1
or later (compared as a numeric tuple, never string equality, so `3.10.0` and `3.2.0` both count).
The value is irrelevant - `nullable: false` is just as unknown to 3.1 as `nullable: true`, and code
that reads the keyword silently reads nothing. Two shapes are skipped, both because the word there
is an author's FIELD name rather than the OpenAPI keyword, and flagging them would tell someone to
rename their data: a `nullable` whose value is a MAPPING (an author with a column called `nullable`
writes `nullable: {type: boolean}`), and any `nullable` reached through `example`, `examples`,
`default` or `enum`, where the document holds a payload instance instead of a schema. Measured here
today: the 471 surviving keys all hold scalar `true`, so neither exclusion hides anything yet - but
18 contracts do carry `example`/`default`/`enum` blocks, and the second rule is what stops this
guard from condemning sample data tomorrow. An earlier draft instead skipped a scalar `nullable`
whose parent was reached through `properties:`; across all 46 contracts of `f524dcbb6` that clause
changed nothing - 310 hits with it, 310 without - so it was dropped rather than kept as an
unprovable way to hide a real hit.

FAILS CLOSED. Missing PyYAML, an uncomposable contract, or a discovery step that finds no file
exits 2: a check that inspected nothing must not read as a pass.

Usage:
  python3 scripts/ci/check-openapi-nullable-version.py [contracts/file.yaml ...]
With no arguments the files come from `git ls-files -- 'contracts/*.yaml' 'contracts/*.yml'`.
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

try:
    import yaml
except ImportError:  # pragma: no cover - environment failure, not a contract failure
    print("::error::PyYAML is required; the check inspected nothing")
    sys.exit(2)

HARNESS_FAIL = 2
# Keys whose subtree is sample data, not a schema: a `nullable` under them is a column name.
DATA_WORDS = {"example", "examples", "default", "enum"}


def discover() -> list[str]:
    try:
        out = subprocess.run(["git", "ls-files", "-z", "--", "contracts/*.yaml", "contracts/*.yml"],
                             capture_output=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError) as exc:
        print(f"::error::git ls-files failed, nothing was checked: {exc}")
        return []
    return sorted(f for f in out.decode("utf-8", "replace").split("\0") if f)


def version_tuple(root) -> tuple[int, ...] | None:
    if not isinstance(root, yaml.MappingNode):
        return None
    for k, v in root.value:
        if isinstance(k, yaml.ScalarNode) and k.value == "openapi" and isinstance(v, yaml.ScalarNode):
            parts = str(v.value).split(".")
            try:
                return tuple(int(p) for p in parts[:2])
            except ValueError:
                return None
    return None


def too_new(ver: tuple[int, ...] | None) -> bool:
    """3.1 and later removed `nullable`; 3.0.x and unknown versions are allowed to use it."""
    return bool(ver) and ver >= (3, 1)


def scan(path: str) -> list[tuple[str, int, tuple[int, ...]]]:
    text = Path(path).read_text()
    root = yaml.compose(text)
    if root is None:
        return []
    ver = version_tuple(root)
    hits: list[tuple[str, int, tuple[int, ...]]] = []

    def walk(node, in_data: bool):
        # `in_data` marks a subtree that is a payload instance, not a schema: a contract may show an
        # example row whose column is literally called `nullable`, and that is data, not the keyword.
        if isinstance(node, yaml.MappingNode):
            for key, val in node.value:
                name = key.value if isinstance(key, yaml.ScalarNode) else None
                if name == "nullable" and isinstance(val, yaml.ScalarNode) and not in_data:
                    hits.append((path, key.start_mark.line + 1, ver or ()))
                walk(val, in_data or name in DATA_WORDS)
        elif isinstance(node, yaml.SequenceNode):
            for item in node.value:
                walk(item, in_data)

    walk(root, False)
    return hits


def main(argv: list[str]) -> int:
    targets = argv or discover()
    if not targets:
        print("::error::no contracts discovered - the check inspected nothing, which is a failure")
        return HARNESS_FAIL
    bad: list[tuple[str, int, tuple[int, ...]]] = []
    versions: dict[str, int] = {}
    unreadable = []
    for f in targets:
        try:
            root = yaml.compose(Path(f).read_text())
        except FileNotFoundError:
            print(f"::error::{f} does not exist")
            return HARNESS_FAIL
        except yaml.YAMLError as exc:
            unreadable.append(f"{f}: {exc}")
            continue
        if root is None:
            unreadable.append(f"{f}: empty document")
            continue
        ver = version_tuple(root)
        versions[".".join(str(x) for x in (ver or ()))] = versions.get(".".join(str(x) for x in (ver or ())), 0) + 1
        if too_new(ver):
            try:
                bad += scan(f)
            except (OSError, yaml.YAMLError) as exc:
                print(f"::error::{f}: {exc}")
                return HARNESS_FAIL
    if unreadable:
        for u in unreadable:
            print(f"::error::{u}")
        return HARNESS_FAIL
    print(f"contracts scanned: {len(targets)}/{len(targets)}")
    print("declared versions: " + ", ".join(f"{k or '?'}x{v}" for k, v in sorted(versions.items())))
    if bad:
        files = sorted({f for f, _, _ in bad})
        for f, line, ver in bad[:40]:
            print(f"::error file={f},line={line}::`nullable` is not an OpenAPI { '.'.join(str(x) for x in ver) } keyword")
        if len(bad) > 40:
            print(f"  ... {len(bad) - 40} more of the same class")
        print(f"::error::{len(bad)} `nullable` keys across {len(files)} contract(s) that declare 3.1+ "
              f"- use `type: [X, \"null\"]` instead, or declare 3.0.3 if the keyword is what you mean. "
              f"Offending files: {', '.join(files)}")
        return 1
    print("OK every contract that declares OpenAPI 3.1+ avoids `nullable` "
          "(3.0.x contracts may still use it - it is legal there).")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
