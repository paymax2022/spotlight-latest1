#!/usr/bin/env python3
"""Gate the flow-description guard itself.

check-openapi-flow-descriptions.py decides on one predicate - a flow-mapping key that is
a plain scalar containing a space - so both of its failure modes are silent. Too narrow and
the damaged mappings in contracts/ keep inventing properties; too wide and it flags text
that YAML reads correctly, which trains people to ignore a contract gate. So every case
below pairs a rejected shape with the accepted shape that differs only in the thing being
tested: the quote, the flow brace, or the space.

The last cases are the real ones: the reported line must be where a reader finds the
mapping, and the guard must scan every contract in the repository and pass on all of them -
which is what the `openapi` lane in ci.yml enforces.

Runs offline against fixtures in a temp dir.
"""
from __future__ import annotations

import subprocess
import sys
import tempfile
from pathlib import Path

GUARD = Path(__file__).resolve().parent / "check-openapi-flow-descriptions.py"
REPO = Path(__file__).resolve().parents[2]
results: list[tuple[str, bool, str]] = []

HEAD = 'openapi: 3.0.3\ninfo: { title: t, version: "1" }\npaths: {}\ncomponents: {}\n'


def doc(paths: str = "", components: str = "") -> str:
    """A minimal OpenAPI document with the given flow bodies injected."""
    return HEAD.replace("paths: {}", f"paths: {paths}" if paths else "paths: {}", 1) \
              .replace("components: {}", f"components: {components}" if components else "components: {}", 1)


def write(root: Path, name: str, text: str) -> str:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return str(path)


def run(target: str) -> tuple[int, str]:
    proc = subprocess.run([sys.executable, GUARD, target], capture_output=True, text=True)
    return proc.returncode, proc.stdout + proc.stderr


def case(label: str, want_rc: int, target: str, want_in: str = "", forbid: str = "") -> None:
    got, out = run(target)
    ok = got == want_rc and (not want_in or want_in in out) and (not forbid or forbid not in out)
    detail = f"exit {got}, want {want_rc}" if got != want_rc else ""
    if want_in and want_in not in out:
        detail += f"; missing {want_in!r}"
    if forbid and forbid in out:
        detail += f"; unexpectedly matched {forbid!r}"
    results.append((label, ok, detail + "\n" + out))


with tempfile.TemporaryDirectory() as td:
    root = Path(td)

    # 1. The defect, in the shape the contracts actually use: a description with commas
    #    inside a flow mapping.
    damaged_body = ('{ "/x": { get: { responses: { "403": '
                    '{ description: PIN invalid, tier limit exceeded, or feature disabled } } } } }')
    case("unquoted comma in a flow description is flagged", 1,
         write(root, "bad.yaml", doc(paths=damaged_body)),
         want_in="or feature disabled")

    # 2. Same bytes, quoted. The only difference is the quote, and the verdict flips.
    quoted_body = ('{ "/x": { get: { responses: { "403": '
                   '{ description: "PIN invalid, tier limit exceeded, or feature disabled" } } } } }')
    case("the same text quoted passes", 0, write(root, "good.yaml", doc(paths=quoted_body)))

    # 3. Commas YAML is allowed to see: nested flow collections and genuine multi-entry
    #    mappings. A guard that bites here gets switched off within a week.
    legit_body = ('{ "/x": { get: { parameters: [ { name: q, in: query, schema: '
                  '{ type: string, enum: [a, b, c], example: { k: v } } } ], '
                  'responses: { "200": { description: ok } } } } }')
    case("legit flow entries with nested brackets pass", 0,
         write(root, "nested-ok.yaml", doc(paths=legit_body)))

    # 4. Block style cannot be split by a comma. Explicitly out of scope.
    case("block mapping with commas in the description passes", 0,
         write(root, "block.yaml",
               'openapi: 3.0.3\ninfo:\n  title: t\n  version: "1"\npaths: {}\n'
               'components:\n  responses:\n    Forbidden:\n'
               "      description: PIN invalid, tier limit exceeded, or feature disabled\n"))

    # 5. A quoted key with a space is deliberate, not damage.
    case("quoted multi-word key passes", 0,
         write(root, "quoted-key.yaml", doc(components=
              '{ schemas: { X: { type: object, properties: { "display name": { type: string } } } } }')))

    # 6. Damage must be found wherever it hides, including inside a doubly-nested response
    #    whose legitimate `content:` entry has to survive the merge untouched.
    deep_body = ('{ "/y": { post: { responses: { "201": { description: Transfer accepted '
                 '(funds reserved, provider initiated), content: { application/json: { schema: '
                 "{ $ref: '#/components/schemas/BankTransfer' } } } } } } } }")
    case("damage nested three levels deep is flagged", 1,
         write(root, "deep.yaml", doc(paths=deep_body)),
         want_in="provider initiated)")

    # 6b. The one-word token. `BNPL` has no space, so a "key contains a space" rule walks
    #     past it and leaves a property named BNPL with a null value in the published spec.
    #     This is the case the first draft of the guard failed, and it is why the predicate
    #     measures the missing value instead of the key's text.
    oneword_body = ('{ "/z": { get: { responses: { "400": { description: Plans, orders, '
                    'BNPL, access cards } } } } }')
    case("a valueless one-word token is flagged", 1,
         write(root, "one-word.yaml", doc(paths=oneword_body)),
         want_in="BNPL")
    case("the same list quoted passes", 0,
         write(root, "one-word-good.yaml", doc(paths=oneword_body.replace(
             "description: Plans, orders, BNPL, access cards",
             'description: "Plans, orders, BNPL, access cards"'))))

    # 7. A mapping spanning lines must still be reported.
    case("multi-line flow mapping is flagged", 1,
         write(root, "span.yaml",
               'openapi: 3.0.3\ninfo: { title: t, version: "1" }\npaths: {}\n'
               'components:\n  responses:\n    Gone:\n      value: { description: no such row,\n'
               '        or the caller lacks scope\n      }\n'),
         want_in="the caller lacks scope")

    # 8-9. Fail-closed paths: a broken probe must not read as a pass.
    case("unparseable contract exits 2, not 0", 2,
         write(root, "broken.yaml", "openapi: 3.0.3\ninfo: [title,\n  bad: {unclosed\n"))
    case("a named file that does not exist exits 2", 2, str(root / "absent.yaml"))

    # 10. The reported line must be the line a reader finds, because Redocly - the oracle
    #     that made this class visible - names these mappings by line.
    numbered = write(root, "numbered.yaml",
                     'openapi: 3.0.3\ninfo: { title: t, version: "1" }\npaths: {}\n'
                     'components:\n  responses:\n    Forbidden:\n'
                     '      value: { description: PIN invalid, or feature disabled }\n')
    got, out = run(numbered)
    results.append(("reported line is the damaged line",
                    got == 1 and "line=7" in out and ":7 " in out, f"exit {got}\n{out}"))

    # 11-12. The repository's own contracts: every one scanned, and none damaged. Case 12 is
    #        red until the unquoted descriptions are fixed, green from then on.
    proc = subprocess.run([sys.executable, GUARD], capture_output=True, text=True, cwd=REPO)
    out = proc.stdout + proc.stderr
    scanned = None
    for line in out.splitlines():
        if line.startswith("contracts scanned:"):
            scanned = line.split(":", 1)[1].strip()
    results.append(("every contract is scanned, not a subset",
                    scanned is not None and scanned.split("/")[0] == scanned.split("/")[1],
                    f"contracts scanned line read {scanned!r}"))
    results.append(("repo contracts carry no flow-description damage",
                    proc.returncode == 0, out))

failed = [r for r in results if not r[1]]
for label, ok, detail in results:
    print(f"{'ok  ' if ok else 'FAIL'} {label}")
    if not ok and detail:
        print("     " + detail.strip().replace("\n", "\n     ")[:900])
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
