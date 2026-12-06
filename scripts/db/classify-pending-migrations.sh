#!/usr/bin/env bash
# Read-only classifier for pending Supabase migrations vs a remote DB.
# Picks ONE primary "sentinel" object per migration (table > column > index >
# type), batch-probes the remote for existence, and buckets each migration:
#   APPLIED   sentinel exists on remote  -> repair --status applied (skip DDL)
#   MISSING   sentinel absent on remote  -> genuinely needs applying
#   REVIEW    no reliable sentinel        -> inspect by hand
# Usage: classify.sh <DBURL> <migrations_dir>
# Exit:  0 classification complete   2 REFUSED — the remote state could not be read
#
# Fail-closed by construction (issue #1017). Two ways this script used to answer
# "nothing pending" for a database it never read, both measured:
#
#  1. `supabase migration list … 2>/dev/null | awk` discarded the CLI's diagnostics,
#     so a saturated pooler (FATAL: EMAXCONNSESSION) produced an empty pending set,
#     zero buckets and exit 0. ops-db-push-scoped.yml records that "a dead DSN, a DSN
#     the CLI cannot use, and a fully-recorded history all print the same
#     APPLIED=0 MISSING=0 REVIEW=0" — two prod runs proved it.
#  2. Worse, and independent of the connection: the CLI quotes each version in
#     backticks — docs/devops/production-migration-ledger.md records a prod row as
#     `20271060000000` | ` ` — and the old awk stripped spaces only. So every
#     pending token reached `ls "$MIG"/<token>_*.sql` still wrapped in backticks,
#     matched no file, and was skipped at line 22 — the buckets came back empty on a
#     HEALTHY connection too. Gated by scripts/db/test-reconcile-pending.sh case C.
#
# So "0 pending" now requires proof: version rows parsed from the table, a history
# count read from the database itself that agrees with them, and a successful probe
# for every sentinel kind that was asked about. An unreadable remote exits 2 and says
# which read failed; it never prints a bucket.
#
# NB: no `-e` — grep sentinel-extraction returns 1 on no-match, which as a
# standalone `x=$(grep …)` assignment would abort under set -e.
set -uo pipefail
if [ $# -lt 2 ]; then
  echo "refusing: usage is classify.sh <DBURL> <migrations_dir>" >&2; exit 2
fi
DBURL="$1"; MIG="$2"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
refuse(){ printf 'refusing: %s\n' "$*" >&2; exit 2; }
# A CLI failure message can echo the argv it was given, DSN included, and this
# output goes to a terminal or a CI log. Password never leaves the redactor.
redact(){ sed -E 's#(postgres(ql)?://)[^/@[:space:]]*@#\1***@#g'; }
brief(){ head -c 600 | redact | grep -vE '^[[:space:]]*$' | tail -3 | tr '\n' ' '; }
# No separate `command -v` guard: an absent tool reaches the exit-status refusals below
# as status 127 with its own "command not found" text in the captured stderr, so a
# pre-check would be a clause no case can prove. Measured by mutant 11 of the census.
[ -d "$MIG" ] || refuse "--migrations '$MIG' is not a directory (a tree that cannot be swept has no verdict)"

# 1) pending = a version row whose Remote cell holds no version.
#    Row-based on purpose: a `grep -oE '20[0-9]{12}'` sweep of the same log counted
#    749 tokens where the pipe-rows hold 663 recorded + 86 pending (ledger:558), and
#    feeding that sweep in as "applied" marks every pending migration applied.
#    Backticks and padding both come off the cell, or the token matches no file.
supabase migration list --db-url "$DBURL" > "$work/list.out" 2> "$work/list.err"
lrc=$?
[ "$lrc" -eq 0 ] || refuse "'supabase migration list' exited $lrc — the remote was not read. stderr: $(brief < "$work/list.err")"
awk -F'|' '
  # isv() instead of /^2[0-9]{13}$/: mawk, the Debian/Ubuntu default awk, has no interval
  # expressions, so the brace form matches nothing there and the whole table reads as "no
  # version rows". Length plus a plain class behaves alike on gawk, mawk and BSD awk. The
  # function sits at awk top level because a function inside an action block is a syntax error.
  function isv(x) { return x ~ /^2[0-9]+$/ && length(x) == 14 }
  {
    v = $1; gsub(/[` ]/, "", v); r = $2; gsub(/[` ]/, "", r)
    if (isv(v)) print (isv(r) ? "A\t" v : "P\t" v)
  }' "$work/list.out" > "$work/rows.txt"
cut -f2 "$work/rows.txt" | sort -u > "$work/all.txt"
awk -F'\t' '$1=="P"{print $2}' "$work/rows.txt" | sort -u > "$work/pending.txt"
awk -F'\t' '$1=="A"{print $2}' "$work/rows.txt" | sort -u > "$work/applied.txt"
n_all=$(grep -c . "$work/all.txt"); n_pend=$(grep -c . "$work/pending.txt"); n_applied=$(grep -c . "$work/applied.txt")
# A table that yields no version rows is not an empty database — it is a table this
# script cannot read. That is the case that hid 663 recorded rows behind "0 buckets".
[ "$n_all" -gt 0 ] || refuse "'supabase migration list' exited 0 but printed no version rows — output format or an empty table, not a reconciled database. stdout: $(brief < "$work/list.out")"

# 2) an independent denominator, from the database rather than the CLI.
psql "$DBURL" -tAc "select count(*) from supabase_migrations.schema_migrations" \
  > "$work/hist.out" 2> "$work/hist.err"
hrc=$?
hist="$(tr -d '[:space:]' < "$work/hist.out")"
if [ "$hrc" -ne 0 ]; then
  # An absent history table is a real state (a project that never pushed); a dead
  # connection is not. Only the first is allowed to mean "zero recorded".
  if grep -qiE 'does not exist|undefinedtable' "$work/hist.err"; then hist=0
  else refuse "cannot read the remote history count (psql exit $hrc) — refusing to guess. stderr: $(brief < "$work/hist.err")"
  fi
fi
case "$hist" in ''|*[!0-9]*) refuse "the history count came back as '$hist', not a number" ;; esac
# Both directions of disagreement are a broken read, never a verdict.
if [ "$n_applied" -eq 0 ] && [ "$hist" -gt 0 ]; then
  refuse "the table shows 0 recorded versions but the history table holds $hist rows — the CLI output was not parsed, so 'pending' here is meaningless"
fi
if [ "$hist" -eq 0 ] && [ "$n_applied" -gt 0 ]; then
  refuse "the table shows $n_applied recorded versions but the history table is empty — the two readers disagree"
fi

# 3) per migration, extract primary sentinel  ->  version<TAB>kind<TAB>key
: > "$work/sent.tsv"
skipped=0
while IFS= read -r v; do
  f=$(ls "$MIG"/${v}_*.sql 2>/dev/null | head -1); [ -z "$f" ] && { skipped=$((skipped+1)); continue; }
  # Normalise the whole file to one lowercase, space-squeezed line so multi-line
  # DDL (CREATE TABLE … \n … name) is matchable. Then extract first sentinel.
  # Normalise to one lowercase line AND strip the ambiguous guard keywords
  # ("if not exists"/"if exists"/"concurrently") so the identifier sits directly
  # after the DDL verb — sidesteps BSD grep's non-POSIX optional-group matching.
  blob=$(sed -E 's/--.*$//' "$f" | tr '\n' ' ' | tr 'A-Z' 'a-z' | tr -s ' \t' ' ' \
        | sed -E 's/ if not exists / /g; s/ if exists / /g; s/ concurrently / /g')
  ex1(){ grep -oE "$1" <<<"$blob" | head -1; }
  tbl=$(ex1 'create table (public\.)?[a-z0-9_]+' | sed -E 's/create table (public\.)?//')
  if [ -n "$tbl" ]; then printf '%s\ttable\t%s\n' "$v" "$tbl" >> "$work/sent.tsv"; continue; fi
  col=$(ex1 'add column [a-z0-9_]+' | sed -E 's/add column //')
  ctb=$(ex1 'alter table (only )?(public\.)?[a-z0-9_]+' | sed -E 's/alter table (only )?(public\.)?//')
  if [ -n "$col" ] && [ -n "$ctb" ]; then printf '%s\tcolumn\t%s.%s\n' "$v" "$ctb" "$col" >> "$work/sent.tsv"; continue; fi
  idx=$(ex1 'create (unique )?index [a-z0-9_]+' | sed -E 's/create (unique )?index //')
  if [ -n "$idx" ]; then printf '%s\tindex\t%s\n' "$v" "$idx" >> "$work/sent.tsv"; continue; fi
  typ=$(ex1 'create type (public\.)?[a-z0-9_]+' | sed -E 's/create type (public\.)?//')
  if [ -n "$typ" ]; then printf '%s\ttype\t%s\n' "$v" "$typ" >> "$work/sent.tsv"; continue; fi
  printf '%s\treview\t-\n' "$v" >> "$work/sent.tsv"
done < "$work/pending.txt"
# A pending version with no file on disk is drift of its own kind (the row is in the
# table, the migration is not in the tree). Silently dropping it used to shrink the
# buckets without shrinking the claim, so it is now counted and named.
if [ "$skipped" -gt 0 ]; then
  echo "# note: $skipped pending version(s) have no .sql file in '$MIG' — recorded remotely or mis-named, excluded from buckets" >&2
  [ "$skipped" -lt "$n_pend" ] || refuse "all $n_pend pending versions are missing from '$MIG' — wrong tree, so the buckets would be empty by accident"
fi

# Quote each kind's sentinels into an IN-list. The early return is load-bearing, not
# tidiness: GNU `paste -s` prints a blank line for empty input where BSD prints nothing, and
# the `s/[^,]*/'&'/g` step then turns that blank line into a non-empty quote run — so on the
# runner an empty kind looked like a sentinel and fired a probe with `in (''''')`. Case H2
# pins "no probe was needed" from the proof line instead of from the toolchain.
arr(){ local rows
  rows="$(awk -F'\t' -v k="$1" '$2==k{print $3}' "$work/sent.tsv" | sort -u)"
  [ -n "$rows" ] || return 0
  printf '%s\n' "$rows" | sed "s/'/''/g" | paste -sd, - | sed "s/[^,]*/'&'/g"; }

TB=$(arr table); CO=$(arr column); IX=$(arr index); TY=$(arr type)
: > "$work/exists_table.txt"; : > "$work/exists_column.txt"; : > "$work/exists_index.txt"; : > "$work/exists_type.txt"
# A probe that fails must not read as "none of these objects exist": every sentinel
# would land in MISSING, and `--apply` would then re-run DDL the remote already has.
probes=0; probes_ok=0
probe(){ # <kind> <sql>
  local kind="$1" sql="$2" rc
  probes=$((probes+1))
  psql "$DBURL" -tAc "$sql" > "$work/exists_$kind.txt" 2> "$work/err_$kind.txt"; rc=$?
  [ "$rc" -eq 0 ] || refuse "the $kind sentinel probe failed (psql exit $rc) — bucketing on it would fabricate MISSING rows. stderr: $(brief < "$work/err_$kind.txt")"
  probes_ok=$((probes_ok+1))
}
[ -n "$TB" ] && probe table  "select relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and relname in ($TB);"
[ -n "$CO" ] && probe column "select table_name||'.'||column_name from information_schema.columns where table_schema='public' and (table_name||'.'||column_name) in ($CO);"
[ -n "$IX" ] && probe index  "select indexname from pg_indexes where schemaname='public' and indexname in ($IX);"
[ -n "$TY" ] && probe type   "select typname from pg_type where typname in ($TY);"
[ "$probes" -eq "$probes_ok" ] || refuse "$((probes-probes_ok)) sentinel probe(s) did not run"

# 4) join -> bucket (bare-key membership per kind — no tab hacks)
echo -e "version\tbucket\tkind\tsentinel"
while IFS=$'\t' read -r v k key; do
  if [ "$k" = "review" ]; then echo -e "$v\tREVIEW\t$k\t$key"; continue; fi
  if grep -qxF "$key" "$work/exists_$k.txt" 2>/dev/null; then echo -e "$v\tAPPLIED\t$k\t$key";
  else echo -e "$v\tMISSING\t$k\t$key"; fi
done < "$work/sent.tsv"
# The denominator travels on stderr so stdout stays machine-readable: this is the
# line that distinguishes "read 663 recorded, 0 pending" from "read nothing".
echo "# proof: table rows=$n_all pending=$n_pend recorded=$n_applied | history count=$hist | probes ok: $probes_ok/$probes" >&2
