# Brand naming — one product name: **Spotlight**

Adopted 2026-12-29. Before this change the codebase carried two names for one
product: **Paymax** (company/platform brand, used in UI copy) and **Spotlight**
(the vertical brand, e.g. `Spotlight Health`). The rule now is:

> Everything a user, operator, partner or applicant *reads* says **Spotlight**.
> Everything that is a **machine identifier** keeps its existing name until an
> owner decides to migrate it, because renaming one is a data/config change, not a
> copy change.

Branch: `chore/brand-spotlight`. This page is the audit trail: what moved, what
was deliberately left, and the exact owner action for each retained name.

## What changed in this pass

754 lines across 445 files, string literals and comments only — the diff is
line-for-line (`+754 / −754`), so no statement was added, removed or restructured.

| plane | lines | what |
|---|---|---|
| `mobile-app/reactnative/{app,src,tests}` | 468 | screen titles, empty states, button labels, sheet copy, permission prompts, `app.json` display name (`Spotlight React Native`) and `contactsPermission` |
| `frontend-admin` | 158 | admin labels, panel headings, table cells, notices |
| `contracts/*.openapi.yaml` | 55 | document titles/summaries/descriptions. `Paymax × Spotlight — X API` collapses to `Spotlight — X API`; `Paymax × Spotlight Health — X` collapses to `Spotlight Health — X` |
| `frontend-web` | 25 | gateway copy, marketing strings, tests that assert them |
| `backend/internal/**` (12 files) | 42 | text the server renders for a human: parcel SMS + delivery-PIN email, security-alert email subject, Stays extranet invites, InvestAI system prompt, Connect safety messages + assistant prompt, seller "N months on Spotlight" badge, `Spotlight Black` error, vet earnings note, triage "we couldn't find a Spotlight account" reply |
| `.github/workflows/*`, `scripts/bootstrap-deploy.sh`, `supabase/seed_*.sql` | 6 | comment headers |
| `supabase/migrations/20273200000000_brand_spotlight_display_text.sql` | new | DB metadata rows (below) |

Naming collisions handled by collapse rules rather than blind substitution:
`Paymax × Spotlight`, `Paymax/Spotlight`, `Paymax Health` (→ `Spotlight Health`),
`Paymax-to-Paymax` (→ `Spotlight-to-Spotlight`).

### Database rows

`supabase/migrations/20273200000000_brand_spotlight_display_text.sql` normalises
display text that the admin UI reads out of the database — `platform_modules.description`,
`permissions.name`/`.description`, `roles.description`, `fx_markup_rates.notes` —
with guarded `replace()` calls, so it is idempotent and touches no schema and no
money column. **Applying it is an owner action** (`supabase link && supabase db push`,
or the platform's migration job); nothing was pushed from here.

## What was deliberately NOT renamed

Each of these is a live contract with data, a running service, or a third party.
Renaming one is a migration with blast radius, not a copy edit — so it is listed
with the command an owner would run, and left alone in this branch.

**1. Ledger account code `paymax_revenue` (201 refs, `ledger.AccountPaymaxRevenue` 136).**
It is the primary key value of a chart-of-accounts row that every fee leg in
production points at. Renaming means an `UPDATE` over posted ledger rows plus every
fixture and the Go constant, executed while the money services are consistent — a
reserved production DB change. Owner path, in order:

```bash
# read-only first: what actually references the code
psql "$DATABASE_URL" -c "SELECT count(*) FROM ledger_entries WHERE account_code='paymax_revenue'"
# then a planned migration + redeploy, never an in-place edit of applied migrations
```

**2. `PAYMAX_*` environment names (72 refs) and the webhook header names
`Paymax-Signature` / `Paymax-Timestamp` (8 refs).**
The variables are set on live Railway services; the header is what every receiving
partner verifies against. Flipping the header alone silently breaks signature
verification for consumers. If a rename is wanted, dual-emit first:

```
# backend/internal/orchestration/webhooks.go — send both during a deprecation window
req.Header.Set("Spotlight-Signature", sig); req.Header.Set("Paymax-Signature", sig)
```

and only drop `Paymax-Signature` after every consumer is confirmed on the new name.

**3. Route paths `/api/finance/transfers/paymax` and `/paymax/resolve` (101 refs).**
Public API surface used by shipped mobile builds. A rename needs a route alias plus a
client rollout window, otherwise every installed app version 404s.

**4. Applied migrations (171 remaining refs, incl. `COALESCE(p_narration, 'Wallet
transfer to Paymax user')`).**
Migration files are append-only history; editing one changes nothing in the database
and desynchronises review. Two consequences people should know:

* Ledger rows already posted with that narration keep the old text until an owner
  decides to rewrite display text on `ledger_entries` (a money-table data write).
* The fallback fires only when a caller omits `p_narration`; the Go plane passes
  narration explicitly, so no new row is being branded by the old default. To change
  the default safely, regenerate the function from the *deployed* definition
  (`supabase db pull` / `pg_get_functiondef`) rather than retyping 220 lines of money
  logic from a historical migration file.

**5. Build and distribution identity.**
`app.json`: `slug: paymax-react-native-app`, `scheme: paymaxrn`, Android
`package: com.spotlight.paymax`, iOS `bundleIdentifier: com.anonymous.paymaxreactnativeapp`;
`EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME=paymax` (a real Cloudinary account id);
`TERMII_SENDER_ID` default `Paymax` in `backend/internal/config/config.go` — an
alphanumeric sender ID registered with the carrier, which shows up as the SMS originator
on a Nigerian handset. Each needs a store/console account action (or a new registration)
before the string can change.

**6. Infrastructure names outside this app.**
GitHub org `paymax2022` (218 refs) — `.github/workflows/sync-frontend-web.yml` rsyncs
`frontend-web/**` from that org into the mirror repo the live `www.spotlightng.com`
cPanel deploy serves, so these strings are the production delivery chain. Sibling repo
`paymax/crypto-backend` (110 refs) is a different system — which is exactly what
`contracts/CONTRACTS_STATUS.md:42` records when it says the Invest contract belongs to
that backend and must stay separate from the Spotlight contracts. Both left as-is.
`/Users/paymax/...` is a developer home directory.

**7. Internal identifiers** (`PaymaxUser`, `PaymaxRef`, `PaymaxRecipient`, `paymaxFee`,
`paymax_spread`, `paymax_role`, `PAYMAX_FEE_BPS`, …) and code comments.
No user can see them; renaming is a large mechanical diff across Go, TS and SQL that
would collide with the open PR queue. If wanted, do it per plane as its own refactor
PR with `gofmt`/`tsc` gates, never mixed with copy changes.

**8. `docs/` (538 refs).**
Internal corpus — module specs, QA plan, audits — quoted by other documents and by the
test worksheet. Left as the historical record; a sweep there is a separate docs task.

## Verifying a copy change like this again

```bash
# the display word, occurrence-safe (won't hit PaymaxRevenue or paymax_revenue)
rg -n --pcre2 '(?<![A-Za-z0-9_$.@\-/])Paymax(?![A-Za-z0-9_])' <plane>
# machine classes, for the exclusion list above
rg -c -F 'paymax_revenue' -g '!node_modules'; rg -c 'PAYMAX_[A-Z]' -g '!node_modules'
```

The transformer used here is `/tmp/brand/brand.py` (report/apply, plan =
mobile/web/admin/contracts); it prints every line it skips so the exclusions are
reviewable rather than silent.

## Tests run on this branch

```
go build ./...                                        exit 0
gofmt -l <12 changed .go files>                        clean
go test ./internal/{marketplace,connect/trust,loyalty,transport,investai,services,stays/extranet}
                                                       10 packages ok, 0 fail
yaml.safe_load on the 34 changed contracts + 4 touched workflows   all parse
json.load on the changed app.json                      parses
```
