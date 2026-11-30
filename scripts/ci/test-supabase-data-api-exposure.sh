#!/usr/bin/env bash
# test-supabase-data-api-exposure.sh — prove the exposure guard measures without ever
# writing, and that it refuses loudly on the posture that killed the live integration lane.
#
# WHY THIS EXISTS
# scripts/ci/supabase-data-api-exposure.sh replaced scripts/ci/supabase-privilege-parity.sh
# after runner run 46322455942 (trip six) disproved the parity script's diagnosis. The parity
# script repaired grants with `grant … to anon, authenticated, service_role` and counted
# residue with a NAME match (`array_to_string(acl,' ') not like '%service_role=%'`), which is
# how it printed a clean census while 1,378 of 1,410 tables were missing every Data API
# privilege: the post-cutover ACL keeps the literal string `service_role=` on the strength of
# TRUNCATE/REFERENCES/TRIGGER alone. This suite therefore pins three things: the measurement
# is privilege-bit based, the step writes nothing at all, and a not-exposed stack exits non
# zero with the remedy named instead of exiting 0 because nothing was checked.
#
# WHAT IS NOT TESTED HERE, AND WHERE IT IS TESTED INSTEAD
# The SQL needs a Postgres. It ran against the throwaway replica project `repro158` in
# /tmp/sb-repro (Supabase CLI 2.114.0, image public.ecr.aws/supabase/postgres:17.6.1.158)
# and produced the numbers quoted in the header of the guard script and in
# docs/superpowers/plans/2026-11-29-frontend-integration-ci.md; the OFF posture was then
# reproduced on the same container with `alter default privileges … revoke`, and the
# privileges restored. A stub cannot reproduce a privilege bitmap, so this suite stubs psql,
# feeds it canned result sets, and judges the guard's decisions — which is where the danger
# lives. A fake green is the thing this lane exists to refuse.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
SCRIPT="${SCRIPT:-$REPO/scripts/ci/supabase-data-api-exposure.sh}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/supabase-data-api-exposure.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   %s\n' "$1"; }
ko() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }

[ -f "$SCRIPT" ] || { echo "no script at $SCRIPT"; exit 1; }

mkdir -p "$WORK/bin" "$WORK/empty" "$WORK/fx"
cat > "$WORK/bin/psql" <<'EOS'
#!/usr/bin/env bash
# Stub psql. Records the arguments and the heredoc it is handed, answers stdout with the
# file named by $STUB_OUT, and returns $STUB_RC. It never touches a database.
log="${STUB_LOG:?STUB_LOG must be set}"
printf 'ARGS: %s\n' "$*" >> "$log"
if [ ! -t 0 ]; then cat >> "$log"; fi
if [ -n "${STUB_OUT:-}" ] && [ -f "${STUB_OUT:-}" ]; then cat "$STUB_OUT"; fi
exit "${STUB_RC:-0}"
EOS
chmod +x "$WORK/bin/psql"

# --- fixtures: the two postures, as the replica actually printed them ----------------------
cat > "$WORK/fx/exposed.txt" <<'EOS'
connected as postgres database postgres
server: postgres 17.6
owner: relations owned by postgres = 1410
defaults: role=postgres namespace=public type=r acl={postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,authenticated=arwdDxtm/postgres,service_role=arwdDxtm/postgres}
defaults: role=postgres namespace=public type=S acl={postgres=rwU/postgres,anon=rwU/postgres,authenticated=rwU/postgres,service_role=rwU/postgres}
defaults: role=postgres namespace=public type=f acl={postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
defaults: tables expose 12 of 12 Data API privileges
tables: total=1410 missing-service-insert=0 missing-service-select=0 missing-anon-select=284
sequences: total=13 missing-service-usage=0
functions: total=1157 missing-service-exec=1
probe: registrations service_role-select=true service_role-insert=true anon-select=true
probe: contest_photo_assets service_role-select=true service_role-insert=true anon-select=true
verdict: exposed (defaults=12 of 12, tables-missing-service-insert=0)
EOS

cat > "$WORK/fx/revoked.txt" <<'EOS'
connected as postgres database postgres
server: postgres 17.6
owner: relations owned by postgres = 1410
defaults: role=postgres namespace=public type=r acl={postgres=arwdDxtm/postgres,anon=Dxtm/postgres,authenticated=Dxtm/postgres,service_role=Dxtm/postgres}
defaults: role=postgres namespace=public type=S acl={postgres=rwU/postgres,anon=U/postgres,authenticated=U/postgres,service_role=U/postgres}
defaults: role=postgres namespace=public type=f acl={postgres=X/postgres}
defaults: tables expose 0 of 12 Data API privileges
tables: total=1410 missing-service-insert=1378 missing-service-select=1378 missing-anon-select=1378
sequences: total=13 missing-service-usage=13
functions: total=1157 missing-service-exec=1156
probe: registrations service_role-select=false service_role-insert=false anon-select=false
verdict: not exposed (defaults=0 of 12, tables-missing-service-insert=1378)
EOS

# A stack that reports a healthy default but a real privilege gap on the tables: the verdict
# line is what gates, so this must exit 1 rather than trust the defaults line.
cat > "$WORK/fx/mixed.txt" <<'EOS'
defaults: tables expose 12 of 12 Data API privileges
tables: total=1410 missing-service-insert=7 missing-service-select=7 missing-anon-select=284
verdict: not exposed (defaults=12 of 12, tables-missing-service-insert=7)
EOS

printf 'connected as postgres database postgres\n' > "$WORK/fx/quiet.txt"
: > "$WORK/fx/empty.txt"
cat > "$WORK/fx/unparseable.txt" <<'EOS'
defaults: tables expose many of 12 Data API privileges
verdict: exposed (defaults=twelve of 12, tables-missing-service-insert=0)
EOS

# A verdict WORD that its own numbers refute. The numbers decide and the word must agree, so this
# exits 2 as unmeasurable rather than trusting either half: trusting the word would repeat the
# name-match census that reported `no_service_role=0` on 1,378 unreachable tables.
cat > "$WORK/fx/lying.txt" <<'EOS'
defaults: tables expose 9 of 12 Data API privileges
tables: total=1410 missing-service-insert=1378 missing-service-select=1378 missing-anon-select=284
verdict: exposed (defaults=9 of 12, tables-missing-service-insert=1378)
EOS

# --- runner -------------------------------------------------------------------------------
# run <label> <want_rc> <want_out_substr> <want_err_substr> [NAME=value ...]
# A NAME=value token is environment for the child, anything else is an argument to the script.
# They cannot all be expanded before the program name: `env` reads the first non-assignment as
# the command to run, so a bare `--help` there made the child never start.
run() {
  local label="$1" want_rc="$2" want_out="$3" want_err="$4"; shift 4
  local -a envs=() args=()
  for t in "$@"; do
    case "$t" in
      *=*) envs+=("$t") ;;
      *) args+=("$t") ;;
    esac
  done
  : > "$WORK/calls.log"
  local out err rc
  out="$(env SUPABASE_DB_URL="postgresql://stub:stub@127.0.0.1:1/stub" STUB_LOG="$WORK/calls.log" \
    PATH="$WORK/bin:/usr/bin:/bin" ${envs[@]+"${envs[@]}"} /bin/bash "$SCRIPT" ${args[@]+"${args[@]}"} 2>"$WORK/stderr.txt")"
  rc=$?
  err="$(cat "$WORK/stderr.txt")"
  local bad=0
  if [ "$rc" != "$want_rc" ]; then ko "$label: rc=$rc, want $want_rc (stderr: $(printf '%s' "$err" | head -1))"; return; fi
  if [ -n "$want_out" ] && ! printf '%s' "$out" | grep -qF -- "$want_out"; then
    ko "$label: stdout lacks '$want_out'"; return
  fi
  if [ -n "$want_err" ] && ! printf '%s' "$err" | grep -qF -- "$want_err"; then
    ko "$label: stderr lacks '$want_err'"; return
  fi
  if printf '%s%s' "$out" "$err" | grep -q 'postgresql://'; then
    ko "$label: printed the database URL"; return
  fi
  [ "$bad" -eq 0 ] && ok "$label"
}

# --- 1-4: the argument and environment refusals -------------------------------------------
run "no psql on PATH refuses by naming it" 1 "" "psql is not on PATH" PATH="$WORK/empty" STUB_OUT="$WORK/fx/exposed.txt"

out="$(env PATH="$WORK/bin:/usr/bin:/bin" STUB_LOG="$WORK/calls.log" STUB_OUT="$WORK/fx/exposed.txt" bash "$SCRIPT" --help 2>&1)"; rc=$?
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -qF -- 'SUPABASE_DB_URL'; then
  ok "--help exits 0 and names the variable it reads"
else
  ko "--help: rc=$rc out=$(printf '%s' "$out" | head -2 | tr '\n' ' ')"
fi

out="$(env PATH="$WORK/bin:/usr/bin:/bin" STUB_LOG="$WORK/calls.log" bash "$SCRIPT" --repair 2>&1)"; rc=$?
if [ "$rc" = "64" ] && printf '%s' "$out" | grep -qF -- 'unknown argument: --repair'; then
  ok "an unknown flag exits 64 and names the flag it rejected"
else
  ko "unknown flag: rc=$rc out=$(printf '%s' "$out" | head -1)"
fi

: > "$WORK/calls.log"
out="$(env -u SUPABASE_DB_URL PATH="$WORK/bin:/usr/bin:/bin" STUB_LOG="$WORK/calls.log" bash "$SCRIPT" 2>&1)"; rc=$?
if [ "$rc" = "1" ] && printf '%s' "$out" | grep -qF -- 'SUPABASE_DB_URL is unset' && [ ! -s "$WORK/calls.log" ]; then
  ok "missing SUPABASE_DB_URL refuses before invoking psql"
else
  ko "missing URL: rc=$rc calls=$(wc -c < "$WORK/calls.log")"
fi

# --- 5-8: the two postures and the two unparsable shapes -----------------------------------
run "exposed stack exits 0 and echoes the verdict" 0 "verdict: exposed" "" STUB_OUT="$WORK/fx/exposed.txt"
run "not-exposed stack exits 1" 1 "verdict: not exposed" "SUPABASE_API_AUTO_EXPOSE_NEW_TABLES" STUB_OUT="$WORK/fx/revoked.txt"
run "the remedy also names the durable alternative" 1 "" "GRANT" STUB_OUT="$WORK/fx/revoked.txt"
run "a healthy defaults count with a real gap still exits 1" 1 "missing-service-insert=7" "" STUB_OUT="$WORK/fx/mixed.txt"
run "the numbers outrank a verdict word that its own numbers refute" 2 "" "contradicts itself" STUB_OUT="$WORK/fx/lying.txt"
run "no verdict line exits 2, not 0" 2 "" "did not print both numbers" STUB_OUT="$WORK/fx/quiet.txt"
run "an empty result set exits 2, not 0" 2 "" "did not print both numbers" STUB_OUT="$WORK/fx/empty.txt"
run "a non-numeric verdict exits 2, not 0" 2 "" "did not print both numbers" STUB_OUT="$WORK/fx/unparseable.txt"
run "a failing psql exits non zero and says the census failed" 1 "" "census query failed" STUB_OUT="$WORK/fx/exposed.txt" STUB_RC=3

# --- 9: the step must not write anything, anywhere -----------------------------------------
: > "$WORK/calls.log"
env PATH="$WORK/bin:/usr/bin:/bin" SUPABASE_DB_URL="postgresql://stub@127.0.0.1:1/s" \
  STUB_LOG="$WORK/calls.log" STUB_OUT="$WORK/fx/exposed.txt" bash "$SCRIPT" > /dev/null 2>&1
# Every statement keyword the guard's SQL could execute. This is checked against the heredoc
# the stub recorded (what psql was actually handed), not against the file, so comments about
# GRANT — which the header necessarily contains, because it explains the bug — cannot make the
# assertion vacuously true, and a real GRANT added to the SQL cannot hide in a comment.
writes="$(grep -iE '^[[:space:]]*(grant|revoke|alter|create|drop|insert|update|delete|truncate|set[[:space:]]+role|comment)[[:space:]]' "$WORK/calls.log")"
if [ -n "$writes" ]; then
  ko "the guard sent a write statement to psql: $(printf '%s' "$writes" | head -1)"
elif [ "$(wc -l < "$WORK/calls.log" | tr -d ' ')" -lt 30 ]; then
  ko "the stub recorded only $(wc -l < "$WORK/calls.log") lines of SQL — the no-write check proved nothing"
else
  ok "the guard sends read-only SQL ($(wc -l < "$WORK/calls.log") recorded lines, no statement keyword)"
fi

# --- 10: privilege bits, not grantee names --------------------------------------------------
if grep -q 'has_table_privilege(' "$WORK/calls.log" \
   && grep -q 'has_sequence_privilege(' "$WORK/calls.log" \
   && grep -q 'has_function_privilege(' "$WORK/calls.log"; then
  ok "the census asks Postgres which privileges a role actually holds"
else
  ko "the census does not use has_*_privilege — a name match printed 0 while 1,378 tables were unreachable"
fi
if grep -qF "not like '%service_role=%'" "$WORK/calls.log"; then
  ko "the guard still matches the grantee NAME instead of the privilege bits"
else
  ok "the guard does not reuse the name-match predicate that hid the gap"
fi

# --- 11: the defaults posture is read from pg_default_acl, per owner ------------------------
if grep -q 'pg_default_acl' "$WORK/calls.log" \
   && grep -q 'defaclobjtype' "$WORK/calls.log" \
   && grep -q 'aclexplode' "$WORK/calls.log"; then
  ok "the defaults posture comes from pg_default_acl exploded into privileges"
else
  ko "the guard does not read pg_default_acl through aclexplode — it cannot see the revoke-api-privileges.sql posture"
fi

# --- 12: greppable output ------------------------------------------------------------------
if grep -q 'ON_ERROR_STOP=1' "$WORK/calls.log" && grep -q -- '-t -A' "$WORK/calls.log"; then
  ok "the census runs as one ON_ERROR_STOP transaction-free read with -t -A output"
else
  ko "the census is not -t -A / ON_ERROR_STOP — the lines a later reader greps for would be inside psql's table border"
fi
if grep -qiE '^[[:space:]]*(begin|commit|rollback)[[:space:]]*;?$' "$WORK/calls.log"; then
  ko "the guard opens a transaction it does not need"
else
  ok "the guard issues a single read (no begin/commit)"
fi

# --- 13: the verdict needs both halves, from the SQL, not from bash -------------------------
sql_body() { grep -vE '^[[:space:]]*#' "$SCRIPT"; }
body_lines="$(sql_body | wc -l | tr -d ' ')"
if sql_body | grep -q 'tables-missing-service-insert' && sql_body | grep -q 'defaults='; then
  ok "the SQL builds the verdict from the defaults count and the insert gap ($body_lines lines)"
elif [ "$body_lines" -lt 40 ]; then
  ko "the comment strip left only $body_lines lines — the assertion above proved nothing"
else
  ko "the verdict line is not computed from both numbers in SQL"
fi

printf '\nsupabase-data-api-exposure: %d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
