#!/usr/bin/env bash
# release-summary.sh — one honest line about what each environment actually got.
#
# The release train's overall colour cannot answer that question, in either
# direction, and release.yml's own header already admits it ("READ THE RUN PAGE, NOT
# JUST ITS COLOUR"):
#
#   * verdict=superseded or noop_docs_only skips every leg, and a run whose jobs all
#     skipped is reported SUCCESS — green, nothing deployed. Measured: run
#     45096552628, conclusion=success, no environment changed.
#   * deploy-development / smoke-development run with `!cancelled()` (Decision F,
#     because development's backend /readyz is 503 for reasons no commit causes), so
#     development can be red while staging and production shipped fine — red, shipped.
#
# So the only report worth printing is per environment, from the leg results. This
# script is a pure witness: it reads `key value` lines the workflow builds out of
# `needs.*.result`, and it never queries Railway or GitHub, so it cannot itself time
# out, rate-limit or lie about a credential. It exits 0 whatever it found — it reports,
# it does not gate — and it exits 1 ONLY when its own input is unusable, because a
# misspelled `needs.<job>.result` resolves to an empty string on a runner and a summary
# that silently printed "not-attempted" for a leg it never read would be the third kind
# of lie this file exists to prevent.
#
# Input (stdin, one record per line, order irrelevant):
#   verdict <gate verdict: proceed|superseded|noop_docs_only|failed|timeout, or empty>
#   sha <the commit being released>
#   deploy-development <success|failure|cancelled|skipped>
#   smoke-development  <…>      migrate-staging <…>
#   deploy-staging     <…>      smoke-staging   <…>
#   migrate-production <…>      deploy-production <…>   smoke-production <…>
#
# Output: markdown to $GITHUB_STEP_SUMMARY when that file is set (stdout otherwise),
# and one `title=Release outcome` workflow command on stdout.
#
# Run from the repository root: bash scripts/ci/release-summary.sh < report.txt
set -uo pipefail

verdict=""
sha=""
deploy_development=""
smoke_development=""
migrate_staging=""
deploy_staging=""
smoke_staging=""
migrate_production=""
deploy_production=""
smoke_production=""

if [ -t 0 ]; then
  echo "release-summary.sh reads its report on stdin; see the header comment for the record format." >&2
  exit 2
fi

while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    '' | \#*) continue ;;
  esac
  key="${line%% *}"
  rest="${line#"$key"}"
  # Strip every leading space, so `sha<tab>x` and `sha   x` both read as x, and a
  # key with nothing after it reads as the empty string rather than as the key.
  val="${rest#"${rest%%[![:space:]]*}"}"
  case "$key" in
    verdict) verdict="$val" ;;
    sha) sha="$val" ;;
    deploy-development) deploy_development="$val" ;;
    smoke-development) smoke_development="$val" ;;
    migrate-staging) migrate_staging="$val" ;;
    deploy-staging) deploy_staging="$val" ;;
    smoke-staging) smoke_staging="$val" ;;
    migrate-production) migrate_production="$val" ;;
    deploy-production) deploy_production="$val" ;;
    smoke-production) smoke_production="$val" ;;
    *) ;; # An extra key is the workflow telling us about something newer; ignore it.
  esac
done

label_for() {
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

res_for() {
  case "$1" in
    deploy-development) printf '%s' "$deploy_development" ;;
    smoke-development) printf '%s' "$smoke_development" ;;
    migrate-staging) printf '%s' "$migrate_staging" ;;
    deploy-staging) printf '%s' "$deploy_staging" ;;
    smoke-staging) printf '%s' "$smoke_staging" ;;
    migrate-production) printf '%s' "$migrate_production" ;;
    deploy-production) printf '%s' "$deploy_production" ;;
    smoke-production) printf '%s' "$smoke_production" ;;
  esac
}

DEV_STAGES="deploy-development smoke-development"
STAGING_STAGES="migrate-staging deploy-staging smoke-staging"
PROD_STAGES="migrate-production deploy-production smoke-production"

# ── refuse an unusable input ───────────────────────────────────────────────────
unusable=""
for stage in $DEV_STAGES $STAGING_STAGES $PROD_STAGES; do
  case "$(res_for "$stage")" in
    success | failure | cancelled | skipped) ;;
    *) unusable="$unusable $stage" ;;
  esac
done
if [ -n "$unusable" ]; then
  echo "::error::release-summary cannot report; these legs arrived empty or with a value GitHub never produces:${unusable} — a renamed job or a typo'd needs.<id> resolves to nothing, and a summary that guessed would be worse than no summary"
  exit 1
fi

# ── the per-environment evaluation ─────────────────────────────────────────────
# Sets STATUS (shipped | deployed-unverified | not-shipped | not-attempted) and WHY.
#
# deployed-unverified is the state a green deploy plus a red probe produces: the code
# is live, its verification is not. It is deliberately NOT spelled "not-shipped",
# because that word is what an operator rolls back on.
#
# not-attempted means no leg of that environment ran at all, which is a different
# fact from "a leg ran and did not succeed", and an operator reading the run page
# needs them apart: the first one is the pipeline protecting production, the second
# one is the pipeline failing to.
evaluate() {
  stages="$1"
  prior="$2" # environment upstream of this one in the chain, "nearest first", may be empty
  all_skipped=yes
  first_bad=""
  count=0
  for stage in $stages; do
    count=$((count + 1))
    r="$(res_for "$stage")"
    [ "$r" = "skipped" ] || all_skipped=no
    if [ -z "$first_bad" ] && [ "$r" != "success" ]; then first_bad="$stage"; fi
  done

  if [ "$verdict" != "proceed" ]; then
    STATUS="not-attempted"
    WHY="not attempted — gate verdict=$(verdict_word)"
    return 0
  fi
  if [ "$all_skipped" = "yes" ]; then
    # Everything was skipped although CI passed: something upstream broke, and that
    # is the sentence worth printing. The chain is development -> staging -> production
    # for the purposes of a skip, EXCEPT that development is not a gate on anything
    # (Decision F), so a red development never explains a skipped staging leg — it
    # only explains a cancelled run, where naming the first leg that stopped is still
    # the most useful thing available.
    # `prior` is the upstream chain ordered nearest-leg-first: staging's three legs,
    # then development's two. The first one that actually stopped is the reason.
    cause=""
    for stage in $prior; do
      r="$(res_for "$stage")"
      # A `skipped` upstream leg is a symptom, not a cause, so the search walks past
      # it to the leg that actually stopped.
      if [ -z "$cause" ] && [ "$r" != "success" ] && [ "$r" != "skipped" ]; then
        cause="$stage"
      fi
    done
    if [ -n "$cause" ]; then
      STATUS="not-attempted"
      WHY="not attempted — $(label_for "$cause") = $(res_for "$cause")"
    else
      STATUS="not-attempted"
      WHY="not attempted — $(label_for "$first_bad") = $(res_for "$first_bad")"
    fi
    return 0
  fi
  if [ -z "$first_bad" ]; then
    STATUS="shipped"
    WHY="all $count legs green"
    return 0
  fi
  # A deploy that succeeded is a deploy that happened, whatever the verifier said
  # afterwards — so the two states must not share one word. Measured 2026-12-20 on
  # train 50666034675: all three development deploys were green, its frontend-web
  # smoke was red, and the line printed `development=not-shipped`. A reader trying to
  # decide "do I roll back?" was told the opposite of the truth: the build WAS live,
  # merely unverified. `not-shipped` is now reserved for an environment whose code did
  # not go out, which is the distinction the whole file exists to make.
  deploy_stage=""
  for stage in $stages; do case "$stage" in deploy-*) deploy_stage="$stage" ;; esac; done
  if [ -n "$deploy_stage" ] && [ "$(res_for "$deploy_stage")" = "success" ]; then
    STATUS="deployed-unverified"
    WHY="$(label_for "$deploy_stage") succeeded — the build IS live; $(label_for "$first_bad") = $(res_for "$first_bad")"
    return 0
  fi
  STATUS="not-shipped"
  WHY="$(label_for "$first_bad") = $(res_for "$first_bad")"
}

verdict_word() {
  if [ -n "$verdict" ]; then
    printf '%s' "$verdict"
  else
    printf 'absent'
  fi
}

# prior chains, nearest environment first
evaluate "$DEV_STAGES" ""
dev_status="$STATUS"
dev_why="$WHY"
evaluate "$STAGING_STAGES" "$DEV_STAGES"
staging_status="$STATUS"
staging_why="$WHY"
evaluate "$PROD_STAGES" "$STAGING_STAGES $DEV_STAGES"
prod_status="$STATUS"
prod_why="$WHY"

# Nine characters, which is the width release-gates.py's own summary uses for a tip
# sha. An empty `sha` record (the gate job never ran, so its output is empty) falls
# back to the commit the workflow itself was triggered on, and only then to `unknown`.
chosen="$sha"
if [ -z "$chosen" ]; then chosen="${GITHUB_SHA:-}"; fi
if [ -z "$chosen" ]; then chosen="unknown"; fi
short="$(printf '%s' "$chosen" | cut -c1-9)"

# ── the annotation ─────────────────────────────────────────────────────────────
# One line, machine-greppable, in the run's annotation list — because the step
# summary is easy to miss and the annotations panel is what the Actions UI shows a
# reader who clicked "the run is red, what broke".
level="notice"
if [ "$verdict" = "proceed" ] && [ "$prod_status" != "shipped" ]; then
  # The only case that has actually cost time here: CI said go, staging refused the
  # upload, and the run looked like a deploy attempt rather than a production no-op.
  level="warning"
fi
echo "::${level} title=Release outcome::${short} verdict=$(verdict_word) development=${dev_status} staging=${staging_status} production=${prod_status}"

# ── the markdown ───────────────────────────────────────────────────────────────
md=""
md="${md}### Release outcome"$'\n\n'
if [ "$dev_status" = "not-attempted" ] && [ "$staging_status" = "not-attempted" ] &&
  [ "$prod_status" = "not-attempted" ]; then
  md="${md}**Nothing was deployed by this run.** verdict=$(verdict_word)"$'\n\n'
elif [ "$prod_status" = "shipped" ]; then
  md="${md}**Production was updated by this run** — \`${short}\` deployed and passed its own probe."$'\n\n'
else
  md="${md}**Production was NOT updated by this run** (${prod_why})."$'\n\n'
fi
md="${md}| environment | outcome | why |"$'\n'
md="${md}| --- | --- | --- |"$'\n'
md="${md}| development | ${dev_status} | ${dev_why} |"$'\n'
md="${md}| staging | ${staging_status} | ${staging_why} |"$'\n'
md="${md}| production | ${prod_status} | ${prod_why} |"$'\n'
md="${md}"$'\n'
if [ "$verdict" = "proceed" ] && [ "$prod_status" != "shipped" ]; then
  md="${md}- \`proceed\` is a permission, not an outcome: the gate only proves this commit's CI was green."$'\n'
fi
if [ -z "$verdict" ]; then
  md="${md}- the gate step wrote no verdict, so the gate job itself was skipped or cancelled — release.yml gates every job on \`vars.RAILWAY_DEPLOY_ENABLED == 'true'\`."$'\n'
fi
md="${md}- development does not gate the rest of the chain (Decision F), so a red development leg is not why staging or production is missing."$'\n'

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  printf '%s' "$md" >>"$GITHUB_STEP_SUMMARY"
else
  printf '%s\n' "$md"
fi

exit 0
