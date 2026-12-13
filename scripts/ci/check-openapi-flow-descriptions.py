#!/usr/bin/env python3
"""No flow-style OpenAPI mapping may carry a bare multi-word key.

WHY
`{ description: PIN invalid, tier limit exceeded, or feature disabled }` parses. That is
the problem, not the relief. In a YAML FLOW mapping a comma separates entries, so the
document above is three entries: `description: "PIN invalid"` plus the two bare keys
`tier limit exceeded` and `or feature disabled`, each with a null value. `yaml.safe_load`
reports success and the OpenAPI reader sees a response object with a truncated
description and two invented properties. Redocly names them exactly:

    transfers.openapi.yaml: 57:65 error  struct Property `or feature disabled' is not expected here

which is why the publishing repository's `openapi (validate all contracts)` lane has been
red on every sync since the files carrying them landed.

This repository's own gate cannot see the class, and the two blind spots are structural:
  * `.github/workflows/_reusable-openapi-validate.yml` step 1 calls `yaml.safe_load` over
    all 46 contracts. It proves the file is parseable, never that the parse is the intent.
  * Step 2 runs `redocly lint`, which WOULD report them, over a 6-file allowlist
    (openapi, voting, estate, restaurant, doctor, associations) that shares no file with
    the 22 carrying damage. Measured 2026-12-06 at main 1c7e098a3: 77 damaged mappings,
    22 files, zero of them allowlisted. `contracts/CONTRACTS_STATUS.md` documents the fix
    pattern ("Unquoted descriptions with special characters ... should be quoted") and
    attributes it to openapi.yaml, whose descriptions have since been quoted - the defect
    survived in the vertical contracts nobody lints.

RULE
Compose each contract and walk every MappingNode with `flow_style` true. Reject any entry
whose value node spans zero characters - a bare token. In OpenAPI no flow mapping entry is
legitimately valueless: every key here is a field name (`description`, `name`, `type`,
`format`, `schema`, `required`, `content`) with something after the colon. A valueless entry
therefore means the preceding value was cut at a comma, and the tail became a property.
Measuring the missing value rather than a space in the key is deliberate: `BNPL`, `catalog`
and `in kobo` are as much damage as `or feature disabled`, and a space test misses them.

SCOPED OUT ON PURPOSE
  * Block mappings. `description: a, b` in block style is one scalar; no comma damage is
    possible, so flagging it would be noise.
  * An explicitly empty value: `{ description: "" }` or `{ nullable: null }`. Its value node
    spans characters (or says null on purpose), so it is not a bare token.
  * Already-quoted keys (`"foo bar": ...`). Quoted means deliberate, which is the whole
    distinction this guard draws.
  * Everything else Redocly reports. `academy.openapi.yaml` alone carries 331 structural
    errors of other kinds; widening the lint allowlist is a different change than stopping
    the description-splitting class, and this guard is precise enough to run on all 46.

FAILS CLOSED. A missing PyYAML, a contract that will not compose, or a discovery step that
finds no contract at all exits 2 - a check that inspected nothing must not read as a pass.

Usage:
  python3 scripts/ci/check-openapi-flow-descriptions.py [file.yaml ...]
With no arguments the files come from `git ls-files -- 'contracts/*.yaml' 'contracts/*.yml'`.
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

EXIT_CLEAN, EXIT_DAMAGE, EXIT_TOOL = 0, 1, 2

try:
    import yaml
except ImportError:
    print("::error::PyYAML is not importable. The contract scan did not run; it did not pass.")
    sys.exit(EXIT_TOOL)


def bare_entry(key, value) -> bool:
    """True when a flow mapping entry is a token with no value.

    `{ description: PIN invalid, tier limit exceeded, or feature disabled }` gives three
    entries: `description` with a value, then `tier limit exceeded` and `or feature disabled`
    with none. The value node of a bare token occupies zero characters, so its marks coincide
    - that is the whole test, and it catches a one-word token like `BNPL` which a
    "key contains a space" rule walks straight past (measured: 4 such mappings).
    """
    return (
        isinstance(key, yaml.ScalarNode)
        and isinstance(value, yaml.ScalarNode)
        and value.value in (None, "")
        and value.start_mark.index == value.end_mark.index
    )


def walk(node, path: str, out: list[dict]) -> None:
    if isinstance(node, yaml.MappingNode):
        if node.flow_style:
            offenders = [k.value for k, v in node.value if bare_entry(k, v)]
            if offenders:
                out.append({
                    "line": node.start_mark.line + 1,
                    "end_line": node.end_mark.line + 1,
                    "path": path,
                    "keys": offenders,
                })
        for k, v in node.value:
            key = k.value if isinstance(k, yaml.ScalarNode) else "?"
            walk(v, f"{path}/{key}", out)
    elif isinstance(node, yaml.SequenceNode):
        for i, item in enumerate(node.value):
            walk(item, f"{path}[{i}]", out)


def discover(argv: list[str]) -> list[Path]:
    if argv:
        return [Path(a) for a in argv]
    proc = subprocess.run(
        ["git", "ls-files", "--", "contracts/*.yaml", "contracts/*.yml"],
        capture_output=True, text=True,
    )
    if proc.returncode != 0:
        print(f"::error::git ls-files failed: {proc.stderr.strip()}")
        sys.exit(EXIT_TOOL)
    return [Path(line) for line in proc.stdout.splitlines() if line.strip()]


def main() -> int:
    files = discover([a for a in sys.argv[1:] if not a.startswith("--")])
    missing = [f for f in files if not f.is_file()]
    if missing:
        print(f"::error::named file(s) do not exist: {', '.join(str(m) for m in missing)}")
        return EXIT_TOOL
    if not files:
        print("::error::no contracts discovered. The contract scan did not run; it did not pass.")
        return EXIT_TOOL

    scanned, damaged_files, damaged = 0, 0, 0
    for f in files:
        try:
            doc = yaml.compose(f.read_text(encoding="utf-8"))
        except (yaml.YAMLError, OSError, UnicodeDecodeError) as exc:
            print(f"::error::{f} could not be composed: {exc}")
            return EXIT_TOOL
        if doc is None:
            continue
        scanned += 1
        hits: list[dict] = []
        walk(doc, "", hits)
        if not hits:
            continue
        damaged_files += 1
        damaged += len(hits)
        for h in hits:
            span = f"{h['line']}" if h["line"] == h["end_line"] else f"{h['line']}-{h['end_line']}"
            keys = ", ".join(repr(k) for k in h["keys"])
            print(f"::error file={f},line={h['line']}::flow mapping at {span} parses extra "
                  f"keys {keys} - quote the value at {h['path']}")
            print(f"  {str(f)}:{span}  {h['path']}\n      invented key(s): {keys}")

    print(f"\ncontracts scanned: {scanned}/{len(files)}")
    print(f"damaged mappings: {damaged} across {damaged_files} file(s)")
    if damaged:
        print("Fix by quoting the value, which is what contracts/CONTRACTS_STATUS.md prescribes:")
        print('  { description: "PIN invalid, tier limit exceeded, or feature disabled" }')
        return EXIT_DAMAGE
    print("no flow mapping splits an unquoted description at a comma")
    return EXIT_CLEAN


if __name__ == "__main__":
    sys.exit(main())
