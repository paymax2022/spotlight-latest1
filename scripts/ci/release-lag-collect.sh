#!/usr/bin/env bash
# release-lag-collect.sh — read the fleet, hand the witness its records.
#
# This is the ONLY half of the watchdog that touches the network, so it is the half
# that can time out, rate-limit, or answer nonsense. scripts/ci/release-lag-watch.sh
# stays a pure function of stdin and is the part with the fixtures. Nothing here
# writes: two GETs per plane, plus GitHub API reads.
#
# HOW THE RELEASE TARGET IS CHOSEN, and why it is not simply main's tip.
# A docs-only merge takes release.yml's `noop_docs_only` gate arm and a superseded
# train skips every leg, so its headSha is main's tip while NOTHING was supposed to
# ship. Comparing planes to that commit would page every 30 minutes until the next
# code merge — noise that trains people to ignore the one page that matters.
#
# The gate's decision is observable without reading a log: when it says "proceed",
# the deploy legs RUN (success or failure); when it says "do not ship", they are
# `skipped`. Measured on run 50666034675 (verdict proceed, then red at
# migrate-staging): its legs read `deploy Development (backend) success` and
# `deploy Staging (...) skipped`. Measured on 50664672241, the previous train, which
# reported SUCCESS having deployed nothing: every leg skipped. So the rule is
# "newest push-to-main train whose deploy-Development leg was not skipped", and the
# commit it carried is what the fleet owes its users.
#
# Plane commits come from GET /api/v1/public/build, which the backend answers from the
# build stamp compiled into the binary (backend/internal/handlers, and release.yml's
# own pre-deploy fingerprint step). A service that answers nothing yields "none",
# which the witness treats as stale — never as healthy.
#
# Database state comes from GET /readyz -> .components.db, whose vocabulary is
# up | down | not_configured (backend/internal/handlers/admin_overview.go, Ready).
# "down" is what the handler writes after a 2 s ping failure; a request that never
# answered is NOT proof of a dead database, so it becomes "unknown", which the witness
# reports without claiming an outage.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

REPO="${GITHUB_REPOSITORY:-}"
[ -n "$REPO" ] || REPO="$(git config --get remote.origin.url 2>/dev/null | sed -E 's#.*[:/]([^/]+/[^/.]+)(\.git)?$#\1#')"
GRACE="${GRACE_MINUTES:-45}"
PLANES="development staging production"

say() { printf '%s\n' "$*" >&2; }

# --- 1. the commit the fleet owes, and the train that was meant to ship it ------
target_sha=''
target_run=''
target_status=''
target_conclusion=''
target_updated=''
for id in $(gh run list --repo "$REPO" --workflow release.yml --event push \
              --limit "${SCAN_LIMIT:-12}" --json databaseId -q '.[].databaseId' 2>/dev/null); do
  blob="$(gh api "repos/$REPO/actions/runs/$id/jobs" -q \
    '[.jobs[] | select(.name | startswith("deploy Development")) | .conclusion // "none"] | join(",")' 2>/dev/null)"
  case ",$blob," in
    *,skipped,*) continue ;;          # gate said do-not-ship (noop_docs_only / superseded)
    '') say "run $id: no deploy-Development leg readable, skipping"; continue ;;
    *,none,) : ;;                      # still queued — not skipped, so it is a candidate
  esac
  tsv="$(gh api "repos/$REPO/actions/runs/$id" -q \
    '[.head_sha, .id, .status, (.conclusion // "-"), .updated_at] | @tsv' 2>/dev/null)"
  IFS=$'\t' read -r target_sha target_run target_status target_conclusion target_updated <<<"$tsv"
  break
done

if [ -z "$target_sha" ]; then
  echo "::warning::no release train in the last ${SCAN_LIMIT:-12} runs attempted a deploy (all legs skipped) — nothing to compare the fleet against"
  exit 0
fi

age_minutes="$(python3 -c '
import datetime, sys
t = sys.argv[1].replace("Z", "+00:00")
then = datetime.datetime.fromisoformat(t)
now = datetime.datetime.now(datetime.timezone.utc)
print(max(0, int((now - then).total_seconds() // 60)))' "$target_updated" 2>/dev/null)"
case "$age_minutes" in
  ''|*[!0-9]*) echo "::warning::could not turn train close time '$target_updated' into a whole-minute age — refusing to judge"; exit 2 ;;
esac

say "release target $target_sha (train $target_run $target_status/$target_conclusion, closed $target_updated, ${age_minutes} min ago, grace ${GRACE} min)"

# --- 2. what each plane actually serves ---------------------------------------
records=(
  "tip $target_sha"
  "train_run $target_run"
  "train_status $target_status"
  "train_conclusion $target_conclusion"
  "age_minutes $age_minutes"
)
source scripts/ci/railway-urls.sh
for plane in $PLANES; do
  base="$(railway_url "$plane" backend)"
  if [ -z "$base" ]; then
    say "plane $plane: no URL in scripts/ci/railway-urls.sh"
    records+=("${plane}_commit none" "${plane}_db unknown")
    continue
  fi
  build="$(curl -fsS -m 25 "$base/api/v1/public/build" 2>/dev/null | jq -r '.commit // "none"' 2>/dev/null)"
  case "$build" in ''|*[!0-9a-f]*) build='none' ;; esac
  # NOT `-f`: /readyz answers 503 precisely when the database is down, and the verdict
  # is in that body. Measured 2026-12-21 on the live fleet — development and staging
  # both return `503 {"components":{"db":"down",...},"reason":"database ping failed"}`,
  # production `200 {"components":{"db":"up",...}}`. Fail on the status here and the
  # watchdog loses the one field that names the cause of the outage it exists to catch.
  ready="$(curl -sS -m 25 "$base/readyz" 2>/dev/null | jq -r '.components.db // "unknown"' 2>/dev/null)"
  case "$ready" in
    up) db='up' ;;
    down) db='down' ;;
    *) db='unknown' ;;
  esac
  say "plane $plane: commit ${build:0:9} db:$db"
  records+=("${plane}_commit $build" "${plane}_db $db")
done

# --- 3. the witness decides, and its exit code is the page ---------------------
printf '%s\n' "${records[@]}" | GRACE_MINUTES="$GRACE" bash scripts/ci/release-lag-watch.sh
rc=$?
say "witness exit $rc"
exit "$rc"
