#!/usr/bin/env python3
"""A contract that declares OpenAPI 3.0 must not use `const`.

WHY
OpenAPI 3.0's Schema Object is a subset of JSON Schema **Draft 4** plus a few named additions
(`nullable`, `discriminator`, `readOnly`, `example`…). `const` is a **Draft 6** keyword, so it is not
part of the 3.0 vocabulary: `{type: string, const: human}` in a document that declares
`openapi: 3.0.3` constrains nothing. A validator conforming to the version the file states reads
"any string". The 3.0 spelling of "exactly one value" is a single-member `enum`:
`{type: string, enum: [human]}`. Redocly prints the symptom as ``Property `const' is not expected
here``.

This is the mirror image of `check-openapi-nullable-version.py`, which guards the other direction:
`nullable` is legal in 3.0 and dead in 3.1; `const` is dead in 3.0 and legal in 3.1. The two guards
share the discovery, version-reading and fail-closed code and deliberately do NOT share a file,
because a rule that reads one keyword cannot be relaxed without silently relaxing the other.

MEASURED at `f129689af` on 2026-12-06 (46 contracts, 30 declaring 3.0.3 and 16 declaring 3.1.0):
**7 `const` keys total - 2 illegal, 5 legal.** The 2 illegal ones are both in
`contracts/academy-assistant.openapi.yaml`, which declares 3.0.3: `HandoffResponse.mode`
`{type: string, const: human}` at line 458 and `HandoffResponse.offer_handoff`
`{type: boolean, const: false}` at line 460. Both claims are TRUE of the code -
`backend/internal/academy/assistant/service.go:344-346` returns `Mode: ModeHuman` and
`OfferHandoff: false` unconditionally - so the fix is to say them in the vocabulary the file
declares, not to delete them; `enum` is already this file's idiom two lines later
(`Conversation.mode` is `{type: string, enum: [bot, human]}`). The **5 legal keys stay untouched**:
4 in `crypto-swaps` and 1 in `intake`, all three of those files declaring 3.1.0. Census of the other
Draft-6+/3.1 keywords in the 3.0.x population - `contains`, `propertyNames`, `if`/`then`/`else`,
`dependentRequired`, `dependentSchemas`, `$defs` - is **zero**, so this guard covers the whole class
as it exists today and does not speculate about the rest of it.

RULE
Reject a mapping key `const` when the document declares `openapi` below 3.1 (compared as a numeric
tuple, never string equality, so `3.0.9` is 3.0 and `3.1.0` is not). A document with no readable
`openapi:` value is not flagged - the guard cannot say which vocabulary it chose.

The key's VALUE SHAPE is deliberately irrelevant, and that is the one place this guard differs from
its nullable twin. `nullable` is specified as a boolean, so a `nullable` whose value is a mapping is
an author's column rather than the keyword; `const` takes *any instance* as its value, so
`const: [a, b]` and `const: {x: 1}` are the keyword used with an array/object constant. Skipping
non-scalars would be a hole, not a safety valve. Two shapes are skipped instead, both because the
word there is not the keyword: any `const` reached through `example`, `examples`, `default` or
`enum` (a payload instance, not a schema - 18 of the 46 contracts carry such blocks), and a `const`
whose immediate parent key is `properties` (that is a FIELD the author named `const`, and the rule
would otherwise tell them to rename their data). Measured here, neither exclusion hides a hit today:
all 7 keys hold scalars, none sits under a data word, and none is named by a `properties` block.
Both exclusions are kept because each has a fixture that turns red when the clause is deleted - they
are mutation-proved, not assumed. That is the test the nullable arc applied to its own draft: a
`properties:` clause that changed nothing across the 46 contracts (310 hits with it, 310 without)
was deleted rather than kept as an unprovable way to hide a real hit.

FAILS CLOSED. Missing PyYAML, an uncomposable contract, or a discovery step that finds no file exits
2: a check that inspected nothing must not read as a pass.

Usage:
  python3 scripts/ci/check-openapi-const-30.py [contracts/file.yaml ...]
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
# Keys whose subtree is sample data, not a schema: a `const` under them is a value, not the keyword.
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


def too_old(ver: tuple[int, ...] | None) -> bool:
    """`const` needs 3.1; 3.0.x documents may not use it. An unknown version is not flagged."""
    return bool(ver) and ver < (3, 1)


def scan(path: str) -> list[tuple[str, int, tuple[int, ...]]]:
    text = Path(path).read_text()
    root = yaml.compose(text)
    if root is None:
        return []
    ver = version_tuple(root)
    hits: list[tuple[str, int, tuple[int, ...]]] = []

    def walk(node, parent: str | None, in_data: bool):
        # `in_data` marks a subtree that is a payload instance, not a schema; `parent == "properties"`
        # marks a mapping key that is a FIELD name. Neither is the keyword.
        if isinstance(node, yaml.MappingNode):
            for key, val in node.value:
                name = key.value if isinstance(key, yaml.ScalarNode) else None
                if name == "const" and not in_data and parent != "properties":
                    hits.append((path, key.start_mark.line + 1, ver or ()))
                walk(val, name, in_data or name in DATA_WORDS)
        elif isinstance(node, yaml.SequenceNode):
            for item in node.value:
                walk(item, parent, in_data)

    walk(root, None, False)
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
        key = ".".join(str(x) for x in (ver or ())) or "?"
        versions[key] = versions.get(key, 0) + 1
        if too_old(ver):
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
    print("declared versions: " + ", ".join(f"{k}x{v}" for k, v in sorted(versions.items())))
    if bad:
        files = sorted({f for f, _, _ in bad})
        for f, line, ver in bad[:40]:
            print(f"::error file={f},line={line}::`const` is not an OpenAPI { '.'.join(str(x) for x in ver) } keyword")
        if len(bad) > 40:
            print(f"  ... {len(bad) - 40} more of the same class")
        print(f"::error::{len(bad)} `const` keys across {len(files)} contract(s) that declare OpenAPI 3.0.x "
              f"- a single-member `enum: [value]` is the 3.0 spelling of the same claim. "
              f"Offending files: {', '.join(files)}")
        return 1
    print("OK every contract that declares OpenAPI 3.0.x avoids `const` "
          "(3.1+ contracts may use it - it is legal there).")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
