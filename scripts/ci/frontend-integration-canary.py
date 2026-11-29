#!/usr/bin/env python3
"""frontend-integration-canary.py — prove the live-Supabase suite actually ran.

WHY THIS EXISTS
`npm run test:integration` exits 0 when it executes nothing. Measured on
feat/contest-integration-ci with the two env vars removed:

    env -u NEXT_PUBLIC_SUPABASE_URL -u SUPABASE_SERVICE_ROLE_KEY \\
        -u NEXT_PUBLIC_SUPABASE_ANON_KEY \\
        npx vitest run --config vitest.integration.config.ts \\
        --reporter=json --outputFile=/tmp/b3-skipreport.json
    -> rc=0

and that report holds 9 files, 43 assertionResults, every one of them
`status: "skipped"`, `numPassedTests: 0`, `success: true`. Every one of those specs
is `describe.skipIf(!live)`-gated on `NEXT_PUBLIC_SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` (e.g. photo-jobs.test.ts:44-47,
voting/contest-template-storage.test.ts:47), which is right for a laptop and fatal
for a lane: a runner that failed to boot the database, a renamed variable, a
`--config` typo, or a deleted spec file all produce the same green tick.

So the gate is not the exit code, it is the report: each named spec must appear,
and must have at least one assertion that actually PASSED. This is the TypeScript
half of the rule `integration-verify.yml:106-113` already enforces for Go ("a
package whose live-DB tests all SKIP still reports ok… savings (9 tests) and the
admin console (24) sat dead here for months"), and the same anti-skip shape as
`scripts/ci/test-staging-deploy-watch.sh`: the verdict is judged on evidence that
names the thing under test.

SHAPE, read off that real report rather than assumed
  * `testResults[].name` is an ABSOLUTE path, so a required-file list matches by
    SUFFIX. `\\` is normalised to `/` first: the reporter on Windows would otherwise
    defeat the match and report nine "not collected".
  * a file whose every test is skipped still reports `status: "passed"` at the FILE
    level. Per-file status is therefore ignored; only `assertionResults[].status`
    is evidence.
  * partial skips are legal — photo-jobs.test.ts:360,375 are `it.skipIf(!ANON)`, so
    they vanish when no anon key is set. Requiring zero skips would red a healthy
    run, so a file is good when it has >=1 passed and 0 failed, and its skip count
    is printed for the log instead of gate-kept.

EXIT CODES are part of the contract, and the third one matters as much as the
first two: 0 healthy, 1 a spec did not run or a test failed, 2 the PROBE is broken
(no report, empty bytes, unparseable JSON, no `testResults`, an empty `testResults`,
or a blank requirement). A silently unreadable report must never read as "nothing
was required, so nothing failed" — that is the exact hole this script exists to
close, so a broken probe exits 2 and says so.

Usage:
    python3 scripts/ci/frontend-integration-canary.py \\
        --report /tmp/integration.json \\
        --require-file tests/integration/photo-jobs.test.ts \\
        --require-file tests/integration/voting/contest-template-storage.test.ts \\
        --min-files 9

Guarded by scripts/ci/test-frontend-integration-canary.sh, which runs in the
hygiene job on every PR and includes two mutation controls.
"""
import argparse
import json
import sys
from collections import Counter

PASS_RC, FAIL_RC, BROKEN_RC = 0, 1, 2


def broken(msg):
    """A probe that cannot read its input is not a passing lane."""
    print(f"::error::integration canary cannot judge this run: {msg}", file=sys.stderr)
    print("REFUSING to report success from an unreadable report.", file=sys.stderr)
    sys.exit(BROKEN_RC)


def norm(path):
    return str(path).replace("\\", "/")


def matches(report_name, required):
    """vitest emits absolute paths; requirements are repo-relative."""
    rn, rr = norm(report_name), norm(required)
    return rn == rr or rn.endswith("/" + rr.lstrip("/")) or rn.endswith(rr)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--report", required=True)
    ap.add_argument("--require-file", action="append", default=[])
    ap.add_argument("--min-files", type=int, default=0)
    args = ap.parse_args()

    required = []
    for r in args.require_file:
        if not str(r).strip():
            broken("--require-file was given an empty value; a blank requirement "
                   "list would gate nothing")
        required.append(norm(r).lstrip("/"))
    if not required:
        broken("no --require-file was passed; refusing to certify a lane that "
               "requires nothing")

    try:
        raw = open(args.report, "rb").read()
    except OSError as e:
        broken(f"{args.report}: {e.strerror or e}")
    if not raw.strip():
        broken(f"{args.report} is empty (0 non-whitespace bytes) — the reporter "
               "never wrote it")
    try:
        doc = json.loads(raw)
    except ValueError as e:
        broken(f"{args.report} is not JSON: {e}")
    if not isinstance(doc, dict) or "testResults" not in doc:
        broken(f"{args.report} has no 'testResults' key (top-level keys: "
               f"{sorted(doc)[:8] if isinstance(doc, dict) else type(doc).__name__}) "
               "— a reporter shape change must not read as an empty requirement set")
    results = doc["testResults"]
    if not isinstance(results, list):
        broken(f"{args.report}: 'testResults' is {type(results).__name__}, not a list")
    if not results:
        broken(f"{args.report}: 'testResults' is empty — vitest collected nothing, "
               "so there is no evidence either way")

    print(f"report   : {args.report}")
    print(f"numTotal : {doc.get('numTotalTests')} "
          f"(passed {doc.get('numPassedTests')}, failed {doc.get('numFailedTests')}, "
          f"pending {doc.get('numPendingTests')}) success={doc.get('success')}")
    print(f"required : {len(required)} spec file(s), min collected "
          f"{args.min_files}, report holds {len(results)}")

    problems = []
    for want in required:
        hits = [r for r in results if matches(r.get("name", ""), want)]
        if not hits:
            problems.append(f"{want}: not collected by vitest (renamed, deleted, or "
                            "excluded from the config's include)")
            print(f"FILE {want} -> NOT COLLECTED")
            continue
        for got in hits:
            assertions = got.get("assertionResults") or []
            st = Counter(str(a.get("status")) for a in assertions)
            passed, failed = st.get("passed", 0), st.get("failed", 0)
            skipped = sum(v for k, v in st.items() if k not in ("passed", "failed"))
            print(f"FILE {norm(got.get('name', '?'))} passed={passed} "
                  f"skipped={skipped} failed={failed}")
            if not assertions:
                problems.append(f"{want}: collected but has zero assertions")
                continue
            if failed:
                names = [a.get("fullName") or a.get("title")
                         for a in assertions if a.get("status") == "failed"]
                problems.append(f"{want}: {failed} test(s) FAILED -> {names[:5]}")
            if passed == 0:
                problems.append(f"{want}: every test skipped — the live database is "
                                "absent, or the gate variables changed names")

    if len(results) < args.min_files:
        problems.append(f"only {len(results)} spec file(s) ran; this lane requires at "
                        f"least {args.min_files} (deleting a spec must be a decision, "
                        "not a silence)")

    if problems:
        print(f"\n::{ 'error' }::integration lane FAILED with {len(problems)} problem(s):")
        for p in problems:
            print(f"  - {p}", file=sys.stderr)
        sys.exit(FAIL_RC)

    print(f"\nintegration canary passed: {len(required)} live spec(s) all executed at "
          "least one test against the database.")
    sys.exit(PASS_RC)


if __name__ == "__main__":
    main()
