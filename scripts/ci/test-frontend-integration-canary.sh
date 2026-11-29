#!/usr/bin/env bash
# test-frontend-integration-canary.sh — prove the live-Supabase canary can see a
# dead lane, and prove THIS test can see a broken canary.
#
# WHY THIS EXISTS
# `npm run test:integration` exits 0 when it runs nothing. Measured on this branch
# with the two env vars removed: rc=0, and the JSON report it wrote holds 9 files,
# 43 assertionResults, every one `status: "skipped"`, `numPassedTests: 0`,
# `success: true`. A CI lane gated on that exit code would be green forever while
# checking nothing — the exact failure `integration-verify.yml:106-113` documents
# for the Go live-DB suites ("a package whose live-DB tests all SKIP still reports
# ok… savings (9 tests) and the admin console (24) sat dead here for months"). The
# canary is the cure, so it needs the same treatment `test-staging-deploy-watch.sh`
# gives its own watcher: fixtures for every way the verdict could be wrong, plus a
# mutation pass that shows the suite goes red when the canary is deliberately
# crippled. A test that stays green whatever the script does would be worse than no
# test, because it makes the lane look guarded.
#
# SHAPE NOTES, taken from that real report rather than from vitest's docs
#   * `testResults[].name` is an ABSOLUTE path. Suffix matching is therefore part of
#     the contract, and `abs` below is what pins it.
#   * a file whose every test is skipped reports `status: "passed"` at the file
#     level, so per-file status is not evidence — only assertionResults are.
#   * partial skips are legal: `photo-jobs.test.ts:360,375` are `it.skipIf(!ANON)`.
#     Requiring zero skips would red a healthy run, so the rule is "at least one
#     PASSED per file" and skips are reported, not punished. `report_counts` pins
#     that they are still printed, so a file that quietly degrades to 1 passed + 12
#     skipped stays visible in the log.
#   * a renamed/absent key must NOT read as "nothing required ran, so nothing
#     failed". rc=2 is the broken-probe exit and it is deliberately distinct.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
CANARY="${CANARY:-$REPO/scripts/ci/frontend-integration-canary.py}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/frontend-integration-canary.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

pass=0 fail=0
ok() { pass=$((pass + 1)); printf 'ok   %s\n' "$1"; }
ko() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }

# mk <out.json> <path-prefix> <json spec>
# spec = [["tests/integration/x.test.ts", {"passed":2,"skipped":0,"failed":0}], …]
mk() {
  python3 -c '
import json, sys
out, prefix, spec = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
tr, tot, passed, failed, pend = [], 0, 0, 0, 0
for name, st in spec:
    ar = []
    for kind in ("passed", "skipped", "failed"):
        for i in range(st.get(kind, 0)):
            ar.append({
                "ancestorTitles": [], "fullName": "%s > %s%d" % (name, kind, i),
                "status": kind, "title": "%s%d" % (kind, i),
                "failureMessages": (["expected 500 to be 404"] if kind == "failed" else []),
            })
    tot += len(ar); passed += st.get("passed", 0); failed += st.get("failed", 0); pend += st.get("skipped", 0)
    tr.append({"name": prefix + name, "assertionResults": ar, "startTime": 1, "endTime": 2,
               "status": "failed" if st.get("failed", 0) else "passed", "message": ""})
json.dump({"numTotalTestSuites": len(spec), "numPassedTestSuites": 0, "numFailedTestSuites": 0,
           "numPendingTestSuites": 0, "numTotalTests": tot, "numPassedTests": passed,
           "numFailedTests": failed, "numPendingTests": pend, "numTodoTests": 0,
           "success": failed == 0, "startTime": 1, "testResults": tr}, open(out, "w"))
' "$1" "$2" "$3"
}

REQ_A='tests/integration/alpha.test.ts'
REQ_B='tests/integration/beta.test.ts'
reqs() { printf -- '--require-file %s --require-file %s' "$REQ_A" "$REQ_B"; }
run() { # run <report> [extra args…] -> sets rc, out
  local report="$1"; shift
  out="$("$PYCANARY" "$CANARY" --report "$report" $(reqs) "$@" 2>&1)"; rc=$?
}
PYCANARY="${PYTHON:-python3}"

if [ ! -f "$CANARY" ]; then
  echo "FAIL canary missing: $CANARY (write it before this test can pass)"
  exit 1
fi

# 1. the shape a healthy lane produces
mk "$WORK/green.json" /repo/ "[[\"$REQ_A\",{\"passed\":3}],[\"$REQ_B\",{\"passed\":2}]]"
run "$WORK/green.json"
[ "$rc" -eq 0 ] && ok "green (5 passed) -> 0" || ko "green -> want 0, got $rc: $out"

# 2. THE core case: vitest said success, nothing ran
mk "$WORK/dead.json" /repo/ "[[\"$REQ_A\",{\"skipped\":4}],[\"$REQ_B\",{\"skipped\":3}]]"
run "$WORK/dead.json"
[ "$rc" -eq 1 ] && ok "all-skipped (success:true) -> 1" || ko "all-skipped -> want 1, got $rc: $out"

# 3. one dead file among live ones is still red
mk "$WORK/one-dead.json" /repo/ "[[\"$REQ_A\",{\"passed\":3}],[\"$REQ_B\",{\"skipped\":3}]]"
run "$WORK/one-dead.json"
[ "$rc" -eq 1 ] && echo "$out" | grep -q "$REQ_B" \
  && ok "one all-skipped file -> 1, naming it" || ko "one-dead -> want 1 naming $REQ_B, got $rc: $out"

# 4. a required spec that vitest never collected (deleted, renamed, excluded)
mk "$WORK/absent.json" /repo/ "[[\"$REQ_A\",{\"passed\":3}]]"
run "$WORK/absent.json"
[ "$rc" -eq 1 ] && echo "$out" | grep -qi "not collected" \
  && ok "missing file -> 1, saying 'not collected'" || ko "absent -> want 1 with 'not collected', got $rc: $out"

# 5. collected but empty (a describe that no longer holds an it)
mk "$WORK/empty.json" /repo/ "[[\"$REQ_A\",{\"passed\":3}],[\"$REQ_B\",{}]]"
run "$WORK/empty.json"
[ "$rc" -eq 1 ] && ok "file with zero assertions -> 1" || ko "empty-file -> want 1, got $rc: $out"

# 6. a real failure must not be out-voted by passes
mk "$WORK/failed.json" /repo/ "[[\"$REQ_A\",{\"passed\":3,\"failed\":1}],[\"$REQ_B\",{\"passed\":2}]]"
run "$WORK/failed.json"
[ "$rc" -eq 1 ] && ok "one failed test -> 1" || ko "failed -> want 1, got $rc: $out"

# 7. vitest writes ABSOLUTE paths; a relative requirement must still match
mk "$WORK/abs.json" "/Users/dev/spotlight/frontend-web/" "[[\"$REQ_A\",{\"passed\":1}],[\"$REQ_B\",{\"passed\":1}]]"
run "$WORK/abs.json"
[ "$rc" -eq 0 ] && ok "absolute name vs relative require -> 0 (suffix match)" || ko "abs -> want 0, got $rc: $out"

# 8. Windows separators from the reporter must not defeat the match. The prefix
#    keeps its backslashes IN the report on purpose: normalising the fixture here
#    would test nothing, because the thing under test is the canary's own
#    `\\` -> `/` step.
mk "$WORK/win.json" 'C:\actions\runner\frontend-web\' "[[\"$REQ_A\",{\"passed\":1}],[\"$REQ_B\",{\"passed\":1}]]"
grep -c '\\' "$WORK/win.json" > /dev/null || ko "win fixture lost its backslashes"
run "$WORK/win.json"
[ "$rc" -eq 0 ] && ok "backslash paths normalised -> 0" || ko "win -> want 0, got $rc: $out"

# 9. a partial skip is legal but must be visible in the log
mk "$WORK/mixed.json" /repo/ "[[\"$REQ_A\",{\"passed\":2,\"skipped\":1}],[\"$REQ_B\",{\"passed\":2}]]"
run "$WORK/mixed.json"
[ "$rc" -eq 0 ] && echo "$out" | grep -q "skipped=1" \
  && ok "1 passed + 1 skipped -> 0 and prints skipped=1" || ko "mixed -> want 0 with skipped=1 shown, got $rc: $out"

# 10. floor on collected files: deleting specs cannot shrink the lane unnoticed
mk "$WORK/few.json" /repo/ "[[\"$REQ_A\",{\"passed\":1}],[\"$REQ_B\",{\"passed\":1}]]"
run "$WORK/few.json" --min-files 3
[ "$rc" -eq 1 ] && ok "2 files vs --min-files 3 -> 1" || ko "min-files -> want 1, got $rc: $out"
run "$WORK/few.json" --min-files 2
[ "$rc" -eq 0 ] && ok "2 files vs --min-files 2 -> 0" || ko "min-files equal -> want 0, got $rc: $out"

# 11. broken probe != passing lane. All four must be rc 2.
printf 'not json at all\n' > "$WORK/broken.json"
run "$WORK/broken.json"
[ "$rc" -eq 2 ] && ok "unparseable JSON -> 2" || ko "broken -> want 2, got $rc: $out"

: > "$WORK/zero-byte.json"
run "$WORK/zero-byte.json"
[ "$rc" -eq 2 ] && ok "empty file -> 2" || ko "zero-byte -> want 2, got $rc: $out"

printf '{"testResults": [], "success": true}\n' > "$WORK/nores.json"
run "$WORK/nores.json"
[ "$rc" -eq 2 ] && ok "testResults:[] -> 2 (not 'nothing required, all good')" || ko "nores -> want 2, got $rc: $out"

python3 -c "
import json
d = json.load(open('$WORK/green.json')); d = {'files': d['testResults']}
json.dump(d, open('$WORK/renamed.json','w'))
"
run "$WORK/renamed.json"
[ "$rc" -eq 2 ] && ok "renamed top-level key -> 2" || ko "renamed -> want 2, got $rc: $out"

run "$WORK/does-not-exist.json"
[ "$rc" -eq 2 ] && ok "missing report -> 2" || ko "missing report -> want 2, got $rc: $out"

# 12. an empty requirement list is a no-op lane, which is what we are guarding
run "$WORK/green.json" --require-file ""
[ "$rc" -ne 0 ] && ok "blank --require-file rejected ($rc)" || ko "blank require -> want non-zero, got 0: $out"

# 13. the real captured report, when the caller has it
if [ -n "${CANARY_REAL_REPORT:-}" ] && [ -f "$CANARY_REAL_REPORT" ]; then
  out="$(python3 "$CANARY" --report "$CANARY_REAL_REPORT" --min-files 9 \
        $(for f in academy/acting-level-assessment open-mic/applicant-action-sources \
                      open-mic/song-rehandin-replaces-own-take photo-jobs profile/partial-update \
                      referrals/outbox-referral-live registration/fraud-flag-writer \
                      registration/review-refusal voting/contest-template-storage; do
            printf -- '--require-file tests/integration/%s.test.ts ' "$f"
          done) 2>&1)"; rc=$?
  [ "$rc" -eq 1 ] && echo "$out" | grep -q "not collected\|skipped" \
    && ok "real env-less report rejected (rc=1) — the lane's whole point" \
    || ko "real report -> want 1, got $rc: $out"
fi

echo
echo "frontend-integration-canary: $pass passed, $fail failed"
[ "$fail" -eq 0 ] || exit 1
