#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Staged reconciliation executor for drifted Supabase migration history.
#
# The remote's migration-history table is out of sync with its actual schema:
# some "pending" migrations already ran (history lost the row) while others
# genuinely never applied. This script drives the reconciliation SAFELY:
#
#   * dry-run by default — mutates nothing without --yes
#   * classifies pending migrations (via classify-pending-migrations.sh)
#   * PHASE R: `migration repair --status applied` for already-applied ones
#   * PHASE A: apply genuinely-missing / seed migrations ONE AT A TIME, each in
#             its own transaction (ON_ERROR_STOP), repairing history after each.
#             A collision halts immediately for manual fix — never a big-bang.
#
# ALWAYS run against STAGING first (a fresh DB reset from ALL local migrations),
# validate, THEN prod. See docs/devops/cloud-migration-reconciliation-runbook.md
#
# Usage:
#   reconcile-pending.sh --db-url <URL> [--migrations DIR] [--dry-run]         # default: dry-run
#   reconcile-pending.sh --db-url <URL> --repair --yes                          # PHASE R only
#   reconcile-pending.sh --db-url <URL> --apply  --yes                          # PHASE A only
#   reconcile-pending.sh --db-url <URL> --apply-one <version> --yes             # single migration
#   reconcile-pending.sh --db-url <URL> --verify                                # post-checks
#
# Exit codes (issue #1017 made these mean something; until then every read failure
# printed "APPLIED=0 MISSING=0 REVIEW=0" and exited 0):
#   0  the requested work completed, on a classification the classifier PROVED
#   1  a mutation halted mid-phase (a collision, or a repair that did not record)
#   2  refused — the remote state could not be read, or bad usage. NO verdict given.
#   3  asked to mutate without --yes
#
# The read path now propagates status instead of discarding it:
#   * the classifier's stderr goes to a log and its exit code is checked, so a dead
#     pooler can no longer print buckets;
#   * --verify reads the recorded count as well as the pending rows, because the
#     runbook's pass criterion is literally "expect pending: 0" and an unread
#     database satisfied it (that runbook's §7 step 5 and §8 "Verify" bullets now name
#     the proof line);
#   * sv() returns supabase's status, not grep's, so "✓ applied + history recorded"
#     is only printed when the repair command actually succeeded.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DBURL=""; MIG="supabase/migrations"; MODE="dry-run"; YES=0; ONE=""
while [ $# -gt 0 ]; do case "$1" in
  --db-url) DBURL="$2"; shift 2;;
  --migrations) MIG="$2"; shift 2;;
  --dry-run) MODE="dry-run"; shift;;
  --repair) MODE="repair"; shift;;
  --apply) MODE="apply"; shift;;
  --apply-one) MODE="apply-one"; ONE="$2"; shift 2;;
  --verify) MODE="verify"; shift;;
  --yes) YES=1; shift;;
  *) echo "unknown arg: $1" >&2; exit 2;;
esac; done
[ -z "$DBURL" ] && { echo "ERROR: --db-url required" >&2; exit 2; }
guard(){ [ "$YES" = 1 ] || { echo "REFUSING to mutate without --yes (this is $MODE). Re-run with --yes." >&2; exit 3; }; }
redact(){ sed -E 's#(postgres(ql)?://)[^/@[:space:]]*@#\1***@#g'; }
# A repair's exit status used to be grep's (the pipeline's last command), which both
# hid failures and reported success as failure when the message was filtered away.
sv(){ # <status> <version>  -> supabase's own status, output redacted
  local out rc
  out="$(supabase migration repair --status "$1" "$2" --db-url "$DBURL" 2>&1)"; rc=$?
  printf '%s\n' "$out" | grep -vE 'A new version|We recommend|Run supabase' | redact
  return "$rc"
}

# Fresh classification each run (read-only). Status first: an empty bucket set is
# now either a proven answer or a refusal, never a silence that reads as green.
CLS="$(mktemp)"; CLS_ERR="$(mktemp)"; trap 'rm -f "$CLS" "$CLS_ERR"' EXIT
bash "$HERE/classify-pending-migrations.sh" "$DBURL" "$MIG" > "$CLS" 2> "$CLS_ERR"
crc=$?
if [ "$crc" -ne 0 ]; then
  echo "== target: …@${DBURL##*@} =="   # host only — never print credentials
  echo "REFUSED: classification failed (exit $crc) — no buckets, no verdict." >&2
  redact < "$CLS_ERR" | sed 's/^/   | /' >&2
  exit 2
fi
head -1 "$CLS" | grep -q '^version' || { echo "REFUSED: the classifier wrote no TSV header — its output was truncated, so the buckets are not trustworthy." >&2; exit 2; }
APPLIED=$(awk -F'\t' '$2=="APPLIED"{print $1}' "$CLS")
MISSING=$(awk -F'\t' '$2=="MISSING"{print $1}' "$CLS")
REVIEW=$(awk -F'\t' '$2=="REVIEW"{print $1}' "$CLS")
cnt(){ printf '%s\n' "$1" | grep -c . ; }

echo "== target: …@${DBURL##*@} =="   # host only — never print credentials
# The denominators the operator has to see to judge a zero: what was read, not what
# was left over.
grep '^# proof:' "$CLS_ERR" | sed 's/^# proof: /  proof: /'
echo "== pending buckets ==  APPLIED=$(cnt "$APPLIED")  MISSING=$(cnt "$MISSING")  REVIEW=$(cnt "$REVIEW")"

apply_one(){ # <version> : run its SQL in a txn, then mark applied
  local v="$1" f; f=$(ls "$MIG"/${v}_*.sql 2>/dev/null | head -1)
  [ -z "$f" ] && { echo "  ! no file for $v"; return 1; }
  echo "  → apply $(basename "$f")"
  psql "$DBURL" -1 -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>>/tmp/reconcile_apply.err || {
    echo "  ✗ FAILED — see /tmp/reconcile_apply.err (migration rolled back). Halting."; return 1; }
  # Bytes applied but history unrecorded IS the drift this script exists to remove, so
  # a failed repair here must stop the run rather than print a tick.
  sv applied "$v" >/dev/null || {
    echo "  ✗ applied but NOT recorded — repair failed for $v. Halting: history and schema now disagree."; return 1; }
  echo "  ✓ applied + history recorded"
}

case "$MODE" in
  dry-run)
    echo; echo "PHASE R would repair→applied (already on remote):"; printf '%s\n' "$APPLIED" | sed 's/^/   /'
    echo; echo "PHASE A would apply (missing/seed), one-at-a-time:"; printf '%s\n' "$MISSING" | sed 's/^/   /'
    echo; echo "MANUAL REVIEW first (no auto sentinel — many are seed/RBAC):"; printf '%s\n' "$REVIEW" | sed 's/^/   /'
    echo; echo "(dry-run — nothing changed. Add --repair/--apply/--apply-one with --yes to execute.)";;
  repair)
    guard; echo; echo "PHASE R: marking already-applied migrations as applied…"
    rbad=0
    for v in $APPLIED; do echo "  repair $v"; sv applied "$v" >/dev/null || { echo "  ✗ repair failed for $v"; rbad=$((rbad+1)); }; done
    [ "$rbad" -eq 0 ] || { echo "PHASE R incomplete: $rbad repair(s) failed — history is still drifted."; exit 1; }
    echo "done.";;
  apply)
    guard; : > /tmp/reconcile_apply.err
    echo; echo "PHASE A: applying MISSING migrations one at a time (halts on first error)…"
    for v in $MISSING; do apply_one "$v" || { echo "STOPPED at $v."; exit 1; }; done
    echo "PHASE A complete. REVIEW bucket still needs manual handling: $(cnt "$REVIEW") files.";;
  apply-one)
    guard; : > /tmp/reconcile_apply.err; apply_one "$ONE" || exit 1;;
  verify)
    # The runbook reads "pending: 0" as the finish line, so a read that failed has to
    # look like a failure here rather than a zero.
    VL="$(mktemp)"; VL_ERR="$(mktemp)"
    supabase migration list --db-url "$DBURL" > "$VL" 2> "$VL_ERR"; vrc=$?
    if [ "$vrc" -ne 0 ]; then
      echo "REFUSED: 'supabase migration list' exited $vrc — the post-check has no data." >&2
      redact < "$VL_ERR" | sed 's/^/   | /' >&2; rm -f "$VL" "$VL_ERR"; exit 2
    fi
    awk -F'|' '
      function isv(x) { return x ~ /^2[0-9]+$/ && length(x) == 14 }   # mawk has no {13} intervals
      {
        v = $1; gsub(/[` ]/, "", v); r = $2; gsub(/[` ]/, "", r)
        if (isv(v)) print (isv(r) ? "A\t" v : "P\t" v)
      }' "$VL" > "$VL.rows"
    vrows=$(grep -c . "$VL.rows"); vpending=$(awk -F'\t' '$1=="P"' "$VL.rows" | grep -c .)
    vrecorded=$(awk -F'\t' '$1=="A"' "$VL.rows" | grep -c .)
    if [ "$vrows" -eq 0 ]; then
      echo "REFUSED: the table held no version rows — a zero here would be an artefact of the read, not a state of the database." >&2
      rm -f "$VL" "$VL_ERR" "$VL.rows"; exit 2
    fi
    echo; echo "== remaining pending after reconcile =="
    echo "  pending: $vpending"
    echo "  proof: table rows=$vrows recorded=$vrecorded"
    rm -f "$VL" "$VL_ERR" "$VL.rows"
    ;;
esac
