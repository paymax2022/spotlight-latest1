# Post-Incident Report — DB-002 (proposed): non-prod Supabase unreachable, staging reads stall to ~99 s

**Date:** 2026-12-20
**Duration:** open at the time of writing — ≥ 126 min after the first CI red (still `db: down` at 21:38:13Z)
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
| 21:2x | Round 5–6 code and guards written red-first (1 of 35 → 7 of 67 → 1 of 68 predicted failures, then green). Mutation battery re-run: 38/38 then 1/1, **0 restore mismatches**, 20 files `cmp`-identical to their pre-battery backups. `tsc --noEmit` rc=0; `tests/unit` 3245/3245. |
| 21:38:13 | Fourth `/readyz` re-probe: staging **503** `db: down` 0.91 s · development **503** `db: down` + `redis: degraded` 1.73 s · production **200** `db: up` 1.80 s. Fault still open; nothing has changed since 20:19 beyond the elapsed time. |
| 21:41:31 | Frontend layer at the same state: staging `/` **98.17 s**, `/open-mic` 20.69 s, `/season-2` 20.01 s, `/talent-vault` 19.88 s, `/open-mic/open-mic-dev` 20.05 s — all HTTP 200, first byte 0.39–0.75 s. Identical to 21:07, as expected: the fail-fast work is local only. |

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


## `smoke Development (frontend-web)` is the same outage

Diagnosed 2026-12-21T13:50Z, after the third train stopped on it.

**It is not independent debt.** Census of the `release.yml` push trains: the leg is `success` on
`50176424954` (2026-12-17T22:47Z, head `4a2194af6`) and on every earlier train sampled, and `failure` on
all three outage-era trains — the first at 19:37:03Z, roughly five minutes after the outage began. All
three fail the *same single step* (`Probe frontend-web`; jobs `156472701986`, `156763665389`) with the
same string:

    ##[error]/ answered 200000

**Why the message says `200000`.** `scripts/ci/railway-smoke.sh` probes a frontend with
`code() { curl -s -o /dev/null -w '%{http_code}' -m 30 -L "$1" || echo 000; }`. Next.js *streams*: the
response opens at ttfb 0.39 s with status 200, so curl has already recorded the code when `-m 30`
truncates the body and exits 28 — and `|| echo 000` appends `000` to the printed `200`. The verdict is
neither an HTTP status nor a timeout, and it reports neither the elapsed time nor the cause. Reproduced
verbatim on 2026-12-21 (`got='200000'`, same route, same helper).

**Why the body takes ~99 s.** `app/page.tsx`'s only server-side read is `readAcademyPriceFloor()` →
`getAcademyCatalogue()`, which awaits **six** sequential PostgREST queries through one client
(`academy_batches`, `academy_interest_areas`, `academy_area_pricing_options`, `tryGetTrainingFormats`,
`academy_batch_interest_areas`, `getActiveAcademySettings`). A dial to the dead project costs ~20 s each;
six of them is the measured ~99 s. None of the landing page's 18 imported components makes its own server
read, so the chain is the whole cost. Controls, measured on both planes:

| route | unbounded reads | development (dead DB) | production (healthy) |
| --- | --- | --- | --- |
| `/` | academy chain (6) | **98.65 s** (200, ttfb 0.39 s) | 1.15–2.23 s |
| `/service-details/film-academy` | academy chain (6) | **98.70 s** | 1.35 s |
| `/open-mic` | contest chain | 21.8 s | 3.2 s |
| `/open-mic/winners` · `/talent-vault` · `/season-2` | 1–2 | 20.2–20.4 s | 0.77–0.89 s |
| `/apply/open-mic-competition` | 0 | 0.90 s | 0.73 s |

So the leg is the database outage observed through a page that waits for it, and the probe's 30 s budget
is what converts a slow page into a halted release. The asymmetry with the backend leg is deliberate but
incomplete: `REQUIRE_READYZ=false` is set *for development* in this same script, on the documented grounds
that "development's backend `/readyz` answers 503" and a hard requirement there would stop every release.
The frontend probe was never given the same concession, so development's dead database blocks the train at
`smoke Development (frontend-web)` instead of at `smoke Development (backend)`.

**What turns it green, in order of cost.**

1. *Nothing.* Restarting `wnicsubiznmishkmunsv` restores the reads and the leg passes by itself — no
   re-run of the probe, no code change. This is the owner's pending action.
2. *Structural — already built, PR #1300.* One **absolute** 2.5 s deadline per read family
   (`newSsrReadDeadline()` → `createDeadlineFetch`), attached to the client rather than to each query, so
   `getAcademyCatalogue`'s six reads share a single wait instead of paying 6 × budget. Verified on the
   branch at 13:48Z: `tests/unit/perf/supabase-read-deadline.spec.ts` is 68/68 green, with the academy
   read closing in **2556 ms** against a stalled origin and 51 static-census assertions pinning each call
   site so the coverage cannot rot silently. Mutation check: setting `SSR_READ_BUDGET_MS` 2500 → 60000
   turns **exactly** the two budget assertions red at ~20 000 ms — the same ~20 s-per-read unit measured
   live above — so the assertion is load-bearing, not tautological. Landed, this makes the leg pass with
   the database still dead: right for release velocity, and it moves outage detection off the train and
   onto `/readyz` and the release-lag watch.
   Two landing notes: `mergeable=MERGEABLE` with `mergeStateStatus=UNSTABLE` only because of the four
   standing advisory lanes (which are red on `main` too and are not in the required set), and the branch
   carries a **378-line snapshot of this file** while the working copy here is longer (measured live 15:48Z:
   branch 378, `origin/main` 0 — the file is still untracked, so it exists in exactly two places) — merging
   adds the older snapshot, so this document must be re-synced to `main` in the same window. Deliberately no
   line count for the working copy: this page keeps growing while the incident is open, so any total printed
   here is stale before the next edit lands.
3. *Probe honesty — already built, PR #1299* (`scripts/ci/railway-smoke.sh` +64/−4, head `43607e6ed`). Its
   `probe()` captures `%{http_code}|%{time_total}|%{size_download}|%{errormsg}` and keeps **curl's exit
   status separate from the status code**, so `code()` returns `http=200,curl-exit=28` and a stalled 200 can
   never compare equal to `200`. It also polls (`SMOKE_ATTEMPTS=5`, `SMOKE_GAP=10`, `PROBE_TIMEOUT=45`) and
   adds a warning tier (`SLOW_WARN_S=20`) so a page that answers 200 slowly warns instead of halting the
   release. `scripts/ci/test-railway-smoke.sh` (197 lines) exists for this one string and its header quotes
   train `50666034675`. Note what it does *not* do: it does not reuse the workflow's `RAILWAY_HTTP_TIMEOUT:
   600` — it replaces the ceiling with its own 45 s × 5.
   **Landing #1299 alone does not turn this leg green today.** At the measured ~98–99 s to complete a
   request, all five attempts hit `-m 45` and exit 28, so the leg still fails — with a truthful verdict
   (`/ never answered 200 in 5 attempts — last http=200 curl-exit=28`) after ~265 s per frontend leg (5×45
   + 4×10; both smoke jobs omit `timeout-minutes`, so the 360-minute runner default is not at risk). #1300
   or the restart is what makes it pass.
   *(Corrected 15:47Z, same session: this section first read "Probe hygiene — not yet opened", and the fix
   was re-derived on main before the open PR was checked. If you are tempted to open a hygiene PR for
   `200000`, read #1299's diff first.)*


## Root Cause

**Upstream (the actual outage).** The non-prod Supabase projects' Postgres tier is not completing
requests. Two independent views of one fault:

- Backend plane: `GET /readyz` on staging and development reports `db: down` while Redis is up.
- Web plane: the staging app's own logs contain Cloudflare **522** bodies for
  `wnicsubiznmishkmunsv.supabase.co` — 522 means Cloudflare connected to the origin and got no
  response, which is why the app's failure time equals Cloudflare's ~100 s origin wait rather than
  any number the app chose.
- The pooler (Supavisor) answers `FATAL: (ECIRCUITBREAKER) failed to retrieve database credentials
  after multiple attempts` — it cannot reach the project's Postgres.

**Why there is no CI-side workaround.** `db.<ref>.supabase.co` resolves AAAA-only (no A record)
while `aws-1-eu-west-1.pooler.supabase.com` has A records, so an IPv4-only GitHub runner can reach
that Postgres *only* through the pooler that is failing. (Measured by the parallel session; recorded
in its incident card.)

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
   row set*, since a deadline is a legitimate argument). Whole-tree result after the work:
   **`tests/unit` 3245 / 3245 passing** and `tsc --noEmit` clean — no other spec pinned these signatures.
5. **Mutation battery.** Every guard is proven to bite by injecting the mistake it is supposed to
   catch and requiring a red. **39 mutants, 39 killed, 0 restore mismatches**, in three runs (driver:
   `/tmp/mut-drive.py`, `--dry` first so a mistyped anchor cannot masquerade as a survivor; baseline
   green in each run — 0 failed / 67 then 68 tests):

   | Injected mistake | Mutants |
   |---|---|
   | client factory ignores `{ deadlineAt }` / spends a fresh budget per read / uses `db.timeout` | M1, M2, M7 |
   | the abort never fires; the caller's own signal is dropped | M5, M6 |
   | a page or helper stops passing the deadline (22 mutants over the guarded route set) | M3, M8–M12, M14–M17, M22–M31, M35, M39 |
   | a reader ignores the option it was handed | M20, M21, M36, M37, M38 |
   | a page's authored fallback is removed | M4, M13 |
   | a page **adds** a swallow that would misreport real data | M18, M19, M32, M33, M34 |

   Run 1 ended **31/32**, and the survivor was the useful result: `M32` wrapped the finale page's
   playlist read in `.catch(() => [])` and every guard stayed green, because a census pinned the
   contest read of that page, not the playlist read. Three per-read semicolon guards closed it, the
   `readHandinRecord` → `getHandinInheritance` → `readOpenMicApplications` thread was added, and the
   re-run killed all 38. Each run finished with every touched file byte-identical to its pre-run
   backup, re-checked with `cmp` independently of the driver's own hash table.

## Prevention

- [ ] **SUPERSEDED 2026-12-21T21:22Z — the repair is now a cutover, not a restart.** In a parallel session
      the owner decided to abandon `wnicsubibiznmishkmunsv` and rebuild staging on the new project
      `whstexijbuwqzweumvix`, with an **empty database + migrations only** (no restore, no clone). Evidence
      that the old project is already being taken down: arm10's last `rest=http522` sample is **21:22:05Z**,
      and from 21:22:58Z five consecutive lookups of `wnicsubibiznmishkmunsv.supabase.co` returned **no A and
      no AAAA** record (`curl` → `curlrc=6, Could not resolve host`), while in the same window
      `nmseefdlliejmdbxytej.supabase.co` (production) and `whstexijbuwqzweumvix.supabase.co` both resolve to
      `104.18.38.10 / 172.64.149.246`. A never-created ref now looks exactly like the old one, so the honest
      reading is *the edge record is gone*, not merely "origin unreachable" — pause or delete is the owner's
      to confirm in the dashboard, and nothing observable from here tells those apart. What changes below:
      every "restart, then rerun" instruction stays correct **as a sequence** but is wrong **as a trigger**.
      The gate is now "staging `/readyz` reads `db: up` *after* the cutover lands and the Railway variables
      are repointed", which is why the watch's PostgREST leg was retired rather than re-pointed
      (`/tmp/spotlight-watch/staging-db-watch5.sh`, arm11, pid 48134: `/readyz` only, plus a new-project
      field that is edge information and deliberately never part of the change key). One owner-held unknown
      still decides whether `migrate staging` can run at all: whether `whstexijbuwqzweumvix` lives under the
      **same Supabase account as production**. The cutover notes record that `SUPABASE_ACCESS_TOKEN` is an
      account-level secret read by five workflow files, and that `_reusable-db-apply.yml` switches only the
      project ref and never the token — I did not re-verify that code path in this session, so it is
      reported here, not proven here.

- [ ] **Owner, now:** restart or unblock the **staging** Supabase project `wnicsubiznmishkmunsv`
      (`spotlight-staging`, eu-west-1) in the dashboard. **Corrected 2026-12-21T09:41Z:** the reason first
      written here — "there is no local `SUPABASE_ACCESS_TOKEN`, so this cannot be done from here" — was
      wrong about the auth. The Supabase CLI on this machine **is** authenticated: `supabase projects list`
      returns both refs. The restart remains an owner action, but for the real reason: CLI 2.98.1 exposes
      no restart verb (its `projects` subcommands are `list` and `api-keys`), and the Management API call
      needs the bearer access token that macOS keeps as the CLI's keychain session item — pulling that out
      to authenticate a **write** against the owner's Supabase account is not in scope here. The earlier "check **both** dev and staging refs — whichever of `ptczqwfokydsdafpscex` /
      `wqawduvaaclevmuhgzhy` is development" is **narrowed to one project**:
      `.github/workflows/_reusable-db-apply.yml:63` resolves *every* non-production target — development
      included — to `SUPABASE_STAGING_PROJECT_ID`, and `docs/third-party-credentials.md:19` records that
      dev shares `wnicsubiznmishkmunsv`. One restart therefore covers both `db: down` planes, which is the
      shape the fleet has shown since ≈19:30 on 2026-12-20.
      Narrowed further at 2026-12-21T08:40Z. One claim in the 21:05 note above did not survive
      re-measurement — the staging HTTP edge is **not** answering pre-auth anymore: an anon
      `GET /rest/v1/contest_templates?select=id&limit=1` with the publishable key from
      `mobile-app/reactnative/eas.json` returns **522 in ~20 s** (Cloudflare could not reach the origin),
      while the same call on prod's `nmseefdlliejmdbxytej` returns in under a second. **The `redis: degraded`
      label on staging is NOT a second fault — it is an artifact of our own probe, and the owner should not
      restart Redis for it.** `HealthHandler.Ready` opens **one** 2-second context and runs the pings
      sequentially through it (`backend/internal/handlers/admin_overview.go:650-652`): `probeDB(ctx)`, then
      `probeRedis(ctx)`. When the Postgres dial stalls to the deadline, the Redis ping inherits an
      **already-expired** context, go-redis returns `context deadline exceeded`, and `probeRedis` reports
      `degraded` — so the label measures the DB stall, not Redis. Measured 2026-12-21 08:44–08:55Z on the
      same service: every `/readyz` that took **2.40–2.50 s** read `db:down redis:degraded`, and every one
      that took **0.65–1.22 s** read `db:down redis:up` (10/10 fresh probes, spaced past the 2 s verdict
      cache). Production reads `up`/`up` in 0.43–0.99 s. Staging's own service also answers HTTP fine
      (`GET /api/v1/public/build` → `4a2194af6`), so nothing on the Railway side is implicated.
      **Reproduced in-process at 08:57Z**, which upgrades this from inference to proof: a throwaway test in
      `package handlers` (run, then deleted — `git status -- internal/handlers` empty) held **one live,
      reachable Redis client constant** and varied only `pingDB`. Fast DB error → `db:down redis:up`;
      DB ping consuming the deadline → `db:down redis:degraded`. Identical client, identical server, opposite
      verdicts — the label tracks the DB, so no Redis was touched and none needs restarting.
      **Where the fault sits, measured on the Supabase project itself 09:38–09:42Z** (prod's
      `nmseefdlliejmdbxytej` probed identically as the control answers 200 in 0.54–0.90 s on all three
      routes). On `wnicsubiznmishkmunsv`: `/auth/v1/health` → **522 in 20.15 s**,
      `/rest/v1/contest_templates?select=id&limit=1` → **522 in 19.86 s**, but `/storage/v1/bucket` →
      **400 in 0.67 s** with body `{"statusCode":"400","error":"Error","message":"headers must have
      required property 'authorization'","code":"InvalidRequest"}`, and a key-only `GET /rest/v1/` →
      **401 in 0.42 s**. Those two fast answers are HTTP responses generated *inside* the project — an
      Ajv header rejection from Storage's own server, and the gateway's key check — so the VM, the edge and
      at least one container are serving. What hangs is precisely the set of routes whose handler must
      reach Postgres (GoTrue's health endpoint pings the DB; PostgREST needs it for every query), and each
      dies at Cloudflare's ~20 s origin timeout instead of being refused. **A stalled Postgres, not a
      powered-off project.** Two consequences: `supabase projects list` reports `ACTIVE_HEALTHY` for this
      ref *right now*, so control-plane status is not a usable liveness signal — the 522 pair is; and if
      the cause is exhausted disk (the free-plan limit stops Postgres while the edge stays up), a bare
      restart returns to the same state, so read the disk/quota panel at
      `https://supabase.com/dashboard/project/wnicsubiznmishkmunsv` before or alongside restarting.
      **Root cause confirmed at 11:15Z from the application's own error text** — `railway logs` for the
      staging backend (project `e7dca861-3667-4d9a-8090-6d2f4d179ec2`, env `staging`, service `backend`,
      deployment `ba848f09-602f-45bb-8a25-1fe4783b6300`) and its development twin. Every failing dial says:

      ```
      failed to connect to `user=postgres.wnicsubiznmishkmunsv database=postgres`:
        54.247.26.119:5432 (aws-1-eu-west-1.pooler.supabase.com): server error:
        FATAL: (ECIRCUITBREAKER) too many authentication failures, new connections are
        temporarily blocked (SQLSTATE XX000)
      ```

      Family census, 1200 lines / 6 min 56 s of staging logs (≈174 error lines per minute):
      **977 × `ECIRCUITBREAKER too many authentication failures`, 30 × `EAUTHQUERY authentication query
      failed`, 11 × `ECIRCUITBREAKER failed to retrieve database credentials after multiple attempts`** — and
      development shows the same three families (227 / 22 / 3), while a 300-line production sample contains
      **0** `ECIRCUITBREAKER` lines. Two earlier windows change the timeline materially: at 2026-12-20
      15:15–15:39Z the pooler's reply was **`FATAL: Failed to connect to database: {:error, :timeout}`
      (SQLSTATE 08006)** — 976 lines of it — and 08006 was still interleaved with XX000 at 18:36–18:59Z.
      So the sequence is: **Postgres stopped accepting connections (pooler 08006 = its own TCP connect to
      the project DB timed out), then Supavisor tripped its breaker and now refuses new connections fast
      (XX000)**. That also explains a measurement I had wrongly read as partial recovery: tonight's
      `/readyz` answers in 0.73–0.90 s instead of the 2.40–2.50 s of 08:44Z — the DB dial is no longer
      hanging to its deadline because the pooler rejects it immediately. Faster `db:down` is the breaker,
      not the database coming back.
      Independently corroborated from a different network: the `migrate staging database / supabase db push`
      leg of train `50666034675` at 19:32:58Z logged `Connecting to remote database…` then
      `failed to connect to postgres: … host=aws-1-eu-west-1.pooler.supabase.com … Connection timed out`,
      and the same leg of train `50703928497` at 01:29Z failed identically — so a GitHub runner could not
      reach the DB either, while `supabase link` succeeded (the Management API is not the impaired part,
      which is also why `projects list` still answers `ACTIVE_HEALTHY`).
      **Sentinel that beats `/readyz` for detecting a restart in flight:** census the *family* of pooler
      errors in the freshest backend log window, not their count or the probe latency. At 11:36Z, 200 lines
      covered only 57 s and were 170/170 `ECIRCUITBREAKER`/`XX000` with no `08006` at all — pure breaker
      mode. A restart shows up as the breaker families disappearing (recovered) or `08006` reappearing
      (Postgres restarting, pooler still unable to complete upstream), which is visible minutes before the
      app's cached `/readyz` verdict flips. Read it with:
      `railway logs -p e7dca861-3667-4d9a-8090-6d2f4d179ec2 -e staging -s backend --lines 200`.
      PostgREST's 522 is the same story from the other side: it talks to Postgres *inside* the project, so
      a live Postgres would answer. **Action order for the owner, therefore: (1) read disk usage +
      active-connections on the project, then (2) restart the project (that restarts Postgres and clears
      the pooler's breaker), and only if Postgres is healthy but the breaker persists (3) toggle Settings →
      Database → Connection pooling off and on.** Supavisor itself is alive: a bare TLS negotiation packet to
      `aws-1-eu-west-1.pooler.supabase.com:5432` returns `S` in milliseconds. The direct-host alternative
      (`db.wnicsubiznmishkmunsv.supabase.co:5432`) could **not** be tested from this machine — that name
      does not resolve here, and prod's `db.<ref>` does not either, so treat it as unverified rather than
      unavailable. Sampling caveat on the older windows: log retention returned only the tail of a requested
      range (a `2026-12-19T18:00→2026-12-20T06:00` request yielded 65 lines spanning 17:10–18:16Z on
      **2026-12-19** with 13 × 08006 and 23 × XX000), so pooler-pathological intervals predate this outage;
      what is *continuously* evidenced remains `/readyz` + PostgREST since ≈19:30Z on 2026-12-20.
      **Development is the real difference, and it predates this reading:** dev reported
      `db:down redis:degraded` at **1.28–1.73 s** as early as 20:19Z on 2026-12-20 (rows above) and does so
      in 10/10 probes now — well inside the 2 s budget, so its Redis client is failing **fast** (refused,
      unresolvable, or rejecting auth), which is a development-plane config condition, not context starvation
      and not part of the Supabase outage. Dating caveat: one dev record — 19:43:36Z at 2.476 s, the same
      service `backend-development-502c` — *was* artifact-eligible, so the "pre-existing" read rests on the
      20:19Z / 20:38Z / 21:07Z / 21:38Z rows and tonight's 10/10, all of which answer in under 1.8 s.
      Redis is private-network only, so no probe from here can separate refused-from-auth-rejected; that
      distinction is the owner's to read inside the development environment.
      It cannot block the rerun: the 503 comes from `db` alone, since Redis is optional
      (`REDIS_REQUIRED` unset → `degraded`, never `down`).
- [x] **Probe defect worth its own PR (filed here, not part of the recovery):** `/readyz` should give each
      component its own child context — or ping them concurrently — so a Postgres stall cannot overwrite the
      Redis verdict. As written, any operator reading `/readyz` during a DB outage can be bounced into
      restarting a healthy Redis. The merged watchdog is **not** exposed to this:
      `scripts/ci/release-lag-collect.sh:105` reads `.components.db` only and never `.components.redis`, so
      no `::warning::` line depends on the Redis verdict.
      `health_ready_test.go` already overrides `pingDB`/`pingRedis`, so a red-first test is cheap: make
      `pingDB` consume the deadline and assert the Redis verdict is `up`, not `degraded`. **Done — see the
      landed item below (#1302, on `main` as `0492c6352` at 11:50:38Z).**
- [ ] **Owner, after `/readyz` reads `db: up`:** `gh run rerun <latest> --failed` — **not** a hard-coded id,
      and as of 11:50Z the latest is **`50794294954`**, not `50703928497`. The rule that moved it is the same
      one that moved it off `50666034675` earlier: `ci.yml`/`release.yml` trigger on `push` to `main` and
      `on.push.paths-ignore` is only `['**.md','docs/**']`, so every landing squash starts a fresh train for
      current `main`. #1302 landed as `0492c6352` at 11:50:38Z and its train `50794294954` was created four
      seconds later. Rerunning `50703928497` (head `c21444432`, `completed/failure`, `run_attempt=1`) would
      deploy a plane one commit behind and manufacture exactly the stale-plane state
      `scripts/ci/release-lag-watch.sh` pages on. Verify before quoting any id:
      `gh run list --workflow release.yml --event push --limit 1` — and note the new train must first *fail*
      on its own before `--failed` has anything to resume: at 11:52Z it was still
      `in_progress` at `release gate (CI green for this commit)`, waiting on CI `50794294966`. Expect it to
      stop at `migrate staging` for the same `Connection timed out` reason as the two trains above.
      **It did — observed 2026-12-21T12:08:42Z.** `release gate` went `completed/success` at 12:07Z (14
      required checks + `integration-verify`), the three `deploy Development` legs ran, and job
      `156761000316` failed on step `Apply migrations (db push)`: `Finished supabase link.` at 12:07:42, then
      `failed to connect to postgres: … host=aws-1-eu-west-1.pooler.supabase.com … Connection timed out` at
      12:07:54 (the informational `migration list --linked`) and again 11 s later on the push itself. Every
      guard step passed first — `Decide whether to apply` (so it genuinely intended to apply) and `Refuse to
      run staging against the production project` — which is why this is the same external fault three
      trains running, not a mis-targeted job. All five staging/production legs are `skipped`, so nothing
      beyond development shipped. Migrations 202727/28/29 therefore remain applied to **no** remote
      database. **`50794294954` closed `completed/failure` at 12:12:33Z, `run_attempt=1` — it is now the
      rerun vehicle and it is rerun-eligible.** Its own reporter line:
      `0492c6352 verdict=proceed development=not-shipped staging=not-shipped production=not-attempted`.
      Development's `not-shipped` is the **same** Supabase fault seen from the frontend plane.
      *(Corrected 2026-12-21T13:50Z. This paragraph originally read "…is *not* the Supabase fault …
      pre-existing dev-plane smoke debt", which was wrong: "pre-existing" only meant "already red on the
      previous train", and that train — `50703928497` — is itself inside the outage window. See*
      § *`smoke Development (frontend-web)` is the same outage*.)* `deploy Development (backend)` did
      succeed and the plane answers `/api/v1/public/build` = **`0492c6352`** as of 12:14Z, so the backend
      half of development shipped; `smoke Development (frontend-web, true, 411c765e514078b0)` is red on all
      three outage trains and green on every train sampled before the outage (`50176424954`,
      2026-12-17T22:47Z). Staging and production still answer `4a2194af6`.
      Hold further merges to `main` until it lands: `ci.yml` is cancel-in-progress on main, and an older
      `supabase/migrations` tree makes `db push` abort with remote-versions-not-found.
      **One driver, not two — RESOLVED 2026-12-21T11:41Z: stopped, so the production approval stays a
      deliberate human action.** A separate recovery driver had been armed on this machine
      (`/tmp/staging-recovery-driver.sh`, pid 18074, log `/tmp/staging-recovery-1221.log`): it polled
      staging's `.components.db` every 120 s and, on two consecutive `up` readings, would have rerun the
      *latest* `release.yml` push train **and POSTed the `pending_deployments` approval** — an automatic
      production deploy. The owner asked that this remain manual, so the process was terminated at 11:41Z
      (`kill 18074`; re-checked — no `staging-recovery-driver.sh` process remains). **Nothing had been
      written before the stop:** the log held exactly one line (`09:01:32 AWAIT-DB driver started`), the
      report still read `waiting for staging db:up`, and train `50703928497` is still `run_attempt=1` — so
      no rerun was queued and no deployment was ever approved. A read-only peer monitor (`tail -F` on that
      log plus a `readyz` poll loop) is still running and will emit a `DRIVER-DEAD` line; it holds no `gh`
      write path, so it cannot fire anything. **The vehicle did move after the stop:** #1302 landed at
      11:50:38Z, so the latest `release.yml` push train is now `50794294954` at head `0492c6352` = current
      `origin/main` tip (it was `50703928497` at `c21444432` when the driver was killed). Re-run the census
      command above before firing — that is the whole point of not hard-coding the id — and expect the
      Production step to need a real click:
      this machine's `gh` identity is `specng-patrick`, whose reviewer membership on the `Production`
      environment is untested.
- [ ] **If `main` moves before the restart, re-check the rerun vehicle — but a docs-only successor does not
      strand it.** Read from `origin/main`'s `scripts/ci/release-gates.py` at 18:1xZ (the local checkout is
      364 lines behind, so line numbers here name the blob, not this working copy): the `proceed` path has
      its own tip rule at `:495` — `if event == "push" and main_tip and not same_sha(main_tip, sha)` — and a
      re-run of an older train then returns `superseded`/`failed`, deploying nothing. The exception is
      deliberate: when the successor's file list is entirely `is_docs_path` (`:129`, `.md` suffix or `docs/`
      prefix) the gate answers **`proceed`** with the reason "main's tip … is newer but docs-only", because
      that successor's own train reports `noop_docs_only` and ships nothing, so refusing would strand this
      tree longer than the silence the rule exists to close. Measured case: peer commit `48a2ec786`
      (ride-sharing pooling, 18:03Z) changes exactly one file,
      `docs/superpowers/specs/2026-12-21-ride-sharing-pooling-evidence.md` ⇒ docs-only ⇒ `--failed` on
      `50794294954` would still proceed. A **code** merge from that arc would refuse, and the correct answer
      then is to rerun the *newest* train instead — which is why the id is re-censused, never quoted.
- [x] **Land the deadline change** as its own PR — opened 2026-12-21 as
      [pull/1302](https://github.com/paymax2022/spotlight-latest1/pull/1302) (`fix/readyz-per-component-contexts`
      @ `1dc4dfb9b`, base `c21444432`, 2 files `+41/−7` and `+94/−0`): each `/readyz` component now gets its
      own `readyProbeTimeout` child context and the pair runs concurrently under a `WaitGroup`, so a stalled
      Postgres dial can no longer overwrite the Redis verdict, and the worst case stays ~2 s instead of ~4 s.
      Red-first (2 of the 3 new tests fail on `origin/main`'s code) and mutation-proved both directions.
      **MERGED 2026-12-21T11:50:38Z** on the owner's readback of all 14 enforced lanes green on
      `1dc4dfb9b` — squash `0492c6352d25e4bd776634cc781e1c0c5cf7b2b9`, fired with
      `--match-head-commit 1dc4dfb9…` as a compare-and-swap guard against a peer push between census and
      merge. Landed-vs-head blob identity re-checked after the fact, both files identical:
      `admin_overview.go` `4099317c7e…`, `health_ready_test.go` `fd06877dfb…`; `git diff --numstat
      c21444432..origin/main` is exactly `+41/−7` and `+94/−0`, i.e. nothing else rode in. Branch and
      worktree `.worktrees/readyz-per-component-contexts` left in place, per the standing rule.
      Deployment caveat, stated plainly: this fix changes what `/readyz` *reports*, not whether staging
      recovers. As of 12:14Z the fixed binary runs on **development only** (`/api/v1/public/build` =
      `0492c6352`); staging and production are still on `4a2194af6`, so on those two planes `redis:degraded`
      is still whatever the old sequential-probe binary produced and must be read against the probe's total
      latency, while `db:down` is the real signal either way. Development cannot demonstrate the fix
      behaviourally: its Redis genuinely fails fast (`degraded` at 1.3–1.7 s, independent of the DB), which
      is the correct answer under both the old and new code. So the fix is deployed-but-unobserved in
      production terms — the first place it will actually show is staging after the restart plus a successful
      train, where a stalled DB dial must now leave `redis` at its own verdict instead of dragging it to
      `degraded`.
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
