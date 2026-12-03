# Runbook — Leaked `.env` Snapshots: Purge & Rotate

**Severity:** High (real credentials were committed to git history).
**Owner:** repo maintainer (must be run from a trusted local clone with push rights).
**Status:** Step 1 (untrack) has been staged in-session. Step 4 is now partly
implemented (see the 2026-11-19 section). Steps 2–3 — history purge and credential
rotation — remain the maintainer's, and Step 3 is the only step that remediates a leak.

---

## What happened

The editor "Local History" extension and agent worktrees wrote real `.env`
snapshots (`.env_YYYYMMDDHHMMSS.local`) under `.history/` and `.agentwork/`, and
these were committed **before** `.gitignore` was hardened. Git kept tracking them.

- **59** tracked secret/`.env` snapshot files (plus the surrounding stale worktree
  trees: `.agentwork/` = 5,688 files, `.history/` = 293 files).
- `.gitignore` already ignores `.history/`, `.agentwork/`, `.env`, `.env_*` — but
  ignore rules do not untrack already-committed files, and do not remove them from
  history.

Untracking (done) removes them from the working tree going forward. **The secrets
still exist in every historical commit** until history is rewritten, and any secret
that was ever committed must be **rotated** — rewriting history does not un-leak a
value that was already pushed.

---

## Step 1 — Untrack (DONE in-session, commit it)

Already staged (files remain on disk, now gitignored):

```bash
git rm -r --cached --quiet .agentwork .history
git commit -m "chore(security): untrack .history/.agentwork stale worktrees + leaked .env snapshots"
```

Verify no secret snapshots remain tracked:

```bash
git ls-files | grep -E '\.env_' | wc -l   # expect 0
```

## Step 2 — Purge from history (DONE 2026-11-30 — the procedure below is what was run)

> **Executed 2026-11-30T17:01Z.** `refs/heads/*` and `refs/tags/*` (203 refs: 201 heads + tags) were
> rewritten with `git filter-repo` in a mirror pinned to the live ref set and force-pushed atomically.
> Proof of the landing was per-ref **tip-tree OID equality** (203/203 identical to the rehearsal), reachable
> commits preserved (4,620), and `GET /repos/…/contents/.history` + `…/.agentwork` answering 404 at the new
> `main` while `backend/` answered 200 as a positive control. The rewritten history is leak-free at every
> published tip; `git log --all --full-history -- .history .agentwork` is **7 commits**, not the 5 the table
> above listed — the two extra are merge commits that default history simplification hides.

If a re-run is ever needed (a grafted branch, a new snapshot leak), these are the commands that were
verified. Never run them from a working clone, and never `main` alone: **every** ref that can reach the leak
must move in one pass, or nothing is deleted — rewriting N−2 refs while one old tip stays put leaves the
blobs reachable and the object-removal request ungrantable, and you pay the CI cost for nothing.

```bash
OUT=/Users/paymax/spotlight-purge; STAMP=$(date -u +%Y%m%dT%H%M%SZ)
git clone --mirror https://github.com/paymax2022/spotlight-latest1.git "$OUT/backup-$STAMP"   # the rollback
git clone --mirror "$OUT/backup-$STAMP" "$OUT/rehearse-$STAMP"                                # the rewrite
cd "$OUT/rehearse-$STAMP"

# Exactly two paths. No globs: '**/.env.*' also matches the 12 tracked .env*.example files on main,
# and '.claude/' is tracked too (10 files). All of the leaked .env snapshots live *under* these two trees.
git filter-repo --invert-paths --path .history --path .agentwork --force

# Gate the push on tree equality: at each long-lived tip the path→blob map must be identical except for
# the removed trees. A non-zero line count means the path set is wrong — do not push.
M="$OUT/backup-$STAMP"; R="$PWD"
for b in main prod staging develop; do
  git -C "$M" ls-tree -r refs/heads/$b | grep -vE '\.(history|agentwork)/' | sort > "$OUT/a.tsv"
  git -C "$R" ls-tree -r refs/heads/$b | sort > "$OUT/b.tsv"
  echo "$b diff_lines=$(diff "$OUT/a.tsv" "$OUT/b.tsv" | wc -l | tr -d ' ')"   # every line must read 0
done

# Refspecs, not --mirror: filter-repo drops `origin`, and `git push --force --mirror` would also try to
# delete refs/pull/*, which GitHub refuses. --atomic means no half-purged branch set.
git remote add purge https://github.com/paymax2022/spotlight-latest1.git
git push --atomic --force purge '+refs/heads/*:refs/heads/*' '+refs/tags/*:refs/tags/*'
```

Rollback: `git -C "$OUT/backup-$STAMP" push --atomic --force` with the same two refspecs.

Two server-side prerequisites, both learned by being refused:

- `main` and `develop` are protected, and **`enforce_admins=false` does not exempt an administrator from
  `GH006: Cannot force-push to this branch`.** `allow_force_pushes` has no scoped endpoint; it changes only
  via `PUT /repos/<owner>/<repo>/branches/<b>/protection`, which *replaces the whole document*. Derive the
  on/off bodies from a `GET` snapshot with `jq` — never retype the required contexts — send `checks` **or**
  `contexts` in `required_status_checks` (both → 422) and always supply `restrictions` (`null` is accepted).
  Diff-prove the pair (`diff ON OFF` = exactly the one flag line), flip both branches, push, restore, then
  re-read the protection document and assert `diff_lines=0` against the snapshot. The window was 61 s.
- A push of this size can die as `send-pack: unexpected disconnect` from local git config alone
  (`http.postBuffer=50MB` forces chunked bodies GitHub's front end drops). `-c push.negotiate=true
  -c http.postBuffer=1073741824` turned a 227 MiB attempt into a 2.34 MiB push.

After the force-push, collaborators reconcile their clones. **Never `git reset --hard` a tree with
uncommitted work** — check first, and rebase if it is dirty:

```bash
git -C <path> status --porcelain          # empty → safe to hard-reset:
git -C <path> fetch --prune origin && git -C <path> checkout main && git -C <path> reset --hard origin/main
# not empty → keep the work:
git -C <path> diff > /tmp/keep.patch
git -C <path> fetch --prune origin && git -C <path> rebase --onto origin/main <old-base> <branch>
git -C <path> apply /tmp/keep.patch
```

### What keeps Step 2 closed, and what it cannot promise

`scripts/ci/check-history-paths.sh` runs in two required lanes (`hygiene …` for the tree check,
`which modules changed` for the full-ancestry check, which needs the `fetch-depth: 0` that lane already
pays for). It is mutation-proved in both directions: a commit that tracks a snapshot path reddens all three
layers, and a commit that adds one and deletes it again — clean tree, clean net diff — is caught by the
ancestry layer alone. The residual it cannot see is a branch that never touches those paths but still
*grafts* pre-rewrite commits, and only if it is merged from a shallow clone; from a full clone the ancestry
layer names exactly those commits. Run `bash scripts/ci/check-history-paths.sh` locally before merging any
long-lived branch.

Three limits this step cannot get past:

- Old SHAs stay fetchable while `refs/pull/*` pins them, so the blobs are *un-published*, not deleted, until
  GitHub garbage-collects. File an object-removal request (public repo, `forks = 0`, `subscribers = 0`).
  Local clones are the other half of that residual: the pre-rewrite objects are still reachable from
  refs on this machine, which is why `git cat-file -e <old-sha>` reports `present` and must not be used as a
  leak test — `git merge-base --is-ancestor <sha> $(git ls-remote origin refs/heads/main | cut -f1)` is.
- A rewrite never un-leaks a value. **Step 3 is the remediation**; the rewrite only stops new readers.
- A rewrite silently rots anything keyed to a commit SHA. `.gitleaks.toml`'s `[allowlist] commits` entries
  were pre-rewrite SHAs, so already-triaged placeholders came back as new findings and the `security` lane
  went from 91 green runs to 0 for 29 red ones; path and regex entries survive a rewrite, commit entries do
  not. The fix is **choosing a matcher that cannot rot**, not maintaining SHAs: PR #1212 re-triaged both
  findings by exact path. The rewritten twins were still derived (`2cc173b0c` → `1c03a293a`, `317568400e3` →
  `1158e65afa`, by unique subject + equal tree OID + equal `git patch-id --stable`) and are recorded in the
  config's comment rather than put back in the bucket — a commit entry suppresses every finding in that
  commit, which is broader than the two paths that already cover them. `security.yml` now prints each entry
  as `reachable` or `stale` against the scanned ref, so the next rewrite reports "the allowlist went stale"
  instead of accusing someone of committing a secret.

Probe caveat, because it caused an earlier mis-size: `git log --all -- .agentwork` prints **nothing** even
though `5526a8bc1` adds 5,688 files under it (history simplification skips merges). Use
`git log --all --full-history -- <path>` for commits and `git ls-tree -r -l <commit> -- <path>` for blob
counts; `git rev-list --all --objects` names each object once, at one path, and undercounts.

## Step 3 — ROTATE every credential that was ever in those files

**This is the only step that actually remediates the leak.** Treat every secret
that appeared in a committed `.env`/snapshot as compromised and rotate it at the
source. Based on the config surface, rotate at minimum:

- Supabase: `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`, anon key, DB password (`DATABASE_URL`).
- Payment/rails providers: Paystack (`sk_*`), Eversend, VertoFX.
- KYC providers: Dojah, Smile ID, Youverify keys.
- Messaging/media: Resend, Termii, Cloudflare R2 (`R2_*`), VideoSDK.
- AI: `ANTHROPIC_API_KEY`.
- Signing seeds / PII key: any Arena Ed25519 seeds, `KYC_PII_ENC_KEY` (re-key + re-encrypt affected blobs).

For each: generate a new value in the provider console, update the deployment
secret store, redeploy, then revoke the old value. **Rotate before or immediately
after the history purge — do not wait.**

## Step 4 — Prevent recurrence

- `.gitignore` already blocks `.history/`, `.agentwork/`, `.env`, `.env_*` (verified).
- **DONE 2026-11-19:** `scripts/check-client-secrets.sh` now fails on this, in three
  places rather than the one the bullet asked for:
  1. any env file (template or not) holding a console-minted provider token
     (`rlwy_proj_`, `rkt_`, `github_pat_`, `gh[pousr]_`);
  2. **any tracked file at all** holding one, which is what catches a token pasted
     into a doc, a script, or a workflow instead of an env file;
  3. any tracked file that is a live env snapshot — `.env`, `.env.local`, the
     timestamped `.env_YYYYMMDDHHMMSS[.local]` artifacts this runbook was written
     about — while `*.example` / `*.sample` / `*.template` / `*.enc` stay exempt.
  Both shapes are `****`-mask-tolerant, so `docs/devops/deployment-matrix.md`, which
  publishes `rlwy_proj_****wtix` previews on purpose, stays green. Rules 2 and 3 use
  git's tracked-file walk (`git grep -IE`, `git ls-files`), never a filesystem walk,
  so `node_modules` and gitignored scratch dirs cannot slow or pollute the scan;
  on this repo the whole guard runs in about 18 s. `scripts/ci/test-check-client-secrets.sh`
  gates all seven behaviours against a throwaway git repo and is a step in the
  `secret-hygiene` job; the rules were mutation-checked (feed them `/dev/null` and
  four cases go red), because a guard that only ever prints ✓ is not a guard.
- Add a pre-commit hook (e.g. `gitleaks`) to block secret commits locally.
  `.githooks/pre-commit` already calls `scripts/check-client-secrets.sh`, so the
  rules above apply locally **only if the hook is installed**:
  `git config core.hooksPath .githooks`. It was not set on the machine where the
  2026-11-19 incident below happened.
- Configure the "Local History" extension to write outside the repo, or ensure the
  worktree/agent tooling never runs inside a tracked path.

## 2026-11-19 — Railway project tokens in a tracked template

Two live `rlwy_proj_…` values were pasted into the tracked root template
`.env.dev.example` as `railway_toke_staging=` and `railway_toke_staging_old=` —
lower-case keys no code reads, added as a note. They were **never committed**, so
nothing shipped; the file was restored from `origin/main`. What the incident
actually exposed is that no control would have noticed had they been committed:
the CI hygiene lane and the pre-commit hook both passed them (fixed above).

Verification performed, all read-only, no value printed:

| Where a credential could sit | Result |
|---|---|
| `git log --all -G 'rlwy_proj_[A-Za-z0-9]{30,}'` (every local + remote ref) | 0 commits |
| GitHub code search, this repo + `spotlight-latest` + `spotlight-new` | 1 file: the masked matrix doc |
| Issue / PR / comment search for `rlwy_proj` | 0 |
| Job logs of the three token-probe runs (`44345729380`, `44351036777`, `44406178859`) | 0 hits in 18 job logs |
| Actions **variables** (plaintext) | 0 token-shaped values; the four values are `true`/`True` |
| Actions **secrets** | `RAILWAY_TOKEN_DEVELOPMENT` / `_STAGING` / `_PRODUCTION` exist — the correct home |

So no usable token value reached GitHub. What did reach GitHub is the *masked*
preview of each bound token in `docs/devops/deployment-matrix.md` (prefix + last 4),
which is what made the identification below possible.

**Which token is which, without reading a secret:** compare last 4 characters.
The matrix records that the 2026-11-16 re-mint bound `…wtix` to development,
`…FCjl` to staging and `…zr4I` to production, and that `…xU87` was revoked. The two
pasted values ended `…rK04` and `…Y8xn` — **none of the four**. Either they are
post-2026-11-16 re-mints that the matrix does not list yet, or they are older
credentials that Railway still considers live. Only the Railway dashboard answers
that, so the maintainer action is unchanged:

1. Railway dashboard → project → Deploy → Tokens (or `railway token list` with an
   admin token): revoke any project token not accounted for by the matrix table.
2. Re-mint per environment and update `RAILWAY_TOKEN_DEVELOPMENT`,
   `RAILWAY_TOKEN_STAGING`, `RAILWAY_TOKEN_PRODUCTION` via
   `gh secret set RAILWAY_TOKEN_STAGING --repo paymax2022/spotlight-latest1`.
3. Add the new last-4 previews back to `docs/devops/deployment-matrix.md` so the
   next paste can be identified the same way.
4. Install the hook: `git config core.hooksPath .githooks`.

Secret scanning is **disabled** on `paymax2022/spotlight-latest1` (the API answers
404 "Secret scanning is disabled on this repository"), which is why no alert ever
existed for the historical `.env` snapshots either. Enabling it — and then push
protection — is the cheapest remaining prevention step and needs repo admin rights.

---

*Untracking is staged. History purge + credential rotation are the remediation and
must be performed by the maintainer. Nothing in this repo automates rotation, and
no secret values were read or printed during this work.*

---

## 2026-11-29 — snapshot census: which deployed credentials were never rotated

Step 3 above asks for *everything that was ever in a snapshot* to be rotated. This section replaces that
with a measured list, so the backlog is finite, ordered, and stated in terms of what is actually running.

Method. Every `.env`-shaped value in the maintainer's `.history/` snapshots (26 files, deleted after this
audit) and in the 13 tracked snapshots of commit `5526a8bc1` was fingerprinted — `sha256`, first 10 hex,
values never printed — and compared against the **deployed** Railway variables of all nine targets:
`backend`, `frontend-web` and `frontend-admin` in `production` (132 +
101 + 22 variables),
`staging` (144 + 100 + 24) and
`development` (80 + 26 +
18) — 116 distinct values in total. Read at 2026-11-29T23:01Z, after the
snapshots were deleted, with `RAILWAY_ENV` unset (see the 2026-11-24 note above for why that variable name
is poison to a Railway CLI call).

> **No fingerprint appears in this document on purpose.** The repository is **public**, and a hash of a live
> secret is a membership oracle: anyone holding a candidate value could confirm it against this file. The
> names, targets and consoles below are enough to act; the fingerprints stay in the local audit artifacts.
>
> Nor does a green `hygiene` lane vouch for anything here. `scripts/check-client-secrets.sh` walks tracked
> content, so it cannot see a snapshot under `.history/` or a blob in history — and `backend/.env` on a
> laptop is not authoritative either (its `SUPABASE_URL` is `localhost:54321`). Deployed variables are the
> only ground truth, which is why this census reads them.

### P0 — readable in this repository's own history **and** still deployed

`5526a8bc1` (2026-06-23) is an ancestor of `origin/main`. Of the nine secret-shaped values it carries, four
are still deployed. The two that matter:

| Value (snapshot name) | Deployed as | Rotate at |
|---|---|---|
| `R2_ACCESS_KEY_ID` | prod/backend, prod/frontend-web, stg/backend, stg/frontend-web, dev/backend, dev/frontend-web | Cloudflare → R2 → Manage R2 API Tokens |
| `R2_SECRET_ACCESS_KEY` | prod/backend, prod/frontend-web, stg/backend, stg/frontend-web, dev/backend, dev/frontend-web | Cloudflare → R2 → Manage R2 API Tokens |

One R2 key pair — the *same* value in all three environments, on `backend` **and** `frontend-web`. Rotate it
first: create the replacement token in Cloudflare, update the six targets, then **delete** the old token.
Deleting is what closes the exposure; a history rewrite cannot substitute for it, and redeploying cannot
either. The pair was publicly reachable in this repository's history from `b189efa5e` (2026-06-03T09:14Z,
which added `.history/frontend-web/.env_20260602121730.local` — a 32-character access-key ID and a
64-character secret, not placeholders) until the 2026-11-30 rewrite: five months and 27 days. It stays
fetchable from `refs/pull/*` pins until GitHub garbage-collects, which does not shorten that window — a
value published for nearly six months must be treated as already read.

Two adjacent facts, so the search for the leak does not stop in the wrong place. `git log -S` on the name
`R2_ACCESS_KEY_ID` finds three tracked files under `.env.example`, and all three are inert: two leave the
values empty and one uses `your-…` placeholders. Only the `.history/` snapshots carried the live pair. And
`5526a8bc1` (2026-06-23) is where the census counted nine secret-shaped values — it is the *widest* snapshot,
not the *first* one; `b189efa5e` predates it for these two keys.

The other two pushed values are Paystack **test-mode** keys (`sk_test_` / `pk_test_` shapes), live on one
target only:

| Value (snapshot name) | Deployed as | Note |
|---|---|---|
| `NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY` | stg/frontend-admin → `PAYSTACK_PUBLIC_KEY` | test mode: no cardholder or settlement exposure; roll it and re-point the webhook |
| `PAYSTACK_SECRET_KEY` | stg/frontend-admin | test mode: no cardholder or settlement exposure; roll it and re-point the webhook |

Production's live `PAYSTACK_SECRET_KEY` is a different value, so production was already rotated — and the
five remaining pushed values (the June `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, two
`MAILGUN_API_KEY` values, `NEXT_PUBLIC_SUPABASE_ANON_KEY`) match **no** deployed variable, so those are
already replaced — but *replaced is not revoked*: confirm deletion in each console.

### P1 — never rotated: still deployed, exposure was the maintainer's disk (snapshots now deleted)

These 27 values are exactly what a deleted snapshot held. Nothing public ever saw them, so this is a
hygiene backlog rather than an incident — but it also proves the last rotation pass stopped at Railway, and
several rows are high-blast-radius: a Supabase service-role key, a PII encryption key, money rails, and
certificate-signing seeds.

The middle column lists the targets that read that exact value today. An arrow marks the interesting cases:
the deployed variable has a different name than the snapshot did, or one target reads the same value under
two names. Two snapshot names can resolve to one deployed key, and a deployed key can be a misspelling.

| Snapshot variable | Deployed as | Rotate at |
|---|---|---|
| `ADMIN_API_KEY` | prod/backend, prod/frontend-admin, stg/backend, stg/frontend-admin | mint a new value, deploy it, then revoke the old |
| `ARENA_AWARD_SIGNING_SEED` | prod/backend, stg/backend | mint a new seed; re-sign or grandfather outstanding awards |
| `ARENA_SIGNING_SEED_FIRSTAID` | prod/backend, stg/backend | mint a new seed and keep the old key in the trust list |
| `ARENA_SIGNING_SEED_PRACTICAL` | prod/backend, stg/backend | mint a new seed and keep the old key in the trust list |
| `ARENA_SIGNING_SEED_THEORY` | prod/backend, stg/backend | mint a new seed and keep the old key in the trust list |
| `ASSOC_CARD_SIGNING_SECRET` | prod/backend, stg/backend | mint a new secret; cards signed with the old one must be re-issued |
| `BREVO_API_KEY` | prod/backend, stg/backend | Brevo → Settings → SMTP & API |
| `DATABASE_URL` | stg/backend | Supabase → Settings → Database → reset the role password — staging only |
| `DOJAH_PRIVATE_KEY` | prod/backend, stg/backend · dev/backend → `DOJAH_PRIVATE_KEY`, `DOJAH_SECRET_KEY` | Dojah console — development also stores it as `DOJAH_SECRET_KEY` |
| `DOJAH_SECRET_KEY` | prod/backend, stg/backend | Dojah console |
| `DOJAH_TOKEN_ID` | prod/backend, stg/backend | Dojah console |
| `EVERSEND_CLIENT_SECRET` | prod/backend, stg/backend → `EVERSEND_CLIENT_ID`, `EVERSEND_CLIENT_SECRET` | Eversend partner console — equals `EVERSEND_CLIENT_ID` in prod and stg |
| `INSURANCE_MYCOVER_API_KEY` / `INSURANCE_MYCOVER_WEBHOOK_SECRET` | prod/backend, stg/backend → `INSURANCE_MYCOVER_API_KEY`, `INSURANCE_MYCOVER_WEBHOOK_SECRET` | MyCover console — one value serves the API key **and** the webhook secret |
| `KYC_PII_ENC_KEY` | stg/backend, dev/backend | re-key **and** re-encrypt the affected rows (Step 3) — staging + dev only → re-encrypt, not just swap |
| `LIVEKIT_API_KEY` | prod/backend, prod/frontend-web, stg/backend, stg/frontend-web | LiveKit Cloud → project keys |
| `LIVEKIT_API_SECRET` | prod/backend, prod/frontend-web, stg/backend, stg/frontend-web | LiveKit Cloud → project keys |
| `MAPLERAD_SECRET_KEY` | prod/backend, stg/backend | Maplerad console |
| `MAPS_GOOGLE_KEY` | prod/backend, prod/frontend-web, stg/backend, stg/frontend-web | Google Cloud → Credentials (restrict it by API and referrer while you are there) |
| `PAYSTACK_SECRET_KEY` | stg/backend, stg/frontend-web | Paystack → Settings → API keys (roll, then re-point the webhook) — staging only, and `sk_test_` shaped — production holds a different value |
| `QUIDAX_API_KEY` | prod/backend, prod/frontend-web, stg/backend, stg/frontend-web | Quidax → API management |
| `QUIDAX_WEBHOOK_SECRET` | stg/backend, stg/frontend-web | Quidax → webhook signing secret — staging only |
| `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | prod/backend · stg/backend → `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY` · stg/frontend-admin, stg/frontend-web, dev/backend, dev/frontend-admin, dev/frontend-web | Supabase → Project Settings → API Keys — same value as the service-role key in staging; production calls it only `SUPABASE_SECRET_KEY` |
| `TERMII_API_KEY` / `TERMIL_LIVE_API_KEY` | prod/backend, stg/backend | Termii → API keys — deployed only as the misspelled `TERMIL_LIVE_API_KEY` |
| `VTPASS_API_KEY` | prod/backend, prod/frontend-web, stg/backend, stg/frontend-web, dev/backend | vPass console |
| `VTPASS_SECRET_KEY` | prod/backend, prod/frontend-web, stg/backend, stg/frontend-web, dev/backend | vPass console |

### How this compares with Step 3's guessed list

Step 3's *"rotate at minimum"* list was written from the config surface, not from the deployments.
Measured against the 187 distinct variable names live across the nine targets, it is right about most
families (Supabase, R2, Paystack, Termii, Eversend, Dojah, the Arena seeds, `KYC_PII_ENC_KEY`) and
wrong in both directions:

- **Step 3 names seven things no deployment carries**: `SUPABASE_JWT_SECRET`, `ANTHROPIC_API_KEY`, VertoFX,
  Smile ID, Youverify, VideoSDK and Resend — none of those strings appears in any of the 187 names. Those are
  dead instructions: the integration is gone, so the rotation can neither be performed nor verified as
  written. One caveat before deleting a row: **a name can be aliased, not absent.** Termii is deployed, but
  only as `TERMIL_LIVE_API_KEY`, and Google Maps only as `MAPS_GOOGLE_KEY`.
- **Nine live families appear nowhere in Step 3**: MyCover (`INSURANCE_MYCOVER_API_KEY` and the webhook
  secret, which share one value), LiveKit, Maplerad, Quidax, vPass, Brevo, `MAPS_GOOGLE_KEY`,
  `ADMIN_API_KEY` and `ASSOC_CARD_SIGNING_SECRET`. Every one of them is in the P1 table above.

So: work from the P1 table, then re-run this census. A row disappearing is the only proof that a rotation
reached the deployment rather than just the dashboard.

### Deliberately left off the action list

- **Public by design** (6 values across 8 names): `DOJAH_PUBLIC_KEY`, `DOJAH_PUBLIC_KEYS`, `INSURANCE_MYCOVER_PUBLIC_KEY`, `MAPLERAD_PUBLIC_KEY`, `NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY`, `PAYSTACK_PUBLIC_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `VTPASS_PUBLIC_KEY` — display values, publishable or anon keys and verification keys. Some are compiled into the shipped
  bundles. Roll them only where the provider rotates them alongside the secret they pair with.
- **Already superseded locally** — `DEVELOPMENT_RAILWAY_TOKEN`, `STAGING_RAILWAY_TOKEN` (both historical
  values), `CAC_VAS_API_KEY`, and the `DATABASE_URL` / `WS_TICKET_SIGNING_SECRET` values in the
  `.env.dev_*.example` snapshots match no deployed variable. Note the staging `DATABASE_URL` in the P1 table
  is a *different* value that is still live. Superseded here means that snapshot value only: as of
  2026-12-03 the backend reads the live CAC credential from `CAC_API_KEY` (untracked `backend/.env`), with
  `CAC_VAS_API_KEY` kept as an override, so the business-registry rail is credential-backed, not dead.
- **Unverifiable from the deployments** — snapshot names that exist in no live config and in no Railway
  target: `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET`, `VIDEOSDK_API_KEY`, `BILLING_*`, `BNPL_*`,
  `PAYOUT_*`, `DISBURSE_*`, `CAC_VAS_CONSUMER_SECRET`, `MAPLERAD_WEBHOOK_SECRET`, and a Railway token stored
  under the typo `RPRODUCTION_AILWAY_TOKEN`. Nothing here proves the provider still honours them.

### Four config defects the census surfaced while proving itself

1. **One value, two names.** `EVERSEND_CLIENT_ID` equals `EVERSEND_CLIENT_SECRET` in production and staging,
   and `INSURANCE_MYCOVER_API_KEY` equals `INSURANCE_MYCOVER_WEBHOOK_SECRET` in both. Rotating one half of
   such a pair silently breaks whichever caller reads the stale name.
2. **A service-role key used as a secret key — and named differently per environment.** Staging runs one
   value as both `SUPABASE_SECRET_KEY` and `SUPABASE_SERVICE_ROLE_KEY`; development calls it
   `SUPABASE_SERVICE_ROLE_KEY`; production calls it `SUPABASE_SECRET_KEY`. The three environments are not at
   equivalent privilege levels, and renaming the variable in code changes who can bypass RLS.
3. **Misspelled variables are load-bearing.** Production and staging read
   `TERMIL_LIVE_API_KEY`. Correcting the spelling in code without adding the corrected variable to Railway
   flips the service onto an unset value. (`MONNIFY_SECCRET_KEY` was the other example; it no longer matters —
   the misspelt name meant Monnify was never configured, and the provider has since been removed.)
4. **Staging runs two Paystack integrations, both in test mode.** Its `backend` and `frontend-web` share one
   `PAYSTACK_SECRET_KEY`, while `frontend-admin` has a different one — and the `frontend-admin` value is the
   test key that is also readable in git history. Both staging values are `sk_test_` shaped, so no staging
   path can evidence a live charge, and a checkout started from the admin console does not exercise the same
   integration as one started through the API.

### Still outstanding after this census

- **Step 2 (history rewrite) was run on 2026-11-30T17:01Z.** All 203 refs moved in one atomic push; per-ref
  tip-tree OIDs proved identical to the rehearsal at 203/203, and `.history` / `.agentwork` answer 404 from
  the contents API at the new `main` while `backend/` answers 200. That closed the *published* exposure of
  `7b1dfb5b1`, `adb3dad15`, `b189efa5e`, `5526a8bc1` and `c0787befb`; it rotated nothing, so the P0 row is
  still rotate-first.
- **The commit count is 7, not 5.** `git log --all --full-history --format=%H -- .history .agentwork` adds
  the two merge commits `f947c517d` and `d47a2f970` that the default (simplified) `git log -- .history`
  hides. It does not change the purge set — `filter-repo` works on paths, not commit lists — but it changes
  what "we checked every commit" means, and it is why `scripts/ci/check-history-paths.sh` runs `--full-history`.
- **Local refs are the residual the rewrite cannot reach.** On the maintainer's clone, 122 of 133 local heads
  still descend from pre-rewrite history: 106 are stale copies of refs the server also has, at its rewritten
  SHA (a `git fetch --prune` plus a rebase fixes each), and 18 exist nowhere on the server at all. All 122 keep the old
  objects alive, which is why `git cat-file -e <old-sha>` reports `present` and must never be used as a leak
  test — `git merge-base --is-ancestor <sha> "$(git ls-remote origin refs/heads/main | cut -f1)"` is. They are
  other sessions' in-flight branches, so retiring them is a per-branch decision; the per-branch test is
  `git log --format=%H --full-history <ref> -- .history .agentwork | wc -l`, or the whole thing at once:
  `bash scripts/ci/check-history-paths.sh` from any checkout that has the guard.
- **4 files of another project's agent memory are tracked on `main`**, and no history rewrite touches them:
  `.claude/projects/-Users-paymax-Desktop-wordpress-spotlight-new/memory/{MEMORY,project_auth_gaps,project_fintech_build_state,project_voting_engine}.md`
  (499 / 1,189 / 6,633 / 4,347 bytes; no credential-shaped strings found in them). Two of the four are
  byte-identical to copies that sat inside `.agentwork/`, so the purge removed the historical duplicates and
  left the live originals. Untrack with `git rm --cached -r .claude/projects` if that exposure is unwanted -
  it is a separate decision from Step 2, and this repository's own `.claude/{agents,hooks,skills}` are
  intentional and must stay.
- **Secret scanning is disabled** on this repository (the API answers 404), so no provider notification will
  ever arrive for any of the above.
- Other clones, editor backups and Time Machine snapshots on any machine that held `backend/.env` are not
  auditable from here and are not covered by this list.
- The census is a point-in-time read (2026-11-29T23:01Z). Re-run it after each rotation pass rather than trusting
  this table forever — a row disappearing from P1 is the proof that a rotation actually reached Railway.
