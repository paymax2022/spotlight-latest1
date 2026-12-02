#!/usr/bin/env python3
"""Every npm `overrides` entry must stay inside its consumer's declared range.

WHY THIS EXISTS (two incidents, one defect class)

`npm overrides` replaces a dependency's declared range everywhere that name
appears in the tree. That is exactly what makes it dangerous: a range a package
author wrote is a claim about which APIs they call, and a flat override silently
rewrites that claim.

  1. PR #1223 (2026-12-02) added `"tar": "^8.0.2"` to mobile-app/reactnative to
     clear the node-tar advisories. The only declarer is @expo/cli, which
     declares `tar: ^7.5.2` and calls
     `tar.extract({cwd, filter, onentry, strip}, fileList)` — the positional
     `fileList` and lowercase `onentry` are tar@7-era. tar@8 removed that call
     shape, so `expo prebuild` died with `TypeError: extract needs input or
     file` on every native build, and nothing in CI said so.
  2. `"@xmldom/xmldom": "^0.9.12"`, carried since ec06c2287 (2026-09-08), sits
     over @expo/plist's declared `^0.8.8`. @expo/plist calls
     `parseFromString(xml)` with NO mimeType — still true of the newest release,
     0.10.2 — and 0.9.x validates that argument and throws
     `TypeError: DOMParser.parseFromString: the provided mimeType "undefined" is
     not valid`, which aborts prebuild inside `withIosInfoPlistBaseMod`.

Neither shows up in `npm ci` (both trees install cleanly), in `tsc`, or in any
test suite, because the mismatch lives between a lockfile resolution and a call
site inside a dependency. This guard closes that gap: for each package an
override forces, every consumer that declares it must actually get a version
inside its own declared range. npm never produces an out-of-range resolution on
its own, so a violation names the override as the cause.

The check is scoped to overridden names on purpose. The whole graph (3,442 edges
across the two lockfiles) was walked while writing this, and the extra dialects
out there — `1 - 2`, `8.x.x`, `>= 0.6.2 < 2.0.0`, `^1.0.0-beta.2` — are all
npm's own resolutions, which the invariant does not need to re-derive. Every
range an override can meet in this repo is a caret or a tilde.

Lockfiles only: no install, no network, sub-second.

Fix shape for a violation — scope the override to the consumer that needs the
patched version instead of forcing it tree-wide. The repo already does this for
`@istanbuljs/load-nyc-config` / `@expo/xcpretty` (js-yaml), and
mobile-app/reactnative now does it for @expo/plist vs plist:

    "overrides": { "@expo/plist": { "@xmldom/xmldom": "^0.8.15" } }

The pair-scoped EXCEPTIONS below are pre-existing out-of-range forces that were
reviewed and found API-compatible. They are listed, not ignored: a new pair
fails, and the counts printed on success make a shrinking walk visible.
"""

import json
import pathlib
import re
import sys

REPO = pathlib.Path(__file__).resolve().parents[2]

# The JS workspaces that ship a lockfile. A workspace without overrides is
# skipped; one that declares overrides but has no lock fails loudly.
WORKSPACES = ["frontend-web", "frontend-admin", "mobile-app/reactnative"]

# (workspace, consumer lock key, dependency) -> why the force is tolerated.
# Keyed on the pair, never on a version, so a *different* out-of-range force for
# a listed pair still needs a deliberate edit here.
EXCEPTIONS = {
    ("mobile-app/reactnative", "node_modules/@expo/metro-config", "postcss"):
        "~8.4.32 forced to 8.5.x: same major, and metro's postcss use is the "
        "transform pipeline only. Carried since ec06c2287.",
    ("mobile-app/reactnative", "node_modules/query-string", "decode-uri-component"):
        "^0.2.2 forced to 0.5.x: an 0.x minor crossing is breaking by "
        "convention, but query-string only percent-decodes through it. Carried "
        "since ec06c2287; a nested override would be the tidy fix.",
    ("frontend-web", "node_modules/autoprefixer", "browserslist"):
        "^4.29.6 resolved down to 4.29.3 because the flat override pins "
        "^4.28.8: same major, and browserslist here only answers caniuse "
        "lookups. Cosmetic, but it is a floor the override ignores.",
}

PROTOCOL_RE = re.compile(r"^(file:|link:|workspace:|npm:|git\+|git@|https?:)")
FULL_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")
PARTIAL_RE = re.compile(r"^(\d+)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?(?:-([0-9A-Za-z.-]+))?$")
HYPHEN_RE = re.compile(r"^([\w.*+-]+)\s+-\s+([\w.*+-]+)$")
OP_RE = re.compile(r"^(\^|~|>=|<=|>|<|=)?\s*(.+)$")


class RangeError(Exception):
    pass


def parse_version(text):
    m = FULL_RE.match(text.strip())
    if not m:
        raise RangeError("not a full version: %r" % text)
    return tuple(int(g) for g in m.groups())


def _window(body, caret):
    """`^major[.minor[.patch]]` / `~...` -> (floor, upper_exclusive), npm rules."""
    m = PARTIAL_RE.match(body.strip())
    if not m:
        raise RangeError("unparseable comparator: %r" % body)
    major, minor, patch, pre = m.groups()
    if pre is not None:
        # Prerelease ordering is identifier-sensitive and no override in this
        # repo ranges on it; refuse rather than guess and let a violation pass.
        raise RangeError("pre-release comparator: %r" % body)
    major_n = int(major)
    open_minor = minor is None or minor in ("x", "X", "*")
    open_patch = patch is None or patch in ("x", "X", "*")
    minor_n = 0 if open_minor else int(minor)
    patch_n = 0 if open_patch else int(patch)
    floor = (major_n, minor_n, patch_n)
    if not caret:  # tilde: a bare major still floats only the major
        if open_minor:
            return (major_n, 0, 0), (major_n + 1, 0, 0)
        return floor, (major_n, minor_n + 1, 0)
    if major_n > 0 or open_minor:
        upper = (major_n + 1, 0, 0)
    elif minor_n > 0:
        upper = (0, minor_n + 1, 0)
    else:
        upper = (0, 0, patch_n + 1)
    return floor, upper


def branch_bounds(branch):
    """One `||` branch -> (floor, incl, upper, incl), or None when fully open."""
    branch = branch.strip()
    if branch in ("", "*", "x", "X", "latest"):
        return None
    hy = HYPHEN_RE.match(branch)
    if hy:
        low, high = hy.groups()
        return parse_partial(low), True, _upper_of(high), False
    # `>= 2.1.2 < 3.0.0` is two comparators, not three tokens: glue the operator
    # to its operand before splitting, or `>=` arrives alone and parses as a
    # version.
    branch = re.sub(r"(>=|<=|>|<|\^|~)\s+", r"\1", branch)
    floor, floor_incl, upper, upper_incl, exact = None, True, None, False, None
    for part in re.split(r"[\s,]+", branch):
        if not part:
            continue
        m = OP_RE.match(part)
        if not m:
            raise RangeError("unparseable comparator: %r" % part)
        op, body = m.groups()
        if PROTOCOL_RE.match(body):
            raise RangeError("protocol range: %r" % part)
        if op in ("^", "~"):
            floor, upper = _window(body, caret=(op == "^"))
            floor_incl, upper_incl = True, False
        elif op == ">=":
            floor, floor_incl = parse_partial(body), True
        elif op == ">":
            floor, floor_incl = parse_partial(body), False
        elif op == "<=":
            upper, upper_incl = parse_partial(body), True
        elif op == "<":
            upper, upper_incl = parse_partial(body), False
        elif FULL_RE.match(body):
            exact = parse_version(body)
        else:
            # A bare partial (`4`, `1.6.x`, `2.x.x`) floats whatever the last
            # given field allows, which is tilde semantics — not equality.
            floor, upper = _window(body, caret=False)
            floor_incl, upper_incl = True, False
    if exact is not None:
        return exact, True, exact, True
    if floor is None and upper is None:
        raise RangeError("empty comparator branch: %r" % branch)
    return floor, floor_incl, upper, upper_incl


def parse_partial(text):
    m = PARTIAL_RE.match(text.strip())
    if not m:
        raise RangeError("not a version: %r" % text)
    major, minor, patch, pre = m.groups()
    if pre is not None:
        raise RangeError("pre-release version: %r" % text)
    return (int(major),
            0 if (minor is None or minor in ("x", "X", "*")) else int(minor),
            0 if (patch is None or patch in ("x", "X", "*")) else int(patch))


def _upper_of(text):
    """Upper bound of the right side of a hyphen range: `2` -> <3.0.0."""
    m = PARTIAL_RE.match(text.strip())
    if not m:
        raise RangeError("not a version: %r" % text)
    major, minor, patch, _pre = m.groups()
    if minor is None or minor in ("x", "X", "*"):
        return (int(major) + 1, 0, 0)
    if patch is None or patch in ("x", "X", "*"):
        return (int(major), int(minor) + 1, 0)
    return parse_version(text)


def satisfies(version, rng):
    """True/False, or None when the range is not a version constraint at all."""
    rng = rng.strip()
    if PROTOCOL_RE.match(rng):
        return None
    for branch in rng.split("||"):
        bounds = branch_bounds(branch)
        if bounds is None:
            return True
        floor, floor_incl, upper, upper_incl = bounds
        ok = True
        if floor is not None:
            ok = version >= floor if floor_incl else version > floor
        if ok and upper is not None:
            ok = version <= upper if upper_incl else version < upper
        if ok:
            return True
    return False


def forced_names(overrides):
    """Every dependency name an override replaces, flat or nested."""
    names = set()
    for key, val in overrides.items():
        if isinstance(val, str):
            names.add(key)
        elif isinstance(val, dict):
            names.update(val.keys())
    return names


def resolved_for(pkgs, consumer_key, dep, seen=()):
    """Which lock entry `consumer` requires, walking npm's nesting outward.

    A top-level entry (`node_modules/<pkg>`) has the root package as its parent,
    so the walk must end at `node_modules/<dep>`; returning the consumer's own
    key would recurse into the `seen` guard and quietly skip every hoisted
    dependency, which is how this guard would pass on a broken tree.
    """
    if consumer_key in seen:
        return None
    base = "node_modules" if consumer_key == "" else consumer_key + "/node_modules"
    key = base + "/" + dep
    if key in pkgs and pkgs[key].get("version"):
        return key
    if consumer_key == "":
        return None
    parts = consumer_key.split("/node_modules/")
    if len(parts) == 1:
        parent = ""
    else:
        parent = parts[0] + "".join("/node_modules/" + seg for seg in parts[1:-1])
    return resolved_for(pkgs, parent, dep, seen + (consumer_key,))


def check_workspace(root, ws):
    pkg_path = root / ws / "package.json"
    if not pkg_path.exists():
        return {"ws": ws, "skipped": True, "reason": "no package.json"}
    overrides = (json.loads(pkg_path.read_text()).get("overrides") or {})
    if not overrides:
        return {"ws": ws, "skipped": True, "reason": "no overrides"}
    lock_path = root / ws / "package-lock.json"
    if not lock_path.exists():
        raise RangeError("%s declares overrides but has no package-lock.json" % ws)
    pkgs = json.loads(lock_path.read_text()).get("packages") or {}
    forced = forced_names(overrides)
    violations, unchecked, checked = [], [], 0
    for ckey, meta in sorted(pkgs.items()):
        for dep, rng in sorted((meta.get("dependencies") or {}).items()):
            if dep not in forced:
                continue
            rkey = resolved_for(pkgs, ckey, dep)
            if rkey is None:
                continue
            rng_s = rng.strip()
            try:
                have = parse_version(pkgs[rkey]["version"])
                verdict = satisfies(have, rng_s)
            except RangeError as exc:
                unchecked.append("%s declares %s: %s -> %s" % (ckey or "(root)", dep, rng_s, exc))
                continue
            if verdict is None:
                continue
            checked += 1
            if verdict or (ws, ckey, dep) in EXCEPTIONS:
                continue
            flat = overrides.get(dep)
            cause = ('flat override "%s": "%s"' % (dep, flat)) if isinstance(flat, str) \
                else 'a nested override — look for "%s" in "overrides"' % dep
            violations.append("%s: %s requires %s %s, but the tree resolves %s (%s)"
                              % (ws, ckey or "(root)", dep, rng_s,
                                 pkgs[rkey]["version"], cause))
    return {"ws": ws, "checked": checked, "violations": violations,
            "unchecked": unchecked, "forced": sorted(forced)}


def main():
    total, seen_workspaces = 0, 0
    all_violations, all_unchecked = [], []
    for ws in WORKSPACES:
        try:
            res = check_workspace(REPO, ws)
        except RangeError as exc:
            print("OVERRIDE CONTRACTS ERROR: %s" % exc)
            return 1
        if res.get("skipped"):
            print("  skip %s (%s)" % (ws, res["reason"]))
            continue
        seen_workspaces += 1
        total += res["checked"]
        all_violations += res["violations"]
        all_unchecked += ["%s: %s" % (ws, line) for line in res["unchecked"]]
        print("  %s: %d consumer edges across %d overridden names"
              % (ws, res["checked"], len(res["forced"])))
    if all_unchecked:
        print("OVERRIDE CONTRACTS FAILED (%d unparseable range(s)):" % len(all_unchecked))
        for line in all_unchecked:
            print("  UNPARSED " + line)
        print("  A range this guard cannot read is a dependency edge it does not "
              "check. Extend branch_bounds() and add a case to "
              "scripts/ci/test-npm-override-contracts.py; do not downgrade this "
              "to a warning.")
    if seen_workspaces == 0 or total == 0:
        print("OVERRIDE CONTRACTS ERROR: empty walk — no overridden dependency "
              "edge was checked, so this guard proves nothing")
        return 1
    if all_violations:
        print("OVERRIDE CONTRACTS FAILED (%d):" % len(all_violations))
        for line in all_violations:
            print("  VIOLATION " + line)
        print('  An npm override may only force a version its consumer already '
              'accepts. Scope it: "overrides": { "<consumer>": '
              '{ "<dep>": "<version>" } }.')
    if all_violations or all_unchecked:
        return 1
    print("override contracts OK: %d consumer edges across %d workspaces"
          % (total, seen_workspaces))
    return 0


if __name__ == "__main__":
    sys.exit(main())
