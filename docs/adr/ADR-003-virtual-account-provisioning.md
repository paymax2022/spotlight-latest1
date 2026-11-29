# ADR-003 — Dedicated Virtual Account Provisioning Model

**Status:** Accepted  
**Date:** 2026-06-13  
**Deciders:** Prince Chuks (lead)

---

## Context

Spotlight users need a persistent NGN bank account number they can use to receive money from any bank in Nigeria. Options considered:

| Option | Description | Risk |
|---|---|---|
| A | Paystack Dedicated Virtual Account (DVA) | Managed by Paystack; provisioning via API; inbound transfers via `charge.success` webhook |
| B | Flutterwave Dedicated Virtual Account | Alternative provider; same mechanism, different API |
| C | Build own NIP integration | Requires NIP license + CBN approval; out of scope for this phase |

---

## Decision

**Option A — Paystack DVA**, for consistency with the existing Paystack integration (topup flow, voting payments).

### Provisioning flow

```
User completes KYC → kyc_tier set to 1
Admin approval route calls provisionVirtualAccount(userId, email, firstName, lastName)
  → POST /customer (create Paystack customer)
  → POST /dedicated_account (provision DVA with preferred_bank)
  → INSERT virtual_accounts row
  → Return account_number, bank_name
```

Idempotency: `UNIQUE (user_id, provider, currency)` — second provision call returns the existing row. Race conditions handled via `23505` UNIQUE violation re-fetch.

### Auto-trigger responsibility

`provisionVirtualAccount()` is **not** called from `approveKyc()` — to avoid the KYC service importing the virtual-accounts service and making it responsible for external API calls. Instead, the admin KYC approval route (Block 7+) calls it after `approveKyc()` succeeds, catching and logging DVA provisioning failures separately (KYC approval must not fail because Paystack is slow).

### Inbound transfer crediting

```
Paystack fires charge.success (channel=dedicated_nuban)
→ handleDvaTransferWebhook() verifies signature
→ looks up virtual_accounts by account_number
→ calls creditWallet(userId, { idempotencyKey: 'dva:{reference}:CREDIT', ... })
→ ledger_entries UNIQUE constraint deduplicates retries
```

Event field `data.channel === 'dedicated_nuban'` distinguishes DVA inbound from topup payments.

---

## Consequences

**Good:**
- One bank account number per user, persistent — no per-transaction setup.
- Inbound transfer deduplication via existing ledger idempotency layer.
- Provisioning failure is isolated from KYC approval (separate concerns).
- `PAYSTACK_DVA_BANK` env var makes the preferred bank configurable without code changes.

**Bad / trade-offs:**
- Paystack DVA has per-account provisioning fees (variable).
- Paystack only supports certain banks for DVA (Wema, Sterling). Default `wema-bank` may change — must monitor Paystack changelog.
- No re-provisioning on bank failure; need a manual admin endpoint to reprovision (future work).
- The provider must be **activated** for Dedicated NUBAN before any of this works — see the next section. `PAYSTACK_DVA_BANK` selects a bank; it cannot switch the product on.

---

## Activation precondition (measured 2026-11-29)

This ADR assumed the DVA product was available to the business. It is not, and that assumption is
the reason a user-visible failure took three layers to read: the client's "Couldn't load your
account", then a BFF 503, then a 502 whose text blamed the network.

Direct calls with the test secret show where the wall is:

| Call | Result |
|---|---|
| `GET /bank` | 200 — key authenticates, egress is fine |
| `POST /customer` | 200 `Customer created` — the money-path identity half works |
| `POST /dedicated_account` (no `preferred_bank`) | 403 `feature_unavailable` |
| `POST /dedicated_account` `test-bank` / `wema-bank` / `titan-paystack` | 403 `feature_unavailable` |
| `GET /dedicated_account`, `GET /dedicated_account/banks` | 403 `feature_unavailable` |

Body: `Dedicated NUBAN is not available for your business`, `nextStep`: email
`support@paystack.com`. Paystack's own error reference states the cause as not being activated for
the feature. `test-bank` being refused matters most: the sandbox does not stand in for an
unenabled product, so no `PAYSTACK_DVA_BANK` value and no environment switch fixes this.

**Consequence for the code.** A refusal that cannot change by retrying must not be reported as a
transient partner outage. `paystackPost` therefore separates the two — 403/`feature_unavailable`
becomes 503 `virtual_accounts_unavailable` ("not enabled for this business"), everything else stays
502 — and the mobile `wallet/bank-transfer` screen renders 503 as a state with a card top-up next
step instead of a Retry button. 503 is also the status `requireKycTier`'s neighbour already uses for
a disabled feature, and it deliberately avoids 403, which that screen already means "verify your
identity first".

**To turn the feature on** (owner action, not a code change): request Dedicated Virtual Account
enablement for the business from Paystack — Dashboard settings, or `support@paystack.com` per the
`nextStep` above — for the **live** integration, then confirm the same for test mode. Nothing in the
repo needs editing after that; the existing provisioning-on-read path starts returning real numbers
on the first Tier-1 read. Until then, expect this at each surface: development answers 503 from the
feature flag (the flag is off there — `frontend-web/config/production-module-flags.env` and
`launch/apply-env.sh` both set it true, so dev is the odd environment out), while staging and
production pass that gate and therefore depend on their deployed secret's activation state.

Measured 2026-11-29 by unauthenticated `GET /api/v1/virtual-accounts/me`, which the flag check
answers before auth, so the status alone reports the flag: development 503
`Virtual accounts feature is not available.`, staging 401, production Railway service 401,
`www.spotlightng.com` 401. What was **not** measured from here: whether the live integration
behind staging and production is activated for Dedicated NUBAN — that needs the deployed secret, and
printing it is not how to find out. A Tier-1 production user hitting this endpoint either gets a
number or gets the 503 above; checking which is a one-call read for whoever holds that key.

### Which surface serves this (measured 2026-11-30)

"Is the 503 fix live?" has two different answers, because two deployments can serve this endpoint and
different lanes write them:

| Surface | Reached by | Written by |
| --- | --- | --- |
| `frontend-web-production-9259.up.railway.app` | the released mobile app — `eas.json`'s `production` profile bakes that host into `EXPO_PUBLIC_API_BASE_URL` | `release.yml` → `deploy Production (frontend-web)` |
| `www.spotlightng.com` | browser users | `sync-frontend-web.yml` here (this repo is `paymax2022/spotlight-latest1`, so its own repository guard passes) → `paymax2022/spotlight-latest` → that repo's `deploy-cpanel.yml` |

Both surfaces were built from a tree holding the identical fix: `service.ts` is blob
`15e240533330d6655c98d6e945dc4aba4ca177e9` at `5a4e75b69` here and at `c264d60d5` in the mirror repo
(the whole `src/server/virtual-accounts/` directory matches blob for blob), and the mirror landed at
21:52Z while `release.yml` train `46317557844` reported `production=shipped` at 23:07Z.

Three traps in proving that, all hit for real while closing this bug:

`GET /api/v1/public/build` is **not** frontend proof. It is the Go service's own build info, stamped
via `backend/BUILD_COMMIT` and `-ldflags` (see `backend/Dockerfile` and the `backend` row of
`docs/devops/deployment-matrix.md`) and reached through the BFF catch-all, so curling it on either
web host names the *backend* commit. Both hosts answered `5a4e75b69`, which says nothing about the
`frontend-web` artifact.

A `/_next/static/chunks` diff is the wrong instrument for this change too, because the fix is server
code under `src/server/`. Grepping the ten chunks `/login` references returns zero hits on both hosts
even though the fix is deployed — the sentence never enters a client bundle. Chunk diffs answer "which
client build is this host serving"; cross-repo blob comparison answers "does the deployed source
contain the change", and only an authenticated Tier-1 call answers "does this host behave differently
now". The behaviour was exercised on the development surface; a production Tier-1 session is still the
one cell nobody has filled in.

The mirror's repository is `paymax2022/spotlight-latest` and this one is `paymax2022/spotlight-latest1`,
so `sync-frontend-web.yml`'s own `if: github.repository == …` guard passes here. This repo's
`Deploy to Namecheap cPanel (SSH)` leg is inert — see the header comment in
`.github/workflows/deploy-cpanel.yml` — and reading its `skipped` as "the public host did not get the
fix" is wrong: the sync lane is the writer, and for a SHA that touches no `frontend-web/` file,
skipping is the *correct* answer.

Shipping the JS side to installed phones is not wired yet: `mobile-eas.yml` is gated on
`vars.EAS_ENABLED`, which is unset, no `EXPO_TOKEN` secret exists at repo or environment level, and
the iOS bundle id in `app.json` is still a `com.anonymous.*` placeholder. Until those are configured,
the released binary keeps calling whatever base URL its build profile baked.


---

## Alternatives rejected

- **Per-transaction virtual accounts**: Paystack supports ephemeral virtual account numbers per transaction but they expire. Rejected — users expect a persistent account they can share.
- **Shared pool of virtual accounts**: Too complex, requires matching inbound amounts to senders.
