#!/usr/bin/env python3
"""Gate the nullable-vs-version guard.

check-openapi-nullable-version.py decides on two things at once: the document's declared version
and the position of the key. Both failure modes are silent, so every case below is paired with the
input that must NOT fire - a legal 3.0.3 contract, an array type, a field merely NAMED nullable, or
the same bytes under a different version string. Without those opposites a guard that simply never
matches anything would pass.

Runs offline against fixtures in a temp dir; the repository's own contracts are covered by the same
script inside the `hygiene` lane.
"""
from __future__ import annotations

import re
import subprocess
import sys
import tempfile
from pathlib import Path

GUARD = str(Path(__file__).resolve().parent / "check-openapi-nullable-version.py")
results: list[tuple[str, bool, str]] = []

HEAD = "openapi: {ver}\ninfo:\n  title: fixture\n  version: '1'\npaths: {{}}\n"


def doc(root: Path, name: str, ver: str, body: str) -> str:
    path = root / name
    path.write_text(HEAD.format(ver=ver) + body)
    return str(path)


def run(target: str, cwd: Path | None = None) -> tuple[int, str]:
    proc = subprocess.run([sys.executable, GUARD, target], capture_output=True, text=True, cwd=cwd)
    return proc.returncode, proc.stdout + proc.stderr


def case(label: str, want: int, target: str, cwd: Path | None = None,
         must_contain: str = "", must_not_contain: str = "") -> None:
    got, out = run(target, cwd)
    ok = got == want
    if ok and must_contain:
        ok = must_contain in out
    if ok and must_not_contain:
        ok = must_not_contain not in out
    detail = "" if ok else f"exit {got}, want {want}"
    if must_contain and ok is False:
        detail += f"; expected {must_contain!r} in output"
    results.append((label, ok, (detail + "\n" + out) if detail else ""))


def line_of(path: str, needle: str, which: int = -1) -> int:
    """The 1-based line the guard is expected to report for `needle` in a written fixture."""
    hits = [i for i, l in enumerate(Path(path).read_text().splitlines(), 1) if needle in l]
    assert hits, f"{needle!r} not found in {path}"
    return hits[which]


with tempfile.TemporaryDirectory() as td:
    root = Path(td)

    # 1-2. The class, and the shape that fixes it.
    case("3.1 + nullable is rejected", 1, doc(root, "a.yaml", "3.1.0", """
components:
  schemas:
    Ticket:
      type: object
      properties:
        closed_at:
          type: string
          nullable: true
"""), must_contain="1 `nullable` key")
    case("3.1 + type array is the accepted form", 0, doc(root, "b.yaml", "3.1.0", """
components:
  schemas:
    Ticket:
      type: object
      properties:
        closed_at:
          type: [string, "null"]
"""))

    # 3-4. The rule keys on the DECLARATION, not on the bytes: identical content, two versions.
    same_body = """
components:
  schemas:
    Ticket:
      type: object
      properties:
        closed_at:
          type: string
          nullable: true
"""
    case("3.0.3 + nullable stays legal (471 real keys depend on this)", 0,
         doc(root, "c.yaml", "3.0.3", same_body))
    case("the very same document under 3.1.0 is rejected", 1,
         doc(root, "d.yaml", "3.1.0", same_body))

    # 5-6. Numeric version compare, not string equality.
    case("a later minor (3.10.0) is still 3.1+", 1, doc(root, "e.yaml", "3.10.0", same_body))
    case("3.0.9 is not 3.1+", 0, doc(root, "f.yaml", "3.0.9", same_body))

    # 7-8. The value is irrelevant, but a non-scalar is not the keyword.
    case("nullable: false is rejected too", 1, doc(root, "g.yaml", "3.1.0", """
components:
  schemas:
    Ticket:
      type: object
      properties:
        closed_at:
          type: string
          nullable: false
"""))
    case('a quoted "true" is rejected too', 1, doc(root, "h.yaml", "3.1.0", """
components:
  schemas:
    Ticket:
      type: object
      properties:
        closed_at:
          type: string
          nullable: "true"
"""))

    # 9-10. A FIELD named nullable holds a schema, not a scalar - and the walker still reads it.
    case("a FIELD named nullable is not the keyword", 0, doc(root, "i.yaml", "3.1.0", """
components:
  schemas:
    ColumnSpec:
      type: object
      properties:
        nullable:
          type: boolean
"""))
    jy = doc(root, "j.yaml", "3.1.0", """
components:
  schemas:
    ColumnSpec:
      type: object
      properties:
        nullable:
          type: boolean
          nullable: true
""")
    case("the same nesting with a real keyword does fire", 1, jy,
         must_contain=f"line={line_of(jy, 'nullable: true')}")

    # 11. Deep inline positions: paths -> content -> schema.
    ky = doc(root, "k.yaml", "3.1.0", """
paths:
  /x:
    get:
      responses:
        '200':
          content:
            application/json:
              schema:
                type: object
                properties:
                  note:
                    type: string
                    nullable: true
""")
    case("nullable inside an inline response schema is found", 1, ky,
         must_contain=f"line={line_of(ky, 'nullable: true')}")

    # 12. No version declared: do not guess.
    nodiff = """
components:
  schemas:
    Ticket:
      type: object
      properties:
        closed_at:
          type: string
          nullable: true
"""
    p = root / "l.yaml"
    p.write_text("info:\n  title: fixture\n  version: '1'\npaths: {}\n" + nodiff)
    case("a document with no openapi key is not judged", 0, str(p))

    # 14. A field literally NAMED nullable, declared as a schema: the value is a mapping, so the
    # word is column metadata from the API author and the guard has no business renaming it.
    case("a nullable FIELD declared as {type: boolean} is not the keyword", 0,
         doc(root, "o.yaml", "3.1.0", """
components:
  schemas:
    ColumnSpec:
      type: object
      properties:
        nullable: { type: boolean, default: true }
"""))

    # 15-17. Payload instances: `example` and `examples` hold rows, not schemas. Case 17 is the
    # opposite that proves the flag is not simply blinding the walker to that subtree.
    case("a `nullable` inside example: is sample data, not the keyword", 0,
         doc(root, "p.yaml", "3.1.0", """
components:
  schemas:
    ColumnSpec:
      type: object
      example:
        name: closed_at
        nullable: true
"""))
    case("a `nullable` inside an examples: list is sample data too", 0,
         doc(root, "q.yaml", "3.1.0", """
components:
  schemas:
    ColumnSpec:
      type: object
      examples:
        - name: id
          nullable: true
"""))
    oy = doc(root, "r.yaml", "3.1.0", """
components:
  schemas:
    ColumnSpec:
      type: object
      example:
        name: closed_at
        nullable: true
      properties:
        closed_at: { type: string, nullable: true }
""")
    case("the same document still reports the schema-level keyword", 1, oy,
         must_contain=f"line={line_of(oy, 'nullable: true')}")

    # 18. Multiple keys in one file are all reported, and the count is honest.
    case("every site in a file is counted", 1, doc(root, "m.yaml", "3.1.0", """
components:
  schemas:
    A:
      type: object
      properties:
        x: { type: string, nullable: true }
        y: { type: integer, nullable: true }
      nullable: true
"""), must_contain="3 `nullable` keys")

    # 19-21. Harness failures exit 2, never 0.
    broken = root / "n.yaml"
    broken.write_text("openapi: 3.1.0\ncomponents: {\n")
    case("unparseable YAML fails closed", 2, str(broken))
    case("an absent file fails closed", 2, str(root / "does-not-exist.yaml"))
    empty = root / "empty"
    empty.mkdir()
    proc = subprocess.run([sys.executable, GUARD], capture_output=True, text=True, cwd=empty)
    results.append(("no contracts discovered fails closed", proc.returncode == 2, proc.stdout + proc.stderr))

    # 22-24. The repository itself.
    repo = Path(GUARD).resolve().parents[2]
    proc = subprocess.run([sys.executable, GUARD], capture_output=True, text=True, cwd=repo)
    out = proc.stdout + proc.stderr
    results.append(("repo: every contract is scanned, not a subset",
                    "contracts scanned: 46/46" in out, out))
    results.append(("repo: the version census is the measured split (30 x 3.0, 16 x 3.1)",
                    "3.0x30" in out and "3.1x16" in out, out))
    results.append(("repo: no 3.1 contract still declares nullable", proc.returncode == 0, out))
    # The 3.0.3 half of the tree must still carry the keyword: a guard that passes because the
    # walker lost every hit would leave this line unchanged, so pin the population it protects.
    # Counted independently of the guard, by line token - block-form-only counting reported 33 of
    # the real 471, because these contracts are written compact (`x: { type: string, nullable: true }`).
    legal, declared, carrying, block_only = 0, 0, 0, 0
    for f in sorted((repo / "contracts").glob("*.yaml")):
        text = f.read_text()
        ver = re.search(r"(?m)^openapi:\s*[\"']?(\d+)\.(\d+)", text)
        if not ver or (int(ver.group(1)), int(ver.group(2))) >= (3, 1):
            continue
        declared += 1
        hits = [l for l in text.splitlines() if re.search(r"(?<![A-Za-z0-9_-])nullable\s*:", l)]
        if hits:
            carrying += 1
            legal += len(hits)
            block_only += sum(1 for l in hits if l.strip().startswith("nullable:"))
    results.append(("repo: the legal population (471 keys, 19 of the 30 3.0.x contracts) is untouched",
                    legal >= 471 and carrying >= 19 and declared >= 30,
                    f"counted {legal} nullable keys in {carrying} of {declared} 3.0.x contracts "
                    f"(only {block_only} of them are block-form)"))

failed = [r for r in results if not r[1]]
for label, ok, detail in results:
    print(f"{'ok  ' if ok else 'FAIL'} {label}")
    if not ok and detail:
        print("     " + detail.strip().replace("\n", "\n     ")[:900])
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
