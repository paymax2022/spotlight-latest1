#!/usr/bin/env bash
# test-release-lag-watch.sh — prove the lag witness reports the fleet state it is
# handed, and stays quiet when the fleet state is fine.
#
# WHY THIS EXISTS
# On 2026-12-20 the release train for `e85b3b258` went red in `migrate staging
# database` at 19:33Z and the fleet sat half-released for five hours: development
# served the new commit (measured: `/api/v1/public/build` echoes
# e85b3b258a9f8c51e9fe7da69f7defecd836b2bb, started 19:35:18Z) while staging and
# production still served `4a2194af6` from 2026-12-18. Nothing noticed. The train
# colour was red, and the *previous* train (`50664672241`, for `93c632c4a`) was
# green while deploying nothing, because a superseded train skips every leg and a
# run whose jobs all skipped reports SUCCESS. So colour is not a signal, and the
# only signal that survives is "what does each plane actually serve".
#
# Like scripts/ci/release-summary.sh, the witness under test is a PURE FUNCTION of
# its stdin records: it never touches the network, so it cannot time out,
# rate-limit, or need a credential, and every branch below is reachable with a
# fixture instead of an outage.
#
# House pattern (test-railway-deploy-retry.sh, test-f2-token-probe.sh): check the
# VALUE, and include cases that must NOT fire — a witness that prints ::error:: for
# every input is as useless as one that never prints it.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

WIT=scripts/ci/release-lag-watch.sh
fails=0
checks=0

# Full-40-hex shas, because the witness validates the shape and a short sha would
# make T8's malformed-input case ambiguous.
TIP=e85b3b258a9f8c51e9fe7da69f7defecd836b2bb
OLD=4a2194af6d34312fbdcdb092c7d173b2cbee48e6

# common <train_status> <train_conclusion> <age> <dev> <stg> <prd> <devdb> <stgdb> <prddb>
# -> the whole stdin blob as one value. It must be QUOTED at every call site: the
# records are newline-separated, and an unquoted expansion would word-split each
# record into two arguments.
common() {
  printf '%s\n' \
    "tip $TIP" \
    'train_run 50666034675' \
    "train_status $1" \
    "train_conclusion $2" \
    "age_minutes $3" \
    "development_commit $4" \
    "staging_commit $5" \
    "production_commit $6" \
    "development_db $7" \
    "staging_db $8" \
    "production_db $9"
}

# run <label> <want-rc> <want-error-count> <want-warning-count> <grace> <records>
run() {
  local label="$1" want_rc="$2" want_err="$3" want_warn="$4" grace="$5" rec="$6"
  checks=$((checks + 1))
  local out rc nerr nwarn
  out=$(printf '%s\n' "$rec" | GRACE_MINUTES="$grace" bash "$WIT" 2>&1); rc=$?
  nerr=$(printf '%s\n' "$out" | grep -c '^::error::' || true)
  nwarn=$(printf '%s\n' "$out" | grep -c '^::warning::' || true)
  if [ "$rc" = "$want_rc" ] && [ "$nerr" = "$want_err" ] && [ "$nwarn" = "$want_warn" ]; then
    echo "ok   $label  rc=$rc err=$nerr warn=$nwarn"
  else
    echo "NOT OK $label  rc=$rc(want $want_rc) err=$nerr(want $want_err) warn=$nwarn(want $want_warn)"
    printf '%s\n' "$out" | grep -E '^::|rc' | sed -n '1,8p' | sed 's/^/       | /'
    fails=$((fails + 1))
  fi
  LAST_OUT="$out"
}

expect_grep() { # <label> <pattern> [absent]
  checks=$((checks + 1))
  if [ "${3:-present}" = present ]; then
    grep -q "$2" <<<"$LAST_OUT" \
      && echo "ok   $1" || { echo "NOT OK $1 (missing: $2)"; fails=$((fails + 1)); }
  else
    grep -q "$2" <<<"$LAST_OUT" \
      && { echo "NOT OK $1 (found, must be absent: $2)"; fails=$((fails + 1)); } \
      || echo "ok   $1"
  fi
}

# T1 — the healthy fleet. Every plane serves the tip; nothing may fire.
run T1-current-fleet 0 0 0 45 \
  "$(common completed success 120 "$TIP" "$TIP" "$TIP" up up up)"

# T2 — MEASURED 2026-12-20 state: development shipped, staging and production did
# not, and the train went red. Two errors, each carrying the recovery command.
run T2-half-released 1 2 1 45 \
  "$(common completed failure 300 "$TIP" "$OLD" "$OLD" down down up)"
expect_grep "T2 names the rerun command" 'gh run rerun 50666034675 --failed'
expect_grep "T2 attributes exactly the stale planes" '^::error::staging '
expect_grep "T2 does not blame development, which DID deploy" '^::error::development' absent
expect_grep "T2 says staging's own database is down" 'staging .*db:down'

# T3 — a train in flight is not a lag. A healthy train ran 18:54:28Z -> 19:38:03Z
# (44 min), so mid-train every plane is legitimately stale.
run T3-train-in-flight 0 0 0 45 \
  "$(common in_progress - 5 "$TIP" "$OLD" "$OLD" up up up)"
expect_grep "T3 says a train is in flight" 'in flight'

# T4 — the superseded-green lie: run concluded success, a plane is still behind.
run T4-green-but-stale 1 1 0 45 \
  "$(common completed success 300 "$TIP" "$TIP" "$OLD" up up up)"

# T5 — production's own database down is an outage on its own, with zero lag.
run T5-prod-db-down 1 1 0 45 \
  "$(common completed success 120 "$TIP" "$TIP" "$TIP" up up down)"
expect_grep "T5 fires on production itself, not on lag" '^::error::production '

# T6 — a non-prod database down is a warning, not an error: it breaks no user, but
# it is exactly what stranded staging and production on 2026-12-20, so it must be
# named while the fleet is still whole rather than only after a red train.
run T6-nonprod-db-down 0 0 2 45 \
  "$(common completed success 120 "$TIP" "$TIP" "$TIP" down down up)"

# T7 — inside the grace window: the same stale planes, 10 min after a train that
# takes 44 min end to end, are not yet a finding.
run T7-within-grace 0 0 1 45 \
  "$(common completed failure 10 "$TIP" "$OLD" "$OLD" up up up)"

# T11 — the grace window is honoured, not decorative: same fixture, GRACE 5.
run T11-grace-override-applied 1 2 1 5 \
  "$(common completed failure 10 "$TIP" "$OLD" "$OLD" down down up)"

# T8 — no tip: refuse rather than compare against nothing.
checks=$((checks + 1))
out=$(printf '%s\n' 'train_run 1' 'train_status completed' 'train_conclusion success' \
  'age_minutes 300' "development_commit $TIP" "staging_commit $TIP" "production_commit $TIP" \
  'development_db up' 'staging_db up' 'production_db up' | bash "$WIT" 2>&1); rc=$?
if [ "$rc" = 2 ] && ! grep -q '^::error::' <<<"$out"; then
  echo "ok   T8 missing tip exits 2 without inventing a verdict"
else
  echo "NOT OK T8 rc=$rc"; printf '%s\n' "$out" | sed -n '1,6p' | sed 's/^/       | /'; fails=$((fails + 1))
fi

# T9 — a plane key missing entirely must not read as "up to date". This is the
# empty-string trap release-summary.sh documents: a mistyped `needs.x.result`
# resolves to nothing on a runner.
checks=$((checks + 1))
out=$(common completed failure 300 "$TIP" "$OLD" "$OLD" up up up | grep -v '^production_commit ' | bash "$WIT" 2>&1); rc=$?
[ "$rc" = 2 ] && echo "ok   T9 a dropped plane key exits 2" \
  || { echo "NOT OK T9 rc=$rc (a missing record must not become a verdict)"; fails=$((fails + 1)); }

# T10 — a plane answering nothing (`none`) is stale, not healthy. warn=0 is the
# point as much as err=3: a plane already erroring for lag must not also emit a
# separate db warning, or one outage prints six lines and nobody reads any of them.
run T10-plane-answers-nothing 1 3 0 45 \
  "$(common completed failure 300 none none none down down up)"

# T12 — an unknown db state is recorded as unknown, never silently upgraded to up.
checks=$((checks + 1))
out=$(common completed success 120 "$TIP" "$TIP" "$TIP" unknown unknown unknown | bash "$WIT" 2>&1)
if grep -q 'unknown' <<<"$out" && ! grep -q '^::error::' <<<"$out"; then
  echo "ok   T12 unknown db state reports without alarming"
else
  echo "NOT OK T12"; printf '%s\n' "$out" | sed -n '1,6p' | sed 's/^/       | /'; fails=$((fails + 1))
fi

# T13 — the tip is what planes are compared to, not each other: the whole fleet
# agreeing on one older commit is three findings, never one "consistent fleet".
run T13-agreement-is-not-currency 1 3 0 45 \
  "$(common completed failure 300 "$OLD" "$OLD" "$OLD" down down up)"

echo
echo "release-lag-watch: $((checks - fails))/$checks checks pass"
[ "$fails" -eq 0 ] || exit 1
