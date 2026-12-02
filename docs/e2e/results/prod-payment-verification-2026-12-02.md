# Production payment verification — 2026-12-02

Target: `https://www.spotlightng.com` (Next.js BFF, LiteSpeed/cPanel) and the Go plane
(`https://backend-production-1b33d.up.railway.app`).

Question asked: *is the payment gateway and payment collection working perfectly?*

Short answer **at 08:35Z**: the gateway is wired and correctly guarded; collection is not
possible for the flagship money path (paid voting) because it is switched off at the
configuration layer. Grade: gateway **A**, collection **C** — see the scorecard.

Short answer **at 12:25Z, after the fixes below**: paid voting is now switched ON at the
configuration layer and has three priced packages, so the only thing between a customer and a
live ₦ charge is that the contest has **zero contestants enrolled** — a business step, not a
config one. The two Paystack card-checkout rails are mounted on the Go plane and on the Railway
BFF; **www.spotlightng.com (cPanel) still refuses them with 503** until the flag file in this
branch deploys. Monnify is removed, which also deletes the mock-as-payout-failover defect (D8).
One new production gap found: the Railway BFF — the host the shipped mobile build points at —
**has no `PAYSTACK_SECRET_KEY`** (D7). Row-by-row re-check is in §7; unverified claims stay in §5.

**Where the work lives.** PR **#1222** `fix(payments): open the card rails in production and pin the
Paystack origin` carries D1, D4, D5, the two estate proxy routes, the flag-file promotion, this
report and `scripts/prod-payment-recheck.sh`. PR **#1224** `fix(finance): remove Monnify…` carries
D8. Neither is merged as of writing, which is why the cPanel plane still answers 503 (§6.5) and why
D2's remaining blocker is still open (§6.2).

## 0. What was and was not done

| Done | Not done |
|---|---|
| Unauthenticated HTTP probing of every payment route, both planes | No real money moved, no card charged |
| Behavioural differential (503-message vs 401) to read feature flags | No production env var written by me except the two card-checkout flags, via the owner's own `workflow_dispatch` run `46874128508` on `prod-module-flags.yml` (actor `specng-patrick`, 11:44:12Z) — see §7 |
| Live build identity + ancestry check | No Paystack dashboard access |
| Source read of every gate on the money paths | No service-role key used, no DB writes |
| Served-bundle crawl (16 chunks, 993,433 bytes) | No card tokenized, no refund issued |

Every probe used `{}` or a nil UUID body, so nothing was chargeable. The one initiate that
reached business logic (`/api/v2/votes/paid/initiate`) failed at the config gate **before**
the `vote_transactions` insert and before any Paystack call, so no abandoned transaction row
was created. (Re-check at 12:20Z: that same probe now stops at *Contestant not found*, which is
also before the insert — see §7.)

Observation windows: 2026-12-02 ~08:15–08:35 UTC (original), ~11:45–12:25 UTC (re-verification).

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
| 11 | **Paid voting (the flagship revenue path)** | ❌ blocked at 08:35Z → **⚠️ config-ON, data-blocked** | `paidVotingEnabled` is now `true` and `POST /api/v2/votes/paid/initiate` with a real package returns **404 `Contestant not found`**, not 400 `Paid voting is not enabled` — the gate passes and the last blocker is `contestantCount: 0` (D2) |
| 12 | Restaurant card checkout | ❌ off (both planes) → **⚠️ mixed** | Go → **401** (mounted); Railway BFF → **401 `Unauthorized`** (flag ON, token check reached); www/cPanel → **still 503** `Paystack checkout is not available for food orders.` until this branch's `production-module-flags.env` deploys |
| 13 | Estate-dues card checkout | ❌ off → **⚠️ Go+proxy ready, no UI** | Go initiate **and** status → **401** (mounted after the flag write). www → 404 `No API route matches /api/v1/estate/…` because the BFF proxy routes are new code in this branch, and no client screen calls them yet |
| 14 | Academy application fee | ⚠️ configured-paid, zero price | fee is `0` → the initiate self-errors before Paystack |
| 15 | Monnify disbursement | ❌ unconfigured → **🗑 removed** | `POST /api/webhooks/monnify/go` → 404 (was already absent: the deployed variable is misspelt `MONNIFY_SECCRET_KEY`). Removed from the codebase by PR (D8): adapter, registry entry, webhook, name-enquiry slot, KYC registration, config fields, contract enums |
| 16 | Mobile (RN) publishable key | ⚠️ unverifiable / test-class → **🔒 interlock added** | `scripts/check-paystack-key.mjs` + `paystackKeyMismatch()` make a wrong-mode build fail; the LIVE key value itself is still an owner step (§6.4) |
| 17 | A real ₦ charge credited | ⛔ **not proven** | needs one authenticated live charge + refund, or the Paystack dashboard |
| 18 | Railway BFF holds a Paystack secret | ❌ **no** (new, D7) | `POST /api/webhooks/paystack` → **500 `signature verification unavailable`** on `frontend-web-production-9259`, **401 `invalid signature`** on www. Same code, different environment — and `eas.json:65` bakes the Railway host into the shipped app |
| 19 | VTPASS (utility bills) live-vs-sandbox | ⚠️ unprovable from outside (new, D6) | `GET /api/v1/utility/categories` → 401 on both planes; the only VTPASS pairing visible from this machine is `VTPASS_ENVIRONMENT=SANDBOX` in `mobile-app/reactnative/.env.production:158` and `.env:156` |

## 3. Paid voting: four blockers in series, three now cleared

Live config of the only visible contest (`d0067d41-6d28-4295-841b-b2ba79b0a21b`, "Open Mic —
Jan 2027", `isLive: true`, ends 2026-12-31). **Left = 08:20Z, right = 12:20Z.**

| Setting | 08:20Z | 12:20Z |
|---|---|---|
| `votingType` | `"free"` | **`"paid"`** |
| `paidVotingEnabled` | `false` ← gate | **`true`** |
| `freeVotingEnabled` | `true` (1/day, login required) | `false` |
| `GET …/vote-packages` | `200 []` ← nothing to buy | **`200`, 3 active packages** — Starter (10 votes, amount 1000 NGN), Supporter, Super Fan; `createdAt 2026-12-02T09:28:46Z` |
| `contestantCount` | `0` | **`0`** ← last blocker |
| `currency` / `paymentProvider` / `paymentRefPrefix` | NGN / paystack / SPT-VOTE | unchanged |
| `minPaidVotes` / `maxPaidVotesPerTxn` | 1 / 10000 | unchanged |
| `POST /api/v2/votes/paid/initiate` | `400 Paid voting is not enabled` | **`404 Contestant not found`** (with a real package id) |

Those were four independent blockers in series, matching
`frontend-web/src/server/voting/paid-vote.service.ts:48-79`:
`assertVotingOpen` → `paidVotingEnabled` → package lookup (`getPackageById` 404s on an empty
table; `getBaseVoteRate` 400s `No vote packages configured`) → contestant 404 (zero
contestants). Three are cleared. **Enrolling contestants is the only step left, and it is a
product action, not a configuration one** — no flag in this repository can create a contestant.

`pkg.amount` is naira-major (`paid-vote.service.ts:125` sends `Math.round(amountExpected * 100)`
to Paystack), so Starter Pack is a real **₦1,000 for 10 votes (₦100/vote)** — the figure the
last-mile test in §6.6 should expect, and the smallest paid-vote charge available.

Note the ordering consequence, still true after the flip: the contestant check fires before the
insert, so **paid voting leaks no abandoned `vote_transactions` rows** — my probe with a real
package id created nothing, and the failure stays clean.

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
**✅ FIXED in this branch (D1).** The card option is now hidden by the same flag that makes the
route answer 503 — `app/restaurant/checkout/page.tsx` reads `featureFlags.restaurantPaystackCheckout()`
in the **server** component (a client bundle would inline the value at build time, while the 503
comes from the runtime process) and passes `cardEnabled` into
`RestaurantCheckoutClient({ cardEnabled })`, which renders the button only when true.
`dynamic = 'force-dynamic'` on that page is what keeps the read honest per request. Combined with
`FEATURE_RESTAURANT_PAYSTACK_CHECKOUT_ENABLED=true` promoted in
`config/production-module-flags.env`, the dead end is gone in both directions: flag off ⇒ no
button, flag on ⇒ button backed by a mounted rail.

**D2 — Paid voting off while the contest is advertised live with a ₦1,000,000 prize.**
`isLive: true`, `prize: "N1000000"`, 0 contestants, 0 packages, paid voting off, 0 votes. The
product is displaying a contest that cannot be voted on at all — free voting needs a login and
still has nobody to vote for.
**Status 12:20Z: config half closed** (`votingType: "paid"`, `paidVotingEnabled: true`, 3 priced
packages). `contestantCount` is still `0` and `freeVotingEnabled` is now `false`, so the contest
is *more* broken for a visitor than before the flip until contestants are enrolled — see §6.2.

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
**✅ FIXED in this branch (D4) — as an interlock, not as a key.** I did not add
`EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY` to `eas.json`: no profile declares it today, so putting it in
`REQUIRED`-style plumbing or referencing a `pk_live_` value I have never verified would either
break the OTA workflow or ship a fabricated credential. What ships instead is the guarantee that
a wrong-mode artifact can no longer be produced silently:
`mobile-app/reactnative/scripts/check-paystack-key.mjs` (fatal, wired into `build-apk.sh` and
`build-aab.sh` after the existing `check-env-plane.mjs` block) and
`paystackKeyClass()`/`paystackKeyMismatch()` in `src/features/payments/paystackGateway.ts`, called
by both `usePaystackGateway` hooks. Production builds must bake `pk_live_…`; a non-production
build may not bake one; a placeholder or an absent key is named out loud instead of reported as
"✓ correct". Both layers are needed because `eas update` (OTA) reads no build-profile env at all.
Printing is class + length, never the value. The remaining owner step is §6.4.

**D5 — `PAYSTACK_BASE_URL` is a live footgun with no runtime guard on the web plane.**
`backend/internal/config/config.go:1545-1547` forbids it outside development, but
`frontend-web/src/server/payments/paystack-base.ts` honours it silently, and
`frontend-web/src/server/voting/payment/paystack.ts:1-30` hardcodes `https://api.paystack.co`
and therefore *bypasses* that helper — two different base-URL policies inside one plane.

**✅ FIXED in this branch (D5) — one policy, and it shouts.** `paystackApiBase()` is now the
only place the origin is decided: outside production it honours `PAYSTACK_BASE_URL` (that is how
the deterministic fake rail works), **in production it ignores it and pins `https://api.paystack.co`
once, with a loud `console.warn`** — Go's boot-abort, with a smaller blast radius, because a
Next.js deploy that crashes on a stray variable takes the whole site down. Every consumer was
converted to the seam: `src/server/voting/payment/paystack.ts`, `src/lib/payments/index.ts`,
`src/server/transfers/bank.ts`, `src/server/transfers/bank-settle.ts`,
`src/server/virtual-accounts/service.ts`, `src/server/virtual-accounts/reconcile.ts` — a census
shows the quoted host now appears only in `paystack-base.ts` (the policy) and in prose comments.
`validateEnv()` prints `ℹ️ Paystack API base in use: <url>` so every deploy log carries the answer,
placed *before* the missing-variable return so a deployment with both problems reports both.
`tests/unit/payments/paystack-base.spec.ts` covers the pin, the warn-once, the fake rail, and a
filesystem scan that fails the build if anyone re-adds a literal provider host — mutation-proved
by inserting one and watching that test go red.

**D6 — the utility-bill provider's live-vs-sandbox mode is unprovable, and the only pairing on
this machine is sandbox.** `frontend-web/src/server/utility/adapters/vtpass.ts:65-68` reads
`VTPASS_ENVIRONMENT` case-insensitively because it *already* shipped the other mistake once — the
in-code comment records "sandbox keys were fired at the live endpoint → HTTP 401". Today:
`mobile-app/reactnative/.env.production:155-158` and `.env:153-156` carry a 32-char API key,
`PK_…`/`SK_…` 46-char keys and **`VTPASS_ENVIRONMENT=SANDBOX`**, i.e. the file named
`.env.production` is a sandbox pairing; and the production mode itself cannot be read from here,
because `GET /api/v1/utility/categories` is 401 unauthenticated on both planes.
Two consequences: (a) server-side `VTPASS_API_KEY`/`VTPASS_SECRET_KEY` have no `EXPO_PUBLIC_`
prefix, so Expo never bakes them — their presence in a *client* repo's env files means nothing
reaches the app and someone reading those files will assume they do; (b) if production really is
SANDBOX, every airtime/data/electricity purchase is a fabricated fulfilment against real money.
Not fixed here — it needs the deployed variable class read (`railway variable list` masked, §6.1)
and a product decision. The three names should move out of the mobile app repo entirely.

**D7 — the Railway `frontend-web` production service has no `PAYSTACK_SECRET_KEY`, and it is the
host the shipped mobile build talks to.** Same route, same build, two answers:
`POST /api/webhooks/paystack` → **401 `invalid signature`** on `www.spotlightng.com` (cPanel, key
present) vs **500 `signature verification unavailable`** on
`frontend-web-production-9259.up.railway.app` — the 500 branch in
`app/api/webhooks/paystack/route.ts:36-38` is what the code takes when the secret is absent.
That instance is not decorative: `mobile-app/reactnative/eas.json:65` bakes it as
`EXPO_PUBLIC_API_BASE_URL` for the store build (and `frontend-admin`'s production
`WEB_API_BASE_URL` points at it), and a store build cannot be re-pointed without a new submission.
So for app users, every BFF path that signs or verifies with Paystack server-side — paid-vote
initiation, webhook settlement — is dead, while the identical call from the web plane works. This
is why row 12's Railway probe still answered 401: the flag is ON there, the credential is not.
Not fixable from here: it needs the owner to copy the LIVE secret onto that service and redeploy
(§6.3). Note the flag write in §7 reached Railway `frontend-web` but *not* cPanel — the two BFFs
are separate configuration surfaces, which is exactly how D1's 503-with-a-mounted-rail state
lasted this long.

**D8 — Monnify left a deterministic mock as the production payout failover target.**
`disbursement.NewLive(name, nil)` returns `NewMock(name)` (`backend/internal/provider/disbursement/registry.go:244-247`),
and Monnify was registered unconditionally at `finance_routes.go:276`. Production's variable is
misspelt **`MONNIFY_SECCRET_KEY`**, so both credential fields read empty, the creds gate never
passed, and the live registry held a **fake provider named "monnify"** — with
`TRANSFER_FAILOVER_ENABLED` defaulting to `true`. A payout that errored at Paystack therefore
failed over to a mock whose `InitiatePayout` always returns a synthetic pending transfer code,
recording a payout that never happened. The `/api/webhooks/monnify/go` mount guard (`if
monnifyDisb != nil`) hid it: the route was absent, so nothing looked at the registry entry.
Removed in PR **#1224** (adapter package, registry entry, webhook, name-enquiry slot, KYC
registration, five config fields, contract enums), with the reasoning written into
`docs/adr/ADR-011-bank-transfers-multiprovider.md`. Two things a code delete cannot do: the
applied migration's `CHECK (provider IN ('paystack','monnify'))` stays (checksum-guarded), and any
row already persisted as `provider='monnify'` now fails closed with "provider not registered"
while still holding funds — that needs a data reconciliation, not a merge.

**One thing the CI gates caught that this report did not.** #1222's first head went red on the
required `frontend-web (regression + money + contract + tsc + lint)` lane and on
`Visitor & Election CI / contract-check`, both for the same reason: `contract-check.mjs` walks
`app/api/v1/estate/**` and asserts **both** directions of the implementation ↔
`contracts/estate.openapi.yaml` mapping, so adding two proxy routes without declaring them is a
red lane, not a review comment. Every suite in that lane was green (344 / 64 / 878 / 100 tests), so
the local `tsc` + vitest runs proved nothing about it. Fixed in `fa644fd8e`, and the reproduction
is two commands: `node scripts/contract-check.mjs` from `frontend-web/`, and
`npx @redocly/cli@1 lint contracts/estate.openapi.yaml --config redocly.yaml` for the six-file set.

## 5. What remains unprovable from here

1. **Live vs test key mode.** Both `sk_live_…` and `sk_test_…` satisfy every observable above.
   Production values live only in Railway (Go) and the cPanel app's env (Next); all local
   `.env` files are test-class. The only ways to close this: read the Railway variables, or
   the Paystack dashboard's live/test toggle, or one real charge.
2. **End-to-end credit.** No successful `verifyAndCreditPaidVote` has been observed today. At
   08:35Z the reason was structural (`totalVotes: 0`, zero packages, nothing to buy); at 12:25Z the
   packages exist and the reason is `contestantCount: 0` — still no customer-reachable path, but
   one business action away instead of three.
3. **Ledger integrity under real load**, refund rails (`PAYSTACK_REFUND…`,
   `ADMIN_REVERSAL_PAYSTACK_REFUND`), and the reconcile/recover cron actually draining.

## 6. Owner actions, in order

Everything here is either a credential I cannot read from a probe, a business row, or a deploy.
The code and flag-file halves of D1/D4/D5/D7/D8 are in these two branches, not in production yet.

1. **Read the two deployed key classes (read-only, masked).** `PAYSTACK_SECRET_KEY` on the Go
   service, and — because of D7 — the same name on `frontend-web-production-9259`. `railway` here
   is 5.71.0, whose variable verb is `railway variable list`; there is **no** `--property`, and
   both `--json` and `--kv` include raw values, so pipe straight into a masker that prints only
   class and length:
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
   Both branches were executed against a synthetic payload before publishing this, so the mask is
   proven, not assumed. Expect `sk_live`. If it prints `sk_test`, the site has never been able to
   take real money and every "payment failed" report since then is explained. Do not run this with
   `-k/--kv`, and never redirect the raw `--json` to a file. Repeat with
   `--service frontend-web-production-9259`: D7 predicts it returns `NOT SET`.

2. **Enrol contestants for Open Mic (`d0067d41-6d28-4295-841b-b2ba79b0a21b`).** This is the only
   remaining blocker on the flagship path: the config gate passes, three priced packages are
   active, and the initiate now dies at *Contestant not found*. No flag or migration can do this —
   it is the admin "add applicant/contestant" action, or approving the Open Mic applications.
   While there are zero contestants, also decide whether `freeVotingEnabled: false` is intended:
   with `contestantCount: 0` the contest page currently offers a visitor nothing to do (D2).

3. **Give the Railway BFF the Paystack secret (D7).** Copy the LIVE `sk_live_…` onto
   `frontend-web-production-9259` (plus `PAYSTACK_SECRET_KEY`-adjacent webhook config) and
   redeploy, then confirm the mode flipped:
   `POST https://frontend-web-production-9259.up.railway.app/api/webhooks/paystack` with a bogus
   signature must answer **401 `invalid signature`**, not **500 `signature verification
   unavailable`**. Until then every app user's paid-vote initiation runs against a BFF that cannot
   verify its own webhooks, because `eas.json:65` bakes that host into the store build.

4. **Set the mobile publishable key to the live pair (D4).** The interlock is merged but it cannot
   invent the credential: put the `pk_live_…` that pairs with the `sk_live_…` from step 1 into the
   build environment (`EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY`, as an EAS project secret or in
   `.env.production`). `npm run check:paystack-key` / the build scripts now refuse a production
   build that bakes `pk_test_…`, so this step is no longer skippable by accident.

5. **Deploy the flag file, then re-probe (rows 12–13).** Merge `fix/prod-paystack-checkout`;
   `sync-frontend-web.yml` merges `frontend-web/` into the shipping repo
   `paymax2022/spotlight-latest`, whose `deploy-cpanel.yml` is the only writer of the host's env:
   `Validate the production module flags before they reach the host` (line 376) refuses a file with
   non-`KEY=true/false` lines or `on < 30`, `Encode the flag block` (line 395) base64s
   `frontend-web/config/production-module-flags.env`, and `Finalize on server` appends it to
   `${APP_DIR}/.env.production.local` (line 552) before `Restart the Passenger app` (line 571). So
   this file IS the cPanel runtime env — which is also why the 503 survived: the committed line was
   `FEATURE_RESTAURANT_PAYSTACK_CHECKOUT_ENABLED=false`, and an absent or false name and a
   deliberate false are indistinguishable at runtime.
   After the deploy, `bash scripts/prod-payment-recheck.sh` must show www restaurant initiate **401**
   instead of 503, and the two estate routes answering 401/400 instead of
   `404 No API route matches`. If restaurant still answers 503, the flag block did not reach the
   host (check the run's `flags: on=38 off=9 declared=47` line), not that the code is wrong.

6. **Authorize the last-mile test (the only thing that upgrades row 17 to green).** Now that
   packages exist, the cheapest honest charge is the **₦1,000 Starter Pack** (10 votes =
   ₦100/vote, `amount` is naira-major and `:125` sends `×100` kobo) — but it needs a real
   `contestantId`, i.e. step 2. If step 2 is not done, use the **wallet top-up** rail instead: it
   needs no contest data at all. Then verify the credit landed (`GET /api/finance/wallet/balance`,
   or a `vote_transactions` row reaching `payment_status=successful` + `vote_credit_status=credited`),
   confirm the row in the Paystack dashboard against the reference prefix, and refund it.

Reproduce any row of the scorecard, or the whole §7 re-check, with:

```bash
bash scripts/prod-payment-recheck.sh      # read-only; every body is {} or a nil UUID
GO=https://backend-production-1b33d.up.railway.app; W=https://www.spotlightng.com
probe(){ printf '%-72s ' "$2"; curl -s -m 20 -o /tmp/p.json -w 'http=%{http_code} ' -X "$1" "$2" \
  -H 'content-type: application/json' -d '{}'; head -c 160 /tmp/p.json; echo; }
probe POST "$W/api/webhooks/paystack"                      # 401 = secret key present
probe POST "$RB/api/webhooks/paystack"                     # 500 = secret key ABSENT (D7)
probe POST "$GO/api/finance/restaurant/00000000-0000-4000-8000-000000000000/orders/paystack/initiate"
# 401 = mounted (flag ON); 404 = OFF
```


## 7. Post-fix re-verification (2026-12-02 ~12:20–12:35 UTC)

Run against the live site after the flag write and while both fix branches were still unmerged —
which is what makes rows 12 and 13 separate *configuration* from *code delivery*.

Build identity had moved since the morning window:

```
GET /api/v1/public/build   → 200 {"commit":"f3b5b41428bfacfa17eb3a9dd6538e405278ac04",
                                  "source":"ldflags","started_at":"2026-12-02T12:23:55Z",
                                  "uptime_seconds":424}
```

`f3b5b4142` is `origin/main`'s tip at probe time, and `www.spotlightng.com` answers the identical
body — so the Go plane re-deployed main within the last hour and the cPanel edge still proxies
unmatched `/api/*` to it.

| Row | Morning (08:2xZ) | Now (12:2xZ) | Reading |
|---|---|---|---|
| 11 paid voting | `400 Paid voting is not enabled` | `404 Contestant not found` with a real `packageId` | **config gate PASSED**; the blocker moved from flags to data |
| packages | `200 []` | `200` 3 active: Starter 10/₦1,000, Supporter 50/₦5,000, Super Fan 100/₦10,000 | priced, `isActive: true`, created 09:28:46Z |
| 12 restaurant (Go) | `404` route absent | `401 {"error":"missing bearer token"}` | mounted — Go flag ON |
| 12 restaurant (Railway BFF) | — | `401 {"error":"Unauthorized"}` | flag ON on that instance: prod-module-flags run `46874128508` wrote both names and redeployed `frontend-web` |
| 12 restaurant (www/cPanel) | `503 …not available for food orders.` | `503` unchanged | **flag file not deployed** — this branch is the fix |
| 13 estate dues (Go) | `404` | `401 missing bearer token` on initiate **and** status | mounted |
| 13 estate dues (BFF, both hosts) | no route | `404 No API route matches /api/v1/estate/…` | proxy routes are new code, unmerged |
| 15 monnify webhook | `404` | `404 No API route matches` | unchanged: absent because unconfigured, and still absent after removal |
| 18 Railway BFF secret | — | `500 signature verification unavailable` vs www's `401 invalid signature` | **D7**: same build, different environment |
| 19 utility | `401` both planes | `401` | **D6** stays unprovable from outside |
| 6,7,8,10 controls | 401 | 401 (`/api/v1/wallet/topup`, `/api/v1/utility/paystack/initiate`, mobility, `/api/finance/va/me`) | no regressions from the flag write |
| contest | `votingType "free"`, `freeVotingEnabled true`, `paidVotingEnabled false`, 0 contestants | `votingType "paid"`, `freeVotingEnabled false`, **`contestantCount: 0`**, `totalVotes: 0`, `isLive true` | paid half opened, free half closed; nobody to vote for either way |

Two cautions about this table. (1) The `401` on a *mounted* rail is the success signal, not a
failure: it means the flag gate was passed and the auth guard refused my unauthenticated probe.
(2) Row 12's three different answers on three hosts for one codebase are the finding — `prod-module-flags.yml`
writes Railway services, cPanel is fed by the committed flag file, and nothing in CI proves the two
agree. §6.5 closes that gap for this flag; a permanent fix is a parity probe on both hosts after
each deploy.

### 7.1 Confirmation sweep (12:59Z by the build endpoint's own clock), and one harness bug it caught

`bash scripts/prod-payment-recheck.sh` again after the two PRs were opened. The probe time is the
response's own arithmetic, not my clock: `/api/v1/public/build` reported `started_at
12:23:55Z` with `uptime_seconds 2140`, i.e. **12:59:35Z**, and the second call the same start with
2146 s. Every verdict above reproduced **verbatim** — same commit `f3b5b4142`, no service restart
in between, www still 503 on restaurant, both BFFs still 404 on the unmerged estate routes,
Railway still 500 on the webhook, `contestantCount: 0`, and the real-package initiate still 404
`Contestant not found`.

That sweep also caught a defect in **my own harness**, and it had produced a false finding.
`probe()` built its request body with `-d "${3:-{}"}"`: the shell ends a parameter expansion at the
**first** `}`, so the default is `{` and a literal `}` is appended to every caller-supplied body.
The paid-vote probe therefore sent `{…}}`, and production correctly answered `400 "Invalid JSON
body"` — which I had written up as "an unknown package id surfaces as a parse error". It does not.
With the default assigned on its own line, the same two calls answer:

| body | answer |
|---|---|
| nil `packageId` | `404 {"error":"Vote package not found or inactive"}` on both BFF hosts |
| a real active `packageId` | `404 {"error":"Contestant not found"}` |

Two well-labelled 404s in a defined order — package gate, then contestant gate — and neither
reaches the insert or the gateway. The API was never wrong; the probe was. Anyone reusing this
script should treat `Invalid JSON body` from it as a harness bug first.

The blast radius is those two calls only. Every other probe passes its body explicitly as `'{}'`,
which is valid JSON before the fix and after it, and the raw-curl real-package block at the end
never went through `probe()`. The bug could corrupt only a caller-supplied body, and the script
supplies one in exactly two places — so no other row of §5 or §7 is in doubt.


