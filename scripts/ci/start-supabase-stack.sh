#!/usr/bin/env bash
# start-supabase-stack.sh — boot the repo's local Supabase stack inside a runner,
# retry the boot the way a boot needs retrying, and publish the four values the
# integration specs gate on into the job environment.
#
# WHY A SEPARATE SCRIPT INSTEAD OF `with-retry.sh supabase start`
# A half-started stack leaves containers holding the ports in supabase/config.toml
# (db 54322, api 54321, shadow 54320, pooler 54329, studio 54323, inbucket 54324),
# so a naive second attempt fails on "address already in use" instead of on the
# transient that broke the first one. The retry therefore has to tear the stack
# down between attempts. with-retry.sh deliberately does not know about that; this
# script does one thing (retry a teardown-and-restart) and then hands the job the
# keys, so the workflow stays declarative.
#
# WHY THE FULL STACK AND NOT THE REPO'S PLAIN-POSTGRES SHIM
# integration-verify.yml starts postgis/postgis and loads
# scripts/ci/supabase-compat-prelude.sql, which is right for the Go suites. It is
# not enough for these nine specs, because what they prove is decided by the real
# services and by nothing a psql shim can fake:
#   * storage — an over-limit upload and a disallowed mime must come back with the
#     machine codes describeStorageFailure claims to recognise
#     (frontend-web/tests/integration/voting/contest-template-storage.test.ts:1-30);
#   * PostgREST + roles — service-only RPC and RLS deny-by-omission, including the
#     anon client being refused (frontend-web/tests/integration/photo-jobs.test.ts:355-380);
#   * GoTrue — the specs authenticate.
#
# SECRETS: the anon and service-role keys are written to $GITHUB_ENV and never
# printed. The stack is ephemeral (a runner-local project, destroyed with the job),
# so its keys are not production credentials — but printing a bearer token into a
# retained Actions log is a habit this repo has already agreed to break nowhere.
set -uo pipefail

ATTEMPTS="${SUPABASE_START_ATTEMPTS:-4}"
BASE_DELAY="${SUPABASE_START_BASE_DELAY_S:-15}"
LOG="${TMPDIR:-/tmp}/supabase-start.log"
HEALTH_TRIES="${SUPABASE_HEALTH_TRIES:-60}"

# `supabase stop` on a stack that never started is not an error, and on the first
# loop it is guaranteed not to have started.
cleanup() {
  supabase stop --no-backup > /dev/null 2>&1 || true
}

started=0
for i in $(seq 1 "$ATTEMPTS"); do
  echo "::group::supabase start — attempt $i/$ATTEMPTS"
  # A fresh runner has no ~/.cache/supabase, so this is where the ~1.5 GB of images
  # gets pulled; that is the step Docker Hub / ECR throttling kills (the same
  # `Data limit exceeded` that reded Realtor CI's migration job on 2026-11-29).
  supabase start 2>&1 | tee -a "$LOG"
  rc=${PIPESTATUS[0]}
  echo "::endgroup::"
  if [ "$rc" -eq 0 ]; then
    started=1
    break
  fi
  echo "supabase start failed (exit $rc) on attempt $i/$ATTEMPTS" >&2
  [ "$i" -lt "$ATTEMPTS" ] || break
  echo "tearing the stack down before retrying — a half-started stack holds the ports" >&2
  cleanup
  delay=$((BASE_DELAY * i))
  echo "retrying in ${delay}s" >&2
  sleep "$delay"
done

if [ "$started" -ne 1 ]; then
  echo "::error::supabase start still failing after $ATTEMPTS attempts. This is the" \
       "failure mode the design note allowed for: the fallback is a scheduled lane" \
       "against the development environment with the SAME canary, and that outcome" \
       "must be reported, not hidden (docs/superpowers/specs/" \
       "2026-11-29-contest-template-authoring-design.md D9)." >&2
  tail -60 "$LOG" 2>/dev/null || true
  docker ps -a 2>/dev/null | head -20 || true
  exit 1
fi

# Health gate: do not hand the specs a stack that answers `status` but not Kong.
#
# Field names are read through scripts/ci/supabase-status-env.py rather than
# inline, and that is not decoration: runner run 46295588784 (PR #1200) booted the
# ENTIRE stack — every migration applied, "Started supabase local development
# setup" — and this line still failed, because Supabase CLI 2.114.0 prints
# `API_URL` and the inline `.get("api_url")` used here returned "". Empty string,
# exit 0, stack healthy. The reader refuses on a missing or empty field instead, so
# a spelling change stops this script instead of silently skipping nine specs.
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
status_json="${TMPDIR:-/tmp}/supabase-status.json"
supabase status -o json > "$status_json"
field() { # name — prints one value, or refuses with the keys it did find
  python3 "$HERE/supabase-status-env.py" --field "$1" --json-file "$status_json"
}
api_url="$(field api_url)" || { echo "::error::no usable api_url from supabase status" >&2; exit 1; }
db_url="$(field db_url)" || { echo "::error::no usable db_url from supabase status" >&2; exit 1; }
anon_key="$(field anon_key)" || { echo "::error::no usable anon_key from supabase status" >&2; exit 1; }
service_role_key="$(field service_role_key)" || {
  echo "::error::no usable service_role_key from supabase status" >&2; exit 1; }
echo "status keys seen: $(python3 -c 'import json,sys; print(sorted(json.load(open(sys.argv[1]))))' "$status_json" 2>/dev/null || echo unparseable)"

for n in $(seq 1 "$HEALTH_TRIES"); do
  if curl -fsS --max-time 5 "$api_url/auth/v1/health" > /dev/null 2>&1; then
    echo "auth healthy at $api_url after ${n}s"
    break
  fi
  [ "$n" -lt "$HEALTH_TRIES" ] || {
    echo "::error::$api_url never became healthy in $HEALTH_TRIES tries" >&2
    supabase status || true
    exit 1
  }
  sleep 1
done

emit() { # name value — into GITHUB_ENV when running under Actions, else exported
  if [ -n "${GITHUB_ENV:-}" ]; then
    printf '%s=%s\n' "$1" "$2" >> "$GITHUB_ENV"
  else
    printf 'export %s=%q\n' "$1" "$2"
  fi
}

# The specs read exactly these four (grep -ho 'process.env.[A-Z_]+' across
# tests/integration): NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY gate
# every describe, NEXT_PUBLIC_SUPABASE_ANON_KEY gates the RLS cases.
# SPOTLIGHT_ADMIN_API_KEY is deliberately absent — the admin-key spec sets its own
# fixture in-process (voting/contest-template-storage.test.ts:51-53).
emit NEXT_PUBLIC_SUPABASE_URL "${NEXT_PUBLIC_SUPABASE_URL:-$api_url}"
# The keys stay in shell variables. The previous version wrote them to
# /tmp/supabase-keys.txt and read them back, which put a service-role JWT in a
# world-readable temp file for no reason; the reader already refused on an empty
# value, so the round trip bought nothing.
emit NEXT_PUBLIC_SUPABASE_ANON_KEY "$anon_key"
emit SUPABASE_SERVICE_ROLE_KEY "$service_role_key"
emit SUPABASE_DB_URL "$db_url"
echo "stack up; api_url=$api_url; 2 keys + db url written to the job environment (not printed)"
