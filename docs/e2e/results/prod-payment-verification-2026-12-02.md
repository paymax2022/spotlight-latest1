# Production payment verification — 2026-12-02

Target: `https://www.spotlightng.com` (Next.js BFF, LiteSpeed/cPanel) and the Go plane
(`https://backend-production-1b33d.up.railway.app`).

Question asked: *is the payment gateway and payment collection working perfectly?*

Short answer: **the gateway is wired and correctly guarded; collection is not possible for
the flagship money path (paid voting) because it is switched off at the configuration layer.**
Grade: gateway **A**, collection **C** — see the scorecard.

## 0. What was and was not done

| Done | Not done |
|---|---|
| Unauthenticated HTTP probing of every payment route, both planes | No real money moved, no card charged |
| Behavioural differential (503-message vs 401) to read feature flags | No production env var written |
| Live build identity + ancestry check | No admin/owner flag toggled |
| Source read of every gate on the money paths | No service-role key used, no DB writes |
| Served-bundle crawl (16 chunks, 993,433 bytes) | No Paystack dashboard access |

Every probe used `{}` or a nil UUID body, so nothing was chargeable. The one initiate that
reached business logic (`/api/v2/votes/paid/initiate`) failed at the config gate **before**
the `vote_transactions` insert and before any Paystack call, so no abandoned transaction row
was created.

Observation window: 2026-12-02, ~08:15–08:35 UTC.

## 1. Build identity (what the probes actually ran against)

```
GET /api/v1/public/build   (both planes, identical body)
{"commit":"4ef56bf823caaec7af32901937599661a24477f2","source":"ldflags",
 "started_at":"2026-12-02T02:08:06Z","uptime_seconds":22450}
```

`4ef56bf82` = *chore(kyc): retire the manual-review surface ADR-PR808 orphaned (#1219)*,
verified `merge-base --is-ancestor 4ef56bf82 origin/main` → the running Go binary is on
`main`'s history (tip at probe time `6e0ac4e7f`). Both planes answer the same body, which
confirms the cPanel edge proxies unmatched `/api/*` to this Go origin.

## 2. Scorecard

| # | Layer | Verdict | Evidence |
|---|---|---|---|
| 1 | Paystack reachable from prod | ✅ green | `api.paystack.co` → `401 No Authorization Header was found` (positive control) |
| 2 | Go plane has a usable secret key | ✅ green | `/api/finance/mobility/rides/paystack/initiate` → **401**, and that route is registered only `if paystackClient != nil && cfg.FeatureTransportPaystackCheckoutEnabled` (`finance_routes.go:2563`); `paystackClient` is set only `if cfg.PaystackSecretKey != ""` (`finance_routes.go:261-265`) |
| 3 | Next plane has a usable secret key | ✅ green | `POST /api/webhooks/paystack` with a bogus signature → **401 `invalid signature`**, not 500 `signature verification unavailable`; the 500 branch is the code path taken when the key is absent |
| 4 | Key is well-formed (`sk_`) | ✅ green (indirect) | `config.go:1445` `prefix(...,"sk_",...)` appends to `problems`, and `Validate()` returns an error for any problem when `IsProd()` (`config.go:1610`), which `cmd/server/main.go:26` turns into `log.Fatalf` — prod is up, so the value is not a placeholder and starts with `sk_` |
| 5 | Webhook receivers live on both planes | ✅ green | Go `POST /api/webhooks/paystack/go` → **401**; Next `/api/webhooks/paystack` → **401** |
| 6 | Wallet top-up rail | ✅ mounted | `POST /api/v1/wallet/topup` → 401 `Unauthorized` (flag `FEATURE_WALLET_ENABLED` on; `requireRequestUser` reached) |
| 7 | Utility-bill card rail | ✅ mounted | `POST /api/v1/utility/paystack/initiate` → 401 (gate `_utils.ts:11` passed) |
| 8 | Transport ride card rail | ✅ mounted | Go `/api/finance/mobility/rides/paystack/initiate` + `/status` → 401 |
| 9 | Registration-fee card rail | ✅ mounted | Go `/api/finance/business/<id>/pay-fee/paystack{,/verify}` → 401 |
| 10 | DVA / virtual accounts | ✅ mounted | Go `/api/finance/va/me` → 401 |
| 11 | **Paid voting (the flagship revenue path)** | ❌ **blocked** | `POST /api/v2/votes/paid/initiate` → **400 `Paid voting is not enabled`** |
| 12 | Restaurant card checkout | ❌ off (both planes) | Next → 503 `Paystack checkout is not available for food orders.`; Go → 404 (route never registered) |
| 13 | Estate-dues card checkout | ❌ off | Go `/api/finance/estate/<id>/dues/invoices/<i>/pay/paystack/initiate` → 404 |
| 14 | Academy application fee | ⚠️ configured-paid, zero price | fee is `0` → the initiate self-errors before Paystack |
| 15 | Monnify disbursement | ❌ unconfigured | `POST /api/webhooks/monnify/go` → 404; that route is mounted only `if monnifyDisb != nil`, which needs both API key and secret (`finance_routes.go:276,992`) |
| 16 | Mobile (RN) publishable key | ⚠️ unverifiable / test-class | no `eas.json` profile injects `EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY`; every local key is `pk_test_`/`sk_test_` |
| 17 | A real ₦ charge credited | ⛔ **not proven** | needs one authenticated live charge + refund, or the Paystack dashboard |

## 3. Why paid voting cannot collect money today

Live config of the only visible contest (`d0067d41-6d28-4295-841b-b2ba79b0a21b`, "Open Mic —
Jan 2027", `isLive: true`, ends 2026-12-31):

```
votingEnabled       true
votingType          "free"
freeVotingEnabled   true      freeVotesPerDay 1, requireLoginForFreeVote true
paidVotingEnabled   false     ← gate
currency            NGN       paymentProvider paystack   paymentRefPrefix SPT-VOTE
allowCustomVoteQuantity false  minPaidVotes 1  maxPaidVotesPerTxn 10000
GET /api/v1/contests/<id>/vote-packages → 200 []      ← nothing to buy
contestantCount 0     totalVotes 0
```

That is four independent blockers in series, matching
`frontend-web/src/server/voting/paid-vote.service.ts:48-79`:
`assertVotingOpen` → `paidVotingEnabled` → package lookup (`getPackageById` 404s on an empty
table; `getBaseVoteRate` 400s `No vote packages configured`) → contestant 404 (zero
contestants). Even if `paidVotingEnabled` were flipped on, the first customer-facing attempt
would still fail with *Vote package not found or inactive*, then *Contestant not found*.

Note the ordering consequence: because the gate fires before the insert, **paid voting is not
leaking abandoned `vote_transactions` rows** — the failure is clean.

## 4. Defects worth a ticket

**D1 — Restaurant checkout offers a card button on a disabled rail (user-visible).**
`frontend-web/src/components/restaurant/RestaurantCheckoutClient.tsx:216-218` renders
`'💳 Pay With Card'` with no flag guard; `submit('card')` calls `initiatePaystackOrder(...)`
and on failure shows `'Unable to start card payment.'` (:105). The rail answers 503
(`app/api/v1/restaurant/[id]/orders/paystack/initiate/route.ts:10-12`), so the button is a
guaranteed dead end. The initiating client **is** in the live bundle — chunk
`/_next/static/chunks/36dn3wk-l76xs.js` contains
`` `/api/v1/restaurant/${e}/orders/paystack/initiate` `` with an `Idempotency-Key`. I could not
confirm the label ships because `/api/v1/restaurant` is 401 unauthenticated, so the detail
route chunk was unreachable without a session.
Fix: gate the option on the same flag (hide, don't disable), or turn the rail on.

**D2 — Paid voting off while the contest is advertised live with a ₦1,000,000 prize.**
`isLive: true`, `prize: "N1000000"`, 0 contestants, 0 packages, paid voting off, 0 votes. The
product is displaying a contest that cannot be voted on at all — free voting needs a login and
still has nobody to vote for.

**D3 — Academy is `registration_type: "paid"` with `application_fee: 0` and `tuition_fee: 0`.**
`app/api/academy/application-fee/initiate/route.ts:116-119` sums the two and returns
`400 Nothing is payable for the current intake`. A "paid" program that self-blocks is a
configuration contradiction, not a bug in the code.

**D4 — Mobile build does not pin its Paystack publishable key.**
`mobile-app/reactnative/src/features/payments/paystackGateway.ts:13`
`process.env.EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY ?? ''`; `app.json` has no `env` block; and the
`production` profile in `eas.json` injects only the two Supabase variables. Expo bakes
`EXPO_PUBLIC_*` at build time from the machine's `.env`, which today holds a `pk_test_…` key.
`usePaystackGateway.native.tsx:83-84` then either charges with a **test** key against a
server-minted (possibly live) intent — a cross-mode mismatch that fails at Paystack — or with
an empty key, which produces *"Paystack key missing — set EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY."*
The web plane is immune to this class of bug: it uses the server-initialized redirect
(`window.location.href = intent.authorizationUrl`), and the served bundle contains **zero**
`pk_live_`/`pk_test_` strings — re-scanned today over the chunks reachable from `/` and
`/restaurant` (13 chunks), whose positive control was finding
`paystack/initiate` verbatim in `/_next/static/chunks/36dn3wk-l76xs.js`; an earlier full crawl of
the contest bundle measured 16 chunks / 993,433 bytes / 19 `paystack` mentions / 0 keys.
Fix: add `EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY` to the `production` profile's `env` in `eas.json`.

**D5 — `PAYSTACK_BASE_URL` is a live footgun with no runtime guard on the web plane.**
`backend/internal/config/config.go:1545-1547` forbids it outside development, but
`frontend-web/src/server/payments/paystack-base.ts` honours it silently, and
`frontend-web/src/server/voting/payment/paystack.ts:1-30` hardcodes `https://api.paystack.co`
and therefore *bypasses* that helper — two different base-URL policies inside one plane.

## 5. What remains unprovable from here

1. **Live vs test key mode.** Both `sk_live_…` and `sk_test_…` satisfy every observable above.
   Production values live only in Railway (Go) and the cPanel app's env (Next); all local
   `.env` files are test-class. The only ways to close this: read the Railway variables, or
   the Paystack dashboard's live/test toggle, or one real charge.
2. **End-to-end credit.** No successful `verifyAndCreditPaidVote` has been observed today —
   with `totalVotes: 0` and no packages, there is no path for a customer to produce one.
3. **Ledger integrity under real load**, refund rails (`PAYSTACK_REFUND…`,
   `ADMIN_REVERSAL_PAYSTACK_REFUND`), and the reconcile/recover cron actually draining.

## 6. Owner actions, in order

1. **Confirm key mode** (read-only; the decision everything else depends on). `railway` here is
   5.71.0, whose variable verb is `railway variable list` — there is **no** `--property`, and
   both `--json` and `--kv` "include raw values", so pipe straight into a masker that prints
   only the key's class and length:
   ```bash
   railway variable list --environment Production --service <backend-service> --json \
     | python3 -c '
import sys,json,re
d=json.load(sys.stdin); k=d.get("PAYSTACK_SECRET_KEY","")
m=re.match(r"(sk_live|sk_test|sk_)",k)
cls=m.group(1) if m else "unrecognised"
print("PAYSTACK_SECRET_KEY: NOT SET" if not k else "class="+cls+" len="+str(len(k))+" (value not printed)")
'
   ```
   Both branches were executed against a synthetic payload before publishing this, so the mask
   is proven, not assumed. Expect `sk_live`. If it prints `sk_test`, **the site has never been
   able to take real money** and every "payment failed" report since then is explained. Do not
   run this with `-k/--kv`, and never redirect the raw `--json` to a file.
2. **Decide the voting posture.** If paid voting should collect money for Open Mic: set
   `paidVotingEnabled=true` (or `votingType:"both"`), insert ≥1 `vote_packages` row for contest
   `d0067d41-…`, and enrol contestants. Until all three are true, the paid path stays closed by
   design and D2 is the whole story.
3. **Fix D1** — one-line flag guard in `RestaurantCheckoutClient.tsx`, or flip
   `FEATURE_RESTAURANT_PAYSTACK_CHECKOUT_ENABLED=true` on both planes (Go needs the Go env;
   the BFF needs its own).
4. **Fix D4** before the next EAS build, otherwise the App Store/Play binary ships with a test
   key.
5. **Authorize the last-mile test** (the only thing that upgrades line 17 to green):
   one authenticated ₦100 charge on an enabled rail — wallet top-up is the cheapest, since it
   needs no contest config — then verify `GET /api/finance/wallet/balance` moved, confirm the
   row in the Paystack dashboard, and refund it.

Reproduce any row of the scorecard with:

```bash
GO=https://backend-production-1b33d.up.railway.app; W=https://www.spotlightng.com
probe(){ printf '%-72s ' "$2"; curl -s -m 20 -o /tmp/p.json -w 'http=%{http_code} ' -X "$1" "$2" \
  -H 'content-type: application/json' -d '{}'; head -c 160 /tmp/p.json; echo; }
probe GET "$GO/api/v1/public/build"
probe POST "$W/api/webhooks/paystack"                      # 401 = secret key present
probe POST "$GO/api/finance/mobility/rides/paystack/initiate"   # 401 = mounted (flag ON)
probe POST "$GO/api/finance/restaurant/00000000-0000-4000-8000-000000000000/orders/paystack/initiate"  # 404 = OFF
probe POST "$W/api/v2/votes/paid/initiate"
# → 400 contestId is required (an empty body never reaches the config gate). With the full
#   body it does:
curl -s -m 25 -X POST "$W/api/v2/votes/paid/initiate" -H 'content-type: application/json' \
  -d '{"contestId":"d0067d41-6d28-4295-841b-b2ba79b0a21b","contestantId":"00000000-0000-4000-8000-000000000000","voterEmail":"probe@example.com","voterName":"Probe","packageId":"00000000-0000-4000-8000-000000000000"}'
# → {"success":false,"error":"Paid voting is not enabled"}   (http 400, before any insert)
```
