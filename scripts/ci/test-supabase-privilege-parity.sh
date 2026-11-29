#!/usr/bin/env bash
# test-supabase-privilege-parity.sh — prove the parity step's refusal paths, its
# write-free check mode, and the one predicate that keeps it from undoing a deliberate
# REVOKE, without needing a database.
#
# WHY THIS EXISTS
# scripts/ci/supabase-privilege-parity.sh came out of runner run 46298324125, where all
# nine live specs died on Postgres 42501 (`permission denied for table registrations`,
# hint `… TO service_role`) because the Supabase bootstrap's `alter default privileges`
# rows live in `pg_default_acl`, which is a PER-DATABASE catalog: 27 rows in the laptop
# stack's `postgres` database, 0 rows in a second database on the same container. A script
# that silently grants around that is dangerous in the opposite direction — it can widen
# privileges a migration revoked — so the script's authority to grant is deliberately
# narrow, and this suite is what keeps it narrow.
#
# WHAT IS NOT TESTED HERE, AND WHERE IT IS TESTED INSTEAD
# The SQL itself needs a Postgres. It was executed against scratch databases on the local
# stack and dropped afterwards; the transcript is in
# docs/superpowers/plans/2026-11-29-frontend-integration-ci.md, and the short version is:
# three seeded objects (a plain table, a table with `revoke select … from service_role`, a
# plain function, a plain sequence) gave `check-only` an owner-only count of 3 and exit 1;
# `repair` printed `default-privilege rows in THIS database: 0`, then
# `parity: repaired tables=1 sequences=1 functions=1 skipped_not_owned=0`, then
# `left alone (explicit ACL without service_role): relation t_revoked`, and exited 0; the
# repeat check-only counted 0 and exited 0, and a second repair printed `repaired tables=0`,
# which is the idempotence claim. A broken cast (`text || "char"`) also proved the
# transaction guard from the other side in an earlier draft: the step exited 3 and the object
# was untouched. A stub cannot reproduce those numbers, and a fake green is the thing this
# lane exists to refuse — so this suite tests the refusals, and the record carries the SQL.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
SCRIPT="${SCRIPT:-$REPO/scripts/ci/supabase-privilege-parity.sh}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/supabase-privilege-parity.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   %s\n' "$1"; }
ko() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }

[ -f "$SCRIPT" ] || { echo "no script at $SCRIPT"; exit 1; }

mkdir -p "$WORK/bin" "$WORK/empty"
cat > "$WORK/bin/psql" <<'EOS'
#!/usr/bin/env bash
# Stub psql. Records the arguments and any heredoc it is handed, and answers the residue
# count with $STUB_COUNT. It never touches a database.
log="${STUB_LOG:?STUB_LOG must be set}"
printf 'ARGS: %s\n' "$*" >> "$log"
if [ ! -t 0 ]; then cat >> "$log"; fi
case "$*" in
  *-c*) printf '%s\n' "${STUB_COUNT-0}" ;;
esac
exit "${STUB_RC:-0}"
EOS
chmod +x "$WORK/bin/psql"

run() { # run <label> <want_rc> <want_out_substr> <want_err_substr> [NAME=value ...] [script args...]
  local label="$1" want_rc="$2" want_out="$3" want_err="$4"; shift 4
  # Split the leftovers: a NAME=value token is environment for the child, anything else is
  # an argument to the script. They cannot all be expanded before the program name — `env`
  # reads the first non-assignment as the command to run, so a bare `--check-only` there
  # made the child never start (rc 127, `env: --check-only: No such file or directory`).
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
  ok "$label"
}

# --- 1-3: the argument and environment refusals -----------------------------------------
# An empty PATH: nothing on it is `psql`, so the script must name the missing client
# rather than fall through. `/bin/bash` is invoked by absolute path because the PATH being
# tested is empty, and the script needs no external command before this check.
run "no psql on PATH refuses by naming it" 1 "" "psql is not on PATH" PATH="$WORK/empty" --check-only

out="$(env PATH="$WORK/bin:/usr/bin:/bin" STUB_LOG="$WORK/calls.log" bash "$SCRIPT" --help 2>&1)"; rc=$?
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -qF -- '--check-only'; then
  ok "--help exits 0 and names --check-only"
else
  ko "--help: rc=$rc out=$(printf '%s' "$out" | head -2 | tr '\n' ' ')"
fi

out="$(env PATH="$WORK/bin:/usr/bin:/bin" STUB_LOG="$WORK/calls.log" bash "$SCRIPT" --bogus 2>&1)"; rc=$?
if [ "$rc" = "64" ] && printf '%s' "$out" | grep -qF -- 'unknown argument: --bogus'; then
  ok "an unknown flag exits 64 and names the flag it rejected"
else
  ko "unknown flag: rc=$rc out=$out"
fi

: > "$WORK/calls.log"
out="$(env -u SUPABASE_DB_URL PATH="$WORK/bin:/usr/bin:/bin" STUB_LOG="$WORK/calls.log" bash "$SCRIPT" 2>&1)"; rc=$?
if [ "$rc" = "1" ] && printf '%s' "$out" | grep -qF -- 'SUPABASE_DB_URL is unset' && [ ! -s "$WORK/calls.log" ]; then
  ok "missing SUPABASE_DB_URL refuses before invoking psql"
else
  ko "missing URL: rc=$rc calls=$(wc -c < "$WORK/calls.log")"
fi

# --- 4-6: the residue-count verdicts -----------------------------------------------------
run "residue 0 is green" 0 "owner-only) = 0" "" STUB_COUNT=0 --check-only
run "residue 1 is red and says 42501" 1 "owner-only) = 1" "42501" STUB_COUNT=1 --check-only
run "a non-numeric residue exits 2, not 0" 2 "" "did not return a number" STUB_COUNT=unreadable --check-only

# --- 7-8: check mode must not write ------------------------------------------------------
: > "$WORK/calls.log"
env PATH="$WORK/bin:/usr/bin:/bin" SUPABASE_DB_URL="postgresql://stub@127.0.0.1:1/s" \
  STUB_LOG="$WORK/calls.log" STUB_COUNT=0 bash "$SCRIPT" --check-only > /dev/null 2>&1
if grep -qi 'grant ' "$WORK/calls.log"; then
  ko "--check-only sent a GRANT — the mode that measures must not repair"
else
  ok "--check-only sent no GRANT statement at all"
fi
if grep -q 'relacl is null' "$WORK/calls.log"; then
  ok "--check-only counts owner-only objects (relacl is null), not missing grants"
else
  ko "--check-only does not use the owner-only predicate"
fi

# --- 9: repair mode is one transaction ---------------------------------------------------
: > "$WORK/calls.log"
env PATH="$WORK/bin:/usr/bin:/bin" SUPABASE_DB_URL="postgresql://stub@127.0.0.1:1/s" \
  STUB_LOG="$WORK/calls.log" STUB_COUNT=0 bash "$SCRIPT" > /dev/null 2>&1
if grep -q 'ON_ERROR_STOP=1' "$WORK/calls.log" && grep -q '^begin;$' "$WORK/calls.log" \
   && grep -q '^commit;$' "$WORK/calls.log"; then
  ok "repair mode sends one ON_ERROR_STOP transaction (begin … commit)"
else
  ko "repair mode is not a single guarded transaction"
fi

# --- 10-12: the scope that keeps a REVOKE intact -----------------------------------------
if grep -q 'relacl is null' "$SCRIPT" && grep -q 'proacl is null' "$SCRIPT"; then
  ok "the grant loops are gated on a NULL ACL (never granted), not on a missing grantee"
else
  ko "the repair is not gated on NULL ACL — it could re-open a revoked object"
fi
# Executable SQL only. The script's header QUOTES the image's bootstrap statement to explain
# the bug, so a raw grep on the file matches prose and would report a violation that does not
# exist. The filter is then proven to keep real SQL: `grant all on table` is executable text
# and must still be found, because an over-eager strip makes every assertion below vacuously
# true.
sql_body() { grep -vE '^[[:space:]]*(#|--)' "$SCRIPT"; }
body_lines="$(sql_body | wc -l | tr -d ' ')"
if sql_body | grep -qi 'alter default privileges'; then
  ko "the script runs ALTER DEFAULT PRIVILEGES — it should repair objects, not the bootstrap"
elif [ "$body_lines" -lt 40 ] || ! sql_body | grep -q 'grant all on table'; then
  ko "the comment strip left only $body_lines SQL lines — the assertion above proved nothing"
else
  ok "the script never rewrites the database's default privileges ($body_lines SQL lines seen)"
fi
# Grantee-list parsing, not a phrase grep. The first draft of this assertion looked for
# `to public`, and a mutation that appended `, public` to the END of a grantee list
# (`to anon, authenticated, service_role, public`) slipped through it and the suite printed
# 14 passed — a green that proved nothing. So the check now extracts the grantee list from
# every GRANT the script can execute and requires each one to be a subset of the three
# Supabase roles; a bare `public` is what the repo's 26 `… revoke … from public` migrations
# remove, so the pseudo-role must never appear as a grantee.
grants_bad="$(sql_body | grep -i 'grant' | grep -i ' to ' \
  | python3 -c '
import re, sys
allowed = {"anon", "authenticated", "service_role"}
seen = 0
bad = []
for line in sys.stdin:
    m = re.search(r"grant\s+[^\x27]*?\s+to\s+([a-z_, ]+)", line, re.I)
    if not m:
        continue
    seen += 1
    grantees = [t.strip() for t in m.group(1).split(",") if t.strip()]
    extra = [g for g in grantees if g not in allowed]
    if extra:
        bad.append(",".join(extra))
print("seen=%d bad=%s" % (seen, ";".join(bad)))
sys.exit(1 if bad or seen == 0 else 0)
')"
grants_rc=$?
if [ "$grants_rc" -ne 0 ]; then
  ko "a grant reached a role outside anon/authenticated/service_role ($grants_bad)"
else
  ok "every grant names only anon, authenticated, service_role ($grants_bad)"
fi

# --- 13: the census is printed, not assumed ----------------------------------------------
if grep -q "default-privilege rows in THIS database" "$SCRIPT" \
   && grep -q "'owner census: '" "$SCRIPT"; then
  ok "the script prints the per-database default census and the owner census"
else
  ko "the census lines are missing — the step would repair without saying why"
fi

printf '\nsupabase-privilege-parity: %d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
