#!/usr/bin/env bash
# Read back what an environment is ACTUALLY serving. A green `railway up` proves a
# deployment reached SUCCESS; it does not prove the bytes changed, and for a
# frontend there is no commit echo to read at all.
#
# Required env:
#   SERVICE       backend | frontend-web | frontend-admin
#   RAILWAY_ENV_NAME   development | staging | production
#   SHA           the commit that should now be served
# Optional env:
#   REQUIRE_READYZ       'true' (default) makes a non-200 /readyz a FAILURE.
#                        Set 'false' for development: its backend /readyz answers
#                        503 today because its DB pool is unreachable — a
#                        pre-existing condition, unrelated to any release, and a
#                        hard requirement there would halt every release.
#   EXPECT_FINGERPRINT   the pre-deploy frontend digest. Compared, never required.
#   PROBE_TIMEOUT        curl -m seconds per frontend probe (default 45).
#   SMOKE_ATTEMPTS       frontend probes before giving up (default 5).
#   SMOKE_GAP            seconds between frontend probes (default 10).
#   SLOW_WARN_S          a 200 slower than this warns instead of passing silently
#                        (default 20) — the page works, its dependency is hurting.
#   TOUCHED              'true' (default) — this commit changed the service's files,
#                        so an unchanged digest is worth a warning. 'false' means
#                        the digest is expected to be identical and no warning is
#                        emitted.
#   SUMMARY        defaults to $GITHUB_STEP_SUMMARY, else /dev/null

set -uo pipefail

: "${SERVICE:?required: SERVICE}"
: "${RAILWAY_ENV_NAME:?required: RAILWAY_ENV_NAME}"
: "${SHA:?required: SHA}"
REQUIRE_READYZ="${REQUIRE_READYZ:-true}"
EXPECT_FINGERPRINT="${EXPECT_FINGERPRINT:-}"
TOUCHED="${TOUCHED:-true}"
PROBE_TIMEOUT="${PROBE_TIMEOUT:-45}"
SMOKE_ATTEMPTS="${SMOKE_ATTEMPTS:-5}"
SMOKE_GAP="${SMOKE_GAP:-10}"
SLOW_WARN_S="${SLOW_WARN_S:-20}"
SUMMARY="${SUMMARY:-${GITHUB_STEP_SUMMARY:-/dev/null}}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Sourced, not copied: the URL table exists in exactly one file so the pre-deploy
# fingerprint and this post-deploy probe cannot disagree about the host.
. "$HERE/railway-urls.sh"

BASE="$(railway_url "$RAILWAY_ENV_NAME" "$SERVICE")"
if [ -z "$BASE" ]; then
  echo "::error::no URL recorded for $RAILWAY_ENV_NAME/$SERVICE in railway-urls.sh"
  exit 1
fi

note() { printf '%s\n' "$*" >> "$SUMMARY"; }

fail() {
  echo "::error::$*"
  note "- **$SERVICE / $RAILWAY_ENV_NAME** — FAILED: $*"
  exit 1
}

# probe <url> — one HTTP probe that cannot misreport its own outcome. It sets
# PROBE_RC / PROBE_CODE / PROBE_TIME / PROBE_BYTES / PROBE_ERR.
#
# The old helper was `curl -w '%{http_code}' … || echo 000`. curl emits its -w
# line for the last response it saw and THEN exits non-zero if the body stalls, so
# `|| echo 000` appended to the code it had already printed: development's
# frontend-web on 2026-12-20 answered 200, stalled at 20,077 bytes, and the leg
# failed as `::error::/ answered 200000` — a string naming neither the status nor
# the fault (curl exit 28, "Operation timed out … with 20077 bytes received").
probe() {
  local out rc=0
  out="$(curl -s -o /dev/null -w '%{http_code}|%{time_total}|%{size_download}|%{errormsg}' \
           -m "$PROBE_TIMEOUT" -L "$1" 2>/dev/null)" || rc=$?
  PROBE_RC="$rc"
  IFS='|' read -r PROBE_CODE PROBE_TIME PROBE_BYTES PROBE_ERR <<< "${out:-000||||}"
  PROBE_CODE="${PROBE_CODE:-000}"
}

# code <url> — the status code alone when the transfer completed, or a string that
# names both the observed code and curl's exit, so a stalled response can never
# compare equal to 200.
code() {
  probe "$1"
  if [ "$PROBE_RC" -eq 0 ]; then
    printf '%s' "$PROBE_CODE"
  else
    printf 'http=%s,curl-exit=%s' "$PROBE_CODE" "$PROBE_RC"
  fi
}

note "### smoke: $SERVICE / $RAILWAY_ENV_NAME"
note "- host: $BASE"

case "$SERVICE" in
  backend)
    # POLL, do not read once: the deployment reports SUCCESS before the process has
    # necessarily finished booting (cold start measured at ~25s locally).
    served=""
    for attempt in $(seq 1 20); do
      body="$(curl -s -m 30 "$BASE/api/v1/public/build" || true)"
      served="$(printf '%s' "$body" | jq -r '.commit // empty' 2>/dev/null || true)"
      if [ "$served" = "$SHA" ]; then break; fi
      echo "  attempt $attempt/20 — serving ${served:-<nothing>}, want $SHA"
      sleep 15
    done
    # The build endpoint reports `source: "ldflags"` and the stamped BUILD_COMMIT.
    # If it echoes an older SHA the new image is not the one serving traffic, which
    # is the exact failure a green deployment can hide.
    [ "$served" = "$SHA" ] || fail "serving ${served:-<nothing>} after 5 minutes, expected $SHA"
    started="$(printf '%s' "$body" | jq -r '.started_at // empty' 2>/dev/null || true)"
    uptime="$(printf '%s' "$body" | jq -r '.uptime_seconds // empty' 2>/dev/null || true)"
    note "- served commit: \`$served\`"
    note "- process started: ${started:-unknown} (uptime ${uptime:-unknown}s)"
    echo "backend is serving $SHA (started ${started:-unknown})"

    [ "$(code "$BASE/healthz")" = 200 ] || fail "/healthz did not answer 200"
    note "- /healthz: 200"

    ready="$(code "$BASE/readyz")"
    if [ "$ready" = 200 ]; then
      note "- /readyz: 200"
    elif [ "$REQUIRE_READYZ" = true ]; then
      fail "/readyz answered $ready"
    else
      # Recorded, not failed. development's DB pool is unreachable today.
      echo "::warning::$RAILWAY_ENV_NAME backend /readyz answered $ready (not required in $RAILWAY_ENV_NAME)"
      note "- /readyz: $ready — warning only, not required in $RAILWAY_ENV_NAME"
    fi
    ;;

  frontend-web|frontend-admin)
    path="/"
    [ "$SERVICE" = frontend-admin ] && path="/admin/login"
    got=""
    # POLL, do not read once: this file states the rule for the backend above ("the
    # deployment reports SUCCESS before the process has necessarily finished
    # booting") but only implemented it there. One `curl -m 30` read made a warm
    # cache or a slow dependency a release-stopping red, which is the direct cause
    # of the 2026-12-20 development failure.
    for attempt in $(seq 1 "$SMOKE_ATTEMPTS"); do
      probe "$BASE$path"
      if [ "$PROBE_RC" -eq 0 ] && [ "$PROBE_CODE" = 200 ]; then
        got=200
        break
      fi
      echo "  attempt $attempt/$SMOKE_ATTEMPTS — $path http=${PROBE_CODE:-?} curl-exit=${PROBE_RC}${PROBE_ERR:+ ($PROBE_ERR)}"
      [ "$attempt" -lt "$SMOKE_ATTEMPTS" ] && sleep "$SMOKE_GAP"
    done
    [ "$got" = 200 ] || fail "$path never answered 200 in $SMOKE_ATTEMPTS attempts — last http=${PROBE_CODE:-?} curl-exit=${PROBE_RC}${PROBE_ERR:+ — $PROBE_ERR}"
    note "- $path: 200 in ${PROBE_TIME:-?}s (${PROBE_BYTES:-?} bytes, attempt $attempt)"

    # A 200 that needed tens of seconds is a working page on a hurting dependency.
    # Say so loudly, but do not halt the release: this environment's database plane
    # is already tolerated for the backend via REQUIRE_READYZ=false, and a red here
    # blocks staging and production for a condition the code did not cause.
    if awk -v t="${PROBE_TIME:-0}" -v w="$SLOW_WARN_S" 'BEGIN { exit !(t+0 > w+0) }'; then
      echo "::warning::$RAILWAY_ENV_NAME/$SERVICE $path answered 200 only after ${PROBE_TIME}s (per-probe budget ${PROBE_TIMEOUT}s, ${PROBE_BYTES} bytes). The service serves; something behind it is slow — check its database."
      note "- **WARNING: $path took ${PROBE_TIME}s to answer 200** — slow dependency, not a failed deploy."
    fi

    # A frontend echoes no commit, so the digest is the only available evidence.
    now="$(bash "$HERE/frontend-fingerprint.sh" "$BASE$path")"
    note "- chunk fingerprint: \`$now\`${EXPECT_FINGERPRINT:+ (was \`$EXPECT_FINGERPRINT\`)}"

    if [ -n "$EXPECT_FINGERPRINT" ] && [ "$now" = "$EXPECT_FINGERPRINT" ] && [ "$TOUCHED" = true ]; then
      # A WARNING, never a failure: an unchanged digest can also mean the commit
      # touched only server-side code, or that the CDN is still warm. But it must
      # be loud, because for production frontend-web it is the difference between
      # "released" and "still serving October's bytes" — and a mobile store build
      # bakes EXPO_PUBLIC_API_BASE_URL at submission time (eas.json:65), so it
      # cannot be re-pointed without a new submission.
      echo "::warning::$RAILWAY_ENV_NAME/$SERVICE still serves the SAME chunks as before this deploy (fingerprint $now). This commit touched $SERVICE's files, so the bytes should have changed."
      note "- **WARNING: the served chunks did not change** even though this commit touched \`$SERVICE\`."
    fi
    ;;

  *)
    fail "unknown service '$SERVICE' — railway-smoke.sh handles backend, frontend-web, frontend-admin"
    ;;
esac

note "- result: PASS"
echo "=== smoke PASS: $SERVICE/$RAILWAY_ENV_NAME ==="
