#!/usr/bin/env python3
"""Pins check-npm-override-contracts.py. Runs in ci.yml's hygiene job.

The guard reads lockfiles and answers a semantic question ("does the resolved
version sit inside the range this package declares"), which means it can go green
for the wrong reason: a range dialect its parser does not read, a nesting walk
that returns nothing, or a tree that moved so there are no overridden edges left
to check. Every one of those is pinned here, in both directions, plus the two
real regressions this guard exists to catch:

  * `"tar": "^8.0.2"` over @expo/cli's `tar: ^7.5.2`  (PR #1223, broke prebuild)
  * `"@xmldom/xmldom": "^0.9.12"` over @expo/plist's `^0.8.8` (broke prebuild)

No network, no install: fixtures are synthetic lockfiles in a temp dir.
"""

import importlib.util
import io
import json
import pathlib
import sys
import tempfile
from contextlib import redirect_stdout

ROOT = pathlib.Path(__file__).resolve().parents[2]
GUARD = ROOT / "scripts/ci/check-npm-override-contracts.py"
spec = importlib.util.spec_from_file_location("coc", GUARD)
coc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(coc)

failures = []


def check(name, got, want):
    if got != want:
        failures.append("%s: got %r, want %r" % (name, got, want))


def V(text):
    return coc.parse_version(text)


# --- the range engine, dialect by dialect ------------------------------------
RANGE_CASES = [
    # npm caret on 0.x: the minor is the breaking axis
    ("^0.8.8", "0.8.15", True),
    ("^0.8.8", "0.8.8", True),
    ("^0.8.8", "0.9.12", False),   # the xmldom force
    ("^0.8.8", "0.7.9", False),
    ("^0.2.2", "0.5.1", False),    # the decode-uri-component force
    ("^0.0.3", "0.0.4", False),
    ("^0.0.3", "0.0.3", True),
    # caret on >=1: the major is the breaking axis
    ("^7.5.2", "7.5.24", True),
    ("^7.5.2", "8.0.5", False),    # the tar force
    ("^4.28.8", "4.29.3", True),
    ("^4.29.6", "4.29.3", False),  # below the floor, autoprefixer's case
    # tilde floats the patch only
    ("~8.4.32", "8.4.99", True),
    ("~8.4.32", "8.5.32", False),  # postcss's case
    # bare and operator forms
    ("0.26.0", "0.26.0", True),
    ("0.26.0", "0.28.0", False),
    (">= 2.1.2 < 3.0.0", "2.5.0", True),
    (">= 2.1.2 < 3.0.0", "3.0.0", False),
    (">=0.6.2 <2.0.0", "1.9.9", True),
    (">1.0.0", "1.0.0", False),
    (">1.0.0", "1.0.1", True),
    ("<=2.0.0", "2.0.0", True),
    # partials and wildcards
    ("*", "9.9.9", True),
    ("4", "4.7.1", True),
    ("4", "5.0.0", False),
    ("1.6.x", "1.6.7", True),
    ("1.6.x", "1.7.0", False),
    ("2.x.x", "2.1.0", True),
    ("2.x.x", "3.0.0", False),
    # hyphen ranges and OR branches
    ("1 - 2", "1.0.0", True),
    ("1 - 2", "2.9.9", True),
    ("1 - 2", "3.0.0", False),
    ("2.10.0 - 3", "2.9.9", False),
    ("2.10.0 - 3", "3.9.0", True),
    ("^1.9.0 || 2.x.x", "2.5.1", True),
    ("^1.9.0 || 2.x.x", "3.0.0", False),
    # non-constraints
    ("file:../a", "1.0.0", None),
    ("npm:foo@2", "1.0.0", None),
]

for rng, have, want in RANGE_CASES:
    try:
        got = coc.satisfies(V(have), rng)
    except coc.RangeError as exc:
        got = "raised %s" % exc
    check("satisfies(%s, %s)" % (have, rng), got, want)

# a pre-release range must be refused loudly, not treated as satisfied
for bad in ("^1.0.0-beta.2", ">=2.0.0-rc.1"):
    try:
        outcome = coc.satisfies(V("1.0.0"), bad)
    except coc.RangeError:
        outcome = "raises"
    check("prerelease %s is loud" % bad, outcome, "raises")

# --- the nesting walk ---------------------------------------------------------
LOCK = {
    "": {"dependencies": {"root-dep": "^1.0.0"}},
    "node_modules/root-dep": {"version": "1.2.0"},
    "node_modules/@scope/pkg": {"version": "2.0.0",
                                "dependencies": {"inner": "^3.0.0", "shared": "^4.1.0"}},
    "node_modules/@scope/pkg/node_modules/inner": {"version": "3.4.5"},
    "node_modules/shared": {"version": "4.9.0"},
    "node_modules/deep": {"version": "1.0.0", "dependencies": {"scoped": "^0.9.0"}},
    "node_modules/scoped": {"version": "0.9.8"},
}

check("nested copy wins over the hoist", coc.resolved_for(LOCK, "node_modules/@scope/pkg", "inner"),
      "node_modules/@scope/pkg/node_modules/inner")
# The bug this pins: a top-level consumer's parent is the ROOT, so a hoisted
# dependency must be found. Returning the consumer's own key here made the walk
# stop and every overridden hoisted dep go unchecked in silence.
check("hoisted dep found for a top-level consumer",
      coc.resolved_for(LOCK, "node_modules/@scope/pkg", "shared"), "node_modules/shared")
check("scoped hoisted dep found", coc.resolved_for(LOCK, "node_modules/deep", "scoped"),
      "node_modules/scoped")
check("root package resolves at node_modules/<dep>",
      coc.resolved_for(LOCK, "", "root-dep"), "node_modules/root-dep")
check("absent dependency returns None", coc.resolved_for(LOCK, "node_modules/deep", "nope"), None)
# npm's closest-first rule, three levels deep: the copy inside the consumer wins,
# and only when it is absent does the walk climb to the parent's own copy.
DEEP = {"node_modules/a/node_modules/b/node_modules/c": {"version": "1",
                                                         "dependencies": {"d": "^1.0.0"}}}
check("closest nested copy wins",
      coc.resolved_for({**DEEP,
                        "node_modules/a/node_modules/b/node_modules/c/node_modules/d": {"version": "1"},
                        "node_modules/a/node_modules/b/node_modules/d": {"version": "2"}},
                       "node_modules/a/node_modules/b/node_modules/c", "d"),
      "node_modules/a/node_modules/b/node_modules/c/node_modules/d")
check("walk climbs one level when the deepest copy is absent",
      coc.resolved_for({**DEEP, "node_modules/a/node_modules/b/node_modules/d": {"version": "2"}},
                       "node_modules/a/node_modules/b/node_modules/c", "d"),
      "node_modules/a/node_modules/b/node_modules/d")
check("walk reaches the root from three levels deep",
      coc.resolved_for({**DEEP, "node_modules/d": {"version": "3"}},
                       "node_modules/a/node_modules/b/node_modules/c", "d"),
      "node_modules/d")


# --- the guard, against fixture workspaces ------------------------------------
def build(root, overrides, lock_packages, with_lock=True):
    ws = pathlib.Path(root) / "mobile-app/reactnative"
    ws.mkdir(parents=True)
    (ws / "package.json").write_text(json.dumps({"name": "fx", "overrides": overrides}))
    if with_lock:
        (ws / "package-lock.json").write_text(json.dumps({"packages": lock_packages}))


def run_guard(root):
    buf = io.StringIO()
    old = coc.REPO
    coc.REPO = pathlib.Path(root)
    old_ws = coc.WORKSPACES
    coc.WORKSPACES = ["mobile-app/reactnative"]
    try:
        with redirect_stdout(buf):
            code = coc.main()
    finally:
        coc.REPO = old
        coc.WORKSPACES = old_ws
    return code, buf.getvalue()


TARBALL = {
    "": {"dependencies": {"@expo/cli": "^54.0.0"}},
    "node_modules/@expo/cli": {"version": "54.6.1", "dependencies": {"tar": "^7.5.2"}},
}
PLIST = {
    "": {"dependencies": {"@expo/config-plugins": "^10.0.0", "plist": "^3.1.0"}},
    "node_modules/@expo/config-plugins": {"version": "10.1.1",
                                          "dependencies": {"@expo/plist": "^0.4.9"}},
    "node_modules/@expo/plist": {"version": "0.4.9",
                                 "dependencies": {"@xmldom/xmldom": "^0.8.8"}},
    "node_modules/plist": {"version": "3.1.1", "dependencies": {"@xmldom/xmldom": "^0.9.10"}},
}

# 1. the exact regression #1223 shipped: tar@8 forced over ^7.5.2
with tempfile.TemporaryDirectory() as tmp:
    lock = dict(TARBALL, **{"node_modules/tar": {"version": "8.0.5"}})
    build(tmp, {"tar": "^8.0.2"}, lock)
    code, out = run_guard(tmp)
    check("tar@8 force fails", code, 1)
    check("tar@8 names the consumer", "@expo/cli requires tar ^7.5.2" in out, True)
    check("tar@8 names the override", 'flat override "tar": "^8.0.2"' in out, True)
    check("tar@8 shows the fix shape", '"<consumer>"' in out, True)

# 2. the xmldom force, and the scoped form that fixes it
with tempfile.TemporaryDirectory() as tmp:
    lock = dict(PLIST, **{"node_modules/@xmldom/xmldom": {"version": "0.9.12"}})
    build(tmp, {"@xmldom/xmldom": "^0.9.12"}, lock)
    code, out = run_guard(tmp)
    check("xmldom@0.9 flat force fails", code, 1)
    check("xmldom names @expo/plist", "@expo/plist requires @xmldom/xmldom ^0.8.8" in out, True)
    check("plist's own range is not flagged", "node_modules/plist requires" in out, False)

with tempfile.TemporaryDirectory() as tmp:
    lock = dict(PLIST, **{
        "node_modules/@xmldom/xmldom": {"version": "0.9.12"},
        "node_modules/@expo/plist/node_modules/@xmldom/xmldom": {"version": "0.8.15"},
    })
    build(tmp, {"plist": {"@xmldom/xmldom": "^0.9.12"},
                "@expo/plist": {"@xmldom/xmldom": "^0.8.15"}}, lock)
    code, out = run_guard(tmp)
    check("nested per-consumer overrides pass", code, 0)
    check("nested run reports the edges it checked", "1 overridden names" in out or "across" in out, True)

# 3. an exception suppresses its pair, and only that pair
with tempfile.TemporaryDirectory() as tmp:
    lock = dict(TARBALL, **{"node_modules/tar": {"version": "8.0.5"}})
    build(tmp, {"tar": "^8.0.2"}, lock)
    old = coc.EXCEPTIONS
    coc.EXCEPTIONS = {**old,
                      ("mobile-app/reactnative", "node_modules/@expo/cli", "tar"): "fixture"}
    try:
        code, out = run_guard(tmp)
        check("listed pair is tolerated", code, 0)
    finally:
        coc.EXCEPTIONS = old
    # Same exception, different consumer name -> still a failure (pair-keyed).
    coc.EXCEPTIONS = {**old,
                      ("mobile-app/reactnative", "node_modules/other", "tar"): "fixture"}
    try:
        code, _ = run_guard(tmp)
        check("exception is keyed on the consumer", code, 1)
    finally:
        coc.EXCEPTIONS = old

# 4. an unparsed range is a blind spot, so it fails the run
with tempfile.TemporaryDirectory() as tmp:
    lock = {"": {"dependencies": {"weird": "*", "ok-pkg": "^1.0.0"}},
            "node_modules/weird": {"version": "1.0.0", "dependencies": {"dep": "^1.0.0-beta.2"}},
            "node_modules/ok-pkg": {"version": "1.0.0", "dependencies": {"dep": "^1.0.0"}},
            "node_modules/dep": {"version": "1.0.1"}}
    build(tmp, {"dep": "^1.0.0"}, lock)
    code, out = run_guard(tmp)
    check("unparseable range fails", code, 1)
    check("unparseable range says what to do", "Extend branch_bounds()" in out, True)
    check("the parseable edge is still counted", "1 overridden names" in out, True)

# 5. overrides without a lock is an error, not a pass
with tempfile.TemporaryDirectory() as tmp:
    build(tmp, {"tar": "^8.0.2"}, {}, with_lock=False)
    code, out = run_guard(tmp)
    check("missing lock fails", code, 1)
    check("missing lock says so", "no package-lock.json" in out, True)

# 6. a workspace with no overrides is a skip, not a crash
with tempfile.TemporaryDirectory() as tmp:
    ws = pathlib.Path(tmp) / "mobile-app/reactnative"
    ws.mkdir(parents=True)
    (ws / "package.json").write_text(json.dumps({"name": "fx"}))
    code, out = run_guard(tmp)
    check("no overrides skips", "no overrides" in out, True)

# 7. nothing checked at all fails loudly rather than passing
with tempfile.TemporaryDirectory() as tmp:
    ws = pathlib.Path(tmp) / "mobile-app/reactnative"
    ws.mkdir(parents=True)
    (ws / "package.json").write_text(json.dumps({"overrides": {"unused-pkg": "^1.0.0"}}))
    (ws / "package-lock.json").write_text(json.dumps({"packages": {
        "": {"dependencies": {"other": "^1.0.0"}}, "node_modules/other": {"version": "1.0.0"}}}))
    code, out = run_guard(tmp)
    check("empty walk fails", code, 1)
    check("empty walk says so", "empty walk" in out, True)

# 8. a moved tree fails rather than reporting silence
with tempfile.TemporaryDirectory() as tmp:
    code, out = run_guard(tmp)
    check("absent workspace fails", code, 1)

# 9. in-range forces stay quiet (the guard must not cry wolf)
with tempfile.TemporaryDirectory() as tmp:
    lock = dict(TARBALL, **{"node_modules/tar": {"version": "7.5.24"}})
    build(tmp, {"tar": "^7.5.2"}, lock)
    code, out = run_guard(tmp)
    check("in-range override passes", code, 0)
    check("passing run states its coverage", "override contracts OK" in out, True)

if failures:
    print("FAIL")
    for line in failures:
        print("  " + line)
    raise SystemExit(1)
print("check-npm-override-contracts self-test OK (%d range cases, %d edges)"
      % (len(RANGE_CASES), len(LOCK)))
