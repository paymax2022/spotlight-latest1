# Post-Incident Report — DB-002 (proposed): non-prod Supabase unreachable, staging reads stall to ~99 s

**Date:** 2026-12-20
**Duration:** **28 h 54 min**, closed by replacement — first CI red ≈19:32Z on **2026-12-20**
(train `50666034675`, run `18:54:28Z` → `19:38:03Z`), resolved **2026-12-22T00:26:03Z** when the
staging backend's `/readyz` first read `db: up` on the new project. See *Resolution (2026-12-22)*.
One project was affected: `spotlight-staging` `wnicsubiznmishkmunsv`, which local development
shares, so the staging *and* development planes read `db: down` together.
*(Two figures in this report's first revision were arithmetically wrong against its own start
stamp and are corrected here: the in-flight measurement at 2026-12-21T00:33Z is 5 h 01 min from
19:32Z, not 7 h 01 min, and the closure is 28 h 54 min, not the 4 h 54 min that dropped a day.)*
**Severity:** P2 (non-production only; production healthy throughout)
**Author:** Qoder — frontend-web session

Template source: `docs/runbook/incident-response.md` §5. Related playbook: §3 DB-001
(Supabase pool exhaustion) — same tables, different fault, and it is **not** this incident:
nothing here presents `connection pool exhausted`.

## Summary

The staging Supabase project `wnicsubiznmishkmunsv` stopped completing any request that has to
reach Postgres. `frontend-web`'s server components `await` those reads with no deadline, so
`https://frontend-web-staging-new.up.railway.app` eventually answered `/` — after **99.2 s** — which
is what a visitor experiences as "unreachable / time out". Development is in the same state.
Production answered the identical pages in 0.9–1.2 s and served real data, so no customer was
affected; the release train and the non-prod planes are what is blocked.

The app was already degrading correctly — the logs show the fallback branches firing — it was doing
it after waiting out the whole upstream timeout, so the copy that handles a dead database arrived
too late for anyone to see it.

## Timeline (all times UTC, 2026-12-20)

| Time | Event |
|------|-------|
| ≈19:32 | Release train `50666034675` (main@`e85b3b258`): `release gate` printed **proceed**, then `supabase db push (staging)` failed twice with pooler connect timeouts. *(derived: the parallel incident card records the state at 20:12:53Z as "~40 min after the red")* |
| 20:12:53 | Parallel session's card: staging + development `/readyz` = `db: down`, production = `db: up`. |
| 20:19 | This session re-probed `/readyz` (credential-free): prod **200** `db: up` 0.61 s · staging **503** `db: down` 0.69 s · dev **503** `db: down`, `redis: degraded` 1.31 s. |
| 20:24 | 14 public staging routes timed against the live fault (census below). |
| 20:29 | Staging web container logs (400 lines, 26,103 B): **21** Cloudflare 522 bodies naming `wnicsubiznmishkmunsv.supabase.co`, plus `[academy/catalogue] settings unavailable`. |
| 20:3x | App-side fail-fast implemented and guarded **locally**. Nothing deployed. |
| 20:38:49 | Re-probe `/readyz`: prod **200** `db: up` 0.65 s · staging **503** `db: down` 0.87 s · development **503** `db: down` + `redis: degraded` 1.28 s. Fault still open. |
| 20:38 | Staging `/open-mic` **20.37 s total but 0.60 s to first byte**; `/about` 0.53 s. See "the stall is invisible until the stream closes". |
| 20:38 | Train `50666034675` untouched: `completed/failure`, updated 19:38:03Z — nobody reran it, and no push has reached `main` since `e85b3b258` (the newest `Release …` run is still that one). |
| 20:47–20:52 | Round 4 measured the rest of the Open Mic public surface against the same live fault: `/open-mic/<slug>/entries` 20.02 s, `/finale` 20.14 s, `/entry/<artist>` 19.88 s, `/service-details/open-mic-competition` 20.38 s. Each is guarded locally in this session. |
| 21:07:57 | Re-probe, both layers. Backend `/readyz`: staging **503** `db: down` 0.93 s · development **503** `db: down` + `redis: degraded` 1.39 s · production **200** `db: up` 1.00 s. Frontend staging: `/` **98.76 s**, `/open-mic` **20.59 s**, `/season-2` **20.07 s** — all still HTTP 200, all still stalling. CI: still `completed/failure`, updated 19:38:03Z, no new push. **Fault open at ≥ 95 min.** |
| 21:12:20 | Third-pass timings measured on the live fault (table above): the four newly guarded routes still cost 19.9–20.5 s on staging because none of this is deployed. |
| 21:18:04 | Re-probe: staging `db: down` 0.79 s · development `db: down` + `redis: degraded`. Still open. |
| 21:19:01 | Production cross-check (`www.spotlightng.com`): `/` 3.31 s, `/open-mic` 1.51 s, `/season-2` 1.25 s, `/service-details/open-mic-competition` 1.32 s — the same route set, 15–66× faster, with real data. |
| 21:2x | Round 5–6 code and guards written red-first (1 of 35 → 7 of 67 → 1 of 68 predicted failures, then green). Mutation battery re-run: 38/38 then 1/1, **0 restore mismatches**, 20 files `cmp`-identical to their pre-battery backups. `tsc --noEmit` rc=0; whole `tests/unit` 3245/3245 — that total is the pre-carrier tree, `main` collects 3762 (§"Proof" below). |
| 21:38:13 | Fourth `/readyz` re-probe: staging **503** `db: down` 0.91 s · development **503** `db: down` + `redis: degraded` 1.73 s · production **200** `db: up` 1.80 s. Fault still open; nothing has changed since 20:19 beyond the elapsed time. |
| 21:41:31 | Frontend layer at the same state: staging `/` **98.17 s**, `/open-mic` 20.69 s, `/season-2` 20.01 s, `/talent-vault` 19.88 s, `/open-mic/open-mic-dev` 20.05 s — all HTTP 200, first byte 0.39–0.75 s. Identical to 21:07, as expected: the fail-fast work is local only. |
| 2026-12-21 00:03 | PR **#1300** opened from the carrier worktree (`fix/ssr-read-deadline` @ `9a2b83d65`, base `e85b3b258`, 29 files, +1193/−74). Not merged. |
| 2026-12-21 00:08→00:37 | One required lane reddened on #1300 and was **attributed, not assumed**: `frontend-web (regression + money + contract + tsc + lint) / verify` step 8 `npx vitest run tests/unit/contests tests/unit/voting` timed out at the default 5000 ms on the *first* test of `tests/unit/contests/preview-overlays.spec.ts:226` (a sharp-rasterising file). Locally the same step is 89 files / 904 tests green, and an instrumented copy of the resolver showed **246 calls, 0 root fallbacks, 0 misses** for that directory — the module graph my `vitest.config.ts` change produces is byte-for-byte the same set of answers there, so the config is not the mechanism. `gh run rerun 50698586695 --job 156441996367` → attempt 2 **success** in 171 s; required contexts **14/14** green. An earlier single-file A/B that suggested my config cost +1.9 s was **cold-cache noise**: alternating warm runs gave 1.96/1.67 s (plugin) vs 1.70/2.07 s (aliases). |
| 2026-12-21 00:27 | `/readyz`: prod **200** `db: up` 0.47 s · staging **503** `db: down` 0.80 s · development **503** `db: down` + `redis: degraded` 1.10 s. Still open, ~7 h after the CI red. |
| 2026-12-21 00:33 | Supabase-layer probes (see Root Cause): CLI session exists, `projects list` = 2 projects both `ACTIVE_HEALTHY`, `branches list` = `null`, `migration list --linked` = **HTTP 544 login-role connection timeout**, staging pooler tenant = TCP-open-but-silent vs prod pooler tenant = instant `FATAL`. Direct hosts for **both** projects are AAAA-only. |

## Route census — staging, no cookies, 2026-12-20T20:24Z

| Route | HTTP | Time | Bytes | Server read |
|---|---|---|---|---|
| `/` | 200 | **99.24 s** | 90,746 | `readAcademyPriceFloor` + `getAcademyCatalogue` (6 reads) |
| `/service-details/film-academy` | 200 | **99.11 s** | 64,987 | `getAcademyCatalogue` |
| `/open-mic` | 200 | 20.10 s | 20,083 | `listContests` |
| `/season-2` | 200 | 20.10 s | 64,618 | `listSeasons` |
| `/open-mic/winners` | 200 | 20.06 s | 28,240 | `listContests` + `listSubmissions` |
| `/talent-vault` | 200 | 19.93 s | 38,842 | `getPublicContests` |
| `/programs` | 200 | 1.55 s | 37,141 | static content |
| `/open-mic-competition` | 307 | 1.35 s | 19,526 | redirect |
| `/voting` | 200 | 1.34 s | 28,756 | client-side reads |
| `/contestants` | 200 | 1.19 s | 38,629 | client-side reads |
| `/crowdfunding` | 200 | 1.19 s | 33,175 | client-side reads |
| `/about` | 200 | 1.03 s | 41,796 | static content |
| `/media-room` | 200 | 1.03 s | 49,297 | static content |
| `/stem/contests` | 307 | 1.18 s | 30 | redirect |

The split is clean: **every route that awaits a Supabase read in its server component is slow, and
every route that renders static content or defers its reads to the browser is not.** Six of fourteen
public routes probed are affected. The same fault, measured earlier against prod, cost 0.87 s
(`/`), 1.01 s (`/season-2`), 1.15 s (`/open-mic`) — so the stall is the database, not the page.

A second pass (20:33Z) covered the dynamic public pages and the backend-dependent ones:

| Route | HTTP | Time | What it reads |
|---|---|---|---|
| `/open-mic/nope` | 200 | **20.04 s** | `getContestBySlug` → `getLeaderboard` (SSR) |
| `/vote/nope/nope` | 200 | **20.41 s** | `generateMetadata` in `app/vote/[contestSlug]/[contestantSlug]/layout.tsx` — 3 reads + a photo resolve |
| `/services` | 200 | 1.29 s | no awaited Supabase read |
| `/restaurant` | 200 | 1.27 s | no awaited Supabase read |
| `/impact`, `/earn` | 200 | 1.35 s | static content |
| `/crowdfunding/<uuid>` | 200 | 1.17 s | client-side read |
| `/user-dashboard` | 307 | 1.09 s | redirect; fast, which corroborates that `middleware.ts`'s `getUser()` makes **no** request for a cookie-less visitor |

Two things this pass settled:

- **The voting pages are exposed.** The page file is `'use client'`, so the stall is not in it — it is
  in the server `layout.tsx` above it (`createAdminClient()` at line 60, three sequential reads inside
  `generateMetadata`). A shared vote link is exactly what a contestant sends during a contest, and its
  metadata blocks for ~20 s.
- **HTTP 200 does not mean the page worked.** `/open-mic/nope` returned 200 because Next flushed the
  stream and rendered the not-found boundary inside it — the body contains "This page could not be
  found" twice. Status code alone would have hidden this fault; only the timing and the body show it.

### The stall is invisible until the stream closes

At 20:38 the same staging route reports **`time_starttransfer` 0.60 s** and **`time_total` 20.37 s**
for `/open-mic`. The shell is served at speed; the awaited read settles ~20 s later inside the open
stream. Two consequences for anyone measuring this incident:

- A monitor keyed on TTFB, or a smoke test that stops at first byte, reads a *healthy* page. Only a
  total-time or full-body assertion catches this fault — `--max-time` plus `%{time_total}` both.
- The visitor experience is a blank region (or a spinner) on a page that appears to have loaded, which
  is how "unreachable / time out" gets reported for a site that is answering 200s.

## A fast 401 from the Supabase edge is not a recovered database

At 21:05 the REST root of **all three** projects — staging, development, production — answered
`401 Unauthorized` in **0.41–0.51 s**. Read alone, that looks like recovery: the host is up, it is
answering in half a second, and production answers identically because production *is* healthy. It
would have been a false all-clear.

The reason is the order PostgREST does its work in: an unauthenticated request is rejected on the
JWT/apikey check, which needs no database round-trip. Only a request that passes auth has to wait for
a connection, so an outage in the Postgres tier is invisible to the pre-auth path. The same file
proved it in the other direction: with the same shape of probe, the staging *pages* that do send a
key still cost 20–99 s at the same minute. Two corollaries for the next person on this incident:

- Ask the app, not the edge. `/readyz` on the backend (a real `SELECT 1`) and `%{time_total}` on a
  guarded public route are the two signals that move together; `curl https://<ref>.supabase.co/rest/v1/`
  is not one of them.
- Treat a *changed* signal as a hypothesis, not a verdict: the 401s are a genuine observation (the
  edge is up, which is why the failure mode is 522 rather than DNS or TLS) and it narrows the fault to
  PostgREST→Postgres. That is the useful part.

### Third pass — the rest of the Open Mic surface, 21:12Z (still `-L`, no cookies)

| Route | HTTP | Total | TTFB | Bytes | Server read |
|---|---|---|---|---|---|
| `/open-mic/nope/entries` | 200 | **20.23 s** | 0.59 s | 31,507 | `getContestBySlug` + `getLeaderboard` |
| `/open-mic/nope/finale` | 200 | **19.91 s** | 0.49 s | 31,316 | `getContestBySlug` + `getFinalePlaylist` (nested `getContestById`) |
| `/open-mic/nope/entry/nope` | 200 | **19.87 s** | 0.47 s | 32,051 | `getContestBySlug` + `getLeaderboard` |
| `/service-details/open-mic-competition` | 200 | **20.51 s** | 0.98 s | 28,071 | `listContests` + `getLeaderboard` (two reads, one helper) |
| `/open-mic/nope/apply` | 200 | 0.64 s | 0.53 s | 26,480 | auth redirect fires before any read |
| `/open-mic/nope/enter` | 200 | 1.14 s | 1.00 s | 26,480 | auth redirect fires before any read |
| `/apply/open-mic-competition` | 200 | 2.39 s | 2.22 s | 26,480 | auth redirect fires before the edition read |

The last three are the same 26,480-byte sign-in landing, so **an anonymous probe cannot see those
routes' cost at all** — `middleware.ts` answers before the page function runs. They are guarded for
the signed-in path (which is the only path where they render), and the honest statement about them is
"not measurable without a session", not "fast". The four rows above it are the second batch of surfaces
that needed the deadline, and the total count of measured-then-guarded public reads is now **10**.

## CI-side state at 20:38

The `security` run for the same push (`50666034673`) is also red, and it is **not** this incident:
`trivy (filesystem — deps + IaC misconfig)`, `npm audit (frontend-web)`,
`npm audit (mobile-app/reactnative)` and `govulncheck … (mobile-app/reactnative/backend)` are the
standing advisory gates (`npm audit (frontend-web)` is the unowned
[PR #1297](https://github.com/paymax2022/spotlight-latest1/pull/1297) critical, patched only at vite
8.3.7). Attributing those four reds to the database would hide the two that are:
`migrate staging database / supabase db push (staging)` and
`smoke Development (frontend-web, true, 411c765e514078b0)`, with the staging and production legs
`skipped` behind them.


## Root Cause

**Upstream (the actual outage).** The **`spotlight-staging` project `wnicsubiznmishkmunsv`** — one
project, which local development shares (`docs/devops/staging-environment-setup.md` §Decided topology:
the free plan holds 2 projects, so there is no separate dev database) — stopped completing anything that
has to reach Postgres. Four independent views of the same fault:

- Backend plane: `GET /readyz` on staging **and** development reports `db: down` while Redis is up —
  two planes, one database behind them.
- Web plane: the staging app's own logs contain Cloudflare **522** bodies for
  `wnicsubiznmishkmunsv.supabase.co` — 522 means Cloudflare connected to the origin and got no
  response, which is why the app's failure time equals Cloudflare's ~100 s origin wait rather than
  any number the app chose.
- The pooler (Supavisor) answers `FATAL: (ECIRCUITBREAKER) failed to retrieve database credentials
  after multiple attempts` — it cannot reach the project's Postgres.
- **Supabase's own control plane cannot reach it either.** Re-measured 2026-12-21T00:33:10Z with the
  authenticated CLI (2.98.1): `supabase migration list --linked` →
  `unexpected login role status 544: {"message":"Failed to create login role: Connection terminated
  due to connection timeout"}`. That request is `api.supabase.com` provisioning a temporary role inside
  the project's database, so the timeout is upstream of anything we control. The same listing still
  prints `"status": "ACTIVE_HEALTHY"` for the project, and `status.supabase.com` stayed green
  throughout — both are control-plane labels, not a liveness probe, and neither contradicts the 544.
  `supabase branches list --project-ref wnicsubiznmishkmunsv` → `null`, so no preview branch is involved.

A credential-free differential that separates "the pooler process is down" from "this tenant's
database is unreachable" (raw startup packet to the pooler, no password sent, 2026-12-21T00:33Z): TCP
connects to `aws-1-eu-west-1.pooler.supabase.com:5432` and `:6543`, but the **staging** tenant
`postgres.wnicsubiznmishkmunsv` never sends a single Postgres protocol message in 12 s — the pooler is
hanging while it tries the upstream. A **prod** tenant on its regional pooler answers immediately with
`FATAL (ENOTFOUND) tenant/user … not found`, i.e. that pooler is alive and replying. So the process is
up; the database behind this one tenant is not.

**Why there is no CI-side workaround.** `db.<ref>.supabase.co` resolves **AAAA-only, no A record**
(re-checked 2026-12-21 with `dig A`/`dig AAAA` against 1.1.1.1 for *both* projects — production's direct
host is IPv6-only too) while `aws-1-eu-west-1.pooler.supabase.com` returns three A records, so an
IPv4-only GitHub runner can reach that Postgres *only* through the pooler that is failing. The runner
has no second route, and neither does the schema: `supabase db push` from any IPv4-only client needs the
same pooler, and the CLI's own login-role path (above) is the other door and it is closed too.

**Contributing cause in this repo (the part we own).** No Supabase read in the server render had a
deadline. `createAdminClient()` took no timeout option, so a dead origin cost a page however long
the network took, and `getAcademyCatalogue` awaits **six** reads in sequence — a per-request timeout
would have multiplied, not bounded, the wait.

`src/middleware.ts:140` awaits `supabase.auth.getUser()` on every matched route with no timeout
either (`@supabase/auth-js` `dist/main/lib/fetch.js` contains no `AbortSignal` and no `setTimeout`).
It is **not** the cause of the anonymous stalls above: `_getUser` returns `AuthSessionMissingError`
without issuing a request when there is no `access_token` cookie, so a signed-out visitor never
touches the network there. It is a separate exposure for **signed-in** visitors on every route,
unproven locally because it needs a real session — see Prevention.

## Impact

- Affected users: **zero on production** (prod `db: up`, pages serving real prices/contests).
- Financial impact: none. No money path is involved; no wallet, transfer, or Paystack call is in
  this route set.
- Data impact: none lost. But migrations `20272700000000`, `20272800000000`, `20272900000000` are
  applied to **no remote database** — they exist only in the local `supabase_db_spotlight`
  container, so main's schema and both non-prod planes have drifted apart until the retry lands.
- Release impact: train `50666034675` verdict `proceed` with
  `development=not-shipped staging=not-shipped production=not-attempted`;
  `migrate-staging` and `smoke-development` red, staging and production legs skipped.
- Staging as a verification environment: unusable for anyone who logs in or browses past the static
  pages — a reviewer would reasonably file "site is down".
- SLA breach: no formal SLA on non-prod.

## Fix Applied

Nothing was committed, pushed, or deployed in this session — see Prevention for what is queued.

1. **Diagnosis with a cross-plane proof**, so the repair is not guessed: `curl --max-time 112` per
   route (timing), `/readyz` per plane (DB state), `railway logs --service frontend-web -e staging`
   (the 522 bodies naming the project host). A single staging service was ruled out as the culprit:
   the `staging-Old` service hangs identically, and two services share one database.
2. **A bounded read deadline** for server renders (frontend-web), opt-in per client:
   - `src/lib/supabase/readDeadline.ts` — `SSR_READ_BUDGET_MS = 2500`,
     `newSsrReadDeadline()`, and `createDeadlineFetch()`, which aborts at an absolute epoch instant
     and refuses later reads on that client outright.
   - `src/lib/supabase/server.ts` — `createClient` / `createAdminClient` accept
     `{ deadlineAt }` via `global.fetch`. **No behaviour change when the option is absent**, which
     is what keeps the other ~320 call sites untouched.
   - Callers that needed it: `getAcademyCatalogue` (one deadline across its six reads and the two
     nested readers), `listSeasons` (both `/season-2` consumers), `listContests` +
     `listSubmissions`, `getPublicContests`, `getContestBySlug` + `getLeaderboard`, and the pages
     `/`, `/open-mic`, `/open-mic/winners`, `/open-mic/<slug>`, `/season-2`, `/talent-vault` and the
     `generateMetadata` of `/vote/<contest>/<contestant>` (server layout above a client page).
   - Round 4 finished the Open Mic surface: `/open-mic/<slug>/entries`, `/finale`, `/entry/<artist>`,
     `/apply`, `/enter`, `/service-details/open-mic-competition` and `/apply/open-mic-competition`.
     The option was threaded into the helpers that make reads *inside* themselves —
     `getContestById` and `getFinalePlaylist` (the finale page stalls through the nested read), and
     `getActiveOpenMicEdition` / `loadOpenMicEditionSteps` (the programme page costs two reads).
     Every page issues **one** `newSsrReadDeadline()` and spends it across all of its reads, so a page
     pays 2.5 s, not 2.5 s × N.
   - Rounds 5–6 followed the *signed-in* reads on those pages. `readHandinRecord` → `getHandinInheritance`
     → `readOpenMicApplications` each accept `{ deadlineAt }` now, and both call sites —
     `/open-mic/<slug>/enter` and `/open-mic/<slug>/apply` — pass the page's deadline. The auth leg
     (`requireUser()`) is deliberately left unbounded; see the note in the prevention section.
3. **A deliberate decision not to add fallbacks.** Five of those routes answer a missing row with
   `notFound()`, which makes a `.catch(() => null)` look like the tidy fix. It is wrong here: this is
   the page a contestant shares, and during a database blip a swallow would tell them their own link
   is broken. `app/error.tsx` ("Something went wrong … Try again") is the degradation this repo
   already authored for a failed read, so those routes take the deadline only and let the error
   propagate — the fix is that the honest error surface arrives in 2.5 s instead of after 20 s. The
   census test asserts the *semicolon* (`getContestBySlug(slug, { deadlineAt });`) precisely so that
   adding a swallow in a future tidy-up reddens a test (mutants M18, M19, M32).
   - An abort arrives as `{ data: null, error }`, not a rejection, because `PostgrestBuilder.then()`
     catches it (`hint: "Request was aborted (timeout or manual cancellation)"`) and
     `fetchWithRetry` never retries an aborted request — so every page lands on the degradation
     branch it already had.
4. **Proof, red-first.** `tests/unit/perf/supabase-read-deadline.spec.ts` — **68 tests** — runs
   against a real local HTTP origin that accepts connections and never replies, so an unbounded read
   fails by *timing out* rather than by an assertion I could have written wrong. Each round's tests
   were written first and observed failing before the implementation existed: 7 failed of 25 in the
   first round, 6 of 32 in the second, 1 of 35 after the vote-link metadata was added, **17 of 51** in
   round 4, **7 of 67** in round 5, and **1 of 68** in round 6 — the predicted set every time, and
   green (25/25, 32/32, 35/35, 51/51, 57/57, 67/67, 68/68) afterwards. Two older Open Mic guards had
   to be repaired rather than deleted because they pinned the pre-deadline call shapes:
   `tests/unit/openmic/open-mic-params.spec.ts` (needles now stop before the closing paren) and the
   `toHaveBeenCalledWith()` assertion in
   `tests/unit/openmic/active-edition.test.ts` (now it forbids specifically an option that *widens the
   row set*, since a deadline is a legitimate argument). Re-measured on the `main`-based carrier tree:
   **`tsc --noEmit` rc=0** and this spec **68 / 68**. The whole `tests/unit` tree collects **3762 tests**
   there; the 3245 total belongs to the pre-carrier tree, and only the carrier numbers travel with this
   branch. No other spec pinned these signatures.
5. **Mutation battery.** Every guard is proven to bite by injecting the mistake it is supposed to
   catch and requiring a red. **38 mutants, 38 killed, 0 restore mismatches** (the driver's own
   `MUTANTS` list is M1–M38 with no gap or duplicate, re-censused with `ast`), in three runs (driver:
   `/tmp/mut-drive.py`, `--dry` first so a mistyped anchor cannot masquerade as a survivor; baseline
   green in each run — 0 failed / 67 then 68 tests):

   | Injected mistake | Mutants |
   |---|---|
   | client factory ignores `{ deadlineAt }` / spends a fresh budget per read / uses `db.timeout` | M1, M2, M7 |
   | the abort never fires; the caller's own signal is dropped | M5, M6 |
   | a page or helper stops passing the deadline (21 mutants over the guarded route set) | M3, M8–M12, M14–M17, M22–M31, M35 |
   | a reader ignores the option it was handed | M20, M21, M36, M37, M38 |
   | a page's authored fallback is removed | M4, M13 |
   | a page **adds** a swallow that would misreport real data | M18, M19, M32, M33, M34 |

   Run 1 ended **31/32**, and the survivor was the useful result: `M32` wrapped the finale page's
   playlist read in `.catch(() => [])` and every guard stayed green, because a census pinned the
   contest read of that page, not the playlist read. Three per-read semicolon guards closed it, the
   `readHandinRecord` → `getHandinInheritance` → `readOpenMicApplications` thread was added, and the
   re-run killed all 38. Each run finished with every touched file byte-identical to its pre-run
   backup, re-checked with `cmp` independently of the driver's own hash table.
   - Carried onto `main` (`e85b3b258`) the battery ran again — driver `/tmp/mut-drive2.py`, `ROOT` the
     carrier worktree, `EXPECTED_TESTS = 68`: baseline **GREEN, 0 failed / 68 ran**, then **M1–M38 all
     RED, 0 survivors, 0 restore mismatches** (`/tmp/mut-run2.log`, 121 lines). Afterwards every one of
     the 20 battery files was confirmed byte-identical to its backup **and** to the git index, and
     `npx tsc --noEmit` rc=0 with the spec plus both repaired Open Mic guards at **76 / 76**.

## Prevention

- [ ] **Owner, now:** restart or unblock **one** project — `spotlight-staging`
      (`wnicsubiznmishkmunsv`, eu-west-1). Corrected 2026-12-21: an earlier draft of this line told the
      reader to check a second development ref. There is none. `supabase projects list` returns exactly
      two projects on org `wqawduvaaclevmuhgzhy` (`spotlight-staging`, `spotlight-prod`), so
      `ptczqwfokydsdafpscex` is the retired project documented in `docs/supabase-go-live.md` and
      `wqawduvaaclevmuhgzhy` is the **organization** slug, not a database. Development shares the staging
      project by design, which is why both `/readyz` readings went down together and why one repair
      covers both planes.
      Path: <https://supabase.com/dashboard/project/wnicsubiznmishkmunsv/settings/general> →
      **Project availability**. If it offers **Restart project**, use it. A `supabase` CLI login session
      does exist on this machine (that is how the probes above were run), but it cannot restart: no
      `SUPABASE_ACCESS_TOKEN` is set in the environment, and CLI 2.98.1's `projects` surface is only
      `api-keys | create | delete | list` — no restart, no per-project health read. What the Supabase
      docs do expose for the Management API, checked 00:40Z: `POST /v1/projects/{ref}/pause` (and the
      dashboard's **Resume project**), plus PITR backup restore endpoints — the latter are data-loss
      operations and are **not** this fix. A restart is a real platform action (the platform emits a
      `v1.project.restarted` webhook) but the docs fetched here show no restart endpoint, and I did not
      confirm the button's presence on a free-plan project. So: look for it under **Project availability**,
      and if it is not there, file the ticket below.
      Also worth reading in the same visit, because both are free-plan failure modes this dashboard
      surfaces and the CLI cannot: the live project **status** (is it `ACTIVE_UNHEALTHY` or `PAUSED`
      rather than the `ACTIVE_HEALTHY` the list API still prints?) and the **disk size** against the
      free plan's 1 GB limit — staging carried 420 applied migrations when the topology was last
      recorded, see `docs/devops/staging-environment-setup.md`.
- [ ] **Owner, if the restart is absent or does not recover it:** open a Supabase support ticket. Three
      facts make it actionable in one message, all measured above: ref `wnicsubiznmishkmunsv`;
      `POST api.supabase.com/v1/projects/wnicsubiznmishkmunsv/database/roles` → **HTTP 544
      "Failed to create login role: Connection terminated due to connection timeout"** at
      2026-12-21T00:33Z; and the session pooler `aws-1-eu-west-1.pooler.supabase.com:5432` accepts TCP
      but sends no Postgres reply for user `postgres.wnicsubiznmishkmunsv`, while a prod tenant on its
      own pooler answers instantly. Say the project's control-plane status reads `ACTIVE_HEALTHY` while
      its own login-role provisioning times out.
- [x] **Owner, after `/readyz` reads `db: up`:** `gh run rerun 50666034675 --failed`. Never
      needed, and never done: the plane was replaced before that run was worth reviving, and its
      own head was superseded several times over. The equivalent proof arrived on train
      `51043022143`, whose `migrate staging database / supabase db push (staging)` leg completed
      green against the replacement project. `ci.yml` remains `cancel-in-progress` on `main`, and
      the remote-versions-not-found failure mode this bullet warned about is now guarded by
      `ops-db-push-scoped.yml` comparing against `secrets.SUPABASE_STAGING_PROJECT_ID`.
- [x] **Land the deadline change** as its own PR once the owner authorises commit/push. Opened as
      **#1300** at 2026-12-21T00:03Z (`fix/ssr-read-deadline` @ `9a2b83d65`, base `e85b3b258`,
      29 files, +1193/−74) — **merged 2026-12-22 as `ad1740b95`**, which is `main`'s tip and the
      head of the still-parked train `51052422499`. The two reasons this bullet gave for not
      merging are both gone: the merge was authorised, and `migrate staging` no longer gates a
      deploy on an unreachable database because staging now has one that answers. Development is
      the plane still waiting on this code, because its database is still the retired project.
- [ ] **Decide the middleware exposure** (`src/middleware.ts:140`). The same `global.fetch` trick
      bounds `auth.getUser()`, but an aborted `getUser()` returns `user: null`, which makes
      `isProtected(pathname)` redirect a signed-in user to `/login` during a database blip. That is
      a worse user-visible failure than a slow page on protected routes, so it needs a deliberate
      choice (deadline on public paths only, or a shorter budget than the page's).
- [ ] **Remaining unbounded surfaces** — the same fault, not yet guarded. Named so the next session can
      size it rather than rediscover it: the **auth leg** of `requireUser()` (used by `/open-mic/<slug>/enter`,
      `/apply`, and every `/api/open-mic/**` handler — bounded by the same trick only if the middleware
      decision above is taken, because an aborted `getUser()` reads as signed-out); `/open-mic/dashboard`
      and `/dashboard/open-mic/<slug>`; and the `/api/open-mic/**` route handlers (uploads
      presign/complete, `me/eligibility`, `contests/<slug>`, `beat/download`). `readHandinRecord`,
      `getHandinInheritance` and `readOpenMicApplications` **are** now threaded (round 5–6) and their
      call sites pass the deadline. In total **303 files** in this app call `createAdminClient(`, which
      is why the deadline is opt-in per client rather than a default — a global default would change
      behaviour for every write path too.
- [ ] **Alerting:** nothing paged for this. The only signal was a red CI leg ~40 min in. Add a
      `/readyz` `components.db != up` alert per non-prod plane (the endpoint is credential-free, so
      an external check is trivial) — `docs/observability/alerts/` has precedent.
- [ ] **Log hygiene:** a failed Supabase read stores the entire Cloudflare HTML page as the error
      message (`[academy/settings] failed to load academy settings: { message: '<!DOCTYPE html>…' }`).
      Trim provider error text to a status + one line before logging.
- [ ] **Playbook:** add DB-002 ("Supabase project not answering — 522 through the web tier,
      `db: down` at the backend tier, pooler ECIRCUITBREAKER") to `docs/runbook/incident-response.md`
      §3, with the three probes above as the identification steps and the note that the direct
      `db.*` host is IPv6-only, so a pooler fault has no IPv4 fallback.

## Resolution (2026-12-22) — closed by replacement, not repair

This incident did not end with the unhealthy project becoming healthy. It ended with
staging moving off it. `spotlight-staging` `wnicsubiznmishkmunsv` is retired; staging is
now `spotlight` `whstexijbuwqzweumvix`, cut over by PR **#1304** (squash `2266f4ef0`,
merged 2026-12-22T11:12:06Z) and documented in
`docs/devops/staging-environment-setup.md`, which is the authoritative ref map.

What closed it, in order, each at its own layer:

1. **Backend plane**, `00:26:03Z` 2026-12-22 — `backend-staging-new.up.railway.app/readyz`
   went `503 {"db":"down","redis":"up"}` → `200 {"db":"up","redis":"up"}` after the
   variable repoint and one redeploy. This is the outage's true end: **28 h 54 min** from the
   first CI red (`19:32Z 2026-12-20` → `00:26:03Z 2026-12-22`).
2. **Frontend plane**, same night — both Next.js services were *rebuilt*, not redeployed,
   because `NEXT_PUBLIC_*` is compiled into the bundle. A redeploy of a frontend built
   against the dead host cannot fix it; this is the same class of fault as
   `prove-the-deploy-at-the-right-layer`.
3. **CI**, ≈`11:22Z` 2026-12-22 — on train `51043022143` (head `2d6acffb1`),
   `migrate staging database / supabase db push (staging)` → completed/**success**
   (job `157618779779`). That is the first proof that the migrations on `main` apply to
   the database the staging plane actually reads, which is what the `db push` legs exist
   to guarantee.
4. **Mobile**, 2026-12-22 — the tracked `eas.json` staging profile moved with #1304, and
   the untracked `mobile-app/reactnative/.env.staging` — the file that Gradle actually
   bakes — was repointed the same day. `npm run check:env-plane:staging` is what forces
   the two to agree; it failed the build until they did.

Three findings worth carrying, because each one corrected something this report had
asserted or assumed:

- **Abandoned is not deleted.** `wnicsubiznmishkmunsv.supabase.co/rest/v1/` answers
  `401` on the pre-auth key check, where a random 20-character ref fails at DNS (`000`).
  The project still exists, still serves its own API keys, and still holds the data
  staging used to hold. "The record is gone" was never measured correctly: any probe
  aimed at a 22-character name can only report *absent*, because a Supabase ref is
  exactly 20 characters. Owner action still owed: delete or disable that project and
  rotate its keys and database password, or treat it as a live store with live
  credentials in the next secret audit.
- **A credential is proved by a differential, not by presence.** After the repoint, the
  new key returns `200` with a real row from `contests` on the new host and the retired
  key returns `401 {"message":"Invalid API key"}` on the same request. Without the
  refused half, a `200` only proves the endpoint is open. `profiles` reads `401` with
  `42501 Grant the required privileges` for the *valid* key — an RLS answer, not a key
  answer, and the distinction is the whole diagnosis.
- **The development plane is still on the dead project, deliberately.** #1304 scoped
  staging only. That is why `smoke Development (frontend-web)` stays red for a reason
  unrelated to this incident's fix: `/` on the development frontend streams for 60-70 s
  and never finishes (curl `rc=28` after headers, ~20 KB received) — the unbounded-read
  fingerprint this report describes — while staging `/` answers in 1.3-1.5 s. #1300
  (`ad1740b95`) bounds those reads, so the dev leg should clear when that build reaches
  the dev plane without dev's database being repointed. If it does not, the deadline does
  not cover that path, and that is the thing to chase next.

Still open after the close: the alerting item above (nothing paged for a 5-hour outage;
the only signal was a red CI leg ~40 min in), the DB-002 playbook entry, the remaining
unbounded surfaces, the middleware exposure decision, and the log-hygiene item.
