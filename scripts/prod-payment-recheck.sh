#!/usr/bin/env bash
# Re-verification probe for docs/e2e/results/prod-payment-verification-2026-12-02.md §7
# Read-only. Every body is {} or a nil UUID, so nothing is chargeable.
GO=https://backend-production-1b33d.up.railway.app
W=https://www.spotlightng.com
RB=https://frontend-web-production-9259.up.railway.app
NIL=00000000-0000-4000-8000-000000000000
CID=d0067d41-6d28-4295-841b-b2ba79b0a21b

probe() { # method url [body] label
  local out body code tmp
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
  printf '%-78s %s  %s\n' "$4" "${code:-ERR}" "${body:-<empty>}"
  rm -f "$tmp"
}

echo "### build identity"
probe GET  "$GO/api/v1/public/build" '{}' 'GO /api/v1/public/build'
probe GET  "$W/api/v1/public/build"  '{}' 'WWW /api/v1/public/build (proxied)'
echo
echo "### gateway secret-key presence (401 = key present, 500 = absent)"
probe POST "$W/api/webhooks/paystack"  '{}' 'WWW Next /api/webhooks/paystack'
probe POST "$RB/api/webhooks/paystack" '{}' 'RAILWAY Next /api/webhooks/paystack'
probe POST "$GO/api/webhooks/paystack/go" '{}' 'GO /api/webhooks/paystack/go'
probe POST "$GO/api/webhooks/monnify/go"  '{}' 'GO /api/webhooks/monnify/go'
echo
echo "### restaurant rail (was: WWW 503 / GO 404)"
probe POST "$GO/api/finance/restaurant/$NIL/orders/paystack/initiate" '{}' 'GO restaurant initiate'
probe POST "$W/api/v1/restaurant/$NIL/orders/paystack/initiate"       '{}' 'WWW restaurant initiate'
probe POST "$RB/api/v1/restaurant/$NIL/orders/paystack/initiate"      '{}' 'RAILWAY restaurant initiate'
echo
echo "### estate dues rail (was: GO 404, WWW no route)"
probe POST "$GO/api/finance/estate/$NIL/dues/invoices/$NIL/pay/paystack/initiate" '{}' 'GO estate dues initiate'
probe POST "$W/api/v1/estate/$NIL/dues/invoices/$NIL/pay/paystack/initiate" '{}' 'WWW estate dues initiate'
probe POST "$RB/api/v1/estate/$NIL/dues/invoices/$NIL/pay/paystack/initiate" '{}' 'RAILWAY estate dues initiate'
# The confirm half of the same rail, which is what the mobile resolver screen
# (app/dues/paystack/[estateId]/[reference].tsx) polls. GET, and the reference must
# look like a real one (duespay-<key>) so the route's shape guard passes and the
# answer is the auth verdict rather than a 400 about the reference.
probe GET  "$GO/api/finance/estate/$NIL/dues/paystack/duespay-probe0001/status" '{}' 'GO estate dues status'
probe GET  "$W/api/v1/estate/$NIL/dues/paystack/duespay-probe0001/status"  '{}' 'WWW estate dues status'
probe GET  "$RB/api/v1/estate/$NIL/dues/paystack/duespay-probe0001/status" '{}' 'RAILWAY estate dues status'
echo
echo "### paid voting (flag state + package table)"
probe GET  "$W/api/v1/contests/$CID/vote-packages" '{}' 'WWW vote-packages list'
probe GET  "$RB/api/v1/contests/$CID/vote-packages" '{}' 'RAILWAY vote-packages list'
probe POST "$W/api/v2/votes/paid/initiate" \
  "{\"contestId\":\"$CID\",\"contestantId\":\"$NIL\",\"voterEmail\":\"probe@example.com\",\"voterName\":\"Probe\",\"packageId\":\"$NIL\"}" \
  'WWW paid/initiate (full body)'
probe POST "$RB/api/v2/votes/paid/initiate" \
  "{\"contestId\":\"$CID\",\"contestantId\":\"$NIL\",\"voterEmail\":\"probe@example.com\",\"voterName\":\"Probe\",\"packageId\":\"$NIL\"}" \
  'RAILWAY paid/initiate (full body)'
echo
echo "### other mounted card rails (positive controls)"
probe POST "$GO/api/finance/mobility/rides/paystack/initiate" '{}' 'GO mobility initiate'
probe POST "$W/api/v1/wallet/topup"          '{}' 'WWW wallet topup'
probe POST "$W/api/v1/utility/paystack/initiate" '{}' 'WWW utility initiate'
probe GET  "$GO/api/finance/va/me"           '{}' 'GO virtual accounts'
echo
echo "### public contest payload (config layer as served)"
tmp=$(mktemp)
curl -s -m 25 -o "$tmp" "$W/api/v1/contests/$CID"
python3 - "$tmp" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]))
c=d.get('contest') or d.get('data') or d
if isinstance(c,list) and c: c=c[0]
if not isinstance(c,dict): c={}
keys='votingEnabled votingType paidVotingEnabled freeVotingEnabled paymentProvider contestantCount totalVotes status isLive'.split()
print('WWW contest:', {k:c[k] for k in keys if k in c})
PY
rm -f "$tmp"
echo
echo "### paid-vote initiate with a REAL active package id"
# The nil packageId never reaches the contestant check, so this is the probe that
# distinguishes "config gate closed" from "data gate closed".
pkgs=$(curl -s -m 25 "$W/api/v1/contests/$CID/vote-packages")
echo "$pkgs" | python3 -c "
import json,sys
for r in json.load(sys.stdin):
    print('   package:', r['name'], 'votes='+str(r.get('votes')), 'amount='+str(r.get('amount')), 'id='+r['id'])
"
real=$(echo "$pkgs" | python3 -c "import json,sys; print(json.load(sys.stdin)[0]['id'])")
for h in "$W" "$RB"; do
  printf '%-30s ' "paid/initiate real package"
  curl -s -m 30 -X POST "$h/api/v2/votes/paid/initiate" -H 'content-type: application/json' \
    -d "{\"contestId\":\"$CID\",\"contestantId\":\"$NIL\",\"packageId\":\"$real\",\"voterEmail\":\"probe@example.com\",\"voterName\":\"Probe\"}" \
    -w $'  http=%{http_code}\n'
done
echo
echo "# 404 \"Contestant not found\" proves the paidVotingEnabled gate PASSED (a closed"
echo "# config gate answers 400 \"Paid voting is not enabled\" first — paid-vote.service.ts:50)."
