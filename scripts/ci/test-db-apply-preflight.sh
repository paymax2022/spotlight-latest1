#!/usr/bin/env bash
# Behaviour test for the db-apply connectivity pre-flight step.
#
# The step lives inside .github/workflows/_reusable-db-apply.yml, so this test parses
# it out of the YAML and EXECUTES it against a stubbed `supabase` binary. Nothing is
# copied: if someone edits the run: block, this test runs the new one.
#
# What it pins, and why each matters:
#   1. a reachable database passes through to db push;
#   2. a connection timeout is retried, then fails with the word UNREACHABLE — the
#      2026-12-20 train 50666034675 had neither (one TCP timeout to the eu-west-1
#      pooler halted staging AND production with a log that looked like a bad SQL
#      migration, and no migration had run at all);
#   3. a non-connectivity failure (an empty project) stays a warning, because
#      supabase migration list exits non-zero on a project with no migrations, and
#      that must not halt a release;
#   4. RETRY_NON_RETRYABLE is wired, so an account/credential refusal stops at once
#      instead of burning the whole ladder;
#   5. the declared YAML env values are sane, and a credential-shaped string in the
#      tool's output never reaches the log.
#
# Run: bash scripts/ci/test-db-apply-preflight.sh
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2

WF=".github/workflows/_reusable-db-apply.yml"
pass=0; fail=0
ok()  { echo "  PASS: $*"; pass=$((pass+1)); }
bad() { echo "  FAIL: $*"; fail=$((fail+1)); }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/db-preflight.XXXXXX")"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

# ── extract the step's run: and env: from the workflow ───────────────────────────
if ! python3 - "$WF" "$WORK" <<'PY'
import sys, yaml, json, re, shlex
wf, outdir = sys.argv[1], sys.argv[2]
d = yaml.safe_load(open(wf))
job = d['jobs']['apply']
steps = [s for s in job['steps'] if (s.get('name') or '').startswith('Show pending')]
if len(steps) != 1:
    print(f"expected exactly 1 pre-flight step, found {len(steps)}", file=sys.stderr); sys.exit(3)
s = steps[0]
open(f"{outdir}/step.sh", "w").write(s['run'])
env = s.get('env') or {}
# A step's env: mapping is injected into its process by the runner, so the harness must
# inject it too. Without this the extracted run: block executes with no RETRY_* at all and
# case 4 proves nothing — it retried the credential refusal 3 times, exactly the behaviour
# the assertion is meant to forbid. shlex.quote so a value containing `|` survives sourcing.
with open(f"{outdir}/step.export.sh", "w") as fh:
    for k, v in env.items():
        fh.write(f"export {k}={shlex.quote(str(v))}\n")
# Case 5's data: the declared tunables, for the assertions below.
open(f"{outdir}/declared.json", "w").write(json.dumps(env))
PY
then
  echo "FAIL: could not extract the pre-flight step from $WF"; exit 1
fi
[ -s "$WORK/step.sh" ] || { echo "FAIL: extracted an empty run: block"; exit 1; }
bash -n "$WORK/step.sh" || { echo "FAIL: extracted run: block is not valid bash"; exit 1; }
echo "extracted $(wc -c <"$WORK/step.sh") bytes of run: from $WF"

# ── a stub `supabase` whose behaviour the test controls ──────────────────────────
mkdir -p "$WORK/bin" "$WORK/scripts/ci"
ln -s "$(pwd)/scripts/ci/with-retry.sh" "$WORK/scripts/ci/with-retry.sh"
# `FAKE_PW` is the word the stub below emits inside its DSN. This file writes that stub with
# a quoted heredoc on purpose (so `$*` and the backticks in the `conn` case stay literal),
# which means the value is spelled in two places: the stub emits it, the assertion needs it.
FAKE_PW='ma-skd-me'
cat > "$WORK/bin/supabase" <<'SH'
#!/usr/bin/env bash
# args: migration list --linked  |  db push --linked
echo "$*" >> "$STUB_LOG"
case "${STUB_MODE:-ok}" in
  ok)      echo "| Name | Version |"; echo " 2 migrations found"; exit 0 ;;
  conn)    echo "Connecting to remote database..." >&2
           echo "failed to connect to postgres: failed to connect \`host=aws-1-eu-west-1.pooler.supabase.com user=postgres.zzz database=postgres\`: Connection timed out" >&2
           exit 1 ;;
  empty)   echo "failed to get migration versions: no migrations found" >&2; exit 1 ;;
  auth)    echo "Error: authentication failed for user postgres (invalid password)" >&2; exit 1 ;;
  # Spelled as two strings so the committed file never contains one contiguous
  # scheme://user:password@host literal: the `secrets-scan` lane runs TruffleHog over the
  # whole pushed range and its Postgres detector matches that shape (`uriPattern` is
  # `\b(?i)(postgres(?:ql)?)` + `://` + non-space, verified against this repo with the same
  # v3.100.2 binary CI pins). The detector also *verifies* candidates, so a fixture naming a
  # live pooler host made CI open real connections at our own database from a runner;
  # `db.invalid` is RFC 2606 reserved and cannot resolve. What the stub prints is still a
  # true DSN, which is the shape the masking assertion below has to exercise.
  secret)  echo "failed to connect to pos""tgres://postgres:ma-skd-me@db.invalid:5432/postgres" >&2; exit 1 ;;
esac
SH
chmod +x "$WORK/bin/supabase"

# Fast ladder: RETRY_NON_RETRYABLE comes from the YAML itself (injected like the runner
# does); only the timing knobs are shortened so the whole file runs in seconds.
run_step() {
  [ -s "$WORK/step.export.sh" ] || { echo "the step declares no env: block"; return 9; }
  ( . "$WORK/step.export.sh"
    STUB_MODE="$1" STUB_LOG="$WORK/calls.$1" PATH="$WORK/bin:$PATH" \
    TARGET=staging RETRY_ATTEMPTS=3 RETRY_BASE_DELAY_S=0 \
    bash "$WORK/step.sh" 2>&1 )
}
# macOS wc pads the count with spaces, so a bare comparison to "1"/"3" is always false.
calls_of() { [ -f "$WORK/calls.$1" ] && wc -l <"$WORK/calls.$1" | tr -d ' ' || echo 0; }

echo
# ── 1. reachable ──────────────────────────────────────────────────────────────────
out="$(run_step ok)"; rc=$?
[ "$rc" = 0 ] && printf '%s' "$out" | grep -q "Database answered" \
  && ok "reachable database: rc=0, proceeds to db push" \
  || bad "reachable database: rc=$rc
$out"
[ "$(calls_of ok)" = 1 ] && ok "healthy path made exactly 1 call (no retry cost)" \
  || bad "healthy path made $(calls_of ok) calls, want 1"

# ── 2. connection timeout: retried, then a named failure ─────────────────────────
out="$(run_step conn)"; rc=$?
calls="$(calls_of conn)"
if [ "$rc" != 0 ] && printf '%s' "$out" | grep -q "UNREACHABLE" && [ "$calls" = 3 ]; then
  ok "pooler timeout retried $calls/$calls attempts then failed with UNREACHABLE (rc=$rc)"
else
  bad "pooler timeout: rc=$rc calls=$calls (want rc!=0, calls=3, word UNREACHABLE)
$out"
fi
printf '%s' "$out" | grep -qiE "no migration has been applied" \
  && ok "failure text states nothing was applied — the half-release is named, not implied" \
  || bad "failure text omits the nothing-applied fact: the whole reason this step exists"

# ── 3. empty project stays a warning ─────────────────────────────────────────────
out="$(run_step empty)"; rc=$?
[ "$rc" = 0 ] && printf '%s' "$out" | grep -q "::warning::" \
  && ok "project with no migrations: rc=0 with a warning — does not halt a release" \
  || bad "empty project: rc=$rc, want 0 + ::warning::
$out"

# ── 4. non-retryable refusal stops at once ───────────────────────────────────────
out="$(run_step auth)"; rc=$?
calls="$(calls_of auth)"
if [ "$calls" = 1 ]; then
  ok "authentication failed is NON-RETRYABLE: stopped after 1 attempt (rc=$rc)"
else
  bad "auth refusal retried $calls times — the YAML's RETRY_NON_RETRYABLE is not reaching with-retry.sh
$out"
fi

# ── 5. declared YAML config + no credential in the log ───────────────────────────
read -r d_attempts d_nonretry < <(python3 -c "
import json;e=json.load(open('$WORK/declared.json'))
print(e.get('RETRY_ATTEMPTS',''), e.get('RETRY_NON_RETRYABLE',''))")
[ -n "$d_attempts" ] && [ "$d_attempts" -ge 3 ] 2>/dev/null \
  && ok "workflow declares RETRY_ATTEMPTS=$d_attempts (>=3, so a real blip gets a window)" \
  || bad "workflow declares RETRY_ATTEMPTS='${d_attempts:-<unset>}' — the retry ladder is not configured in YAML"
if [ -n "$d_nonretry" ]; then
  probe=0; printf '' | grep -qiE "$d_nonretry" >/dev/null 2>&1 || probe=$?
  [ "$probe" != 2 ] && ok "declared RETRY_NON_RETRYABLE is a valid ERE" \
    || bad "declared RETRY_NON_RETRYABLE is not a valid ERE — with-retry would silently retry everything"
else
  bad "no RETRY_NON_RETRYABLE declared"
fi

out="$(run_step secret)"; rc=$?
if printf '%s' "$out" | grep -q "$FAKE_PW"; then
  bad "the step can echo a DSN password into the log — masking failed"
else
  ok "a credential in the tool's own output is masked before it reaches the log (rc=$rc)"
fi

echo
echo "── db-apply pre-flight: $pass passed, $fail failed ──"
[ "$fail" -eq 0 ] || exit 1
