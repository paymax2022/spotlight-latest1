#!/usr/bin/env bash
# Behaviour test for scripts/ci/push-preflight.sh — the standing "build before you push" gate.
#
# Why this test exists at all: a push gate that silently stops scoping is worse than no gate,
# because it prints a green table while building nothing. Two shapes did exactly that while this
# file was being written, and both were found only by executing it:
#   - the scope list joined with SPACES, so `applied '^frontend-admin/'` matched nothing and
#     PUSH_PREFLIGHT_ALL=1 built only backend;
#   - a trailing `[ … ] && echo` that became the exit status, so a docs-only push returned 1 and
#     blocked a push whose every gate had passed.
# Case 3 is the mutant for the first shape (two paths, two families, one line each); case 4 proves
# ALL mode cannot degenerate; case 5 proves a red build really does return 1 through the
# `| tail -25` pipe.
#
# Tools are STUBBED: go/npx/npm/actionlint are replaced by recorders, so this file finishes in
# seconds and needs no dependency graph. Assertions are anchored on the gate's RESULT TABLE
# (`^<target> +(PASS|FAIL|SKIP)`), never on a bare substring — the script also ECHOES the scope
# list, and a loose grep would happily match `frontend-admin/x` in that echo and report a family
# as considered when no gate for it ran. Family row names accept their skip form too
# ("mobile tsc" vs "mobile-app"), so a checkout with no installed graph cannot turn this red.
# The python-backed guards are asserted by target NAME, never by verdict, for the same reason.
#
# Run: bash scripts/ci/test-push-preflight.sh
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2

GATE="scripts/ci/push-preflight.sh"
pass=0; fail=0
ok()  { echo "  PASS: $*"; pass=$((pass+1)); }
bad() { echo "  FAIL: $*"; fail=$((fail+1)); }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/push-preflight-test.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
[ -f "$GATE" ] || { echo "FAIL: $GATE is missing"; exit 1; }

# ── a PATH whose build tools only record that they were asked ────────────────────
mkdir -p "$WORK/bin"
for t in go npx npm actionlint; do
  cat > "$WORK/bin/$t" <<SH
#!/usr/bin/env bash
echo "$t \$*" >> "\$CALL_LOG"
exit "\${STUB_RC:-0}"
SH
  chmod +x "$WORK/bin/$t"
done

# run_gate <newline-separated paths> [EXTRA=assignments…]  — LOCAL mode: no worktree export, so
# the stubs resolve the real script; the path list goes in on STDIN because the gate reads
# --files-from -. A pipeline's $? is the gate's status, which is what case 5 needs.
run_gate() {
  local paths="$1"; shift
  : > "$WORK/calls"
  printf '%s\n' "$paths" \
    | CALL_LOG="$WORK/calls" PATH="$WORK/bin:$PATH" PUSH_PREFLIGHT_LOCAL=1 \
      STUB_RC="${STUB_RC:-0}" "$@" bash "$GATE" --files-from - >"$WORK/out" 2>&1
  echo $? > "$WORK/rc"
}
rc() { cat "$WORK/rc"; }
calls() { grep -c . "$WORK/calls" || true; }
# A target row of the result table, in any of its verdicts.
row() { grep -qE "^$1 +(PASS|FAIL|SKIP) " "$WORK/out"; }
tool_calls() { grep -E '^(go|npx|npm|actionlint) ' "$WORK/calls" || true; }

echo
# ── 1. a docs-only push must not claim to have built anything, and must pass ──────
run_gate 'docs/perf/x.md'
if [ "$(rc)" = 0 ] && grep -q "no build gate applied" "$WORK/out"; then
  ok "docs-only push: rc=0 and the run SAYS no gate applied (a green table with zero rows is honest)"
else
  bad "docs-only push: rc=$(rc)
$(tail -8 "$WORK/out")"
fi
[ "$(calls)" = 0 ] && ok "nothing was invoked for a docs path" \
  || bad "a docs path invoked build tools: $(tool_calls | tr '\n' ';')"

# ── 2. scoping: one backend path must build Go and nothing else ───────────────────
run_gate 'backend/internal/foo/bar.go'
if grep -q '^go build ./\.\.\.' "$WORK/calls" && grep -q '^go vet ./\.\.\.' "$WORK/calls"; then
  ok "backend/ path runs CI's own commands: go build ./... + go vet ./..."
else
  bad "backend/ path did not run the Go gates: $(tool_calls | tr '\n' ';')"
fi
if grep -qE '^(npx|npm) ' "$WORK/calls"; then
  bad "backend/ path also ran JS builds — scope leaked: $(grep -E '^(npx|npm) ' "$WORK/calls" | tr '\n' ';')"
else
  ok "backend/ path ran no JS target (the gate stays fast enough to keep being used)"
fi

# ── 3. MUTANT: the path list must be one-per-line, not space-joined ──────────────
# Two paths, two DIFFERENT families, each matched only by an anchored ^ pattern. With a
# space-joined list, `applied '^scripts/ci/'` hits (it is first) and '^supabase/migrations/'
# never does — which is the exact bug PUSH_PREFLIGHT_ALL exposed while the gate was written.
run_gate 'scripts/ci/with-retry.sh
supabase/migrations/20990101000000_x.sql'
if row 'migration versions' && row 'shell syntax'; then
  ok "paths on separate lines each apply their own family (a space-joined list applies only the first)"
else
  bad "only one family fired: migration=$(row 'migration versions' && echo yes || echo no) shell=$(row 'shell syntax' && echo yes || echo no)
$(grep -E '^(TARGET|[a-z].*(PASS|FAIL|SKIP) )' "$WORK/out" | head)"
fi
if [ -n "$(tool_calls)" ]; then
  bad "a scripts/ci + migrations push also ran an app build — over-scoped: $(tool_calls | tr '\n' ';')"
else
  ok "no app build for a guard-only push"
fi

# ── 4. PUSH_PREFLIGHT_ALL=1 must reach every family, not just the first ───────────
# ── 4. PUSH_PREFLIGHT_ALL=1 must reach every family ────────────────────────────────
# Given /dev/null as the path list, so this asserts the ALL short-circuit in applied(): the run
# has NO scope of its own, and a developer who asks for everything must not get a table that
# silently built only what happened to match. (The newline property is case 3's job — with the
# short-circuit in place, the synthetic list's shape cannot change which families fire, so a
# comment here blaming "space-joined scope" would describe a bug this case cannot see. Proven by
# mutation: neutralising the short-circuit reddens exactly this case.)
: > "$WORK/calls"
CALL_LOG="$WORK/calls" PATH="$WORK/bin:$PATH" PUSH_PREFLIGHT_LOCAL=1 PUSH_PREFLIGHT_ALL=1 \
  PUSH_PREFLIGHT_QUICK=1 bash "$GATE" --files-from /dev/null >"$WORK/out" 2>&1
missing=""
for want in 'backend build' 'backend vet' '(frontend-web tsc|frontend-web)' 'frontend-admin' \
            '(mobile tsc|mobile-app)' 'migration versions' 'workflow schema' 'shell syntax'; do
  row "$want" || missing="$missing [$want]"
done
if [ -n "$missing" ]; then
  bad "PUSH_PREFLIGHT_ALL=1 never considered:$missing — either the short-circuit in applied() is gone or a family stopped being wired
$(grep -E '^(TARGET|[a-z].*(PASS|FAIL|SKIP) )' "$WORK/out" | head -12)"
else
  ok "PUSH_PREFLIGHT_ALL=1 considered all eight families (backend x2, web, admin, mobile, migrations, workflows, scripts)"
fi
# ── 4a. next build's three regimes, proven in a throwaway tree ─────────────────────
# NOT asserted against this checkout. `next build` prints a SKIP row in three different situations
# — no graph, a graph that is a symlink out of the tree (Turbopack refuses to compile outside its
# filesystem root), and PUSH_PREFLIGHT_QUICK=1 — so a green "npm run build was never invoked" in a
# `.worktrees/*` checkout, or in CI's secret-hygiene job (which runs no `npm ci` at all), proves
# nothing about the knob. A minimal git repo with a REAL node_modules directory makes the pair
# hermetic: one variable changes at a time and the recorder proves what ran.
FAKE="$WORK/repo"
GATE_ABS="$PWD/$GATE"
mkdir -p "$FAKE/frontend-web/node_modules" "$WORK/outside_nm"
( cd "$FAKE" && git init -q . && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m base ) \
  || { bad "could not create the throwaway repo"; }
fake_gate() {  # fake_gate <real|symlink> <quick 0|1>
  : > "$WORK/fake.calls"
  rm -rf "$FAKE/frontend-web/node_modules"
  if [ "$1" = symlink ]; then ln -s "$WORK/outside_nm" "$FAKE/frontend-web/node_modules"
  else mkdir -p "$FAKE/frontend-web/node_modules"; fi
  # cd into the throwaway repo: the gate sets its build root from `git rev-parse --show-toplevel`
  # of the CALLING directory, so without this it would rebuild the real checkout and the graph
  # mode under test would be whatever this machine happens to have installed.
  ( cd "$FAKE" && printf '%s\n' 'frontend-web/app/page.tsx' \
      | CALL_LOG="$WORK/fake.calls" PATH="$WORK/bin:$PATH" PUSH_PREFLIGHT_LOCAL=1 \
        PUSH_PREFLIGHT_QUICK="$2" bash "$GATE_ABS" --files-from - ) >"$WORK/fake.out" 2>&1
}

fake_gate real 0
if grep -q '^npm run build$' "$WORK/fake.calls"; then
  ok "real graph, no QUICK: npm run build IS invoked (the control the two skips below need)"
else
  bad "real graph, no QUICK: next build never ran — the target is unreachable, so every SKIP below is vacuous
$(tail -8 "$WORK/fake.out")"
fi

fake_gate real 1
if ! grep -q '^npm run build$' "$WORK/fake.calls" \
   && grep -qE '^frontend-web build +SKIP +PUSH_PREFLIGHT_QUICK' "$WORK/fake.out"; then
  ok "real graph + QUICK: skipped, and the row NAMES the knob — one variable, not an absent graph"
else
  bad "QUICK did not produce a named skip against a real graph: invoked=$(grep -c '^npm run build$' "$WORK/fake.calls")
$(grep -E '^(TARGET|frontend-web)' "$WORK/fake.out" | head -6)"
fi

fake_gate symlink 0
if ! grep -q '^npm run build$' "$WORK/fake.calls" \
   && grep -qE '^frontend-web build +SKIP +node_modules is a symlink' "$WORK/fake.out"; then
  ok "symlinked graph: named Turbopack skip instead of a fabricated build failure"
else
  bad "symlinked graph invoked next build anyway, or skipped it silently — a worktree push would be blocked on an environment fact
$(grep -E '^(TARGET|frontend-web)' "$WORK/fake.out" | head -6)"
fi
if grep -qE '^frontend-web tsc +PASS' "$WORK/fake.out"; then
  ok "…and tsc still runs through the symlink, so only the build gate is lost, not the type gate"
else
  bad "frontend-web tsc did not run in the symlinked tree — the whole family was dropped, not just next build"
fi

# ── 5. MUTANT: a red build must return 1 through the `| tail` pipe ───────────────
# Set, not passed: `… | A=1 B=2 "$@" bash` treats an EXPANDED word as the command, not as an
# assignment prefix — the parser only recognises literal assignments before the command word.
# Passing it in "$@" here produced `STUB_RC=1: command not found` and rc=127.
export STUB_RC=1
run_gate 'backend/internal/foo/bar.go'
unset STUB_RC
# The summary counts EVERY failing target (build + vet = "2 failed"), so match the shape of a
# non-zero count rather than a literal "1 failed" — the demand for "1" is what made this red.
# Every quantifier below needs `grep -E`: in BRE a bare `+` is a LITERAL plus, so
# '^backend build +FAIL' matches nothing and the case reports "the gate let a red build through"
# when the gate was right and the probe was broken.
if [ "$(rc)" = 1 ] \
   && grep -qE 'push-preflight: [0-9]+ passed, [1-9][0-9]* failed' "$WORK/out" \
   && grep -qE '^backend build +FAIL' "$WORK/out" \
   && grep -q 'SKIP_BUILD_GUARD=1 git push' "$WORK/out"; then
  ok "a failing go build halts the gate (rc=1) and prints the escape hatch — pipefail carries it"
else
  bad "a red build did NOT fail the gate: rc=$(rc). Every push would be trusted blindly.
$(tail -12 "$WORK/out")"
fi

# ── 6. the instruction must be wired, not just available ─────────────────────────
if grep -q 'push-preflight.sh' .githooks/pre-push && grep -q 'SKIP_BUILD_GUARD' .githooks/pre-push; then
  ok ".githooks/pre-push wires the gate and documents its bypass"
else
  bad ".githooks/pre-push no longer calls the gate — the instruction is unenforced"
fi
if grep -q 'push-preflight' CLAUDE.md; then
  ok "CLAUDE.md records the rule as standing policy"
else
  bad "CLAUDE.md lost the rule"
fi

echo
echo "── push-preflight: $pass passed, $fail failed ──"
[ "$fail" -eq 0 ] || exit 1
