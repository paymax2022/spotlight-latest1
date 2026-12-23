#!/usr/bin/env bash
# Regression test for scripts/ci/railway-smoke.sh's HTTP probe.
#
# It exists because of one measured line in a release log:
#
#   ##[error]/ answered 200000
#
# That string was not a status code. The probe helper was
#
#   code() { curl -s -o /dev/null -w '%{http_code}' -m 30 -L "$1" || echo 000; }
#
# curl prints its -w line for the last response it saw and THEN exits 28 when the
# body stalls, so `|| echo 000` appended: 200 + 000 = "200000". The leg that failed
# with it (development/frontend-web, 2026-12-20, train 50666034675) was a service
# whose database was down — /readyz said {"db":"down"} and the page really does
# finish, at 99 s — and the log named neither the status nor the fault.
#
# Sections: 1 proves the test can see the old bug; 2-4 pin the probe's reporting;
# 5-7 run the whole frontend branch against fixtures (polling converges, a slow
# render warns instead of halting, a dead host still fails).
#
# Run: bash scripts/ci/test-railway-smoke.sh
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2

HERE="$(pwd)/scripts/ci"
SMOKE="$HERE/railway-smoke.sh"
PORTS_FILE="$(mktemp "${TMPDIR:-/tmp}/railway-smoke-test.ports.XXXXXX")"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/railway-smoke-test.dir.XXXXXX")"
pass=0; fail=0
ok()  { echo "  PASS: $*"; pass=$((pass+1)); }
bad() { echo "  FAIL: $*"; fail=$((fail+1)); }

# ── load the functions under test without running the script ────────────────────
# railway-smoke.sh does its work at top level, so extract the two helpers instead of
# sourcing the file. They are self-contained (globals + curl only).
eval "$(awk '/^probe\(\)/,/^}/' "$SMOKE")"
eval "$(awk '/^code\(\)/,/^}/' "$SMOKE")"
PROBE_TIMEOUT="${PROBE_TIMEOUT:-5}"
if ! declare -f probe >/dev/null || ! declare -f code >/dev/null; then
  echo "FAIL: could not extract probe()/code() from $SMOKE — did they get renamed?"
  exit 1
fi

# ── throwaway servers on 127.0.0.1 ──────────────────────────────────────────────
# ok     a normal, complete 200
# stall  headers + a partial body, then silence — the 2026-12-20 shape
# slow   a complete 200, but only after 2.5 s (a page behind a slow dependency)
# flaky  first two connections die, then it serves — what a poll rides out
python3 - "$PORTS_FILE" <<'PY' &
import socket, threading, time, sys
lock = threading.Lock(); conns = {}
HTML = (b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n"
        b'<html><script src="/_next/static/chunks/app/page-aaa.js"></script>'
        b'<script src="/_next/static/chunks/main-bbb.js"></script></html>')
def handle(c, mode):
    try:
        c.recv(4096)
        if mode == "ok":
            c.sendall(HTML)
        elif mode == "stall":
            # Promise far more than we send, then never close: curl holds a 200 and an
            # incomplete body, so it waits until -m fires and exits 28.
            c.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\npartial")
            time.sleep(120)
        elif mode == "slow":
            time.sleep(2.5); c.sendall(HTML)
        elif mode == "flaky":
            with lock:
                conns[mode] = conns.get(mode, 0) + 1
                n = conns[mode]
            if n <= 2:
                c.close()          # connection dropped, no response at all
            else:
                c.sendall(HTML)
        c.close()
    except OSError:
        pass
def accept_loop(sock, mode):
    while True:
        try:
            c, _ = sock.accept()
        except OSError:
            return
        threading.Thread(target=handle, args=(c, mode), daemon=True).start()
def listen():
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("127.0.0.1", 0)); s.listen(16)
    return s, s.getsockname()[1]
socks = {}
for m in ("ok", "stall", "slow", "flaky"):
    s, p = listen(); socks[m] = (s, p)
# Publish the ports BEFORE blocking, or the caller waits on a file never written.
open(sys.argv[1], "w").write(" ".join(str(socks[m][1]) for m in ("ok", "stall", "slow", "flaky")) + "\n")
threads = [threading.Thread(target=accept_loop, args=(socks[m][0], m), daemon=True)
           for m in ("ok", "stall", "slow")]
for t in threads: t.start()
accept_loop(socks["flaky"][0], "flaky")
PY
SRV=$!
cleanup() { kill "$SRV" 2>/dev/null; rm -rf "$WORK" "$PORTS_FILE"; }
trap cleanup EXIT
for _ in $(seq 1 60); do [ -s "$PORTS_FILE" ] && break; sleep 0.25; done
if [ ! -s "$PORTS_FILE" ]; then
  echo "FAIL: fixture servers never started — cannot test the probe"; exit 1
fi
read -r PORT_OK PORT_STALL PORT_SLOW PORT_FLAKY < "$PORTS_FILE"
echo "fixture: ok=$PORT_OK stall=$PORT_STALL slow=$PORT_SLOW flaky=$PORT_FLAKY"
echo

# ── 1. the mutant: prove the OLD helper really did print 200000 ─────────────────
old="$(curl -s -o /dev/null -w '%{http_code}' -m 3 -L "http://127.0.0.1:$PORT_STALL/" || echo 000)"
if [ "$old" = "200000" ]; then
  ok "old form still fabricates \"$old\" for a stalled 200 (the test can see the bug)"
else
  bad "expected the old form to yield the corrupt \"200000\", got \"$old\" — the fixture is not stalling, so every verdict below is void"
  exit 1
fi

# ── 2. the fix: a stalled 200 must never compare equal to 200 ───────────────────
# Globals are asserted from a direct call: code() is used as $(code …), and a command
# substitution is a subshell, so the globals it sets die with it.
probe "http://127.0.0.1:$PORT_STALL/"
got="$(code "http://127.0.0.1:$PORT_STALL/")"
if [ "$got" = "http=200,curl-exit=28" ]; then
  ok "stalled probe reports \"$got\" — status AND fault, and it cannot match 200"
elif [ "$got" != "200" ]; then
  ok "stalled probe reports \"$got\" (non-200, so the leg still fails — but honestly)"
else
  bad "stalled probe reported a bare \"200\" — a hang would now pass the release"
fi
[ "${PROBE_RC:-}" = 28 ] && ok "PROBE_RC carries curl's exit (28)" \
  || bad "PROBE_RC=${PROBE_RC:-<unset>}, want 28"
[ "${PROBE_CODE:-}" = 200 ] && ok "PROBE_CODE still shows the 200 that was actually sent" \
  || bad "PROBE_CODE=${PROBE_CODE:-<unset>}, want 200"
case "${PROBE_ERR:-}" in *"timed out"*) ok "PROBE_ERR quotes curl's own reason: \"$PROBE_ERR\"";;
  *) bad "PROBE_ERR=\"${PROBE_ERR:-}\" — the reason text is what the 2026-12-20 log lacked";; esac

# ── 3. a healthy host must be indistinguishable from before ─────────────────────
got="$(code "http://127.0.0.1:$PORT_OK/")"
[ "$got" = "200" ] && ok "complete 200 reports \"200\" (no behaviour change when healthy)" \
  || bad "healthy host reported \"$got\", want 200"
probe "http://127.0.0.1:$PORT_OK/"
[ "${PROBE_RC:-1}" = 0 ] || bad "PROBE_RC=${PROBE_RC} on a clean response, want 0"
[ -n "${PROBE_TIME:-}" ] && ok "PROBE_TIME is measured (${PROBE_TIME}s) — what the slow warning compares" \
  || bad "PROBE_TIME empty — the SLOW_WARN_S branch could never fire"

# ── 4. an unreachable host must not become an empty string ──────────────────────
got="$(code "http://127.0.0.1:1/")"
[ -n "$got" ] && [ "$got" != "200" ] && ok "connection refused reports \"$got\" (never blank, never 200)" \
  || bad "unreachable host reported \"$got\""

# ── 5-7. the whole frontend branch, against a stubbed URL table ─────────────────
# Copied, not patched in place: the script resolves its URL table from its own
# directory, so a temp dir exercises the real branch logic without giving the release
# gate a new "point the probe somewhere else" knob.
cp "$SMOKE" "$HERE/frontend-fingerprint.sh" "$WORK/"
cat > "$WORK/railway-urls.sh" <<EOF
railway_url() { case "\$2" in backend) echo "http://127.0.0.1:$PORT_OK";; *) echo "http://127.0.0.1:\${SMOKE_TEST_PORT}";; esac; }
EOF
run_smoke() {  # run_smoke <port> <EXTRA=env …>
  # `env`, not a bare prefix: bash only recognises a command-prefix assignment when the
  # word is UNQUOTED at parse time, so a quoted "$@" would turn the first VAR=value into
  # the command name ("SMOKE_ATTEMPTS=4: command not found").
  local port="$1"; shift
  env SMOKE_TEST_PORT="$port" SERVICE=frontend-web RAILWAY_ENV_NAME=development \
      SHA=deadbeef SUMMARY="$WORK/summary.md" "$@" bash "$WORK/railway-smoke.sh" 2>&1
}

echo
out="$(run_smoke "$PORT_FLAKY" SMOKE_ATTEMPTS=4 PROBE_TIMEOUT=10 SMOKE_GAP=0)"; rc=$?
if [ "$rc" = 0 ] && printf '%s' "$out" | grep -q "attempt 1/4"; then
  ok "dropped connections are retried: leg passes after the fixture recovers (poll works)"
else
  bad "flaky host: rc=$rc, and the log $([ "$(printf '%s' "$out" | grep -c 'attempt 1/4')" = 1 ] && echo did || echo 'DID NOT') show a retry
$out"
fi

out="$(run_smoke "$PORT_STALL" SMOKE_ATTEMPTS=2 PROBE_TIMEOUT=2 SMOKE_GAP=0)"; rc=$?
if [ "$rc" != 0 ] && printf '%s' "$out" | grep -q "curl-exit=28" && ! printf '%s' "$out" | grep -q 200000; then
  ok "a host that never finishes still FAILS the leg — with rc=$rc and the text \"$(printf '%s' "$out" | grep -m1 'never answered' | sed 's/.*::error:://')\""
else
  bad "stall fixture: rc=$rc, want a failure naming the fault and no 200000
$out"
fi

out="$(run_smoke "$PORT_SLOW" SMOKE_ATTEMPTS=3 PROBE_TIMEOUT=15 SMOKE_GAP=0 SLOW_WARN_S=1)"; rc=$?
if [ "$rc" = 0 ] && printf '%s' "$out" | grep -q '::warning::'; then
  ok "a slow-but-live page passes with a loud warning (rc=0) — dependency visible, release not halted"
else
  bad "slow fixture: rc=$rc, want rc=0 plus a ::warning:: annotation
$out"
fi

echo
echo "── railway-smoke: $pass passed, $fail failed ──"
[ "$fail" -eq 0 ] || exit 1
