#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Gate for issue #1017: a dead database connection must NOT read as "nothing is
# pending".
#
# Both scripts under test asked a live database for state and threw the answer's
# provenance away:
#
#   classify-pending-migrations.sh   supabase migration list … 2>/dev/null | awk …
#   reconcile-pending.sh             classify… > "$CLS" 2>/dev/null
#
# so a saturated pooler (FATAL: EMAXCONNSESSION), a DSN the CLI cannot use, and a
# fully-reconciled history all printed `APPLIED=0 MISSING=0 REVIEW=0` at exit 0.
# The runbook's own success step ("expect pending: 0") then passed on a database
# that was never read. docs/superpowers/plans/2026-11-12-staging-to-production-migration.md
# and .github/workflows/ops-db-push-scoped.yml record the same fault from two prod
# runs; the workflow worked around it, the scripts stayed open.
#
# Every rejection below is paired with the accepted opposite, because "refuse on
# empty" alone would break the legitimate reconciled-database answer (cases D and H).
#
# The fakes: these scripts need a real Supabase project, so PATH gets a $TMP/bin
# holding `supabase` and `psql` stand-ins whose behaviour each case drives with
# FAKE_* variables. That is the only way to exercise the failure modes here — a
# pooler that returns EMAXCONNSESSION on demand is not something to arrange against
# staging, and a test that quietly skipped when a binary was missing would prove
# nothing either.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CLS="$ROOT/scripts/db/classify-pending-migrations.sh"
REC="$ROOT/scripts/db/reconcile-pending.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
BIN="$TMP/bin"; mkdir -p "$BIN"
MIG="$TMP/migrations"; mkdir -p "$MIG"

# Five migrations. 01 is recorded on the remote, so it never reaches a bucket;
# 02 and 03 are the drift class (object present, history row lost); 04 has no
# sentinel; 05's object is genuinely absent. That covers APPLIED, MISSING, REVIEW
# and the recorded-row filter in one fixture.
printf 'CREATE TABLE IF NOT EXISTS widgets (id int);\n'                     > "$MIG/20270000000001_table.sql"
printf 'ALTER TABLE IF EXISTS widgets ADD COLUMN label text;\n'             > "$MIG/20270000000002_column.sql"
printf 'CREATE INDEX IF NOT EXISTS widgets_label_idx ON widgets (label);\n' > "$MIG/20270000000003_index.sql"
printf 'INSERT INTO settings (k) VALUES (1);\n'                             > "$MIG/20270000000004_seed.sql"
printf 'CREATE TABLE IF NOT EXISTS gizmos (id int);\n'                      > "$MIG/20270000000005_gizmo.sql"

# The CLI table the fake prints: one recorded row, four local-only rows.
cat > "$TMP/table.txt" <<'TBL'
 Local            | Remote           | Time (UTC)
------------------|------------------|-----------------------
 `20270000000001` | `20270000000001` | `2027-01-01 00:00:00`
 `20270000000002` | ` `              | ``
 `20270000000003` | ` `              | ``
 `20270000000004` | ` `              | ``
 `20270000000005` | ` `              | ``
TBL
# Same database, fully reconciled: every Remote filled, so zero pending.
cat > "$TMP/table_done.txt" <<'TBL'
 Local            | Remote           | Time (UTC)
------------------|------------------|-----------------------
 `20270000000001` | `20270000000001` | `x`
 `20270000000002` | `20270000000002` | `x`
 `20270000000003` | `20270000000003` | `x`
 `20270000000004` | `20270000000004` | `x`
 `20270000000005` | `20270000000005` | `x`
TBL
# rc 0 from the CLI, but a table neither awk can read (the prod symptom).
printf 'Some entirely different output.\n\n' > "$TMP/table_garbage.txt"
# Every version local-only: a database with nothing recorded, which is a legitimate
# state and must be distinguishable from a read that produced nothing.
cat > "$TMP/table_alllocal.txt" <<'TBL'
 Local            | Remote           | Time (UTC)
------------------|------------------|-----------------------
 `20270000000001` | ` `              | ``
 `20270000000002` | ` `              | ``
 `20270000000005` | ` `              | ``
TBL

cat > "$BIN/supabase" <<'FAKE'
#!/usr/bin/env bash
case "$1 $2" in
  "migration list")
    # A call counter. --verify re-reads the same database the classifier already read, so
    # without per-call behaviour (cases K5/K6) every post-check failure is refused upstream
    # and --verify's own guards are never reached.
    if [ -n "${FAKE_COUNT_FILE:-}" ]; then
      n=$(( $(cat "$FAKE_COUNT_FILE" 2>/dev/null || echo 0) + 1 ))
      printf '%s\n' "$n" > "$FAKE_COUNT_FILE"
      if [ -n "${FAKE_LIST_ON_NTH:-}" ] && [ "$n" = "$FAKE_LIST_ON_NTH" ]; then
        [ -n "${FAKE_LIST_NTH_ERR:-}" ] && printf '%s\n' "$FAKE_LIST_NTH_ERR" >&2
        [ -n "${FAKE_LIST_NTH_FILE:-}" ] && cat "$FAKE_LIST_NTH_FILE"
        exit "${FAKE_LIST_NTH_RC:-1}"
      fi
    fi
    # FAKE_LIST_ECHO mimics a CLI that prints its own argv on failure, DSN included:
    # that is how a refusal can leak a password without the script ever echoing one.
    [ -n "${FAKE_LIST_ECHO:-}" ] && printf 'running: %s\n' "$*" >&2
    [ -n "${FAKE_LIST_ERR:-}" ] && printf '%s\n' "$FAKE_LIST_ERR" >&2
    [ -n "${FAKE_LIST_FILE:-}" ] && cat "$FAKE_LIST_FILE"
    exit "${FAKE_LIST_RC:-0}" ;;
  "migration repair")
    [ -n "${FAKE_REPAIR_ERR:-}" ] && printf '%s\n' "$FAKE_REPAIR_ERR" >&2
    printf '%s\n' "${FAKE_REPAIR_MSG:-repaired}"
    exit "${FAKE_REPAIR_RC:-0}" ;;
esac
exit 0
FAKE

cat > "$BIN/psql" <<'FAKE'
#!/usr/bin/env bash
sql=""; prev=""
for a in "$@"; do [ "$prev" = "-tAc" ] && sql="$a"; prev="$a"; done
case "$sql" in
  *"schema_migrations"*)
    [ -n "${FAKE_HIST_ERR:-}" ] && printf '%s\n' "$FAKE_HIST_ERR" >&2
    [ -n "${FAKE_HIST_COUNT:-}" ] && printf '%s\n' "$FAKE_HIST_COUNT"
    exit "${FAKE_HIST_RC:-0}" ;;
  *"pg_class"*)                  kind=table ;;
  *"information_schema.columns"*) kind=column ;;
  *"pg_indexes"*)                kind=index ;;
  *"pg_type"*)                   kind=type ;;
  *) exit 0 ;;                    # psql -1 -f <file> : the apply path
esac
[ -n "${FAKE_PROBE_ERR:-}" ] && printf '%s\n' "$FAKE_PROBE_ERR" >&2
[ -n "${FAKE_PROBE_RC:-}" ] && exit "$FAKE_PROBE_RC"
[ -n "${FAKE_SENTS:-}" ] && grep "^$kind " "$FAKE_SENTS" 2>/dev/null | cut -d' ' -f2-
exit 0
FAKE
chmod +x "$BIN/supabase" "$BIN/psql"

# `widgets` exists, `gizmos` does not — so 02/03 are APPLIED and 05 is MISSING.
printf 'table widgets\ncolumn widgets.label\nindex widgets_label_idx\n' > "$TMP/sents.txt"
export PATH="$BIN:$PATH"
export FAKE_LIST_FILE="$TMP/table.txt" FAKE_HIST_COUNT=1 FAKE_SENTS="$TMP/sents.txt"
# A URI-shaped string with a credential is all the redaction tests below need: the
# password must appear nowhere in the output, and the host must be one nothing can
# reach, so no refusal can ever talk to a real database. The ignore tag is TruffleHog's
# own (the secrets-scan lane reports findings with line numbers, and a `trufflehog:ignore`
# comment on the secret's line suppresses that one finding) — the same idiom
# internal/app/health_reminder_jobs_live_test.go already uses. It has to be here from the
# first commit that introduces the literal: the lane scans base..head, so an untagged copy
# stays a finding for as long as that commit is in the range, and quoting the URI in a
# commit message adds a second one (TruffleHog scans messages too). Measured with the
# pinned binary (3.100.1) over this branch's range: the untagged `db.example` form is
# flagged, adding the tag removes it, and a loopback host is not flagged either way —
# both guards are in place because either one alone is what silences the lane.
DSN='postgres://u:PWDO_NOT_PRINT@127.0.0.1:6543/postgres' # trufflehog:ignore

pass=0; fail=0
ok(){ pass=$((pass+1)); echo "ok   $1"; }
no(){ fail=$((fail+1)); echo "FAIL $1"; }
expect_refuse(){ # <name>
  if [ "$RC" -eq 0 ]; then no "$1: exit 0, expected a refusal"
  elif ! grep -qiE 'refus|cannot|failed|error' <<<"$OUT"; then no "$1: refused without saying why"
  else ok "$1"
  fi; }
expect_rc(){ # <name> <code>
  if [ "$RC" = "$2" ]; then ok "$1"
  else no "$1: exit $RC, expected $2  :: $(printf '%s' "$OUT" | tail -3 | tr '\n' '|')"; fi; }
expect_pat(){ # <name> <regex>
  grep -qE "$2" <<<"$OUT" && ok "$1" || no "$1: no /$2/ in output"; }
deny_pat(){ # <name> <regex>
  grep -qE "$2" <<<"$OUT" && no "$1: output still holds /$2/" || ok "$1"; }
run_cls(){ OUT="$(bash "$CLS" "$DSN" "$MIG" 2>&1)"; RC=$?; }
run_rec(){ OUT="$(bash "$REC" --db-url "$DSN" --migrations "$MIG" "$@" 2>&1)"; RC=$?; }

# ── classifier ───────────────────────────────────────────────────────────────
# A. the issue's reproduction: the pooler refuses the session, stdout is empty.
export FAKE_LIST_RC=1 FAKE_LIST_ERR="FATAL: (EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15" FAKE_LIST_FILE=""
run_cls
expect_refuse "A classifier: dead connection is refused"
deny_pat      "A2 no bucket row leaked" '^2027000000000[0-9]\b'
# A3 isolates the exit-status rule from the "no version rows" rule: the CLI printed a
# perfectly readable table and still reported failure (a partial flush is not a read).
export FAKE_LIST_FILE="$TMP/table.txt"
run_cls
expect_refuse "A3 classifier: a non-zero exit is refused even with a readable table"
unset FAKE_LIST_RC FAKE_LIST_ERR; export FAKE_LIST_FILE="$TMP/table.txt"

# B. rc 0 from the CLI, but an unreadable table while psql reads 663 recorded rows.
export FAKE_LIST_FILE="$TMP/table_garbage.txt" FAKE_HIST_COUNT=663
run_cls
expect_refuse "B classifier: unreadable table vs recorded history is refused"
# B2 isolates the "no version rows" rule: the disagreement rules cannot see this one,
# because an empty history is consistent with an empty parse.
export FAKE_HIST_COUNT=0
run_cls
expect_refuse "B2 classifier: a table with no version rows is refused, not 'reconciled'"
# B3 isolates the recorded-vs-history rule: version rows parse fine, but the CLI shows
# nothing recorded while the database itself holds 663 rows.
export FAKE_LIST_FILE="$TMP/table_alllocal.txt" FAKE_HIST_COUNT=663
run_cls
expect_refuse "B3 classifier: 0 recorded rows vs history=663 is refused"
export FAKE_LIST_FILE="$TMP/table.txt" FAKE_HIST_COUNT=1

# C. healthy read: 4 pending, buckets per sentinel.
run_cls
expect_rc  "C classifier: healthy read exits 0" 0
[ "$(grep -cE $'^2027000000000[0-9]\t' <<<"$OUT")" = "4" ] \
  && ok "C2 exactly 4 data rows" || no "C2: expected 4 bucket rows, got $(grep -cE $'^2027000000000[0-9]\t' <<<"$OUT")"
grep -qE $'20270000000002\tAPPLIED' <<<"$OUT" && grep -qE $'20270000000003\tAPPLIED' <<<"$OUT" \
  && ok "C3 drift rows (object present, history lost) are APPLIED" || no "C3: APPLIED bucket wrong"
grep -qE $'20270000000005\tMISSING' <<<"$OUT" && ok "C4 absent object is MISSING" || no "C4: MISSING bucket wrong"
grep -qE $'20270000000004\tREVIEW'  <<<"$OUT" && ok "C5 sentinel-less file is REVIEW" || no "C5: REVIEW bucket wrong"
grep -qE $'20270000000001\t' <<<"$OUT" && no "C6 recorded version leaked into a bucket" || ok "C6 recorded version stays out of the buckets"

# D. the paired case: a genuinely reconciled database is accepted with 0 pending.
FAKE_LIST_FILE="$TMP/table_done.txt" FAKE_HIST_COUNT=5 run_cls
expect_rc "D classifier: reconciled database exits 0" 0
deny_pat  "D2 reconciled database is not refused" 'refus'
expect_pat "D3 clean verdict carries its denominator" 'recorded=5'
export FAKE_LIST_FILE="$TMP/table.txt" FAKE_HIST_COUNT=1

# E. the cross-check itself is unreachable, even though the CLI answered.
export FAKE_HIST_RC=1 FAKE_HIST_ERR="psql: error: connection to server failed"
run_cls
expect_refuse "E classifier: a history count it cannot read is refused"
# E2 isolates that rule from the recorded-vs-history disagreement: with nothing parsed
# as recorded, only the "the read failed" branch can catch a dead connection.
export FAKE_LIST_FILE="$TMP/table_alllocal.txt"
run_cls
expect_refuse "E2 classifier: a dead history read on an unparsed remote is still refused"
unset FAKE_HIST_RC FAKE_HIST_ERR
export FAKE_LIST_FILE="$TMP/table.txt" FAKE_HIST_COUNT=1

# F. paired case: an absent history table is an empty remote, not a broken read.
#    The table must then show nothing recorded, or the two readers disagree for real.
cat > "$TMP/table_fresh.txt" <<'TBL'
 Local            | Remote           | Time (UTC)
------------------|------------------|-----------------------
 `20270000000001` | ` `              | ``
 `20270000000002` | ` `              | ``
 `20270000000005` | ` `              | ``
TBL
FAKE_LIST_FILE="$TMP/table_fresh.txt" FAKE_HIST_RC=1 FAKE_HIST_ERR='ERROR: relation "supabase_migrations.schema_migrations" does not exist' run_cls
expect_rc "F classifier: absent history table is not a connection failure" 0
expect_pat "F2 a fresh database proves recorded=0" 'recorded=0'
# And the same absent table against a CLI that claims a recorded version is a
# contradiction, not a free pass. Note the explicit `export`s: bash restores a
# `VAR=x function` prefix assignment when the function returns, so relying on line
# 177's values surviving into 182 made this case read as a false pass.
export FAKE_LIST_FILE="$TMP/table.txt" FAKE_HIST_RC=1
export FAKE_HIST_ERR='ERROR: relation "supabase_migrations.schema_migrations" does not exist'
run_cls
expect_refuse "F3 recorded rows vs an empty history table is refused"
export FAKE_LIST_FILE="$TMP/table.txt" FAKE_HIST_COUNT=1; unset FAKE_HIST_RC FAKE_HIST_ERR

# G. a sentinel probe dies: every sentinel would read MISSING, and --apply would
#    then re-apply migrations that are already on the remote.
FAKE_PROBE_RC=1 FAKE_PROBE_ERR="FATAL: (EMAXCONNSESSION) max clients reached" run_cls
expect_refuse "G classifier: a failed sentinel probe is refused"
grep -qiE 'table|column|index|probe' <<<"$OUT" && ok "G2 refusal names what failed" || no "G2: refusal does not name the failed kind"
deny_pat      "G3 no MISSING row fabricated" $'\tMISSING'
unset FAKE_PROBE_RC

# H. nothing pending ⇒ no sentinels ⇒ the probes are never needed.
FAKE_LIST_FILE="$TMP/table_done.txt" FAKE_HIST_COUNT=5 FAKE_PROBE_RC=1 run_cls
expect_rc "H classifier: zero pending needs no probe and is not refused" 0
# H2 is the platform-independent witness: it reads the denominator rather than trusting
# that an empty sentinel set stayed empty. GNU paste hands the IN-list builder a blank
# line where BSD hands it nothing, which made a probe run on the runner and pass on macOS.
expect_pat "H2 no sentinel probe was issued at all" 'probes ok: 0/0'
export FAKE_LIST_FILE="$TMP/table.txt" FAKE_HIST_COUNT=1; unset FAKE_PROBE_RC

# S. a pending version with no file in the tree is counted, and an all-missing tree is
#    refused — otherwise the buckets are empty "by accident" and read as a clean DB.
mkdir -p "$TMP/emptymig"
OUT="$(bash "$CLS" "$DSN" "$TMP/emptymig" 2>&1)"; RC=$?
expect_refuse "S classifier: pending versions with no file anywhere is refused"
# S2 paired: some files present is a partial classification, announced but not fatal.
mkdir -p "$TMP/partialmig"; cp "$MIG/20270000000002_column.sql" "$MIG/20270000000004_seed.sql" "$TMP/partialmig/"
OUT="$(bash "$CLS" "$DSN" "$TMP/partialmig" 2>&1)"; RC=$?
expect_rc "S2 classifier: a partial tree still classifies what it can" 0
expect_pat "S3 and says how many versions it could not see" 'no \.sql file'

# ── reconcile ────────────────────────────────────────────────────────────────
# I. the headline: a dead classifier must not print buckets.
FAKE_LIST_RC=1 FAKE_LIST_ERR="FATAL: (EMAXCONNSESSION) max clients reached in session mode" FAKE_LIST_FILE="" run_rec --dry-run
expect_refuse "I reconcile: dead classifier never prints the buckets line"
deny_pat      "I2 the fabricated 'APPLIED=0 MISSING=0 REVIEW=0' line is gone" '== pending buckets =='
unset FAKE_LIST_RC FAKE_LIST_ERR; export FAKE_LIST_FILE="$TMP/table.txt"

# J. healthy dry-run still works.
run_rec --dry-run
expect_rc "J reconcile: healthy dry-run exits 0" 0
expect_pat "J2 buckets count the classified rows" 'APPLIED=2  MISSING=1  REVIEW=1'

# K. --verify is the runbook's pass criterion ("expect pending: 0").
export FAKE_LIST_RC=1 FAKE_LIST_ERR="FATAL: (EMAXCONNSESSION) max clients reached" FAKE_LIST_FILE=""
run_rec --verify
expect_refuse "K reconcile: --verify on a dead connection is refused"
deny_pat      "K2 no fabricated 'pending: 0'" 'pending: 0'
# K3 isolates --verify's own row-count rule from its exit-status rule: the command
# succeeded and printed something unparsable, which the old awk read as zero pending.
export FAKE_LIST_RC=0 FAKE_LIST_FILE="$TMP/table_garbage.txt"
run_rec --verify
expect_refuse "K3 reconcile: --verify on an unreadable table is refused"
deny_pat      "K4 no fabricated 'pending: 0' from a table with no version rows" 'pending: 0'
unset FAKE_LIST_RC; export FAKE_LIST_FILE="$TMP/table_done.txt" FAKE_HIST_COUNT=5

# K5/K6 reach --verify's OWN guards, which K/K3 cannot: the classifier reads the database
# first, so a read that is simply broken gets refused before the post-check runs. Here call 1
# (the classifier) succeeds and only call 2 (--verify's re-read) is damaged.
export FAKE_COUNT_FILE="$TMP/list_calls" FAKE_LIST_ON_NTH=2
export FAKE_LIST_NTH_RC=1 FAKE_LIST_NTH_ERR="FATAL: (EMAXCONNSESSION) max clients reached"
export FAKE_LIST_NTH_FILE="$TMP/table.txt"          # readable, so only the status can object
rm -f "$FAKE_COUNT_FILE"
run_rec --verify
expect_refuse "K5 reconcile: a post-check list that fails after a good classification is refused"
deny_pat      "K5b and prints no pending verdict" '^  pending: '
# K6 isolates the row-count rule from K5's status rule: the post-check exits 0 and prints a
# table no parser can read. The classifier saw a healthy database, so nothing upstream objects.
export FAKE_LIST_NTH_RC=0 FAKE_LIST_NTH_FILE="$TMP/table_garbage.txt"
rm -f "$FAKE_COUNT_FILE"
run_rec --verify
expect_refuse "K6 reconcile: an unreadable post-check table is refused, not 'pending: 0'"
deny_pat      "K6b no verdict line from the failed post-check" '^  pending: '
unset FAKE_LIST_ON_NTH FAKE_LIST_NTH_RC FAKE_LIST_NTH_ERR FAKE_LIST_NTH_FILE FAKE_COUNT_FILE
rm -f "$TMP/list_calls"
export FAKE_LIST_FILE="$TMP/table.txt" FAKE_HIST_COUNT=1

# L. paired: a reconciled database still reads pending: 0, with its denominator.
export FAKE_LIST_FILE="$TMP/table_done.txt" FAKE_HIST_COUNT=5
run_rec --verify
expect_rc  "L reconcile: --verify accepts a reconciled database" 0
expect_pat "L2 pending: 0 is printed" 'pending: 0'
expect_pat "L3 and proves it with a recorded count" 'recorded=5|recorded: 5'
export FAKE_LIST_FILE="$TMP/table.txt" FAKE_HIST_COUNT=1

# M. PHASE R must not announce "done." over repairs that failed.
FAKE_REPAIR_RC=1 FAKE_REPAIR_ERR="error: could not connect to database" run_rec --repair --yes
expect_refuse "M reconcile: --repair propagates a failed repair"
deny_pat      "M2 no bare 'done.' after failed repairs" '^done\.$'
unset FAKE_REPAIR_RC FAKE_REPAIR_ERR

# N. bytes applied but history unrecorded is drift — the state #712 describes.
FAKE_REPAIR_RC=1 FAKE_REPAIR_ERR="error: could not connect to database" run_rec --apply-one 20270000000002 --yes
expect_refuse "N reconcile: --apply-one refuses to claim history was recorded"
deny_pat      "N2 no '✓ applied + history recorded'" '✓ applied \+ history recorded'
unset FAKE_REPAIR_RC FAKE_REPAIR_ERR

# O. the exit-code contract that already exists must survive the change.
run_rec --apply-one 20270000000002
expect_rc "O reconcile: mutate without --yes still exits 3" 3
OUT="$(bash "$REC" --db-url "$DSN" --bogus 2>&1)"; RC=$?
expect_rc "O2 reconcile: unknown arg still exits 2" 2
OUT="$(bash "$REC" --migrations "$MIG" 2>&1)"; RC=$?
expect_rc "O3 reconcile: missing --db-url still exits 2" 2

# P. the DSN holds a password, and the CLI prints its own argv on failure. A
#    refusal that echoes that stderr verbatim would leak the credential into the
#    job log, which is archived publicly for a private repo's runners.
FAKE_LIST_RC=1 FAKE_LIST_ECHO=1 FAKE_LIST_ERR="FATAL: password authentication failed for u" FAKE_LIST_FILE="" run_rec --dry-run
deny_pat "P reconcile: a refusal that echoes the CLI's argv is redacted" 'PWDO_NOT_PRINT'
unset FAKE_LIST_RC FAKE_LIST_ECHO FAKE_LIST_ERR; export FAKE_LIST_FILE="$TMP/table.txt"

# Q. one meaning for "what the table says": the staging-to-production plan doc
#    requires the two scripts to agree, because a token sweep of the same prod log reads
#    749 applied where the pipe-rows read 663 (the ledger's recorded-count entry).
lp="$(bash "$ROOT/scripts/db/list-pending.sh" --remote-table "$TMP/table.txt" --migrations "$MIG" 2>&1 | grep -c '^pending' || true)"
cl="$(grep -cE $'^2027000000000[0-9]\t' <<<"$(bash "$CLS" "$DSN" "$MIG" 2>/dev/null)")"
[ "$lp" = "$cl" ] && ok "Q both parsers read the same pending count ($lp)" \
  || no "Q: list-pending reads $lp pending, classifier buckets $cl — the parsers disagree"

# R. neither tool installed: a missing binary is a harness fault, not an empty answer.
OUT="$(env PATH=/usr/bin:/bin bash "$CLS" "$DSN" "$MIG" 2>&1)"; RC=$?
expect_refuse "R classifier: a missing supabase/psql is refused, not read as clean"
grep -qE 'supabase|psql' <<<"$OUT" || no "R2: refusal does not name the missing tool"


echo "-- $pass ok, $fail failed"
[ "$fail" -eq 0 ] || exit 1
echo "PASS"
