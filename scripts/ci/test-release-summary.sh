#!/usr/bin/env bash
# test-release-summary.sh — pin what release.yml could not say about itself, and
# pin the one guard in it that never fired.
#
# WHY THE REPORTER EXISTS
# release.yml's own header says "READ THE RUN PAGE, NOT JUST ITS COLOUR", and two
# recorded runs show why a reader cannot obey that. Both fixtures in
# scripts/ci/fixtures/ are real release trains, read out of the Actions API on
# 2026-11-29:
#
#   45096552628  conclusion=success, gate verdict=superseded, every leg skipped.
#                A GREEN run that deployed nothing to any environment. This is the
#                train that landed the legacy-contest-type fix (#1149), which is
#                why production's admin console still rejected a save for a week.
#   45171028615  conclusion=failure, gate verdict=proceed, all three `deploy
#                Staging` legs red on Railway's upload refusal, so smoke Staging →
#                migrate production → deploy Production → smoke Production all
#                cascade-skipped. Red is the right colour here, but the run page
#                says nothing about development having SUCCEEDED while staging and
#                production got nothing — and the colour is the same "failure" a
#                production-breaking red produces.
#
# The colour is wrong in BOTH directions because deploy-development/smoke-development
# run with `!cancelled()` (Decision F: dev's two pre-existing failures must not halt
# every release). So a train can be red with production fully shipped, and green with
# nothing shipped. Only the per-environment leg results say which happened, and the
# summary job is where they are turned into one honest sentence.
#
# WHY THE fetch-depth CHECK IS IN THE SAME FILE
# The smoke jobs' `touched` guard is the reason every unchanged-fingerprint warning in
# these logs is noise. It asks `git rev-parse -q --verify <sha>~1` and falls through to
# touched=true when the answer is unresolvable — but actions/checkout@v4 defaults to
# fetch-depth: 1, so the parent is NEVER there and the guard answered "true" on every
# commit since the step was written. Section A does not grep for the fix, it RUNS the
# step's own script text — extracted from release.yml, not copied — inside real
# depth-1 and depth-2 clones of a real two-commit repo. A check that greps `2` would
# still pass if someone put it on the wrong key or after the step that needs it.
#
# No network, no Railway, no credentials. Stub-driven and local-git-driven.
# Run from the repository root.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 99
ROOT="$PWD"
wf="$ROOT/.github/workflows/release.yml"
ciwf="$ROOT/.github/workflows/ci.yml"
reporter="scripts/ci/release-summary.sh"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/steps" "$work/fixtures"

failures=0
checks=0
check() { # <label> <expected> <actual>
  checks=$((checks + 1))
  if [ "$2" = "$3" ]; then
    echo "PASS  $1"
  else
    echo "FAIL  $1 (expected [$2], got [$3])"
    failures=$((failures + 1))
  fi
}
has() { # <label> <needle> <haystack>
  checks=$((checks + 1))
  if printf '%s' "$3" | grep -qF -- "$2"; then
    echo "PASS  $1"
  else
    echo "FAIL  $1 ([$2] not found)"
    failures=$((failures + 1))
  fi
}
hasnt() { # <label> <needle> <haystack>
  checks=$((checks + 1))
  if printf '%s' "$3" | grep -qF -- "$2"; then
    echo "FAIL  $1 ([$2] should not appear)"
    failures=$((failures + 1))
  else
    echo "PASS  $1"
  fi
}
w2() { # <key> — column 2 of wiring.tsv
  awk -F'\t' -v k="$1" '$1 == k { print $2; exit }' "$work/wiring.tsv" 2>/dev/null
}

# The eight leg results the reporter needs, in the order release.yml declares them.
STAGES="deploy-development smoke-development migrate-staging deploy-staging smoke-staging migrate-production deploy-production smoke-production"
REQUIRED="verdict sha $STAGES"

# ─────────────────────────────────────────────────────────────────────────────
# 0. extract the truth from the workflow instead of restating it
# ─────────────────────────────────────────────────────────────────────────────
python3 - "$wf" "$work" <<'PY'
import os, re, sys, yaml

wf_path, out = sys.argv[1], sys.argv[2]
jobs = yaml.safe_load(open(wf_path))["jobs"]
rows = []


def add(key, value):
    rows.append((key, str(value), ""))


def prev_checkout(steps, i):
    for j in range(i - 1, -1, -1):
        st = steps[j]
        if isinstance(st, dict) and str(st.get("uses", "")).startswith("actions/checkout"):
            return st
    return None


# --- every `touched` guard: its own script text, plus the checkout above it
guard_ids = []
for jid, job in jobs.items():
    steps = job.get("steps") or []
    for i, st in enumerate(steps):
        if not (isinstance(st, dict) and st.get("id") == "touched"):
            continue
        guard_ids.append(jid)
        co = prev_checkout(steps, i)
        depth = "unset"
        if co is not None and isinstance(co.get("with"), dict):
            depth = str(co["with"].get("fetch-depth", "unset"))
        add("depth:" + jid, depth)
        add("order:" + jid, "ok" if co is not None else "no-checkout")
        run = st.get("run", "")
        # `${{ … }}` inside the run body means the step cannot be executed verbatim
        # by this test; the inputs have to come from `env:` like every other step
        # here, which is also what makes the guard reviewable at all.
        add("interp:" + jid, "has" if "${{" in run else "none")
        with open(os.path.join(out, "steps", jid + ".sh"), "w") as fh:
            fh.write(run)

add("guards", " ".join(sorted(guard_ids)))

# --- the reporter job's wiring
sj = jobs.get("release-summary")
add("summary_exists", "yes" if sj else "no")
if sj:
    add("summary_if", sj.get("if", ""))
    add("summary_needs", " ".join(sorted(sj.get("needs") or [])))
    add("summary_env", "set" if "environment" in sj else "unset")
    report, cmd = "", ""
    for st in sj.get("steps") or []:
        if not isinstance(st, dict):
            continue
        env = st.get("env") or {}
        if isinstance(env, dict) and "REPORT" in env:
            report = str(env["REPORT"])
        if "release-summary.sh" in str(st.get("run", "")):
            cmd = str(st.get("run", ""))
    keys = [ln.split()[0] for ln in report.splitlines()
            if ln.strip() and not ln.strip().startswith("#")]
    add("summary_keys", " ".join(sorted(keys)))
    refs = sorted(set(re.findall(r"needs\.([A-Za-z0-9_-]+)\.", report + " " + cmd)))
    bad = [r for r in refs if r not in jobs]
    add("summary_refbad", ",".join(bad) if bad else "none")
    add("summary_stdin", "yes" if ("REPORT" in cmd and "release-summary.sh" in cmd) else "no")

# --- job names, so the reporter's human-readable labels can be pinned to them
for jid, job in jobs.items():
    add("jobname:" + jid, job.get("name", ""))

with open(os.path.join(out, "wiring.tsv"), "w") as fh:
    for r in rows:
        fh.write("\t".join(r) + "\n")
PY
if [ ! -f "$work/wiring.tsv" ]; then
  echo "FAIL  could not parse $wf (python yaml produced no wiring.tsv)"
  exit 1
fi

# ─────────────────────────────────────────────────────────────────────────────
# A. the TOUCHED guard
# ─────────────────────────────────────────────────────────────────────────────
echo "=== A. the touched guard resolves <sha>~1, and fires when it should"

check "exactly three smoke jobs carry a touched guard" \
  "smoke-development smoke-production smoke-staging" "$(w2 guards)"

for j in smoke-development smoke-staging smoke-production; do
  check "$j: its guard's checkout sets fetch-depth: 2" "2" "$(w2 depth:$j)"
  check "$j: the checkout is before the guard, not after it" "ok" "$(w2 order:$j)"
  check "$j: the guard takes SHA/SERVICE from env, so it is runnable verbatim" \
    "none" "$(w2 interp:$j)"
done

# Build a repo whose second commit touches backend only. `file://` forces the git
# transport: a plain local path clone hardlinks the object store and --depth is
# silently ignored, which would make the depth-1 control "pass" for the wrong reason.
export GIT_AUTHOR_NAME=guard GIT_AUTHOR_EMAIL=guard@invalid GIT_COMMITTER_NAME=guard GIT_COMMITTER_EMAIL=guard@invalid
mkdir -p "$work/r/backend" "$work/r/frontend-admin"
(
  cd "$work/r" || exit 99
  git init -q . || exit 98
  printf 'a\n' > backend/a
  printf 'a\n' > frontend-admin/a
  git add -A && git commit -qm 'first: both services' || exit 98
  printf 'b\n' > backend/b
  git add -A && git commit -qm 'second: backend only' || exit 98
)
BRANCH=$(git -C "$work/r" symbolic-ref --short HEAD)
SHA=$(git -C "$work/r" rev-parse HEAD)
git clone -q --depth=1 --single-branch "file://$work/r" "$work/c1" || echo "clone depth1 failed"
git clone -q --depth=2 --single-branch "file://$work/r" "$work/c2" || echo "clone depth2 failed"

# And a one-commit repo for the root-commit path, which must not abort under set -e.
mkdir -p "$work/r0/backend"
(
  cd "$work/r0" || exit 99
  git init -q . || exit 98
  printf 'a\n' > backend/a
  git add -A && git commit -qm 'only commit' || exit 98
)
SHA0=$(git -C "$work/r0" rev-parse HEAD)
git clone -q --depth=2 --single-branch "file://$work/r0" "$work/c0" || echo "clone root failed"

run_guard() { # <job> <service> <clone-dir> <sha> -> "<touched> <rc>"
  local jid="$1" svc="$2" dir="$3" sha="$4" rc=0
  : > "$work/gho"
  ( cd "$dir" && GITHUB_OUTPUT="$work/gho" SERVICE="$svc" SHA="$sha" \
      bash "$work/steps/$jid.sh" >"$work/guard.out" 2>&1 ) || rc=$?
  printf '%s %s' "$(sed -n 's/^touched=//p' "$work/gho" | head -1)" "$rc"
}

# These three are the whole point. depth 2 + untouched dir is the only case the
# guard was written for, and it has never happened in production.
check "at depth 2 an untouched dir reads touched=false (the guard actually fires)" \
  "false 0" "$(run_guard smoke-development frontend-admin "$work/c2" "$SHA")"
check "at depth 2 a touched dir still reads touched=true" \
  "true 0" "$(run_guard smoke-development backend "$work/c2" "$SHA")"
# The control: this is the bug. Same script, same service, one commit shallower —
# and the answer flips to "true", which is what made every `SAME chunks` warning in
# every release log since this step was written a false alarm.
check "at depth 1 the same untouched dir reads touched=true (fetch-depth: 2 is load-bearing)" \
  "true 0" "$(run_guard smoke-development frontend-admin "$work/c1" "$SHA")"
check "a root commit does not abort the guard under set -e" \
  "true 0" "$(run_guard smoke-staging backend "$work/c0" "$SHA0")"
# The three guards are copies of one step, and a fix that lands on only one of them
# is the bug class that caused this in the first place. Their prose legitimately
# differs — only the development step carries the explanation — so compare the CODE.
norm() { sed -e 's/#.*//' -e '/^[[:space:]]*$/d' "$work/steps/$1"; }
check "development and staging guards agree" "same" \
  "$([ "$(norm smoke-development.sh)" = "$(norm smoke-staging.sh)" ] && echo same || echo differs)"
check "staging and production guards agree" "same" \
  "$([ "$(norm smoke-staging.sh)" = "$(norm smoke-production.sh)" ] && echo same || echo differs)"

# ─────────────────────────────────────────────────────────────────────────────
# B. the reporter
# ─────────────────────────────────────────────────────────────────────────────
echo
echo "=== B. release-summary.sh turns leg results into one honest sentence"

# mk_report <verdict> <sha> <8 results in $STAGES order>
mk_report() {
  local verdict="$1" sha="$2"; shift 2
  printf 'verdict %s\nsha %s\n' "$verdict" "$sha"
  local k
  for k in $STAGES; do
    printf '%s %s\n' "$k" "$1"
    shift
  done
}

OUT=""
RC=0
SUMMARY=""
ANN=""
LEVEL=""
run_reporter() { # <report-text> ; optional $1 already built by mk_report/fixture
  local text="$1"
  : > "$work/summary.md"
  OUT="$(printf '%s\n' "$text" | ( cd "$ROOT" && GITHUB_STEP_SUMMARY="$work/summary.md" \
        bash "$reporter" 2>&1 ) )"
  RC=$?
  SUMMARY="$(cat "$work/summary.md" 2>/dev/null)"
  ANN="$(printf '%s\n' "$OUT" | grep -E '^::(notice|warning|error) title=Release outcome::' | head -1)"
  # BSD sed's BRE has no alternation, so `s/^::\(notice\|warning\|error\) .*/\1/`
  # silently returns nothing here and did exactly that on the first run of this
  # suite. Two plain expansions, portable to the runner's GNU sed as well.
  LEVEL="${ANN#::}"
  LEVEL="${LEVEL%% *}"
}

# agg <fixture> -> the eight leg results, matrix legs folded the way GitHub folds a
# job's result: any failed leg makes the job failed. Test-only code; in the real job
# GitHub computes this and hands it in as needs.<job>.result.
agg() {
  python3 - "$1" <<'PY'
import json, sys

MAP = [
    ("deploy Development", "deploy-development"),
    ("smoke Development", "smoke-development"),
    ("migrate staging database", "migrate-staging"),
    ("deploy Staging", "deploy-staging"),
    ("smoke Staging", "smoke-staging"),
    ("migrate production database", "migrate-production"),
    ("deploy Production", "deploy-production"),
    ("smoke Production", "smoke-production"),
]
RANK = {"success": 0, "skipped": 1, "cancelled": 2, "failure": 3}

doc = json.load(open(sys.argv[1]))
worst = {}
for job in doc["jobs"]:
    for prefix, key in MAP:
        if not job["name"].startswith(prefix):
            continue
        concl = job["conclusion"] or "unknown"
        if key not in worst or RANK.get(concl, 9) > RANK.get(worst[key], 9):
            worst[key] = concl
missing = [key for _, key in MAP if key not in worst]
if missing:
    print("AGG_ERR " + ",".join(missing))
else:
    for _, key in MAP:
        print("%s %s" % (key, worst[key]))
PY
}

fx() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$2" "$1"; }

# fixture_report <path> -> verdict/sha straight from the recorded run, then the legs
fixture_report() {
  local f="$1"
  printf 'verdict %s\nsha %s\n' "$(fx verdict "$f")" "$(fx head_sha "$f")"
  agg "$f"
}

check "the reporter script exists in the repo" "yes" \
  "$([ -f "$ROOT/$reporter" ] && echo yes || echo no)"

# --- B1: the all-green train, which is the only case where "success" is honest
run_reporter "$(mk_report proceed 0123456789abcdef0123456789abcdef01234567 \
  success success success success success success success success)"
check "all green: exit 0" "0" "$RC"
check "all green: one notice annotation, not a warning" "notice" "$LEVEL"
has "all green: every environment reads shipped" \
  "development=shipped staging=shipped production=shipped" "$ANN"
has "all green: the table names production as shipped" "| production | shipped |" "$SUMMARY"
has "all green: the reason lists all three legs" "all 3 legs green" "$SUMMARY"
hasnt "all green: nothing is called not-attempted" "not-attempted" "$SUMMARY"
has "all green: the short sha is the one that was released" "012345678" "$ANN"

# --- B2: run 45171028615, recorded. Development shipped; staging refused the
# upload; production was never attempted.
F="$ROOT/scripts/ci/fixtures/release-jobs-45171028615.json"
check "fixture 45171028615: all eight legs are still recognised by name" "yes" \
  "$(printf '%s' "$(agg "$F")" | grep -q AGG_ERR && echo no || echo yes)"
run_reporter "$(fixture_report "$F")"
check "f2 train: exit 0 — the reporter is a witness, not a second gate" "0" "$RC"
check "f2 train: warns, because verdict=proceed and production got nothing" "warning" "$LEVEL"
has "f2 train: development shipped, staging and production did not" \
  "development=shipped staging=not-shipped production=not-attempted" "$ANN"
has "f2 train: names the stage that broke" "deploy Staging = failure" "$SUMMARY"
has "f2 train: production reads not-attempted, not a bare failure" \
  "| production | not-attempted |" "$SUMMARY"
has "f2 train: says WHY production sat out, by naming the upstream leg" \
  "not attempted — deploy Staging = failure" "$SUMMARY"
hasnt "f2 train: never claims production shipped" "production | shipped" "$SUMMARY"

# --- B2b: train 50666034675 (2026-12-20), the leg results recorded above. Development
# deployed fine and its smoke went red; the reporter called that `not-shipped`, which is
# the word an operator rolls back on. The build WAS live on development.
run_reporter "$(mk_report proceed e85b3b258a9f8c51e9fe7da69f7defecd836b2bb \
  success failure failure skipped skipped skipped skipped skipped)"
check "50666034675: exit 0 — a red probe is still a report, not a gate" "0" "$RC"
check "50666034675: still warns, because verdict=proceed and production got nothing" "warning" "$LEVEL"
has "50666034675: development reads deployed-unverified, not not-shipped" \
  "development=deployed-unverified staging=not-shipped production=not-attempted" "$ANN"
has "50666034675: the why states the build IS live before it names the red leg" \
  "deploy Development succeeded — the build IS live" "$SUMMARY"
hasnt "50666034675: never tells the reader development received nothing" \
  "development=not-shipped" "$ANN"

# Control for that case: when the DEPLOY itself is red there is nothing live, and the
# new word must not leak into it. Without this, an unconditional deployed-unverified
# would satisfy B2b and the rollback signal would be lost in the other direction.
run_reporter "$(mk_report proceed e85b3b258a9f8c51e9fe7da69f7defecd836b2bb \
  failure failure failure skipped skipped skipped skipped skipped)"
has "red deploy: development stays not-shipped — a failed deploy is not a live build" \
  "development=not-shipped" "$ANN"
has "red deploy: names the deploy leg, not a probe" "deploy Development = failure" "$SUMMARY"

# --- B3: run 45096552628, recorded. A GREEN run that deployed nothing.
G="$ROOT/scripts/ci/fixtures/release-jobs-45096552628.json"
check "fixture 45096552628: all eight legs are recognised" "yes" \
  "$(printf '%s' "$(agg "$G")" | grep -q AGG_ERR && echo no || echo yes)"
check "fixture 45096552628: the recorded run really is green" "success" "$(fx run_conclusion "$G")"
run_reporter "$(fixture_report "$G")"
check "superseded train: exit 0 — a superseded release is normal, not a red" "0" "$RC"
check "superseded train: notice, never a warning" "notice" "$LEVEL"
has "superseded train: nothing shipped anywhere" \
  "development=not-attempted staging=not-attempted production=not-attempted" "$ANN"
has "superseded train: the gate verdict is the reason given" "gate verdict=superseded" "$SUMMARY"
has "superseded train: the sentence refuses to read as a release" \
  "Nothing was deployed" "$SUMMARY"

# --- B4: the emergency brake. vars.RAILWAY_DEPLOY_ENABLED off means the gate job is
# skipped, so its outputs are empty strings, not a verdict word.
run_reporter "$(mk_report '' 9999999999999999999999999999999999999999 \
  skipped skipped skipped skipped skipped skipped skipped skipped)"
check "brake off: exit 0" "0" "$RC"
has "brake off: says which variable did it" "RAILWAY_DEPLOY_ENABLED" "$SUMMARY"
has "brake off: still reports all three environments" \
  "development=not-attempted staging=not-attempted production=not-attempted" "$ANN"

# --- B5: cancelled mid-flight. A leg that RAN and did not finish is not "skipped",
# and must not read as if the train simply never started.
run_reporter "$(mk_report proceed 8888888888888888888888888888888888888888 \
  cancelled skipped skipped skipped skipped skipped skipped skipped)"
check "cancelled: exit 0 — a cancelled run is reported, not re-litigated" "0" "$RC"
has "cancelled: development reads not-shipped because its deploy actually ran" \
  "development=not-shipped staging=not-attempted production=not-attempted" "$ANN"
has "cancelled: names the cancelled leg" "deploy Development = cancelled" "$SUMMARY"

# --- B6/B7/B8: a reporter that cannot see a leg must say so and fail. An empty or
# misspelled `needs.<job>.result` interpolation resolves to nothing on a runner, and a
# summary that quietly prints "not-attempted" for a leg it never read would be a third
# kind of lie.
run_reporter "$(mk_report proceed 7777777777777777777777777777777777777777 \
  success success success success success success success success | grep -v '^smoke-production ')"
check "missing leg: refuses to report" "1" "$RC"
has "missing leg: names the leg it could not read" "smoke-production" "$OUT"
has "missing leg: says so as an error annotation" "::error::" "$OUT"

run_reporter "$(printf 'verdict proceed\nsha 6666666666666666666666666666666666666666\n%s\n' \
  "deploy-development success
smoke-development success
migrate-staging success
deploy-staging success
smoke-staging success
migrate-production success
deploy-production success
smoke-production ")"
check "empty leg value: refuses to report" "1" "$RC"

run_reporter "$(mk_report proceed 5555555555555555555555555555555555555555 \
  success success success success success success success banana)"
check "a value that is not a GitHub result: refuses to report" "1" "$RC"
check "an unusable input produces no table" "" "$SUMMARY"

# --- B9: the same script is useful by hand, so the markdown has to go to stdout when
# there is no step-summary file to append to.
STDOUT_ONLY="$(printf '%s\n' "$(mk_report proceed 4444444444444444444444444444444444444444 \
  success success success success success success success success)" | \
  ( cd "$ROOT" && unset GITHUB_STEP_SUMMARY; bash "$reporter" 2>&1 ) )"
has "no step-summary file: the table is printed instead" "| production | shipped |" "$STDOUT_ONLY"

# ─────────────────────────────────────────────────────────────────────────────
# C. the wiring in release.yml and ci.yml
# ─────────────────────────────────────────────────────────────────────────────
echo
echo "=== C. release.yml actually runs it, on every outcome"

check "release.yml declares a release-summary job" "yes" "$(w2 summary_exists)"
check "it runs even when its ancestors are red or skipped" "always()" "$(w2 summary_if)"
check "it needs the gate and every deploy/migrate/smoke job" \
  "deploy-development deploy-production deploy-staging gates migrate-production migrate-staging smoke-development smoke-production smoke-staging" \
  "$(w2 summary_needs)"
# An `environment:` key here would make the summary wait for a human approval — the
# one thing this workflow spent three revisions removing, and a report you have to
# approve before you can read is not a report.
check "it sets no environment, so no approval can delay it" "unset" "$(w2 summary_env)"
check "its REPORT block carries exactly the keys the script requires" \
  "$(printf '%s\n' $REQUIRED | sort | tr '\n' ' ' | sed 's/ *$//')" \
  "$(printf '%s\n' $(w2 summary_keys) | sort | tr '\n' ' ' | sed 's/ *$//')"
check "every needs.<id> it interpolates is a real job in this file" "none" "$(w2 summary_refbad)"
check "it pipes the report into the script on stdin" "yes" "$(w2 summary_stdin)"

# The stage labels the reporter prints have to be the job names operators see, or the
# summary points at a leg that does not exist on the page.
label_of() {
  case "$1" in
    deploy-development) echo "deploy Development" ;;
    smoke-development) echo "smoke Development" ;;
    migrate-staging) echo "migrate staging database" ;;
    deploy-staging) echo "deploy Staging" ;;
    smoke-staging) echo "smoke Staging" ;;
    migrate-production) echo "migrate production database" ;;
    deploy-production) echo "deploy Production" ;;
    smoke-production) echo "smoke Production" ;;
  esac
}
for k in $STAGES; do
  nm="$(w2 jobname:$k)"
  lbl="$(label_of "$k")"
  check "$k: '$lbl' is the job name on the run page" "yes" \
    "$(printf '%s' "$nm" | grep -qF -- "$lbl" && echo yes || echo no)"
done

check "ci.yml runs this test" "yes" \
  "$(grep -qF 'scripts/ci/test-release-summary.sh' "$ciwf" && echo yes || echo no)"
check "release-summary.sh is executable" "yes" \
  "$([ -x "$ROOT/$reporter" ] && echo yes || echo no)"

echo
if [ "$failures" -gt 0 ]; then
  echo "FAIL: $failures/$checks checks failed"
  exit 1
fi
echo "ok: $checks checks — the release train can no longer report a deployment it did not make,"
echo "    and the touched guard resolves its parent commit."
