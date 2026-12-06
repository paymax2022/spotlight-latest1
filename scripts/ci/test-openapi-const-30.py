#!/usr/bin/env python3
"""Gate the const-vs-version guard.

check-openapi-const-30.py decides on three things: the declared version, whether the key sits in
schema position, and whether it is reached through sample data. Every case is paired with the input
that must NOT fire - the same bytes under `3.1.0`, a field merely NAMED const, or the same key under
an `example:` - because a guard that simply never matched anything would otherwise pass. The
version pair runs the opposite way to its nullable twin: there 3.0 was the accepted side, here 3.0 is
the rejected one.

Runs offline against fixtures in a temp dir; the repository's own contracts are covered by the same
script inside the `hygiene` lane.
"""
from __future__ import annotations

import re
import subprocess
import sys
import tempfile
from pathlib import Path

GUARD = str(Path(__file__).resolve().parent / "check-openapi-const-30.py")
REPO = Path(__file__).resolve().parents[2]
results: list[tuple[str, bool, str]] = []

HEAD = "openapi: {ver}\ninfo:\n  title: fixture\n  version: '1'\npaths: {{}}\n"
SCHEMA = """
components:
  schemas:
    Handoff:
      type: object
      properties:
        mode: {type: string, const: human}
"""


def doc(root: Path, name: str, ver: str, body: str) -> str:
    path = root / name
    path.write_text(HEAD.format(ver=ver) + body)
    return str(path)


def run(targets: list[str], cwd: Path | None = None) -> tuple[int, str]:
    proc = subprocess.run([sys.executable, GUARD, *targets], capture_output=True, text=True, cwd=cwd)
    return proc.returncode, proc.stdout + proc.stderr


def case(label: str, want: int, *targets: str, cwd: Path | None = None,
         must_contain: str = "", must_not_contain: str = "") -> None:
    got, out = run(list(targets), cwd)
    ok = got == want
    if ok and must_contain:
        ok = must_contain in out
    if ok and must_not_contain:
        ok = must_not_contain not in out
    detail = "" if ok else f"exit {got}, want {want}"
    if ok is False and must_contain:
        detail += f"; expected {must_contain!r} in output"
    if ok is False and must_not_contain:
        detail += f"; did not expect {must_not_contain!r}"
    results.append((label, ok, (detail + "\n" + out) if detail else ""))


def line_of(path: str, needle: str, which: int = -1) -> int:
    """The 1-based line the guard is expected to report for `needle` in a written fixture."""
    hits = [i for i, l in enumerate(Path(path).read_text().splitlines(), 1) if needle in l]
    assert hits, f"{needle!r} not found in {path}"
    return hits[which]


with tempfile.TemporaryDirectory() as td:
    root = Path(td)

    # 1-2. The class, and the same bytes in the version where the keyword is real.
    case("3.0.3 + const is rejected", 1, doc(root, "a.yaml", "3.0.3", SCHEMA),
         must_contain="1 `const` key")
    case("3.1.0 + the same schema is accepted", 0, doc(root, "b.yaml", "3.1.0", SCHEMA),
         must_contain="OK every contract")

    # 3-4. The version is a NUMBER, not a string: 3.0.9 is still 3.0, 3.10.0 is past 3.1.
    case("3.0.9 is 3.0 - rejected", 1, doc(root, "c.yaml", "3.0.9", SCHEMA))
    case("3.10.0 is past 3.1 - accepted", 0, doc(root, "d.yaml", "3.10.0", SCHEMA))

    # 5. No readable version: the guard cannot name a vocabulary, so it does not accuse one.
    (root / "nov.yaml").write_text("info:\n  title: fixture\ncomponents:\n"
                                   "  schemas:\n    S: {type: object, properties: {m: {const: x}}}\n")
    case("a document with no openapi: key is not flagged", 0, str(root / "nov.yaml"))

    # 6-7. Value shape is irrelevant, unlike the nullable twin: `const` takes any instance, so an
    #      array or object value is the keyword used with a non-scalar constant, not a field name.
    case("3.0 + const with a SEQUENCE value is rejected", 1,
         doc(root, "seq.yaml", "3.0.3", """
components:
  schemas:
    S:
      type: object
      properties:
        picks: {type: array, const: [a, b]}
"""))
    case("3.0 + const with a MAPPING value is rejected", 1,
         doc(root, "map.yaml", "3.0.3", """
components:
  schemas:
    S:
      type: object
      properties:
        point: {type: object, const: {x: 1}}
"""))

    # 8-9. The one shape that IS a field name: a property literally called `const`. Case 9 proves the
    #      walker still sees a real keyword at the same depth, so 8 cannot be "the walker is blind".
    case("a property NAMED const is the author's data, not the keyword", 0,
         doc(root, "field.yaml", "3.0.3", """
components:
  schemas:
    S:
      type: object
      properties:
        const: {type: string, description: the constant name}
"""))
    case("same nesting plus a real keyword - the walker is not blind there", 1,
         doc(root, "field2.yaml", "3.0.3", """
components:
  schemas:
    S:
      type: object
      properties:
        const: {type: string, description: the constant name}
        mode: {type: string, const: human}
"""), must_contain="1 `const` key")

    # 10-13. Sample data. A contract may show an example payload that contains the word; that is an
    #        instance, and the guard must not tell anyone to edit their samples.
    case("const under example: is payload, not schema", 0,
         doc(root, "ex.yaml", "3.0.3", """
paths: {}
components:
  schemas:
    S:
      type: object
      example:
        const: true
"""))
    case("const inside an examples: list is payload", 0,
         doc(root, "exs.yaml", "3.0.3", """
paths: {}
components:
  schemas:
    S:
      type: object
      examples:
        - const: true
        - const: false
"""))
    case("const under default: is payload", 0,
         doc(root, "def.yaml", "3.0.3", """
paths: {}
components:
  schemas:
    S:
      type: object
      properties:
        cfg: {type: object, default: {const: keep}}
"""))
    case("the same document with a schema-level keyword does fire", 1,
         doc(root, "def2.yaml", "3.0.3", """
paths: {}
components:
  schemas:
    S:
      type: object
      properties:
        cfg: {type: object, default: {const: keep}}
        mode: {type: string, const: human}
"""), must_contain="1 `const` key")

    # 14. A count, not a boolean: the aggregate line must name how many keys and how many files.
    many = doc(root, "many.yaml", "3.0.3", """
components:
  schemas:
    S:
      type: object
      properties:
        a: {type: string, const: x}
        b: {type: string, const: y}
        c: {type: string, const: z}
""")
    case("three illegal keys count as three", 1, many, must_contain="3 `const` keys across 1 contract")

    # 15. The reported line is the line holding the keyword.
    pointed = doc(root, "line.yaml", "3.0.3", """
components:
  schemas:
    S:
      type: object
      properties:
        a: {type: string, description: fine}
        mode: {type: string, const: human}
""")
    want_line = line_of(pointed, "const: human")
    case("the error names the keyword's own line", 1, pointed,
         must_contain=f"line={want_line}")

    # 16. Two files, both reported - a loop that stopped at the first hit would report one contract.
    f1 = doc(root, "p.yaml", "3.0.3", SCHEMA)
    f2 = doc(root, "q.yaml", "3.0.3", SCHEMA)
    case("two offending files aggregate into one verdict", 1, f1, f2,
         must_contain="2 `const` keys across 2 contract(s)")

    # 17. Inline (block-form) schema, since a contract uses both styles.
    case("block-form schema is caught too", 1,
         doc(root, "block.yaml", "3.0.3", """
components:
  schemas:
    S:
      type: object
      properties:
        mode:
          type: string
          const: human
"""), must_contain="1 `const` key")

    # 18-20. Harness failures exit 2, never 0.
    bad = root / "broken.yaml"
    bad.write_text("openapi: 3.0.3\ncomponents: [unclosed\n")
    case("an uncomposable contract fails closed", 2, str(bad), must_contain="::error::")
    case("a file that does not exist fails closed", 2, str(root / "missing.yaml"))
    empty = root / "empty"
    empty.mkdir()
    (empty / "contracts").mkdir()
    subprocess.run(["git", "init", "-q", str(empty)], capture_output=True)
    case("discovery finding nothing fails closed", 2, cwd=empty,
         must_contain="inspected nothing")

    # 21. The guard's own denominator: the repository it ships in must be scanned whole.
    case("the repository's contracts all scan", 0, cwd=REPO,
         must_contain=f"contracts scanned: {len(list((REPO / 'contracts').glob('*.yaml')))}/")

    # 22. The real pre-fix bytes fire. The block below is copied verbatim from
    #     `origin/main:contracts/academy-assistant.openapi.yaml` (HandoffResponse), so the rule is
    #     shown against the contract that was broken rather than against an invented fixture. Case 23
    #     checks the excerpt has not drifted.
    PREFIX_BLOCK = """    HandoffResponse:
      type: object
      required: [conversation_id, ticket_id, mode, reply, offer_handoff]
      properties:
        conversation_id: { type: string, format: uuid }
        ticket_id: { type: string, format: uuid }
        ticket_number: { type: string }
        mode: { type: string, const: human }
        reply: { type: string }
        offer_handoff: { type: boolean, const: false }
"""
    case("the pre-fix HandoffResponse block fires with exactly 2 keys", 1,
         doc(root, "prefix.yaml", "3.0.3", "\ncomponents:\n  schemas:\n" + PREFIX_BLOCK),
         must_contain="2 `const` keys across 1 contract(s)")

    # 23. Freshness of that excerpt: every line of it must really be in origin/main's copy of the
    #     file. In a throwaway checkout with no `origin` remote this can only report a skip, which is
    #     why case 22 - not this one - carries the weight.
    orig = subprocess.run(["git", "show", "origin/main:contracts/academy-assistant.openapi.yaml"],
                          cwd=REPO, capture_output=True, text=True)
    if orig.returncode == 0:
        drifted = [l for l in PREFIX_BLOCK.splitlines() if l.strip() and l not in orig.stdout]
        results.append(("census: the embedded pre-fix block is verbatim from origin/main",
                        not drifted, f"{len(drifted)} line(s) not found: {drifted[:2]}" if drifted else ""))
    else:
        results.append(("census: the embedded pre-fix block is verbatim from origin/main", True,
                        "SKIPPED - origin/main is not a ref in this checkout"))

    # 23. The legal population is 5 keys in the two 3.1 contracts, and the guard leaves them alone.
    legal = 0
    for rel in ("contracts/crypto-swaps.openapi.yaml", "contracts/intake.openapi.yaml"):
        for l in (REPO / rel).read_text().splitlines():
            legal += len(re.findall(r"(?<![A-Za-z0-9_$-])const\s*:", l))
    case("the 5 legal 3.1 keys are still there and still pass", 0,
         *[str(REPO / r) for r in ("contracts/crypto-swaps.openapi.yaml", "contracts/intake.openapi.yaml")],
         must_contain="contracts scanned: 2/2")
    results.append(("census: the 3.1 population really holds 5 const keys (denominator, not a guess)",
                    legal == 5, f"counted {legal}, want 5" if legal != 5 else ""))

    # 24. The conversion preserved the claim: the two fields are single-member enums of the value the
    #     Go service returns (service.go:344-346 returns ModeHuman and false unconditionally).
    text = (REPO / "contracts/academy-assistant.openapi.yaml").read_text()
    ok24 = ("mode: { type: string, enum: [human] }" in text
            and "offer_handoff: { type: boolean, enum: [false] }" in text
            and "const" not in text)
    results.append(("repo: academy-assistant now states both constants as single-member enums",
                    ok24, "the expected enum lines are not in the contract" if not ok24 else ""))

failed = [r for r in results if not r[1]]
for label, ok, detail in results:
    print(("ok   " if ok else "FAIL ") + label)
    if detail:
        print("     " + detail.replace("\n", "\n     "))
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
