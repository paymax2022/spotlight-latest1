#!/usr/bin/env python3
"""Pooling contract-sync guard: the wired Go routes, the per-domain spec, and the aggregate.

Why this exists (docs/RIDE_POOLING_STATE_AUDIT_2026_12_25.md ranks 43-44, measured 2026-12-25):
`contracts/transport.openapi.yaml` and the hand-aggregated `contracts/openapi.yaml` are two
files nobody compares. The pooling slice had drifted until the published aggregate contradicted
the per-domain file on 16 of 22 operations, omitted two wired rails entirely, and the per-domain
file itself declared neither the feature-off 403 that pool_handler_test.go:180-243 proves on
every gated rail, nor the handler's own 400s, nor the 201 that POST .../invites actually answers.
`frontend-web/scripts/contract-check.mjs` parses every contract and checks one domain's route
table, but it never compares the aggregate to the per-domain file — so all of that was green.

The guard asks the question a generated client depends on: for a rail that exists in the Go
router, do both published specs list it, and do they list the SAME set of statuses? Non-pooling
paths are counted and reported, never failed: the aggregate is hand-maintained for the other
domains and this repo does not own that debt from a pooling PR.
"""
import re
import sys
import pathlib

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[2]
ROUTES = ROOT / "backend/internal/app/ride_pooling_routes.go"
FINANCE = ROOT / "backend/internal/app/finance_routes.go"
TRANSPORT = ROOT / "contracts/transport.openapi.yaml"
AGGREGATE = ROOT / "contracts/openapi.yaml"

# Which registration prefixes belong to the pooling module. Anything else the wiring file
# mounts is out of this guard's scope by design (it has its own domain contract).
POOL_GROUPS = ("mob", "mobPublic", "drv", "adminTr")


def group_prefixes():
    """Real URL prefix per gin group name, read out of finance_routes.go rather than assumed.

    finance_routes.go builds `/api/finance` -> `mobility`, `/api/finance/mobility/public`,
    `/api/finance/driver` and `/api/finance/admin/transport`; the contracts omit the
    `/api/finance` mount, so the strip below is the one place that says why.
    """
    src = FINANCE.read_text()
    root = re.search(r'finance\s*(?::=|=\s*)\s*r\.Group\("([^"]+)"\)', src)
    if not root:
        sys.exit("guard cannot find the /api/finance group in finance_routes.go — reopen it")
    base = root.group(1)
    out = {}
    for name, sub in re.findall(r'\b(%s)\s*:=[^\n]*\.Group\("([^"]+)"\)' % "|".join(POOL_GROUPS), src):
        # Some groups are built off `finance`, some straight off the engine with the full
        # path written out. Both spellings must land on one answer, or the guard invents a
        # doubled prefix and reports a wired rail as missing.
        full = sub if sub.startswith(base) else (base + sub if sub.startswith("/") else sub)
        out[name] = full
    if set(out) != {"mob", "drv", "adminTr", "mobPublic"}:
        sys.exit("guard sees groups %s, want mob/drv/adminTr/mobility+public in finance_routes.go"
                 % sorted(out))
    return base, out


def to_template(gin_path):
    """/pools/:id/invites/:inviteId -> /pools/{id}/invites/{inviteId} (the contract idiom)."""
    return re.sub(r":([A-Za-z0-9_]+)", r"{\1}", gin_path)


def wired_routes():
    base, prefixes = group_prefixes()
    src = ROUTES.read_text()
    out = []
    for lineno, line in enumerate(src.split("\n"), 1):
        m = re.search(r'\b(%s)\.(GET|POST|PUT|PATCH|DELETE)\("([^"]+)"' % "|".join(POOL_GROUPS), line)
        if m:
            group, method, path = m.group(1), m.group(2).lower(), m.group(3)
            contract_path = to_template(prefixes[group] + path)
            if not contract_path.startswith(base + "/"):
                sys.exit("guard: %s resolves to %s, not under %s — finance_routes.go changed"
                         % (group, contract_path, base))
            out.append((method, contract_path[len(base):], "%s:%d" % (ROUTES.name, lineno)))
    return out


def codes(doc, path, method):
    op = doc["paths"].get(path, {}).get(method)
    if op is None:
        return None
    return set(op.get("responses", {}))


def pooling_ops(doc):
    for path, item in doc["paths"].items():
        for method, op in item.items():
            if method not in ("get", "post", "put", "patch", "delete") or not isinstance(op, dict):
                continue
            tags = " ".join(op.get("tags", []))
            if ("pooling" in tags or "pool" in path or "pooling" in path or "sharing" in path
                    or "pool-invites" in path):
                yield path, method, op


def main():
    transport = yaml.safe_load(TRANSPORT.read_text())
    aggregate = yaml.safe_load(AGGREGATE.read_text())
    wired = wired_routes()
    problems = []

    for method, path, where in wired:
        tc = codes(transport, path, method)
        ac = codes(aggregate, path, method)
        if tc is None:
            problems.append("%s %s (%s): wired in Go, absent from %s"
                            % (method.upper(), path, where, TRANSPORT.name))
            continue
        if ac is None:
            problems.append("%s %s (%s): wired in Go, absent from %s — the published umbrella "
                            "does not carry a rail the server mounts"
                            % (method.upper(), path, where, AGGREGATE.name))
            continue
        if tc != ac:
            problems.append("%s %s: transport declares {%s}, aggregate declares {%s} — missing %s, "
                            "extra %s" % (method.upper(), path, ",".join(sorted(tc)),
                                           ",".join(sorted(ac)),
                                           ",".join(sorted(tc - ac)) or "-",
                                           ",".join(sorted(ac - tc)) or "-"))

    for path, method, op in pooling_ops(transport):
        declared = set(op.get("responses", {}))
        if "default" in declared:
            problems.append("%s %s: transport declares a `default` response — a client cannot "
                            "branch on a refusal it has to guess" % (method.upper(), path))
        if path.startswith("/mobility/") and "/admin" in path:
            problems.append("%s %s: an admin rail under the rider prefix" % (method.upper(), path))
        if "401" not in declared and "security" in op and path.startswith("/mobility/"):
            if "/public/" not in path:
                problems.append("%s %s: transport declares no 401 on an authenticated rider rail"
                                % (method.upper(), path))

    shared = other = 0
    for path, method, op in pooling_ops(aggregate):
        if path in transport["paths"] and method in transport["paths"][path]:
            shared += 1
        else:
            other += 1

    if problems:
        print("FAIL: pooling contracts and the Go route table disagree (%d)" % len(problems))
        for p in problems:
            print("  -", p)
        print("\nThe server's own answers are in backend/internal/transport/pool_handler.go "
              "(literal statuses) and pooling/errors.go (code -> status). Fix the spec that is "
              "wrong; do not relax this guard.")
        return 1
    print("✓ pooling contract sync: %d wired rails agree across %s, %s and the Go router "
          "(%d aggregate pooling ops, %d outside the transport file)"
          % (len(wired), TRANSPORT.name, AGGREGATE.name, shared, other))
    return 0


if __name__ == "__main__":
    sys.exit(main())
