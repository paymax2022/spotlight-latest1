#!/usr/bin/env bash
# Re-verification probe for docs/e2e/results/prod-payment-verification-2026-12-02.md §7
# Read-only in the sense that matters here: every body is {} or a nil UUID, and NO request
# carries an Authorization header. Since D10 the board includes the CAC registry rails, two
# of which debit before calling CAC — they are safe to probe only because the bearer guard
# refuses them before a handler runs (that refusal is the measurement). Never add a token to
# this file, and never point it at /api/vas/**.
#
# Hosts are overridable so the board can be tested against a local fixture instead of
# production (`W=http://127.0.0.1:8091 RB=… GO=… bash scripts/prod-payment-recheck.sh`).
# Without the override the only way to test these assertions was to edit this file, and a
# test that needs the thing under test edited cannot be re-run by the next operator.
# Defaults are production, unchanged from the previous version.
#
# To re-verify this board offline, run a local fixture that replays four behaviours and
# point all three hosts at it. Anything less leaves an assertion in here unexercised:
#   1. mounted rails answer 401 {"error":"missing bearer token"}, and INVENTED paths under
#      the same prefix answer 404 {"error":"No API route matches …"} — a fixture that 401s
#      on every /api/finance/business/ prefix cannot detect a mis-registered rail, which is
#      the failure this whole battery exists to catch;
#   2. POST on the GET-only registry/entity answers 404 (the method is part of the match);
#   3. /api/v1/contests/<id>/vote-packages answers a LIST, and the paid/initiate POST answers
#      404 for a nil packageId but 400/404 "Contestant not found" for a real one;
#   4. /api/v1/contests/<id> answers a dict whose flags nest under votingSettings.
# GO=http://127.0.0.1:<p> W=http://127.0.0.1:<p> RB=http://127.0.0.1:<p> bash scripts/prod-payment-recheck.sh
# A second fixture plane that answers HTML 502 for the contest, a dict for the packages and
# 404 for every rail is the negative control: it must print a complete board ending in
# "SKIPPED: no package id …" and send no real-package POST.
GO="${GO:-https://backend-production-1b33d.up.railway.app}"
W="${W:-https://www.spotlightng.com}"
RB="${RB:-https://frontend-web-production-9259.up.railway.app}"
NIL=00000000-0000-4000-8000-000000000000
CID=d0067d41-6d28-4295-841b-b2ba79b0a21b

# probe METHOD URL BODY LABEL [EXPECT-CODE]
# With EXPECT it also prints OK/DIFF, so the board is a check rather than a list of
# numbers a human has to remember the meaning of. 401 = mounted, bearer missing;
# 404 = route absent; 500 = handler reached without its secret; 503 = a guard refused.
probe() {
  local out body code tmp verdict
  # `${3:-{}}` is a trap, and it fired: the shell ends the expansion at the FIRST
  # `}`, so a literal `}` was appended to every body — the paid-vote probe then
  # reported production's own 400 "Invalid JSON body" as if it were an API defect.
  # Assign the default on its own line.
  body="${3-}"; [ -n "$body" ] || body='{}'
  tmp=$(mktemp)
  out=$(curl -s -m 25 -o "$tmp" -w $'HTTP=%{http_code}' -X "$1" "$2" \
        -H 'content-type: application/json' -d "$body" 2>/dev/null)
  code="${out##*HTTP=}"
  body=$(head -c 150 "$tmp" | tr -d '\n')
  if [ -n "${5-}" ] && [ "${5-}" != "-" ]; then
    [ "$code" = "$5" ] && verdict="OK" || verdict="DIFF(want $5)"
  else
    verdict=""
  fi
  printf '%-78s %s  %-16s %s\n' "$4" "${code:-ERR}" "$verdict" "${body:-<empty>}"
  rm -f "$tmp"
}

# A JSON body here can legitimately be: the payload, {"error":…}, an empty 404/502
# page, or HTML from the edge. The first version of this file assumed the first one,
# so `json.load` raised a traceback mid-board, bash carried on, and the operator read
# a truncated board as if the missing lines were production's answer. Every parser
# below is total: it prints a NAMED shape verdict instead of dying, and an absent key
# is reported as absent rather than silently dropped from the dict.
jparse() { # file  -> prints one of: LIST / OBJECT / NON-JSON:<snippet> / EMPTY
  local f="$1"
  [ -s "$f" ] || { echo "EMPTY"; return; }
  python3 -c '
import json,sys
raw=open(sys.argv[1],"rb").read()
try: d=json.loads(raw.decode("utf-8","replace"))
except Exception:
    print("NON-JSON:"+repr(raw[:70].decode("utf-8","replace")))
    sys.exit(0)
print("LIST" if isinstance(d,list) else ("OBJECT" if isinstance(d,dict) else type(d).__name__))
' "$f"
}

echo "### build identity"
probe GET  "$GO/api/v1/public/build" '{}' 'GO /api/v1/public/build'
probe GET  "$W/api/v1/public/build"  '{}' 'WWW /api/v1/public/build (proxied)'
echo
echo "### gateway secret-key presence (401 = key present, 500 = absent)"
probe POST "$W/api/webhooks/paystack"  '{}' 'WWW Next /api/webhooks/paystack'
probe POST "$RB/api/webhooks/paystack" '{}' 'RAILWAY Next /api/webhooks/paystack'
probe POST "$GO/api/webhooks/paystack/go" '{}' 'GO /api/webhooks/paystack/go' 401
probe POST "$GO/api/webhooks/monnify/go"  '{}' 'GO /api/webhooks/monnify/go (D8: must be 404)' 404
echo
echo "### restaurant rail (was: WWW 503 / GO 404)"
probe POST "$GO/api/finance/restaurant/$NIL/orders/paystack/initiate" '{}' 'GO restaurant initiate' 401
probe POST "$W/api/v1/restaurant/$NIL/orders/paystack/initiate"       '{}' 'WWW restaurant initiate' 401
probe POST "$RB/api/v1/restaurant/$NIL/orders/paystack/initiate"      '{}' 'RAILWAY restaurant initiate' 401
echo
echo "### estate dues rail (was: GO 404, WWW no route)"
probe POST "$GO/api/finance/estate/$NIL/dues/invoices/$NIL/pay/paystack/initiate" '{}' 'GO estate dues initiate' 401
probe POST "$W/api/v1/estate/$NIL/dues/invoices/$NIL/pay/paystack/initiate" '{}' 'WWW estate dues initiate' 401
probe POST "$RB/api/v1/estate/$NIL/dues/invoices/$NIL/pay/paystack/initiate" '{}' 'RAILWAY estate dues initiate' 401
# The confirm half of the same rail, which is what the mobile resolver screen
# (app/dues/paystack/[estateId]/[reference].tsx) polls. GET, and the reference must
# look like a real one (duespay-<key>) so the route's shape guard passes and the
# answer is the auth verdict rather than a 400 about the reference.
probe GET  "$GO/api/finance/estate/$NIL/dues/paystack/duespay-probe0001/status" '{}' 'GO estate dues status' 401
probe GET  "$W/api/v1/estate/$NIL/dues/paystack/duespay-probe0001/status"  '{}' 'WWW estate dues status' 401
probe GET  "$RB/api/v1/estate/$NIL/dues/paystack/duespay-probe0001/status" '{}' 'RAILWAY estate dues status' 401
echo
echo "### CAC business-registry rails (D10 mounting differential)"
# Unauthenticated on purpose: no Authorization header is ever sent here, so the auth
# middleware refuses before any handler runs and no wallet is touched. The 401 half
# proves the rails are MOUNTED in production; the 404 half is the control that keeps a
# catch-all from faking it. Record of the same battery by hand: §2 row 21 and D10.
#
# The URL shapes are the ones the route table actually registers, and getting them wrong
# is instructive: handler.go:403-405 mounts `/:id/pay-fee`, so a bare
# /business/pay-fee POST answers 404 for the right reason (segment count, not absence),
# and the steps rail is registry/tasks/:id/steps, not registry/steps. BID is the
# all-zero UUID the 23:55Z and 00:13Z batteries used.
BID=00000000-0000-0000-0000-000000000000
probe POST "$GO/api/finance/business/registry/purchases" '{}' 'GO registry/purchases (charge-before-call)' 401
probe POST "$GO/api/finance/business/registry/tasks"     '{}' 'GO registry/tasks' 401
probe POST "$GO/api/finance/business/registry/tasks/$BID/submit" '{}' 'GO registry/tasks/<id>/submit (charge-before-call)' 401
probe POST "$GO/api/finance/business/registry/tasks/$BID/steps" '{}' 'GO registry/tasks/<id>/steps' 401
probe POST "$GO/api/finance/business/$BID/pay-fee"            '{}' 'GO business/<id>/pay-fee (wallet, name_reserved-gated)' 401
probe POST "$GO/api/finance/business/$BID/pay-fee/paystack"   '{}' 'GO business/<id>/pay-fee/paystack' 401
probe POST "$GO/api/finance/business/$BID/pay-fee/paystack/verify" '{}' 'GO business/<id>/pay-fee/paystack/verify' 401
probe POST "$GO/api/finance/business/$BID/pay-fee/paystack/zz-nope" '{}' 'GO business/<id>/pay-fee/paystack/zz-nope (invented)' 404
probe POST "$GO/api/finance/business/paystack/zz-nope"   '{}' 'GO business/paystack/zz-nope (invented)' 404
probe POST "$GO/api/finance/business/purchases/zz-nope"  '{}' 'GO business/purchases/zz-nope (invented)' 404
probe POST "$GO/api/finance/business/registry/nope"      '{}' 'GO business/registry/nope (invented)' 404
probe POST "$GO/api/finance/business/registry/entity"    '{}' 'GO business/registry/entity (GET-only route)' 404
# The zero-money credential read: a dead CAC key answers as an error here with no
# debit and no reservation, so D10 is decidable without paying anything.
probe GET  "$GO/api/finance/business/registry/entity?rc=00000000" '{}' 'GO registry/entity?rc= (credential read)' 401
probe POST "$GO/api/finance/wallet/topup" '{}' 'CONTROL wallet/topup (outside business prefix)' 404
echo
echo "### paid voting (flag state + package table)"
probe GET  "$W/api/v1/contests/$CID/vote-packages" '{}' 'WWW vote-packages list'
probe GET  "$RB/api/v1/contests/$CID/vote-packages" '{}' 'RAILWAY vote-packages list'
probe POST "$W/api/v2/votes/paid/initiate" \
  "{\"contestId\":\"$CID\",\"contestantId\":\"$NIL\",\"voterEmail\":\"probe@example.com\",\"voterName\":\"Probe\",\"packageId\":\"$NIL\"}" \
  'WWW paid/initiate (full body)' 404
probe POST "$RB/api/v2/votes/paid/initiate" \
  "{\"contestId\":\"$CID\",\"contestantId\":\"$NIL\",\"voterEmail\":\"probe@example.com\",\"voterName\":\"Probe\",\"packageId\":\"$NIL\"}" \
  'RAILWAY paid/initiate (full body)' 404
echo
echo "### other mounted card rails (positive controls)"
probe POST "$GO/api/finance/mobility/rides/paystack/initiate" '{}' 'GO mobility initiate' 401
probe POST "$W/api/v1/wallet/topup"          '{}' 'WWW wallet topup' 401
probe POST "$W/api/v1/utility/paystack/initiate" '{}' 'WWW utility initiate' 401
probe GET  "$GO/api/finance/va/me"           '{}' 'GO virtual accounts' 401
echo
echo "### public contest payload (config layer as served)"
tmp=$(mktemp)
curl -s -m 25 -o "$tmp" "$W/api/v1/contests/$CID"
echo "   body shape: $(jparse "$tmp")"
python3 - "$tmp" <<'PY'
import json,sys
raw=open(sys.argv[1],"rb").read()
keys='votingEnabled votingType paidVotingEnabled freeVotingEnabled paymentProvider currency paymentRefPrefix minPaidVotes maxPaidVotesPerTxn freeVotesPerDay contestantCount totalVotes status isLive'.split()
try:
    d=json.loads(raw.decode("utf-8","replace"))
except Exception:
    print("WWW contest: NON-JSON body ->", repr(raw[:120].decode("utf-8","replace")))
    sys.exit(0)
c = d[0] if isinstance(d,list) and d else (d.get('contest') or d.get('data') or d) if isinstance(d,dict) else d
if not isinstance(c,dict):
    print(f"WWW contest: unexpected top-level type {type(d).__name__} holding {type(c).__name__}")
    sys.exit(0)
# The flags §3 tabulates are NOT top-level: the public payload nests them in
# votingSettings, and reading only the top level makes `paidVotingEnabled` look absent
# on a contest that has it set true. Each value therefore names the container it came
# from, so a future recheck cannot confuse "not in this JSON" with "not configured".
sub = c.get('votingSettings') if isinstance(c.get('votingSettings'), dict) else {}
seen = {}
for k in keys:
    if k in c: seen[k] = (c[k], 'top')
    elif k in sub: seen[k] = (sub[k], 'votingSettings')
print("WWW contest:", " ".join(f"{k}={v!r}@{w}" for k,(v,w) in seen.items()))
miss=[k for k in keys if k not in seen]
if miss: print("   absent in both containers:", " ".join(miss))
if sub:
    rest=sorted(set(sub)-set(keys))
    print(f"   other votingSettings keys ({len(rest)}):", " ".join(rest[:14]) + (" …" if len(rest)>14 else ""))
PY
rm -f "$tmp"
echo
echo "### paid-vote initiate with a REAL active package id"
# The nil packageId never reaches the contestant check, so this is the probe that
# distinguishes "config gate closed" from "data gate closed".
pkgs=$(curl -s -m 25 "$W/api/v1/contests/$CID/vote-packages")
printf '%s' "$pkgs" > /tmp/rc-pkgs.$$
echo "   body shape: $(jparse /tmp/rc-pkgs.$$)"
# One python pass, two line kinds (ROW for the human, REAL_ID for the shell). Rows go
# through a variable rather than straight to the terminal so stdout stays stdout: the
# earlier version printed them on stderr, and an operator piping the board to a file
# lost the package table. From here stderr means a real problem.
pkg_out=$(python3 - /tmp/rc-pkgs.$$ <<'PY'
import json,sys
raw=open(sys.argv[1],"rb").read()
try: d=json.loads(raw.decode("utf-8","replace"))
except Exception:
    print("NON-JSON:"+repr(raw[:80].decode("utf-8","replace"))); sys.exit(0)
if not isinstance(d,list):
    print("NOT-A-LIST:"+type(d).__name__); sys.exit(0)
rows=[r for r in d if isinstance(r,dict) and r.get('id')]
for r in rows:
    print("ROW package:", r.get('name'), 'votes='+str(r.get('votes')),
          'amount='+str(r.get('amount')), 'id='+r['id'])
if not rows: print("NOT-A-LIST:0-usable-rows-of-"+str(len(d)))
else: print("REAL_ID="+rows[0]['id'])
PY
)
printf '%s\n' "$pkg_out" | grep -E '^(ROW|NON-JSON|NOT-A-LIST)' | sed -e 's/^ROW //' -e 's/^/   /'
real=$(printf '%s\n' "$pkg_out" | sed -n 's/^REAL_ID=//p' | head -1)
rm -f /tmp/rc-pkgs.$$
if [ -z "$real" ]; then
  # This is the part that used to be wrong: with no package the old code still ran the
  # loop below and POSTed "packageId":"", so an empty-package answer looked like the
  # real-package probe — the one line §6.2/D2 reads to tell a closed config gate from a
  # closed data gate.
  echo "   SKIPPED: no package id in the response, so the real-package POST was NOT sent."
  echo "   (That is itself the data-gate reading: an empty vote-packages table means the"
  echo "    rail cannot be distinguished from the flag being off by this probe alone.)"
else
  for h in "$W" "$RB"; do
    printf '%-30s ' "paid/initiate real package"
    curl -s -m 30 -X POST "$h/api/v2/votes/paid/initiate" -H 'content-type: application/json' \
      -d "{\"contestId\":\"$CID\",\"contestantId\":\"$NIL\",\"packageId\":\"$real\",\"voterEmail\":\"probe@example.com\",\"voterName\":\"Probe\"}" \
      -w $'  http=%{http_code}\n'
  done
fi
echo
echo "# 404 \"Contestant not found\" proves the paidVotingEnabled gate PASSED (a closed"
echo "# config gate answers 400 \"Paid voting is not enabled\" first — paid-vote.service.ts:50)."
