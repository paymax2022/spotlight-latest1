# Staging environment — setup runbook

## 2026-12-21 — staging was cut over to a brand-new Supabase project

The project this page used to call staging (`wnicsubiznmishkmunsv`, `spotlight-staging`) is
**dead**: its database stopped answering, so the staging backend reported
`{"db":"down"}` at `/readyz` and every money-path gate that pings the DB held. It
was replaced rather than repaired. Staging now lives in a project under a
**separate Supabase account**, and that account's Management API token cannot see
the retired project — the two are unrelated tenants, which is why CI now selects
its token per target (below) instead of relying on one shared account token.

| | staging now | retired |
|---|---|---|
| ref | `whstexijbuwqzweumvix` | `wnicsubiznmishkmunsv` |
| project name | `spotlight` | `spotlight-staging` |
| account / org | new account, org `ksbjqfxnovukyvbnaajy` | `spotlight`, org `wqawduvaaclevmuhgzhy` |
| region | eu-west-1 (Ireland) | eu-west-1 (Ireland) |
| session pooler | `aws-0-eu-west-1.pooler.supabase.com:5432` | `aws-1-eu-west-1.pooler.supabase.com:5432` |
| database | empty, then the full local chain applied | unreachable |
| state | `ACTIVE_HEALTHY`, created 2026-12-21 | left in place, **not deleted** |

Two platform properties cost hours here and are worth writing down once.

**A pooler hostname is per-project data, not a constant.** The `aws-<n>-<region>`
prefix names a *cluster*, so production's `aws-0-eu-north-1…`, the retired
project's `aws-1-eu-west-1…` and the new `aws-0-eu-west-1…` are three different
hosts. A lane that hardcodes one silently points at another tenant:
`ops-db-url-repair.yml` carried the **production** cluster for *both*
environments, so its staging pooler probe could only ever fail and fall through to
the unpooled direct host. Staging's host now comes from
`vars.SUPABASE_STAGING_POOLER_HOST` and a missing or non-`*.pooler.supabase.com`
value fails closed; production's is still the inline `aws-0-eu-north-1…` literal,
so the two environments are deliberately asymmetric until a third project needs
the same treatment. DDL also needs **session** mode
on :5432 — the transaction pooler on :6543 rejects the `CREATE TYPE`-style
statements the chain contains.

**The 401s were not the credential.** A fresh project issues both the legacy
`eyJ…` anon/service keys and the newer `sb_publishable_…` / `sb_secret_…` pair.
`GET /rest/v1/` (the PostgREST OpenAPI root) answers **401 to an anon key by
design**; the same key on a table route answers 200 or a Postgres error code.
Only `42501` means “authenticated, not granted”, and that is a GRANT problem in
the migration chain, not a key problem.

And a `42501` is not automatically a *fault*. This chain ships deliberate
PostgREST lockdowns — `20260703225152_rls_backend_only_lockdown.sql` plus waves
2-4 — which `REVOKE ALL … FROM anon` on member-data tables because only the Go
backend (owner `postgres`, RLS-bypassing) and the Next.js service-role client read
them. Measured on the new database with the anon key: `profiles` → **401 / 42501
with the hint `GRANT SELECT ON public.profiles TO anon;`**, while `service_role` on
the same table → **200**. That is the hardening succeeding, and it was already true
of production. So the repoint preflight probes **two** tables and reads them
oppositely: the biller catalogue must be anon-readable (wave 4 leaves it open on
purpose, "mobile still reads it directly with the anon key"), and a member-data
table must *not* be. A single 401 answer proves nothing either way.

### What changed in the repo for the cutover

`.github/workflows/ops-staging-supabase-repoint.yml` is the new lane. It writes the
staging values into the three Railway staging services **from repository secrets
only**, because GitHub discloses `workflow_dispatch` inputs to anyone who can read
the run — fine for a feature flag, unacceptable for a service-role key. No
credential on this list is ever accepted as an input, every written value is
`::add-mask::`ed, and the result is verified by digest through
`railway variable list --json` (never `--kv`, which printed `ADMIN_API_KEY` in the
clear on run 32545670584).

- secrets, repository level: `SUPABASE_STAGING_PROJECT_ID`,
  `SUPABASE_STAGING_DB_PASSWORD`, `SUPABASE_STAGING_ANON_KEY`,
  `SUPABASE_STAGING_SERVICE_ROLE_KEY`, `SUPABASE_STAGING_ACCESS_TOKEN`
- variables: `SUPABASE_STAGING_URL`, `SUPABASE_STAGING_POOLER_HOST`
- `_reusable-db-apply.yml` and `ops-db-rotate.yml` prefer the staging token when
  `target=staging` and fall back to `SUPABASE_ACCESS_TOKEN`, so the existing lanes
  keep working untouched.
- `ops-db-push-scoped.yml` refused a run when the ref equalled the old staging
  literal; after the rename that comparison was dead code, so it now compares
  against `secrets.SUPABASE_STAGING_PROJECT_ID` and fails closed when unset.
- mobile: the `eas.json` staging profile (URL + publishable key), the
  `serverProfileApply` unit assertion, `scripts/ci/check-rn-env-plane.mjs`, and the
  e2e seed storage key in `tests/e2e/helpers/auth.ts`.
- mobile, the **untracked** plane files, which no tracked change can reach. On
  2026-12-22 `mobile-app/reactnative/.env.staging` still named the retired project and
  was repointed to `whstexijbuwqzweumvix`, its anon key replaced from
  `supabase projects api-keys`. That pairing was proved functionally, not by reading
  the file back: the new key answers `200` with a real `contests` row on the new host
  while the retired key is refused `401 {"message":"Invalid API key"}` on the *same*
  request. A host string cannot distinguish a repointed file from a repointed file with
  the wrong credential; that differential can. This matters because `.env.staging` is
  what `build-apk.sh` and `build-aab.sh` actually bake — Expo selects `.env.<NODE_ENV>`
  and those scripts run local Gradle, so `eas build`'s profile env never applies to a
  store artifact.
- the guard earned its keep on that edit: `npm run check:env-plane:staging` refused the
  build (`rc=1`, "targets a different plane than eas.json's `staging` profile") until
  the two files agreed on all three markers. It compares hosts and `EXPO_PUBLIC_APP_ENV`
  only and deliberately never reads a key, so a mismatched credential is *not* what it
  catches — it catches a build that would stamp `app-release-staging.*` while pointing
  at another plane.
- `.gitleaks.toml` and `trivy-secret.yaml` keep the retired key’s exemptions: the
  security lane runs `gitleaks detect --source . --log-opts="HEAD"`, which walks
  the whole ancestry, so deleting them would red the lane on history rather than
  on HEAD.

### How the repoint was actually run, and why not through the lane

A workflow file that exists only on a non-default branch **cannot be dispatched**.
`gh workflow run ops-staging-supabase-repoint.yml --ref feat/staging-supabase-cutover`
returns `HTTP 404: workflow not found on the default branch`, and the file has no
entry in `/actions/workflows` at all until it lands on `main` — so there is not even
a numeric workflow id to dispatch by. The lane is therefore written for the *next*
cutover; this one was executed by the operator against the same three services with
the local Railway CLI, from values read out of `~/.config/spotlight` (0600), with
each key passed on stdin rather than in argv, and the same digest read-back. Every
value below is a sha256 prefix, never a credential:

| key | before (all three services) | after |
|---|---|---|
| project host | `wnicsubiznmishkmunsv.supabase.co` | `whstexijbuwqzweumvix.supabase.co` |
| publishable key | `sha=bfd12ce653eb` | `sha=43d20cc87020` |
| secret key | `sha=bf05303792c8` | `sha=98ef22c08d78` |
| `DATABASE_URL` host | `aws-1-eu-west-1.pooler.supabase.com:5432/postgres` (no `sslmode`) | `aws-0-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require` |

Twelve variables, `--skip-deploys` on every write, then one `railway redeploy` on
`backend` (deployment `2026-12-22T00:23:17Z`). `/readyz` on
`backend-staging-new.up.railway.app` went from `503 {"db":"down","redis":"up"}` to
`200 {"db":"up","redis":"up"}` — measured 00:26:03Z. The two frontends cannot be
fixed by a redeploy, because `NEXT_PUBLIC_*` is compiled in, so both were rebuilt
from `main`'s tip `0492c6352` through `ops-railway-upload.yml` (runs
`50934863157`, `50934869318`; deployments `00:26:11Z` / `00:26:14Z`, both SUCCESS).

### The cutover closed in CI, not just on the plane

The plane reads above were taken by an operator. The change that makes the cutover
*durable* is the first main train whose staging migrate leg is green against the new
project, because until then nothing proved that `supabase/migrations` on `main` apply
to the database staging actually reads:

- train `51043022143` (head `2d6acffb1`, the merge of #1304 and #1303):
  `migrate staging database / supabase db push (staging)` → **completed/success**
  (job `157618779779`, read from `/actions/runs/51043022143/jobs`).
- the standing plane watch recorded `staging=200/up dev=503/down` at `11:22:08Z`, so the
  backend and the migrate leg agree about which database is live.
- the per-job log archive is **not readable while the run is open** — both
  `/actions/runs/<id>/jobs/<job>/logs` and `/actions/runs/<id>/logs` answer
  `404 Not Found` for a run sitting `waiting` on the production environment approval.
  So this page does not quote `Applying migration …` lines; the job's own conclusion is
  the evidence available from a read-only session, and the applied-migration text
  becomes fetchable when the train completes.
- the ledger is now readable directly, which is the stronger instrument and retires that
  inference: `supabase migration list --linked` against `whstexijbuwqzweumvix`, taken
  2026-12-22, reports **776** applied versions with the highest `20273000000003` and **0**
  local-only rows — every migration on `main` is booked on the database staging reads. That
  is the proof `docs/devops/ride-pooling-runbook.md` §8 now cites in place of the old
  "applied to no remote" claim.
- **the retired project still exists.** `wnicsubiznmishkmunsv.supabase.co/rest/v1/`
  answers `401` on the pre-auth key check, while a random 20-character ref fails at DNS
  (`000`). Abandoned is not deleted: nothing in the old project was proven wiped, so a
  future audit must treat it as a live data store with live credentials until its owner
  deletes it. Note the ref width while probing: a Supabase project ref is exactly 20
  characters, so any existence test aimed at a mistyped 22-character name measures
  nothing about the real project — it can only ever report "absent".

What this did **not** change, and is still open: the `development` Railway environment
still aims at the retired project (next section), the three inert retired-staging
aliases are still on `production`, and `SUPABASE_PROJECT_ID` remains unverified from a
read-only session.

The same run also proved this PR's token selection is load-bearing rather than
cosmetic. A `db-migrate.yml` dry-run dispatched from the in-flight ride branch
(run `50934939438`) reached `Link project` and died with **“Your account does not
have the necessary privileges to access this endpoint”** — that branch still carries
`main`’s behaviour of linking staging with the production account’s
`SUPABASE_ACCESS_TOKEN`, which cannot see a project in another account. The
identical check run locally with `SUPABASE_STAGING_ACCESS_TOKEN` finished the link
and listed **778** migration rows with **0 pending in either direction**, the four
`20273000000000…03` ride-pooling versions included. Until this PR lands, every
staging migration leg dispatched from a branch is expected to red at that step, and
the answer has to come from `migration list --linked` on a machine that holds the
staging token.

### What “staging is healthy” was measured against

`/readyz` returning `db: up` only proves the pool opened a connection. Four checks
carried it to the plane that actually serves users, all run against
`backend-staging-new.up.railway.app` at 00:45–00:47Z on 2026-12-22:

| check | result | what it proves |
|---|---|---|
| `GET /api/arena/competitions` (no auth) | `200 {"competitions":[]}` | a real `pgxpool` SELECT ran on the new database |
| `GET /api/finance/placement/landing` (no auth) | `200`, 651 bytes of campaign rows | the migration **seeds** landed, not just the tables |
| create a user with the secret key (`email_confirm: true`), sign in with a password | `200`, JWT `iss=https://whstexijbuwqzweumvix.supabase.co/auth/v1`, `aud=authenticated` | GoTrue on the new project is the issuer the backend must trust |
| `GET /api/finance/modules/access` and `/api/finance/kyc/me` with that JWT | both `200` (`kyc_tier: 0`, a `user_id`) | the backend fetched JWKS from the new host and accepted its signature; `kyc/me` reading a row also means the profile trigger from the migrations fired |
| same routes with no `Authorization` header, and with a forged token | both `401`, never `500` | the auth middleware still fails closed after the host change |

The throwaway account (`qa-cutover-…@spotlight.test`) was deleted in the same script
and read back as `404`, so the verification leaves no residue. What these checks do
**not** cover: a browser-driven sign-in on `frontend-web`/`frontend-admin`. Those
screens compile `NEXT_PUBLIC_*` into the bundle and then call exactly the API plane
proven above; the deployed bundles were rebuilt from `0492c6352` (runs `50934863157`,
`50934869318`), and neither served HTML nor its app chunks contain the retired host.

### Two leftovers this cutover found and deliberately did not touch

**Production carries three retired-staging aliases, and they are inert.** Reading
`railway variable list --json` for `production/backend` shows `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` on the production ref, but
`SUPABASE_JWKS_URL`, `SUPABASE_SECRET_KEY` and `SUPABASE_PUBLISHABLE_KEY` still name
`wnicsubiznmishkmunsv`. No deployed code reads those three: `config.go:1000` binds
only `SUPABASE_SERVICE_ROLE_KEY`, and the JWT path derives the key set from
`SUPABASE_URL` — `router.go:749` (“`SUPABASE_URL` (for JWKS)”) and
`jwt_local.go:49` (“It derives the JWKS…”, path built at `:31`). The only
`SUPABASE_JWKS_URL` readers in the tree live under
`mobile-app/reactnative/backend/`, which is a vendored copy of an older Go service,
not the thing Railway builds. So they are confusing, not dangerous — clean them when
production env vars are next touched, and do not “fix” them by pointing production at
a staging key set.

**The `development` environment still aims at the dead project.**
`development/backend` holds `SUPABASE_URL=https://wnicsubiznmishkmunsv.supabase.co`
and a `postgresql://…@aws-1-eu-west-1…` DSN, i.e. the retired project and its
pooler cluster. That was already broken by the outage rather than by this cutover, and
re-pointing `development` is outside the scope of the staging order, so it is recorded
here instead of changed. Three variables and one redeploy fixes it, with the same
digest check.

### What the local machine actually points at

Checked rather than assumed, because the obvious guess was wrong. `backend/.env`,
`frontend-web/.env.local` and `frontend-admin/.env.local` all target the **local**
`supabase start` stack (`127.0.0.1:54321`, direct Postgres on `:54322`) — there was
nothing to re-point there, and the root `.env` this page used to describe no longer
exists on disk. The only local file that named the retired project was
`mobile-app/reactnative/.env`, whose eight Supabase lines (URL, JWKS URL,
`DATABASE_URL`, anon/publishable, service-role/secret) were replaced 2026-12-21, with
the previous file kept as `.env.bak-20261221` at 0600. The new `DATABASE_URL` was
proved by connecting with it (`current_user = postgres`), not by reading it back, and
`supabase link --project-ref whstexijbuwqzweumvix` refreshed the CLI's
`supabase/.temp` link state so `migration list --linked` answers.

Two habits this exposed. That `.env` held a plaintext staging database password, and
a value copied into a shell transcript cannot be un-shown: replace it and change
anything that reused it. And `NEXT_PUBLIC_*` is compiled into the client bundle, so a
frontend re-point reaches the browser only through a rebuild
(`ops-railway-upload.yml`) — `railway redeploy` reuses the artefact and looks
successful while serving the old host.

Everything below this section is kept as written: it records what was true in
August and November and how each claim was measured. Dated evidence records
elsewhere — `docs/e2e/results/*`, `docs/audit/*`, `docs/superpowers/plans/*`,
[`production-migration-ledger.md`](production-migration-ledger.md),
`REGISTRATION_SYSTEM_TEST_RESULTS.md` — are deliberately **not** rewritten, so the
retired ref still appears in them and that is correct.

---

## Decided topology

The Supabase org `spotlight` (`wqawduvaaclevmuhgzhy`) is on the **free** plan,
which allows 2 active projects. Rather than upgrade to Pro for a third, the
existing `spotlight` project was **re-purposed as staging** and renamed, so the
two slots now map cleanly onto the two environments:

| Role | Project | Ref | Region | Migrations applied |
|---|---|---|---|---|
| **Staging** | `spotlight` *(new account)* | `whstexijbuwqzweumvix` | eu-west-1 (Ireland) | 776 *(772 on `main` + 4 in-flight ride-pooling)* |
| Staging *retired 2026-12-21* | `spotlight-staging` | `wnicsubiznmishkmunsv` | eu-west-1 (Ireland) | dead |
| **Production** | `spotlight-prod` | `nmseefdlliejmdbxytej` | eu-north-1 (Stockholm) | 418 |

Local `supabase/migrations/` holds **429** files, so staging is 9 behind and
production is 11 behind. The `db-migrate.yml` jobs below close both gaps.

### Why this was safe

The swap was verified against live data before it was made — **neither database
held any production data**:

| | users | profiles | ledger_entries | orders |
|---|---|---|---|---|
| `spotlight-staging` | 6 | 6 | 0 | 0 |
| `spotlight-prod` | 1 | 1 | 0 | 0 |

Zero ledger entries and zero orders on both sides means no money had ever moved
through either database, so re-labelling one of them cost nothing. **This
reasoning expires the moment real users transact.** After that, re-pointing an
environment is a data migration, not a rename — re-run those counts before ever
doing this again.

### Consequence to be aware of

The root `.env` pointed at `wnicsubiznmishkmunsv`, which was **staging** until the
2026-12-21 cutover above. That
is the intended outcome of this choice — local development and staging share one
database. There is no longer a separate dev database; treat staging data as
shared and disposable. (That `.env` also still carries a reference to the retired
project `ptczqwfokydsdafpscex` — unrelated leftover, safe to delete.)

## Creating a project (only if a third environment is ever added)

Requires a Pro upgrade (~$25/mo) — the free plan is at its 2-project limit.

```bash
supabase projects create spotlight-<env> \
  --org-id wqawduvaaclevmuhgzhy \
  --region eu-west-1 \
  --db-password "$(openssl rand -base64 32)"
```

Capture that password — it is shown once. Do not commit it, and do not paste it
into a terminal that is being transcribed.

## Wiring (already committed — no action needed in the repo)

`.github/workflows/db-migrate.yml` now carries **two** apply jobs rather than two
workflows, so a push still costs a single workflow run:

- `apply` → production, on push to `main`, gated `DB_MIGRATE_ENABLED == 'true'`
- `apply-staging` → staging, on push to `staging`, gated
  `DB_MIGRATE_STAGING_ENABLED == 'true'`

Each job selects itself by branch, so a push to `main` cannot reach the staging
database and a push to `staging` cannot reach production. `apply-staging` also
hard-fails if its project ref equals the production ref, which is the realistic
way a copy-pasted secret ends up applying to the wrong database.

Both jobs pin the Supabase CLI to the **same** version on purpose: if they could
disagree about how a migration applies, a chain that went green on staging would
prove nothing about production. Bump the two pins together.

`workflow_dispatch` takes a `target` (staging | production) and defaults to a
dry run, so credentials can be verified before anything is applied.

## Remaining manual steps

**Status re-read 2026-11-14 against the live repo, not against memory.** A step
below is checked only where a command returned the proof; every unchecked step
carries the reason it is still open. The full evidence trail is
[`production-migration-ledger.md`](production-migration-ledger.md) §16.

- [ ] **Step 1 — not verified, and not verifiable from a review session.**
- [x] **Step 2 — the `staging` environment exists** (proof below); its three
      secrets exist **at repo level**, not environment-scoped.
- [x] **Step 3 — both variables are on** (proof below). Note this makes step 1's
      unresolved ref an *active* risk, not a dormant one.
- [x] **Step 4 — staging is at 0 pending**, re-measured by Task 5 (ledger §5.4),
      superseding the 2026-08-21 figures in that section's own text.
- [ ] **Step 5 — still open, and now mis-framed:** the `staging` *branch* matters
      less than the note below assumes, because frontend-web is no longer
      deployed from it at all (see the policy note).

### Policy correction: "deploy only to main, never staging"

Verified from `.github/workflows/` on 2026-11-14, so this section's branch
advice has to be read against it:

- `b5bc4480f` — "ci(frontend-web): retire the staging-branch deploy lane" —
  deleted `.github/workflows/staging-frontend-web-deploy.yml`. That file is not
  in `.github/workflows/` today (only `staging-admin-signup-code.yml`,
  `staging-bills-e2e.yml`, `staging-inspect.yml`, `staging-module-flags.yml`
  remain), and the commit is an ancestor of this branch's `HEAD`.
- `sync-frontend-web.yml:5-11` triggers on `main` and `development` only — the
  `staging` branch is in neither the branch list nor the path list.
- Consequence: **frontend-web has no staging-branch deploy path.** Pushing the
  `staging` branch releases nothing on that rail; Railway's staging services
  track `main` (see `deployment-matrix.md`, "Promotion model").
- What the `staging` branch *does* still drive: `db-migrate.yml:40` includes
  `staging` in its push branches, and its `apply-staging` job (`:183-187`) fires
  on a push to `refs/heads/staging` while
  `vars.DB_MIGRATE_STAGING_ENABLED == 'true'`. That switch is on today (step 3),
  so **a push to the `staging` branch is a live database write lane**, which is a
  stronger reason to keep that branch honest than the UI-parity argument this
  section originally gave.

### 1. Re-point the PRODUCTION secret first — before anything else

**STILL OPEN — unverified, and not closable from a read-only session.** The
value of `SUPABASE_PROJECT_ID` cannot be read: `gh api
repos/paymax2022/spotlight-latest1/environments/Production/secrets` returns only
the *name* `SUPABASE_DB_PASSWORD` (no environment-scoped `SUPABASE_PROJECT_ID`,
so the ref comes from the repo-level secret of that name), and Actions secrets
are write-only by design. What is settled: that lane's
`Resolve the production DSN` step refuses `wnicsubiznmishkmunsv` under
`environment: production-db-scoped`, and that lane's completed runs prove only
**that** environment's ref, not `Production`'s. The only thing that answers the
question is a dispatched
`ops-db-push.yml` **link-step log** (`ops-db-push.yml:128-129` runs
`supabase link --project-ref "$SUPABASE_PROJECT_ID"`), i.e. an operator action
this plan was not authorised to take — recorded as operator-owned in ledger §16.

`SUPABASE_PROJECT_ID` was set when `wnicsubiznmishkmunsv` was the only project,
so it most likely still points at it — and that project **is now staging**. Left
as-is, a push to `main` would apply *production* migrations to the *staging*
database while production received nothing.

Check and correct it before enabling either job:

- `SUPABASE_PROJECT_ID` (environment `production`) must be
  **`nmseefdlliejmdbxytej`**
- `SUPABASE_DB_PASSWORD` must be the **`spotlight-prod`** password, not the old
  one — these two must be changed together or the link will simply fail.

The `apply-staging` job refuses to run when its ref equals `SUPABASE_PROJECT_ID`
(the comparison is `db-migrate.yml:263-266`, staging secret vs production secret),
so if the production secret is still the old value, staging fails loudly rather
than pushing to the wrong database. That guard is a backstop, not a substitute
for fixing the secret.

### 2. Create the `staging` GitHub environment

**DONE — verified again 2026-11-14.**
`gh api repos/paymax2022/spotlight-latest1/environments --jq '.environments[].name'`
lists `staging`. Read the whole list before you script against it — there are
**10** environments and several names carry a Railway deployment prefix, so a
lookup on the bare string misses: `staging`, `development`, `Production`,
`production-db-scoped`, `Preview`, `spotlight-platform / staging`,
`spotlight-platform / staging-new`, `spotlight-platform / staging-Old`,
`enchanting-flexibility / production`, `jubilant-emotion / production`. There is
no bare `staging-new` or `staging-Old`.

The three secrets below exist **as repository-level secrets**, not
environment-scoped ones: `gh api …/environments/staging/secrets` returns
**nothing**, while `gh api …/actions/secrets` lists
`SUPABASE_STAGING_PROJECT_ID`, `SUPABASE_STAGING_DB_PASSWORD` and
`SUPABASE_ACCESS_TOKEN` by name. That is a working configuration, but it means
the staging jobs read repo-wide values, so a per-environment rotation would not
be honoured — worth knowing before anyone "fixes" it by adding a second copy.
Values were never printed and cannot be, so **none of the three mappings is
verified** — only their existence.

Settings → Environments → New environment → `staging`, then add:

- `SUPABASE_STAGING_PROJECT_ID` = `whstexijbuwqzweumvix` (re-pointed 2026-12-21; this
  bullet named the retired `wnicsubiznmishkmunsv` before the cutover)
- `SUPABASE_STAGING_DB_PASSWORD` = the `spotlight-staging` database password
- `SUPABASE_ACCESS_TOKEN` = the account token (same value as production; it is
  an account token, not per-project)

Note: the `spotlight-staging` database password is known to be **stale** — the
CLI and Management API work against it, but direct `psql`/pgx connections fail
with `28P01`. Reset it in Dashboard → Settings → Database before adding the
secret, or `db push` will fail at the link step.
**This note was not re-tested in this plan**, and it is the reason no
`pg_dump`-or-restore step could be rehearsed from a review session — see
[`backup-restore-runbook.md`](backup-restore-runbook.md) §2 and ledger §5.7.

### 3. Enable the jobs

**DONE — verified 2026-11-14.**
`gh api repos/paymax2022/spotlight-latest1/actions/variables` returns exactly
`DB_MIGRATE_ENABLED=true` and `DB_MIGRATE_STAGING_ENABLED=true` (plus
`RAILWAY_DEPLOY_ENABLED=true`, `SPOTLIGHT_FRONTEND_SYNC_ENABLED=True`).

Add repo **variables**:

- `DB_MIGRATE_STAGING_ENABLED = true`
- `DB_MIGRATE_ENABLED = true` (only once step 1 is confirmed correct)

**Read the two facts together, because they contradict in an alarming
direction:** step 3 is done and step 1 is unverified. The switches were enabled
without proof that `SUPABASE_PROJECT_ID` left the staging ref behind, so
`db-migrate.yml`'s push lane on `main` is armed today and its only protection is
the equality backstop above plus the `Production` environment's **required
reviewers** — measured 2026-11-14: both parked runs return
`pending_deployments[].reviewers` = two `User` entries with `wait_timer: 0`, and
`current_user_can_approve: false` for a non-reviewer. That
is why ledger §16 counts two production writes parked on approval right now —
`deployment-matrix.md` and this file no longer restate their run ids, heads or
timestamps: ledger §16.2 item 1 owns them, because a third copy of a live run
state is a third way to be stale. This plan approved, declined and dispatched
none of them.

### 4. Dry-run, then apply — ALREADY DONE for staging (2026-08-21)

**STILL DONE — but the figures in this section's body are superseded, not
confirmed by it.** The 420 / 418 / 429 numbers in the *Decided topology* table at
the top of this file, and the
"429 applied / 429 local / 0 pending / 0 remote-only drift" line below are
2026-08-21 readings against a 429-file tree. The tree today holds **751**
`supabase/migrations/*.sql` files (`ls supabase/migrations/*.sql | wc -l`), and
`origin/main`'s tree holds **755** — re-read 2026-11-14 at its tip `31505cb92`.
It held 754 when the figures below were written; the 754→755 step is `8ed8123de`
(2026-11-14), which added
`supabase/migrations/20271411000000_reconcile_doctors_presence_backfill.sql`.
**Every other 754 in this plan stays correct as written** — the `recorded: 754`
at the end of this paragraph (ledger §5.4) and the `754 − 670 = 84` closures
(ledger §1.4 and §2.5) — because those are pinned to `3654f6b3f` / `623c7c128`,
both of which count 754. Do not sweep-replace; but do not read §5.4's
"`origin/main`'s tree (754 files)" as a standing property either — it is a
2026-11-13 capture and now carries its own annotation.
Staging's current state comes from Task 5, not
from this section: **0 pending**, `recorded: 754`, `remote max applied:
20271410000000`, read from the write run's own before/after captures
(ledger §5.4) — with the *empty schema diff* half of the runbook's gate still
**unmeasured** (ledger §5.7). Production is **not** "11 migrations behind", and
the "was NOT touched" sentence below is now false as a live claim: §5.2's fresh
classification gave **88 pending** (a count that rides on a 2026-11-07 capture,
so re-read it rather than quoting it — §5.6), while prod's history table had
already gained `20271408000000` and `20271409000000` through
`ops-db-push-scoped.yml` — a production write that needed no reviewer, executed
by another session outside this plan's ordering (ledger §1.4, §5.5).

Staging's 9 pending migrations were applied out-of-band via the Supabase
**Management API** (`POST /v1/projects/{ref}/database/query`), not `db push`,
because that path needs no database password and the staging password was stale.
Result verified afterwards: **429 applied / 429 local / 0 pending / 0
remote-only drift**, `user_module_grants` and `restaurant_staff` present, the
widened `platform_module_environments_status_check` accepting `coming_soon`, and
RLS enabled on all five affected tables.

Each file was sent WHOLE rather than split on semicolons —
`20261215000000_module_coming_soon_status.sql` wraps its constraint swap in a
`DO $$ … $$` block whose body contains semicolons, so naive splitting would
corrupt it. Each request also inserted its own `schema_migrations` row, so a
later `db push` sees the chain as applied and skips it.

Production (`spotlight-prod`) **as of this 2026-08-21 capture** was **11 migrations
behind** and NOT touched — that sentence is no longer a live state; read the block
immediately below before acting on it.

> **THIS SENTENCE IS FALSE — left in place only as the 2026-08-21 record, and it
> is the exact claim §5.2 and §16.2 item 2 exist to retire.** Both halves are
> wrong now: "11 behind" was superseded by §5.2's fresh classification of
> **88 pending** (a 2026-11-07 capture, so re-read rather than quote — §5.6),
> and "was NOT touched" stopped being true on 2026-11-12 evening, when §1.4
> recorded prod gaining `20271408000000` and `20271409000000` and then
> `20271410000000` — all three through `ops-db-push-scoped.yml`, **the lane that
> needs no reviewer**, in two `mode=apply` runs whose ids and timestamps §1.4 and
> §16.2 item 1 hold; this file no longer repeats them, because a live run id
> copied into a fourth document is a fourth way to be stale. None of the three
> was dispatched by this plan. Those runs' post-apply reads
> left prod at **84** pending against the `3654f6b3f` tree, so production's
> pending count is *not* a figure to quote and is Task 6's first command.

For future applies, prefer the workflow: Actions → *DB Migrate* → Run workflow →
choose `target`, dry run **checked** first, then re-run unchecked. Two
preconditions this 2026-08 text predates: the run parks on the `Production`
environment's required reviewers until a named human approves (ledger §16.2 item
1), and a pre-cutover prod dump must exist first (item 3) — neither is true yet.

### 5. Promote the branch

**STILL OPEN, and the sentence below is stale in both directions.** Re-measured
2026-11-14 against the remote-tracking refs (`git rev-list --count`). **Pin the refs when
you re-run this — the numbers move every time either branch takes a commit: `main`'s
merge moves the outer pair, a `staging`-only commit moves the middle one, and this one
moved while the sentence was being written.** Read at
`origin/main` = `31505cb92`, `origin/staging` = `623c7c128`,
`origin/develop` = `da665dcd0`; a re-fetch ~3h later, with `origin/main` at
`7a97609d0` (22:13 +0100) and `origin/staging` **still** at `623c7c128`, read
**22 / 4 / 1630** for the same three pairs. A third reading, later the same day,
with `origin/staging` since moved to `2a82a62ef`, gives **22 / 5 / 1630**, and
the middle number moved only because of that staging commit (one past
`623c7c128`) — main's tip alone does not change it (`7a97609d0..623c7c128` = 4,
`7a97609d0..2a82a62ef` = 5). The table below is the pinned first capture, not a
live state, and the shape (main pulling away from both) is the actual finding.
The migration-file count did **not** move with those tips:
`git ls-tree -r --name-only origin/main -- supabase/migrations`
counts **755** at both tips.

| Pair | Commits |
|---|---|
| `origin/staging` behind `origin/main` | **19** |
| `origin/staging` ahead of `origin/main` | **4** |
| `origin/main` ahead of `origin/develop` | **1627** |

An earlier capture of the same command, hours before, read **18 / 4 / 1626** at
`origin/main` = `fc705d58d`; both are correct at their own ref and neither is
portable.

So `staging` is neither "53 commits behind `develop`" nor meaningfully behind
`main`: it is **ahead** of `main` — 4 commits at the pinned capture above, 5 as
of `origin/staging` = `2a82a62ef` — and the live staging Go binary reports that
same tip. Re-read 2026-11-14:
`https://backend-staging-new.up.railway.app/api/v1/public/build` →
`{"commit":"2a82a62ef…","started_at":"2026-11-14T20:54:20Z"}`. An earlier
reading in this plan, on 2026-11-13, answered
`{"commit":"623c7c128…","started_at":"2026-11-13T00:55:09Z"}`; each was true at
its own moment, which is why ledger §10.6 re-reads this endpoint instead of
quoting a doc. `develop` is the branch that has fallen out of use. "Bring
`staging` forward from `develop`" would move it backwards.

What is actually owed here is a decision, not a merge: those staging-only
commits — 5 at the `2a82a62ef` tip — need to land on `main` (or be dropped),
and because `db-migrate.yml:40` still triggers `apply-staging` on a push to
`staging`, the branch is a live DB writer even though its deploy lane is
retired. This plan changed no branch.

## Mobile: no mock data on staging

Every `EXPO_PUBLIC_*_USE_MOCK` flag defaults to **mock when absent**, so an
incomplete env does not fail — it quietly serves fixtures.

```bash
cd mobile-app/reactnative
cp .env.staging.example .env.staging   # then fill the CHANGE_ME values
npm run check:env-mocks:staging        # must exit 0 before building
```

The gate derives its flag list by scanning `src/` and `app/`, so a new module's
flag is enforced as soon as it is referenced in code.

Build with the `staging` EAS profile (`eas.json`), which did not exist before —
the `preview` profile carried no env at all, so a staging build shipped with
every mock switched on.

### Backend mock providers

These default to `mock` and must be set in the staging backend environment:

| Variable | Default |
|---|---|
| `CRYPTO_PROVIDER` | `mock` |
| `TRIAGE_ENGINE` | `mock` |
| `MAPS_PROVIDER` | `mock` |

## Paystack: staging MUST use test keys

Staging is meant to mirror production except for money movement — it must
never be able to move real funds. That means the staging Railway backend
service's `PAYSTACK_SECRET_KEY` has to be a `sk_test_…` key (not `sk_live_…`),
and the staging mobile build's `EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY` (`eas.json`
`staging` profile) has to be the matching `pk_test_…` key from the *same*
Paystack test-mode dashboard. `internal/config/validate.go` rejects a key in
the wrong shape (`pk_` where a secret is expected, etc.) but does NOT know
which environment it is running in, so it cannot catch a live key deployed to
staging — that check has to happen by reading the Railway staging service's
actual env vars, which this session did not have access to do.

There have been two known bugs in this area, both fixed 2026-09-25:
- The mobile app's `Linking.openURL(authorization_url)` fallback flow depended
  on the backend's Paystack `callback_url` — which every mobile call site sent
  as an empty string — landing somewhere real after checkout. With no
  `callback_url`, Paystack falls back to the **default callback URL configured
  in the Paystack account dashboard**, which was apparently set once during
  local testing and left pointing at `http://0.0.0.0:8080/api/v1/...` (a
  server bind address, meaningless off that machine). Users saw that raw URL
  in the external browser after a successful card payment. Fixed in PR #224 by
  flipping `useGatewayCheckout.ts`'s `SDK_CHECKOUT_ENABLED` gate to default ON
  (`EXPO_PUBLIC_SDK_CHECKOUT !== 'false'`, opt-out instead of opt-in) so card
  checkout runs inside the in-app Paystack WebView SDK instead — success/cancel
  come back via `postMessage`, so the flow no longer depends on `callback_url`
  or an external browser redirect at all, and no build profile needs to
  remember to set the flag. `EXPO_PUBLIC_SDK_CHECKOUT` itself was later removed
  entirely (PR #227): the in-app SDK is now the ONLY checkout path, with no
  opt-out flag and no `onFallback`/`Linking.openURL` escape hatch anywhere in
  the payments code. **Still needs a manual follow-up**: update the default
  callback URL in the Paystack dashboard (for both the test and live API key
  pairs) away from `0.0.0.0:8080` — belt-and-suspenders, since nothing in the
  app depends on it reaching anywhere real anymore, but a future screen built
  against the raw `initiateXPaystack` → redirect pattern (bypassing
  `useGatewayCheckout`) could still hit it.
- `app/profile/business/register/index.tsx`'s registration-fee flow — the one
  screen not migrated when PR #224 fixed the other seven — was migrated to
  `useGatewayCheckout` in PR #227. The old two-step "open browser, come back,
  tap verify" UI is gone; payment success now completes automatically via
  `onResolved`, same as every other Paystack-funded flow.

## Not covered here

- Cloud Run staging deploys in `deploy.yml` are gated on `vars.GCP_PROJECT_ID`,
  which is unset, so those jobs skip entirely. Railway (branch → environment) is
  the live deploy path.
- `integration-verify` does not run on pushes to `develop`, which is how both a
  mobile typecheck break and an RLS gap previously reached the branch unnoticed.
