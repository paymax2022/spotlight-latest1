#!/usr/bin/env bash
# test-retired-rail-guard.sh — the pin for scripts/ci/retired-rail-guard.sh.
#
# Runs in the required "hygiene (client secrets + live-DB test gate + migration versions)"
# lane (ci.yml). Every rule is asserted in BOTH directions: a case that would also pass when
# the guard is broken is not a case. Two of the assertions exist because the first draft of
# the guard was itself wrong, and both are the failure class this repository keeps documenting:
#
#   * an unescaped "(" in a grep -E pattern is an unbalanced-paren ERROR, so the probe printed
#     "0 retired wiring line(s)" over a tree that contains disbursement.NewLive("monnify", …).
#     A broken probe and a clean tree look identical unless the error path is asserted (case 6).
#   * `if ! cmd; then rc=$?; fi` cannot capture the status — the negation resets $? to 0 — so
#     that error path was dead code even after the regex was fixed (case 6 covers it too).
#
# The real-history cases (7) assert against SHAs named in D13/§7.18 when the objects are
# present, and say SKIP loudly when the checkout is shallow, so a missing fetch can never be
# read as a pass.

set -uo pipefail

cd "$(dirname "$0")/../.." || exit 2
GUARD="scripts/ci/retired-rail-guard.sh"
[ -f "$GUARD" ] || { echo "FAIL: $GUARD is missing"; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
fails=0
checks=0

ok()   { printf '  ok   %s\n' "$1"; }
bad()  { printf '  FAIL %s\n' "$1"; fails=$((fails + 1)); }
run()  { # run <case-name> <expected-rc> <grep-pattern|""> -- guard args...
  local name="$1" want="$2" pat="$3"; shift 3
  [ "$1" = "--" ] && shift
  local out rc
  out=$("$@" 2>&1); rc=$?
  checks=$((checks + 1))
  if [ "$rc" != "$want" ]; then
    bad "$name: rc=$rc, want $want"
    printf '%s\n' "$out" | sed 's#^#       | #' | head -6
    return
  fi
  if [ -n "$pat" ] && ! printf '%s\n' "$out" | grep -qE "$pat"; then
    bad "$name: rc=$rc as expected but output lacks /$pat/"
    printf '%s\n' "$out" | sed 's#^#       | #' | head -6
    return
  fi
  ok "$name"
}

# ---------------------------------------------------------------- fixtures
mk_tree() { # mk_tree <dir> [mode: clean|paths|wiring|both]
  local d="$1" mode="${2:-clean}"
  mkdir -p "$d/backend/internal/app" "$d/backend/internal/config"
  printf 'package app\n' > "$d/backend/internal/app/other.go"
  printf 'package config\n' > "$d/backend/internal/config/config.go"
  case "$mode" in
    clean) ;;
    paths) mkdir -p "$d/backend/internal/provider/monnify"
           printf 'package monnify\n' > "$d/backend/internal/provider/monnify/monnify.go" ;;
    wiring) printf 'func wire() {\n\treg := disbursement.NewLive("monnify", monnifyDisb)\n}\n' \
              > "$d/backend/internal/app/finance_routes.go" ;;
    both)  mkdir -p "$d/backend/internal/provider/maplerad"
           printf 'func wire() {\n\twh := webhooks.NewMonnifyHandler(disb, svc)\n}\n' \
              > "$d/backend/internal/app/finance_routes.go" ;;
  esac
}

mkdir -p "$WORK/clean" "$WORK/paths" "$WORK/wiring" "$WORK/both"
mk_tree "$WORK/clean"  clean
mk_tree "$WORK/paths"  paths
mk_tree "$WORK/wiring" wiring
mk_tree "$WORK/both"   both

echo "== 1-5: verdicts on fixture trees =="
run "clean tree, production" 0 'audit: clean' -- bash "$GUARD" --environment production --root "$WORK/clean"
run "adapter dir, production refuses" 1 'refusing to ship a tree that still contains retired money rails' -- bash "$GUARD" --environment production --root "$WORK/paths"
run "wiring literal only (no adapter dir), production refuses" 1 '0 retired path\(s\), 1 retired wiring line\(s\)' -- bash "$GUARD" --environment production --root "$WORK/wiring"
run "unknown environment is an error, not a pass" 2 'must be development\|staging\|production' -- bash "$GUARD" --environment staging-not-real --root "$WORK/clean"
run "missing --environment is an error" 2 'must be development' -- bash "$GUARD" --root "$WORK/clean"
run "unreadable root is an error" 2 'root is not a directory' -- bash "$GUARD" --environment production --root "$WORK/nope"

echo "== 2: the refusal must name what it found =="
checks=$((checks + 1))
out=$(bash "$GUARD" --environment production --root "$WORK/paths" 2>&1)
if printf '%s\n' "$out" | grep -q 'path: backend/internal/provider/monnify'; then
  ok "refusal lists the offending path"
else
  bad "refusal did not list the path it is refusing over"
fi

echo "== 3: override path (the escape hatch that keeps rollback possible) =="
run "production + ALLOW_PRE_REMOVAL_TREE=true ships, loudly" 0 'override accepted for production' -- env ALLOW_PRE_REMOVAL_TREE=true bash "$GUARD" --environment production --root "$WORK/paths"
checks=$((checks + 1))
out=$(ALLOW_PRE_REMOVAL_TREE=true bash "$GUARD" --environment production --root "$WORK/paths" 2>&1)
if printf '%s\n' "$out" | grep -q '::warning::ALLOW_PRE_REMOVAL_TREE=true'; then
  ok "override emits a ::warning:: annotation, not silence"
else
  bad "override shipped without an annotation"
fi
checks=$((checks + 1))
out=$(ALLOW_PRE_REMOVAL_TREE=always bash "$GUARD" --environment production --root "$WORK/paths" 2>&1)
if [ $? -eq 1 ]; then
  ok "override only accepts the literal 'true' (a typo does not open the door)"
else
  bad "override accepted a non-'true' value: $out"
fi

echo "== 4: non-production warns, does not refuse =="
run "staging with the rail present still passes" 0 'non-production, so not refused' -- bash "$GUARD" --environment staging --root "$WORK/paths"
run "development with the rail present still passes" 0 '::warning::retired rail present' -- bash "$GUARD" --environment development --root "$WORK/both"

echo "== 5: the maplerad names are wired too =="
checks=$((checks + 1))
mkdir -p "$WORK/mpl/backend/internal/orchestration/adapters" "$WORK/mpl/backend/internal/app"
printf 'package adapters\n' > "$WORK/mpl/backend/internal/orchestration/adapters/maplerad.go"
printf 'func wire() {\n\twh := webhooks.NewMapleradHandler(c, svc)\n}\n' > "$WORK/mpl/backend/internal/app/finance_routes.go"
out=$(bash "$GUARD" --environment production --root "$WORK/mpl" 2>&1); rc=$?
if [ "$rc" = 1 ] && printf '%s\n' "$out" | grep -q 'orchestration/adapters/maplerad.go' && printf '%s\n' "$out" | grep -q 'NewMapleradHandler'; then
  ok "maplerad adapter file and its wiring literal both bite"
else
  bad "maplerad half is inert (rc=$rc): $(printf '%s\n' "$out" | head -3)"
fi

echo "== 6: a broken probe must NOT read as clean (the real bug in draft 1) =="
# 6a: the unescaped-paren regex that shipped in draft 1 -> grep errors -> guard must exit 2.
checks=$((checks + 1))
python3 - "$GUARD" "$WORK/draft1.sh" <<'PYMUT'
import sys
src, dst = sys.argv[1], sys.argv[2]
t = open(src, encoding="utf-8").read()
needle = r'NewLive\("monnify"'
if t.count(needle) != 1:
    sys.exit("mutation 6a anchor count=%d, expected 1" % t.count(needle))
open(dst, "w", encoding="utf-8").write(
    t.replace(needle, 'NewLive("monnify"'))
print("mutation 6a: dropped the backslash before the pattern (")
PYMUT
if diff -q "$GUARD" "$WORK/draft1.sh" >/dev/null; then
  bad "mutation 6a did not change the regex — the python edit was inert, so this case proves nothing"
else
  out=$(bash "$WORK/draft1.sh" --environment production --root "$WORK/paths" 2>&1); rc=$?
  if [ "$rc" = 2 ] && printf '%s\n' "$out" | grep -q 'content probe FAILED'; then
    ok "unbalanced-paren regex exits 2 (fail closed) instead of reporting 0 hits"
  else
    bad "broken regex produced rc=$rc, want 2: $(printf '%s\n' "$out" | head -2)"
  fi
fi
# 6b: a directory grep cannot read at all -> exit 2, not 0.
checks=$((checks + 1))
mkdir -p "$WORK/denied/backend/internal"
mk_tree "$WORK/denied" wiring
chmod 000 "$WORK/denied/backend/internal/app"
out=$(bash "$GUARD" --environment production --root "$WORK/denied" 2>&1); rc=$?
chmod 755 "$WORK/denied/backend/internal/app"
if [ "$rc" = 2 ]; then
  ok "unreadable app dir exits 2"
elif [ "$rc" = 1 ] && printf '%s\n' "$out" | grep -q 'path:'; then
  ok "unreadable app dir still refused on the path rule (rc=1)"
else
  bad "unreadable app dir read as clean (rc=$rc)"
fi

echo "== 7: real history, when the checkout has the objects =="
# Expected from the measurements in D13/§7.18 (2026-12-04 ~05:00Z):
#   origin/main    0 paths 0 wiring   f3407986d (Nov 23) 1 path  2 wiring
#   origin/prod    4 paths 3 wiring   b9c21b534 (Nov 21) 4 paths 3 wiring
for spec in "origin/main:0:0" "origin/prod:4:3" "f3407986d:1:2" "b9c21b534:4:3"; do
  ref="${spec%%:*}"; rest="${spec#*:}"; wantp="${rest%%:*}"; wantw="${rest#*:}"
  checks=$((checks + 1))
  if ! git cat-file -e "${ref}^{tree}" 2>/dev/null; then
    printf '  SKIP %s: object absent (shallow checkout — ci.yml checks out depth 1)\n' "$ref"
    continue
  fi
  d="$WORK/hist-$ref"; mkdir -p "$d"
  if ! git archive "$ref" backend/internal 2>/dev/null | tar -x -C "$d" 2>/dev/null; then
    printf '  SKIP %s: git archive failed\n' "$ref"
    continue
  fi
  out=$(bash "$GUARD" --environment production --root "$d" 2>&1); rc=$?
  line=$(printf '%s\n' "$out" | grep -oE '[0-9]+ retired path\(s\), [0-9]+ retired wiring line\(s\)' | head -1)
  gotp=$(printf '%s' "$line" | sed -n 's/^\([0-9]*\) retired path.*/\1/p')
  gotw=$(printf '%s' "$line" | sed -n 's/.*, \([0-9]*\) retired wiring line.*/\1/p')
  want_rc=0; [ "$wantp" != 0 ] || [ "$wantw" != 0 ] && want_rc=1
  if [ "$gotp" = "$wantp" ] && [ "$gotw" = "$wantw" ] && [ "$rc" = "$want_rc" ]; then
    ok "$ref -> $line, rc=$rc (as D13 measured)"
  else
    bad "$ref -> '$line' rc=$rc, want $wantp path/$wantw wiring rc=$want_rc"
  fi
done

echo "== 8: mutation — delete the monnify path entry and the refusal must vanish =="
checks=$((checks + 1))
python3 - "$GUARD" "$WORK/mut.sh" <<'PY'
import sys
src, dst = sys.argv[1], sys.argv[2]
t = open(src, encoding="utf-8").read()
needle = "backend/internal/provider/monnify" + chr(10)
assert t.count(needle) == 1, "anchor not unique: %d" % t.count(needle)
open(dst, "w", encoding="utf-8").write(t.replace(needle, ""))
PY
if diff -q "$GUARD" "$WORK/mut.sh" >/dev/null; then
  bad "mutation 8 left the file identical — the delete was inert"
else
  out=$(bash "$WORK/mut.sh" --environment production --root "$WORK/paths" 2>&1); rc=$?
  if [ "$rc" = 0 ] && printf '%s\n' "$out" | grep -q 'audit: clean'; then
    ok "without the monnify path entry the same tree reads clean — so case 2 really tests it"
  else
    bad "mutant still refused a monnify-only tree (rc=$rc); the path entry is not what bit"
  fi
fi

echo "== 9: the rule is scoped to the uploaded service =="
# `railway up <service> --path-as-root` ships ONE directory, so a backend/ hit must not refuse a
# frontend-web rollback. Draft 1 asked the question of the whole tree, which refuses BOTH of the lane's
# recorded successful production uploads (runs 45178191329 / 45022257571: frontend-web @ f3407986d /
# 1002ec24e, trees whose backend/ still carries the adapter) — a gate that blocks the lane's own stated
# use is the same defect as no gate, so it is pinned in both directions here and mutated in case 10.
run "frontend-web + production + a backend rail present: ships, and says why" 0 'not applicable to service=frontend-web' \
  -- bash "$GUARD" --environment production --service frontend-web --root "$WORK/paths"
run "the same tree with service=backend still refuses" 1 'refusing to ship a tree' \
  -- bash "$GUARD" --environment production --service backend --root "$WORK/paths"
run "unknown --service is an error, not a silent skip" 2 'must be backend' \
  -- bash "$GUARD" --environment production --service frontend-webx --root "$WORK/clean"
checks=$((checks + 1))
out=$(bash "$GUARD" --environment production --service frontend-admin --root "$WORK/both" 2>&1); rc=$?
if [ "$rc" = 0 ] && printf '%s\n' "$out" | grep -q '::warning::retired rail present in this tree' \
   && printf '%s\n' "$out" | grep -q 'the upload is frontend-admin'; then
  ok "the out-of-scope pass is a named warning, never silence"
else
  bad "out-of-scope pass was silent or wrong (rc=$rc): $(printf '%s\n' "$out" | head -2)"
fi
# The lane's real recorded use, as a pair: same tree, two services, two verdicts.
for spec in f3407986d 1002ec24e; do
  checks=$((checks + 1))
  if ! git cat-file -e "${spec}^{tree}" 2>/dev/null; then
    printf '  SKIP %s: object absent (shallow checkout)\n' "$spec"; continue
  fi
  d="$WORK/lane-$spec"; mkdir -p "$d"
  if ! git archive "$spec" backend frontend-web 2>/dev/null | tar -x -C "$d" 2>/dev/null; then
    printf '  SKIP %s: git archive failed\n' "$spec"; continue
  fi
  out_fw=$(bash "$GUARD" --environment production --service frontend-web --root "$d" 2>&1); rc_fw=$?
  out_bk=$(bash "$GUARD" --environment production --service backend --root "$d" 2>&1); rc_bk=$?
  if [ "$rc_fw" = 0 ] && [ "$rc_bk" = 1 ]; then
    ok "$spec: frontend-web ships (rc=0), backend refused (rc=1) — the upload shape decides, as designed"
  else
    bad "$spec: frontend-web rc=$rc_fw want 0, backend rc=$rc_bk want 1 — $(printf '%s\n' "$out_fw" | head -2)"
  fi
done

echo "== 10: mutation — delete the service-scope branch and the recorded rollbacks must break =="
checks=$((checks + 1))
python3 - "$GUARD" "$WORK/mut-noscope.sh" <<'PY'
import sys
src, dst = sys.argv[1], sys.argv[2]
t = open(src, encoding="utf-8").read()
start = t.index('# Scope: ')
end = t.index('if [ "$ENVIRONMENT" != "production" ]')
assert start < end, "anchors out of order"
open(dst, "w", encoding="utf-8").write(t[:start] + t[end:])
print("mutation 10: removed the service-scope branch")
PY
if diff -q "$GUARD" "$WORK/mut-noscope.sh" >/dev/null; then
  bad "mutation 10 left the file identical — the surgery was inert, so this case proves nothing"
else
  out=$(bash "$WORK/mut-noscope.sh" --environment production --service frontend-web --root "$WORK/paths" 2>&1); rc=$?
  if [ "$rc" = 1 ]; then
    ok "without the scope branch the same frontend-web upload is refused — so case 9 really tests it"
  else
    bad "mutant returned rc=$rc, want 1 (the refusal should come back): $(printf '%s\n' "$out" | head -2)"
  fi
fi

echo
printf 'checks: %s, failures: %s\n' "$checks" "$fails"
[ "$fails" -eq 0 ] || { echo "retired-rail-guard pin is RED"; exit 1; }
echo "retired-rail-guard pin: GREEN"
