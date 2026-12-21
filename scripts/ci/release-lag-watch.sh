#!/usr/bin/env bash
# release-lag-watch.sh — decide whether each Railway plane actually serves main's tip.
#
# WHY THIS EXISTS
# On 2026-12-20 the train for `e85b3b258` (run 50666034675) went red in
# `migrate staging database` at 19:33Z. Because release.yml chains
# migrate-staging -> deploy-staging -> smoke-staging -> migrate-production ->
# deploy-production -> smoke-production, one non-prod database outage silently
# cancelled production's own deploy: development shipped the tip (measured, its
# backend echoed e85b3b258 from 19:35:18Z) while staging and production stayed on
# `4a2194af6` of 2026-12-18. Five hours passed with nothing paged.
#
# The train colour cannot answer "what is live", in either direction:
#   * red here, while one plane did ship; and
#   * green for the *previous* train (50664672241, `93c632c4a`), which deployed
#     nothing because a superseded train skips every leg and an all-skipped run
#     reports SUCCESS.
# scripts/ci/release-summary.sh already tells that story from `needs.*.result`, and
# scripts/ci/staging-deploy-watch.py already rules on whether ONE mutation minted a
# deployment row. Neither answers the standing question, which is asked when no train
# is running at all: does every plane serve the tip, and is any plane's database down
# right now? This file answers that, and it is the unclaimed prevention item in
# docs/runbook/incidents/2026-12-20-staging-supabase-522.md ("nothing paged for this").
#
# Like release-summary.sh, this is a PURE WITNESS: it reads `key value` records on
# stdin and never touches the network, so it cannot time out, rate-limit, or need a
# credential. The collector lives in .github/workflows/release-lag-watch.yml. Every
# branch below is reachable from a fixture — see scripts/ci/test-release-lag-watch.sh.
#
# Unlike release-summary.sh, which always exits 0 because it reports, this GATES: a
# scheduled job is the page, so a finding must make that job red. Exit codes:
#   0  fleet current, train in flight, lag inside the grace window, or a soft (non-prod
#      database) finding only
#   1  at least one ::error:: — a plane is stale past the grace window, or production's
#      own database is not answering
#   2  the input itself was unusable. A plane that could not be read must never be
#      printed as "up to date": release-summary.sh documents the same trap, where a
#      mistyped `needs.x.result` resolves to an empty string on a runner.
#
# Input (stdin, one record per line, order irrelevant):
#   tip                    <40-hex sha main's HEAD>
#   train_run              <run id of the train for that commit>
#   train_status           <completed|in_progress|queued|...>
#   train_conclusion       <success|failure|cancelled|- for a run still going>
#   age_minutes            <whole minutes since that train finished>
#   <plane>_commit         <40-hex sha that plane's backend reports, or "none">
#   <plane>_db             <up|down|unknown>, for development, staging, production
#
# GRACE_MINUTES (env, default 45) is how long a stale plane is tolerated after the
# train closed. 45 is measured, not decorative: the healthy train for this very commit
# ran 18:54:28Z -> 19:38:03Z, so 44 min is normal end-to-end and a plane can still be
# mid-deploy at the moment a scheduled witness happens to wake up.
set -uo pipefail

GRACE="${GRACE_MINUTES:-45}"
MISS='__absent__'
tip="$MISS"; train_run="$MISS"; train_status="$MISS"; train_conclusion="$MISS"
age_minutes="$MISS"
development_commit="$MISS"; staging_commit="$MISS"; production_commit="$MISS"
development_db="$MISS"; staging_db="$MISS"; production_db="$MISS"

while read -r k v; do
  [ -n "$k" ] || continue
  case "$k" in
    tip) tip="$v" ;;
    train_run) train_run="$v" ;;
    train_status) train_status="$v" ;;
    train_conclusion) train_conclusion="$v" ;;
    age_minutes) age_minutes="$v" ;;
    development_commit) development_commit="$v" ;;
    staging_commit) staging_commit="$v" ;;
    production_commit) production_commit="$v" ;;
    development_db) development_db="$v" ;;
    staging_db) staging_db="$v" ;;
    production_db) production_db="$v" ;;
  esac
done

# --- 1. the input itself -------------------------------------------------------
refuse() {
  printf '::warning::release-lag-watch could not run: %s\n' "$1"
  printf 'refusing to judge the fleet from unusable input\n'
  exit 2
}
for pair in "tip=$tip" "train_run=$train_run" "train_status=$train_status" \
            "train_conclusion=$train_conclusion" "age_minutes=$age_minutes" \
            "development_commit=$development_commit" "staging_commit=$staging_commit" \
            "production_commit=$production_commit" "development_db=$development_db" \
            "staging_db=$staging_db" "production_db=$production_db"; do
  case "$pair" in
    *"=$MISS") refuse "record ${pair%%=*} was not provided" ;;
  esac
done
case "$tip" in
  *[!0-9a-f]* | '') refuse "tip '$tip' is not a 40-hex sha" ;;
esac
[ "${#tip}" -eq 40 ] || refuse "tip '$tip' is not 40 characters"
case "$age_minutes" in
  *[!0-9]* | '') refuse "age_minutes '$age_minutes' is not a whole number" ;;
esac

short() { [ "${#1}" -gt 9 ] && printf '%s' "${1:0:9}" || printf '%s' "$1"; }
s_tip="$(short "$tip")"

# --- 2. a train in flight is not a lag ----------------------------------------
if [ "$train_status" != completed ]; then
  printf '::notice::release train %s is %s (age %s min): every plane may legitimately still serve the previous commit\n' \
    "$train_run" "$train_status" "$age_minutes"
  printf 'release train in flight (%s), %s min since it opened — nothing to judge yet\n' \
    "$train_status" "$age_minutes"
  exit 0
fi

# --- 3. lag, plane by plane ---------------------------------------------------
# Each plane is compared to the TIP, never to another plane: staging and production
# agreeing on an old commit is two findings, not one "consistent fleet".
lag=""
for plane in development staging production; do
  case "$plane" in
    development) got="$development_commit" ;;
    staging) got="$staging_commit" ;;
    production) got="$production_commit" ;;
  esac
  [ "$got" = "$tip" ] || lag="$lag $plane"
done
lag="${lag# }"

dev_err=0; stg_err=0; prd_err=0
errors=0
rerun="gh run rerun $train_run"
[ "$train_conclusion" = success ] || rerun="$rerun --failed"

if [ -n "$lag" ]; then
  if [ "$age_minutes" -lt "$GRACE" ]; then
    printf '::warning::%s still serve %s, not main tip %s — %s min after train %s, inside the %s min grace\n' \
      "$lag" "$(short "${staging_commit}")" "$s_tip" "$age_minutes" "$train_run" "$GRACE"
  else
    for plane in $lag; do
      case "$plane" in
        development) got="$development_commit"; db="$development_db"; dev_err=1 ;;
        staging) got="$staging_commit"; db="$staging_db"; stg_err=1 ;;
        production) got="$production_commit"; db="$production_db"; prd_err=1 ;;
      esac
      why='never deployed'
      [ "$train_conclusion" = success ] || why="train is $(printf '%s' "$train_conclusion")"
      printf '::error::%s serves %s, not main tip %s (%s, %s min after train %s closed, db:%s). Recover: %s; see docs/runbook/incidents/2026-12-20-staging-supabase-522.md\n' \
        "$plane" "$(short "$got")" "$s_tip" "$why" "$age_minutes" "$train_run" "$db" "$rerun"
      errors=$((errors + 1))
    done
  fi
fi

# --- 4. database state, which is the cause this witness must name early -------
# production's own database not answering is an outage on its own, with zero lag.
# A non-prod database down breaks no user, but it is exactly what stranded staging and
# production on 2026-12-20, so it is named while the fleet is still whole rather than
# only after the next red train. A plane already erroring above is not warned about
# twice: one outage must print one line.
db_warn=""
case "$production_db" in
  up) ;;
  down)
    printf '::error::production database is down (db:down) while %s serves %s — user-facing, independent of any lag\n' \
      "$(short "${production_commit}")" "$s_tip"
    errors=$((errors + 1))
    ;;
  *)
    db_warn="$db_warn production"
    ;;
esac
if [ "$dev_err" = 0 ]; then
  case "$development_db" in
    up) ;;
    *) db_warn="$db_warn development" ;;
  esac
fi
if [ "$stg_err" = 0 ]; then
  case "$staging_db" in
    up) ;;
    *) db_warn="$db_warn staging" ;;
  esac
fi
for plane in $db_warn; do
  case "$plane" in
    development) st="$development_db" ;;
    staging) st="$staging_db" ;;
    production) st="$production_db" ;;
  esac
  printf '::warning::%s database is %s (not up): its next release train cannot migrate, so the plane will fall behind silently\n' \
    "$plane" "$st"
done

# --- 5. the table -------------------------------------------------------------
md='| plane | serves | vs main tip | db |'
md="$md"$'\n'"| --- | --- | --- | --- |"
for plane in development staging production; do
  case "$plane" in
    development) got="$development_commit"; db="$development_db" ;;
    staging) got="$staging_commit"; db="$staging_db" ;;
    production) got="$production_commit"; db="$production_db" ;;
  esac
  state=current
  [ "$got" = "$tip" ] || state="stale by >=1 commit"
  md="$md"$'\n'"| $plane | $(short "$got") | $state | $db |"
done
md="$md"$'\n\n'"- main tip \`$tip\`; train \`$train_run\` $train_status/$train_conclusion, $age_minutes min old; grace ${GRACE} min."$'\n'
md="$md"'- plane commits come from each backend'"'"'s /api/v1/public/build, which echoes the commit it was built from; "none" means the service answered nothing at all and is treated as stale, never as healthy.'$'\n'
md="$md"'- colour is not the signal: this train can be red with development shipped, and a superseded train is green while deploying nothing.'$'\n'

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  printf '%s\n' "$md" >>"$GITHUB_STEP_SUMMARY"
else
  printf '%s\n' "$md"
fi

[ "$errors" -eq 0 ] || exit 1
exit 0
