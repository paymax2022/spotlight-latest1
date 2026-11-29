#!/usr/bin/env bash
# test-supabase-status-env.sh — prove the status reader refuses rather than
# handing the lane an empty URL, on the key spellings that really exist.
#
# WHY THIS EXISTS
# Runner run 46295588784 (PR #1200, 2026-11-29) is the reason. `supabase start`
# SUCCEEDED there — every migration applied, "Started supabase local development
# setup" — and the lane still died, on this repository's own reader: it asked for
# `api_url` and Supabase CLI 2.114.0 prints `API_URL`. An empty value with a
# non-empty stack is the worst possible combination, because the nine specs then
# self-skip and vitest exits 0; the canary caught it (rc=2, "No such file or
# directory"), but a lane should not depend on the canary to notice that the
# script before it gave up quietly.
#
# So this pins the reader's contract against the captured key list, in every
# spelling: uppercase (what 2.114.0 emits), lowercase (what the script assumed),
# mixed (what a future release could do), and the refusals — absent key, empty
# key, non-JSON stdout, a value with a newline. Each refusal must exit non-zero
# AND print nothing on stdout, because the caller does `x="$(…)"`.
#
# No network, no Docker, no stack: the fixtures are recorded JSON.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
READER="${READER:-$REPO/scripts/ci/supabase-status-env.py}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/supabase-status-env.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   %s\n' "$1"; }
ko() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }

# run <label> <want_rc> <want_stdout> <field> <json-file> [want_stderr_substr]
run() {
  local label="$1" want_rc="$2" want_out="$3" field="$4" file="$5" want_err="${6:-}"
  local out err rc
  out="$(python3 "$READER" --field "$field" --json-file "$file" 2>"$WORK/stderr.txt")"
  rc=$?
  err="$(cat "$WORK/stderr.txt")"
  if [ "$rc" != "$want_rc" ]; then ko "$label: rc=$rc, want $want_rc"; return; fi
  if [ -n "$want_out" ] && [ "$out" != "$want_out" ]; then
    ko "$label: stdout='$out', want '$want_out'"; return
  fi
  if [ "$want_rc" != "0" ] && [ -n "$out" ]; then
    ko "$label: refused but printed '$out' — the caller would use it"; return
  fi
  if [ -n "$want_err" ] && ! printf '%s' "$err" | grep -qF -- "$want_err"; then
    ko "$label: stderr lacks '$want_err' (got: $(printf '%s' "$err" | head -2 | tr '\n' ' '))"; return
  fi
  ok "$label"
}

# --- the shape CLI 2.114.0 actually printed in the runner (keys verbatim, values
#     reduced to fakes: the real JWTs are this runner-local default set and have no
#     business living in a repository) -------------------------------------------
cat > "$WORK/upper.json" <<'JSON'
{
  "API_URL": "http://127.0.0.1:54321",
  "DB_URL": "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  "ANON_KEY": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.FAKEANON",
  "SERVICE_ROLE_KEY": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.FAKESERVICE",
  "JWT_SECRET": "FAKESECRET",
  "STUDIO_URL": "http://127.0.0.1:54323",
  "REST_URL": "http://127.0.0.1:54321/rest/v1"
}
JSON

python3 - "$WORK/lower.json" "$WORK/upper.json" <<'PY'
import json, sys
out, src = sys.argv[1], sys.argv[2]
d = {k.lower(): v for k, v in json.load(open(src)).items()}
json.dump(d, open(out, "w"))
PY

python3 - "$WORK/mixed.json" "$WORK/upper.json" <<'PY'
import json, sys
out, src = sys.argv[1], sys.argv[2]
d = json.load(open(src))
json.dump({("Api_Url" if k == "API_URL" else k.lower()): v for k, v in d.items()}, open(out, "w"))
PY

printf 'WARN: config section [inbucket] is deprecated.\n{"API_URL":"http://127.0.0.1:54321"}\n' > "$WORK/warn.json"
: > "$WORK/empty.json"
printf '{"API_URL": null, "DB_URL": ""}\n' > "$WORK/hollow.json"
printf '["API_URL"]\n' > "$WORK/array.json"
python3 -c 'import json,sys; json.dump({"API_URL":"http://a\nb"}, open(sys.argv[1],"w"))' "$WORK/newline.json"
python3 -c 'import json,sys; json.dump({"API_URL":"  "}, open(sys.argv[1],"w"))' "$WORK/blank.json"

# --- the three spellings must all work -----------------------------------------
run "uppercase API_URL (what 2.114.0 prints)" 0 "http://127.0.0.1:54321" api_url "$WORK/upper.json"
run "lowercase api_url (what the script assumed)" 0 "http://127.0.0.1:54321" api_url "$WORK/lower.json"
run "mixed Api_Url" 0 "http://127.0.0.1:54321" api_url "$WORK/mixed.json"
run "--field casing is irrelevant too" 0 "http://127.0.0.1:54321" API_URL "$WORK/lower.json"
run "db_url from the capture" 0 "postgresql://postgres:postgres@127.0.0.1:54322/postgres" db_url "$WORK/upper.json"
run "service_role_key reads back exactly" 0 "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.FAKESERVICE" service_role_key "$WORK/upper.json"

# --- refusals: non-zero, silent stdout, a message that names the problem --------
run "absent field -> 2, lists the keys" 2 "" pooler_url "$WORK/upper.json" "keys present"
run "null value -> 2" 2 "" api_url "$WORK/hollow.json" "present but empty"
run "empty string -> 2" 2 "" db_url "$WORK/hollow.json" "present but empty"
run "whitespace-only -> 2" 2 "" api_url "$WORK/blank.json" "present but empty"
run "newline in value -> 2" 2 "" api_url "$WORK/newline.json" "newline"
run "WARN on stdout -> 2, not JSON" 2 "" api_url "$WORK/warn.json" "not JSON"
run "empty output -> 2" 2 "" api_url "$WORK/empty.json" "printed nothing"
run "top-level array -> 2" 2 "" api_url "$WORK/array.json" "not an object"
run "blank --field -> 2" 2 "" "   " "$WORK/upper.json" "blank"
run "missing file -> 2" 2 "" api_url "$WORK/nope.json" "cannot read"

# --- a value must arrive as exactly one line ------------------------------------
lines="$(python3 "$READER" --field anon_key --json-file "$WORK/upper.json" | wc -l | tr -d ' ')"
[ "$lines" = "1" ] && ok "stdout is exactly one line" || ko "stdout was $lines lines"

# --- the real bug, reproduced ---------------------------------------------------
# The lane that failed did so because a caller that only tried `api_url` got an
# empty string with rc 0 from its own inline python. Feed THIS reader the old
# spelling against the new capture and it must refuse, loudly.
out="$(python3 -c '
import json,sys
d=json.load(open(sys.argv[1]))
print(d.get("api_url") or "")
' "$WORK/upper.json")"
rc=$?
if [ "$rc" = "0" ] && [ -z "$out" ]; then
  ok "the OLD inline reader still reproduces the failure (empty + rc 0) — proof the fixture is the real shape"
else
  ko "expected the inline `.get(\"api_url\")` to yield empty with rc 0, got rc=$rc out='$out'"
fi

printf '\nsupabase-status-env: %d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
