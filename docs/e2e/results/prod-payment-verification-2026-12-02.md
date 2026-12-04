# Production payment verification — 2026-12-02

Target: `https://www.spotlightng.com` (Next.js BFF, LiteSpeed/cPanel) and the Go plane
(`https://backend-production-1b33d.up.railway.app`).

Question asked: *is the payment gateway and payment collection working perfectly?*

Short answer **at 08:35Z**: the gateway is wired and correctly guarded; collection is not
possible for the flagship money path (paid voting) because it is switched off at the
configuration layer. Grade: gateway **A**, collection **C** — see the scorecard.

Short answer **at 12:25Z, after the fixes below**: paid voting is now switched ON at the
configuration layer and has three priced packages, so on the **web** plane the only thing between a
customer and a live ₦ charge is that the contest has **zero contestants enrolled** — a business step,
not a config one. The two Paystack card-checkout rails are mounted on the Go plane and on the Railway
BFF; **www.spotlightng.com (cPanel) still refuses them with 503** until the flag file in this
branch deploys. Monnify is removed, which also deletes the mock-as-payout-failover defect (D8).
One new production gap found: the Railway BFF — the host the shipped mobile build points at —
**has no `PAYSTACK_SECRET_KEY`** (D7). Row-by-row re-check is in §7; unverified claims stay in §5.

Short answer **at 13:19Z, after reading the deployed variables (§7.2; the clock is the build
endpoint's own arithmetic — `started_at 12:23:55Z` + `uptime_seconds 3323`, same commit
`f3b5b4142`, no restart)**: the Go plane's key is **live-class and present** (`sk_live_***`), so
collection was never blocked by the backend's credential. Three claims above needed correcting —
app users are **two** steps from a charge, not one, because paid voting exists only in the BFF and
that BFF has no secret; production utility billing is configured for the VTPASS **sandbox**, not
merely "unprovable"; and the two production hosts carry **different live public keys** (D9), which
the Paystack API could not adjudicate from here.

**Where the work lives.** PR **#1222** `fix(payments): open the card rails in production and pin the
Paystack origin` carries D1, D4, D5, the two estate proxy routes, the flag-file promotion, this
report and `scripts/prod-payment-recheck.sh`. PR **#1224** `fix(finance): remove Monnify…` carries
D8. **Both merged** — `c6cc15ed6` at 13:46:13Z and `0fa789ca1` at 13:58:37Z — and the web plane
redeployed on both, so the cPanel 503 in §6.5 is closed (§7.3). D2's remaining blocker is
unaffected by a merge: it is `contestantCount: 0`, a data gap (§6.2). D6's sandbox finding and D9
are configuration and dashboard facts — no branch can carry them; they are §6.1–§6.8. **D10 is the one
defect that could not have been found on 2026-12-02**: it shipped with #1247 on 2026-12-03, and §7.5 records
how a false claim in this report ("neither ship carried a payment path") led to it.

## 0. What was and was not done

| Done | Not done |
|---|---|
| Unauthenticated HTTP probing of every payment route, both planes | No real money moved, no card charged |
| Behavioural differential (503-message vs 401) to read feature flags | No production env var written by me except the two card-checkout flags, via the owner's own `workflow_dispatch` run `46874128508` on `prod-module-flags.yml` (actor `specng-patrick`, 11:44:12Z) — see §7 |
| Live build identity + ancestry check | No Paystack dashboard access |
| Source read of every gate on the money paths | No service-role key used, no DB writes |
| Direct **read-only** SQL on both remote databases (§7.9): production via the Railway `DATABASE_URL` with `default_transaction_read_only=on` + a statement timeout, staging via `supabase db query --linked`. Only the URL's username and host were ever printed; the password went to libpq and nowhere else | No row inserted, updated or deleted on any plane — every statement was a `SELECT`, and the aggregate census (§7.9) touched 147 columns / 221 rows without a write |
| Served-bundle crawl (16 chunks, 993,433 bytes) | No card tokenized, no refund issued |
| Masked read of deployed Railway variables, 3 environments × 2 services (`railway variable list --json` piped straight into a projector that prints name/length/prefix-class only) | No raw variable value printed, redirected, or written to a file — including the failure branches |
| Two outbound authenticated reads of the gateway (`GET api.paystack.co/integration`, `/balance`) with the deployed Go secret, plus a bogus-key control | No Paystack account data returned — both answered 403 for the real key **and** the bogus one, which is why §4 D9 stays open |
| | No Railway variable written, rotated or deleted by me; §6.8's deletes are owner-run |
| **Two merges of *code* I performed and can prove from my own tool output: #1256 → squash `de0d6bad6` at 03:15:06Z** (§7.13) **and #1258 → squash `45a9a181f` at 05:09:24Z** (§7.17). The report's own landings followed, markdown-only: #1253 → squash `bfd161c27` at 06:36:35Z (§7.21) and #1260 → squash `868f01ff0` at 07:13:32Z (§7.22), and #1261 as the correction pass that added this sentence — each with a CAS guard on the live head read in the same command as the merge, the 14 required contexts read twice, `mergeable_state=clean`, and a per-path blob proof after landing (5/5 files for #1256, 4/4 for #1258). Attribution limit, stated rather than papered over: `mergedBy.login` is `specng-patrick` for **every merged PR in the range #1220–#1260** — a 34-row census re-read at 07:35:24Z from `gh pr list --state merged --limit 300 --json number,mergedBy`, `distinct_actors=1`, and the arithmetic closes on re-read at 09:00Z: that same range now returns **37**, and the three added are exactly #1249 (07:44:57Z), #1261 (08:04:21Z) and #1259 (08:51:22Z), i.e. the 07:35:24Z number was right for its own minute — which is a wider set than the six names this cell used to list (#1222, #1230, #1240, #1242, #1246 and every docs landing were always in the arc too), and it is exactly why metadata cannot name who landed the earlier ones: it is the single account both I and the peer session sign as, so GitHub sees one actor for all 34 | Not a branch deleted, not a force-push, not an EAS release, not a Railway variable, not a `Production` GitHub-environment approval. The deploys this report measures are the pipeline's own response to a merge, and each is re-read from the shipped artifact (`/api/v1/public/build`, `railway deployment list`, mirror blobs) rather than asserted from the commit message |

Every probe used `{}` or a nil UUID body, so nothing was chargeable. The one initiate that
reached business logic (`/api/v2/votes/paid/initiate`) failed at the config gate **before**
the `vote_transactions` insert and before any Paystack call, so no abandoned transaction row
was created. (Re-check at 12:20Z: that same probe now stops at *Contestant not found*, which is
also before the insert — see §7.)

Observation windows: 2026-12-02 ~08:15–08:35 UTC (original), ~11:45–12:25 UTC (re-verification),
and two later single sweeps whose clocks come from the build endpoint itself rather than this
machine — 12:59:35Z (§7.1) and 13:19:18Z (§7.2).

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
| 2 | Go plane has a usable secret key | ✅ green | **Direct read (§7.2): `sk_live_***`, len 48.** Behavioural corroboration unchanged: `/api/finance/mobility/rides/paystack/initiate` → **401**, and that route is registered only `if paystackClient != nil && cfg.FeatureTransportPaystackCheckoutEnabled` (`finance_routes.go:2563`); `paystackClient` is set only `if cfg.PaystackSecretKey != ""` (`finance_routes.go:261-265`) |
| 3 | Next plane has a usable secret key | ✅ green | `POST /api/webhooks/paystack` with a bogus signature → **401 `invalid signature`**, not 500 `signature verification unavailable`; the 500 branch is the code path taken when the key is absent |
| 4 | Key is well-formed (`sk_`) | ✅ green (indirect) | `config.go:1445` `prefix(...,"sk_",...)` appends to `problems`, and `Validate()` returns an error for any problem when `IsProd()` (`config.go:1610`), which `cmd/server/main.go:26` turns into `log.Fatalf` — prod is up, so the value is not a placeholder and starts with `sk_` |
| 5 | Webhook receivers live on both planes | ✅ green | Go `POST /api/webhooks/paystack/go` → **401**; Next `/api/webhooks/paystack` → **401** |
| 6 | Wallet top-up rail | ✅ mounted | `POST /api/v1/wallet/topup` → 401 `Unauthorized` (flag `FEATURE_WALLET_ENABLED` on; `requireRequestUser` reached) |
| 7 | Utility-bill card rail | ✅ mounted | `POST /api/v1/utility/paystack/initiate` → 401 (gate `_utils.ts:11` passed) |
| 8 | Transport ride card rail | ✅ mounted | Go `/api/finance/mobility/rides/paystack/initiate` + `/status` → 401 |
| 9 | Registration-fee card rail | ✅ mounted | Go `/api/finance/business/<id>/pay-fee/paystack{,/verify}` → 401 |
| 10 | DVA / virtual accounts | ✅ mounted | Go `/api/finance/va/me` → 401 |
| 11 | **Paid voting (the flagship revenue path)** | ❌ blocked at 08:35Z → **⚠️ config-ON, data-blocked** | `paidVotingEnabled` is now `true` and `POST /api/v2/votes/paid/initiate` with a real package returns **404 `Contestant not found`**, not 400 `Paid voting is not enabled` — the gate passes and the last blocker is `contestantCount: 0` (D2) |
| 12 | Restaurant card checkout | ✅ **green on all three planes** | Go → **401** (mounted); Railway BFF → **401**; www/cPanel → **503 → 401** at 14:10:34Z, after mirror deploy 117 shipped this branch's `production-module-flags.env` (§7.3) |
| 13 | Estate-dues card checkout | ✅ **rails live on all three planes; caller merged-pending** | 401 on `…/dues/invoices/<id>/pay/paystack/initiate` **and** on `GET …/dues/paystack/<ref>/status` for Go, `www` **and the Railway BFF** at 18:05Z, re-measured 00:46:07Z on the shipped `0b84626b4` build (§7.4) — the Railway half is what §7.3 measured as 404 at 16:09Z, before the train shipped. The mobile card rail no longer tops up and spends: PR **#1234** wires `onCard` to these two proxies, with a resolver screen for the confirm half. There is still no web dues screen at all, and #1234 reaches a device only after an owner-run EAS release (§7.4) |
| 14 | Academy application fee | ⚠️ configured-paid, zero price | fee is `0` → the initiate self-errors before Paystack |
| 15 | Monnify disbursement | ❌ unconfigured → **🗑 removed, and LIVE in production** | `POST /api/webhooks/monnify/go` → **404** at 18:03Z while `POST /api/webhooks/paystack/go` → 401 in the same run, so the 404 is "route gone" and not "app down" (was already absent in practice: the deployed variable is misspelt `MONNIFY_SECCRET_KEY`). Removed from the codebase by #1224 (landed `c6cc15ed6`, D8): adapter, registry entry, webhook, name-enquiry slot, KYC registration, config fields, contract enums — qualified here, because a reader who greps `monnify` in `contracts/` will find it and rightly doubt the sentence: two transfer-side enums deliberately keep the name (`contracts/openapi.yaml`, the transfer `provider` and beneficiary `provider` schemas, plus their `contracts/transfers.openapi.yaml` twins) so legacy rows stay representable, and each carries its own description saying the API never writes it. **§7.3's "codebase-level only so far" is superseded**: train `46919011753` completed `verdict=proceed development=shipped staging=shipped production=shipped` at 16:22:25Z (22/22 jobs success), and `/api/v1/public/build` on the production hosts now reads `commit: 0b84626b4` — descendant of `a3f958631`, itself a descendant of `c6cc15ed6` (`merge-base --is-ancestor` rc 0 both hops, §7.4). The §6.8 owner delete of the deployed credential is what remains, and it has **not** been run: all four names still read SET on all four Railway targets (§7.4, re-confirmed by *name* at 02:34:07Z in §7.8 — with denominators, and **zero** `MONNIFY_*` on development) |
| 16 | Mobile (RN) publishable key | ⚠️ unverifiable / test-class → **🔒 interlock added** | `scripts/check-paystack-key.mjs` + `paystackKeyMismatch()` make a wrong-mode build fail; the LIVE key value itself is still an owner step (§6.4) |
| 17 | A real ₦ charge credited | ⛔ **not proven** | needs one authenticated live charge + refund, or the Paystack dashboard |
| 18 | Railway BFF holds a Paystack secret | ❌ **no — confirmed by direct read** (D7) | `railway variable list` on `frontend-web`/production returns **no `PAYSTACK_SECRET_KEY` at all** while holding a `pk_live_***` (§7.2), which is the mechanism behind the behavioural split: **500 `signature verification unavailable`** on `frontend-web-production-9259` vs **401 `invalid signature`** on www. `eas.json:65` bakes the Railway host into the shipped app, so this is a paid-vote blocker for app users, not only a webhook one. **§7.11 turns it into one owner command** — the live secret is already on production `backend`, so it can be piped across without ever being displayed — and records the trap (staging's copy is `sk_test_***`, so a staging→production copy would verify signatures against the wrong account) plus the scope: **15 runtime modules** in `frontend-web` read that name |
| 19 | VTPASS (utility bills) live-vs-sandbox | ❌ **sandbox on both Railway production services** (was ⚠️ unprovable, D6) | Direct read: `VTPASS_ENVIRONMENT` is 7 characters on both — `sandbox` on `backend`, `SANDBOX` on `frontend-web` — and `vtpass.ts:65-68` matches case-insensitively. The mobile repo's `VTPASS_ENVIRONMENT=SANDBOX` is therefore the same mode, not a stray local file. cPanel's value remains unreadable (§6.1's SSH half) |
| 20 | One Paystack integration behind the plane pair | ⚠️ **open** (new, D9) | `PAYSTACK_PUBLIC_KEY` differs between production `backend` and `frontend-web` (both `pk_live_***`, len 48) while staging's two services share one `pk_test_***`. Re-measured **by SHA-256 prefix** at 03:03:22Z / 03:04:31Z so no key value was printed: production `backend` = `0e5acea36bc4`, production `frontend-web` = `7158d3b96d10` → **two different live integrations**; staging `backend` and staging `frontend-web` are both `c1bc6ca61c9a` → **one test integration**, identical across two reads. `GET /integration` and `/balance` answer 403 for the deployed key **and identically for a bogus key**, so the API offers no discriminator — dashboard check (§6.7) |
| 21 | The #1247 CAC registry rails: two fee rails gated on a live CAC reservation, two that debit **before** calling CAC | ⚠️ **unverified, live** (new, D10) | Read-only production evidence says the surface is *up*: the running container's 23:16:19 boot line prints `provider=cac-vas` — the HTTP provider, not the fail-closed `disabledProvider` — with `FEATURE_BUSINESS_REGISTRY_ENABLED=true` (23:51:26Z, 134 keys), admin-editable prices, and a deployed CAC credential that is the wire-test-accepted key with **one character appended** (61 vs 60, `deployed[0:60] == local`, hashes `058563c5388c…` vs `364d706f1d88…`). Mounting **is** proven from here: seven POST shapes under `/api/finance/business/` answer 401 while four invented shapes answer 404 (23:55:02–23:55:05Z made 5 calls, 00:13:31–00:13:36Z made 8; each battery also carried one `POST /api/finance/wallet/topup` → 404 control, which sits outside the business prefix and is not in the 7/4), so the routes exist and auth refused before any handler ran. Code reading then splits the risk, and my first draft had it merged: `pay-fee` and its Paystack twin require status `name_reserved`, which only a successful CAC reserve writes (`service.go:234`, gates at `:257`, `:375`), so a dead key there is a 409 rather than a debit; `registry/purchases` and `registry/tasks/:id/submit` post the debit **first** and call CAC after, and keep the money when the call fails by design (`registry_purchase.go:184`, `:217`, `:219-222`; `registry_apply.go:448`, `:484`, `:486`). What remains unproven is which of those a merchant actually meets — and there is a zero-money test for it: one authenticated `GET …/registry/entity?rc=…` (502 means the key is refused) before any charge (§4 D10, §6.9) |
| 22 | Voting-settings rail allowlist | ✅ **landed `37c3ded07`** — **live on `www.spotlightng.com` since 02:00:27Z**, and **on the Railway BFF since 02:53:48Z** — train `47247584334` shipped `919e1346b` to all three environments (per-destination proof in §7.7, the ship read in §7.10) | `POST /api/admin/voting/settings` copied unvalidated `body.paymentProvider` into `voting_settings`, whose CHECK still lists three rails with no adapter, while `paid-vote.service.ts:122` charges Paystack unconditionally and `:102` stamps that label on every vote row — so a `votes:manage` caller could record Paystack money as a `monnify` payout. Now refused at the boundary with a 400 naming the accepted set, before any write happens (14/14 unit tests, mutation-proved 5-red). **What it cannot do is repair existing rows — and §7.9 read the rows and found none needing repair**: production `voting_settings` = 5 rows, all `paystack`; staging = 11 rows, all `paystack`; `vote_transactions` = **0 rows on both**, so no paid vote exists anywhere yet and no label was ever mis-stamped. `scripts/prod-payment-recheck.sh` still prints the one row that is anonymously observable (`paymentProvider=…@votingSettings`, currently `paystack` on both BFF planes, re-confirmed 02:58:11Z). **The class is closed**: §7.7's sweep over every request-body → rail-label path found exactly this one, and `virtual_accounts.provider` is safe because its writer is the adapter, not the caller |
| 23 | The `PaymentProvider` **type** told the truth about neither column | ✅ **landed `de0d6bad6` (#1256) at 03:15:06Z** — 5 files, 47/47 check-runs non-red on the head, 14/14 required contexts, mergeable `clean`, 5/5 blobs byte-identical on new main (§7.13) — **and live on all three planes**: cPanel via mirror merge `a31ccdf63` 03:15:29Z and that repo's deploy success 03:18:29Z, all nine Railway targets reading `de0d6bad6` at 03:54:31Z, and the running Go binary `de0d6bad6` since 03:57:12Z on both hosts (§7.15) | `frontend-web/src/features/voting/types.ts:8` documented both `payment_provider` columns with one union and fitted neither: it listed three rails the settings write must now refuse (D11) and omitted `'wallet'`, which two live writers produce (`app/api/votes/paid/wallet/route.ts:156`, `src/server/voting-bridge/wallet-credit.ts:113`). `src/features/voting/payment-provider.ts` replaces it with `IMPLEMENTABLE_PAYMENT_PROVIDERS = ['paystack']`, a `SettingsPaymentProvider` for the write boundary, a wider `TransactionPaymentProvider` for reads, and `toSettingsPaymentProvider()`; `src/server/voting/free-vote.service.ts` — the settings **reader** behind the served config — now calls `toSettingsPaymentProvider(row.payment_provider)` instead of `paymentProvider: (row.payment_provider as string)`, so a legacy row can no longer make `/api/v1/contests/<id>` advertise a rail that never handles money. Guard: `tests/unit/voting/payment-provider-contract.spec.ts` (+91) pins `IMPLEMENTABLE_PAYMENT_PROVIDERS` to `toEqual(['paystack'])`, normalises each of `monnify`, `flutterwave`, `squad`, `'PAYSTACK'`, `'paystack '` and `wallet` to `paystack`, **and** likewise the non-strings `null`, `undefined`, `42`, `{}`, `[]`, `true`, asserts `types.ts` declares no `export type PaymentProvider =` and holds no `'monnify'`/`'flutterwave'` literal, asserts the D11 route **imports** the shared tuple and must not restate an inline array (that copy is the drift), and asserts the reader no longer blind-casts. **This closes the last Monnify-shaped code remnant**; what remains of the removal is §6.8's owner-run env deletes and the legacy-admitting enums §7.12 buckets |
| 24 | A **request body** could still name the retired rail, so "no writer" was false | ✅ **LANDED and LIVE**: PR #1258 @ `2968bb401` squash-merged as `45a9a181f` 05:09:24Z (14/14 required contexts green, 4/4 files byte-identical on main); production's Go process has reported `45a9a181f` since 05:56:19Z, all 22 train legs non-red, and 64 of the 66 lines of the read-only board are byte-identical across the flip — the only two that move are the `public/build` rows, and they move *to* this commit (§7.20 states the diff) — §7.17 §7.20 | Row 23 audited *literals*, and a value arriving from outside the source tree has none. Four Gin binds (`handler.go:135/170/218/261`) put a caller-supplied `provider` straight into `strutil.Or(req.Provider, s.registry.Default())` (`service.go:558`, `:881`); the request structs carry no `binding:` rule (`service.go:1519/1533/1554/1561`); the DB half-enforces it only as `CHECK (provider IN ('paystack','monnify'))` (`20260819000000_transfer_bank_multiprovider.sql:36-39`) and not at all on `bank_transfer_recipients` (`:61`). The contracts already promised the truth — request-side `enum: [paystack]` at `transfers.openapi.yaml:106/122/177/185` — and Gin does not read them. Harm is not cosmetic: `disbursement/registry.go:90-92` **silently discards** an unknown preferred name, so the payout fires on the live rail while the row claims a dead one, and `reconcileFiredLeg` (`service.go:694`) then refuses to verify or re-fire it ⇒ moved money, wedged accounting. Fix = pure `ProviderIsRoutable(registered, preferred)` (`""` ⇒ default, so untuned clients are untouched) wired before every DB/provider call, new `ErrUnknownProvider` → **400 `unknown_provider`**. Red-first, and the reds are the reachability proof: pre-fix `panic … nil pointer` at `service.go:434` inside `InitiateBankTransfer`, and `404 transfers: invalid account` where the contract says 400 on the beneficiary path. Post-fix green with an anti-blanket-refusal case. **Unproven deliberately:** no live-DB `SELECT` (nothing listening on 5432/54322 here) and no production POST — per this row's own D11 lesson, a `401` from the mounted transfers group proves the route exists, not that a labelled row is creatable, and `POST /api/vas/**` is off-limits |
| 25 | Monnify and maplerad are deleted on `main` and **fully intact on `origin/prod`**, which the manual upload lane used to ship to production and now refuses | ⚠️ **guard ON MAIN — #1259 merged as `101b730ea` at 08:51:22Z, both production doors covered — Railway lookup DONE (§7.19); the `origin/prod` branch content itself is still open (§6.11(c))** (new, D13) — §7.18 §7.19 | `git grep -il monnify` over `backend/` = **15 files on `origin/prod`** vs **2 on `origin/main`**, and §7.18 corrects my first draft's "0 files on `main`": both main hits are inert (#1258's own rejection test plus one comment), while the rule that matters — retired paths and wiring call shapes — reads **4 paths + 3 wiring lines** on `prod` against **0 + 0** on `main`. The prod hits include `finance_routes.go:272-279` (`disbursement.NewLive("monnify", …)`), the mount `POST /api/webhooks/monnify/go` (`:941-950`), five `MONNIFY_*` fields in `config.go:135-140`, a real `MonnifyHandler` in `webhooks.go:79-86`, and the five variables still advertised in `backend/.env.example:237-241`. (The two `restaurant/*.go` grep hits are doc comments listing example providers, **not** routing — §7.18 withdraws my first draft's wording.) `prod` forked at `f41feb2bd` (2026-10-15), is **1,060 behind / 20 ahead**, and has taken nothing since `0ac591e65` (2026-11-21T20:29:34+01:00), four hours after #1122 automated the production backend from main. **Not a live defect:** `release.yml` triggers on `push: [main]` and resolves from `refs/heads/main`; of the 55 workflow files exactly one mentions the branch — `deploy-railway-action.yml:99` maps `production) expected=refs/heads/prod` is gated on `vars.RAILWAY_ACTION_DEPLOY_ENABLED`, which the repo-variables API returns **404** for. The exposure is `ops-railway-upload.yml`: `inputs.sha` is checked for **length only** (in the `Refuse a mismatched confirmation instead of silently skipping` step), checked out verbatim (`Check out the tree that will be uploaded`), and no lineage or content test exists, so a `prod` SHA reaches the production service behind one confirm string. An `--is-ancestor` guard is the wrong fix — the lane's two successful production uploads (`f3407986d`, `1002ec24e`) are pre-purge SHAs it would reject, and so are pre-December main SHAs that simply predate the removals — so §7.18's guard reads the tree instead and is **filed as PR #1259** (production-scoped refusal + `allow_pre_removal_tree` override + a mutation-checked pin in the required hygiene lane). Round 3 of that PR extended the same step to `deploy-railway-action.yml`, the only other writer of a production Railway deploy, whose gate demands `refs/heads/prod`. §6.11(a)'s Railway-side check is no longer an open owner action: §7.19 measured `source=null` on all three production app services and ran this guard against the commit actually serving production (`24a8968d6`) — 0 paths + 0 wiring. What remains owner-side is the branch itself, §6.11(c), not a merge: #1259 landed as `101b730ea` at 08:51:22Z (`mergedBy specng-patrick`, the single account §0 describes — my own tool output contains no merge call in that minute, and my only landing in that hour was #1261 at 08:04:21Z), so the refusal is now on `main` for any hand-upload of a retired-rail tree, while `origin/prod` still carries those trees untouched |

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
contestants). Three are cleared. **Enrolling contestants is the only step left on the web plane,
and it is a product action, not a configuration one** — no flag in this repository can create a
contestant. One caveat that §3's own table cannot show: paid voting has no Go implementation at
all (`grep -rn "votes/paid" backend/internal` → no match; the routes exist only as
`frontend-web/app/api/v2/votes/paid/{initiate,verify}`), so on the Railway BFF the same initiate
would still stop at `payment/paystack.ts:11-14` → `ApiError('Paystack is not configured', 500)`
because that service has no secret key (D7, confirmed by direct read in §7.2). For **app** users,
whose build is pinned to that host by `eas.json:65`, enrolment is therefore *not* the last gate —
§6.3 is co-equal with it.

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
**✅ FIXED in #1222, and live on www since 13:59Z (§7.3) (D1).** The card option is now hidden by the same flag that makes the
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
**✅ FIXED in #1222 (landed `0fa789ca1`) — as an interlock, not as a key.** I did not add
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

**✅ FIXED in #1222 (landed `0fa789ca1`; web plane live since deploy 117, §7.3) — one policy, and it shouts.** `paystackApiBase()` is now the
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
**Update after §7.2: that read has now been done, and consequence (b) is the deployed state on both
Railway production services** — `VTPASS_ENVIRONMENT` is `sandbox` on `backend` and `SANDBOX` on
`frontend-web`, which `vtpass.ts:65-68` treats identically. Only the cPanel value and the product
decision stay open; the consequence (a) reading is unchanged (no `EXPO_PUBLIC_` prefix, so those
mobile-repo names never reach the app).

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
Removed in PR **#1224**, landed `c6cc15ed6` at 13:46:13Z (adapter package, registry entry, webhook, name-enquiry slot, KYC
registration, five config fields, contract enums), with the reasoning written into
`docs/adr/ADR-011-bank-transfers-multiprovider.md`. Two things a code delete cannot do: the
applied migration's `CHECK (provider IN ('paystack','monnify'))` stays (checksum-guarded), and any
row already persisted as `provider='monnify'` now fails closed with "provider not registered"
while still holding funds — that needs a data reconciliation, not a merge.

**The grep census behind that claim, measured 01:26:20Z** (`git grep -ic monnify` over tracked non-docs paths:
**11 files, 19 lines**) — of which 3 lines in 2 files are *this PR's own* D11 comment
(`frontend-web/app/api/admin/voting/settings/route.ts:7,11`) and its refusal test
(`…/settings-contest-sync.spec.ts:124`), so what the removal left behind is **9 files / 16 lines**. Stating both
numbers is the point: the census moved because the fix mentioned the word, which is the same way
`scripts/prod-payment-recheck.sh`'s D8 probe row already counted in it. Itemised: six lines sit in the two transfer
contracts, and they are the two enums #1224 *kept on purpose* (transfer `provider` and beneficiary `provider`, in
each of `contracts/openapi.yaml` and `contracts/transfers.openapi.yaml`) together with the descriptions that
justify keeping them; every other `enum: [paystack, monnify]` in those files was deleted (18 lines changed per
file). Four lines are in the two migrations, which a checksum guard forbids editing: the transfer
`CHECK (provider IN ('paystack','monnify'))` above plus two header comments naming it, and
`20260602100000_universal_voting_engine.sql:39-40`
(`CHECK (payment_provider IN ('paystack','flutterwave','monnify','squad'))`) — the *voting* column can store
three rails no adapter implements, which is why a paid-vote row's provider is worth reading before any
reconciliation. Four are explanatory comments in the admin console (`statusBadge.tsx:25`,
`transfersAdminService.ts:193`, `transfersAdmin.ts:6-7`), and one is this report's own recheck probe
(`scripts/prod-payment-recheck.sh:88`, which asserts the 404).

The last line was the one I read wrong. `frontend-web/src/features/voting/types.ts:8` is not a dead declaration:
the alias types `VotingSettings.paymentProvider` (consumed by seven files) and
`VoteTransaction.paymentProvider`, and `free-vote.service.ts:442` reaches it through a cast —
`row.payment_provider as string as VotingSettings['paymentProvider']` — so a legacy `'monnify'` row is
represented in the live client model, not rejected by it. Which is how the claim I wrote two lines earlier,
"no code path can now *write* `monnify`", turned out to be false: see **D11**.

**D9 — the two production Railway services hold *different* live Paystack public keys.** Read
masked from the deployed variables (§7.2): `backend` and `frontend-web` each carry a
`PAYSTACK_PUBLIC_KEY` of length 48 with the `pk_live_` class, and **the two values are not equal**.
On staging the same two services carry the *same* `pk_test_…` value, so this is not how the pair is
normally configured. If they belong to two different Paystack integrations, the failure mode is
silent and money-shaped: a checkout opened with the other integration's public key cannot be
verified with this one's secret (verification answers "record does not exist"), settlement webhooks
arrive for whichever account owns the transaction, and revenue splits across two dashboards with no
error in any log line. This report cannot decide which case it is. `GET https://api.paystack.co/integration`
and `/balance` with the deployed secret both return **HTTP 403** — and a deliberately bogus
`sk_live_000…` returns the *same* 403 with the same empty body, so the control shows the endpoint
tells us nothing and no key-validity claim may be built on it. Close it in the Paystack dashboard
(Settings → API Keys, per integration) or from a browser session inside the account: confirm both
public keys resolve to one integration, and if they do not, decide which one is canonical and set
the other service to it. Ordering matters: fix this **before** the ₦1,000 authorization charge
(§6.6), because a charge that succeeds against the wrong integration looks like a success here and
only shows up as an unverifiable transaction later.

**D10 — #1247 shipped a live fee rail into production that this report never covered.** Found while
correcting a false claim in §7.5 (that section now carries the measurement trail): the commit shipped
`9cd0db709`, whose added lines mention Paystack 36× and wallet 98×. What the code does:

- `backend/internal/business/charge.go:1-5` describes itself as "the module's single money primitive" — one
  user-wallet debit carved into **two balanced ledger legs**, the CAC pass-through into `provider_clearing`
  and Paymax's share into `paymax_revenue`, posted under separate idempotency keys (`IdemKey`,
  `IdemKey+":platform"`, `charge.go:33-36`), after a tier-cap read
  (`tiers.EnforceWalletDebitLimit`, `:100`) with `wallet.Debit → DebitGated` as the authority (`:107`, `:120`).
- `backend/internal/business/handler.go:403-405` mounts that primitive behind **two** rails:
  `POST /api/finance/business/:id/pay-fee` (wallet) and
  `POST /api/finance/business/:id/pay-fee/paystack` + `…/paystack/verify`
  (`PayFeePaystackInit` / `PayFeePaystackVerify`, `handler.go:148-178`). This is a Paystack rail this report's
  board has never probed; the same config census also found
  `FEATURE_TRANSPORT_PAYSTACK_CHECKOUT_ENABLED=true`, and §7 tests mobility initiate only as a *mounted*
  control, never as a charge. **Both of these two are gated on the profile already being `name_reserved`**
  (`service.go:257` wallet, `service.go:375` card), and `name_reserved` is written in exactly one place —
  `service.go:234`, after `provider.ReserveName` returns successfully at `:221`. So a broken credential keeps a
  merchant from ever *reaching* these two fees: they answer 409 `ErrConflict`, not a debit.
- The rails that do take money before CAC answers are on the widened registry surface, mounted at
  `handler_registry.go:40` and `:47`: `POST /api/finance/business/registry/purchases` and
  `POST /api/finance/business/registry/tasks/:id/submit`. `registry_purchase.go:137` names its own order —
  "price → charge → call → record" — and the code follows it: `s.post(...)` at `:184`, the row marked
  `TaskPaid` at `:193`, and only then `runRail` → `dispatch` → the CAC call at `:217`. When that call fails the
  comment at `:219-222` is explicit — "*Money is captured (decision 3 in the header)*" — the task is marked
  `failed` and the debit stands. The application rail is the same shape: `registry_apply.go:448` posts the fee,
  `:484` calls `v.BNRegister`, and a failure at `:486` runs `markFailed` without returning the money.
- Pricing left the constants. `supabase/migrations/20272500000000_business_registry_prices.sql:44-47` and
  `:81-83` seed `public.business_registry_prices` with ₦20,000 (Business Name) and ₦100,000 (LLC),
  `platform_fee_kobo BETWEEN 0 AND price_kobo`, editable by any role holding `business.registry.pricing`
  (`handler.go:428-432`). The migration header states that "the LLC rail debits our CAC wallet at
  `POST /api/vas/llc/register` for a much larger amount than the BN rail" (`:10-11`) — so one merchant payment
  can trigger a second, larger outbound debit on our own account.

Whether production took that branch is readable without touching money, and I read it. The running container's
boot line (`railway logs --service backend`, 2026-12-03 23:16:19) prints
`[business] routes registered (provider=cac-vas, fallbackFeeKobo=1500000, fallbackPlatformFeeKobo=200000) ·
pay-fee=wallet|paystack(init+verify) · prices=business_registry_prices [build:platform-fee]`.
`provider=cac-vas` is the `httpProvider` (`cac.go:216`), **not** the fail-closed `disabledProvider`. That is
worth saying out loud because `finance_routes.go:2996-2997` reads like the deployed state — "in production
missing creds select the fail-closed disabledProvider (every call → 503)" — and it is the shape of the answer
this report would have written without the log line. Production has a credential, so that branch was not taken.
The rails are mounted, gated only by
`FEATURE_BUSINESS_REGISTRY_ENABLED=true` (measured 23:51:26Z against the 134-key production set, 57 of them
`FEATURE_*`, names and booleans only), and pointed at the real origin `https://vasapp.cac.gov.ng`: no
`CAC_VAS_BASE_URL` is set, so `config.go:1010-1018` takes the production default.

**The deployed credential is a corrupted copy of the one that works.** Measured 23:58:11Z, hashes compared and
never printed (`058563c5388c…` vs `364d706f1d88…`): production's `CAC_VAS_API_KEY` is **61** characters, the
local `backend/.env` `CAC_API_KEY` that `cac_vas_wire_test.go:249-256` measured as *accepted* by that same
gateway is **60**, and **`deployed[0:60] == local` exactly** — the working key plus one appended character. The
extra character is not whitespace (`deployed != deployed.strip()` is **false**), so `cac.go:197`'s
`strings.TrimSpace` will not forgive it. Both values carry the same `$2a$10` header, which is why this is *not* a
format finding: my first read of the bcrypt prefix as the anomaly was wrong, and the local accepted key has the
identical prefix — a credential of that shape is what CAC issues here. The defect is length: a digest verifies
by exact string, so the deployed value cannot be the credential the gateway accepted, and every provider call
should answer `cac.go:161` `ErrUnauthorized` ("wrong key for this host").

**What that produces is not silence, and my first draft of this entry said it wrong.** `wrapProvider`
(`service.go:822-832`) folds anything that is not `ErrUnavailable` into `ErrProvider`, and `handler.go:76-77`
renders `ErrProvider` as **502 `business registry provider error`** — so the free reads, the name check and the
reserve all fail *loudly*, and the two `pay-fee` rails never get far enough to charge. The money-shaped failure
mode this report keeps meeting — paid, not delivered — is real here, but it lives on the two charge-before-call
rails above (`/registry/purchases`, `/registry/tasks/:id/submit`), where the debit is deliberately **not**
conditional on the CAC call. The client there gets a 502 that names neither the cause nor the amount, and the
wallet stays reduced.

**Nobody has hit it yet, in the window I can see.** The same 120-line log window (23:16:19 → 23:44:21) carries
**11** GIN hits under the business paths: **10 × 401**, **1 × 404**, all anonymous — no authenticated request
has reached the rails since the deploy. That is a starting line for the fix, not an all-time census: Railway's
log retention here is short, and §7.4 already records that the shipped app's users reach Go directly.

Why this report cannot close it — and where it can. **Mounting is decodable anonymously**, because this engine
discriminates: measured 23:54:42–23:55:05Z, `POST /api/finance/business/<nil-uuid>/pay-fee/paystack`,
`…/paystack/verify` and `…/pay-fee` each answer **401 `missing bearer token`**, while
`…/pay-fee/paystack/zz-nope` and `POST /api/finance/wallet/topup` answer
**404 `No API route matches …`**. Two 404s in the same shape family are the control that keeps the 401 reading
non-vacuous: 401 means a route *matched* and `finance.Use(middleware.RequireAuthContext…)` refused it before any
handler ran, so no wallet was touched and no checkout was created. One caveat for anyone reusing 401 as an
existence test under this prefix: `GET /api/finance/business/zz-not-a-route` also answers 401, because
`GET /api/finance/business/:id` (`handler.go:411`) swallows it — param routes leak into the reading.
The two charge-before-call rails are mounted too, measured the same way at 00:13:31–00:13:36Z (8 calls: the four
401s, three 404s in this family, plus the `wallet/topup` control from the paragraph above — and every 404 body
quoted rather than assumed): `POST /api/finance/business/registry/purchases`,
`…/registry/tasks`, `…/registry/tasks/<nil-uuid>/submit`, `…/registry/tasks/<nil-uuid>/steps` each answer
**401 `missing bearer token`**, while `POST …/registry/entity` (registered GET-only, `handler_registry.go:31`),
`POST …/registry/purchases/zz-nope` and `POST …/registry/nope` answer **404 `No API route matches …`** — three
404 controls in the family, one of which is a real path at the wrong verb.

What anonymous probing **cannot** reach is the money: the captured amount, the two ledger legs, and what happens
when CAC refuses after capture. But the credential question itself **has a zero-money authenticated test**, and it
should be run first: the validation-plane reads are free by design (`handler_registry.go:30-38`, and
`RegistryLookup` reaches CAC through the same `s.vas()` client), so one
`GET /api/finance/business/registry/entity?rc=<any known RC>` with a member token answers the whole D10 credential
claim — **502 `business registry provider error`** means the deployed key is refused, **200 or a 404 from
`ErrNotFound`** means it works. No task row, no debit, no checkout.
Then close the money from an authenticated session (or a staging account with funded wallet) by walking
`GET /api/finance/business/pricing` →
`POST …/:id/pay-fee/paystack` → `…/paystack/verify` and confirming three things: the captured amount equals the
`business_registry_prices` row for that entity type and **not** the ₦15,000 fallback the boot line still
carries; both ledger legs post and the wallet delta equals the merchant total; and a CAC failure *after*
capture does not keep the money. Until then this rail belongs in the same open bucket as D9 — live,
money-shaped, and unverified.

**One thing the CI gates caught that this report did not.** #1222's first head went red on the
required `frontend-web (regression + money + contract + tsc + lint)` lane and on
`Visitor & Election CI / contract-check`, both for the same reason: `contract-check.mjs` walks
`app/api/v1/estate/**` and asserts **both** directions of the implementation ↔
`contracts/estate.openapi.yaml` mapping, so adding two proxy routes without declaring them is a
red lane, not a review comment. Every suite in that lane was green (344 / 64 / 878 / 100 tests), so
the local `tsc` + vitest runs proved nothing about it. Fixed in `fa644fd8e`, and the reproduction
is two commands: `node scripts/contract-check.mjs` from `frontend-web/`, and
`npx @redocly/cli@1 lint contracts/estate.openapi.yaml --config redocly.yaml` for the six-file set.

**D11 — the admin voting-settings API could persist a payment rail that has no adapter.** Found while
censusing D8's leftovers, and it is the reason the D8 sentence "no code path can now write `monnify`" had to be
retracted. `POST /api/admin/voting/settings` read `request.json()` — unvalidated — and passed
`payment_provider: body.paymentProvider ?? 'paystack'` straight into the upsert, while the column's own CHECK
accepts `paystack|flutterwave|monnify|squad`. So a caller with `votes:manage` could store a rail with no
implementation, and `paid-vote.service.ts:122` then charges **Paystack regardless** (`initializePaystackPayment`
is unconditional) while `:102` copies that label onto every `vote_transactions.payment_provider` row it inserts.
The money is real; the recorded rail is fictional — D8's defect class, rebuilt in the voting table instead of the
transfers one. Two limits keep it short of an incident: nothing in the admin UI submits the field (repo-wide grep
finds no caller outside the route), and `flutterwave`/`squad` are just as unimplemented, so this is an
allowlist-shape bug rather than a Monnify-specific one. `vote_transactions.payment_provider` has **no** CHECK,
which is not an oversight — that is how `'wallet'` is legitimately written
(`app/api/votes/paid/wallet/route.ts:156`, `src/server/voting-bridge/wallet-credit.ts:113`), and the guard below
therefore does not touch wallet votes.

Fixed in this PR: `IMPLEMENTABLE_PAYMENT_PROVIDERS: ['paystack']` resolved by `resolvePaymentProvider()` at the
boundary, *before* `createAdminClient()`, so a 400 cannot half-apply the settings row and the contest mirror.
`voting_type` was checked for the same shape and does not need it — that column has
`CHECK (voting_type IN ('free','paid','hybrid'))` (`:17-18`), so a bad value fails closed in Postgres; it
surfaces as a 500 rather than a 400, which is a legibility follow-up, not a money defect. The same route reads
`currency: body.currency ?? 'NGN'` with **no** CHECK on the column either (`:38`), and that value goes straight
into `initializePaystackPayment` — so an arbitrary string there fails at charge time, in the voter's session,
rather than at the save. Noted, not fixed: no allowlist is defensible without deciding which Paystack currencies
this product supports, and inventing one is a bigger change than guarding a rail with zero implementations. Proven by
`tests/unit/voting/settings-contest-sync.spec.ts` (14/14: seven refusals including `'PAYSTACK'`, `'paystack '`,
`42`, `{}` — each also asserting neither write happened — plus explicit-`paystack` accept and the
omitted/null/blank default), with the mutation proof the tests deserve: changing the predicate's `&&` to `||`
makes exactly the five string cases red and leaves the two non-string cases green (the `typeof` branch still
refuses them), and the file was restored to sha256 `4a00c5df01d514…` before the green run. **Whether any
production row already holds a non-`paystack` value is the same deferred read as D8's** — one owner-run query,
`SELECT payment_provider, count(*) FROM voting_settings GROUP BY 1`; existing rows are unaffected by this guard,
which only refuses new writes. **The class question is closed in §7.7**: a sweep of every request-body → rail-label
path across the BFF, the Go plane and the admin client found no second writer, and this fix landed as `37c3ded07`.
**That closing clause was wrong, added 04:20Z:** the sweep's Go clause was asserted, not grepped — its pattern
was scoped to `**/app/api/**/*.ts`, so it never opened a `.go` file — and the Go plane did have a second writer,
four of them. See **D12** / §7.17, fixed in #1258. What §7.7 *did* prove stands: the BFF and admin-client halves
of the census are sound, `virtual_accounts.provider` really is adapter-owned, and the `voting_type`/`status`/
`currency` siblings are not D11-class. The lesson is the shape of the negative: a grep over one language's file
set licenses no claim about another's, and the sentence that reads "and no Go handler does this" is exactly where
a scope limit gets mistaken for a result.

**How much of that is readable from here, measured 01:22:56Z–01:23:10Z** (response-file mtimes; this machine's
clock is WAT, so the local `02:2x` printed by `stat` is one hour behind these UTC stamps). More than expected,
because the same pass-through
that makes the union useless also makes the column observable: `mapSettingsRow`
(`free-vote.service.ts:442`) assigns the raw `row.payment_provider` into the public payload, and
`app/api/v1/contests/[id]/route.ts:105` serves it under `votingSettings`. So
`GET /api/v1/contests/<id>` answers the *stored* label, not a default. Both BFF planes — `www.spotlightng.com`
and `frontend-web-production-9259` — report **`paymentProvider='paystack'`** for the contest
`d0067d41-6d28-4295-841b-b2ba79b0a21b`, alongside `currency='NGN'`, `paidVotingEnabled=true`. The limit is
coverage, not confidence: the public list endpoint returns exactly **one** contest (216 bytes, a 1-element array
whose keys are the summary fields), and every other contest's settings row is reachable only through
`GET /api/admin/voting/settings`, which needs the bearer this report never carries. One row verified clean; the
SQL above is what closes the rest.

**D12 — the transfers API still read a payout rail from the request body, so D11's class sweep was wrong
about the Go plane.** Recorded 04:20Z, found at 04:04Z while #1257's last lane drained; full measurement in
§7.17. This is the same defect shape as D11 — an unvalidated caller string persisted into a rail-label
column beside real money — rebuilt in `bank_transfers.provider` instead of `voting_settings.payment_provider`,
and it survived D11's "no second writer" census for one reason: that census grepped
`**/app/api/**/*.ts`, which cannot see a Go file, and then *asserted* the Go half negative instead of testing
it. Four `ShouldBindJSON` sites (`handler.go:135/170/218/261`) bind a `provider` field with no `binding:`
rule, `service.go:558`/`:881` copy it through `strutil.Or(req.Provider, s.registry.Default())`, and
`:564` binds it into the `bank_transfers` INSERT — while the table's own
`CHECK (provider IN ('paystack','monnify'))` (`20260819000000_transfer_bank_multiprovider.sql:36-39`) admits
the retired rail and `bank_transfer_recipients` carries **no** constraint at all (`:61`). The harm is D11's
exactly: `disbursement.failoverOrder` skips an unknown preferred name, so the payout fires on Paystack and the
row keeps lying; the loud form is worse, because `reconcileFiredLeg` (`service.go:694`) then refuses to
verify or re-fire a row whose stored rail is unregistered, with the debit already parked in suspense.

Fixed in **#1258** (`2968bb401`, 4 files +259/−1): a pure `ProviderIsRoutable(registered, preferred)`
(`""` ⇒ registry default, so every client that omits the field is untouched) wired at all four entry points
before any pool, PIN-store or provider contact, plus `ErrUnknownProvider` → **400 `unknown_provider`**.
Written test-first; the pre-fix nil-pointer panic at `service.go:434` inside `InitiateBankTransfer` is the
reachability proof. No contract, migration or client change, and the caller census shows no first-party
sender (`beneficiaries.api.ts:91` and the BFF omit the field; `transfersAdminService.ts`'s
`provider: 'paystack'` strings are fixtures), so the only requests this turns red are ones naming a rail the
platform does not run — which is what `contracts/transfers.openapi.yaml:106/122/177/185` already promised.

**Live 05:56:19Z**, measured in §7.20: the production Go process reports `45a9a181f`, the `migrate production database`
leg executed `supabase db push --linked` and answered `Remote database is up to date.` — so "no migration change" is now
a read outcome, not a claim — and every unauthenticated rail on the board answers exactly as it did 10 minutes before
the cutover.

**D13 — Monnify and maplerad are deleted from `main` and intact on the `prod` lineage, and the manual upload lane
used to ship either tree to production.** `101b730ea` (PR #1259, merged 08:51:22Z) puts §7.18's content guard on
`main`, so a hand-upload of a retired-rail tree to production is now refused rather than merely disclosed; the `prod`
ref itself is unchanged, which is why row 25 stays ⚠️. `git grep -il monnify` over `backend/` returns **15 files on `origin/prod`** against
**2 on `origin/main`** — and main's 2 are inert (#1258's rejection test and one comment; §7.18's table classifies all
six plane counts), so the rail-count that matters is the guard's own rule: **0 retired paths / 0 wiring lines on
`origin/main`** versus **4 / 3 on `origin/prod`**. The prod side includes the registry entry `disbursement.NewLive("monnify", …)`
(`internal/app/finance_routes.go:272-279` on `prod`), the mount `POST /api/webhooks/monnify/go` (`:941-950`) and the
five `MONNIFY_*` config fields (`internal/config/config.go:135-140`), a real `MonnifyHandler`
(`internal/webhooks/webhooks.go:79-86`) and the five variables still advertised in
`backend/.env.example:237-241`; the same branch still carries 12 maplerad files. `prod` forked at
`f41feb2bd` (2026-10-15) and is 1,060 commits behind main, so it predates this whole arc. §7.18 classifies all 15 as
5 / 5 / 5 — five execute or configure the rail, five are tests (one of which, `config/env_parity_test.go:28-38`,
asserts a `monnify` default *still requires* its secret key), five are comments — and the two
`internal/restaurant/*.go` hits are among the comments (doc text listing example providers, **not** routing; my first
draft said otherwise and that wording is withdrawn). Production itself ships `main` (`release.yml` triggers on `push: [main]` and resolves the SHA from
`refs/heads/main`; the only workflow that mentions `refs/heads/prod` is `deploy-railway-action.yml:99`, gated on an
absent `vars.RAILWAY_ACTION_DEPLOY_ENABLED`), so this is **not a live production defect**
— it is the door next to it: `.github/workflows/ops-railway-upload.yml` is a `workflow_dispatch` lane that checks
out `inputs.sha` in its `Check out the tree that will be uploaded` step, validates only its *length* (inside `Refuse a
mismatched confirmation instead of silently skipping`), and carries **no lineage or content check
at all**, so a `prod` SHA pasted into that field goes to the production service behind a confirm string. Rollback
is that lane's stated purpose, so the guard cannot be "`--is-ancestor origin/main`": the two most recent successful
production uploads (`f3407986d`, `1002ec24e`) are pre-purge SHAs that are *not* ancestors of `main` (04:44Z). The
guard has to read the tree. Full census, the failing-guard proof and the guard itself (PR #1259, merged as
`101b730ea` at 08:51:22Z) are in §7.18; the remaining decision — retire the branch, or both — is §6.11 and needs a live deploy, so it is owner-side.

## 5. What remains unprovable from here

1. **Whether the live key is *valid*, and what class the cPanel host holds.** Narrowed by §7.2: the
   mode question is closed for the Railway plane — Go is `sk_live_***`, the BFF has none. What is
   still unprovable is that a `sk_live_***` is enabled, unpaused and belongs to the same integration
   as the public keys (D9): Paystack's own `/integration` and `/balance` answered 403 for the
   deployed key *and* for a deliberately bogus one, so they gave no signal at all. The cPanel env is
   readable only over SSH (§6.1). Remaining closes: the dashboard, or one real charge (§6.6).
2. **End-to-end credit.** No successful `verifyAndCreditPaidVote` has been observed today. At
   08:35Z the reason was structural (`totalVotes: 0`, zero packages, nothing to buy); at 12:25Z the
   packages exist and the reason is `contestantCount: 0`. For a **web** visitor that is one business
   action from a completed charge; for an **app** user it is two — enrolment (§6.2) plus the BFF
   secret (§6.3), because paid voting is implemented only in the BFF and `eas.json:65` pins the app
   to the host with no secret.
3. **Ledger integrity under real load**, refund rails (`PAYSTACK_REFUND…`,
   `ADMIN_REVERSAL_PAYSTACK_REFUND`), and the reconcile/recover cron actually draining.
4. **The other `rail` axis — checked, and it is *not* D11/D12, but it is unvalidated.** §7.7 leaves
   this lead, so here is the census. `orchestration.Rail` is a settlement-*method* vocabulary
   (`domain.go:9-13`: `bank_transfer|mobile_money|iban|wallet|stablecoin`), so `monnify` is not
   expressible in it, and provider choice there stays code-owned: `applyDefaultProvider`
   (`service.go:104-123`) can only pick from `s.providers` and only if `p.Supports(corridor, rail)`.
   What is true is that the request field `QuoteRequest.DestinationRail` (`domain.go:217`) is read at
   `service.go:163-166` with a default fallback and **no check against those five constants**, so an
   arbitrary string is quoted with and stored on the row; the same-free-text path does not exist for
   beneficiaries, which already allowlist it (`handler_secondary.go:46` `beneficiaryRails`, enforced
   at `:62`) — that map is the pattern to copy, and it costs one line per handler. `stays` was
   checked on the same predicate and is a third, unrelated axis: `gateway.SourceRail` is
   `BEDBANK|DIRECT` supplier sourcing (`models.go:11-20`), a body-supplied `rail`
   (`reservation/handler.go:114`) resolves through `Router.Resolve`, and a miss returns
   `ErrNoAdapter` (`gateway.go:115-118`) rather than money. No defect claim, no fix branch: an
   unvalidated-but-unused enum is a legibility gap, and it belongs to whoever owns `orchestration`.

## 6. Owner actions, in order

Everything here is either a credential I cannot read from a probe, a business row, or a deploy.
**The sentence that used to follow this one is superseded, and stale prose in a report that measures
itself on being current is its own defect:** as of 03:48Z the code and flag-file halves of D1/D4/D5/D7/D8
are on `main` **and** shipped — #1222 (`0fa789ca1`), #1252 (`919e1346b`), #1254 (`566b1ce0f`) and #1256
(`de0d6bad6`) are each ancestors of `origin/main` (`merge-base --is-ancestor`, run per sha), and the
per-destination proof is rows 12, 15, 16, 22 and 23 plus §7.3 (cPanel deploy 117), §7.4 (`0b84626b4`)
and §7.7/§7.10 (`919e1346b`). D4's interlock is `mobile-app/reactnative/scripts/check-paystack-key.mjs`,
blob `bebdcfc23`, read off `origin/main` with `git ls-tree` rather than from a local checkout — the
checkout in `main/` sits on a main that predates `de0d6bad6`. What this list still genuinely needs an
owner for: §6.1's SSH half, the rows in §6.2, the `MONNIFY_*` deletes in §6.8 — **seven** names in that loop since
§7.19's 05:38Z re-measure (the four `MONNIFY_*` plus `MAPLERAD_PUBLIC_KEY`, `MAPLERAD_SECRET_KEY`, and
production-backend's `MAPLERAD_PROD`), so an owner working from the four-key sentence below would leave three live
credentials behind — the CAC credential in §6.9, the two dashboard questions in §6.4 and §6.7, and §6.11(c)'s `origin/prod`
branch hygiene. The item this cell used to name there, the merge of #1259 (filed in §7.18, re-scoped in §7.19), is no
longer open: it landed as `101b730ea` at 08:51:22Z, so row 25's `prod`-lineage half of D13 is guarded in code and only
the ref move is owner-side.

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
   **Done — results in §7.2.** D7's prediction held (`NOT SET` on `frontend-web`, `sk_live` on
   `backend`), and the same read surfaced D9 and the sandbox `VTPASS_ENVIRONMENT`. The command is
   kept here because it is the only way to re-check after a rotation.

2. **Enrol contestants for Open Mic (`d0067d41-6d28-4295-841b-b2ba79b0a21b`).** This is the last
   blocker on the web plane: the config gate passes, three priced packages are
   active, and the initiate now dies at *Contestant not found*. No flag or migration can do this —
   it is the admin "add applicant/contestant" action, or approving the Open Mic applications.
   App users are gated by step 3 as well, because paid voting has no Go implementation (§3).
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

7. **Decide which Paystack integration is canonical (D9) — before step 6, not after.** Both
   production services hold a 48-character `pk_live_***` value and they are not the same value. In
   the Paystack dashboard (each integration → Settings → API keys) compare both against the
   `sk_live_***` that `backend` uses. If the two public keys belong to one integration, nothing to
   do; if not, set the odd service to the canonical pair and redeploy that service. A charge
   authorized against the wrong integration looks like a success in this report's probes and only
   shows up later as a transaction nobody can verify.

8. **Delete the retired-rail variables once #1224 lands — seven keys, not four, on the same four of the six
   Railway targets §7.8 read.** `MONNIFY_API_KEY` (`MK_TEST_***`), `MONNIFY_SECCRET_KEY` (misspelt, and there is no
   correctly spelled sibling), `MONNIFY_BASE_URL` (`https://sandbox.monnify.com`) and
   `MONNIFY_WALLET_ACCOUNT_NUMBER` are set on production **and** staging, on both services — a test-class payout
   credential parked in production (the value shown is the sandbox host, which is what makes it a credential-class
   leftover rather than a config choice). Re-measured by name only at 05:38Z (§7.19) the same dump also carries, on those same four instances,
   `MAPLERAD_PUBLIC_KEY`, `MAPLERAD_SECRET_KEY` and, on production backend only, `MAPLERAD_PROD`: maplerad was
   retired by `ADR-PR884-remove-maplerad.md` and has 0 files under `backend/` on `main`, so its credentials are
   the same class of leftovers. `development` has **none** of the seven and `frontend-admin` has none on either plane, so the (environment,
   service) scope stays exactly the four pairs §7.8 measured — what grows is the key list per pair. #1224 removes the reader, not the value:

   ```bash
   for k in MONNIFY_API_KEY MONNIFY_SECCRET_KEY MONNIFY_BASE_URL MONNIFY_WALLET_ACCOUNT_NUMBER \
                MAPLERAD_PUBLIC_KEY MAPLERAD_SECRET_KEY MAPLERAD_PROD; do
     railway variable delete "$k" \
       --project e7dca861-3667-4d9a-8090-6d2f4d179ec2 \
       --environment production --service backend
   done
   ```

   Repeat the loop for `--service frontend-web`, and for `--environment staging` on both services, minus the
   three `MAPLERAD_*` keys on the frontend pairs — measured: maplerad sits on `backend` only, and `MAPLERAD_PROD`
   on production's backend only, so staging/backend takes six keys and each frontend pair takes the four Monnify
   ones. A delete of an absent name is an error line, not a rollback, so trimming the list keeps the output legible.
   The verb takes **one positional key per invocation** (`railway variable delete <KEY>`; there is
   no `--key` flag, verified against 5.71.0's `--help`), so the loop is the shape, not a convenience.
   Delete the same names from the cPanel env too. Verify with the masked reader from step 1 that all seven
   report `NOT SET`, and expect the `keys=` denominator to stay non-zero while you do it (§7.19: that reader
   returns an object of `NAME: value`, so a projector aimed at `.[].name` prints nothing and looks identical to a
   completed deletion). Scope, re-measured by name at 02:34:07Z (§7.8): **four targets, not six** —
   `development` carries zero `MONNIFY_*` on either service, so adding it to the loop only generates
   four no-op errors. And delete `MONNIFY_SECCRET_KEY` **as spelt**; a loop written from the intended
   `MONNIFY_SECRET_KEY` would succeed three times, miss the real key, and then its own verification
   would print `NOT SET` for the name it asked about.
   Separately, the rows any past Monnify payout wrote still carry `provider='monnify'` and now fail
   closed (§4 D8) — that is a data reconciliation with the funds position in hand, not a merge.
   **D11 adds one read to the same sitting — and that read is now done (§7.9).** The allowlist merged in this PR
   refuses *new* writes only, so whether the voting table was ever mislabelled was open. Measured 02:48–02:53Z on both
   remote planes, read-only: production `voting_settings` is **5 rows, all `paystack`**; staging is **11 rows, all
   `paystack`**; `vote_transactions` is **0 rows on both**. Nothing is mislabelled, so no label repair is owed — D11 was
   a hole nobody had fallen through. The aggregate stays here as the after-the-fact check on §6.2: once paid votes exist,
   re-run it, and any non-`paystack` value means votes carry a rail that never took the money. The fix is then the same
   shape as the transfers reconciliation above — update the label, do not move funds.

   **Proving D11 shipped needs a credential, and one safe differential.** The guard sits *after*
   `assertAdminPermission(request, 'votes:manage')` (`route.ts:187`), so an anonymous `POST` reads **401 on both
   the old and the new build** — this is the row-21 lesson again: a handler registered inside an authorised group
   is unprovable unauthenticated, and none of §7's 31 board assertions can confirm D11 is live. The differential
   that *is* safe uses an impossible contest id, because `voting_settings.contest_id` is
   `uuid NOT NULL REFERENCES public.contests(id) ON DELETE CASCADE`
   (`20260602100000_universal_voting_engine.sql:15`) — so the unfixed code reaches PostgREST and loses the insert,
   and **neither build writes a row**:

   ```bash
   curl -s -o /tmp/d11.json -w '%{http_code}\n' -X POST \
     https://frontend-web-production-9259.up.railway.app/api/admin/voting/settings \
     -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
     -d '{"contestId":"00000000-0000-0000-0000-000000000000","paymentProvider":"monnify"}'
   cat /tmp/d11.json
   ```

   Expect **`400`** with `paymentProvider must be one of: paystack` (the guard ran, no client was created).
   **`500 Failed to save voting settings`** means the fix is not deployed — the request reached the upsert and the
   FK refused it. Do **not** swap in a real contest id to "see it work": on the unfixed build that is the defect
   itself, and it would persist `payment_provider='monnify'` on a live contest.
   **Run it twice — but the two hosts are not in the same state.** `frontend-web` has two production destinations, so
   the same body against `https://www.spotlightng.com/api/admin/voting/settings` must answer the same way; that host is
   released by a different path entirely (§7.7's two-hop mirror sync) and one host being green says nothing about the
   other. **The cPanel host is already on the guard** — mirror `9b0f00bb3`, whose
   `frontend-web/app/api/admin/voting/settings/route.ts` blob `3eeaf55415…` is main's byte-for-byte, deployed by run
   `47247645545`, which printed `https://www.spotlightng.com is serving this build.` at 02:00:27Z — so a **`500` there
   is a real finding** and that half is runnable now. **Railway production is not**: at 02:11:19Z production
   `frontend-web` still runs `9cd0db709`, so a **`500` there means "not deployed yet", not "guard broken"**. Read the
   deployed commit first (`railway deployment list -p e7dca861-3667-4d9a-8090-6d2f4d179ec2 -e production
   -s frontend-web --json --limit 3` → `meta.cliMessage`/`meta.commitHash`) and expect `919e1346b` (#1252, whose
   content carries the guard) rather than the landing sha `37c3ded07`, because #1252 superseded that train.

9. **Walk the CAC registry rails from an authenticated session (D10).** This is owner-side work for the same
   reason row 17 is: anonymously the rails are provably *mounted* (401 against 404 controls, 23:55:02Z and
   00:13:31–00:13:36Z) and the auth middleware stops there. But the walk has a **free first step**, and it comes
   before anything that can move money: `GET /api/finance/business/registry/entity?rc=<known RC>` reaches CAC
   through the same `s.vas()` client that every paid rail uses (`registry_lookup.go:98` → `:52-53`), and it posts
   nothing. **502 `business registry provider error`** settles the credential question outright; **200**, or a 404
   folded from `cac.ErrNotFound` by `registry_lookup.go:38-39`, clears it.
   Then, in this order — `GET /api/finance/business/pricing` (read the live price list; compare it to the
   `business_registry_prices` seed and to the ₦15,000 `fallbackFeeKobo` the boot line still carries), then the two
   rails that **debit before they call CAC**: `POST /api/finance/business/registry/purchases` and
   `POST /api/finance/business/registry/tasks/:id/submit`. Their own comments state the order and the consequence
   (`registry_purchase.go:137`, `:219-222`; `registry_apply.go:448` then `:484`), so the pass/fail question on
   those is not "did the debit happen" but whether a refused call leaves the merchant with a re-runnable task row
   (`failed` + `last_error`) and a path to a refund. The `pay-fee` pair is the **safe** one and comes last: both
   halves require `name_reserved` (`service.go:257`, `:375`), which only a successful CAC reserve writes
   (`service.go:234`), so a dead key answers 409 there rather than taking money. Once the reserve works, walk
   `POST /api/finance/business/:id/pay-fee/paystack` for a draft, pay the smallest live amount,
   `POST …/pay-fee/paystack/verify`, and read back the wallet balance plus the two ledger legs
   (`provider_clearing`, `paymax_revenue`). Do **not** substitute a probe of the
   `/api/vas/**` rails: those debit the CAC wallet. The credential is the first thing to fix and it is a one-key
   job: production's `CAC_VAS_API_KEY` is the 60-character key the wire test measured as gateway-accepted
   **with one character appended** — `deployed[0:60] == local`, 61 vs 60, hashes `058563c5388c…` vs
   `364d706f1d88…`, and no surrounding whitespace for `cac.go:197`'s `TrimSpace` to remove. Re-set it from the
   same source the accepted key came from, piping the value on stdin so it never lands in a shell history line,
   then read it back through §6 step 1's masked projector and expect **len=60**:

   ```bash
   # --skip-deploys keeps a credential fix from restarting the service that is taking payments;
   # the value arrives on stdin, never on the command line.
   printf '%s' "$CAC_KEY" | railway variable set CAC_VAS_API_KEY --stdin --skip-deploys \
     --project e7dca861-3667-4d9a-8090-6d2f4d179ec2 --environment production --service backend
   ```

   Both `--stdin` and `--skip-deploys` are real 5.71.0 flags (`railway variable --help`, whose own example is
   `echo "secret" | railway variable set API_KEY --stdin --skip-deploys --json`), and the key is positional. If
   the intent was a rotated credential rather than a paste artifact, confirm with CAC/Oasis which value
   production should hold — a shared 60-character prefix makes an independently issued key implausible.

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

10. **Three ship-path decisions §7.14 surfaced. (a) has since been fired; (b) and (c) are not mine to fire.**

    (a) **Done — landed `24a8968d6` at 04:13:50Z** (§7.16). One value, `_reusable-frontend-web.yml:36`
    `'20'` → `'22'`. Nothing production-facing changed, exactly as predicted: the only effect is that a
    red frontend-web suite prints its failure reason instead of `TypeError: Map.groupBy is not a
    function`, because vitest 5.1's `formatErrorAttempts` calls that method unconditionally and Node 20
    does not have it. The exit code — and therefore the gate — behaves identically; only the diagnosis
    was missing. §7.16 adds the one thing the prediction did not have: the two *different* Node pins
    that frontend-web CI carries, and which of them this moved.

    (b) **Whether the mirror should carry more than `frontend-web/`.** `paymax2022/spotlight-latest`
    holds **314 of main's 768** `supabase/migrations` files (its tree API answers `truncated=false`), and
    its gates were red on both merges checked — `02d90e74e` and `9b0f00bb3` — while
    `Deploy to Namecheap cPanel (SSH)` kept succeeding (03:18:29Z for `a31ccdf63`, 02:00:32Z for
    `9b0f00bb3`). §7.14 resolves each red lane to its own cause, and only one of the three is the sync
    scope: `Money invariants` is the missing `supabase/` file; `Migrations apply cleanly (real Postgres)`
    is that repo's own `integration-verify.yml:24` still declaring `image: postgres:16`, which cannot
    satisfy `CREATE EXTENSION postgis`; and the Redocly lane is its copy of
    `_reusable-openapi-validate.yml:23,37` still linting all 46 contract files instead of the six this
    repo whitelisted. Either carry `supabase/` plus those two workflow files across, or write into
    `docs/devops/deployment-matrix.md` that the mirror's CI lanes are non-authoritative — right now a
    reader can watch three red lanes and a green deploy on the same commit and cannot tell which one to
    trust.

    (c) **Do not relax `account-plane.spec.ts` to tolerate a missing migration.** Its third read is a
    root-level SQL file on purpose: the guard exists to fail loudly when the wallet-plane migration and
    the code disagree. Making it skip when the file is absent would turn a money-plane contract into a
    no-op on precisely the plane where nobody runs it.
11. **Close the `prod` lineage (D13, §7.18) — three options, and the cheap one is not the safe one.** Nothing in CI
    deploys `origin/prod` *today*: of the 55 workflow files on `main`, one names the branch
    (`deploy-railway-action.yml:99` → `production) expected=refs/heads/prod`) and its job gate needs
    `vars.RAILWAY_ACTION_DEPLOY_ENABLED == 'true'` (`:82-85`), a variable the repo does not have
    (`GET /actions/variables/…` → 404) — while that file itself documents the one-command re-arm at `:39`. The branch
    has taken **no commits since
    2026-11-21T20:29:34+01:00** (`0ac591e65`), four hours after #1122 automated the production backend from `main`
    (`b9c21b534`, 16:17:16+01:00 the same day) — so it reads as vestigial, and the 20 commits it does carry are all
    hand-ports of main fixes. But it still ships Monnify and maplerad, and `ops-railway-upload.yml` will upload any
    40-hex SHA to production without looking at what is in the tree.

    (a) **Confirm the Railway side before treating "the gate variable is absent" as "nothing uses it"** — a service
    can be configured to auto-deploy a branch outside GitHub Actions, and `deploy-railway-action.yml` is one
    `gh variable set` away from deploying `prod` again. **Done 05:22–05:36Z, and this sub-item is closed; §7.19 has the
    measurements.** The concern was legitimate, the claimed inability was not: I had written "this session's `railway`
    access reads variables, not service config, so I cannot" without trying the command that does —
    `railway service list --json` reports each instance's `source`, and on this project's production environment it is
    **`null` for backend, frontend-web and frontend-admin**, so no branch, `prod` included, triggers a production
    deploy inside Railway. `remarkable-determination` in the same account shows `source.repo` populated for its LiveKit
    services, which is the control that makes those nulls mean what they say. The commit actually serving production is
    `24a8968d6` (main lineage; the guard reads it 0 paths + 0 wiring). Nothing in §6.11 waits on a Railway lookup:
    (b) is on `main` as of 08:51:22Z, and (c) is the only GitHub-side call left — still gated on your word.
    (b) **Add the content guard** — **done as PR #1259, merged as `101b730ea` at 08:51:22Z** (`scripts/ci/retired-rail-guard.sh`
    + its mutation-checked pin wired into the required hygiene lane + the workflow step), so nothing of this sub-item is
    left except what a CI guard structurally cannot do: change the `prod` ref, which is (c). It is
    *not* behaviour-neutral, which my first draft of this item claimed: measured before writing the step,
    `f3407986d` carries 1 retired path + 2 wiring lines, `b9c21b534` 4 + 3, `origin/prod` 4 + 3, `origin/main`
    0 + 0 — so a bare refusal would have blocked every pre-December main SHA as well as every `prod` SHA, and the
    lane exists for rollbacks. That is why the shipped guard refuses **only for production** and takes an explicit
    `allow_pre_removal_tree` input that ships such a tree loudly instead. Nor can the guard be an ancestry check:
    `merge-base --is-ancestor` rejects the lane's own two successful production uploads, because the 2026-11-30
    rewrite orphaned every pre-purge SHA.
    (c) **Retire or re-point the branch** only after (a). `git push --force-with-lease origin origin/main:prod`
    makes the lineage match what production runs, and it is reversible from the reflog; deleting it is not, and it
    would also erase the only record of which fixes were hotfixed by hand. `allow_force_pushes` is currently
    `false` on both branches, so either way it needs the owner's toggle — which is why this is §6 and not a PR.

    What I deliberately did **not** do: merge #1259 — and I did not. The code was filed and tested offline (27 pin checks
    green, both workflows parsed, the lane's own command simulated against three trees), but I cannot exercise
    `railway up` from here, and this is the emergency deploy door — so the merge was yours, and §7.18 records exactly
    which inputs each rollback case needs. It merged without me at 08:51:22Z as `101b730ea`, under the single account
    §0 describes, so metadata cannot say whose hand it was; what it fired, train `47301188693`, is readable from its own
    job table, so this paragraph deliberately does not forecast it.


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

### 7.2 §6.1's masked variable read, executed here — four things it settles and two it opens

`railway` 5.71.0, authenticated as the account owner, project `spotlight-platform`
(`e7dca861-3667-4d9a-8090-6d2f4d179ec2`), services `backend 70de07d8…`, `frontend-web dda6372c…`,
`frontend-admin c4f1086e…` — the same three ids the release matrix pins (`Spotlight-Latest` is a
Redis-only project and was ruled out first). `variable list --json` was piped straight into a
projector that prints only key name, length and prefix class; nothing raw was echoed, written to a
file, or redirected. The projector itself was exercised on synthetic payloads first, and the
failure branch prints a byte count rather than the body.

| environment | service | `PAYSTACK_SECRET_KEY` | `PAYSTACK_PUBLIC_KEY` | restaurant flag | estate flag | `VTPASS_ENVIRONMENT` |
|---|---|---|---|---|---|---|
| production | backend | `sk_live_***` len 48 | `pk_live_***` len 48 | `true` | `true` | `sandbox` |
| production | frontend-web | **NOT SET** | `pk_live_***` len 48 — **a different value** | `true` | `true` | `SANDBOX` |
| staging | backend | `sk_test_***` len 48 | `pk_test_***` len 48 | `true` | NOT SET | (not probed) |
| staging | frontend-web | `sk_test_***` len 48 | `pk_test_***` len 48 — **same value as its backend** | NOT SET | NOT SET | (not probed) |
| development | backend, frontend-web | NOT SET | NOT SET | NOT SET | NOT SET | (not probed) |

**Settled 1 — D7 is now a direct read, not an inference.** The production Railway BFF has no
`PAYSTACK_SECRET_KEY` variable at all, while it does carry a live-class public key. The 500 on
`/api/webhooks/paystack` was a correct symptom of that absence, so §6.3 is not a hardening step:
it is the gate.

**Settled 2 — the card rails this PR ships are genuinely chargeable, and estate needs no flag
write on the Go plane.** Both new routes are pure proxies (`proxyToGoBackend` at
`…/paystack/initiate/route.ts:16` for restaurant and `:29` for estate), and the deployed Go service
already has `sk_live_***` plus `FEATURE_RESTAURANT_PAYSTACK_CHECKOUT_ENABLED=true` and
`FEATURE_ESTATE_DUES_PAYSTACK_CHECKOUT_ENABLED=true`. The BFF's missing secret therefore does not
block these two rails — it blocks only the rails implemented *inside* the BFF (§4 D7's list).

**Settled 3 — D6 closes for the Railway plane: production utility billing is pointed at the VTPASS
sandbox.** `VTPASS_ENVIRONMENT` is exactly 7 characters on both production services — `sandbox` on
backend, `SANDBOX` on frontend-web — and `src/server/utility/adapters/vtpass.ts:65-68` reads it
case-insensitively, so both mean sandbox. What §4 D6 could only warn about is now the deployed
configuration: on that plane an airtime/data/electricity purchase that reached VTPASS would receive
a sandbox fulfilment. Whether money was ever taken for one is a separate question — the Railway BFF
cannot even initialize the charge without its secret (§4 D7), so the reachable combinations are
"500 before charging" on Railway and "sandbox fulfilment against a live charge" on any host that
does have a secret. The cPanel host's value is still unreadable from here, so §6.1's SSH half and
the ledger question in §5 stay open.

**Settled 4 — staging's deployed flags are not in parity with the repo, and no CI gate can see it.**
`FEATURE_ESTATE_DUES_PAYSTACK_CHECKOUT_ENABLED` is unset on *both* staging services and restaurant
is unset on staging `frontend-web`, while the repo's flag file declares both. `check-prod-flag-parity.sh`
compares committed files against each other, never against Railway, so it is green over this gap by
design. A staging run of the estate rail would answer 503 for a reason no gate reports.

**Opened 1 — D9 (§4): the two production services carry different live public keys**, while the two
staging services share one. The automated tie-break is unavailable: `GET /integration` and
`GET /balance` with the deployed secret both answer HTTP 403, and a deliberately bogus
`sk_live_000…` answers the identical 403 with an identical empty body — a control that proves the
endpoint carries no signal, so no key-validity or account-identity claim may be built on it.

**Opened 2 — a test-class Monnify credential was deployed to production.** `MONNIFY_API_KEY` is
`MK_TEST_***` (len 18) with `MONNIFY_BASE_URL=https://sandbox.monnify.com` on both production
services, next to the misspelt `MONNIFY_SECCRET_KEY`. #1224 deletes the code that reads them; the
variables themselves are an owner delete (§6.8).

### 7.3 Landed, synced, deployed, re-probed — the acceptance test §6.5 predicted (13:59–14:52Z)

> **Read this section as the 13:59–16:09Z window it is, not as the current state.** Two of its
> conclusions were overtaken within the hour by the same release train: the staging pooler refusal
> that stopped `46897339485` was transient, and `46919011753` completed at 16:22:25Z shipping all
> three environments, which turned the Railway 404s at the end of this section into 401s. §7.4
> carries the re-measured table, the ancestry proof, and what that leaves open.

**Both PRs are on `main`.**

| PR | squash | merged (UTC) | what it carried |
|---|---|---|---|
| #1224 | `c6cc15ed6` | 13:46:13 | D8 — Monnify deleted: adapter, registry entry, webhook, name-enquiry slot, KYC registration, config fields, contract enums (except two transfer-side enums that keep the name for legacy rows, as §2 row 15 now records) |
| #1222 | `0fa789ca1` | 13:58:37 | D1 (server-side flag guard on the card button), D4 (publishable-key interlock), D5 (`paystackApiBase()` as the only origin), the two estate BFF proxies, and `FEATURE_RESTAURANT_PAYSTACK_CHECKOUT_ENABLED` + `FEATURE_ESTATE_DUES_PAYSTACK_CHECKOUT_ENABLED` promoted to `true` |

**The web-plane chain fired on both commits.** This is the leg that matters for D1 and for the
estate proxies, because www is not built by Railway:

| hop | repo workflow | run | head | created (UTC) | outcome |
|---|---|---|---|---|---|
| sync | `sync-frontend-web.yml` | 89 | `c6cc15ed6` | 13:46:17 | success |
| sync | `sync-frontend-web.yml` | 90 | `0fa789ca1` | 13:58:41 | success |
| deploy | `deploy-cpanel.yml` (mirror, ungated) | 116 | `fa23214de` | 13:46:43 | success |
| deploy | `deploy-cpanel.yml` (mirror, ungated) | 117 | `e203f9736` | 13:59:11 | success |

Run 117's own log carries the two lines that settle the release: `flags: on=38 off=9 declared=47`
— the parity gate counting the promoted file, so the file that built is the file §6.5 predicted —
and `https://www.spotlightng.com is serving this build.`

**The three flips §6.5 predicted, measured 14:10:34Z and 14:10:56Z** (anonymous, body `{}`, nil
UUIDs, so nothing was chargeable):

| request | before (§4, §7.1) | now |
|---|---|---|
| `POST /api/v1/restaurant/<nil>/orders/paystack/initiate` | 503 `Paystack checkout is not available for food orders.` | **401** `Unauthorized` |
| `POST /api/v1/estate/<nil>/dues/invoices/<nil>/pay/paystack/initiate` | 404 `No API route matches` | **401** |
| `GET /api/v1/estate/<nil>/dues/paystack/<ref>/status` | 404 `No API route matches` | **401** |
| `POST` the same status path | — | 405 — the route defines GET only, as designed |
| `POST /api/webhooks/paystack` | 401 `invalid signature` | unchanged: the cPanel host still has its secret, which is exactly why D7's finding is Railway-specific |

401 is the pass condition, not a soft result: on both planes it is reached only after the module
flag and the checkout flag guards return, so the rail is mounted *and* open, and the absent bearer
token is the last gate (§7's differential — 503 means the guard refused, 404 means the route does
not exist, 401 means it does and it is on).

**The second hop of the food-order flow is open too**, which is what makes an initiate useful:
`GET /api/v1/restaurant/orders/<ref>/status` → **401** `Unauthorized`. That path is served by the
`app/api/v1/restaurant/orders/[...path]/route.ts` catch-all, whose only guard is
`featureFlags.restaurant()` (:13, :27) — the module flag, already on — so a customer returning from
Paystack's `authorization_url` can be confirmed rather than stranded. `RestaurantPaystackStatusClient`
polls exactly that helper (`src/lib/restaurant/index.ts:245-248`).

*One probe path I got wrong, recorded so a 404 here is not read as a regression:* the first
re-probe used `…/dues/invoices/<uuid>/paystack/initiate` (the landed route has a `pay/` segment)
and `…/dues/paystack/REF/<uuid>/status` (the UUID belongs in the first segment, the reference in
the second). Both answered 404 for the URL, not for the feature.

**D1's UI half is proven to the server, not to the pixel.** `GET /restaurant/checkout` → 200
(32,000 bytes) and its RSC payload contains `cardEnabled":true`, so the server-component read
(`app/restaurant/checkout/page.tsx` → `featureFlags.restaurantPaystackCheckout()`, honest per
request because the page declares `dynamic = 'force-dynamic'`) is open on the live host. The button
*label* is not in that HTML, and the control shows why rather than hiding it: `Pay From Wallet` is
absent too. `RestaurantCheckoutClient.tsx:130` returns the empty-cart screen when
`!cart || cart.lines.length === 0`, and the cart is read from `localStorage` inside a `useEffect`,
so an anonymous server fetch cannot reach the `{cardEnabled && …}` block at :215. Naming the gap
instead of closing it: **no test asserts that render.** `provider-004-visibility-order.spec.ts:143`
does drive a user to `/restaurant/checkout`, but it waits for `POST /api/v1/restaurant/…/orders`
(:147) — the wallet rail — so it never looks at the card button, and grep for `Pay With Card` or
`cardEnabled` under `frontend-web/tests/` returns zero files.

Making it a gate is not as cheap as it first sounds, and the reason is measurable: `frontend-web`
has **no DOM test harness** — `package.json` carries neither `jsdom` nor any `@testing-library`
package, `vitest.config.ts:17` sets `environment: 'node'`, and every per-file override in
`tests/unit/` says `@vitest-environment node`. So the two routes are:

1. **Add `jsdom` + `@testing-library/react` to frontend-web** and write two `render()` cases
   (`cardEnabled` true / false). Honest cost: three devDeps into a package with its own `npm audit`
   gate, in a week where the mobile `overrides` chain produced #1223, #1227 and #1228.
2. **Extend the Playwright lane**, which needs no new dependency: seed the cart before navigation
   (`context.addInitScript` with `spotlight.food.cart.v1`, read by `loadLocalCart()` at
   `src/lib/restaurant/index.ts:51-56`) and assert the button in both flag states. There is no
   `addInitScript` or `localStorage.setItem` precedent in `tests/e2e/` yet, so it establishes the
   pattern rather than reusing one.

Until either lands, the button's appearance for a logged-in user with a cart rests on reading the
JSX at `RestaurantCheckoutClient.tsx:215`, which is why the row above says *proven to the server,
not to the pixel*.

**CI board on `0fa789ca1`, 14:12Z census: 32 success / 16 skipped / 3 in progress / 1 failure.**
The in-progress set is `verify` (integration-verify), `backend (go build + vet) / verify`, and the
train's own `release gate`. The single red is `trivy (filesystem — deps + IaC misconfig)`, and it
is not this change — it tracks the mobile `tar` override, in both directions:

| main commit | UTC | mobile `tar` state | trivy |
|---|---|---|---|
| `f3b5b4142` | 11:58 | vulnerable node-tar | failure |
| `370d018e9` (#1223 forces tar@8) | 13:16 | overridden | **success** |
| `c6cc15ed6` (#1224) | 13:46 | overridden | **success** |
| `3c8a88b26` (#1227 reverts #1223) | 13:53 | vulnerable again | failure |
| `0fa789ca1` (#1222) | 13:58 | vulnerable again | failure |

It also cannot hold a deploy: `trivy` appears in neither `.github/required-checks.txt` nor
`scripts/ci/release-gates.py`, and `security.yml:164-171` writes `format: sarif` with
`severity: HIGH,CRITICAL` and `ignore-unfixed: true`, so the findings go to the artifact and the
log stays quiet. The revert that un-red'd `expo prebuild` is the reason the advisory set is back:
the same lane was green only while the override was in place, and the override is what broke the
native build. This is already an **accepted baseline, written down where the next reader will find
it** — open PR #1228's own note records that `main` is back on `tar 7.5.24` and that
`trivy (filesystem)` "carries its 16 HIGH node-tar alerts as an accepted, non-required baseline",
and names the structural fix as Expo SDK 55, where `@expo/cli >= 55.0.37` stops depending on `tar`
at all. #1228 itself scopes the *xmldom* override and adds `scripts/ci/check-npm-override-contracts.py`
so the next flat `overrides` entry fails a required lane instead of a phone build.

**The train went red at 14:51:46Z, and the reason is a connection limit, not this code.** Train
`46897339485` (main tip `0fa789ca1`) settled `completed/failure`. Its canonical record is the
`release outcome (per environment)` job, which printed `REPORT: verdict proceed` and then the
annotation:

```
0fa789ca1 verdict=proceed development=shipped staging=not-shipped production=not-attempted
```

So the gate approved a production release, development took it, and staging never finished. Leg by
leg (job `143550526295`, 14:47:08Z → 14:47:47Z):

| leg | outcome |
|---|---|
| `release gate (CI green for this commit)` | success |
| `deploy Development` ×3 (frontend-web, frontend-admin, backend) | success |
| `smoke Development` ×3 | success |
| **`migrate staging database / supabase db push (staging)`** | **failure — step `Apply migrations (db push)`** |
| `deploy Staging`, `migrate production database`, `deploy Production`, `smoke Staging`, `smoke Production` | skipped |

The failing step's whole output is two identical connection refusals 1.6 s apart — first from
`supabase migration list --linked || true`, which tolerates it, then from
`supabase db push --linked`, which does not. (`***` is GitHub's own masking of the project ref.)
The step table is worth reading with that in mind: `Link project` = success, and
`Show pending migrations (informational)` = **success while printing the same refusal**, because
`|| true` swallows it — so that step proves nothing about what was queued. It is the next step,
`Apply migrations (db push)`, that carries the real answer.

```
Connecting to remote database...
failed to connect to postgres: failed to connect to
`host=aws-1-eu-west-1.pooler.supabase.com user=postgres.*** database=postgres`:
server error (FATAL: (EMAXCONNSESSION) max clients reached in session mode -
max clients are limited to pool_size: 15 (SQLSTATE XX000))
##[error]Process completed with exit code 1.
```

This is a new failure mode for the staging leg, distinct from the two already recorded here — the
silent `set -e` death of #1164 and the Railway F2 upload fault — and like them it is **infra**, not
schema: the CLI resolves `--linked` through the staging project's session-mode Supavisor pool, and
all fifteen session slots were already held at 14:47Z. Nothing in either squash could have caused it —
`git show --name-only` gives `c6cc15ed6` = 43 files (16 of them `backend/**/*.go`), `0fa789ca1` =
28 files (0 under `backend/`), and **0 paths under any `migrations/` directory in either**, so no
schema change was even queued. The run never reached the point of asking.

**What is and is not in the production backend, from the train census.** The last train that shipped
all three environments is run `46876428970` on `f3b5b4142` (11:58Z):
`verdict=proceed development=shipped staging=shipped production=shipped`. Every main push after it
reads `verdict=superseded … not-attempted ×3` — `791c29370`, `04d6ce02c`, `370d018e9`, `c6cc15ed6`,
`3c8a88b26`, the same starvation recorded for 2026-12-01 — and the sixth (`0fa789ca1`) got as far as
development before the pooler refused. So as of this section's window (13:59–14:52Z) production's Go
service was running the `f3b5b4142` tree, and two things followed in opposite directions:

- **Ask 3 is not yet live where money moves.** `git merge-base --is-ancestor c6cc15ed6 f3b5b4142`
  fails, so Monnify's removal — 16 backend files, including `provider/monnify/monnify.go`,
  `disbursement/registry.go` and the webhook — is on the development backend only. The production
  binary still registered it, which kept §7.2's `MK_TEST_***` credential a live code path.
  **This is the bullet the deploy overtook.** Train `46919011753` shipped production at 16:22:25Z, and
  the live binary has reported a post-removal tree at every read since: `0b84626b4` at 02:13:22Z
  (`started_at 00:42:06Z`, `uptime_seconds 5476` — the two add up to the same minute), and
  **`3609c35a1` at the newest read of that window** — 16:53:14Z, `started_at 16:25:30Z`, `uptime_seconds 1637` — after
  `5d00e9e2c` at 16:01:37Z (`started_at 12:16:00Z`, `uptime_seconds 13538`), with the Go host, the
  Railway BFF and the cPanel proxy reporting one commit at each read. `c6cc15ed6` is an ancestor
  of each (`0b84626b4` via `a3f958631`, `5d00e9e2c` and `3609c35a1` direct; `merge-base --is-ancestor`
  rc 0 for all three), and the same census — `git ls-tree -r --name-only <ref> -- backend | grep -ci monnify`
  — is **0** at `0b84626b4`, at `5d00e9e2c`, at `3609c35a1` (shipped to production by its own train at
  16:25:30Z) and at main's `3a4625f21`, where it is **2** at `f3b5b4142`; and
  `POST /api/webhooks/monnify/go` on the production Go host answers **404 `No API route matches`** while
  `/api/webhooks/paystack/go` answers **401** in the same sweep, so the 404 is a removed route and not a
  dead app. **Ask 3 is live where money moves.** What changes is §6.8's urgency, not its existence: all
  four `MONNIFY_*` names are still SET on all four Railway targets, but no deployed code reads them any
  more, so the owner delete is credential hygiene rather than closing a live payout path — and inert is
  not revoked.
- **Ask 2 needed no Railway leg, and its Go half was already in production.** The estate Paystack
  rail landed in `5f0917b1c` (2026-09-23), which *is* an ancestor of `f3b5b4142`, and §7.2 read
  `sk_live_***` plus `FEATURE_ESTATE_DUES_PAYSTACK_CHECKOUT_ENABLED=true` on the deployed production
  backend. With cPanel deploy 117 having put the two BFF proxies on `www.spotlightng.com`, the chain
  `POST /api/v1/estate/<estateId>/dues/invoices/<invoiceId>/pay/paystack/initiate` → `proxyToGoBackend`
  → Go → Paystack is open at both ends. What was missing was a client that calls it: the web plane has
  no dues page (the scope finding below) and the mobile dues screen reached the invoice through a wallet
  top-up. **That second half is now closed in code** — PR #1234 made the mobile card rail charge the
  purchase directly through `onCard` (`squash a03ef02be`, 01:10:26Z), and `a03ef02be` is an ancestor of
  the `3609c35a1` tree production ran at that read, of `5d00e9e2c` before it, and of main's `92a967e32`
  (`merge-base --is-ancestor` rc 0 for all three; §7.5 adds the current tip `9cd0db709`, which contains it
  too). What is *not* closed: the web plane still has no dues UI,
  and no released build carries the fix, because the EAS lane has never run (§7.4) — so a handset on the
  store build still takes the top-up path. That last clause is now measured on the Expo side too, not just
  from CI logs: `docs/devops/mobile-eas-release.md` as of `92a967e32` records `update_groups = 0` on all
  three existing channels, twelve builds between 2026-09-08 and 2026-11-03 **all Android with zero iOS**,
  and two errored attempts and no finished build on the `production` profile.

Because the connection limit is transient, the retry is automatic: the peer merge of #1228 at
15:47:59Z moved `main` to `a3f958631` and fired train `46919011753`, which re-runs the whole chain
including `migrate staging`. The manual equivalent — `gh run rerun 46897339485 --job 143550526295` —
is a production-deploying action and stays owner-fired.

**Still open, untouched by the deploy:** row 17 (a ₦ charge credited end to end), D2's
`contestantCount: 0` (data, not config), D3, §6.3, §6.4, §6.7 before §6.3, and §6.8 as re-scoped just
above. **The production backend leg is no longer on this list** — `46919011753` shipped it and the
02:13Z build identity is the proof. D2's blocker re-measured 02:13:16Z: `GET /api/v1/contests/<id>`
answers **200 with 1,871 bytes on both** `www.spotlightng.com` and the Railway BFF, and both payloads
read `votingEnabled: true, freeVotingEnabled: false, contestantCount: 0, totalVotes: 0, isLive: true`.

**One scope finding that changes what row 13 can mean.** A census of `frontend-web/app/` (excluding
`app/api/`) finds **no estate dues page at all** — dues exist on the web plane only as API routes, so
"no UI caller" on the web side is a client that does not exist yet, not a button left unwired. The
dues payment UI is in the mobile app, and it is **not** wallet-only the way it first reads:
`mobile-app/reactnative/app/dues/index.tsx:25-30` routes through `checkout.start({ …, charge: () =>
pay.mutateAsync(inv.id) })`, where `checkout = usePurchasePayment()` (:21) and
`<PaymentSheet controller={checkout} />` (:71) renders the uniform two-rail sheet.

What that sheet's card rail actually does is the interesting part, and it is deliberate.
`usePurchasePayment.ts:257-262` records that the built-in card rail **credits the wallet first and
then runs the module's ordinary wallet charge** — because the previous version opened a client-side
charge *and* debited the wallet, so the customer paid twice, and if the wallet was short the debit
failed after the card had already been captured. The current order, :265-303, is:
`cardTopupBlockedReason` → `startCardTopup` → `extractAccessCode` (fails closed if the server's
transaction cannot be resumed) → `gateway.open` → `waitForTopup(reference)` (a client success
callback is not proof of payment) → `finalize(req, 'card')`. Net wallet change is zero and the money
moves on one ledger.

So the honest status of ask 2 for estate dues is: **the rail is live and chargeable, and the mobile
path works, but it reaches the invoice through a top-up rather than as a direct dues charge.** The
hook explicitly supports the direct form — the `onCard` field (`:64-76`) replaces the built-in rail
with a server-initiated redirect, under the precondition its own comment states: *"Only wire onCard
to a flow that is ACTUALLY wallet-free end to end (verified server-side, e.g.
restaurant.PlaceOrderPaystackFunded)"*. The two proxies #1222 landed are exactly the missing client
half for that: `onCard: () => initiateEstateDuesPaystack(invoice)` against
`/api/v1/estate/[id]/dues/invoices/[invoiceId]/pay/paystack/initiate`, plus the status route to
confirm. That is a mobile change plus an EAS release — and mobile has no CI release lane
(`vars.EAS_ENABLED` unset), so it is owner-gated by construction, not something a merge can ship.
Food orders, by contrast, had the opposite defect: a button with no rail (D1), which is now guarded.

**But the host the released app actually calls does not have those proxies yet — measured, not
inferred.** `mobile-app/reactnative/eas.json:65` bakes
`EXPO_PUBLIC_API_BASE_URL = https://frontend-web-production-9259.up.railway.app` into production
builds (`:33` is the staging host), so a released build talks to the **Railway** BFF, not
`www.spotlightng.com`. An unauthenticated differential at 16:09Z separates the two planes cleanly:

| route | Railway production BFF | `www.spotlightng.com` (cPanel) |
|---|---|---|
| `POST /api/v1/estate/<id>/dues/invoices/<id>/pay/paystack/initiate` | **404 — route absent** | 401 — mounted, flag open |
| `GET /api/v1/estate/<id>/dues/paystack/<ref>/status` | **404 — route absent** | 401 |
| `GET /api/v1/estate/dues` (control) | 401 | 401 |
| `POST /api/v1/restaurant/<id>/orders/paystack/initiate` | 401 | 401 |

The control row is what makes the 404s mean something: the same client, same host, same path style
answers 401 where the route exists, so 404 is "this build has no such route", not "the app is down".
Restaurant is 401 on both because its proxy predates `f3b5b4142` (the tree production last shipped);
the estate pair is 404 on Railway because `0fa789ca1` never got a `deploy Production (frontend-web)`
leg — cPanel deploy 117 fed only `www`.

That fixes the order of operations for the estate direct-charge work, and it argues against writing
the mobile call first. `frontend-web/src/server/estate/dues.ts:23-27` already returns `estateId` on
every invoice row (`mapInvoice` reads `estate_id`), so the client would not need a new
resident-scoped proxy — the only open design question is answered. But until a train ships
`deploy Production (frontend-web)` and the two routes answer 401 on the Railway host, an `onCard`
wiring in `app/dues/index.tsx` would ship a guaranteed 404 to every released device. Sequence:
train ships the BFF → re-probe the Railway host → wire `onCard` → owner-run EAS release.

Three of those four have since happened; the fourth is owner-reserved. §7.4 is the re-measurement.

### 7.4 Re-measured on the shipped build (18:03Z → 00:49Z): all three planes open, Monnify gone from the production binary, credentials still parked

**The chain §7.3 stopped short of completed.** Train `46919011753` (`a3f958631`, the #1228 merge)
settled 22/22 jobs success and wrote the canonical record at 16:22:25Z:

```
a3f958631 verdict=proceed development=shipped staging=shipped production=shipped
```

It is the first `production=shipped` since `46876428970` on `f3b5b4142` at 11:58Z, and it confirms the
diagnosis above: the staging `EMAXCONNSESSION` pooler refusal that stopped `46897339485` was transient.
Its `release gate` job polled 15:48:25Z → 16:10:26Z — it waited 22 minutes for the push's own `ci.yml`
run to go green, which is the behaviour the gate is supposed to have.

**Production moved a second time, manually, and that is the tree live now.** Read 00:46:07Z, identical
from `$GO`, `$W` and the Railway BFF:

```
{"commit":"0b84626b43e11c421b67514c8ff6afc6f3c6d981","source":"ldflags","started_at":"2026-12-03T00:42:06Z"}
```

That endpoint is served by the Go service — both front hosts proxy `/api/v1/public/build` — so it pins
the **backend** tree, not the Next builds; the two front planes are pinned by their own route behaviour
below. The carrier is run `47004283234`, a `workflow_dispatch` of `release.yml` on `main`, created
00:33:43Z and now `completed/success`, with `migrate staging`, `migrate production database`,
`deploy Production (backend)` and **`deploy Production (frontend-web)`** all success. That last leg is
the one §7.3 needed and did not have.

**Row 13's six probes, anonymous, nil UUIDs, measured 00:46:07Z** (`bash scripts/prod-payment-recheck.sh`,
which now carries the status half too. One caveat for whoever re-runs it: its public-contest read does a
bare `json.load`, so one dropped response body aborts the tail of the sweep with a `JSONDecodeError`
instead of reporting a production change. It fired on the sweep run shortly before 02:13Z; the same URL
answered 200 with 1,871 bytes at 02:13:16Z, so it is a harness gap and not a defect. Guarding it is a
code change, and it stays out of this docs-only commit deliberately: the gate's `noop_docs_only` verdict
depends on the landing commit touching nothing outside `docs/**`):

| request | Go origin | `www.spotlightng.com` | Railway BFF (`eas.json:65`) |
|---|---|---|---|
| `POST …/estate/<nil>/dues/invoices/<nil>/pay/paystack/initiate` | **401** `missing bearer token` | **401** `Unauthorized` | **401** `Unauthorized` |
| `GET …/estate/<nil>/dues/paystack/duespay-probe0001/status` | **401** `missing bearer token` | **401** | **401** |
| `POST …/restaurant/<nil>/orders/paystack/initiate` | **401** | 401 (§7.3, 14:10Z) | **401** |

Two details make this table mean something rather than being three identical cells. The body differs by
layer — Go's own auth middleware answers `missing bearer token`, the Next proxies answer `Unauthorized` —
so the BFF rows are the proxy resolving, not the request falling through to Go. And the reference in the
status path is shaped `duespay-probe0001` deliberately: `ReferencePrefix = "duespay-"`, and the route
answers **400 about the reference** before it ever reaches auth, so a well-formed-but-fake reference is
what turns this into an auth read rather than a shape read. 401 on both halves of the rail, on all three
hosts, is the pass condition: mounted, flag open, token absent.

**Ask 3 is now closed in production, twice over.** Behavioural:
`POST $GO/api/webhooks/monnify/go` → **404** `No API route matches` while
`POST $GO/api/webhooks/paystack/go` → **401** in the same run, so the 404 is "route removed", not "app
down". Structural: `git merge-base --is-ancestor` returns 0 for both hops of
`c6cc15ed6 ⊆ a3f958631 ⊆ 0b84626b4`, so the #1224 deletion — adapter, registry entry, webhook,
name-enquiry slot, KYC registration, config fields, contract enums — is in the binary answering those
requests. §7.3's "codebase-level only so far" is superseded.

**But the credential that §6.8 asked to be deleted is still there.** Masked re-read at ~00:49Z (class and
length only, value never printed), four Railway targets:

| target | `MONNIFY_API_KEY` | `MONNIFY_SECCRET_KEY` | `MONNIFY_BASE_URL` | `MONNIFY_WALLET_ACCOUNT_NUMBER` | `PAYSTACK_SECRET_KEY` |
|---|---|---|---|---|---|
| backend / production | `MK_TEST` len 18 | set, len 32 | `https://` len 27 | set, len 10 | **`sk_live` len 48** |
| frontend-web / production | `MK_TEST` len 18 | set, len 32 | `https://` len 27 | set, len 10 | **NOT SET** |
| backend / staging | `MK_TEST` len 18 | set, len 32 | `https://` len 27 | set, len 10 | `sk_test` len 48 |
| frontend-web / staging | `MK_TEST` len 18 | set, len 32 | `https://` len 27 | set, len 10 | `sk_test` len 48 |

So #1224 removed every reader and left the payout credential deployed in production, exactly as §6.8
predicted, and the §6.8 loop has **not** been run — it is a production credential delete and stays
owner-fired. Nothing in this report should be read as that being done.

**D7 is still open, and the read above says why.** `POST https://frontend-web-production-9259.up.railway.app/api/webhooks/paystack`
with a bogus signature answers **500** `{"error":"signature verification unavailable"}` at 00:46:07Z,
while `www.spotlightng.com` answers **401** `invalid signature` for the same request (both legs re-probed
01:34:22Z, byte-identical answers, so nothing drifted while this section was being written). The production
environment of the Railway BFF holds a `pk_live_***` and **no secret key at all**, so the fix is one
variable plus a redeploy of that service — the `sk_test` copy on that service's *staging* environment is
not what the shipped app talks to, and `eas.json:65` bakes the production host into every released build.

**Two trains halted on the same invented absence, and they are not the same story.** Train
`46935202459` (main push `0b84626b4`) is the unambiguous one — that tree really was verified green:
its
`release gate` job (`143654866768`) ran 17:58:30Z → 18:03:58Z and printed the same waiting line ten times:

```
+0s — no .github/workflows/ci.yml run for this SHA yet
…
+284s — no .github/workflows/ci.yml run for this SHA yet
### Release gate: **failed**
- reason: no .github/workflows/ci.yml run for a push that changes deployable paths:
  `backend/internal/app/referral_routes.go`, … +4 more.
```

Meanwhile the run it claims does not exist — `46935202392` — was **created and started at 17:58:25Z**,
five seconds before the gate's first poll, and completed **success** at 18:24:56Z. Twenty-one minutes
later than the verdict that said nothing verified this tree. The mechanism is in
`scripts/ci/release-gates.py`: `fetch_runs()` asks one index-backed query
(`GET repos/{o}/{r}/actions/runs?head_sha={sha}`), `latest_run()` filters it to
`path == .github/workflows/ci.yml` **and** `event == "push"`, and `--absence-budget-minutes` (default 5,
:621 — `release.yml` overrides only `--budget-minutes 75`) converts "that query has not answered" into
"settled, therefore absent, therefore failed". It is not queue lag: `run_started_at == created_at` on all
three of these runs, and an in-flight `ci.yml` push run is visible through the same filter right now
(`47004693531`, `aa702656a`). It is the endpoint. The sibling train `46933435466` (`d99186454`) printed
the same ten lines and reached the same verdict, and on its own board that verdict held: its `ci.yml` run
genuinely finished `failure` at 17:53:18Z, with `openapi (validate all contracts) / validate` red — a name
that IS in `.github/required-checks.txt`'s `@main` set, so predicate #1 would have refused this commit even
with a working absence read — and `integration-verify` (`46933435356`) `cancelled` at 17:58:41Z. But that
board was lying in a second, unrelated way. `d99186454` is #1231's squash and moves three files: one
workflow and two markdown, no contract. Every `yaml.safe_load` in the lane's parse step printed `OK`, and
the `Process completed with exit code 1` belongs to
`npx --yes @redocly/cli@1 lint`, whose install could not fetch
`@babel/helper-validator-identifier@7.29.17` — `npm error 404 … is not in this registry`, repeated from
17:29:29Z to 17:29:57Z. Nothing in this repo pins that tarball, and it answers **HTTP 200** today, so the
registry blinked and a contract gate reported a broken contract. PR #1235 (squash `f3f293cec`, 01:23:23Z)
took exactly that apart: the CLI is now pinned to `@redocly/cli@1.34.24`, installed once with retries
before the six-file loop, and an unavailable tool exits 2 behind an `::error::` that names it as a
registry fault instead of exiting 1 six times with lint-shaped output. So a train can be right for the
wrong reason: the gate said "nothing verified this tree" while CI said "the spec is bad", and neither
statement was about `d99186454`'s content. **Do not read CI's state out of a gate reason** — and do not read
a red required lane as a verdict about your diff without opening its log. The recovery that worked is
`gh workflow run release.yml --repo paymax2022/spotlight-latest1 --ref main` (`--ref` takes a branch or
tag name, not a SHA), which is run `47004283234` above.

**The hardening that sentence left open landed while it was being written: PR #1237, squash `0811ec83a`,
01:58:49Z.** `harvest_run_ids()` reads the run ids that workflow check-runs already print in their own
`html_url` (`…/actions/runs/<run id>/job/<job id>`) — the same rows predicate #1 fetches at +0 s, so the
repair costs nothing to source — and `find_missing_runs()` then asks `GET /repos/<repo>/actions/runs/{id}`,
a primary-key read that never touches the index-backed `actions/runs?head_sha=` query that went blind for
`0b84626b4`. It runs only while `latest_run(runs, CI_WORKFLOW)` is None, so a release whose list answers
normally makes zero extra requests, and it decides nothing by itself: the recovered rows go through
`latest_run`'s existing `path ==` and `event == "push"` filters, a row whose `head_sha` is not this commit is
dropped, and an unreadable one is logged and dropped rather than granting a verdict. What it prints is
`recovered run(s) the head_sha query did not list: #<id> <path> <status>/<conclusion>`. The gate suite was
re-run here at 02:02:18Z against main's tip blobs and reports
`ok — release-gates verdict logic pinned (14 required checks, 38 tree-reuse cases, 19 corroboration cases)`.
Two of those nineteen are the ones worth reading: with no id fetcher available a blind list **still halts**
the release, so this is an added proof rather than a loosened one, and a harvested `pull_request` `ci.yml`
run cannot stand in for the push. Per-id caching keeps the cost bounded and does not freeze a moving fact —
ids of runs the gate does not read are asked once, while `ci.yml` and `integration-verify` are re-read every
poll, which is the `find_reusable` bug that cost train `46674958984` ten minutes, pinned this time. Landing
proved by blob rather than message: `scripts/ci/release-gates.py` `710c9918d8…` and
`scripts/ci/test-release-gates.py` `4688a52236…` are identical between head `f8db9e4b4` and `0811ec83a`
(parent `56efe2eac`), two files, +315/−6.

**A train can complete `success` and ship nothing, and #1234's did.** Train `47009332990` (the push of
`a03ef02be`) finished `completed/success` at 01:24:46Z — and its canonical record, the
`release outcome (per environment)` annotation of job `143929214545`, reads:

```
a03ef02be verdict=superseded development=not-attempted staging=not-attempted production=not-attempted
```

Nothing deployed, because main moved twice while it ran: `ba96adce7` (#1226) landed 01:23:14Z and
`f3f293cec` (#1235) 01:23:23Z, so the tip-drift rule retired this train rather than releasing a tree that
was no longer main's tip. Read again at 01:34:22Z, production still reports
`{"commit":"0b84626b4…","started_at":"2026-12-03T00:42:06Z","uptime_seconds":3137}` on both `$GO` and
`www.spotlightng.com`.

**Five merges landed in twenty-one minutes and four trains shipped nothing; only the last ships.**
`a03ef02be` (#1234) 01:10:26Z, `ba96adce7` (#1226) 01:23:14Z, `f3f293cec` (#1235) 01:23:23Z,
`6f3377ac5` (#1230) 01:30:59Z, `56efe2eac` (#1233) 01:31:10Z. Later pushes took these workflows'
ref-scoped concurrency group from earlier ones, so `47011123485` (`ba96adce7`) and `47012204913`
(`6f3377ac5`) ended `completed/cancelled` at 01:23:28Z and 01:31:15Z, while the two trains that reached
their own report said `superseded` — train `47011144793` (`f3f293cec`), `completed/success` at 01:31:58Z,
gate job `143929635744`:

```
### Release gate: **superseded**
- reason: the .github/workflows/ci.yml run was cancelled; main is now at 56efe2eac
```

whose outcome job `143932810732` then printed
`f3f293cec verdict=superseded development=not-attempted staging=not-attempted production=not-attempted` —
the same shape as `47009332990` above, and the second proof on this one night that a green run and a
deployed release are different claims. Train `47011123485` (`ba96adce7`) and `47012204913` (`6f3377ac5`)
were cancelled outright, at 01:23:28Z and 01:31:15Z. **And the cascade did not stop there:** PR #1237's
merge at 01:58:49Z moved the tip to `0811ec83a`, which cancelled `47012230710`'s push
`integration-verify` (`47012230674`, `completed/cancelled` at 01:59:09Z) after **all fourteen** of
`56efe2eac`'s required contexts had reached `completed/success` — predicate #2 was the only gate still open,
27m55s into a run that takes 30–47 min. That is the fifth train of the night to ship nothing, and it is the
cost of merging anything while a train is mid-gate. The carrier is now train **`47015980832`**
(`0811ec83a`), and the only way to know what it shipped is that same
`release outcome (per environment)` annotation — never the run-level `success`.

**It shipped.** `47015980832` closed `completed/success` at 02:57:33Z with 22 jobs, every one
`completed/success`, and its `release outcome (per environment)` job `143971764435` printed:

```
0811ec83a verdict=proceed development=shipped staging=shipped production=shipped
```

Of the six trains named in this section, that is the only `proceed`. The legs behind the line are
`migrate production database / supabase db push (production)` 02:52:53→02:53:25Z,
`deploy Production (frontend-admin)` 02:53:31→02:54:23Z, `deploy Production (frontend-web)`
02:53:30→02:54:47Z, `deploy Production (backend)` 02:53:31→02:56:58Z, then three
`smoke Production (…, true)` legs green — so the gate hardening of #1237 is itself in production, and so
is the mobile `onCard` fix from #1234. Three merges have landed since, and they show both sides of the
mechanism: `592bc98e3` (#1236, train `47069318419`) printed
`592bc98e3 verdict=superseded development=not-attempted staging=not-attempted production=not-attempted`
at 08:57:17Z because #1239 landed 12 minutes into its gate, while `30c77b8bf` (#1239, `47071117594`) and
`5d00e9e2c` (#1241, `47099241975`) each closed `verdict=proceed … production=shipped` at 09:38:44Z and
12:17:00Z. A fourth, `3609c35a1` (#1242), merged at 16:00:52Z and its train `47145501722` was still
mid-gate when this paragraph was written at 16:02Z — which is exactly why this docs branch was not merged
into that window. **The fourth train closed the same way.** `47145501722` reached `completed/success` at
16:26:33Z, and its `release outcome (per environment)` job `144410412143` printed
`3609c35a1 verdict=proceed development=shipped staging=shipped production=shipped`, with
`migrate production database / supabase db push (production)`, `deploy Production (backend)`,
`deploy Production (frontend-web)`, `deploy Production (frontend-admin)` and three
`smoke Production (…, true)` legs all `completed/success`. Production has answered `3609c35a1` on the Go
host, the Railway BFF and www alike since `started_at 2026-12-03T16:25:30Z`.

**The merge waited, and the wait was one notch more conservative than the mechanism requires.** The guard
was three fresh reads inside one command — main's tip unchanged, fourteen required contexts green on the
head, zero non-completed push runs — and the third held: the *train* had closed at 16:26:33Z, but
`3609c35a1`'s companion push `integration-verify` (`47145501836`) was still in flight. It closed
`completed/success` at 16:50:20Z, 49 minutes after it started, and #1240 merged 26 seconds later as
`3a4625f21` (parent `3609c35a1`, one file, blob `9a9dc1ad57…` identical to the PR head). It is the repo's
first pure-docs push in four months — a file-list scan of all **37** `main` commits since 2026-12-01 finds
exactly two whose paths were all `.md` or under `docs/`: this one and `92a967e32` nine minutes later — so it
answers a question this section previously could only argue: a docs-only push to main
starts `Release (main → development, staging, production)`, `security`, `CI (Zero-Billing Optimized)` and a
*skipped* `Deploy to Namecheap cPanel (SSH)`, but **no `CI — CLAUDE.md gates` (ci.yml) and no
`integration-verify` run** — neither name appears in `3a4625f21`'s run list, and `92a967e32`'s list is the
same four. The push two commits earlier is the control on the other side: `1ef351f31` (#1243, four files,
all CI config and one python test) started **both** `CI — CLAUDE.md gates` and `integration-verify`. The
asymmetry is deliberate, and its history is in the file: `3c94b85ca` (2026-08-05 00:27) added a
`paths-ignore:` of `'**.md'` and `'docs/**'` to **both** of ci.yml's triggers, and `3995350db`
(2026-08-14 15:53)
removed only the `pull_request` one, leaving the comment "`pull_request` deliberately has NO paths-ignore"
because a path-skipped *required* check reports as perpetually
"Expected — waiting for status" rather than as passed — so docs PRs still run all nine ci.yml contexts (#1240
reported 14/14 on its head) and only docs **pushes** are filtered to conserve Actions minutes.
integration-verify keeps its PR-side filter, from `41d77172f` (2026-08-05 00:32), because `verify` is not in
`.github/required-checks.txt`; its own header says to drop that filter the day it becomes required.
Two consequences, both measured rather than inferred. First, `6f3377ac5` (#1230) was never docs-only — it carried
`.github/workflows/deploy-cpanel.yml` and `scripts/prod-payment-recheck.sh` beside the markdown, which is
why it started a verify run and got it cancelled; a genuinely docs-only merge cannot enter that
ref-scoped group and therefore cannot cancel the run inside it, so what the wait bought here was an intact
predicate-#2 record for `3609c35a1`, not a prevented cancellation. Second, "docs-only" is not free on
Actions minutes, and it is not immune either: `ci-optimized.yml` has no paths filter, so it runs its lanes
for a markdown change, and `3a4625f21`'s `security` run (`47155450409`) ended `completed/cancelled` because
#1243 (`1ef351f31`) reached `main` at 16:56:29Z and `security.yml` sets `cancel-in-progress: true` on group
`security-${{ github.workflow }}-${{ github.ref }}`. `CI (Zero-Billing Optimized)` still closed
`completed/success`, and so did the train — for a reason worth separating from the `verdict=superseded`
rows above. `release.yml` does declare a concurrency block, and §7.21 corrects the sentence I first wrote
here: **`release.yml:61-63` is `concurrency: {group: release-main, cancel-in-progress: false}`**, under a
comment that says the choice out loud ("`NOT cancel-in-progress`. ci.yml's group is `ci-<workflow>-<ref>` with
cancel-in-progress: true, which can kill a deploy mid-upload; a release that the next push can cancel leaves a
service half-updated. Runs queue instead."). So GitHub never cancels a running train because the group is
**non-cancelling**, not because it is absent — and since the group name is a literal rather than a
ref-scoped expression, two pushes to `main` *queue* one behind the other instead of racing.
`superseded` is a verdict `release-gates.py` computes when it sees a later `main` commit; it is not a
cancellation, and the two mechanisms are independent.

**The docs train printed the predicted verdict.** Run `47155451052` closed `completed/success` with 10 jobs
— not 22, because a `noop_docs_only` gate skips every matrix leg and a skipped leg never expands — and its
`release outcome (per environment)` job `144432235231` (started 16:56:50Z, completed 16:57:03Z) carries the
notice
`3a4625f21 verdict=noop_docs_only development=not-attempted staging=not-attempted production=not-attempted`.
That is the `all_docs()` arm of `scripts/ci/release-gates.py` running against a
real push, not the offline replay of it quoted earlier in this section. And nothing shipped: at 16:57:46Z,
after that close, the Go host, www and the Railway BFF all still answer `commit 3609c35a1…` with the *same*
`started_at 2026-12-03T16:25:30Z` and `uptime_seconds` grown from 1637 to 1936. The process was never
restarted, so "merging a docs-only PR deploys nothing" is now a measurement rather than a reading of the
gate source. It repeated on the next landing: #1244 pushed `92a967e32` (`docs/devops/mobile-eas-release.md`,
one markdown file) at 16:59:19Z, its train `47157122257` closed with 10 jobs and outcome job
`144439719015` printed
`92a967e32 verdict=noop_docs_only development=not-attempted staging=not-attempted production=not-attempted`,
and that push is also what cancelled `1ef351f31`'s `security` run — the same `cancel-in-progress` group, this
time with the code push as the victim.

**The post-deploy recheck is a one-line diff.** `bash scripts/prod-payment-recheck.sh` run 16:01:37→16:02:10Z,
against the same script blob as the 01:43:46Z sweep (`diff -q` clean), 47 lines each, and `diff -u` yields
**one hunk**: build identity `0b84626b4` → `5d00e9e2c`. The sweep was run a third time at 16:53:14Z, after
`3609c35a1` shipped — rc 0, 47 lines, empty stderr, and again **exactly one hunk** against the 16:01Z file:
`5d00e9e2c` → `3609c35a1`. Two production releases and a production migration apart, nothing else in the
47-line board moved, which is the acceptance evidence for asks 1–3 rather than an argument from commit
messages. Every other verdict held across both diffs — `monnify/go` **404** against `paystack/go` **401**,
restaurant and
estate initiate **401** on Go, www and the Railway BFF, paid/initiate 404 `Vote package not found or
inactive` for a nil package and 404 `Contestant not found` for a real active one (three live packages:
10/50/100 votes at 1000/5000/10000), `contestantCount: 0` unchanged, and **D7 still open** — the Railway
BFF answers 500 `signature verification unavailable` while www answers 401 on the same build.

**Row 13's client half landed as PR #1234** — *fix(mobile): estate-dues "Pay with Card" charges the invoice,
not the wallet* — squash-merged 01:10:26Z as `a03ef02be` from head `47d47e503`. The landing was checked
byte-wise, not by message: 7 of its 8 files are identical on `main`, and the eighth is
`mobile-app/reactnative/package.json`, where main's 14 dependabot lines and this PR's one added line both
survive and the result parses as JSON.
`app/dues/index.tsx` now supplies `onCard`, so Pay-with-Card on a dues invoice calls
`initiateDuesPaystack({estateId, invoiceId, idempotencyKey, email})` against the two proxies above and
hands the user to `app/dues/paystack/[estateId]/[reference].tsx` to confirm; the wallet rail is untouched
for wallet users, and `startCardTopup` is no longer reachable from this screen. Why that mattered is
pinned by the estate suite's own text (`backend/internal/estate/paystackfunded_live_db_test.go:11-22`):
the top-up route re-introduces the KYC tier gate the funded path exists to skip, and it parks the money
in the wallet between credit and debit. Two structural guards in `mobile-app/reactnative/src/features/dues/__tests__/cardDirect.test.ts`
(12 cases, re-run green on `47d47e503` at 00:52Z) fail if the wiring regresses to a top-up, if `onCard`
disappears, or if the resolver route is unregistered, and each was mutation-proved red before the
assertions were written. Final board on `47d47e503`:
37 pass / 14 skipping / 0 pending / **2 fail** — both fails are main-tip baseline, not this change:
`npm audit (mobile-app/reactnative)` (2 new node-tar highs, `GHSA-xm6h-2993-3ch9`,
`GHSA-9hmx-4f52-v64x`, red on `aa702656a` and on the landed `a03ef02be` too, and not in
`.github/required-checks.txt`) and the
accepted `trivy` baseline from §7.3.

**Neither of those two reds survives on the current tip.** PR #1233 (squash `56efe2eac`, 01:31:10Z) changes
exactly two files, +95/−2: it registers the 19 remaining `tar` identities in **both** ledgers —
`.github/npm-audit-baseline/mobile-app-reactnative.json` and a new 81-line `tar` block in `.trivyignore` —
and that is what turns `trivy (filesystem — deps + IaC misconfig)` and
`npm audit (mobile-app/reactnative)` green, measured on `56efe2eac` itself — and still green eight commits
later: both names read `completed/success` on `1ef351f31` (#1243) and on main's `92a967e32` (#1244), as do
`npm audit (frontend-web)` and `npm audit (frontend-admin)`. Two things in its own commit
text need correcting against the tree, because the note was written before its base moved: the
`tar 7.5.22 → 7.5.24` patch it says "this PR takes" was **already on main** — the lockfile resolves
`7.5.24` identically at `a3f958631` (#1228, which §7.3 already records as "main is back on `tar 7.5.24`"),
`0b84626b4`, `aa702656a` and `56efe2eac` — so #1233 moved no dependency, only the acceptance records. And
its reason for accepting them holds regardless: the two new highs read `introduced: 0, fixed: 8.0.0`, so the
only version clearing all 19 is `tar >= 8.0.2`, whose `engines: node >= 22` contradicts the Node-20 pins
this repo declares for the audit job, the EAS lane and `npx expo export`. Forcing 8.x through `overrides` is
not an untried shortcut — PR #1223 landed it, `expo prebuild` then died with
`TypeError: extract needs input or file` in `@expo/cli`'s `npm.js` (tar 7's callback API), and #1227
reverted it; `mobile (expo prebuild smoke)` — green on `56efe2eac` — is the lane that now catches that class
of override. So §7.3's "accepted baseline, written down where the next reader will find it" is now the
enforced state of both lanes rather than a red they carry, and the acceptance is still explicitly
*unfixable-without-the-Expo-SDK-major*, not harmless: the baseline says to delete the entries when SDK 55
drops `@expo/cli`'s `tar` dependency.

**The restaurant half of ask 2 needed no client change, and that is worth stating so nobody re-opens it.**
`app/food/checkout.tsx:332-336` already answers `onCard` with
`paystackCheckout.start({domain: 'food_order'})` → `initiateFoodOrderPaystack`, handing off to
`/food/paystack/<reference>` for the server-side verify-then-place, which is the same shape the dues rail
was moved to. Both rails named in ask 2 therefore charge the purchase itself; neither is a wallet top-up
followed by a spend.

**Merging #1234 does not put this on a phone.** `vars.EAS_ENABLED` is unset and there is no `EXPO_TOKEN`,
so mobile has no CI release lane; the sequence from §7.3 collapses to one remaining owner step — an
owner-run EAS release against a build environment carrying the live `pk_live_…` (§6.4). Until then the
direct charge is provable on the three hosts above and on the dev bundle, not on a store build.

### 7.5 Two ships and three noops on the same rail (17:36Z → 23:37Z): production is on `9cd0db709`, and the job-count tell is now two-sided

**This report's own landing printed the third `noop_docs_only`.** #1246 squash-merged as `40009be9d` at
17:36:16Z — parent `92a967e32`, one file, blob `87eae4e47f736f5c5b5fcfb6d14b520c1ceef526` identical on the
reviewed head and on main. The push started four runs: `Release` `47164298233`,
`CI (Zero-Billing Optimized)` `47164298266` (`completed/success`), `security` `47164298276`
(`completed/success`) and the cPanel deploy (`completed/skipped`) — and **no `CI — CLAUDE.md gates` run
and no `integration-verify` run**, the two every code push in this window did start. The train closed `completed/success`
with **10 jobs**, and its `release outcome (per environment)` job `144463846399` (17:42:01 → 17:42:08Z)
carries the notice

```
40009be9d verdict=noop_docs_only development=not-attempted staging=not-attempted production=not-attempted
```

**Two code landings after it print the other half of the record.** #1245 (`47641867b`, merged 19:19:40Z)
ran train `47183765265` — **22** jobs, outcome job `144567785282` — and #1247 (`9cd0db709`, merged
22:45:56Z) ran `47220779792` — **22** jobs, outcome job `144679692075` (23:16:47 → 23:16:58Z). Both
notices read `verdict=proceed development=shipped staging=shipped production=shipped`, and the legs back
them: on `9cd0db709`, `migrate production database / supabase db push (production)` 23:12:19 → 23:13:00Z,
`deploy Production (backend)` 23:13:05 → 23:16:32Z, `deploy Production (frontend-web)` → 23:15:08Z,
`deploy Production (frontend-admin)` → 23:14:29Z, and three `smoke Production (…, true)` legs closed by
23:16:44Z. §7.4 inferred the 10-vs-22 job census from the gate's skip behaviour ("a skipped matrix leg
never expands"); it is now measured from both ends — three docs landings at 10 jobs / `not-attempted ×3`,
two code landings at 22 jobs / `shipped ×3` — which is what makes the count a usable tell.

**Production's tip is `9cd0db709`, read twice five minutes apart.** 23:20:25Z and 23:25:22Z, the Go host,
`www.spotlightng.com` and the Railway BFF all answer

```
{"commit":"9cd0db709851153747e08b4053841aa02f60a89c","source":"ldflags","started_at":"2026-12-03T23:16:19Z"}
```

with `uptime_seconds` 246/250 then 565/567. One `started_at` across both reads means one restart in the
window, and it is the one `deploy Production (backend)` finished at 23:16:32Z. This supersedes the
`3609c35a1` reads above: those are snapshots of 16:53–17:23Z, not the tip.

**Ask 3 re-proved on the new binary, with its denominators printed.**
`git ls-tree -r --name-only <ref> -- backend | grep -ci monnify` is **0** at `9cd0db709` over **2,666**
backend paths, **0** at `47641867b` over 2,644, **0** at `40009be9d` over 2,642, against **2** at the
control `f3b5b4142` over 2,643. The path counts go in the same sentence as the hit counts because a
`grep -c` of 0 over an empty selection reads exactly like the answer — the mistake §7.4's provenance row
corrects. Content, not just filenames: `git grep -c monnify 9cd0db709 -- backend` lists **0 files**. Live
on the shipped binary in the 23:25:22Z sweep: `POST /api/webhooks/monnify/go` → **404**
`No API route matches POST /api/webhooks/monnify/go` while `POST /api/webhooks/paystack/go` → **401**, so
the 404 remains a removed route rather than a dead app.

**A 56-file + 13-file release, and the payment board moved one hunk.** `bash scripts/prod-payment-recheck.sh`
at blob `7b96eeb11cabe61527b45d82d2cb9b82184f217a` — the same blob as the 17:23:27Z sweep — was run at
23:20:25Z and 23:25:22Z: rc 0, 47 lines, empty stderr each time, and `diff -u` between the 17:23:27Z and
23:20:25Z files yields **exactly one hunk**, the two build-identity lines (`3609c35a1` → `9cd0db709`).
Between the two reads five minutes apart the only difference is `uptime_seconds`. Every verdict reproduced
on the third distinct production build: restaurant initiate, estate dues initiate and estate dues status
**401** on Go, www and the Railway BFF; the four mounted controls (mobility initiate, wallet topup,
utility initiate, virtual accounts) **401**; three live packages — Starter/Supporter/Super Fan at
10/50/100 votes and 1000/5000/10000 kobo; `paid/initiate` **404** `Vote package not found or inactive` for
a nil package and **404** `Contestant not found` for a real active id; and the contest still serving
`{'votingEnabled': True, 'freeVotingEnabled': False, 'contestantCount': 0, 'totalVotes': 0, 'isLive': True}`.
**What the two ships carried is the CAC business-registry surface, and part of that surface takes money.**
Both legs touched `backend/internal/business/*`, `backend/internal/provider/cac/*`, two new production
migrations (`20272500000000_business_registry_prices.sql`, `20272500000001_business_registry_tasks.sql`) and
registry UI. My first draft of this section asserted "neither ship carried a payment path", argued from
`git diff --name-only <ship>^ <ship> | grep -Ei 'paystack|monnify|estate|restaurant|vote|wallet'` printing
**0 lines** for both — and that grep reads *file paths*, not content, so it was the wrong instrument. Counting
**added lines** instead: `47641867b` adds 1 line mentioning Paystack and 1 mentioning wallet, while
`9cd0db709` (#1247) adds **36** Paystack and **98** wallet lines. No keyword path filter could match them
because the files are `charge.go`, `handler.go`, `pricing.go`. That content is a new production money rail and
it is recorded as **D10** and scored as row 21, which §7's board does not probe. What §7 does cover still holds: asks
1–3 are acceptance-tested against three builds now (`0b84626b4`, `3609c35a1`, `9cd0db709`),
not three reads of one, and `c6cc15ed6` / `a03ef02be` / `40009be9d` are each an ancestor of the tip
(`merge-base --is-ancestor` rc 0).

**D7 got the cleaner read it needed.** Railway BFF **500** `signature verification unavailable` against
www **401** `invalid signature` at 23:25:22Z — with both front planes' `/api/v1/public/build` proxying the
*same* Go commit `9cd0db709`. Earlier the differential could still be argued as a build skew between the
two web deployments; it cannot be one now, which leaves §6.3's diagnosis (the Railway service's own
`PAYSTACK_SECRET_KEY` absent, then a redeploy) as the only surviving cause.

**Three mechanics worth carrying forward.**

1. **A main-push `integration-verify` outlives the ship it verifies.** Run `47220779343` was created
   22:46:00Z — the same push whose train shipped production at 23:16:19Z — and closed `completed/success`
   only at **23:26:58Z**: 40m58s, four minutes after the deploy. A green `Release` run therefore does not
   mean that commit's verify record has settled, which is why this report's merge rule tests
   `actions/runs?event=push&branch=main` filtered to non-completed rather than the release run's own
   status. Read 23:32:50Z that filter was empty — all eight push runs for `9cd0db709` completed.
2. **The smoke job's fingerprint cannot date a web deploy, and I confirmed the blindness rather than
   reading it as a result.** Both ships print `smoke Production (frontend-web, true, 1f6167e447e07a80)`,
   and my own read at 23:34:43Z still returns `1f6167e447e07a80`; the admin leg's value did move, from the
   pre-deploy `4affb141bc31041b` both trains printed to `4ca8e2aeedb27003`. That asymmetry is a property
   of the probe: `scripts/ci/frontend-fingerprint.sh:23-29` hashes the chunk names referenced by **one
   URL** (`release.yml:159` passes production web `/`, `:160` passes admin `/admin/login`), captured
   **before** any deploy (`release.yml:143-146` says so in the step comment). #1247's web changes are in
   `frontend-web/src/components/business/BusinessRegistryClient.tsx`, reached only through
   `frontend-web/app/profile/page.tsx`, so a `/`-scoped digest cannot see them. I then tried to date the
   bundle by content and that probe is blind too: the anonymous `/profile` response is an 18,378-byte
   shell whose HTML references no `/_next/static/chunks/app/…` file at all, and none of its 12 JS chunks
   contains `Could not load the registration fee` — the literal #1247 introduced (0 files at the parent, 1
   at `9cd0db709`) — **nor** the older `'Opening Paystack…'` that predates it. A negative from a reader
   that cannot see the component is not a finding, so the web-plane deploy stays recorded at the layer the
   train reports it (`deploy Production (frontend-web)` success + its smoke leg) and not from bundle bytes.
   An authenticated render of `/profile` — a logged-in browser session, which is owner-side work — is the
   missing reader, and it is the same class of gap §7.4 records for store builds: what a client actually
   mounts is only observable from a client session.
3. **A deployed startup log line settles what a masked variable read cannot.** §7.2's variable projector answers
   "is this key set, how long is it, what class is its prefix" — deliberately, because printing values is
   forbidden. It cannot answer *which branch the code took*, and here the branch is the whole question: the same
   credential set yields either a fail-closed `disabledProvider` (every registry call 503) or a live
   `httpProvider` pointed at `https://vasapp.cac.gov.ng`. `railway logs --service backend` printed the deciding
   line at 23:16:19 — `[business] routes registered (provider=cac-vas, fallbackFeeKobo=1500000,
   fallbackPlatformFeeKobo=200000) …` — which is a value-free self-report of the mount. Two cautions the log
   itself teaches: it is the *last boot's* line, so pair it with `/api/v1/public/build` before attributing it to
   a commit, and 35 other modules print their own `routes registered` line, so grep the tag rather than the
   phrase. Where a log is unavailable, the HTTP differential still works: invented 404 vs mounted 401, with the
   invented path chosen in a shape no param route swallows (D10's `/:id` caveat).

**What this leaves open, in the order it now blocks:** D7 (one Railway variable + redeploy, §6.3, re-read
23:25:22Z on `9cd0db709` — §7.5); D2, still data — re-measured at 00:33Z with a real active package id,
`POST /api/v2/votes/paid/initiate`
returns **404 `Contestant not found`**, which is the config gate passing, so §6.2 is the only thing
between Open Mic and taking money on the web plane; row 17, one authenticated ₦ charge and refund; the
§6.8 credential delete, whose current state is the table above — re-read 23:51:26Z, all four `MONNIFY_*`
names are still set on production `backend` (key names and the 134-key denominator only, values not read);
§6.7 (D9's two `pk_live_…` values); the mobile EAS release; and **D10**, the #1247 fee rails and their §6.9
walk, which entered this list only when the paragraph above was corrected.

### 7.6 The §7 board became a check instead of a printout (00:40Z → 00:59Z) — and it retired one of my own cautions

`scripts/prod-payment-recheck.sh` re-ran §7 by hand and printed status codes. Two of its parsers were
bare `json.load`, so on a plane answering HTML the script raised mid-board, bash carried on, and the
operator read the truncated output as production's answer; worse, it then still POSTed
`{"packageId":""}` under the label *paid/initiate real package* — the one probe §6.2/D2 uses to tell a
closed **config** gate from a closed **data** gate. Empty table and empty string looked identical.

The rewritten board takes an expected code per row (`probe METHOD URL BODY LABEL [EXPECT]`) and prints
`OK` / `DIFF(want n)`: **31 of its 37 rows are assertions**, not numbers to compare from memory. The six
without an expectation are deliberate — the two `/api/v1/public/build` rows and the two `vote-packages` rows
carry information rather than a verdict (the package list is parsed below), and the two Next
`/api/webhooks/paystack` rows are **D7's symptom**: encoding a defect as the expected answer alarms exactly
when an owner fixes it.

Three findings from building it:

1. **The report was right and my first machine version was wrong.** Guessing the D10 URL shapes from the
   prose (`/business/pay-fee`, `registry/steps`) produced 4 DIFFs against healthy production: `handler.go:403-405`
   mounts `POST /api/finance/business/:id/pay-fee`, so the bare form is a 404 by **segment count**, and the
   steps rail is `registry/tasks/:id/steps`. Expanding the placeholder with the all-zero UUID — what the
   23:55Z and 00:13Z batteries used — reproduced §2 row 21 and D10 exactly.
2. **§3's flags are not top-level.** Both BFF hosts nest `votingType`, `paidVotingEnabled`,
   `paymentProvider`, `currency`, `paymentRefPrefix`, `minPaidVotes`, `maxPaidVotesPerTxn` (and `status`)
   inside `votingSettings`. A flat read reports them *absent*, which reads like a retraction of ask 1, so the
   board now prints the container each value came from (`paidVotingEnabled=True@votingSettings`).
3. **"Don't re-fire the real-package POST — it creates a live Paystack session" was my own false caution, and
   the board disproves it.** Re-run 00:58:25 → 00:59:03Z on `9cd0db709` (`uptime_seconds` 6126, the same
   container §7.5 timed): the package table holds three live rows — Starter Pack (votes 10, `amount: 1000`),
   Supporter Pack (50, `5000`), Super Fan Pack (100, `10000`), all `currency: "NGN"`, `isActive: true` — and
   `POST /api/v2/votes/paid/initiate` with a real package id answers
   **404 `Contestant not found` on both hosts**, i.e. it dies at the contestant lookup before any session
   exists. The board is therefore safe to replay as often as needed, which is what a re-verification tool has
   to be. Full result: **31 OK / 0 DIFF over 37 rows, empty stderr.**

The negative control is a local fixture that replays production's own refusal bodies (mounted → 401
`missing bearer token`, absent → 404 `No API route matches …`, `POST` on the GET-only
`registry/entity` → 404): healthy plane **31 OK / 0 DIFF**, degraded plane (HTML 502 for the contest, a dict
instead of a package list, every rail 404) **9 OK / 22 DIFF with a complete, self-labelled board and no
stderr** — the degraded run is also what proves the `SKIPPED: no package id …` branch, which is the fix for
the `{"packageId":""}` bug above. Mutation proof of the assertion column itself: flipping one expectation moves
that sub-board 15 OK / 0 DIFF → 14 OK / 1 DIFF on the mutated row only. Hosts became
`${GO:-…}`/`${W:-…}`/`${RB:-…}` so the board can be tested without editing it.

**Why this half landed as a code PR and not under the docs rule.** `release-gates.py`'s `all_docs()`
recognises `**.md` and `docs/**`; a `scripts/` path is *deployable*, so the gate on such a push returns
`proceed`, and every deploy leg in `release.yml` is gated on `needs.gates.outputs.verdict == 'proceed'`
(`:166`, `:343`, `:519`) — a one-file verification-script merge rebuilds and redeploys backend, frontend-web
and frontend-admin on all three environments. Precedent measured here: `0811ec83a` (two files, both `scripts/ci/`)
ran train `47015980832` with all 22 legs including `deploy Production (backend)`, while the 10-leg trains in
§7.5 were docs landings (plus `1ef351f31`, whose skip shape is `superseded`, not scope). The script fix is
worth landing; three production redeploys of unchanged service code to carry it is an owner call, so that PR
stops at green.

### 7.7 The D11 class census: the sweep came back negative, and the train was superseded twice (01:31Z → 01:59Z)

PR **#1251 landed as squash `37c3ded07a0c44ee626da0054b90891520fc3575`** at 01:53:24Z, parent `d6041ad50…` (the
pre-merge tip, read via `git/ref/heads/main` immediately before the call), four files, and **all four blobs
byte-identical between the reviewed head `d15bcc89a` and the landed commit** (`c90f97ffcc`, `3eeaf55415`,
`7d6c36d5c6`, `ebf0fa8fab`). So §2 row 22 now reads *landed*, not *fixed in this PR*.

**The cost of doing this honestly, stated once.** The last commit on that branch (`d15bcc89a`, +22 lines of
report prose) was pushed at 01:31:05Z, which **superseded a run already at 9/14 green** and restarted all 14 lanes.
That was a deliberate trade: the two sentences explained a proof technique the reader needs before touching the
admin API. The cheaper ordering, next time, is to write the prose first and push once.

**Class census.** What was still open at landing is whether the D11 shape — a caller-supplied string persisted into a
`*_provider` column naming a rail the platform does not run — exists anywhere else. §4's D11 records only that no *UI*
caller submits the field; no sweep yet covered every request-body → rail-label path. Three greps over `origin/main`
(at `d6041ad50`, measured in the 01:33–02:00Z window) settle it, and the answer is a clean negative:

1. **One passthrough in the whole HTTP surface.** The predicate
   `(lifecycle|environment|status|action|action_type|provider|state|mode|classification|triage_tier|resolved_to|prize_type|consent_kind|account_type|language|effect|currency):\s*(body|req|payload|input)\??\.`
   over `**/app/api/**/*.ts` returns exactly one **provider-shaped** hit, the `route.ts:182` line this PR fixes. Other
   alternations match elsewhere (`status`, `currency`), which is why the claim is scoped that way — item 3 handles
   those two. `frontend-admin` has no reference to `paymentProvider` or `payment_provider` at all (a `-rln` grep over
   that tree yields no file), and no Go handler reads a provider from a request body.
2. **The one rail that could have been a twin is safe by construction.** `virtual_accounts.provider` is written from
   the adapter, never the caller: the INSERT at `backend/internal/finance/va/service.go:98-102` binds
   `s.vaProvider.Name()` at `:105`; the only non-nil assignment of `vaProvider` is paystack inside
   `if cfg.PaystackSecretKey != ""` (`finance_routes.go:263`, declared nil at `:253`, and `service.go:64` refuses a
   nil provider); `paystack.Client.Name()` returns the literal `"paystack"` (`provider/paystack/paystack.go:52`);
   and the BFF writer hardcodes `provider: 'paystack'` (`src/server/virtual-accounts/service.ts:108`). The column's
   CHECK is `IN ('paystack','maplerad')` (`20260815001700_virtual_accounts_provider_widen.sql:12`), so the open
   question was reachability of `maplerad` — **no maplerad source file survives on `main`**
   (`git ls-tree -r --name-only origin/main -- backend | grep -i maplerad` is empty; the only Go mentions are
   comments at `finance_routes.go:878` and `fx_cards_routes_test.go:4`; by area backend 2 files, docs 56, supabase
   migrations 8, `.github` 1). That CHECK entry is a historical admission, not a live option.
3. **The siblings in the same upsert cannot mislabel money.** `voting_type` (`route.ts:210`) and `status` (`:234`)
   are backed by CHECKs (`20260602100000_universal_voting_engine.sql:18`, `:78`), so bad values fail closed in
   Postgres — the residue is legibility only, since the route flattens the violation into
   `500 Failed to save voting settings` (`:243`), the same shape D-class #1173 recorded. `currency` (`:220`) has **no
   CHECK** (`:38`), but unlike `payment_provider` it is *honoured*: `paid-vote.service.ts:126` passes it into
   `initializePaystackPayment`, so storing `USD` asks Paystack for a USD charge rather than writing a lie beside
   naira money. Config risk, not a D11-class defect.

**Correction, added 04:20–04:37Z — item 1's Go clause was a claim, not a census, and it was false.** The
sentence "and no Go handler reads a provider from a request body" is not produced by any of the three greps
above: the predicate ran over `**/app/api/**/*.ts`, which cannot open a `.go` file, so the Go half was inferred
from the TypeScript half. But the obvious repair — re-run the same predicate over the Go tree — **still misses
the bug**, and that is the more useful finding. `(?i)\b(provider|rail|channel|gateway)\w*\s*[:=]\s*(req|body|payload|input|c\.Request)`
over `backend/**/*.go` returns **11 occurrences in 7 files and not one of them is in `internal/finance/transfers`**,
because the Go shape is `Provider: strutil.Or(req.Provider, s.registry.Default())`: the caller's value reaches
the column through a function call and a struct field, never through the bare `provider: req.X` form the pattern
describes. A shape grep is only as wide as the syntax it was written for, in one language.

What actually settles the Go half is the enumeration in §7.17: list the request structs, then follow each
`string` field to an INSERT. Done that way, the results split three ways.

- **D12 is real.** `backend/internal/finance/transfers` takes `provider` from four request bodies and persists
  it — closed by #1258.
- **Two hits are not this class and the census has to say why, not just exclude them.**
  `health/vet/handler.go:283`/`:341` bind `ProviderID: req.ProviderID`, which names a *veterinarian* row, not a
  payment rail; `provider/octamile.go:78` builds an **outbound** body (`ProviderProductCode: req.ProviderProductCode`)
  toward the provider, so the direction is the opposite of "a label persisted beside money". The remaining hits
  are `providerRef` locals in `vtpass.go` and a comment line in `crypto/deposit/dbresolver.go`.
- **One adjacent finding, different axis, filed as a lead rather than a D-item.**
  `orchestration/service.go:436` puts the caller's `req.Destination.Rail` into a synthesized
  `Quote.Route.Rail`, and `repository.go:177`/`:219` persist it. It is not the D11 shape: `Route.Provider` is
  code-owned (`s.order[0].Name()`, `prov` at `:393`/`:470`), the **amount** comes from the provider's own quote
  (`bestPQ.RailFee`, `service.go:210`) so nothing is mispriced, and the cross-currency branch overwrites the
  caller's value with the quoted rail (`q.Route.Rail`) — so only the same-currency synthesis branch is
  reachable. What survives is a mislabelled rail on a real transaction, and the fix already exists in the
  package for the sibling path: `handler_secondary.go:46` holds a `beneficiaryRails` allowlist that `:62`
  enforces, and `domain.go:9-13` enumerates the five legal values. Noted for §5, not changed tonight — a
  one-line allowlist is the right fix, but it guards a different column on a different money rail, and bundling
  it into #1258 would blur the change those guards exist to be reviewed against.

**The transferable rule, and this report has now had to learn it twice.** A negative result is scoped to the
file set its pattern could read *and* to the syntax it was written for. Prose that widens "the grep found
nothing" into "nothing does this" drops both limits, and the cheap defence is to run each class census in two
forms: the shape grep, and the enumeration (fields of the request type → sinks) that does not care about shape.
4. **Units, checked in the same pass (no defect).** `vote_packages.amount` and `vote_transactions.amount_expected`
   are both `numeric(12,2)` **naira** (`:95`, `:170`); the charge multiplies once (`paid-vote.service.ts:125`
   `Math.round(amountExpected * 100)`); the verify guard compares naira to naira (`:234`) and stores naira
   (`:237`); the kobo values at `:233`/`:249` are audit metadata. The tolerance is **₦1, not 1 kobo** — a one-naira
   underpay still credits the votes.
5. **Severity, now evidenced instead of asserted.** §4 claimed "nothing in the admin UI submits the field (repo-wide
   grep finds no caller outside the route)"; the census names the callers rather than resting on absence —
   `frontend-admin` renders no provider control for voting settings at all (grep above), and both in-repo callers of
   the POST omit the field: `tests/e2e/cross/cross-002-contest-lifecycle.spec.ts:95-107` sends
   `{contestId, status, votingEnabled, votingType, freeVotingEnabled, …}` and `tests/e2e/cross/helpers.ts:200`
   likewise, so every automated path already took the `?? 'paystack'` default that the guard now returns. That is
   exactly why the §7 board's 31 assertions never saw it, and it is a fact about the fix's **blast radius**, not a
   reason the fix was optional: what D11 protected is the ledger, since `settings.payment_provider` is stamped on
   every `vote_transactions` row (`paid-vote.service.ts:95-102`) while the charge is unconditionally Paystack
   (`:122 initializePaystackPayment`) — the defect **mislabelled** money rather than misrouting it, and the label is
   what D8's reconciliation and any refund read.

**Two residuals the census found, both deliberately kept out of #1251.**

`frontend-web/src/features/voting/types.ts:8` is worse than a stale union — it is **inverted relative to the
database it documents**. Its own comment at `:6-7` says the union "documents the historical values
`vote_transactions.payment_provider` can hold (its DB CHECK still admits them)", but `vote_transactions.payment_provider`
has **no CHECK at all** (D11 above, and the reason is legitimate: `'wallet'` is written there), while the CHECK that
admits those four rails is on **`voting_settings.payment_provider`**
(`20260602100000_universal_voting_engine.sql:39-40`). Meanwhile `:210` types `VoteTransaction.paymentProvider` with
that union, so the model says a transaction can be `monnify` — no writer can produce that since #1251 — and **cannot
be `wallet`**, which two live writers set on every wallet-funded vote
(`app/api/votes/paid/wallet/route.ts:156`, `src/server/voting-bridge/wallet-credit.ts:113`). The honest fix is a
split, not a narrowing: settings get `'paystack'` (what the server now allows) and transactions get
`'paystack' | 'wallet' | <legacy>`, with the comment pointing at the table that actually carries the CHECK. It is a
`frontend-web/src/**` edit, i.e. `verdict=proceed` and another production train, for zero runtime change — so it rides
the next code train rather than costing one on its own.

And the `WHY NOT REUSE release.yml` header comment of `.github/workflows/ops-railway-upload.yml` tells the operator that the upload covers
`backend/internal/finance/maplerad/`, `backend/internal/orchestration/adapters/maplerad.go` and
`backend/internal/provider/maplerad/`, "13 files under backend/ … exist on `prod` and not on `main`", over "the
lineage production actually runs". **I first wrote "none of which exist", and that was wrong**: the paths do exist —
on `origin/prod` — and they are 12 maplerad files out of 16 prod-only backend files, so the count is three short but
the list is honest. What is stale is the last clause: production ships `main` (§7.18), and `release.yml` has been
the only ship path since #1122 landed four hours before that branch's final commit. So this is not the same
retirement-leaves-prose-behind defect #1224 was about; it is prose that is *accurate about a lineage nobody deploys
anymore*, and reading it is what pointed me at D13. It is `.github/**`, so it is still not a release.

**Proving the ship now has three channels, and one of them is new.** `frontend-web` has no build-identity route:
`git ls-tree -r --name-only origin/main -- frontend-web/app/api | grep -iE "health|build"` returns four paths, none
of which is one (`app/api/v1/health/[...path]` is the Health-vertical proxy to Go, `route.ts:20-27`), whereas Go
registers `public.GET("/build", health.Build)` at `backend/internal/app/router.go:147` with the comment
*"Unauthenticated on purpose: the point is to verify a deploy from OUTSIDE"*. So the deployed BFF commit is now read
from Railway's own metadata:
`railway deployment list -p e7dca861-3667-4d9a-8090-6d2f4d179ec2 -e production -s frontend-web --json --limit 4` piped
to `jq -r '.[] | .createdAt + " " + .status + " " + (.meta.cliMessage // .meta.commitHash // "?")'`. Baseline taken at
**01:39:02Z**, before the merge: production `frontend-web` `2026-12-03T23:13:27.909Z SUCCESS 9cd0db709…`, production
`backend` `23:13:23.641Z` same, staging `frontend-web` `23:07:28.924Z` same — three services agreeing on the #1247
build by a mechanism that does not depend on the app exposing anything, which independently corroborates §7.4/§7.5.
Two probe cautions, both re-measured: the commit sits in `meta.cliMessage` for `railway up` deploys but
`meta.commitHash` for `serviceInstanceDeploy` ones (project both with `//`), and the verb without `-p/-e/-s` writes
`No service linked` to **stderr**, 0 bytes to stdout, while a piped `$?` still reads 0 — the §7.2 `railway variable
list` shape again.

**The BFF has two production destinations, not one.** The landed sha has a `Spotlight Frontend Web Safe Merge` run
(`sync-frontend-web.yml`, run `47247286425`, created 01:53:29Z, `completed/success`) whose effect is a commit
`9d8f12f87 merge: update frontend-web from spotlight-latest1` in the **mirror** repo `paymax2022/spotlight-latest`,
which then runs its own ungated `Deploy to Namecheap cPanel (SSH)`. This repo's same-named workflow is the inert lane
its header already documents (0 successes in 843 runs; for both `37c3ded07` and `919e1346b` it read
`completed/skipped` in ~10 s), so **the sync run here plus the mirror's deploy run** is the `www.spotlightng.com`
proof — not this repo's cPanel row. Practical consequence for §6: the admin-token differential has to be aimed at
`frontend-web-production-9259.up.railway.app` **and** `www.spotlightng.com` before the guard can be called live
everywhere, and the mirror's own `CI — CLAUDE.md gates`/`integration-verify`/`deploy.yml` lanes were
`completed/failure` for the previous sync `489703a81` while its cPanel leg succeeded — i.e. the live host does update
under a red mirror CI.

**Neither landing shipped on its own sha: #1252 superseded it 2 min 13 s later.** PR #1252
(`test(openmic): stop reading the wall clock in the window-closed spec`, author `specng-patrick`, squash
`919e1346b…`, parent exactly `37c3ded07…`, one file `frontend-web/tests/unit/openmic/song-upload-request.test.ts`
+9/−2) merged at 01:55:39Z, and that push cancelled the in-flight lanes of the D11 sha:
`CI — CLAUDE.md gates`, `security`, `integration-verify` and `CI (Zero-Billing Optimized)` for `37c3ded07` all read
`completed/cancelled` at 01:55:54–01:56:00Z. The train `47247286719` on that sha still reports run-level
`completed/success`, and its `release outcome (per environment)` job (log 10,966 bytes) is the only place that says
what actually happened: `REPORT: verdict superseded` /
`37c3ded07 verdict=superseded development=not-attempted staging=not-attempted production=not-attempted`. **This is the
§7.5 rule re-confirmed on a live pair: run-level `success` on a superseded train means "nothing deployed", and only
the outcome job's per-environment verdict distinguishes it from a ship.** Two consequences recorded so the next reader
does not repeat the misread: (a) `verify-1251-ship.sh` must be pointed at the sha of the train that actually ran —
`919e1346b`, whose content carries the D11 guard — not at the landing sha; and (b) the same supersession hit the
mirror hop, where cPanel run `47247338640` (commit `9d8f12f87`) went `completed/cancelled` at 01:56:28Z when the
second sync produced mirror commit `9b0f00bb3` at 01:56:10Z. So a green hop 1 does **not** prove a cPanel deploy
happened — the mirror's cPanel workflow is cancel-in-progress too, and only the **last** sync in a burst reaches the
host. Re-baselined at 01:59:10Z, production `frontend-web` still reads
`2026-12-03T23:13:27.909Z SUCCESS 9cd0db709…`: **landed, live on cPanel within the hour, but not yet live on Railway**
— the open train is `47247584334` on `919e1346b` (created 01:57:17Z), the cPanel leg is mirror run `47247645545`, and
the blob-level proof of that split is the final paragraph of this section.

**What this section still does not prove.** That the guard *fires* in production — see the paragraph above: the code is
on `main`, the running build is still `9cd0db709`. It also will not be provable anonymously: the POST sits behind
`assertAdminPermission(…, 'votes:manage')` (`route.ts:187`), so an unauthenticated call reads 401 on the old and the
new build alike; §6 item 8 carries the authenticated differential (impossible `contestId` + the FK at
`20260602100000_universal_voting_engine.sql:15` ⇒ **400** post-fix vs **500 Failed to save voting settings**
pre-fix, and no row written either way). And one honesty note about the merge itself: `mergeStateStatus` read
`UNSTABLE`, not `CLEAN`, at the moment of the squash — because the head's **non-required** `integration-verify` run
was still in flight (required 14/14 green is the published predicate). It closed **green**: that run —
`47244191552` — reported `completed/success` at **02:04:33Z** (33 min 11 s, inside the §7.5 p90 of 40 min), and the
attribution is proved rather than assumed: `git rev-parse d15bcc89a^{tree}` and `git rev-parse 37c3ded07^{tree}` both
return `dfe511f865b8b93093d9236f511574a990ce1946`, so the PR-event verify ran on **exactly the tree that landed as the
D11 squash**. PR-event integration coverage for D11 is therefore settled, and it is green. The *push*-event
`integration-verify` on the landing sha did not finish either: `47247286642` went `completed/cancelled` at 01:55:58Z
when #1252 landed. The integration coverage that will settle the deploy is therefore the push-event run on
`919e1346b` (`47247584198`), which `release.yml:131-141` waits on with a 75-minute budget before any environment moves
— still `in_progress` at 02:14:50Z, 19 min in, with the gate job itself started at 01:57:17Z and its log answering
`BlobNotFound` because an in-flight job has no log blob yet.

**Supersession cancels the CI, not the train — and the gate's own predicate is a conjunction.** `release.yml:61-63`
is `group: release-main` with **`cancel-in-progress: false`**, so a second main push never kills an in-flight release
train; it queues behind it. What #1252's push *did* cancel is the CI the gate polls: `ci.yml:86-88`
(`group: ci-${{ github.workflow }}-${{ github.ref }}`) and `integration-verify.yml:27-29`
(`group: integ-${{ github.ref }}`) are both `cancel-in-progress: true` on the ref, which is exactly why
`37c3ded07`'s four lanes went `cancelled` at 01:55:54–01:56:00Z while its train kept a run-level `success`. The label
itself comes from `scripts/ci/release-gates.py:42-47`, where `superseded` is defined as "a required check reported
cancelled **AND** main's tip is a different commit" (call sites `:430` for the `ci.yml` run, `:435` for a named
required check, `:461` for `integration-verify`), and `superseded()` at `:163-174` refuses to grant it in either
unreadable direction — no tip readable ⇒ `failed`, and tip still equal to this sha ⇒ `failed` with *"nothing will
revisit it. Re-run CI for this SHA, or dispatch a release with skip_gates"*. The D11 train therefore had no choice:
the cancellation supplied the first half and `919e1346b` supplied the second. **Operational rule, and the reason this
section is being committed as a follow-up rather than merged on sight: do not land a docs-only PR while a code train
is mid-flight.** The merge is itself a main push, so it cancels that sha's push-event CI — which is literally predicate
1 — and the only thing that saves the train is the tree-keyed reuse (`release.yml:131-141`, whose comment block at
`:119-130` records the 75-minute budget), i.e. a fallback rather than a guarantee. Let the train settle, read the
environments back, then land the docs.

**The two destinations are now measurably different builds, and cPanel already carries the guard.** Mirror
`paymax2022/spotlight-latest` HEAD is `9b0f00bb3…`, and
`gh api repos/paymax2022/spotlight-latest/contents/frontend-web/app/api/admin/voting/settings/route.ts?ref=main`
answers blob **`3eeaf554150e8874761a527d9814d4aaeb413981`** — byte-identical to
`git rev-parse origin/main:frontend-web/app/api/admin/voting/settings/route.ts`, i.e. the D11 guard file from
`37c3ded07`, size 12,329 bytes. cPanel run `47247645545` for that commit is `completed/success`, and its own last step
printed **`https://www.spotlightng.com is serving this build.`** at **02:00:27Z** (job log 10,533,302 bytes, also
carrying `Deployed to: ***/frontend-web`, `Passenger .htaccess written, runtime env written, app restart triggered.`
and `This build links 10 chunks for /login:`). Meanwhile, re-baselined at 02:11:19Z, **all five Railway targets still
read `9cd0db709…` as newest SUCCESS** (production `frontend-web` `2026-12-03T23:13:27.909Z`, production `backend`
`23:13:23.641Z`, staging `frontend-web` `23:07:28.924Z`, staging `backend` `23:07:34.660Z`, development `backend`
`23:06:45.610Z`), and `verify-1251-ship.sh 919e1346b…` correctly answered `targets-carrying-landing: 0/3` at
02:07:36Z. So: **the D11 guard is live on `www.spotlightng.com` and not yet live on the Railway BFF** — §6 item 8's
authenticated differential can be run against www *now*, and only after the train lands against
`frontend-web-production-9259.up.railway.app`. Neither probe is anonymous: the POST sits behind
`assertAdminPermission(…, 'votes:manage')`, so an unauthenticated call answers 401 on the old build and the new one
alike, which is why the blob + build-identity proof above is the substitute until an admin token is used.

**Regression sweep of the newly shipped cPanel build, 02:18:18Z — no rail moved.** Because `www.spotlightng.com`
deployed 18 minutes *before* the Railway side, it was the live domain that carried the new code alone, so the whole
anonymous payment surface was re-run against it: `bash scripts/prod-payment-recheck.sh`, exit 0, 66 lines of output.
Every verdict is unchanged from §7.5/§7.6 — restaurant and estate `initiate`/`status` **401** on Go, www and the
Railway BFF; the seven CAC rails **401** with the four invented sub-paths **404** (D10's mounting differential intact,
and `registry/entity` still GET-only); the webhook split **www 401 `invalid signature`** vs **Railway BFF 500
`signature verification unavailable`**, which is D7 re-confirmed rather than fixed; `GET /api/v1/public/build` on both
Go and the www proxy still `9cd0db709…` with `uptime_seconds: 10920`, i.e. the **Go plane has not restarted at all**
and the two frontends diverged without the API doing anything; and the contest payload still serves
`paidVotingEnabled=True`, `paymentProvider='paystack'`, `contestantCount=0` with the three active packages
(₦1,000 / ₦5,000 / ₦10,000) and `paid/initiate` on a real id answering **404 `Contestant not found`** on both hosts.
So the D11 build is on the customer domain **without a single changed answer on any money rail**, which is the
expected result for a boundary validation added ahead of an upsert. What this sweep still cannot do is name the
frontend build: `frontend-web` has no `/api/v1/public/build` twin, which is the gap the residuals list already
carries — the guard's presence there is proved from the mirror's blob and the deploy lane's own probe, not from the
served site.

### 7.8 The parked Monnify variables, read **by name** on all six Railway targets — and the typo that made the rail dead before it was removed (02:34Z)

Row 15's residual and §6.8's owner loop both rested on the masked **value**-class read at ~00:49Z (§7.4). This is an
independent re-read that prints no values at all: `railway variable list --json | jq 'keys[]'`, once per target, and
each line below also prints the **total key count** for that target so a `0` cannot be a failed read pretending to be
an answer.

| target (`-e` / `-s`) | keys in the store | `MONNIFY_*` | names |
|---|---|---|---|
| development / backend | 80 | **0** | — |
| development / frontend-web | 26 | **0** | — |
| staging / backend | 144 | 4 | `MONNIFY_API_KEY` `MONNIFY_BASE_URL` `MONNIFY_SECCRET_KEY` `MONNIFY_WALLET_ACCOUNT_NUMBER` |
| staging / frontend-web | 100 | 4 | same four |
| production / backend | 134 | 4 | same four |
| production / frontend-web | 103 | 4 | same four |

Two things it settles, and one harness trap it re-confirms.

**§6.8 is still outstanding, and its scope is now exact.** Four names on four targets — production and staging, backend
and frontend-web. **Development carries none**, on either service, out of 80 and 26 keys respectively. So the delete loop
must be written for two environments, not three, and the asymmetry points to how these got there: copied by hand
into the two funded environments rather than issued by a workflow, which would have seeded all three.

**The name census adds the arithmetic D8 did not have.** `git show c6cc15ed6 -- backend/internal/config/config.go`
shows the reader #1224 deleted called exactly four names — `getEnv("MONNIFY_API_KEY")`, `"MONNIFY_CONTRACT_CODE"`,
`"MONNIFY_SECRET_KEY"`, `"MONNIFY_WEBHOOK_SECRET"`. The deployed set intersects that in **one** name:

- `MONNIFY_BASE_URL` and `MONNIFY_WALLET_ACCOUNT_NUMBER` were read by nothing, ever. Pure parked config.
- `MONNIFY_SECRET_KEY` was **absent**; the store holds `MONNIFY_SECCRET_KEY`, with three C's. D8 already named the
  misspelling and §7.4's masked read already tabulated it, so this row is a re-confirmation rather than a discovery — the
  new part is the arithmetic: **the reader's four names and the store's four names share one member.**
- `MONNIFY_CONTRACT_CODE` and `MONNIFY_WEBHOOK_SECRET` were simply never set.

So the Monnify payout rail could not have been configured on production even if the mock failover had not existed — the
creds gate had one of four names to work with. That makes D8's finding a configuration fact rather than only a code-reading,
and it means the §6.8 loop has to delete `MONNIFY_SECCRET_KEY` **as spelt**: a loop written from the intended name would
report success on three no-ops and leave the real key deployed. Two `railway variable delete` invocations would be missing
and the post-check would still print `NOT SET` for the name it asked about.

The trap, again, in the shapes that cause it: `railway variable list -e production --json` without `-p`/`-s` exits
**rc 1 with 0 bytes** and prints `No service linked`, and `railway service list -p <project>` without `-e` fails with
`--environment is required when using --project`. A `grep -c MONNIFY` piped onto either prints `0` and looks like a
negative finding. Every row above therefore carries its denominator, and every one of the six reads returned rc 0.

**Also landed here, as a PR awaiting the train:** #1256 (`fix/monnify-type-split`, head `715e2a7ea`, base `919e1346b`)
removes the last Monnify-shaped thing left in the source — the single `PaymentProvider` union in
`frontend-web/src/features/voting/types.ts` that documented both `payment_provider` columns and fitted neither. It is
**open, not merged**, deliberately: merging is a main push, and §7.7's predicate says what that does to an in-flight train.

### 7.9 Asking the **data** the question §7.8 asked the config (02:48Z → 02:53Z)

§7.8 counted deployed variable *names*. The sibling question — does any **row** still name a rail this codebase cannot
execute — had been left as an owner read (§6.8). Both remote planes were then queried read-only, and the answer is that
nothing is mislabelled:

| Plane | read | result |
|---|---|---|
| production `nmseefdlliejmdbxytej` | `voting_settings` grouped by `payment_provider`, with the table's row count beside it | `paystack` = 5, `total_rows` = 5 |
| staging `wnicsubiznmishkmunsv` | same | `paystack` = 11, `total_rows` = 11 |
| production | `vote_transactions` row count, distinct providers, table existence | `total_tx=0`, `distinct_providers=0`, `table_exists=1` |
| staging | same | `total=0`, `distinct=0` |

Three things follow. The CHECK's three adapter-less names have no live carrier, so D11's write-boundary hole had never
been fallen through — it is closed before first damage, not after. `paid-vote.service.ts:102` has never stamped a wrong
rail onto a row that exists, because no rows exist: **production has not recorded a single paid vote**, which is the data
half of why §6.2 is still the binding residual and not merely a config gap. And #1256's extra `TransactionPaymentProvider`
members (`wallet`, `flutterwave`, `monnify`, `squad`) are justified by the *writers* its header comment names, not by
observed history — the honest wording is "a reader must accept these because code can still produce or once have produced
them", not "these values are in the table".

The census was then widened beyond those two columns, on production: every `text`/`varchar` column in `public` whose name
matches `%provider%`, `%rail%`, `%gateway%` or `%channel%` was scanned for the four rail words. **147 columns, 221
column-row visits** (the sum of `count(*)` over the scanned columns, so a table contributes once per scanned column),
**and the hits are `monnify` 0, `flutterwave` 0, `squad` 0, `paystack` 5** — those 5 being precisely the
`voting_settings` rows above, so no other table in the production schema mentions any rail at all. The scope limit is the
column-name filter: a rail word stored inside a JSONB document (the `form_data` shape) or in a differently-named column
would not appear here.

```bash
# production, without ever printing the secret. The pooler USERNAME carries the project ref, which is how the
# read proves it hit prod rather than staging — the host is identical for both.
URL=$(railway variable list -p e7dca861-3667-4d9a-8090-6d2f4d179ec2 -e production -s backend --json | jq -r .DATABASE_URL)
python3 -c 'import urllib.parse as u,sys;p=u.urlparse(sys.argv[1]);print(p.username,p.hostname)' "$URL"
#   postgres.nmseefdlliejmdbxytej aws-0-eu-north-1.pooler.supabase.com
PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=240000' psql "$URL" -Atq -c "
  SELECT coalesce(payment_provider,'<null>') AS provider, count(*) AS rows,
         (SELECT count(*) FROM voting_settings) AS total_rows
  FROM voting_settings GROUP BY 1 ORDER BY 2 DESC;"
# staging takes no connection string at all — the linked project IS staging (`supabase projects list` marks it ●, and
# §7.3 already recorded that `--linked` resolves through the staging pool), and `db query` goes through the Management API:
supabase db query --linked -o csv --agent=no \
  "SELECT coalesce(payment_provider,'<null>') p, count(*) FROM voting_settings GROUP BY 1;"
```

Two harness facts from this, both of the "silently looks like a negative" family:

- `supabase db query` **2.98.1 has no `--project-ref`**. Passing one prints its own usage block on stdout and exits
  **rc 0**, so a scripted `--project-ref <prod>` reads as "query ran, returned nothing". Switch planes by changing the
  connection (Railway's `DATABASE_URL` for production, `--linked` for staging), and assert on output bytes, not rc.
- `GROUP BY` over an empty table emits **zero rows**. The first `vote_transactions` attempt printed nothing at all, which
  is the same shape as a failed query; only the second attempt, which carried a scalar subquery in the projection, turned
  that blank into a measurement — `total_tx=0|distinct_providers=0|table_exists=1`. Every "no such value exists" claim in
  this section therefore prints its denominator in the same statement, exactly as §7.8's six config reads each printed
  their key count.

### 7.10 `919e1346b` cleared the gate and shipped to all three environments; the board was re-run 90 seconds later (02:54Z → 02:58Z)

Train `47247584334` — the one §7.7 watched get superseded twice — finished `completed/success` with **22/22 jobs
success, 0 red**, and its reporting job (`release outcome (per environment)`, job `144780427111`) annotated at
02:54:31Z:

```
919e1346b verdict=proceed development=shipped staging=shipped production=shipped
```

The per-destination proof §7.7 set up ran as a before/after pair, and only two of its three hops actually moved:

| Hop | 02:41:54Z (baseline) | 02:55:54Z (after) | reading |
|---|---|---|---|
| (a) mirror `paymax2022/spotlight-latest` blobs | both D11 paths `MATCH` | both still `MATCH` | **no-op** — hop 1 had already carried `37c3ded07` at 02:00:27Z, and this train changed neither file. Confirmatory, not new evidence |
| (b) Railway deployments, 9 services × 3 envs | 0 of 9 pointed at the sha | **9 of 9** newest row = the full sha, `matched=1/3` | one deploy each, no churn |
| (c) Go binary identity | `9cd0db709`, uptime 12365 s | `919e1346bb13001c017164fae1e6532b7d45c33c`, `source: ldflags`, `started_at 02:53:48Z`, uptime 155 s — on `backend-production-1b33d` **and** `www.spotlightng.com` | production really runs `main`, which is what the `prod-frontend-runs-main-backend-runs-prod` fix was for |

`matched=1/3` is the denominator, and it is the part that used to be ambiguous: the earlier label printed the literal
word `OURSHA` beside a row count, so "3 rows" read as though three deploys matched when the projection had only tested
the first. Railway's `meta.cliMessage` carries the **full** sha, so the comparison must be a 9-char `startswith`, not
equality against a short sha — `==` answers 0/3 on every service and looks exactly like "nothing deployed".

`scripts/prod-payment-recheck.sh` then ran against the new build (02:57:36Z → 02:58:11Z): **31 OK assertions, 0
failures**, with the two residuals reproduced rather than assumed.

- **§6.3 / D7 is still open and is now the only 500-class answer on the board.** `WWW /api/webhooks/paystack` →
  **401** `invalid signature` (key present) while `RAILWAY /api/webhooks/paystack` → **500** `signature verification
  unavailable` (key absent) — same body shape, different code, so the differential is about `PAYSTACK_SECRET_KEY` on the
  BFF and not about the route.
- **§6.2 is still the binding residual, and it is data.** The public contest payload reads `votingType='paid'`,
  `paidVotingEnabled=True`, `paymentProvider='paystack'@votingSettings`, `currency='NGN'`, and
  **`contestantCount=0`**; `paid/initiate` with a real active package returns **404 `Contestant not found`**, which is
  the proof that the paid-voting config gate *passed* (`paid-vote.service.ts:50` answers 400 first when it is closed).
  §7.9's `vote_transactions = 0` is the same fact from the other side.
- The Monnify webhook is still absent on the new binary: `POST /api/webhooks/monnify/go` → **404** while
  `/api/webhooks/paystack/go` → 401 in the same run.

Nothing was merged to land this: `919e1346b` was already main's tip. #1256 and #1253 stay open until their own lanes
close, and §7.7's rule about landing while a train is mid-flight is why the code PR goes first and the docs PR only
after its verdict is read.

### 7.11 D7 narrowed to one variable name, and D9 proved without comparing a single key value (03:02Z → 03:03Z)

Both owner rows were re-read by name, then by hash — masked `railway variable list --json | jq` projections only, so no
value was ever printed, redirected, or placed in a filename.

| Target | `PAYSTACK_SECRET_KEY` | `PAYSTACK_PUBLIC_KEY` |
|---|---|---|
| production / `backend` | **`sk_live_***`**, len 48 | `pk_live_***`, sha256 `0e5acea36bc4…` |
| production / `frontend-web` | **absent** | `pk_live_***`, sha256 `7158d3b96d10…` |
| staging / `backend` | `sk_test_***`, len 48 | `pk_test_***`, sha256 `c1bc6ca61c9a…` |
| staging / `frontend-web` | `sk_test_***`, len 48 | `pk_test_***` |
| development / both services | absent | absent |

**D7 is now one command, and one trap.** The 500 `signature verification unavailable` the BFF returned at 02:58:11Z has
exactly one cause: production's `frontend-web` service has no `PAYSTACK_SECRET_KEY` while its public key *is* set. The
blast radius is wider than the one webhook that answered — that name is read by **15 runtime modules** in
`frontend-web`: `app/api/webhooks/paystack/route.ts` and `utility-handler.ts`, `instrumentation.ts`,
`src/lib/config/index.ts`, `src/lib/payments/index.ts`, `src/server/voting/payment/paystack.ts`,
`src/server/wallet/{verify,webhook,service}.ts`, `src/server/transfers/{bank,bank-webhook,bank-settle}.ts` and
`src/server/virtual-accounts/{service,webhook,reconcile}.ts` (`grep -rln` over `*.ts`: 25 files / 36 occurrences, of
which 15 are non-test). None of it is observable anonymously — the wallet and transfer routes answer **401** before
reaching the key — so the missing variable is proven by the webhook's 500 and by the config read, not by behaviour.
The trap is that the obvious shortcut is wrong: staging holds `sk_test_***`, so copying the staging value
into production would put a **test** secret behind a live integration and the webhook would then verify signatures
against the wrong account. The live secret is already deployed on production `backend`, so the owner move is to pipe it
across rather than paste it — with no `--skip-deploys`, because the running process has to restart to read it:

```bash
P=e7dca861-3667-4d9a-8090-6d2f4d179ec2
railway variable list -p $P -e production -s backend --json | jq -r .PAYSTACK_SECRET_KEY \
  | railway variable set PAYSTACK_SECRET_KEY --stdin -p $P -e production -s frontend-web
# acceptance: this flips 500 -> 401 (the same body shape, different code = key present, signature wrong)
curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  https://frontend-web-production-9259.up.railway.app/api/webhooks/paystack
```

**D9 is confirmed cryptographically instead of by eyeball.** The two production services each carry a 48-character
`pk_live_…`, and their SHA-256 prefixes differ (`0e5acea36bc4` vs `7158d3b96d10`), so they are two different Paystack
integrations rather than one key written twice. Hashing is the method worth keeping here: comparing values would have
meant printing a credential, and comparing only lengths or prefixes would have been inconclusive — a length-equality
check says "both look like Paystack keys", and a sha256 comparison says "these are or are not the same secret" without
revealing either. The consequence is unchanged from §4/D9 and is a business one, not a code one: a card charged through
the BFF lands in a different merchant account from the one the Go backend reconciles against, so the settlement
reconciliation has to be run across both integrations before §6.3 can be called closed.

### 7.12 What still *names* a rail at `715e2a7ea`, bucketed — so "Monnify removed from the codebase" can be audited (03:10Z → 03:11Z)

The removal ask was "remove Monnify from the codebase". A reader who runs `git grep -i monnify` on the head of #1256
finds hits and is right to doubt the sentence, so the three rail words were censused over non-test source and every hit
put in one of six buckets. The point of bucketing is that "gone" does not mean "zero grep hits"; it means **no adapter,
no route, no writer, no runtime branch**, and that is checkable per hit.

```bash
# from any checkout; run against the PR head, not the working tree
git grep -in -E 'monnify|flutterwave|squad' 715e2a7ea -- '*.ts' '*.tsx' '*.go' '*.yaml' '*.sql' \
  | grep -vE '(test|spec|__tests__|/tests/)'
# and the writer question, which is the one that actually matters:
git grep -n -E "(provider|Provider)[^=]{0,20}=\s*['\"](monnify|flutterwave|squad)['\"]|['\"](monnify|flutterwave|squad)['\"]\s*[,:]" \
  715e2a7ea -- '*.ts' '*.tsx' '*.go' | grep -vE '(test|spec|__tests__|/tests/|networking/|service-details/|about/page|payment-provider\.ts)'
```

The second command returned **two lines, both comments** (`transfersAdmin.ts:7`, `settings/route.ts:14`) at 03:10:53Z —
that is the load-bearing result. Its filter is disclosed rather than trusted: it drops the paths the table below accounts
for by name — `networking/`, `service-details/`, `about/page`, test/spec files, and `payment-provider.ts` itself, whose
quoted members are the **read-side** union this PR introduces and which compile away. A match surviving that filter would
therefore be a writer the table has not explained. The first command's hits divide as follows.

| Bucket | Where | Why it stays |
|---|---|---|
| Contract enums | `contracts/openapi.yaml:3575` (`provider`), `:3602` (beneficiary `provider`), plus the two twins at `contracts/transfers.openapi.yaml:139` and `:167` | They keep `[paystack, monnify]` **deliberately**, so a row persisted before 2026-12-02 is still representable. Each carries its own description: "Only paystack is routable today … the API never writes it" (`openapi.yaml:3576`) and "Legacy rows may still read monnify; the API accepts only paystack on write" (`:3602`, and the same two sentences verbatim in the transfers twin). |
| Immutable migrations | `supabase/migrations/20260602100000_universal_voting_engine.sql:39-40` (`IN ('paystack','flutterwave','monnify','squad')`), `20260819000000_transfer_bank_multiprovider.sql:38` (`IN ('paystack','monnify')`) | A migration is history, not configuration — the repo's rule is retire-never-delete, and narrowing a `CHECK` that is already applied would replay differently on every plane. §7.9 measured that **no row exercises them**, and D11 (#1251, landed `37c3ded07`) closes the write path instead. |
| Comments only | `frontend-admin/src/types/transfersAdmin.ts:6-8`, `frontend-admin/app/admin/finance/transfers/statusBadge.tsx:25-27`, `frontend-admin/src/services/transfersAdminService.ts:192-193`, `frontend-web/app/api/admin/voting/settings/route.ts:14`, and the header of `frontend-web/src/features/voting/payment-provider.ts` | No behaviour. Read what sits next to the first one: `transfersAdmin.ts:9` declares `export type TransferProvider = 'paystack';` — **one member**; `statusBadge.tsx:28` keys `PROVIDER_COLORS` as `Record<string, …>` *because* a legacy value must fall through to the neutral badge; `transfersAdminService.ts:195` lists exactly one healthy provider, `paystack`. |
| The harness that proves the absence | `scripts/prod-payment-recheck.sh:88` | `probe POST "$GO/api/webhooks/monnify/go" '{}' '… (D8: must be 404)' 404` — the name survives precisely as the **negative assertion** that the route is gone. |
| Not rails at all | `frontend-web/app/service-details/sports/page.tsx` (10 hits), `frontend-web/app/about/page.tsx:74`, `mobile-app/reactnative/src/features/connect/networking/**/api.ts`, `frontend-admin/src/services/connectNetworkAdminService.ts:61,110` | **False positives.** `Flutterwave` is an employer name in seeded job/company-profile mock data; `squad` is the English word in sports copy ("Build your squad", "Squad entry", "sample squads"). An unfiltered count over these words over-reports the removal by twenty-plus files. |
| Narrative docs | 11 markdown files: `docs/adr/ADR-011…`, `ADR-012…`, `ADR-PR276…`, `docs/audit/01-erd.md`, `PHASE-1-FINTECH-PLATFORM-AUDIT.md`, `docs/devops/production-migration-ledger.md`, `docs/full_audit.md`, `docs/qa/platform-uat/cluster-platform.md`, `docs/runbooks/SECRET-ROTATION.md`, `docs/superpowers/specs/2026-10-17-eversend…`, and this report | History and instructions. `git grep -il monnify` returns **23 files** at this head, of which these 11 are prose — which is why the denominators are printed here rather than a bare "0 hits" claim. |


So the honest closure sentence for part 3 is: at `715e2a7ea` the only payment-rail *names* left in non-test source live in
two contract schemas (as legacy-value admissions), two frozen migrations (as `CHECK` history), and comments; there is no
adapter, no registry entry, no webhook, no config field, and **no writer**. The live writers of
`vote_transactions.payment_provider` are exactly two, both re-read at 03:10:53Z — `app/api/votes/paid/wallet/route.ts:156`
and `src/server/voting-bridge/wallet-credit.ts:113`, each writing `payment_provider: 'wallet'` — plus
`paid-vote.service.ts:102`, which stamps the settings rail and can now only ever hold `paystack`.

**Correction, added at 04:20Z: the `no writer` clause was too strong.** It was scoped to
`vote_transactions.payment_provider`, and its instrument was the literal-assignment grep shown above —
`= ['\"]monnify['\"]` — which correctly found nothing. A value that arrives from a **request body** has
no literal, and the transfers API takes four of them. `POST /finance/transfers/bank` carrying
`{"provider":"monnify"}` wrote the retired rail into `bank_transfers.provider` *today*, because
migration `20260819000000` leaves `CHECK (provider IN ('paystack','monnify'))` in place and no layer
validated the field. §7.17 measures that path end to end, and #1258 closes it. The rest of this section
stands: no adapter, no registry entry, no webhook, no config field.

That lets §7.9's hedge be stated flatly instead: `TransactionPaymentProvider`'s `wallet | flutterwave | monnify | squad`
members exist **for reading pre-2026-12-02 rows**, not because code can still produce them. Two scope limits stay on the
record: **2 test files** still name the legacy rails — `frontend-web/tests/unit/voting/payment-provider-contract.spec.ts`
and `settings-contest-sync.spec.ts` — legitimately, because that is how the D11 refusal is asserted and how the mutation
proof of #1251 made 5 reds. And this census is a source-tree read: the deployed *databases* were queried separately in
§7.9, and the deployed **environment** still holds the four `MONNIFY_*` variables (§7.8) until §6.8's owner-run deletes
finish the job. Nothing in this section is a code change; #1256 is the last code PR of the arc.

### 7.13 #1256 landed as `de0d6bad6`, and the merge went through a peer train that was measurably not deploying (03:14Z → 03:16Z)

**The landing.** `MERGE=1 bash /tmp/guarded-land.sh 1256 715e2a7eacbaf7b42ebd39f13d49f77a7a13eb4c` printed
`pre: pr=1256 live_head=715e2a7ea expected=715e2a7ea base=main mergeable_state=clean files=5`, then
`required contexts on main: 14`, then two byte-identical passes over **47** check-runs with `non-green lanes: [none]`,
then `merged=true at=2026-12-04T03:15:06Z`. Squash commit **`de0d6bad6`** — *refactor(voting): one payment-provider
module; the union was wrong in both directions (#1256)*. The post-merge per-path proof is 5/5 MATCH:
`route.ts 25cf45e9a`, `payment-provider.ts 752e26143`, `types.ts 475635c7e`, `free-vote.service.ts d4caf0e51`,
`payment-provider-contract.spec.ts 8f6764d22`. The branch `fix/monnify-type-split` was left in place — commit ≠ delete.
The required set was then cross-checked by name rather than counted (03:17:53Z): all **14** contexts from
`branches/main/protection` appear among the 47 check-runs, each exactly once, all `success` — so "14/14" here is a
per-context read, not a length comparison that could hide a context that never reported.

**What moved under the PR between the gate read and the merge.** §7.11's base was `919e1346b`; at 03:00:57Z the peer
merged **#1254**, so main reached `566b1ce0f` — one file, `.github/workflows/_reusable-frontend-web.yml`, **+33 lines**
that run the Open Mic unit suite inside the frontend-web verify lane. That is a CI-only change, and it does not touch
anything #1256 edits: `git merge-tree --write-tree origin/main 715e2a7ea` returned a tree (`f4ba0badb`) with no conflict
output at 03:08:09Z.

**Why merging into an in-flight train was the right call here, said as a rule and not as a shrug.** §7.7 forbids landing
while a code train is mid-flight, because `ci.yml:86-88` is `group: ci-${{ github.workflow }}-${{ github.ref }}` with
**`cancel-in-progress: true`** — a main push cancels the running CI for the old sha, and a train cancelled between its
`deploy-*` legs leaves environments on different commits. Two measurements showed that hazard was absent at 03:14:52Z:

1. `release.yml:61-63` is `group: release-main` with **`cancel-in-progress: false`** — the release pipeline queues rather
   than dies, so the peer's release run could not be interrupted once it started deploying; and
2. its job table at that moment had **exactly one job**, `release gate (CI green for this commit)` in progress, with
   zero `deploy-*` / `migrate-*` / `smoke-*` legs expanded. Nothing had deployed, so nothing could be half-deployed.

`scripts/ci/release-gates.py` then settles the semantics rather than my guessing them: its own docstring lists
`superseded` among "the verdicts allowed to exit 0 without deploying anything", grants it only when a required check
reported cancelled **and** main's tip is a descendant of the stalled sha ("`superseded` exits 0 and deploys nothing, so
it must name its successor"), and treats a cancellation as a fast-settling condition rather than one to wait out for the
full 75-minute budget.

**Measured aftermath of my push.** `566b1ce0f` finished in 90 seconds: `CI — CLAUDE.md gates|completed|cancelled`,
`integration-verify|completed|cancelled`, and the release run `completed/success` on a **10-row** job table — the
"nothing deployed" tell — with 8 legs `completed/skipped`. Its outcome annotation, read at 03:16:56Z:
`566b1ce0f verdict=superseded development=not-attempted staging=not-attempted production=not-attempted`. So #1254's CI
change ships on `de0d6bad6`'s train instead of its own; **its own sha never deployed, and nothing was left between
commits.** Recording this is the point: my merge cost a peer run, and the honest description is that the run was
designed to be reaped, not that nothing happened.

**Baseline for the ship proof, taken at 03:16:07Z — before any leg of `de0d6bad6`'s train could deploy.**

| Hop | Read | Value at 03:16:07Z |
|---|---|---|
| (a) mirror | `paymax2022/spotlight-latest` blob vs local for the two changed source files | `route.ts 25cf45e9a` MATCH, `types.ts 475635c7e` MATCH — the sync had already run: `Spotlight Frontend Web Safe Merge` (= `sync-frontend-web.yml`) is `completed/success` for `de0d6bad6` |
| (b) Railway | `deployment list --json --limit 3` per env × service, newest commit prefix | all **nine** still `919e1346b…`, `matched=0/3` — i.e. no target had `de0d6bad6` yet |
| (c) Go binary | `/api/v1/public/build` | both hosts `{"commit":"919e1346b","started_at":"2026-12-04T02:53:48Z","uptime_seconds":1371/1372}` |

`Deploy to Namecheap cPanel (SSH)` in this repo is `completed/skipped` for `de0d6bad6`, which is expected and not a
regression: per §6.5 the cPanel host's env and bytes are written by the **mirror** repo's `deploy-cpanel.yml`, reached via
`sync-frontend-web.yml` — hop (a) above — not by this workflow.

### 7.14 The cPanel hop ships past chronically red mirror gates, and one of them cannot print a reason (03:22Z → 03:31Z)

Hop (a) in §7.13 is a **content** proof. The sentence readers infer from it — "and the
cPanel path verified it" — is a separate claim, so I read the mirror repo's own runs for
`a31ccdf63` ("merge: update frontend-web from spotlight-latest1"), the merge commit that
carried #1256's bytes:

| Mirror run in `paymax2022/spotlight-latest` | id | conclusion |
|---|---|---|
| `Deploy to Namecheap cPanel (SSH)` | 47257806705 | **success**, closed 03:18:29Z |
| `CI — CLAUDE.md gates` | 47257806614 | failure |
| `integration-verify` | 47257806732 | failure |

The bytes reached the host **while the mirror's own gates were red**, and that is not a
one-off: the previous merge `9b0f00bb3` failed the same three lanes — runs 47247645538 printed
`Money invariants (ledger / idempotency / limits)` and `OpenAPI structural validation (Redocly)` as its
failing steps, run 47247645539 printed `Migrations apply cleanly (real Postgres)`. So the red is not
caused by #1256, and `deploy-cpanel.yml` does not gate on those jobs. Failing steps, verbatim from
`/jobs` on `02d90e74e`:

- `frontend-web (regression + money + contract + tsc + lint) / verify` → step `Money invariants (ledger / idempotency / limits)`
- `openapi (validate all contracts) / validate` → step `OpenAPI structural validation (Redocly)`
- `integration-verify / verify` → step `Migrations apply cleanly (real Postgres)`

**The money step is red with no reason printed**, and that is the part which belongs to this
repo as much as the mirror. From `gh api …/actions/jobs/144789443612/logs` (58,005 bytes):

```
❯ tests/unit/wallet/account-plane.spec.ts (0 test)
⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯
⎯⎯⎯⎯⎯⎯ Unhandled Error ⎯⎯⎯⎯⎯⎯
TypeError: Map.groupBy is not a function or its return value is not iterable
  ❯ formatErrorAttempts node_modules/vitest/dist/chunks/cli-api.D6E8EtSi.js:9347:17
  ❯ DefaultReporter.printTaskErrors node_modules/vitest/dist/chunks/cli-api.D6E8EtSi.js:9321:26
##[error]Process completed with exit code 1.
```

Four measurements turn that into a cause:

1. The runner is Node `v20.20.2` (log: input `node-version: 20` at 03:16:01, then `node: v20.20.2`
   at 03:16:08). The mirror's `_reusable-frontend-web.yml:35` pins `'20'` — and **this repo's own
   `_reusable-frontend-web.yml:36` pins `'20'`**, so the crash path is ours, not mirror drift.
2. vitest's reporter calls `Map.groupBy` unconditionally. In the vitest installed in this checkout
   (`node_modules/vitest/dist/chunks/cli-api.COfZo8lK.js`, version 5.1.0), line 9184 reads
   `return [...Map.groupBy(attempts, (attempt) => attempt)]` inside `function formatErrorAttempts`.
   The lockfile-pinned build is vitest `5.1.1`, and `frontend-web/package-lock.json` is blob
   `56b241bf3` in **both** repos, so the same code runs here.
3. The masked suite fails for a reason the mirror cannot see: `account-plane.spec.ts:74` reads
   `../supabase/migrations/20261209000100_consolidate_wallet_planes.sql` — a path **outside**
   `frontend-web/`. The mirror has no such file anywhere. `GET /repos/…/git/trees/main?recursive=1`
   answers `truncated=false` with **314** entries under `supabase/migrations/` against main's **768**
   (`comm -23` over the two sorted name lists: 458 local-only), and zero paths in the whole mirror
   tree match `consolidate_wallet_planes`. Meanwhile the spec (`93cc76115`, 4,422 b) and its only
   import `src/server/wallet/account-type.ts` (`2e874e945`, 1,560 b) are byte-identical across the
   two repos — so this is a sync-scope gap, not a code difference: a `readFileSync` ENOENT inside a
   source-contract spec, which vitest reports as a suite that collected 0 tests.
4. The same `npm ci` printed `Unsupported engine` for **8** packages, including `@supabase/supabase-js`
   `2.119.2` at `required: { node: '>=22.0.0' }` — the client that reaches the money database. The CI
   Node is below its own dependency's declared floor.

**The other two lanes have their own causes, and neither is the sync scope.** Both are workflow files
the mirror has not taken, and each is proven against this repo's copy of the same file:

- `integration-verify / verify` → `Migrations apply cleanly (real Postgres)` stops inside the first
  migration: `psql:supabase/migrations/20260101000000_enable_extensions.sql:17: ERROR: extension
  "postgis" is not available`, then `##[error]Process completed with exit code 2.` (job 144789443619,
  36,750 b). That migration file **is** one of the mirror's 314, so it is not a missing-file failure.
  Its `integration-verify.yml:24` declares `image: postgres:16`; this repo deleted that `services:`
  block and starts `postgis/postgis:17-3.4` from a retried step instead (`integration-verify.yml:62`),
  and this repo's own comment at `:57-59` states the rule the mirror is breaking: "the very first
  migration … runs CREATE EXTENSION postgis, which a plain postgres image can't satisfy."
- `openapi (validate all contracts) / validate` → `OpenAPI structural validation (Redocly)` (job
  144789443818, 125,465 b) prints `❌ Validation failed with 8 errors and 2 warnings.` for
  `contracts/transfers.openapi.yaml` and `❌ Validation failed with 1 error and 6 warnings.` for
  `contracts/voting.openapi.yaml`. The mirror lints `files=(contracts/*.yaml contracts/*.yml)` wholesale
  — its `_reusable-openapi-validate.yml:23` and `:37`. This repo narrowed the same loop to a documented
  six-file whitelist on 2026-12-02 (`openapi.yaml`, `voting`, `estate`, `restaurant`, `doctor`,
  `associations`), whose header already records the size of the rest: "measured 2026-12-02 with this
  pinned CLI, 26 of the 46 yaml files under `contracts/` fail `redocly lint`". `transfers` is not in
  that set at all, and main's `voting.openapi.yaml` is a newer blob than the mirror's (`b87dd565d` vs
  `2fee3773f`), which is why the lane is green here on the very content the mirror rejects:
  `openapi (validate all contracts)` is `completed/success` in run 47257754533 at `de0d6bad6`.

So the split is one lane out of sync scope (money), two out of stale workflow files (migrations,
Redocly), and zero out of #1256.

**What this does to the claims above it.** §7.13's hop (a) stands, and is now built on the new file
rather than an edited one: at 03:23:36Z `payment-provider.ts 752e26143`,
`free-vote.service.ts d4caf0e51` and `payment-provider-contract.spec.ts 8f6764d22` each match the
mirror blob-for-blob, and the first cannot have matched anything before #1256, so the equality is not
vacuous. What hop (a) does **not** buy is verification: the cPanel leg fires off `deploy-cpanel.yml`
irrespective of the mirror's gates, which are red on both merges checked and one of them technically
unreadable. The risk this leaves in *our* lanes is not a false green — the exit code survives, the log
ends `Process completed with exit code 1` — it is a false **mystery**: if a money suite ever failed to
collect here, this section would be reading `Unhandled Error` and nothing else.

**Fixed, in a PR.** #1257 (`b1b172163`) changes that one value to `'22'` and leaves the reason as a
trailing comment so the file stays 173 lines. Node 22 is precedent in this repo —
`ci.yml:143`, `:162`, `:175` — and `docs/superpowers/plans/2026-11-15-auto-deploy-release-pipeline.md:23`
records `'20'` as that plan's action-pin convention, which #1257 deviates from on purpose. Nothing
outside `.github/` asserts on `node-version`. It **landed as `24a8968d6` at 04:13:50Z** (§7.16), and the
wait was the point: 29 rollup checks were still pending at 03:30:59Z, and landing anything on `main`
while `de0d6bad6`'s train is mid-flight cancels that CI (§7.7), so it went in only after
`MAIN-TRAIN-DONE-de0d6bad6` at 03:59:00Z. **The blast radius is one line, not five pins** — the
other Node-20 setups run no vitest, so `formatErrorAttempts` is never reached there:
`integration-verify.yml:69` sets up Node only for `Full tsc --noEmit (both frontends)` (`:186`),
`ci-optimized.yml:27,63` run `npm run lint` and `npm run type-check`, `_reusable-openapi-validate.yml:31`
runs Redocly, and `mobile-app/reactnative/.github/workflows/mobile-crypto-typecheck.yml:30` has zero test
lines in it.

**Left alone on purpose.** Three options are open and all three are the owner's call, not mine. Widening
the sync — `sync-frontend-web.yml` takes only `source/frontend-web/` (rsync into `destination/`, then
`git add -A` limited to that path), so the mirror's `supabase/` and its own `.github/workflows/` are
hand-maintained there:
carrying `supabase/` fixes the money lane, and copying this repo's `integration-verify.yml` and
`_reusable-openapi-validate.yml` across fixes the other two. Moving the mirror's own Node pin to 22, or
landing #1257 here and letting the next manual copy carry it. Or making `account-plane.spec.ts` tolerate
an absent migration — the last of which is the wrong fix, because that guard exists to fail loudly.

**Two reads that go with this section.** The anonymous board re-run at 03:20:49Z printed
`paymentProvider='paystack'@votingSettings`, `paidVotingEnabled=True`, `contestantCount=0` and
`paid/initiate real package → 404 "Contestant not found"` on both planes — identical to 02:58:11Z.
That is expected, not a miss: #1256 changes what the reader does with a **legacy** rail label, and
§7.9 found no legacy row to translate, so there is no live differential for it and its proof is the
blob table. The mid-train ship probe at 03:22:43Z still read `919e1346b` on all nine Railway targets
(`matched=0/3`) with both Go hosts at `uptime_seconds` 1762/1764, i.e. hop (b)/(c) had not moved yet.
**And the flat board read is not the wrong plane.** The chain is verifiable in the source:
`app/api/v1/contests/[id]/route.ts:3` imports `mapSettingsRow` from
`src/server/voting/free-vote.service.ts`, whose `:443` is now
`paymentProvider: toSettingsPaymentProvider(row.payment_provider)` — the same field the recheck script
prints, on the frontend-web bundle the cPanel hop deploys. So the probe does exercise #1256's new line;
it just has no legacy row to translate.

### 7.15 `de0d6bad6` shipped: the outcome line, a superseded control, and the binary flip at 03:57:12Z (03:50Z → 04:00Z)

Run **47257754582** (`Release (main → development, staging, production)`, `headSha=de0d6bad6…`, created
03:15:09Z) closed at **03:59:00Z**, and the watch on the seven main-triggered workflows settled as
`Deploy to Namecheap cPanel (SSH)` `completed/skipped` (§7.13 explains why that is correct),
`Spotlight Frontend Web Safe Merge` `success`, `CI (Zero-Billing Optimized)` `success`, `security`
`success`, `CI — CLAUDE.md gates` `success`, `integration-verify` `success`, `Release` `success`.

**The answer to "what did each environment actually get?" is the outcome job's own line**, not the
colour — `release outcome (per environment)`, job 144806829685, verbatim from its log:

```
2026-12-04T03:58:03.5080748Z   REPORT: verdict proceed
2026-12-04T03:58:03.5248021Z ##[notice]de0d6bad6 verdict=proceed development=shipped staging=shipped production=shipped
```

Read from `needs.*.result` by `scripts/ci/release-summary.sh`, so all nine legs contributed. **The
control for that line is the previous train**, which is why §7.13's probe could read `919e1346b` at
03:22:43Z and still be consistent with a green tick on #1254: run 47255964138 (head `566b1ce0f`, job
144789486718) printed

```
2026-12-04T03:16:17.3224584Z   REPORT: verdict superseded
2026-12-04T03:16:17.3450023Z ##[notice]566b1ce0f verdict=superseded development=not-attempted staging=not-attempted production=not-attempted
```

i.e. #1256 landing 71 s after that train started reaped every leg of it (§7.7), and `566b1ce0f` changed
only `_reusable-frontend-web.yml`, so the reaped content is inside `de0d6bad6`'s tree anyway.

**Leg census at 03:56:00Z**, seventeen jobs: `release gate (CI green for this commit)` plus
`deploy/migrate/smoke` for development and staging and `migrate production database` and both production
frontends all `completed/success`, with only `deploy Production (backend)` still `in_progress`. The
`Production` GitHub environment **auto-proceeded** — no leg parked in `waiting` — which is the lever
described in the production-environment gate note: the same env holds `migrate production database` and
`deploy Production`. Smoke job names carry the pre-deploy fingerprint (`smoke Staging (frontend-web,
true, 1f6167e447e07a80)`, `smoke Development (frontend-web, true, 1f6167e447e07a80)`, and
`11c53bfcc5985c73` for `frontend-admin`), and development's backend smoke runs with that flag `false`
for the known `/readyz` 503, not for anything this commit did.

**The three hops, four probes.** `de0d6bad6` was squash-landed 03:15:06Z; the mirror's merge commit
`a31ccdf63` is timestamped 03:15:29Z, 23 s later.

| Probe | hop (a) mirror blobs | hop (b) Railway newest deployment | hop (c) `/api/v1/public/build` |
|---|---|---|---|
| 03:16Z (§7.13) | two source files MATCH | nine of nine still `919e1346b`, `matched=0/3` | `919e1346b`, `started_at 02:53:48Z`, uptime 1371/1372 |
| 03:43:29Z | five paths MATCH, including the new `payment-provider.ts 752e26143` | not re-run | not re-run |
| 03:53:57Z → 03:54:31Z | five paths MATCH | **nine of nine `de0d6bad6…`, `matched=1/3`** | still `919e1346b`, uptime 3641/3643 |
| 04:00:17Z | five paths MATCH | nine of nine `de0d6bad6…`, `matched=1/3` | **both hosts `de0d6bad6`, `started_at 03:57:12Z`, uptime 177/184** |

**What that ordering buys as a rule.** Hops (b) and (c) disagreed for almost three minutes: every
Railway target already listed a `de0d6bad6` deployment at 03:54:31Z while both Go hosts were still
serving the 02:53:48Z binary. So `railway deployment list` proves a deployment was **created**, and only
`/api/v1/public/build` proves one is **running** — a ship claim built on (b) alone would have been green
four minutes early, in the same direction as run 45096552628's all-skipped success. #1256 is therefore
live on all three planes: cPanel via the mirror merge at 03:15:29Z and that repo's
`Deploy to Namecheap cPanel (SSH)` success at 03:18:29Z, the nine Railway targets per hop (b), and the
running Go binary since 03:57:12Z on both hosts per hop (c) — so §7.13's "(b)/(c) had not moved yet"
caveat is closed rather than left open.

**One limit, stated.** #1256 is a reader-side change with no anonymous differential (§7.14), so hop (c)
proves *which build is serving*, not that the normalisation altered any response. It is the blob table
plus the running build that carry the claim.

### 7.16 #1257 landed as `24a8968d6`: the wait was the gate, and the pre-merge census was lying (04:11Z → 04:22Z)

**What went in.** One line — `.github/workflows/_reusable-frontend-web.yml:36` `'20'` → `'22'` — after
the §7.14 prediction was re-read against the file one last time. The CAS guard's own record:

```
pre: pr=1257 live_head=b1b172163 expected=b1b172163 base=main mergeable_state=clean files=1
required contexts on main: 14
non-green lanes: [none]
merged=true at=2026-12-04T04:13:50Z
new main tip: 24a8968d648ef39b84710592834823fd74d0bb58
  .github/workflows/_reusable-frontend-web.yml                            MATCH 5c1fb8d99
branch left in place (no delete).
```

The head I had verified at 03:30Z was still the head at 04:13Z, which is the whole point of the CAS read:
nothing re-verified silently merged a moved tree. The wait was not ceremony — at 03:30:59Z **29** of that
PR's rollup checks were still pending, and §7.7 shows `ci.yml`'s concurrency group is
`ci-${{ github.workflow }}-${{ github.ref }}` with `cancel-in-progress: true`, i.e. ref-scoped, so a PR
push was always safe but anything landing on `main` would have cancelled `de0d6bad6`'s train mid-flight.
The landing waited for `MAIN-TRAIN-DONE-de0d6bad6` at 03:59:00Z, then for its own last lane: `verify`
(`integration-verify` run 47259762621, job 144796017865) closed **completed/success at 04:11:25Z**, two
minutes before the merge.

**The two Node pins that frontend-web CI carries — the thing §7.14's prediction did not have.** Reading
`_reusable-frontend-web.yml` proves *where* the version lives; it does not prove how many pins exist. A
completed-job log does, because the setup-node step prints its own input and its resolved toolchain:

| job | owning workflow (from the run) | log line | vitest |
|---|---|---|---|
| 144796017094 `frontend-web` | `CI (Zero-Billing Optimized)` / `ci-optimized.yml` | `with: node-version: 20` → `node: v20.20.2` | none — 0 `Test Files` summaries |
| 144796018530 `frontend-web (regression + money + contract + tsc + lint) / verify` | `CI — CLAUDE.md gates` / `ci.yml` → the reusable | `with: node-version: 22` → `node: v22.23.5` | six runs, `10/26/33/5/8/89` test files **passed** = **171 files, 1,874 tests** |
| 144796017865 `verify` | `integration-verify` / `integration-verify.yml` | `with: node-version: 20` | `tsc --noEmit` only |

So the claim "blast radius is one line, not five pins" is now log-proven, not inferred: `ci-optimized.yml`
carries its own `node-version: 20` and runs no vitest at all, so it was never going to fail on
`Map.groupBy`; `integration-verify.yml` pins 20 for a type-check-only job and still does. The one that
would have failed — and did fail at 02:58Z, §7.14 — is the reusable, and it is on 22 with **0 occurrences of
`Map.groupBy is not a function`** across a 1,237,209-byte ANSI-stripped log. Grepping an absence was only
honest because the byte count was printed first: the same job returns a *partial or empty* body while
in flight, and an absence grep over that reads as a pass (§7.12's tooling note).

**What the landing fired, and why the expensive lanes still ran.** Six workflows on `24a8968d6` at
04:22:44Z: `CI — CLAUDE.md gates` (47265022219), `integration-verify` (47265022268) and
`Release (main → development, staging, production)` (47265022272) in progress; `CI (Zero-Billing
Optimized)` (47265022305) and `security` (47265022217) already success; `Deploy to Namecheap cPanel (SSH)`
(47265022220) **skipped** — the PR touched no `frontend-web/` path, which is §7.14's mirror-scope rule
working as documented and the reason this landing does *not* need a mirror merge.

A one-line workflow change still triggered `live-DB suites (Postgres + migrations)`, and the reason is in
the ship-scope step's own text (job log of 47265022219, 04:14:08Z):

```
changed files: 1
  .github/workflows/_reusable-frontend-web.yml
module lanes:  skip ×15 (association … visitor-election)
if printf '%s\n' "$FILES" | grep -qE '^(backend/|supabase/migrations/|Makefile|scripts/ci/|[.]github/workflows/)'; then
  echo "hit=true" >> "$GITHUB_OUTPUT"
```

`[.]github/workflows/` is in the `live_db` hit list *by design*, with the comment "so a change to the
machinery exercises it, rather than shipping an unrun job" — raising a CI Node pin is exactly machinery.
Note the `::warning::could not determine changed files` string visible in that log block is the **fallback
branch being echoed as source**, not an emitted warning: the `changed files: 1` print above it proves the
`git diff --name-only $BEFORE $GITHUB_SHA` path was taken, with `BEFORE: de0d6bad6…`. Reading an echoed
`run:` block for warnings without checking which branch printed is the same trap as reading an absence
grep without a byte count.

**The control that proves the hit-list, not a blanket always-run.** The next head pushed eleven minutes
later — the docs-only commit `11a393257` on #1253 at 04:24:55Z — reads
`live-DB suites (Postgres + migrations) ~ skipped` in its own check-run census at 04:31:38Z. Same workflow,
same job, opposite verdict, and the only difference is the path prefix. So the machinery's `hit=true` is
genuinely computed from the diff, and §7.14's fear that a `.github/`-touching change "ships an unrun job" is
the inverse risk: here the gate over-runs, on purpose.

**The guard's census was wrong, and it did not affect the decision.** Both `pass 1` / `pass 2` lines
printed twelve buckets summing to 46 rows for a 47-row commit, each bucket naming one arbitrary check —
`15x CodeQL success` stood in for fifteen different lanes. The cause was mine and is a general jq trap:
the filter built strings first (`"\(.name)\t\(.conclusion // .status)"`) and then did `group_by(.[1])`,
and on a **string** `.[1]` is the byte at index 1, so the buckets were keyed by the second character of the
check name. Fixed to group over `{n, c}` objects, which makes the same head read
`rows=…; 16x skipped; 29x success; 1x in_progress` and prints a full sorted name census alongside.
**The merge decision was never resting on the display**: the safety filter is a separate expression
operating on objects — `select((.conclusion // "") | test("^(success|skipped|neutral)$") | not)` — and its
`[none]` is independently re-producible from the 47-row table printed above. Still, a gate whose *human
readout* hides names is a gate someone can talk themselves past, so it is fixed in the script rather than
annotated.

**Limit.** At 04:22:44Z the `24a8968d6` release train was still in flight, so §7.16 records the landing,
the pin and the fired set — **not** a ship claim. The Node-22 evidence is a *green lane on the PR head*,
which is the right layer for "the pin is correct" and the wrong layer for "main deployed".

**That limit closed at 04:47:13Z, and the ship claim now sits at the right layer.** Run `47265022272`
(`Release (main → development, staging, production)`, `event=push`, `head_sha=24a8968d6`, so this is the train this
landing fired) went `completed/success` at 04:47:14Z, and its `release outcome (per environment)` job
(`144826927488`, 04:47:03Z → 04:47:13Z) printed the line §7.5 treats as the durable record:

```text
2026-12-04T04:47:11.86…Z ##[notice]24a8968d6 verdict=proceed development=shipped staging=shipped production=shipped
```

So the Node-22 pin is now proven three ways: green on the PR head (`b1b172163`), green as a required context on the
merge commit, and a train that shipped all three environments from `24a8968d6` — 33 minutes from landing to
`production=shipped`. Caveat closed rather than left open.

### 7.17 "No writer" was wrong: the transfers API took the rail from the request body (04:04Z → 04:20Z)

§7.12 bucketed every *literal* that still says `monnify` and concluded the code side of the removal was
done except for enums. That conclusion had a hole, and it is the standard hole in a literal-based audit:
a value that arrives from **outside** the source tree has no literal. `POST /api/v1/finance/transfers/bank`
with `{"provider":"monnify"}` wrote the retired rail into a money table today.

**The chain, on `origin/main` as of `24a8968d6`.** Four request bodies carry the field and none of them
constrains it:

- `handler.go` `InitiateBank:135`, `InitiateBankToBank:170`, `ResolveAccount:218`, `SaveBeneficiary:261`
  — all `c.ShouldBindJSON(&req)` with no `binding:` rule on the `Provider` field of the four request structs
  (`service.go:1519`, `:1533`, `:1554`, `:1561`; the persisted row struct is `BankTransfer.Provider`, `:1501`).
- `ValidateBankTransferRequest` (`decision.go`) checks the idempotency key, amount and NUBAN shape only.
- `service.go:558` and `:881` then build the row with `Provider: strutil.Or(req.Provider, s.registry.Default())`,
  and `:564` binds that same `bt.Provider` into `insertBT` (`:542`) — a caller-supplied string, verbatim, into
  `bank_transfers.provider`. The caller's raw field goes one step further still: `:584` passes `req.Provider`
  into `initiatePayoutLeg` as the *preferred rail* for the actual disbursement.
- Gin does not enforce OpenAPI. And the contract *did* say no: `transfers.openapi.yaml:106, 122, 177, 185`
  and `openapi.yaml:3544, 3559, 3607` all declare request-side `enum: [paystack]`, while the response
  descriptions assert "the API accepts only paystack on write" and "the API never writes it"
  (`openapi.yaml:3576`, `:3602`). The spec was right; the code ignored it.
- The database half-agreed with the code, not the spec:
  `20260819000000_transfer_bank_multiprovider.sql:36-39` adds
  `CHECK (provider IN ('paystack','monnify'))` to `bank_transfers` — the retired rail is an *allowed
  value* — and `:61` adds `provider TEXT NOT NULL DEFAULT 'paystack'` to `bank_transfer_recipients` with
  **no CHECK at all**, so `flutterwave` or `squad` pass there too.

**The other two writers of that same column are innocent, which is what localises the defect.**
`service.go:798` and `:801` also write `bank_transfer_recipients.provider`, but from `result.Provider` —
the adapter's own `Name()` (`disbursement/registry.go:251` delegates to the real provider) — so the value is
adapter-owned, exactly like `virtual_accounts.provider` in scorecard row 22. Only `SaveBeneficiary`
(INSERT at `service_ext.go:194`) persists a name the caller typed. That asymmetry is why the guard belongs
at the four request entry points and nowhere else.

**No first-party caller sends the field, so the 400 cannot break a client.** Census, not assumption:
`mobile-app/reactnative/src/api/beneficiaries.api.ts:91` posts
`bank_code/account_number/amount_kobo/narration/save_beneficiary/pin` with **no** `provider`;
`frontend-web/app/api/v1/transfers/bank/route.ts` passes none (0 hits for the word); the seven
`provider: 'paystack'` strings in `frontend-admin/src/services/transfersAdminService.ts:52-195` are
`FIXTURE_TRANSFERS` mock rows, not bodies. An exact-match guard therefore refuses only names the platform
does not run.

**The audit closes over the whole package, so four is the complete set.** Every `ShouldBindJSON` in
`handler.go` was read, not sampled: the other binds (`:99` `InitiatePaymax`, `:322` `SetPin`, `:345`
`VerifyPin`, plus the list reads) carry no provider field. The remaining writers of the two columns are all
code-owned — `source_type` is `string(SourceWallet)`/`string(SourceBank)` (`service.go:557`, `:880`), the
recipients mirror writes take `result.Provider` (`:798`, `:801`), and `AdminProviderHealth` iterates
`s.registry.Names()` (`admin.go:218`) rather than a request. So the four guarded entry points are the whole
caller-reachable surface; nothing in this class is left open.

**Why a bad value is not merely ugly.** `failoverOrder` (`disbursement/registry.go:80-92`) keeps a
preferred name only if it is registered and otherwise silently rewrites the pick to the default, and the
resolve/disburse loops then `continue` past any name the registry lacks (`:191-194`) — so a
`monnify`-labelled payout *still fires* over Paystack while the row claims a
rail that no longer exists — the label and the money diverge silently. Then
`reconcileFiredLeg` (`service.go:694-696` on main) refuses to re-fire or verify any transfer whose stored
rail is unregistered, so the row wedges at `provider_initiated` pending manual reconciliation. A caller who
pins a retired rail gets the money moved **and** the accounting stuck.

**Fixed in #1258** (`fix/transfers-provider-guard` @ `2968bb401`, 4 files +259/−1): a pure predicate
`ProviderIsRoutable(registered, preferred)` in `decision.go` — `""` means "no preference, route the
default", so the guard cannot break the untuned client path — wired at all four entry points *before* any
DB or provider call, returning a new `ErrUnknownProvider` sentinel mapped to **400** and code
`unknown_provider`. `SaveBeneficiary` is guarded before `prov := strutil.Or(...)` because that column is
the one with no CHECK. Test-first, and both pre-fix reds are the reachability proof, not a style choice:

```
panic: runtime error: invalid memory address or nil pointer dereference
    spotlight/backend/internal/finance/transfers.(*Service).InitiateBankTransfer
        .../transfers-provider-guard/backend/internal/finance/transfers/service.go:434 +0x9d8
```

— a `nil` pool reached the idempotency query, i.e. the request body's `provider` got that far with zero
validation. And on the beneficiaries path the same suite read `404 transfers: invalid account` where the
contract promises `400`: a malformed *request* was being answered as a lookup that found nothing. Post-fix
the suite passes, and it also carries an anti-blanket-refusal case (`flutterwave` refused *and* a registered
rail still reaching `ResolveAccountFailover`, with a call counter asserting the provider was **not**
invoked for refused rails) so the guard cannot silently become "reject everything".

**Limits, stated.** (i) Not exercised against a live database — nothing is listening on 5432/54322 on this
machine at 04:16Z, so "the row is written" rests on the INSERT's argv (`bt.Provider` ← `strutil.Or`) plus
the pre-fix panic reaching `service.go:434`, not on a `SELECT` that returned a `monnify` row. (ii) Applying
§7.12's own D11 lesson: I did **not** POST a money mutation to production to prove this. `api.spotlightng.com`
answers `401` on the mounted transfers group, which proves the route exists and nothing about whether a
labelled row can be created — inside a mounted Gin group every invented sub-path also answers `401`, so
this defect is unprovable by anonymous differential and is proven from source + test instead. (iii) Existing
rows are untouched: `bank_transfers.provider` may still legitimately hold `monnify` from before the rail was
retired, which is what the response-side enums admit. #1258 closes the **write**, which is what the
contracts already promised.

### 7.18 The retired rails are gone from `main` and still on `prod`, and a manual lane will ship either (04:36Z → 04:45Z)

Row 23 says "Monnify deleted", and on `main` that is true **of anything that could execute the rail**: the rule the
guard now uses (four retired paths + four wiring call shapes) reads **0 paths, 0 retired wiring lines** at
`origin/main`. The *word* census there was 0 files when I first ran it and is **2** as of `45a9a181f` — #1258's own
rejection test plus one comment — which is why the counts below are labelled by what they measure. Done from the
repository root, that is the whole census. Done from `backend/` with
`-- 'backend/**/*.go'` it returns *nothing for either branch*, because a pathspec is cwd-relative and that form
looked for `backend/backend/**` — so the first number I read was `prod: 0`, and it was the same false negative as
D12's `sed` and #1209's third `grep`. Corrected, `origin/prod` returns **15 files**:
`internal/provider/monnify/monnify.go` and its test, `internal/app/finance_routes.go` (import `:77`; the registry
entry `disbursement.NewLive("monnify", monnifyDisb)` at `:272-279`; the webhook mount `POST
/api/webhooks/monnify/go` at `:941-950`), `internal/config/config.go` (five `Monnify*` fields at `:135-140`, read
from env at `:905-909`, plus a validation rule at `:1260-1261`), and `internal/webhooks/webhooks.go:79-86` (a real
`MonnifyHandler` type and constructor). **Classified, not just counted — the buckets are 5 / 5 / 5.** Five execute or
configure: `provider/monnify/monnify.go` (the adapter), `finance_routes.go` (registry entry + webhook mount),
`config.go` (fields, env reads, the `MONNIFY_SECRET_KEY` rule), `webhooks.go:79-86`, `backend/.env.example:237-241`
(the five variables, still advertised). Five are tests: `provider/monnify/monnify_test.go`, `config/validate_test.go:67`
(a fixture secret), `finance/transfers/atomicity_live_db_test.go:73` (a comment on the `CHECK ('paystack','monnify')`
clause), `config/env_parity_test.go:28-38` — which does **not** reject the rail, it asserts that a `monnify` default
*still requires* `MONNIFY_SECRET_KEY`, so it locks the rail in as supported — and `disbursement/registry_test.go`,
whose table at `:15-27` uses `{"paystack","monnify"}` as the two live names and at `:27` pins the exact
`unknown preferred falls back to default` behaviour that row 24 and #1258 exist to stop. Five are comments only:
`interfaces.go:75,94`, `disbursement/registry.go:3`, `maplerad/maplerad.go:646`, `restaurant/payout.go:765`,
`restaurant/service.go:280`. I checked those last two because my first draft claimed restaurant "still names the
retired rail in the module §3 is about"; both hits are doc comments listing example providers, so that claim is
withdrawn — and so is my first draft's 6/4/5 split, which is why the buckets are enumerated rather than asserted.
It does not weaken the finding: on that lineage the app still **registers** `"monnify"` in the disbursement registry
and **serves** `POST /api/webhooks/monnify/go`.

**The word census runs across three planes, and the frontend half is why the gate cannot be a word grep** (05:10Z,
`git grep -il monnify <ref> -- <dir>`, file counts):

| ref | `backend/` | `frontend-web/` | `frontend-admin/` | `mobile-app/` |
| --- | --- | --- | --- | --- |
| `origin/main` at `45a9a181f` (#1258 landed 05:09Z) | **2** | 4 | 3 | 0 |
| `origin/main` at `45a9a181f^` (the same ref when §7.18 was first written) | **0** | 4 | 3 | 0 |
| `origin/prod` | 15 | 1 | 5 | 0 |
| `f3407986d`, `1002ec24e` (the lane's two successful production uploads) | 17 | 1 | 5 | 0 |
| `b9c21b534` (the commit that automated production deploys) | 15 | 1 | 5 | 0 |

Main's backend count moved from 0 to 2 **because of the fix this report asked for**: #1258 added
`transfers/provider_guard_test.go`, whose `retiredRails = []string{"monnify", "flutterwave", "squad"}` (`:83`) and two
`want ErrUnknownProvider` cases (`:186`, `:197`) exist to assert the value is *rejected*, plus one comment at
`transfers/decision.go:78` describing the CHECK that still admits it. So the honest sentence is not "no file on main
mentions Monnify" — it is "no file on main can *execute* it": the guard's rule (four retired paths + four wiring call
shapes) reads **0 paths, 0 wiring** at `origin/main`, and that rule is what the table above is evidence for, not a
contradiction of.

On the frontend planes the name survives on **both** lineages and on main it survives *on purpose*:
`frontend-web/src/features/voting/payment-provider.ts:41` keeps `| 'monnify'` in the union under a comment that says
"Read only — legacy rows… can still hold `'monnify'`" (`:34`, `:46`), `frontend-admin` renders it through a badge keyed
by string for the same reason (`transfers/statusBadge.tsx:25`), and `tests/unit/voting/payment-provider-contract.spec.ts:68`
is a guard asserting `'monnify'` never reaches the settings payload. Prod's extra admin hits are `provider: 'monnify'`
inside **fixture arrays** (`transfersAdminService.ts:72,115,157,195`) and one filter `<select>`
(`app/admin/finance/transfers/page.tsx:21`, rendered at `:91`) — I read the call sites, and none of them builds a
payout request, which is the distinction that made me withdraw the restaurant wording above. The consequence for the
gate is stated in the next-but-one paragraph: a content rule cannot separate "displays a legacy value" from "ships a
dead rail" on the frontend, so #1259 enforces on `service=backend` and reports elsewhere.

**`prod` is a two-month-old lineage, and the divergence is exactly the arc of this report.** merge-base
`f41feb2bd` (2026-10-15T20:05:49+01:00), main ahead by **1,060** commits, prod ahead by **20**, prod tip
`0ac591e65` (2026-11-21). `git ls-tree` diffed path-set-wise gives **16 files under `backend/` that exist on `prod`
and not on `main`**: 12 maplerad, 2 monnify, and two tests. the `WHY NOT REUSE release.yml` header comment of `.github/workflows/ops-railway-upload.yml`
describes that set as "13 files … including all of `backend/internal/finance/maplerad/`,
`backend/internal/orchestration/adapters/maplerad.go` and `backend/internal/provider/maplerad/`" and calls it "the
lineage production actually runs". The paths are real — they are on `prod` — and the count is three short; the
stale half of the sentence is **which lineage production runs.**

**Production runs `main`, which is what makes this a latent defect rather than a live one.**
`release.yml` triggers on `push: branches: [main]`, resolves its SHA from `refs/heads/main` (`:98-113`), and its
production legs are `migrate production database` (`:495`) and `environment: production` (`:521`) — so the ship
path can only ever name a main commit, and every `release outcome` row in §7.15/§7.16 is a main SHA on the
production Railway environment. Of the 55 workflow files on `main`, **exactly one** mentions the branch, and it is
the lane built to deploy it: `deploy-railway-action.yml:99` maps `production) expected=refs/heads/prod`. That lane
is dark only while a variable stays unset — `if: … vars.RAILWAY_ACTION_DEPLOY_ENABLED == 'true'` (`:82-85`) — and
`GET /actions/variables/RAILWAY_ACTION_DEPLOY_ENABLED` answers **404**, i.e. the variable does not exist rather than
being `false`. The file documents its own re-arming command at `:39`
(`gh variable set RAILWAY_ACTION_DEPLOY_ENABLED --body true`). So one repo variable, from a line in a comment,
switches production onto a lineage that still contains Monnify.

**The one door is `ops-railway-upload.yml`, and it has no lineage check.** It is `workflow_dispatch`, takes a
required `inputs.sha` whose only validation is a 40-character length test inside the step
`Refuse a mismatched confirmation instead of silently skipping`, then does
`actions/checkout@v4 / ref: ${{ inputs.sha }}` in the step `Check out the tree that will be uploaded` and
`railway up`s whatever that tree is, gated only by the job's own
`if: inputs.confirm == format('UPLOAD-{0}-{1}', …)`. Grepping that file for `is-ancestor`, `--contains`, or
`refs/heads/main` returns **no matches**: the lane that exists to work around Railway's upload failures will
deploy a `prod`-lineage SHA — Monnify adapter, `NewLive("monnify", …)` registry entry and all — straight to
production, on a typo in a text field.
(Step names, not line numbers, because #1259 inserts an input above every one of them.)

**And the obvious guard is wrong, which is the part worth writing down.** The natural patch is "refuse any SHA that
is not an ancestor of `main`". I tested that against the lane's own recorded use, and it fails: the last two
*successful* production uploads are run `45178191329` (`frontend-web -> production @ f3407986d…`) and
`45022257571` (`frontend-web -> production @ 1002ec24e…`), and `git merge-base --is-ancestor` exits **non-zero for
both**, because the 2026-11-30 history purge orphaned every pre-purge SHA even where the content is on `main` under
a new hash (§ history-purge note). An ancestry guard would have blocked the two runs this lane was actually used
for, and the operator would have been told the rollback they need is off-lineage. The property that matters is not
*where the commit is reachable from* but *what the tree contains* — so the guard belongs on the payload, and it is
now filed rather than sketched: **PR #1259** (`ci/ops-upload-retired-rail-guard`, opened at `346fdadcd`, head now `5efd0b3cd` after the scope fix below; it merged as `101b730ea` at 08:51:22Z, which is what the §6.1 shortlist and row 25 now refer to).

**Filing it changed the design, because a bare refusal is also wrong.** I ran the path rule over the lane's real
rollback targets before writing the step, and the trees that must stay shippable are exactly the ones that fail it:
`f3407986d` (2026-11-23) carries **1 retired path + 2 wiring lines**, `b9c21b534` (2026-11-21, the commit that
automated production deploys) **4 paths + 3 wiring lines**, `origin/prod` **4 + 3**, `origin/main` **0 + 0**. Those
first three are *main-lineage* commits — the Monnify removal is 2026-12-02 — so a guard that simply refuses would
make every pre-December main SHA unshippable and defeat the lane's stated purpose, which is rollback. Hence: refuse
for **production only**, with `allow_pre_removal_tree` (a second, typed input, default false) turning the refusal
into a `::warning::` that prints the count, and a value other than the literal `true` refusing to open the door.
Non-production environments audit and warn but never fail, so staging/development rollbacks are untouched.

Two more things came out of implementing rather than proposing. The lane already parks its harness outside the
payload (`/tmp/ops-ci`) and names every file it will call, so the guard lives in `scripts/ci/retired-rail-guard.sh`
and joins that name list — a heredoc in the YAML would have made the lane depend on the ref it was dispatched from.
And path existence alone is not enough: `finance_routes.go` exists on **both** lineages, so a tree can delete the
adapter and keep `disbursement.NewLive("monnify", …)`. The guard therefore also greps `backend/internal/app` for
the four call shapes (`disbursement.NewLive("monnify"|webhooks.NewMonnifyHandler|…maplerad…`), and that second rule
is what caught my own mistake — the first regex left `(` unescaped, which under `grep -E` is an unbalanced-paren
**error**, not a non-match, so it printed `0 retired wiring line(s)` over a tree that contains the literal
(`disbursement.NewLive("monnify", monnifyDisb)` at `finance_routes.go:282` on `f3407986d` / `1002ec24e`, `:279` on
`origin/prod` and `b9c21b534`). `if ! cmd; then rc=$?` then read the negation's `0` instead of grep's `2` and the error path
was dead code. Both halves are now pinned by mutation: breaking the regex must exit **2**, and deleting the monnify
path entry must flip the fixture tree to **clean** — 27 checks in `scripts/ci/test-retired-rail-guard.sh`, wired into
the required `hygiene (client secrets + live-DB test gate + migration versions)` lane.

**And draft 1 refused the lane's own two successful production uploads — a false positive, caught only by testing the
guard against the history it was written for.** Those runs are `frontend-web -> production`, and the guard did not ask
which service was being uploaded. `railway up "$SERVICE" --path-as-root --no-gitignore` ships one directory, so the
monnify adapter sitting in `f3407986d`'s `backend/` could never reach Railway — yet the guard refused it, and an
operator who had to tick an override to get past a refusal they did not need would learn to tick it always, which is
how a gate becomes decoration. `5efd0b3cd` adds `--service`, taken from the typed `inputs.service`, and the matrix is
now (the guard's own command, run from inside each extracted tree):

| tree | `--service frontend-web` | `--service backend` |
| --- | --- | --- |
| `f3407986d`, `1002ec24e` (1 path, 2 wiring) | rc **0**, named `::warning::` | rc **1** unless `allow_pre_removal_tree=true` |
| `origin/prod` (4 paths, 3 wiring) | rc **0**, named `::warning::` | rc **1** unless overridden |
| `origin/main` (0, 0) | rc **0**, clean | rc **0**, clean |
| `--service frontend-webx` | rc **2** — a typo must not disable the gate | |
| `--service` omitted | treated as backend (fail closed) | |

Enforcing only on the backend upload is not a weakening; it is the only defensible rule, for the reason the table
above gives: main *itself* carries the name on the frontend planes as read-side typing, so any content rule strict
enough to bite there would refuse main tip and stop the normal path. That is also why the out-of-scope branch prints
a warning naming the counts instead of exiting quietly — the operator should still learn that the lineage they picked
has a dead Go rail in it. The pin test is now **27 checks, 0 failures**: section 9 asserts the pair above, including
the two real rollback trees, and section 10 deletes the scope branch and requires the `frontend-web` refusal to come
back, so section 9 is proven to test that branch rather than something incidental.

**Limits, stated.** (i) My first "no lane deploys `prod`" was a broken probe, not a census: the loop ran
`git show origin/main:.github/workflows/$f` on `git ls-tree --name-only` output that already included the directory,
so it produced 55 `fatal: path … does not exist` lines and no matches, which reads identically to a true negative —
the same failure shape as the pathspec above. The corrected `git grep` is what found `deploy-railway-action.yml:99`.
(ii) "The `prod` branch may still be load-bearing in Railway itself" — **withdrawn; §7.19 measures it.** What the
claimed was that `railway` access here reads variables and not service source, so "CI does not deploy `prod`" was
proven from the workflows only. The claim about the tooling was false: `railway service list --json` does report
`source`, and measured at 05:24Z it is `null` on all three production app services, while the same account's
`remarkable-determination` project reports `source.repo` populated — so production has no branch trigger to worry
about, and the two independent arguments (workflow triggers, Railway sources) now agree instead of one being
unavailable. The limit that *remains* is narrower: the branch **filter** on the connected `staging` and `staging-Old`
environments is not exposed by this surface, so §7.19 reasons from deployed commits rather than from filter config. (iii) I **did** open a
PR against that lane (#1259), which reverses what this paragraph said when I first wrote it — my reason for staying
out of it was that a fail-closed change could block a rollback a human needs at 3 a.m., and measuring the lane's own
rollback targets showed that objection was correct about the *bare* refusal, not about the guard: hence the
`allow_pre_removal_tree` override and production-only scope. What stays owner-side is the **merge**, because I cannot
exercise `railway up` from here and the lane is the emergency door. (iv) The maplerad half is the same finding with a different rail: `ADR-PR884-remove-maplerad.md`
is on `prod` too, so that retirement never reached that lineage either. (v) `prod..main` file counts are path-set
deltas, not content deltas; the maplerad/monnify paths listed above are absent from `main` as *paths*, which is the
claim being made.

### 7.19 The Railway control plane answers §6.11(a) — production has no Git source at all, and the commit serving it is a main SHA (05:22Z → 05:36Z)

This report said twice that I could not ask Railway what it deploys: §6.11(a), "this session's `railway` access
reads variables, not service config, so I cannot", and §7.18 Limits (ii), "…reads variables, not service source,
so 'CI does not deploy it' is proven from the workflows and not from Railway's config". **Both were wrong, and both
were wrong for the same reason: I had only tried `railway variable list`.** `railway service list --json` reports
each service instance's **`source`**, and `railway api` is a plain GraphQL client on the same API. Re-run
05:22–05:36Z, read-only (`project list`, one `project { environments }` query, `service list`, and
`deployment(id:…) { meta }`), `railway` 5.71.0, account `spec.ng@gmail.com`. No `variable list` was called, so no
secret was in scope, and nothing was written.

**Every project this account can see, and what is wired to a repository.** `railway project list` returns four:

| project | environments | production services, as `name:source` |
|---|---|---|
| `spotlight-platform` `e7dca861-3667-4d9a-8090-6d2f4d179ec2` | staging, development, staging-Old, production | `backend:null` `frontend-admin:null` `frontend-web:null` `Redis:image` |
| `Spotlight-Latest` `7e3a8970-d23c-41ee-a7bb-6e8b44900b28` | Staging, production | `Redis-BpEl:image` and nothing else; last deployed 2026-11-02 |
| `remarkable-determination` `e0b75c1d-6e61-4cae-bf80-9db652d0883e` | production | `Egress:repo=gridalpha/livekit-railway` `LiveKit:repo=gridalpha/livekit-railway` `Redis:image` |
| `courteous-reprieve` `bfdf1339-80dd-475d-a204-11046ac979e2` | production, staging | `No services found in environment 'production'` |

Row three is the control that makes row one mean anything: **`source` is populated when a service really is
repo-connected**, so the three `null`s on the app's production environment are a fact about those services and not
an artifact of what the CLI prints. (That repo is not this codebase; it is a LiveKit egress service.) Row two is the
Redis-only project §7.2 ruled out when it pinned the three ids, and row four is empty.

**What each environment last served, read from the deployment records.** All seven app-service instances in
`spotlight-platform` name the *same* commit, in whichever meta field their transport writes:

| environment | service | last deploy (UTC) | commit field | value | `rootDirectory` |
|---|---|---|---|---|---|
| production | backend | 2026-12-04T04:43:33.842Z | `meta.cliMessage` | `24a8968d648ef39b84710592834823fd74d0bb58` | null |
| production | frontend-admin | 04:43:33.366Z | `meta.cliMessage` | same | null |
| production | frontend-web | 04:43:35.702Z | `meta.cliMessage` | same | null |
| development | all three | 04:40:30.5Z – 04:40:34.8Z | `meta.cliMessage` | same | null |
| staging | backend | 04:41:06.706Z | `meta.commitHash` | same | null |
| staging | frontend-web | 04:41:09.984Z | `meta.commitHash` | same | `frontend-web` |
| staging | frontend-admin | 04:41:10.471Z | `meta.commitHash` | same | `frontend-admin` |

That split is the mechanism §7.7 recorded for the commit *key* (`cliMessage` for `railway up`, `commitHash` for the
`serviceInstanceDeploy` ones) now confirmed a second time, and it is not guesswork: `scripts/ci/railway-deploy.sh`
documents "SHA … used as the deployment `--message`" in its own header and selects its poll result "by
`meta.cliMessage`". The `rootDirectory` column is the same field `deploy-railway-action.yml`'s re-root caveat warns
about, seen from the server side.

**The live commit is #1257's squash, and it is clean under the guard.** `24a8968d6` is §7.16's `24a8968d6`, i.e.
`refs/heads/main` at 04:13:50Z. Ancestry: an ancestor of `origin/main` **yes**, of `origin/prod` **no**; a
descendant of `c6cc15ed6` (#1224) **yes**, of `37c3ded07` (#1251) **yes**, of `de0d6bad6` (#1256) **yes**; of
`45a9a181f` (#1258) not yet — the train that carries it was still running at 05:36Z. It has since shipped: §7.20 reads
production's own process reporting `45a9a181f` from 05:56:19Z, and re-runs this audit on that exact tree with
denominators. Then, on the exact tree:

```
$ git archive 24a8968d6 backend frontend-web | tar -x -C /tmp/prod-live
$ bash scripts/ci/retired-rail-guard.sh --environment production --service backend --root /tmp/prod-live
retired-rail audit (root=/tmp/prod-live environment=production service=backend): 0 retired path(s), 0 retired wiring line(s)
retired-rail audit: clean — no monnify/maplerad adapter directory and no registry or webhook wiring   (rc 0)
```

and the identical answer for `--service frontend-web`. So the sentence this section exists to write — *the tree
production is serving right now contains no Monnify adapter and no `NewLive("monnify", …)`* — is measured on the
artifact that is serving, not inferred from `release.yml`'s trigger list.

**What that settles.** (i) §6.11(a) is answered for this account: no production service in the app project has a
source attached, so **no branch — `prod` included — can auto-deploy to production from inside Railway**. The
writers are CI's `railway up` (whose commits the `cliMessage` field names) and the manual lane, which is exactly
the set §7.18 assumed. (ii) `staging` is the only Git-connected environment for this repo, and what it serves is a
main-only commit, so its trigger filter is demonstrably not what is feeding today's deploys. (iii) D13's severity
is confirmed at the layer it was asserted at: latent, not live — with the difference that this copy of the claim
was checked rather than derived. (iv) §6.11(c) loses its precondition. It was written "Retire or re-point the
branch **only after (a)**"; (a) is now done, and the branch's only remaining consumers are the two GitHub lanes.

**What it does not settle.** (i) The *branch filter* on the two connected environments is not exposed by this
surface — `service list` answers which repo, not which branches. Everything here is therefore evidence from what
was deployed, which is stronger than a config screenshot of a filter but does not describe the filter. (ii)
`staging-Old` also has the repo connected on all three app services and has not deployed since
**2026-11-18T11:36Z** (`meta.commitHash` = `98bb394d0…`, the pre-purge #1089 head, an ancestor of neither `main`
nor `prod` today). A forgotten, still-connected environment of this repo is itself a finding worth an owner glance
— if its filter matches a live branch, a push would deploy 16-day-old code there. (iii) The census is scoped to
what `spec.ng@gmail.com` can list; a different Railway account could hold services this session cannot enumerate.

**It changed #1259 (round 3, `0e54fcf37`).** Asking "is `prod` load-bearing" is what surfaced the second door in
full: `deploy-railway-action.yml`'s `Gate - promotion branch and valid target` step maps
`production) expected=refs/heads/prod`, so the one workflow permitted to name a production target *requires* the one
branch carrying the rail — and against `git archive origin/prod backend`, this PR's own guard reads **4 retired
paths + 3 wiring lines**. #1259 therefore now runs the same audit there, positioned **before**
`Re-root the workspace at the service directory` (which copies the service dir over `/github/workspace` and deletes
the rest, so a `--root .` audit run after it would be blind), with a matching `allow_pre_removal_tree` input. That
lane stays dark — the variable is still absent and `gh run list --workflow deploy-railway-action.yml` returns zero
runs — so nothing about today's behavior changed; the step is inert until someone flips the switch. Because this
lane checks out **one** ref for both tooling and content, a dispatched tree with no
`scripts/ci/retired-rail-guard.sh` is treated as the finding it is: exit 1 on production, `::warning::` elsewhere.
The five executions of the extracted `run:` block, and the 27-check pin result, are in the PR body.

**The same access re-measures §6.8, and the delete list was short three keys.** With the source question closed I
went back over the retired-rail *variables* by name — never value, and the projector below is the whole reason that
distinction needs stating: `railway variable list --json` answers an **object of `NAME: value` pairs**, not an array
of `{name,…}` records, so the obvious `[.[].name]` prints nothing at all and reads exactly like "no Monnify keys
anywhere". The census therefore projects `keys | join(",")` and prints the total beside the match, so a broken probe
cannot be mistaken for a negative. Measured 05:38Z in `spotlight-platform`:

| environment / service | keys | retired-rail names present |
|---|---|---|
| production / backend | 134 | `MONNIFY_API_KEY` `MONNIFY_BASE_URL` `MONNIFY_SECCRET_KEY` `MONNIFY_WALLET_ACCOUNT_NUMBER` `MAPLERAD_PROD` `MAPLERAD_PUBLIC_KEY` `MAPLERAD_SECRET_KEY` |
| production / frontend-web | 103 | the same four `MONNIFY_*`, no maplerad |
| production / frontend-admin | 22 | none |
| staging / backend | 144 | four `MONNIFY_*` + `MAPLERAD_PUBLIC_KEY` `MAPLERAD_SECRET_KEY` |
| staging / frontend-web | 100 | the same four `MONNIFY_*` |
| staging / frontend-admin | 24 | none |
| development / all three | 80 · 26 · 18 | **none** |

Three things follow. §6.8's "set on production **and** staging, on both services" is confirmed, and development is
already clean, so the number of targets does not move: the loop stays the **four** (environment, service) pairs §6.8
already names, and §6.8's own "four targets, not six" scope note stands. What widens is the key list per pair,
not the pair list. The
`MAPLERAD_*` trio belongs on that list — maplerad was retired by `ADR-PR884-remove-maplerad.md`, has **0 files**
under `backend/` on `main`, and its production credentials are still parked beside the Monnify ones, which §7.18
noted as a code finding without checking the config plane. And the misspelling is real and singular: the key is
`MONNIFY_SECCRET_KEY`, and there is no correctly spelled sibling to delete by accident.

**One more names-only observation from the same dump**, because it touches parts 1 and 2 of this exercise:
production `frontend-web` carries `FEATURE_RESTAURANT_PAYSTACK_CHECKOUT_ENABLED`,
`FEATURE_TRANSPORT_PAYSTACK_CHECKOUT_ENABLED`, `FEATURE_ESTATE_DUES_PAYSTACK_CHECKOUT_ENABLED`,
`FEATURE_VOTE_BRIDGE_ENABLED` and `FEATURE_VIRTUAL_ACCOUNTS_ENABLED` as *present* names, and production `backend`
carries `PAYSTACK_SECRET_KEY` and `CAC_VAS_API_KEY`. Presence is all this method proves — the values were never
printed, and the behaviour those flags produce is what §7's live probes tested, not what this table claims.

### 7.20 The #1258 train shipped to all three environments, and not one rail on the board moved (05:09Z → 05:57Z)

§7.19 closed with the released commit still `24a8968d6` and this train's gate unresolved. It resolved with the whole
wait inside one step: **`release gate (CI green for this commit)` completed 05:47:48Z** (38 m 18 s, all
of it inside its `Wait for CI` step — the steps table read
`Set up job / checkout / Resolve the commit being released = completed:success`, `Wait for CI = in_progress`, and the
two remaining steps still `pending` at 05:43Z), because the thing it waits on is not a required lane but
`integration-verify` run `47271755494`, whose single job `verify` ran 05:09:31Z → **05:47:24Z** (37 m 53 s) and the
gate cleared 24 seconds later.

**How much of that is normal.** The only two gate durations recorded earlier in this report are §7.4's: one `release
gate` that "polled 15:48:25Z → 16:10:26Z — it waited 22 minutes for the push's own `ci.yml`", and job 143654866768
that ran 17:58:30Z → 18:03:58Z (5 m 28 s) because the lanes had already closed. So 38 m 18 s is the longest of the
three, and the variable is when the train starts relative to its own `integration-verify`, not a fixed pipeline
overhead. That is the reason a merge and its ship are never the same minute.

**The legs, in the order they actually finished** (read from `…/runs/47271755470/jobs`, which is the only endpoint that
expands an in-flight run — the run endpoint reported `jobs=0` and `.jobs` null at 05:41Z):

| leg | outcome |
|---|---|
| `release gate (CI green for this commit)` | completed/success, 05:47:48Z |
| `migrate staging database / supabase db push (staging)` | completed/success, 05:48:28Z |
| `deploy Development (frontend-admin)` | completed/success, 05:48:43Z |
| `deploy Development (frontend-web)` | completed/success, 05:49:06Z |
| `deploy Staging (frontend-admin)` | completed/success, 05:49:35Z |
| `deploy Staging (frontend-web)` | completed/success, 05:50:08Z |
| `deploy Development (backend)` | completed/success, 05:51:23Z, then `smoke Development` ×3 all success by 05:51:49Z |
| `deploy Staging (backend)` | completed/success, 05:51:56Z, then `smoke Staging` ×3 all success by 05:52:14Z |
| `migrate production database / supabase db push (production)` | completed/success, 05:52:52Z |
| `deploy Production (frontend-admin)` | completed/success, 05:53:48Z |
| `deploy Production (frontend-web)` | completed/success, 05:54:11Z |
| `deploy Production (backend)` | completed/success, 05:56:40Z, then `smoke Production` ×3 all success by 05:56:58Z |
| `release outcome (per environment)` | completed/success, and it is the only job that says what shipped: `45a9a181f verdict=proceed development=shipped staging=shipped production=shipped` (job ran 05:57:01Z → 05:57:12Z) |

Run-level: `completed/success`, **22 jobs, 0 non-success** — the projection
`.jobs[] | select(.conclusion != "success" and .conclusion != "skipped" and .conclusion != "neutral") | .name` printed
nothing. The `smoke Production` job names carry the fingerprint the gate captured *before* the deploy, and §7.5 already
measured what that value can and cannot prove: `scripts/ci/frontend-fingerprint.sh:23-29` digests the chunk names
referenced by **one URL**, so `frontend-web 1f6167e447e07a80` here is the same digest §7.5 read at 23:34:43Z — identical
across development, staging and production because all three legs are handed `/`, not because nothing changed. The
admin leg is the informative one: production prints `4ca8e2aeedb27003`, the value §7.5 recorded as the post-#1247
digest, while development prints `24219afa1c21e424` for the same commit — different host, different digest. Since
#1258 touched no `frontend-*/src/**` file, an unchanged web and admin digest is the expected result, and it is worth
exactly that much.

**The migration legs proved their own work, and #1258 owed the schema nothing.** `migrate production database` ran
`supabase db push --linked` and the step answered `Connecting to remote database...` → **`Remote database is up to
date.`**, with 0 `Applying migration` lines in the 1,268-line log. That job is the applied-migration proof, so this is
the absence measured rather than assumed, and it matches the change (#1258 is Go + tests + contracts, no migration).
One trap worth writing down, because this log has it: the workflow's `##[group] Inputs` block echoes an input named
`skip_reason: not main tip — an older supabase/migrations tree makes db push abort with remote-versions-not-found`,
which is a *message*, not a verdict — the same block says `skip_apply: false`. Grepping this log for `skip` reads as
"the apply was skipped". It was not.

**Build identity, read from the running processes, three times.** Before the flip (05:50:46Z) all three Railway
backends still served #1257's squash:

| host | 05:50:46Z | after |
|---|---|---|
| `backend-development-502c` | `24a8968d6`, started 04:43:25Z, up 4040 s | `45a9a181f`, started **05:51:12Z** |
| `backend-staging-new` | `24a8968d6`, started 04:41:31Z, up 4154 s | `45a9a181f`, started **05:51:42Z** |
| `backend-production-1b33d` | `24a8968d6`, started 04:46:30Z, up 3856 s | `45a9a181f`, started **05:56:19Z** (read 05:56:59Z, up 40 s) |
| `www.spotlightng.com` (proxied) | `24a8968d6` | `45a9a181f`, started **05:56:19Z**, up 42 s — one and the same process, since §7.4 established that both front hosts proxy `/api/v1/public/build` to the Go service, so this row pins the backend tree and says nothing about which Next build cPanel is serving |

The `started_at` field is what makes this a ship proof instead of a version string: a process that began at 05:51:12Z
cannot be the one that began at 04:43:25Z, so the redeploy happened and the new binary is the one answering.

**The board, run twice across the flip.** `bash scripts/prod-payment-recheck.sh` at 05:46:22Z (before) and at 05:57:14Z
(after), unmodified, unauthenticated, every body `{}` or a nil UUID:

- baseline verdict: **0 DIFF**, and the lines that matter for this report's four parts — restaurant, estate-dues
  initiate and status, mobility, wallet top-up, utility, virtual accounts all `401` on their correct plane;
  `GO /api/webhooks/monnify/go` → `404 No API route matches`; `RAILWAY Next /api/webhooks/paystack` → the `500
  signature verification unavailable` that is D7's evidence; production contest = `votingType='paid'`,
  `paidVotingEnabled=True`, `contestantCount=0`; paid/initiate with a **real** package id → `404 Contestant not found`,
  i.e. the config gate passed.
- post-deploy verdict, run 05:57:14Z — 55 s after the new process started: **0 DIFF**, and stronger than a matching
  count. Both captures are 66 lines with **31 `OK` assertions and 23 `401` rows** apiece, and the two differ in
  exactly two lines — the `public/build` rows, where the commit, `started_at` and uptime live, and which moved *to*
  `45a9a181f` / 05:56:19Z as expected. With those two rows dropped, `diff` prints **nothing, rc 0**. So the same
  401s on the same rails, the same `404` for `POST /api/webhooks/monnify/go`, the same `500 signature verification
  unavailable` on the Railway BFF that is D7's evidence, the same contest body (`paidVotingEnabled=True`,
  `contestantCount=0`), the same real-package `404 Contestant not found`.

The point of running it on both sides is that #1258 changed the behaviour of a money path — a caller-supplied
`provider` that used to fall back silently now answers **400 `unknown_provider`**. Nothing on this board can observe
that, because every rail it touches is refused at the bearer guard *before* the handler runs. So the honest statement
is: the board proves **no unauthenticated behaviour changed**, and the 400 itself is proven by the test suite in
`backend/internal/finance/transfers/provider_guard_test.go` (the red-first pair §7.17 records: a `panic … nil pointer`
at `service.go:434` and a `404 transfers: invalid account` before, both green after). A live 400 would need an admin
token and a real payout attempt, which is exactly the thing this report refuses to do to production.

**The guard, run against the tree that is now serving production.** Same method as §7.19, new SHA, and this time with
real denominators so a broken probe cannot masquerade as a clean audit:

```
$ git archive 45a9a181f backend frontend-web | tar -x -C /tmp/main-45a9b
  backend/*.go files: 2643      frontend-web files: 2290
$ bash scripts/ci/retired-rail-guard.sh --environment production --service backend      --root /tmp/main-45a9b
retired-rail audit (root=/tmp/main-45a9b environment=production service=backend): 0 retired path(s), 0 retired wiring line(s)
retired-rail audit: clean — no monnify/maplerad adapter directory and no registry or webhook wiring      (rc 0)
$ bash scripts/ci/retired-rail-guard.sh --environment production --service frontend-web --root /tmp/main-45a9b   (rc 0, 0 + 0)
$ git grep -il monnify 45a9a181f -- backend
45a9a181f:backend/internal/finance/transfers/decision.go            <- a comment listing example providers
45a9a181f:backend/internal/finance/transfers/provider_guard_test.go  <- #1258's own rejection test
```

**One limitation of the guard that this exercise surfaced, and why it is not a hole.** The script checks that `--root`
exists (`retired-rail-guard.sh:109`) but never that the *service* directory does: measured, a root containing only
`scripts/ci/` audits `backend` as `0 retired path(s), 0 retired wiring line(s)` with rc 0. My first run of this section
fell into exactly that — I archived `backend scripts/ci` and asked about `frontend-web`, so that audit was vacuous, and
the numbers above are the re-run with the directory actually present. It is not a ship risk, because a tree with no
service directory cannot be uploaded: `deploy-railway-action.yml` fails on its `backend/go.mod is missing` marker, and
`scripts/ci/railway-deploy.sh:195` asserts the archive subdir with `git ls-tree -d --name-only "$SHA"` before
uploading. The guard's contract is "if the code is here, refuse"; the uploader's is "if the code is not here, there is
nothing to ship". Recorded so the next reader does not mistake a 0 for a proof of existence.

**Merge to live, end to end: 46 m 55 s.** `45a9a181f` was created by the squash at 05:09:24Z; the production Go process
that reports it started at 05:56:19Z. The split is 38 m 18 s inside one job — `release gate`'s `Wait for CI`, waiting
on `integration-verify` — then 8 m 31 s for everything the pipeline actually does: the 22 jobs read as one gate, two
`db push` legs, nine deploys, nine smokes and one outcome line (`gh api …/runs/47271755470/jobs` → 22 jobs, 22
`success`, 0 `skipped`), and the container coming up (dev frontends 05:48:43Z/05:49:06Z → staging frontends 05:49:35Z/05:50:08Z
→ dev backend 05:51:23Z → staging backend 05:51:56Z → production migrate 05:52:52Z → production frontends
05:53:48Z/05:54:11Z → production backend 05:56:40Z). The number a reader should carry is the first one: on this
repository a merge is not a deploy, and the difference is the verify window, not the deploy machinery.

**That 46 m 55 s is measured the same way as #1256's, and is slower, not faster.** §7.15 anchors `de0d6bad6` on the
same two objects — squash 03:15:06Z and `/api/v1/public/build` `started_at 03:57:12Z` — which is **42 m 06 s**, 4 m 49
s under this train. Both were dominated by the gate, and both carry §7.15's caveat: Railway's deployment list proved a
deployment *created*, not *serving*, and for `de0d6bad6` the two hops disagreed for almost three minutes (03:54:31Z vs
03:57:12Z). Here they agree: the `deploy Production (backend)` leg closed at 05:56:40Z, 21 s after the process that
reports `45a9a181f` started, so the leg table and the build endpoint tell one story rather than two.

**What this settles.** Production, staging and development now run `45a9a181f`, so D12's fix — the last way any code
could still name `monnify` as a rail — is live, and the deployed production binary carries both halves of it in one
artifact: the Monnify deletion from #1256, and the refusal that makes a caller-supplied `provider` value a 400 instead
of a silent fallback. Scorecard row 24's "live on production" half is no longer pending.

**What it does not settle.** Row 25 stays ⚠️: this train ships `main`, and the exposure it guards is the `origin/prod`
*lineage*, reachable only through the two manual lanes — so the risk closed when #1259 merged as `101b730ea`
at 08:51:22Z, not when this train finished. §6.8's seven retired-rail variables are still parked (a deploy does not delete a credential). §6.11(c)'s
branch hygiene is still open. And nothing here reaches a handset: `mobile` has no CI release lane
(`vars.EAS_ENABLED` unset and no `EXPO_TOKEN`, §7.4), so every mobile change in this arc — #1234's estate-dues caller
included — still waits on the owner-run EAS release, which is §6.4 and not something a merge can ship.

### 7.21 This report landed, printed the fourth `noop_docs_only`, and caught me contradicting it in a PR body (06:19Z → 06:43Z)

**The merge.** #1253 — this branch, 33 commits, `+1,585 / −19`, one file — squash-merged as
`bfd161c27f786cf5f72db40157f1e53c8a9f95ae` at **06:36:35Z**, `mergedBy specng-patrick`. Guards, in the order they
ran: live `head.sha` equal to the reviewed `e76ebb4d9c7fb61032305b6316a2e0cc673bfec0` (CAS), 14 required contexts on
`main`, the check-run census taken **twice** and identical both times (46 rows = 30 `success` + 16 `skipped`,
`non-green lanes: [none]`), `mergeable_state: clean`, and after the write a per-path blob proof —
`docs/e2e/results/prod-payment-verification-2026-12-02.md` is `08dd9302b…` on the new `origin/main` tip, byte-identical
to the branch head, against `c90f97ffcc…` on the old one. The branch and worktree stayed; commit ≠ push ≠ merge ≠ delete.

**The train, and why it deployed nothing.** The merge fired four runs in the same second
(`gh run list --json databaseId,name,event,status,conclusion,headSha` filtered to this sha returns exactly four:
`CI (Zero-Billing Optimized)` `47282657765` `completed/success`, `Release (main → development, staging, production)`
`47282657723`, `security` `47282657706` `completed/success`, and `Deploy to Namecheap cPanel (SSH)` `47282657719`
`completed/skipped` — the last is §7.4's `paths:` claim measured rather than quoted, and the *absence* of a
`CI — CLAUDE.md gates` and an `integration-verify` row in that census of four is the same signature §7.5 recorded for
`40009be9d`). The train closed `completed/success` at 06:42:22Z with **10 job rows: 2 `success`, 8 `skipped`**.
The two that ran are the gate
and the reporter: `release gate (CI green for this commit)` job `144871758203` ran 06:36:42Z → 06:42:12Z and printed

```
### Release gate: **noop_docs_only**
- reason: no .github/workflows/ci.yml run because all 1 file(s) this commit changed sit inside its own
  paths-ignore ['**.md', 'docs/**']: `docs/e2e/results/prod-payment-verification-2026-12-02.md`.
  Nothing to build, nothing to deploy.
```

and `release outcome (per environment)` job `144874110522` (06:42:15Z → 06:42:21Z) carries

```
bfd161c27 verdict=noop_docs_only development=not-attempted staging=not-attempted production=not-attempted
```

That is the `all_docs()` arm of `scripts/ci/release-gates.py` again — the third recorded instance was this report's
own earlier landing `40009be9d` (§7.5), `3a4625f21` and `92a967e32` before it, and this is the **fourth**. Note the
shape of the 5 m 30 s gate: it never waited on `integration-verify` at all, because a docs **push** starts no
`ci.yml` run and no verify run (§7.4's history of the two `paths-ignore` edits explains why the *pull_request* side
is deliberately unfiltered). The 38 m 18 s of §7.20 is a code-train cost, not a train cost.

**Nothing restarted, proved by process identity rather than by the skip flags.** Read at 06:42:4xZ, after that close:

| host | commit | `started_at` | uptime |
|---|---|---|---|
| `backend-development-502c` | `45a9a181f` | 05:51:12Z (unchanged from §7.20) | 3,089 s |
| `backend-staging-new` | `45a9a181f` | 05:51:42Z (unchanged) | 3,059 s |
| `backend-production-1b33d` | `45a9a181f` | 05:56:19Z (unchanged) | 2,783 s |
| `www.spotlightng.com` (proxied) | `45a9a181f` | 05:56:19Z (unchanged) | 2,784 s |

Same four processes §7.20 caught starting, with their uptime digits grown and their commit still #1258's squash —
so "a docs-only merge deploys nothing" is re-measured here instead of re-asserted. One detail worth carrying: the
staging backend answers `"source":"env"` where development and production answer `"source":"ldflags"`. The commit
*value* is the same on all three, but staging takes it from the environment rather than the linker, so a
build-identity comparison across planes is comparing two injection paths as well as two binaries.

**The board, unchanged by it.** `bash scripts/prod-payment-recheck.sh` at 06:39:46Z (before the close) and 06:43Z
(after): `rc 0`, 66 lines, 31 `OK`, 23 `401` rows (24 lines contain `401`; one is the `###` legend), and
**0 `DIFF`** against its own expectation — and the after-capture differs from §7.20's 05:57:14Z capture by exactly
4 diff-lines, i.e. the same two `public/build` rows, with only `uptime_seconds` moving (55 → 2,785). Every rail
assertion is untouched, as it must be for a commit whose only added line is markdown.

**The correction this section exists for, and it is mine.** When I filed #1253 I wrote in its **PR body** that
because `release.yml` has no `paths:` filter, landing it "fires a full 22-leg release train — the three production
services redeploy identical code and their containers restart", and that the gate "will not reuse this PR's
`integration-verify`… so expect the same ~38-minute wait". Both halves are false, and §7.4 and §7.5 of the very
document I was landing refute them: the matrix legs are skipped by the `all_docs()` arm, so the train is 10 rows and
deploys nothing, and the gate is 5 m 30 s because a docs push starts no verify run to wait for. I read
`sed -n '1,70p' .github/workflows/release.yml`, saw the missing `paths:` key, and reasoned to the deploy outcome
without consulting the gate script two directories away — an inference where a measurement was available. The PR
body was rewritten from the train's own job table within the hour (a body edit requeues zero lanes, unlike the same
correction as a commit), and the claim never entered the file, so no prose in §7.1–§7.20 needs unwinding. What *did*
need unwinding was in §7.4: I had written there that "`release.yml` declares **no `concurrency:` block at all**".
It declares one, at `:61-63`, with `cancel-in-progress: false` and a comment explaining the choice. The conclusion
that sentence leaned on is unchanged — GitHub does not cancel a running train, and `superseded` remains a computed
verdict rather than a cancellation — but the mechanism was wrong, and a report that measures itself on being current
should say so in the file rather than only in a body. That sentence is corrected above, in place.

**What this settles.** The report is now the artifact on `main`, not a branch: §7.8–§7.20, scorecard rows 23–25 and
D12/D13 are the repository's record of this arc, and the `noop_docs_only` trains recorded in §7.4, §7.5, §7.21 and
§7.22 are why keeping that record current costs Actions minutes but never production churn. **What it does not settle.** Nothing that #1253 could
settle, and one name on that list has since settled by another hand: #1259 merged as `101b730ea` at 08:51:22Z, so the D13
guard is on `main` and what survives of it is §6.11(c)'s `prod` ref, not a merge decision. Still owner-side: §6.2's
enrolment, §6.3/D7's secret, §6.8's seven variables, §6.9's CAC credential, §6.4's live key and §6.7/D9's dashboard
reconciliation. Row 17 (one real charge credited) is still ⛔ not proven.

### 7.22 The correction branch printed the fifth `noop_docs_only`; the ordinal is dated, because the next docs landing would otherwise refute it (07:13Z → 07:20Z)

**The merge.** #1260 — one markdown file, `+91 / −2`, parent `bfd161c27` — squash-merged as
`868f01ff08417855e557676044665309beeb146a` at **07:13:32Z**, `mergedBy specng-patrick`, under the same guards §7.21
lists: live `head.sha` equal to the reviewed `d65b56d4b`, 14 required contexts on `main`, two identical check censuses
(46 rows = 30 `success` + 16 `skipped`, `non-green lanes: [none]`), `mergeable_state: clean`, and a per-path blob
proof. Read again independently at 07:25:06Z, twelve minutes after the write: `origin/main` answers `868f01ff0…`, and
this file's blob on that tip is `4697ec5e3a1d2b77a88adebfc7db295415f7db0f` at 292,544 bytes. Which is also why the
sentence ending §7.21 no longer says "four": a rule that fires on every `docs/**`-only landing counts four and then
makes five itself. Every ordinal below is therefore a dated observation, not a total.

**The train, stated from the run rather than predicted from it.** The push started exactly four runs —
`Release (main → development, staging, production)` `47287493225`, `CI (Zero-Billing Optimized)` `47287493146`,
`security` `47287493273`, and `Deploy to Namecheap cPanel (SSH)` `47287493246` `completed/skipped` — and the train
closed `completed/success`, first read as completed at 07:19:58Z, with **10 job rows: 2 `success`, 8 `skipped`**. The
eight skips are the six matrix legs (`deploy` and `smoke` × development/staging/production, which never expand once
skipped) and both `migrate … database` lanes. The survivors are `release gate (CI green for this commit)` job
`144887594691` (14,569 log bytes), printing

```
### Release gate: **noop_docs_only**
- reason: no .github/workflows/ci.yml run because all 1 file(s) this commit changed sit inside its own
  paths-ignore ['**.md', 'docs/**']: `docs/e2e/results/prod-payment-verification-2026-12-02.md`.
  Nothing to build, nothing to deploy.
```

and `release outcome (per environment)` job `144890070047` (07:19:17Z → 07:19:28Z) annotated

```
868f01ff0 verdict=noop_docs_only development=not-attempted staging=not-attempted production=not-attempted
```

Merge to close is under 6 m 26 s; the outcome job is 11 s of it, and §7.21's 5 m 30 s gate is the same arm measured
once more. The runner's `warning: Node.js 20 is deprecated … actions/checkout@v4 …` line again sits *above* the
`notice:` verdict in that annotation list, so anchoring on `notice:` stays the correct read. Unlike #1253, #1260's PR
body asserted this shape from §7.21's measurement instead of from a trigger YAML with no `paths:` key — and the
measurement held, which is the only kind of forecast this rail deserves.

**Nothing restarted.** `/api/v1/public/build`, read at 07:20:14Z:

| host | commit | `started_at` | uptime |
|---|---|---|---|
| `backend-development-502c` | `45a9a181f` | 05:51:12Z (unchanged) | 5,343 s |
| `backend-staging-new` | `45a9a181f` | 05:51:42Z (unchanged) | 5,314 s |
| `backend-production-1b33d` | `45a9a181f` | 05:56:19Z (unchanged) | 5,037 s |
| `www.spotlightng.com` (proxied) | `45a9a181f` | 05:56:19Z (unchanged) | 5,043 s |

Four hosts, one commit, and the same four process starts §7.20 caught — the staging answer still `"source":"env"`
while development and production answer `"source":"ldflags"`. `bash scripts/prod-payment-recheck.sh` at 07:20Z:
`rc 0`, 8,062 bytes, 66 lines, 31 `OK`, 23 `401` rows (24 lines contain `401`; one is the `###` legend), **0 `DIFF`**.
Diffed against §7.20's 05:57:14Z capture and against §7.21's 06:42Z capture, the movers are the same two `public/build`
rows and only their `uptime_seconds`: GO 55 → 5,044 and WWW 56 → 5,045 against the earlier file, 2,785 → 5,044 and
2,786 → 5,045 against the later one. Five noop instances measured up to 07:20Z — `3a4625f21` and `92a967e32` (§7.4),
`40009be9d` (§7.5), `bfd161c27` (§7.21) and `868f01ff0` (this section) — zero production events in any of them, and the
same four containers still running: the rail's behaviour is a pattern with five dated observations, and a sixth landing
would extend that list rather than refute it, which is the whole reason the sentence ends at a timestamp instead of at
"all". Keeping this file cheaply correct is what those five measurements bought.
