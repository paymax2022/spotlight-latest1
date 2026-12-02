# Railway `railway up` upload-initiate returns a non-JSON body — staging environment only

Evidence pack for a Railway support ticket. Written 2026-11-17 00:15Z from run
`43972239504` of `paymax2022/spotlight-latest1` and from `railway` CLI and GraphQL
queries against project `spotlight-platform`, none of which created a deployment.
Updated 08:20Z the same day with episode 3 (see Reproduction): 54 more refusals
across two runs while development accepted in the same minutes. Updated again at
12:52Z with episode 4: a full push-triggered release, refused 27 out of 27 on
staging while its own development legs succeeded in the same run — its staging
`supabase db push` succeeded too, but that job is a Supabase call, not a Railway
one, as Cost to us now says. Updated a third time at 14:48Z with episode 5: two
back-to-back dispatches of that same commit, refused 54 out of 54 staging calls
over 3,474 s, while each run's own three development uploads were accepted — the
last of them 49 s before the same service was refused. Updated a fourth time at
17:42Z with episode 6: run `44108272486`, a commit whose only executable
changes are the release gate and its harness, refused 27 out of 27 staging
calls over 1,170 s while its three development uploads produced `SUCCESS` rows
54-60 s before the same service was refused. Updated 2026-11-18 at 11:50Z with
episode 7: run `44285855063`, a backend-only commit, refused 27 out of 27
staging calls over 1,165 s while its own three development uploads returned
deployment IDs **29.3, 35.1 and 57.7 s** before that same service was refused —
the tightest same-basis pair on the record — and in which `frontend-admin`
failed all nine of its staging calls although the commit contains no
`frontend-admin/` file at all. Updated the same day at 12:37Z with episode 8:
run `44296221501`, the very next release (tip `98bb394d0d`), refused 27 out of
27 staging calls over 1,183 s while its own three development uploads returned
deployment IDs 48.7-51.1 s before the same service was refused. Updated
15:52Z with episode 9: run `44323824351` (tip `6057b0d3c`, the menu-visibility
squash merge — one migration re-slotted above the registry schema, the
services-grid/module-keys gating and its three unit-test files, a new
non-required CI job, two docs files; no `backend/` and no `frontend-admin/`
file in it), refused 27 out of 27
staging calls over 1,134-1,201 s while its own development uploads were
accepted **25.8-33.3 s** before the same service was refused — backend's
25.8 s the tightest pair yet — and its staging `supabase db push` applied the
new migration; in the same minutes, uploads to the same staging services from
outside CI were being accepted (a local backend deploy succeeded at 15:00:33Z
and a second, carrying the released tip itself, succeeded at 15:18Z; the other
local attempts failed later at build on the submitting machine), so the
refusal is
CI-path-specific, not an environment outage. Updated 15:56Z with episodes 10,
11 and 12 and with the two captures this pack said were uncapturable: **the
status code and the endpoint.** Episode 10 is run `44329801870` — Release's
`deploy-staging` matrix copied verbatim onto a branch (all three services,
`ref: main`, the pin, the staging secret) with `max-parallel: 1`, so the three
uploads could not overlap; it refused 4 of 4 at 14:56:37-14:57:59Z with zero
`Indexing...` lines, which removes the last repo-side structural difference we
could point at. And `railway up --verbose` — the flag the ask below used to beg
for the name of — prints the URL, the `bytes:` of the archive and an explicit
status, which let us chase the laptop-side failures and **eliminate them as
evidence**: six repo-root frontend archives of 133,527,512 bytes died with
**`Failed to upload code with status code 524`** on
`https://backboard.railway.com/project/{project}/environment/{env}/up`, and the
uploading machine measures **11.217 Mbps uplink** (`networkQuality -s`,
16:20Z) — 1,068,220,096 bits at that rate is 95 s of transfer at line rate, and
Cloudflare's proxy window is ~100 s. A 7,511,269-byte backend archive from the
same machine takes ~5 s and was accepted (`162c1d04`, `SUCCESS`
15:18:18.823Z, staging's backend now runs main's tip). **Those laptop refusals
are our bandwidth, not your fault, and we are withdrawing them from the
differential.** What survives is the CI signature — sub-second, pre-row, from a
runner that uploads the same 133 MB class to `development` in the same job —
and the two queryable artifacts in "What episode 10, 11 and 12 add".
**Episode 12 then removes our last own-side suspect:** the A/B ran **twice** —
once inside a real Release (`44296221501` re-run with `--failed`, 15:52:03Z to
16:10:14Z, nine attempts on each of the three staging legs) and once on a
branch-scoped serial matrix (`44349761092`, `16:44:57.617Z` and `16:45:21.001Z`)
— and both times the staging instance whose connected git source we disconnected
refused exactly like the two that kept theirs, so
`ServiceSource.repo` is not the discriminator; the one that is left is the
credential path — a per-environment project token from a runner refuses
pre-row on staging while this account's own login session is accepted on the
same instances minutes later. Updated the same day at 17:25Z with
a **positive control** rather than an episode: `serviceInstanceDeploy` put
`main`'s tip `a30a8fd5b…` on all three staging services — three rows, three
snapshots, three `SUCCESS` inside two minutes — while the upload path was still
refusing, which confines the fault to upload-initiate and not to staging. See
"Positive control". Updated a last time for that day at 22:20Z with episode 13 — the
fault surviving a brand-new `RAILWAY_TOKEN_STAGING` — and with the differential probe
that produced the transport change, both recorded in the
[Resolution](#resolution--2026-11-18-2154z-the-fault-is-time-windowed-and-staging-no-longer-depends-on-it).
No token value
appears here. The chain continued on 2026-11-19 with episodes 14, 15 and 16, each
summarised in its own block below; episode 15 established the narrowed ask and episode 16
re-produced it on a commit with no application code in it at all. The chain continued on
2026-11-20 with episode 17: run `44774228871` refused 27 of 27 staging calls at
17:13-17:32Z and, after `gh run rerun --failed` re-executed exactly those three legs,
another 27 of 27 at 20:19-20:39Z — **54 refused requests from one commit**, `9cedaad87…`,
with identical argument strings, identical CLI, identical token and no deployment row in
either wave. Its same-basis pairing is timed from Railway's own deployment rows
(27.5-30.0 s), and it records why the two arms interleave at all: `deploy-staging` needs
`gates` and `migrate-staging`, never the development deploys.

> **Episode 14 (2026-11-19 08:31Z) changes how to read the two arms of every
> table above.** Today's two real release attempts failed **six** legs, not three.
> The development uploads are no longer a positive control: each one now dies
> **0.12-0.94 s** after `Uploading...` with a legible
> **`Your trial has expired. Please select a plan to continue using Railway.`**
> The staging legs still die exactly the way this report describes — pre-row,
> `error decoding response body`, 18 such lines on each of the five staging legs
> that reached the CLI (9 attempts × 2 lines), and **zero** `Indexing...`,
> **zero** `Uploading...`, **zero** trial lines — so staging never even reaches
> the plan gate. (The sixth leg, `135437519699`, died in `actions/checkout` on a
> GitHub-side git transport error and is not counted as evidence.) Read as
> evidence this leaves *The ask* unchanged and narrows it: nothing has been
> uploaded to **any** environment of this project since 2026-11-18T21:54:16Z.
> The billing gate is ours to settle, not yours; the record of both signatures
> side by side is Episode 14, below.
>
> **Episode 15 (2026-11-19 15:19-15:49Z) settles that gate, and supersedes two
> sentences of the block above.** The owner added a plan — no agent touched
> billing; `Project.subscriptionType` reads `"hobby"` from 15:45Z — and
> development uploads resumed from the same runner class: run `44547867538` shows
> all three dev legs printing `Indexing...` → `Uploading...` → a byte count
> (`1930791`, `103327180`, `7516645`) in the same minutes as the three staging
> legs of the *same commit* refused 9/9 with **zero** `Indexing...`. So "nothing
> has been uploaded to any environment" held only for the 08:31-14:45Z plan-gate
> window, and "the development uploads are no longer a positive control" is now
> reversed: they are a positive control again, and F2 is demonstrably not the
> plan gate on a different transport. **The live ask is the narrowed one in
> Episode 15** — the status and body of the request that *obtains the upload
> destination* for environment `6b5f27a3-a290-4574-a977-363eb21d43ad` at
> 2026-11-19 15:20:10-15:20:13Z — not the archive PUT that follows it, and not
> the version of *The ask* below, which predates that measurement.
>
> **Episode 16 (2026-11-19 23:09-23:30Z) is the freshest window and the cleanest
> control.** Run `44629671567`, head `d446dfd9e`, a commit whose only file is
> `docker-compose.yml` — no application code changed anywhere in it, so nothing
> in our tree can explain the split that followed: three development legs landed
> (`Indexing...` → `Uploading...` → `1930743` / `103321303` / `7516251` bytes,
> rows created 23:09:56-23:10:04Z) while the three staging legs of the same
> commit refused 9 times each with **zero** `Indexing...`, **zero** `Uploading...`
> and **zero** deployment rows, the staging backend's first refusal arriving
> **0.689 s** after its `stamped backend/BUILD_COMMIT` line. Billing is now
> excluded outright: `Project.subscriptionType` reads `hobby`, the staging
> instances' own deployment metas say `"plan": "hobby"`, and the trial sentence
> appears zero times in those logs. **The pull list at the end of Episode 16 is
> what to ask for now** — environment `6b5f27a3-a290-4574-a977-363eb21d43ad`,
> ref `d446dfd9e`, 23:11:03.627Z / 23:11:08.421Z / 23:11:22.142Z first refusals.
>
> **Episode 17 (2026-11-20 17:13-20:39Z) is the freshest window and it refuses the
> same commit twice.** Run `44774228871`, head `9cedaad87…` — a `frontend-admin` +
> `docs/ops` release with no `backend/` file in it — refused 27 of 27 staging calls in
> its first attempt (17:13:37-17:32:23Z) and, after `gh run rerun --failed` re-executed
> only those three legs three hours later, another 27 of 27 (20:19:05-20:39:13Z). Fifty-four
> requests, zero `Indexing...`, zero `Uploading...`, zero `bytes:`, zero deployment rows,
> and not one trial sentence. Meanwhile that attempt's own development legs printed
> `Indexing...` → `Uploading...` → `1979720` / `103327021` / `7523897` bytes and Railway
> created their rows at 17:13:09-17:13:11Z — **27.5, 28.7 and 30.0 s** before the staging
> refusal of the same service, measured this time from Railway's own deployment rows. The
> two lanes overlap because they are designed to: `deploy-staging` needs `gates` and
> `migrate-staging`, not `deploy-development`. **Pull list now:
> environment `6b5f27a3-a290-4574-a977-363eb21d43ad`, ref `9cedaad87…`, both attempts** —
> first refusals 17:13:37.826Z / 17:13:38.041Z / 17:13:41.642Z and 20:19:05.552Z /
> 20:19:06.092Z / 20:19:15.085Z.
>
> **Episodes 18-21 (2026-11-22 13:53Z → 2026-11-23 15:17Z) supersede the pull list
> above and settle the last open question in this pack.** Episode 19 retired the
> credential-class story (three project tokens decode `railway status --json` in a
> runner; the curl sampler, not the token, was refusing), and **Episode 21 then
> measured the write**: CI's own `RAILWAY_TOKEN_STAGING` calls
> `serviceInstanceDeploy(serviceId, environmentId, commitSha)` and staging deploys
> — `PROBE_VERDICT[backend]=project-token-can-deploy`, run `45194092365`, 14:27:14Z,
> a new `SUCCESS` row 30 s later, zero bytes uploaded. In the same three hours the
> upload path refused **27 out of 27** staging calls across three consecutive trains
> (`45171028615`, `45179479514`, `45194518587`), nine attempts per leg, every leg
> with zero `Indexing...`, zero `Uploading...` and **zero deployment rows**, while the
> mutation deployed those same three staging services to the same commit in 28 seconds
> (rows `2df11e51`, `d7abcc2e`, `6e39f119`, 14:29:10-14:29:38Z). That is the control
> this pack was missing: the environment, the services, the plan and the credential
> are all demonstrably deployable, and only the request that obtains the upload
> destination refuses. **Pull list now: environment
> `6b5f27a3-a290-4574-a977-363eb21d43ad`, refs `d563144151…` / `0329a903a5…` /
> `09921c258f…`, nine legs — first-refusal times in Episode 21.**

## The ask

`railway up` to **one environment** of our project intermittently fails before any
bytes move:

```
Failed to fetch: error decoding response body
    0: error decoding response body
    1: expected value at line 1 column 1
```

The CLI exits 1 inside ~1 s, no deployment row is created, and no `Indexing...`
line is printed. **What we needed from you we have now found ourselves:**
`railway up --verbose` prints the request line and the archive size, and in the
failure it prints the status code — `Failed to upload code with status code 524`,
which is Cloudflare's origin-timeout, on

```
https://backboard.railway.com/project/e7dca861-…/environment/6b5f27a3-…/up?serviceId=…&message=…
```

So the revised ask is narrower and it is about that route. Two arms, and we now
know they are different questions:

1. **The laptop arm is ours to fix.** A 524 after a long transfer on a machine
   measured at 11.217 Mbps uplink is Cloudflare's ~100 s proxy window closing on
   a 133 MB upload; the same machine lands a 7.5 MB archive in ~5 s. We are not
   reporting that as a fault, and we have stopped uploading repo-root archives
   from it.
2. **The CI arm is the one we need you on.** From a GitHub runner — which
   uploads the same 133 MB class to `development` in the same job, and did so at
   14:23:32.640Z and 14:23:35.695Z today — the staging upload-initiate on
   `environmentId = 6b5f27a3-a290-4574-a977-363eb21d43ad` answers in
   **well under a second** with a body that is not JSON, creates **no deployment
   row**, and the CLI never reaches `Indexing...`. A sub-second refusal cannot be
   a payload timeout. **What we need is the server-side record of those
   initiations** — the episodes are timestamped to the millisecond in Reproduction
   (episode 9: 14:29:15Z backend, 14:29:17Z frontend-admin, 14:29:22Z
   frontend-web, nine attempts each through 14:48:57.578Z; episode 10,
   serialised: 14:56:37-14:57:59Z) — and whether anything on the staging
   environment's upload path is rate-limited, circuit-broken or routed
   differently from `development`'s.

> **Everything above is the 2026-11-18 form of the ask; the dates in it are that
> day's.** Episode 15 (final section) moves two points: the development arm is a
> positive control again — the plan gate came off before run `44547867538`, whose
> dev legs landed from 15:19Z, and `Project.subscriptionType` read `"hobby"` at
> the 15:45Z probe — and
> the failing request has been narrowed from "the staging upload-initiate" to the
> call that *obtains the upload destination* — the one that dies before
> `railway up --verbose` can print a URL, a byte count or a status code, which is
> why no flag on our side can ever surface the number. The timestamps above are
> still the ones to pull from your edge logs; the freshest datum is Episode 17 —
> run `44774228871` (attempt 1) and the same run's attempt 2 from `gh run rerun
> --failed`, ref `9cedaad87…`, three services, nine refusals each in each attempt,
> fifty-four staging requests, zero deployment rows, first refusals at
> 17:13:37.826Z / 17:13:38.041Z / 17:13:41.642Z and 20:19:05.552Z / 20:19:06.092Z /
> 20:19:15.085Z on 2026-11-20 — a commit whose only changed code is
> `frontend-admin/**` and `docs/ops/**`.

## Identifiers

| | |
|---|---|
| project | `e7dca861-3667-4d9a-8090-6d2f4d179ec2` (`spotlight-platform`) |
| environment refusing | `staging` = `6b5f27a3-a290-4574-a977-363eb21d43ad` (created 2026-11-02, `sourceEnvironment: staging-Old` `acf4b4fe-d3bf-4498-87d2-7a7623c2ab34`, which still exists) |
| environment accepting | `development` = `87489af5-8543-4d17-8811-1241c8869430` |
| services | `backend` `70de07d8-c058-4221-b645-61c4f1ac7aa5`, `frontend-web` `dda6372c-0bb7-4014-a2b1-aa646c11a281`, `frontend-admin` `c4f1086e-0a2d-4367-b503-209c14a2ce6f` — the same three service IDs in every environment, and the only three this pipeline uploads. The project's other two services are `Redis` `abb35037-00ae-4fe5-a4db-cb7467c09327` and `notification-worker` `db24e35f-0178-4924-a95b-fdebcd62ac54`; the latter has no staging instance at all |
| CLI | `@railway/cli@5.40.1` pinned in CI; also reproduced on 5.71.0 and 5.74.1 |
| auth | project tokens, minted per environment in the dashboard |

## The differential that makes this yours and not ours

Run `43972239504`, commit `4d78ecf69e49f6812856a1e65a073b0d7fcf2ea3`, one GitHub
runner, one minute. Development legs and staging legs call **the same command
shape against the same project and the same service IDs at the same time**; only
`--environment` and the token differ.

| UTC | call | result |
|---|---|---|
| 23:18:15.08 | `railway up frontend-admin --path-as-root … --environment development` — upload POST opens | — |
| 23:18:16.38 | development `frontend-web` upload POST opens | — |
| 23:18:17.21 | development `frontend-admin` | **accepted** after 2.12 s → deployment `90ed3f04-9749-4961-b7ed-1b19a7fadd04` |
| 23:18:17.23 | development `backend` upload POST opens | — |
| 23:18:19.71 | development `backend` | **accepted** after 2.49 s → deployment `ec68ded5-5de3-4d0b-994e-d4538685d5b8` |
| 23:18:25.22 | `railway up --no-gitignore --service frontend-admin --environment staging --project e7dca861… --detach --message 4d78ecf6…` | **refused** 519 ms after its step started |
| 23:18:27.45 | development `frontend-web` | **accepted** after 11.08 s → deployment `61701dbd-a7ac-4627-b483-273075a77f32` |
| 23:18:29.38 | `railway up backend --path-as-root … --environment staging …` | **refused** 728 ms after its step started |
| 23:38:48.08 | staging `frontend-web`, attempt 9 of 9 | **still refused** — and staging `frontend-web`'s own first attempt died 703 ms in |

The three staging legs' first attempts died **519 ms, 703 ms and 728 ms** after
`railway-deploy.sh` started, and across all 27 staging calls their logs contain
**zero `Indexing...` lines and zero `Uploading...` lines** — the CLI never reached
the point of reading the tree. The three development uploads in the same job took
**2.12 s, 2.49 s and 11.08 s** from `Uploading...` to a returned deployment ID.

One accepted request's own round trip contains a refused one. Across the whole
episode — 23:18:25.2 to 23:38:48.1, 1223 s, 27 staging calls (nine per leg) over
three services — not one of ours was accepted, and our retry budget expired
mid-fault. Every development leg in the same job succeeded, and the
`smoke Development` probes that followed passed against the builds those uploads
produced.

**The 27 refused calls created no deployment records**, which we can show from
your own API rather than from our logs. Queried at 2026-11-17 00:10Z, five hours
after the episode, `serviceInstance(…, environmentId: 6b5f27a3…).latestDeployment`
still returns the pre-episode deployment for all three staging services:

| staging service | latest deployment | `createdAt` | status |
|---|---|---|---|
| `backend` | `28946ae4-1126-4cf0-867f-a71df15e7a77` | 2026-11-16 17:06:29.046Z | `SUCCESS` |
| `frontend-web` | `d5825eff-abe9-4be1-aaeb-2d1f1b791991` | 2026-11-16 16:11:27.795Z | `SUCCESS` |
| `frontend-admin` | `e4670d96-f95f-4c20-8a10-64f0eb7a84c1` | 2026-11-16 15:56:15.481Z | `SUCCESS` |

So nothing on those three services has been accepted since 17:06Z, every
instance is healthy and reports a `SUCCESS` latest deployment, and none of the 27
refusals produced a deployment row.

## What we measured out, and how

Each row is an experiment, not a guess. All were run against the live staging
environment; the credential was the same per-environment project token our CI
uses, except where the row says otherwise.

| candidate | evidence against it |
|---|---|
| credential value / paste corruption | a deliberately corrupted token produces `Unauthorized. …` or `Login state is corrupt … failed to parse header value`, never a decode error. The staging secret has completed uploads with the same value: deployment `28946ae4`, `cliMessage f7d1ac27…-serial2-i3`, 2026-11-16 17:06:29Z |
| credential scope | `railway status --environment staging --json` returns 40,632 bytes of JSON from the same runner, and `railway api projectToken { … }` resolves the staging secret to `environmentId 6b5f27a3…`. From a laptop session authenticated as the project **owner**, `railway up --service f2-probe-nonexistent --environment staging --project e7dca861…` answers cleanly with `Service not found` — so environment resolution and service lookup on that environment are healthy and the failure is later in the flow. (We have not run that last probe with the project token; we cannot create a deployment to test with without overwriting a live staging service.) |
| upload shape | development and staging receive identical shapes for `backend` (`--path-as-root`, `BUILD_DIR=backend`); development is accepted, staging refused. Staging's pathless repo-root frontend uploads have also succeeded from CI (`7f7efc20` SUCCESS, serving the expected literal) |
| archive size | a 133,423,024-byte archive from a 211,126,634-byte checkout uploaded fine; a 6-byte archive failed for an unrelated reason. **Re-tested 2026-11-18 with `--verbose`, and the apparent size discriminator dissolved**: seven laptop uploads split cleanly by size (one 7,511,269 B accepted, six 133,527,512 B `524`), which is what a ~100 s proxy ceiling does to a machine measuring **11.217 Mbps uplink** — 133 MB is 95 s of line-rate transfer there. Size is a property of the *submitting link*, not of the environment, and CI's refusal is not that: it arrives in well under a second from a runner that ships the same size to `development` in the same job. See episode 11 |
| in-flight concurrency | one job made the identical staging `backend` upload twelve times: six strictly serial (`ab-S1`-`ab-S6`, ~9 s apart, 17:01:1x-17:01:50Z) and six fired together (`ab-C1`-`ab-C6`, 17:02:59.247-17:03:04.238Z — **all six inside 5.0 s**). Every one produced a deployment row in `railway deployment list --environment staging --service backend`, each superseding the last. A pile-up cap would have refused some of the six. **Re-tested 2026-11-18 14:56:37-14:57:59Z** with the whole staging matrix at `max-parallel: 1` — three services, one at a time, no overlap possible, CI, the pin, the staging secret: run `44329801870` refused 4 of 4 (`Indexing lines: 0`). Serialization is not a protection |
| request rate | staging accepted two uploads 3 s apart at 16:34:47 / :50 and refused the next one 62 s later |
| runner / OS / `CI=true` | a container with all three present behaved identically to the GitHub runner; the same runner accepts development in the same second |
| environment name ambiguity | `railway environment list` shows exactly one environment named `staging` (`6b5f27a3…`, `isEphemeral: false`, `restricted: false`, created 2026-11-02 by forking `staging-Old`); all three services CI deploys report a `SUCCESS` latest deployment on it, so nothing is paused or stuck |
| environment protection rules | none configured; a probe job declaring the same environment produced both outcomes |
| connected git source | **this row was dismissed in our first write-up and we now think that dismissal was a reasoning error — see "the one variable that fits" below.** Re-measured 2026-11-17 with `railway api serviceInstance(serviceId, environmentId) { source { repo } }`: staging's instances report `source.repo = paymax2022/spotlight-latest1`, development's report `repo: null`, production's reports `source: null`. Staging also accepted twelve consecutive uploads with that source connected, which is why we dropped it. **Re-checked 2026-11-18 with `serviceInstance(serviceId, environmentId){ source{ repo } }`: the property is not even uniform across staging** — `backend` and `frontend-web` report `repo: paymax2022/spotlight-latest1`, `frontend-admin` reports `repo: ""` (an empty string, not null), and development reports `null` for all three. The clean test of the source hypothesis is running now: `frontend-admin`'s source was disconnected at ~15:52Z and its CI leg re-run, so the verdict is an A/B against `backend` and `frontend-web` in the same run rather than another correlation. This row stays open until that lands. **It landed: the verdict is NO — see "Status of that sentence" below and episode 12; the source was restored and verified by readback** |

## The one variable that fits

> **Superseded as of 2026-11-18 16:47Z — read this section for the reasoning, not
> for the ask.** The hypothesis below was tested twice that afternoon and failed
> both times; the falsification and the surviving discriminator (the credential
> path) are recorded immediately after it, and the live ask is the one in
> "The ask". We are leaving the section in place because the withdrawal *is* the
> finding we want you to see.

`--environment staging` is the only difference between the refused calls and the
accepted ones — same project, same three service IDs, same CLI build, same
archive shape, same runner, same second, different answer. And the property that
makes that environment unique in this project is the connected git source above,
re-measured service by service at 2026-11-17 00:10Z:

| service | `source.repo` on `staging` | on `development` | on `production` |
|---|---|---|---|
| `backend` | `paymax2022/spotlight-latest1` | `null` | `source` is `null` |
| `frontend-web` | `paymax2022/spotlight-latest1` | `null` | `source` is `null` |
| `frontend-admin` | `paymax2022/spotlight-latest1` | `null` | `source` is `null` |

`staging` is therefore the only environment in this project whose uploadable
service instances carry a `ServiceSource` with a repo — and the property is
per-instance, not per-environment: staging's own Redis instance exists and
reports `source.repo = null`. The three instances that carry a repo are exactly
the three that have ever refused an upload. Redis would be the control inside the
refusing environment, but a database service is not something `railway up` can
upload, so we cannot exercise it.

We rejected the source because staging *also* accepted uploads while it was
connected. That proves only that the source is not sufficient to cause a
refusal. It does not rule it out as a necessary condition, and no other
candidate explains why `development` accepted in the same job at the same second
in both episodes. We state the limit of that comparator rather than lean on it:
production, which also carries no `ServiceSource`, was last uploaded from a
laptop at 09:06:11Z and 09:06:41Z on 2026-11-16 (`616bd93b…` and `ea71b561…`,
both `SUCCESS`) — seven hours *before* this episode's fault window opened, so its
legs have never been asked for an upload while the fault was live. The clean test
of the source hypothesis is staging's own source, which we have not touched.

## Positive control, 2026-11-18 17:16-17:22Z: these same instances deploy `main` fine when Railway pulls the commit

We can now show that the refusing endpoint is the only broken part of this
environment, without waiting for you. `serviceInstanceDeploy` — the mutation
behind the dashboard's **Deploy** — was called once per staging service with
`latestCommit: true`:

```
railway api 'mutation($s:String!,$e:String!,$latest:Boolean){
  serviceInstanceDeploy(serviceId:$s, environmentId:$e, latestCommit:$latest) }' \
  --var s=<serviceId> --var e=6b5f27a3-a290-4574-a977-363eb21d43ad --var latest=true
```

Each returned `true`, each created a deployment row **with a `snapshotId`** — the
thing the upload path never gets far enough to make — built from
`branch: "main"`, and reached `SUCCESS` inside two minutes:

| service | deployment | created | `snapshotId` | `meta.commitHash` | status |
|---|---|---|---|---|---|
| `frontend-admin` | `bf679fce` | 17:16:40.749Z | `4e4c5637` | `a30a8fd5b…` | `SUCCESS` |
| `frontend-web` | `484b5797` | 17:18:26.703Z | `ff3e708e` | `a30a8fd5b…` | `SUCCESS` |
| `backend` | `7de6cf94` | 17:18:52.387Z | `531a9cf6` | `a30a8fd5b…` | `SUCCESS` |

and staging serves it: `GET /api/v1/public/build` on
`backend-staging-new.up.railway.app` answers
`{"commit":"a30a8fd5b68e084ac5b96436e97e1204fc0c17ac","started_at":"2026-11-18T17:21:48Z"}`
— the exact tip whose own staging upload legs refused 27 out of 27 in every run
whose legs opened, the last being run `44323824351` at 14:55-15:33Z.

So the project, the environment, all three service instances, their builds and
their swap-over are healthy **now, in the same minutes the upload path is
refusing**. Set that beside the credential-scope row above, where the same
staging token authenticates from a runner, resolves to `6b5f27a3…`, and drives
`railway status`, `railway api` and `railway deployment list` without error: the
fault is confined to upload-initiate for this environment and touches nothing
else about staging.

Two further exclusions came out of the same pass, both read-only.
`ServiceInstance.isUpdatable` is `false` on **all nine** instances — three
services in each of development, staging and production — so it cannot be what
separates the refusing three from the accepting six, and a `clearance` on the
staging instances is likewise excluded: it is `null` on all three, and those same
three accepted a deploy 40 s after we asked.

This section does **not** test the `ServiceSource` hypothesis, and we will not
present it as if it did: `serviceInstanceDeploy` and upload-initiate are
different endpoints, and this call went out under an owner user session rather
than a project token, so the endpoint and the credential both changed at once.
What it does settle is the operational half. All three staging instances carry
`source.repo = paymax2022/spotlight-latest1` again — the temporary removal from
`frontend-admin`'s described in the Reproduction notes has been reversed, by us
or from the dashboard we cannot tell from the API — and that instance then built
from that same source without trouble. The question we still put to you is the
one above: does upload-initiate take a different path, reaching out to GitHub,
when the target instance carries a `ServiceSource`?

So the specific thing we would like checked: **does upload-initiate behave
differently for a service instance that has a `ServiceSource` — does it resolve
the installation, look up a branch, or check for an in-flight push-deploy before
answering?** If it reaches GitHub at that point, an intermittent failure there
fits every observation: sub-second refusal, no `Indexing...` line, one
environment only, and recovery on its own timescale. We are ready to disconnect
that source as a test, but we would rather ask than mutate a live environment on
a theory.

**Status of that sentence as of 2026-11-18 16:47Z: the test has reported, and
the answer is NO — this section's hypothesis is falsified.** `frontend-admin`'s
staging `source.repo` was set to `""` at ~15:52Z (`serviceInstanceUpdate` with
`input: {source: {repo: ""}}`; `input: {source: null}` is a silent no-op that
still returns `true`), `backend` and `frontend-web` were left connected, and a
branch-scoped CI run executed all three staging uploads serially inside one
matrix — both arms, one job set, one runner class, one CLI pin, one secret. The
disconnected instance refused in exactly the same way as the two connected ones:
`16:44:57.617Z` and `16:45:21.001Z`, `error decoding response body` / `expected
value at line 1 column 1`, zero `Indexing...` lines, no deployment row. Full
numbers in episode 12. `frontend-admin`'s source has been restored
(`serviceInstanceUpdate input:{source:{repo:"paymax2022/spotlight-latest1"}}` →
readback `source{repo:"paymax2022/spotlight-latest1"}`, `rootDirectory
"frontend-admin"`), so all three staging instances are back in their
pre-experiment state and this pack is no longer describing a mutated config.

Two premises of this section also need correcting on the record: the source
property was never uniform across staging's instances during the experiment
window, and the laptop arm that was going to serve as a control for it turns out
to have been bandwidth-limited, so it controls for nothing. See "What episode 10,
11 and 12 add".

## What episode 10, 11 and 12 add

Three runs on 2026-11-18 afternoon close the last structural gaps and change the
shape of the ask.

**Episode 10 — serialization (`44329801870`, 14:56:37-14:57:59Z).** Episode 9
left one difference between CI's two accepts at 14:23:3x — single serial one-shot
uploads — and its own 27 refusals: CI's staging legs are a three-service matrix,
and every one-shot success up to then had been a serial upload. We took the
matrix and set `max-parallel: 1`, changing nothing else: `ref: main`, the pin,
`environment: staging`, the staging secret, `scripts/ci/railway-deploy.sh`, all
three services. Every leg refused (`Indexing lines: 0`, `decode-error lines: 4`
with `RETRY_ATTEMPTS=2`). Concurrency was the last repo-side structural
difference we could name, and it is now falsified too.

**Episode 11 — the laptop arm, measured, and withdrawn as evidence (15:18-16:20Z).**
A retry driver running from the project owner's laptop, one upload at a time, put
a 7.5 MB archive and six 133 MB archives through the same environment with the
same credential. `--verbose` reported the size of each; the small one landed
(`162c1d04`, `SUCCESS` 15:18:18.823Z — staging's `backend` now runs main's tip
`6057b0d3c`), and every 133 MB one died with
`Failed to upload code with status code 524`:

| row | created (UTC) | service / shape | `bytes:` | status |
|---|---|---|---|---|
| `162c1d04` | 15:18:18.823 | `backend`, `--path-as-root` | 7,511,269 | **SUCCESS** |
| `2071ea80` | 15:27:31 | `frontend-admin`, repo root | 133,527,512 | FAILED (524) |
| `37104509` | 15:38:52.103 | `frontend-web`, repo root | 133,527,512 | FAILED (524) |
| `e0d257a9` | 15:42:57 | `frontend-admin`, repo root | 133,527,512 | FAILED (524) |
| `3b3fa49c` | 15:47:09.377 | `frontend-web`, repo root | 133,527,512 | FAILED (524) |
| `94b26f40` | 15:49:47 | `frontend-admin`, repo root | 133,527,512 | FAILED (524) |
| `4746ac48` | 15:53:34.685 | `frontend-web`, repo root | 133,527,512 | FAILED (524) |

We initially read that as a payload-size discriminator inside staging. **It is
not; it is our own uplink.** `networkQuality -s` on that machine at 16:20Z
measures **11.217 Mbps uplink** (5.896 Mbps downlink, 557 ms idle latency):
133,527,512 bytes is 1,068,220,096 bits, which is 95 s at that rate at line
speed, against a Cloudflare proxy window of roughly 100 s — and 524 is
Cloudflare's origin-timeout status, delivered as an HTML page, which is exactly
what the CLI renders as `error decoding response body` /
`expected value at line 1 column 1`. A 7,511,269-byte archive is 5 s of the same
link. Two earlier captures on the same machine put the same arithmetic on the
wall clock: `Indexing...`/`Uploading...` ran ~35 s before
`error sending request for url (…/up?…)` → `Caused by: operation timed out` on a
7.5 MB archive, and 115 s on a 133 MB one — i.e. the link is variable enough that
even the small archive sometimes does not finish. So the laptop arm tells us
about our bandwidth and the ~100 s ceiling, and nothing about the fault; **we have
stopped uploading repo-root archives from that machine and we withdraw these seven
rows from the differential.** They are documented here rather than deleted because
the pack's earlier claim that "no deployment row is created" needs the correction
below, and because a reader who sees 524 in their own logs deserves the bandwidth
arithmetic before they file it as a server fault.

**Episode 12 — the A/B reports, and the git source is exonerated (16:40-16:46Z).**
Run `44349761092`, workflow "F2 staging upload probe (branch-only, no production
path)" on a diagnostic branch, `checkout ref: main`, `environment: staging`,
`secrets.RAILWAY_TOKEN_STAGING`, `@railway/cli@5.40.1`, the same
`scripts/ci/railway-deploy.sh` Release uses, `fail-fast: false` and
`max-parallel: 1` so the three legs cannot overlap, `RETRY_ATTEMPTS=2` so the run
finishes in minutes either way. The arms differ in exactly one instance property,
re-measured immediately before and after:

| leg (job id) | staging instance's `source.repo` at the time of the leg | attempts | what the CLI printed |
|---|---|---|---|
| `deploy Staging (backend)` (`134961865736`) | `paymax2022/spotlight-latest1` | 2/2 refused `16:40:25.871Z`, `16:40:52.371Z` | `Failed to fetch: error decoding response body` / `expected value at line 1 column 1`, no `Indexing...`, no row |
| `deploy Staging (frontend-web)` (`134961866303`) | `paymax2022/spotlight-latest1` | 2/2 refused `16:41:28.384Z`, `16:41:50.773Z` | same, ~0.5 s after the command |
| `deploy Staging (frontend-admin)` (`134961866826`) | **`""` — source disconnected for this test** | 2/2 refused `16:44:57.617Z`, `16:45:21.001Z` | same |

So the instance whose git source we removed behaved identically to the two that
kept theirs, in the same job, minutes apart. **`ServiceSource.repo` is not the
discriminator**, and with it the last repo-side structural suspect is gone: what
remains is that a project token from a runner is refused pre-row by staging's
upload-initiate while the same account's own login session is accepted on the same
instances within minutes. Six refusals added to the ledger; `frontend-admin`'s
source restored and verified by readback, as recorded above.

**The same A/B one arm earlier, on the lane that actually costs us (15:51:47-16:10:17Z).**
Before the branch matrix, the disconnected instance was tested on the real
`release.yml`: run `44296221501` — episode 8's release of tip `98bb394d0d` —
re-run with `--failed` after `frontend-admin`'s `source.repo` had been set to
`""`, so all three staging legs executed nine attempts each inside one production
release, same runner image, same pin, same secret.

| leg (job id) | `source.repo` during the leg | attempts | what the nine attempts printed |
|---|---|---|---|
| `deploy Staging (backend)` (`134928782893`) | connected | 9/9 refused `15:52:03.751Z` → `16:10:11.718Z` | 8 × `error decoding response body`, 1 × `error sending request for url (https://backboard.railway-staging.com/graphql/v2)` |
| `deploy Staging (frontend-admin)` (`134928782909`) | **`""` — disconnected for this test** | 9/9 refused `15:52:05.476Z` → `16:10:02.476Z` | 9 × `error decoding response body` |
| `deploy Staging (frontend-web)` (`134928783012`) | connected | 9/9 refused `15:52:03.787Z` → `16:10:14.891Z` | 9 × `error decoding response body` |

Zero `Indexing...` and zero `Uploading...` lines on all three legs, and the run
created no deployment row: queried afterwards through the API, the only staging
row anywhere in the 15:50-16:11Z window is `4746ac48` at 15:53:34.685Z — the
laptop's own 524, `meta.cliMessage = 6057b0d3c…`,
`meta.cliCaller = automation:launchd:f2_staging_driver` — not CI's sha. Twenty-
seven attempts, with the property under test the only difference between the
three legs, and the disconnected leg was indistinguishable from the two connected
ones. Same verdict as the branch matrix twenty minutes later, reached first on the
transport that matters.

**One host name we can hand you, with the caveat that it is n=1.** Across every
staging leg we have logs for, exactly one CI attempt printed the endpoint it was
talking to — the backend leg's sixth attempt, 16:02:44.979Z above:
`error sending request for url
(https://backboard.railway-staging.com/graphql/v2)`. Nothing on our side selects
an API domain: `release.yml` sets `RAILWAY_PROJECT`, `RAILWAY_HTTP_TIMEOUT` and
per-leg `RAILWAY_TOKEN`/`RAILWAY_ENV` only, the four repository `vars.*` are
feature flags, and the `staging`, `development` and `production` GitHub
environments carry no variables at all (production has one secret,
`SUPABASE_DB_PASSWORD`). So that host came from your side of the wire. We are not
claiming it is the cause — the other 26 attempts printed no URL — but if a canary
or blue/green hop exists between `backboard.railway.com` and
`backboard.railway-staging.com`, it is invisible to a client and one log lookup
for you.

**One correction that does survive the withdrawal.** Every CI refusal in episodes
1-10 created **no** deployment row and printed no `Indexing...` line. Each of the
laptop timeouts above created a `FAILED` row carrying our commit as
`meta.cliMessage`, and `deployment(id:)` on two of them —
`37104509-b197-40c6-bbd0-242bedae5b6a` and
`4746ac48-775f-455b-a380-65ac23749b00` — returns `snapshotId: null`,
`diagnosis: null`. So `error decoding response body` is what the CLI prints for
*any* non-JSON answer, and it covers at least two distinct server outcomes: a
pre-row refusal (the CI arm, sub-second, no row, which is the one we are asking
about) and a post-row snapshot timeout (an upload that dies mid-transfer). That
distinction is why this pack's title needs reading with the timestamps: only the
no-row cases are F2.

**The route's front door is healthy, and that is the problem.** A body-less
`GET` and `POST` to the exact upload URL, from a CI runner, at 15:20:48Z
(run `44334536965`; no archive was sent, deliberately — a real payload would land
on staging):

| probe | status | time | body |
|---|---|---|---|
| `GET …/environment/6b5f27a3…/up?serviceId=70de07d8…` with the staging token | `404` JSON `{"message":"Not Found","requestId":"ea241832-…"}` | 54.7 ms | 74 bytes |
| `GET` the same with the development token on `87489af5…` | `404` JSON, `requestId d0f75cd5-…` | 45.8 ms | 74 bytes |
| `POST` with the staging token, no body | `401` JSON `{"message":"User does not have access to environment 6b5f27a3-…","requestId":"3208cdc0-…"}` | 50.9 ms | 142 bytes |
| `POST` with the development token, no body | `401` JSON, same sentence for `87489af5-…`, `requestId 326c1c01-…` | 174.6 ms | 142 bytes |

Every answer is clean JSON in under 200 ms, `server: cloudflare`,
`via: 1.1 google`, `cf-cache-status: DYNAMIC`, `cf-ray: …-PDX`. Two things
follow. First, the 401 sentence is not a staging authorization fault — the
development token, whose environment accepts every release, is told exactly the
same thing on this request shape, so a body-less `POST` is simply not the upload
handshake and we do not read anything into it. Second, the refusal only appears
when a real archive is put behind the call, so whatever times out is on the
payload path, not the auth path — and that is where we would like the server-side
log for the 15:38Z, 15:46Z, 15:49Z and 15:53Z attempts.

**What is left standing.** With the CLI pin, the archive shape, the checkout, the
secret's validity, in-flight concurrency and now the connected git source all
falsified from inside CI, the only discriminator this pack still has is the
**credential path**: a per-environment project token from a runner refuses, while
the same project's own CLI login session from a workstation passes initiate on the
same instances within minutes (rows `a6cd8fd3…` `SUCCESS` 16:12:12Z and
`162c1d04…` `SUCCESS` 15:18:18.823Z, both staging, both with `source.repo`
connected). We are testing that now by minting a fresh, staging-scoped project
token and repeating the identical serial probe with it, which separates "this
token" from "project tokens as a class". **It landed, and the split was wrong
twice over**: episode 13 — a token minted at 21:13:48Z — refused 27-for-27, so
"this token" is not the discriminator either, and the CI-arm reproduction below
then accepted a single-shot upload from the *same* credential seven minutes
after its own 27 refusals — the fault is a time window on the upload-initiate
path, not a property of any credential ([Resolution](#resolution--2026-11-18-2154z-the-fault-is-time-windowed-and-staging-no-longer-depends-on-it)).

## The CI arm reproduced cleanly on a fresh commit, 2026-11-18 18:10-18:29Z — and two more of our own explanations died with it

This is the run we have been waiting for since the fault began. Release run `44359708940` (`main`
`5ec5870ce8c9234609829a730a4c442594a6481e`) is the **first** run in this whole episode whose gate returned
`proceed` rather than being cancelled or `superseded`-no-op'd by the merge train, so its staging legs
opened for the first time in roughly two days — and all three refused, 9 attempts out of 9, without
creating a single deployment row.

| leg | outcome | window |
| --- | --- | --- |
| `release gate` | **success** (verdict `proceed`) | 17:34:15 → 18:09Z |
| `migrate staging database` | **success** (`supabase db push` applied) | 18:09 → 18:10Z |
| `deploy Development (frontend-admin)` | **success** | 18:09:26 → 18:11:03 |
| `deploy Development (backend)` | **success** | 18:09:26 → 18:12:38 |
| `deploy Development (frontend-web)` | **success** | 18:09:27 → 18:13:05 |
| `deploy Staging (frontend-web)` | **failure** — 9/9 refusals | 18:10:06 → 18:28:51 |
| `deploy Staging (backend)` | **failure** — 9/9 refusals | 18:10:06 → 18:29:02 |
| `deploy Staging (frontend-admin)` | **failure** — 9/9 refusals | 18:10:06 → 18:29:35 |
| `smoke Staging` / production trio | skipped (by design: no upload, no smoke) | 18:29:36 |

Every one of the 27 staging attempts printed the same four lines and nothing else:

```
Failed to fetch: error decoding response body

Caused by:
    0: error decoding response body
    1: expected value at line 1 column 1
```

with no `Indexing...`, no `Uploading...`, and — checked independently through the API, not just from the
logs — **no deployment row created**: at 18:12Z, mid-ladder, all three staging instances still reported
their 17:16-17:18Z rows. The retry ladder itself behaved exactly as designed (the `frontend-web` leg slept
68/121/169/131/129/153/173/150 s, ≈ 18.5 min end to end), which retires the idea that our budget is too
short: it covered more than the 883 s continuous-fault window measured in episode 11, and all 27 attempts
still refused.

**Three things this run settles, and the first two are our own hypotheses losing.**

1. **Archive size does not discriminate inside CI.** The `backend` leg ran
   `railway up backend --path-as-root … --detach --verbose --message 5ec5870ce…`, i.e. the ~7.5 MB
   directory archive that this report's size-boundary row records as *accepted* from a laptop, and it was
   refused 9/9 in the same minutes that the 133 MB frontend archives were refused. So within the CI arm
   small and large behave identically; the 7,511,269 B / 133,527,512 B boundary is a property of *our
   laptop's uplink* (524 from Cloudflare), not of Railway's upload-initiate.
2. **`--verbose` produces no extra detail on this arm.** We added it in #1074 expecting the request URL,
   the `bytes:` count and the origin status code. In CI it printed none of those — the step output jumps
   straight from `=== deploying backend to staging (5ec5870ce…) ===` / `stamped backend/BUILD_COMMIT` to
   `Failed to fetch: error decoding response body`. The `status code 524` we can surface is the *laptop*
   failure; the CI refusal gives the CLI nothing to print, which is itself evidence that no HTTP response
   with a status ever reached the client. We therefore still cannot hand you a status code for the arm
   that matters, and no flag on our side will change that — it needs a server-side lookup.
3. **Nothing else moved.** Same runner image as the three successful development legs minutes earlier,
   same pinned `@railway/cli@5.40.1`, same script, same commit, same project; the only differences remain
   the environment (`staging`) and the environment-scoped token.

**Positive control repeated on the same commit, 18:31-18:34Z, this time with an explicit sha.** Fifteen
minutes after CI gave up on `5ec5870ce`, the same three staging services were deployed to that exact
commit through the dashboard lane —
`serviceInstanceDeploy(serviceId:$s, environmentId:$e, commitSha:"5ec5870ce…")` → `true` ×3, rows
`b6a58148` (18:33:12), `5b5b847f` (18:33:39), `52d7f9e6` (18:34:07), each **SUCCESS with a `snapshotId`**
(`b3e271cf` / `f1080258` / `82807a5e`), each with `meta.commitHash = 5ec5870ce…`, `meta.branch = main`,
`meta.reason = deploy`. Serving was confirmed from outside:
`https://backend-staging-new.up.railway.app/api/v1/public/build` →
`{"commit":"5ec5870ce8c9234609829a730a4c442594a6481e","source":"env","started_at":"2026-11-18T18:33:44Z"}`,
and both frontend hosts returned 200 (`/` and `/admin/login`). Staging is therefore **not** behind main
because of our pipeline — it is behind only in the sense that it can no longer be reached by upload.

The distinction we need from you has narrowed to one thing: `POST /up`-equivalent initiate, called with a
**project token scoped to the staging environment**, refuses before producing a row; every other way of
starting a deployment of that same commit to those same instances — user-session upload, repo-lane
`serviceInstanceDeploy`, with or without a pinned `commitSha` — succeeds.



## Cost to us

`release.yml` promotes `main → development → staging → production`, with
`smoke-staging` gating production. Every staging upload refused means production
is never attempted: `deploy Production` and `smoke Production` skip. Releases have
therefore been done by hand-running `railway up` from a laptop, which is exactly
the audit gap your CI path is meant to remove. Our retry budget is not the fix —
we have already widened it to 900 s of guaranteed backoff, and in episode 2 that
budget spent 1223 s of attempts, was refused 27 times out of 27 calls, and was
still being refused the moment it gave up. Episode 3 repeated the shape back to
back: on 2026-11-17, 07:36-08:16Z, two consecutive runs were refused 54 times out
of 54 staging calls across a single 40-minute window, still with no deployment
row to show for any of them. Episode 4 closed the same day with the strongest
form of the differential we can produce: run `44076555018` refused 27 out of 27
staging calls (12:26:06-12:45:56Z, nine per leg) in a run whose three development
uploads succeeded at 12:25:32-39Z and whose `migrate staging database / supabase
db push (staging)` job — which reaches the staging database over its own
`SUPABASE_*` credentials and never calls Railway at all — succeeded in the same
minutes. We now rate that leg weaker than we first wrote it: measured in
episode 6's run, the step logs `Connecting to remote database...` and then
`Remote database is up to date.` and exits, so it proves the staging Postgres
is reachable and its migration registry is at head — not that anything was
written, and nothing about Railway, which it does not call. The load-bearing
comparator stays the same run's development legs: only upload-initiate answers
non-JSON. Episode 5 is that
same release dispatched twice more in the hour after: runs `44086726792` and
`44092969961`, both `workflow_dispatch` of the same commit `b4bba6e5f`, refused
54 times out of 54 staging calls (nine per leg per run, 12:50:22-13:48:17Z) while
each run's own three development uploads were accepted and its own staging
`supabase db push` succeeded; that leg is a Supabase call, per above, so it is
the uploads doing the work. The comparator is now down to seconds — development
`backend` created deployment `c68da956` at 13:28:34.784Z, and staging `backend`
was refused 49 s later at 13:29:24.172Z, same commit, same runner, same CLI build,
same project, same service ID.

Episode 6 is run `44108272486`, the push of `c5d92c464` — five files:
`scripts/ci/release-gates.py` and its harness, i.e. the gate that decides
whether to deploy at all, a comment-only hunk in `.github/workflows/ci.yml`, and
two docs files. Nothing in the deploy path changed: it does not touch
`scripts/ci/railway-deploy.sh` or the `railway up` call. The gate ran that new
code, returned `proceed` after 41m46s, and the upload path then behaved exactly
as in the five earlier episodes: nine refusals on each staging leg, 27 calls
across 1,170 s (15:37:37.183-15:57:07.561Z), each leg's first refusal 727, 448
or 573 ms after its own deploy marker, and zero `Indexing...` and zero
`Uploading...` lines in all three legs. Development in the same run produced
`SUCCESS` rows at 15:36:37.443Z (`b6a4949f`), 15:36:41.228Z (`9107e0c5`) and
15:36:43.953Z (`069837f2`). The tightest same-basis pair is development
`backend`'s row against staging `backend`'s first refusal, 54.2 s apart, which
does *not* beat episode 5's 49 s
— so we record episode 6 as a sixth repetition, not as a tighter differential.
Production was again never attempted: `smoke Staging`, `migrate production
database`, `deploy Production` and `smoke Production` all skipped.

Episode 7 is run `44285855063`, a push to `main` at
`a09d99f321bfdb5b5bef9995ebfe50d721fba957` — ten files, all of them
`backend/**`, `contracts/openapi.yaml` and one ADR. It adds two things the
record did not already have.

First, **content independence measured rather than argued.** `frontend-admin`
was refused nine times out of nine (job `134758402040`, first refusal
11:07:52.678Z, last 11:26:56.071Z) although `git show --name-only` on that very
commit returns **zero `frontend-admin/` paths**, and the diff against the
immediately preceding `main` (`f6f762aca`) is likewise empty for that directory:
between the release before it and this one the admin service's upload payload
did not change at all, yet its staging leg failed where nothing else about it
did either. We state the limit of that rather than lean on it — five
`frontend-admin/` files have changed since staging last accepted an upload
(anchor `f90b3ef30`, 2026-11-16), so this episode does not show the payload was
never touched. What it does show is that a service this release never modified
fails 27-of-27 exactly like the two services it did, which leaves no version of
"the changed app breaks staging uploads" standing.

Second, **the comparator is down to 29.3 s.** The gate (`134738569937`) cleared
in 36m25s (10:30:12→11:06:37Z) and returned `proceed`. The three development
legs then took `railway up` from `Uploading...` to a returned deployment ID at
11:06:55.021Z (`d1348626`, frontend-admin), 11:06:55.744Z (`e7a77f9a`, backend)
and 11:07:04.482Z (`018be5b2`, frontend-web), and all three `smoke Development`
legs passed. The same run's staging legs, started at 11:07:20Z, then died
nine-for-nine with `Failed to fetch: error decoding response body` / `expected
value at line 1 column 1` across 27 calls and 1,165 s (11:07:30.849 —
11:26:56.071Z), with **zero `Indexing...` and zero `Uploading...` lines in all
three legs** — counted, not recalled. Same service, same runner, same CLI build,
same project, same service ID:

| service | development `Uploading...` accepted | staging first refusal | apart |
|---|---|---|---|
| frontend-web | 11:07:04.482Z (`018be5b2`) | 11:07:33.755Z | **29.3 s** |
| backend | 11:06:55.744Z (`e7a77f9a`) | 11:07:30.849Z | 35.1 s |
| frontend-admin | 11:06:55.021Z (`d1348626`) | 11:07:52.678Z | 57.7 s |

The frontend-web pair beats episode 5's 49 s and episode 6's 54.2 s, and it is
the right basis: one accepted upload-initiate round trip and one refused one for
the *same service*, inside one minute of each other. The run's
`migrate staging database / supabase db push (staging)` (`134758048845`)
succeeded at 11:07:16Z, which — read as episode 6 corrected it — proves the
staging Postgres is reachable and at head, and says nothing about Railway.
Production was again never attempted: `smoke Staging`, `migrate production
database`, `deploy Production` and `smoke Production` all skipped.

Episode 8 is run `44296221501`, the release of the very next `main` tip,
`98bb394d0d` — the merge of the cashtag client parity (PR #1064: the BFF
resolver, two screens' cashtag hunks and the mobile cashtag tests; no
`backend/` and no `frontend-admin/` file in it either). Its gate
(`134773823212`) cleared in 36m37s (11:36:28→12:13:05Z), development deployed
and smoked fine — `Uploading...` accepted at 12:13:26.676Z (`b782c660`,
frontend-admin), 12:13:27.214Z (`433552ad`, backend) and 12:13:37.288Z
(`d15f8720`, frontend-web) — and then the three staging legs, started at
12:14:03Z, refused nine-for-nine across 27 calls and 1,183 s
(12:14:15.378-12:33:57.938Z) with the same decode error and **zero
`Indexing...` and zero `Uploading...` lines in all three legs, counted**. The
same-service pairs are 48.7 s (frontend-admin), 51.1 s (backend) and 49.5 s
(frontend-web) — right at episode 5's 49 s, not tighter, so episode 7's 29.3 s
stands as the tightest on the record. This run adds one more sampling fact:
between episode 7's refused tip and this one, the cashtag stack had merged onto
`main`, `frontend-web` changed, and `frontend-admin` again changed nothing and
again failed 27-of-27 with the same transport refusal — the fault has now
outlasted two different tips in one day, and every staging `latestDeployment`
row is still dated 2026-11-16. Production was never attempted: `smoke Staging`
(`134804645166`) and `smoke Production` (`134804648020`) skipped.

Episode 9 is run `44323824351`, the release of tip `6057b0d3c` — the menu
visibility change (one migration re-slotted above the registry schema, the
services-grid/module-keys gating and its three unit-test files, a new
non-required CI job, two docs files; no `backend/` and no `frontend-admin/`
file in it). Its
gate (`134869605743`) cleared in 30m51s (14:24:04→14:54:55Z) and returned
`proceed`. Development deployed and smoked fine — `Uploading...` accepted at
14:55:14.514Z (frontend-web), 14:55:17.727Z (frontend-admin) and 14:55:22.210Z
(backend), all three `smoke Development` legs passed — and the run's
`migrate staging database / supabase db push (staging)` (`134889897933`)
connected at 14:55:21Z, logged `Applying migration
20271600000000_mobile_menu_modules.sql...` at 14:55:25Z and finished at
14:55:27Z — a Supabase call, per episode 4, but this time it moved data: the
live staging payload behind `/api/v1/modules/visibility` went from 34 keys
(last pre-migration read 14:41Z) to 38 keys (read 14:58Z, re-measured 15:09Z),
which is what
that migration exists to do. The three staging legs, started at 14:55:33Z,
then refused nine-for-nine across 27 calls — backend 14:55:48.000-15:15:07.888Z
(1,160 s), frontend-web 14:55:47.777-15:14:41.980Z (1,134 s), frontend-admin
14:55:47.837-15:15:48.364Z (1,201 s) — with the same decode error and **zero
`Indexing...` and zero `Uploading...` lines in all three legs, counted**. Same
service, same runner, same CLI build, same project, same service ID:

| service | development `Uploading...` accepted | staging first refusal | apart |
|---|---|---|---|
| backend | 14:55:22.210Z | 14:55:48.000Z | **25.8 s** |
| frontend-admin | 14:55:17.727Z | 14:55:47.837Z | 30.1 s |
| frontend-web | 14:55:14.514Z | 14:55:47.777Z | 33.3 s |

backend's 25.8 s beats episode 7's 29.3 s and is the tightest pair on the
record. Production was again never attempted: `smoke Staging`,
`migrate production database`, `deploy Production` and `smoke Production` all
skipped at 15:15:50Z.

Episode 9 adds one fact the eight earlier episodes could not: **in the same
minutes, staging's upload-initiate answered normally for uploads that came from
outside CI.** Local deploys created staging-scoped rows at 14:23:32-35Z
(`f2A-/f2B-058101df…`, the recovery-probe branch), 15:00:33Z (backend
`e907664a`, **SUCCESS**, labeled `diag-verbose-1`) and 15:07:09-15:08:19Z
(three rows from a local refresh automation, all failing later at build with
`Failed to create code snapshot` — a packaging fault on the submitting machine,
not the transport refusal), and at 15:18:18Z backend `162c1d04` was **BUILDING**
from tip `6057b0d3c` itself (it has since concluded **SUCCESS** — staging
backend now runs the released tip, deployed locally). Same environment, same
services, same CLI —
accepted locally while CI was refused 27 of 27 inside one window, which moves
the suspicion from "the staging environment is rejecting uploads" to "the
refusal tracks the caller's path". The staging `latestDeployment` records at
15:07-15:20Z are all local rows, none from CI; frontend-web's newest SUCCESS
remains `d5825eff` (2026-11-16 16:11:27Z) and frontend-admin's `e4670d96`
(2026-11-16 15:56:15Z) — dark 46 h 56 m and 47 h 24 m at those anchors — while
backend's newest SUCCESS in that window was the local `e907664a` at 15:00:33Z,
ending a 45 h 54 m dark span that CI never got to end.

One attribution trap worth recording, because the pack's own method relies on
timing: `Service.deployments(first: N)` is **not** environment-scoped — its
14:55:14-22Z rows (cliMessage `6057b0d3c…`, SUCCESS, imageDigest present) are
this run's own *development* deployments, created 0.1-0.2 s after each
development leg's `Uploading...` line, and reading them as staging successes
would invert the story. Staging-scoped reads need
`serviceInstance(serviceId, environmentId){ latestDeployment }` or
`deployments(input: {environmentId, serviceId})` — introspection says
`DeploymentListInput` takes environmentId/serviceId/projectId/status and no
page-size field, so that call returns the full history. Finally, this
afternoon also re-probed episode 8's own run (`gh run rerun --failed`, attempt
2, legs 13:40:29-14:00:18Z): all three staging legs refused 9/9 again, zero
`Indexing`/`Uploading` lines — one run has now refused 54 staging calls across
two attempts in a single day.

## Reproduction

Push any commit to `paymax2022/spotlight-latest1:main` and watch
`Release (main → development, staging, production)` → `deploy Staging (*)`. The
fault is intermittent, so this may need several attempts, and a docs-only merge
produces no attempt at all: run `44111967023` cleared its gate in 5m30s and
skipped every deploy leg because no service changed, so a sample needs a commit
that changes a service. Thirteen episodes are on the record: 16:23:32-16:38:15Z on
2026-11-16, in which CI's staging calls were refused throughout (though a probe
job was accepted twice inside that span, at
16:34:47 and 16:34:50Z); 23:18:25-23:38:48Z the same day, in which all 27 were
refused; and 07:36:04-08:16:24Z on 2026-11-17 — a 40-minute window spanning two
runs back to back — in which all 54 were refused: nine calls per staging leg per
run, every one the same decode error, zero `Indexing...` lines, while the second
run's three development legs uploaded fine and passed their smokes in the same
minutes; and 12:26:06-12:45:56Z the same day, in which one push-triggered release
was refused 27 times out of 27 while its own three development uploads succeeded
16 minutes earlier and its own `migrate staging database / supabase db push
(staging)` job succeeded against the staging database on Supabase's own
credentials, which is not a Railway call; and 12:50:22-13:48:17Z the same day —
3,474 s spanning two back-to-back dispatches of that identical commit — in
which all 54 staging calls were refused, nine per leg
per run, every one the same decode error with zero `Indexing...` and zero
`Uploading...` lines, while both runs' own development legs uploaded fine and
passed their smokes; and 15:37:37-15:57:08Z the same day, in which a sixth
release — the one carrying our gate hardening — was refused 27 times out of 27
while its own three development uploads built `SUCCESS` rows 54-60 s earlier;
and 11:07:30-11:26:56Z on 2026-11-18, in which a seventh release — a
backend-only feature commit — was refused 27 times out of 27 while its own
development legs returned deployment IDs 29.3-57.7 s before the same service was
refused, and in which `frontend-admin`, a service that commit never touched,
failed all nine of its calls exactly the same way; and 12:14:15-12:33:58Z the
same day, in which the eighth release — the next tip, which touched
`frontend-web` and not `frontend-admin` — was refused 27 times out of 27 while
its own development legs returned deployment IDs 48.7-51.1 s before the same
service was refused; and 14:55:47-15:15:48Z the same day, in which the ninth
release — the menu-visibility tip — was refused 27 times out of 27 while its
own development legs returned deployment IDs 25.8-33.3 s before the same
service was refused, its own `migrate staging database` leg applied a real
migration, and uploads to the same staging services from outside CI were
accepted inside the window (one backend SUCCESS at 15:00:33Z, and — read
together with episode 11 below — the rest of that afternoon's local attempts
dying on a 524 against `backboard`, not on the submitting machine); and
14:56:37-14:57:59Z the same day, in which the tenth episode — Release's staging
matrix copied onto a branch with `max-parallel: 1`, so its three uploads could
not overlap — was refused 4 times out of 4 (`Indexing lines: 0`); and
15:27:31-15:53:34Z, in which the eleventh episode — a laptop retry driver, one
upload at a time — landed a 7,511,269-byte backend archive at 15:18:18.823Z
(`162c1d04`, `SUCCESS`, staging's backend now on main's tip) and timed out on six
133,527,512-byte repo-root frontend archives with
`Failed to upload code with status code 524`. **Those six are not F2**: the
uploading machine measures 11.217 Mbps uplink, so 133 MB is ~95 s of transfer
against a ~100 s proxy ceiling, and each produced a `FAILED` row (the two we
queried carry `snapshotId: null`) — a mid-transfer death, not the pre-row refusal this ledger
otherwise records. They stay listed because the withdrawal is itself the finding
someone reading their own 524 needs. And 16:40:10-16:45:23Z the twelfth episode — the same matrix on a branch,
serial, two attempts each, with `frontend-admin`'s staging git source
disconnected as the A/B against the two instances that kept theirs — refused 6
times out of 6, the disconnected instance indistinguishable from the connected
ones (`134961865736` / `134961866303` / `134961866826`), which is how
`ServiceSource.repo` left the list of suspects; and 21:27:25-21:47:07Z the
thirteenth episode — the staging `RAILWAY_TOKEN` replaced minutes earlier, at
21:13:48Z, to test the one variable every episode had left uncontrolled — was
refused 27 times out of 27, the first refusal 0.84 s after its step group
opened, so a brand-new credential behaves identically to the old one. At
21:54:16Z, seven minutes after that run closed, the same token, runner and CLI
build accepted a single-shot staging upload, and a `serviceInstanceDeploy`
mutation in the same minute built and served main's tip from the connected
repo — the window's other edge, recorded in [Resolution](#resolution--2026-11-18-2154z-the-fault-is-time-windowed-and-staging-no-longer-depends-on-it).
Not one staging deployment row was created on 2026-11-17: at 08:18Z the
three `latestDeployment` records still dated from 2026-11-16 (`e4670d96`,
`d5825eff`, `28946ae4`), and a fourth episode four hours later did not change
that — re-measured at 12:50Z, after all 27 of episode 4's refusals, the staging
instances still report those same three 2026-11-16 deployments, and the project's
only deployment rows created after 12:00Z are that run's three `development`
uploads. Re-measured a fifth time at 14:45Z, after all 54 of episode 5's
refusals: staging's `latestDeployment` records are *still* `28946ae4`,
`d5825eff` and `e4670d96`, all dated 2026-11-16 — the environment has now been
dark for 21 h 39 min — while `railway deployment list --environment development`
for the same commit shows rows created at 12:25:32-39Z, 12:49:56-12:50:00Z and
13:28:32-34Z — the 13:28 set `SUCCESS`, the two earlier sets `REMOVED` only
because the later upload superseded them, which is development behaving
normally. Re-measured a sixth time at 16:01:40Z, after all 27 of episode 6's
refusals: staging's `latestDeployment` records are *still* `28946ae4`,
`d5825eff` and `e4670d96`, all dated 2026-11-16 — the environment has now been
dark for 22 h 55 min — while that run's three development instances report the
`SUCCESS` rows named above. Re-measured a seventh time at 17:33:16Z, ninety
minutes on and with no further release attempted since the docs-only run
`44111967023`: the same three 2026-11-16 rows are still `latestDeployment` for
all three services, so on backend's 17:06:29.046Z anchor staging has been dark
for 24 h 27 min. Re-measured an eighth time at 2026-11-18 11:49:55Z, after all
27 of episode 7's refusals and with no other staging attempt in between: the
same three 2026-11-16 rows are still `latestDeployment` for all three services,
so on backend's 17:06:29.046Z anchor the environment has now been dark for
**42 h 43 min** across seven episodes. Re-measured a ninth time at 2026-11-18
12:36:59Z, after all 27 of episode 8's refusals: the same three 2026-11-16 rows
are still `latestDeployment` for all three services, so the environment has now
been dark for **43 h 30 min** across eight episodes — and since a successful
upload would have created a newer row, those unchanged timestamps are themselves
the proof that staging has accepted nothing at all in that span. Re-measured a
tenth time at 15:07-15:33Z on 2026-11-18, after all 27 of episode 9's refusals:
the staging-scoped `latestDeployment` records are now backend `162c1d04`
(tip `6057b0d3c`, created by a local deploy at 15:18:18Z — `BUILDING` when
probed 15:20Z, **SUCCESS** by 15:33Z), frontend-web `76e58284` (FAILED, local,
15:07:44Z) and frontend-admin `c674cd77` (FAILED, local, 15:20:27Z) — none of
them created by CI. frontend-web's newest SUCCESS remains `d5825eff`
(2026-11-16 16:11:27Z) and frontend-admin's `e4670d96` (2026-11-16 15:56:15Z),
so those two services were dark 46 h 56 m and 47 h 24 m at those anchors;
backend's newest SUCCESS is the local `162c1d04` (before it `e907664a` at
15:00:33Z — the first staging row since 2026-11-16, closing a 45 h 54 m dark
span that nine CI episodes never closed). Both staging successes came from
local uploads in CI's refusal window; CI itself created no row. One method note: the
`serviceInstance(serviceId, environmentId){ latestDeployment }` probe still
works for staging, but for the development and production environment IDs it now
returns `latestDeployment: null` for this credential rather than a row — so
episode 7's development evidence is taken from the `Uploading...` and
`Build Logs: …?id=<deployment>` lines in that run's own job logs, not from a
GraphQL read, and `railway api` accepts no `--project` flag (it exits with clap's
`For more information, try '--help'`, which reads like a quoting error and is
not one). All four of 2026-11-17's episodes sit inside a single day
in which the development project token (a different credential from staging's,
per Identifiers), the same CLI and the same three service IDs accepted every
development upload. Job logs are retained: runs `43905969462`,
`43909191817`, `43913775480`, `43972239504`; staging jobs `133687154665` /
`133687154683` / `133687154708` (episode 2), `133891749720` / `133891749721` /
`133891749748` (episode 3, re-run attempt), `133899929022` / `133899928994` /
`133899928889` (episode 3, dispatch), `134038233231` / `134038233306` /
`134038233308` (episode 4, run `44076555018`, push to `main` at
`b4bba6e5f3b8057a83c2f447e8e60085efcea64f`), `134051443726` / `134051443747` /
`134051443856` (episode 5, run `44086726792`) and `134073206498` /
`134073206566` / `134073206688` (episode 5, run `44092969961`) — both of those
runs being `workflow_dispatch` attempts of the same commit
`b4bba6e5f3b8057a83c2f447e8e60085efcea64f`, whose own development legs are jobs
`134051183072` / `134051183108` / `134051183252` and `134072854755` /
`134072854783` / `134072854845`, and whose staging `db push` jobs are
`134051184868` and `134072855096`. Episode 6 is run `44108272486`, a push to
`main` at `c5d92c46423bbac5da4f608232ce1ae63ed6df4d`, whose staging jobs are
`134155618689` / `134155618802` / `134155618892`, whose development legs are
`134154961295` / `134154961117` / `134154961292`, whose gate is `134126509186`
and whose staging `db push` is `134154961344`; and episode 7 is run
`44285855063`, a push to `main` at
`a09d99f321bfdb5b5bef9995ebfe50d721fba957`, whose gate is `134738569937`, whose
three staging jobs are `134758402152` / `134758402061` / `134758402040`, whose
development legs are `134758048828` / `134758048709` / `134758048756`, and whose
staging `db push` is `134758048845`; the docs-only run that followed,
`44111967023`, is retained too, as the control showing a no-service change
skips every leg. Episode 8 is run `44296221501`, a push to `main` at
`98bb394d0d65109155cfa0366947f7a929bfca4b`, whose gate is `134773823212`, whose
three staging jobs are `134793654794` / `134793654805` / `134793654687`, whose
development legs are `134793153324` / `134793153321` / `134793153514`, whose
staging `db push` is `134793153712`, and whose skipped `smoke Staging` and
`smoke Production` are `134804645166` and `134804648020`; that run's
`--failed` re-run attempt the same afternoon (episode 9's probe) re-ran staging
jobs `134842442814` / `134842442841` / `134842443078` (13:40:29-14:00:18Z) and
re-concluded `failure` at 14:00:36Z. Episode 9 is run `44323824351`, a push to
`main` at `6057b0d3cedf78db54d9bfe6e46c1031106f5e6b`, whose gate is
`134869605743`, whose three staging jobs are `134890280555` / `134890280564` /
`134890280857`, whose development legs are `134889896799` / `134889896983` /
`134889897024`, whose staging `db push` is `134889897933`, and whose skipped
`smoke Staging`, `migrate production database`, `deploy Production` and
`smoke Production` are `134904132748` / `134904134661` / `134904136046` /
`134904138560`.

## Resolution — 2026-11-18 21:54Z: the fault is time-windowed, and staging no longer depends on it

One more episode and one differential probe close this out on our side. The CI-arm
reproduction (run `44359708940`, 27-for-27, with the size, `--verbose` and
retry-budget theories dying with it) is recorded above, in *The CI arm reproduced
cleanly on a fresh commit*; this section adds the fresh-token episode and the probe
that produced the transport change. Everything in this section was read back out of
the retained job logs, not from a shell transcript, so every number below can be
re-checked with
`gh api repos/paymax2022/spotlight-latest1/actions/jobs/<id>/logs`.

**Episode 13 — run `44401391758`** (`workflow_dispatch` of `release.yml`, tip
`560e4287d`, 21:25:53Z → 21:47:11Z, `failure`). `RAILWAY_TOKEN_STAGING` had been
**replaced minutes earlier, at 21:13:48Z**, to test the one variable every episode
so far left uncontrolled. The answer is no: each staging leg still lost its full
budget — 9 of 9 on `backend` (job `135145845620`), 9 of 9 on `frontend-admin`
(`135145845593`) and 9 of 9 on `frontend-web` (`135145845664`), 27 refusals between
21:27:25Z and 21:47:07Z, the first one **0.84 s** after its step group opened
(21:27:25.734Z → 21:27:26.576Z) — while the same run's three development uploads
were accepted (`135145317315` / `135145317334` / `135145317466`). A brand-new
credential behaves identically to the old one, so **the token is out as a variable.**

**The probe — run `44406178859`** (`.github/workflows/f2-probe.yml`, branch
`ci/f2-trigger-deploy-probe` at `729a3c1a3`, dispatch input
`sha=560e4287dd25db5d21a999de4172ca5b6156607f`, single job `135161899727`,
21:54:01Z → 22:03:43Z, `success`). One job, **one credential file held constant**,
three arms, run seven minutes after episode 13 closed:

| arm | what it asked | what came back |
|---|---|---|
| B — upload, no ladder | `railway up backend --path-as-root --no-gitignore --service backend --environment staging --detach --verbose --message f2-probe-armB` | **accepted**: `Indexing...`, `bytes: 7513454`, `Uploading...`, row `2d26552d-c5a2-43a4-9746-6bcae9142473`, `arm_B_upload_exit=0` at 21:54:16Z |
| C — trigger | `railway api 'mutation($s,$e,$sha){ serviceInstanceDeploy(serviceId:$s, environmentId:$e, commitSha:$sha) }'` with the *same* service id and the *same* staging environment id | `{ "data": { "serviceInstanceDeploy": true } }` at 21:54:17Z |
| C — outcome | `deployment list --service backend --environment staging --json`, then the host's own build endpoint | newest row `9f0d3f7c`: `status=SUCCESS`, `meta.commitHash=560e4287dd…`, `meta.branch=main`, `meta.cliMessage=null`, `meta.reason=deploy`; arm B's row `2d26552d` had become `REMOVED`; `https://backend-staging-new.up.railway.app/api/v1/public/build` → `{"commit":"560e4287dd25db5d21a999de4172ca5b6156607f","source":"env","started_at":"2026-11-18T21:54:39Z","uptime_seconds":540}` |

Read the probe honestly, in the order it actually discriminates:

1. **F2 is a window, not a ban on the staging target.** The identical token, runner,
   CLI build, service, environment and command shape that refused 27 consecutive
   times from 21:27:25Z to 21:47:07Z accepted a single-shot upload at 21:54:16Z. Any
   sentence in this file that can be read as "staging uploads never work from CI" is
   wrong; "intermittently" in *The ask* is the operative word, and the observed
   windows run to at least nineteen minutes.
2. **`serviceInstanceDeploy` works from a GitHub runner with the project token.**
   Until this run the mutation had only ever been exercised with a user session. It
   returned `true`, Railway built the connected commit 13 s later, and the instance
   was serving it. That is the transport question this repo needed answered, and it
   is answered yes.
3. **The served-commit read alone does not prove which arm did it** — arm B and arm C
   both targeted `560e4287d`. The discriminating evidence is the row census: the
   active row is the one whose `meta` carries `commitHash` and `branch` with
   `cliMessage: null` — the git-source signature, not an upload row — and arm B's
   upload row is the one that got superseded into `REMOVED`.

**What we changed.** `release.yml`'s three staging legs no longer upload. They call
`scripts/ci/railway-trigger-deploy.sh`, which snapshots the deployment ids *before*
mutating, pins `commitSha` to the sha the gate approved (never `latestCommit` — a
merge train would otherwise deploy a commit CI did not test), waits for a **new** row
whose `meta.commitHash` starts with that sha, and then compares the sha the backend
actually serves. `backend/internal/platform/buildinfo/buildinfo.go` reads
`BUILD_COMMIT` / `RAILWAY_GIT_COMMIT_SHA` / `SOURCE_COMMIT`, so a git build reports its
own commit with `source:"env"` and needs no stamping. Development and production keep
`railway up`: they have never refused, and their `rootDirectory` is `None`, so a
repo-root git build there would run the root `Dockerfile` — which is the Go backend —
into the two frontend services. See `docs/devops/deployment-matrix.md`.

**Two things the CLI's own JSON taught us**, worth stating because both failed
silently on the first draft and either one looks exactly like a deploy that never
happened:

- `railway deployment list --json` returns **only** `createdAt`, `id`, `meta` and
  `status` (measured 22:06:55Z against staging's backend, 5 rows). There is no
  `gmtCreate` and no `snapshotId` in the CLI envelope, although the GraphQL layer
  exposes both — so a poll that filters rows by `gmtCreate` matches nothing forever.
  The probe's own poll had this bug: it printed no row for the whole nine minutes
  while the row it was hunting reached `SUCCESS` in about ninety seconds.
- A git-connected row carries `meta.cliMessage: null` and puts the commit in
  `meta.commitHash`. The selector written for the upload lane
  (`select(.meta.cliMessage == $msg)`) therefore times out on a trigger row even when
  the trigger succeeded. Both selectors are now pinned by
  `scripts/ci/test-railway-trigger-deploy.sh` against a stub that returns the observed
  field set, and the test has been mutation-proven in three places.

**What is still open for Railway.** *The ask* is unchanged and the probe sharpens it:
`--verbose` does not surface the status, and the refusal now has a documented
on/off timescale — 27-for-27 inside 21:27:25Z–21:47:07Z, accepted at 21:54:16Z,
against `environmentId = 6b5f27a3-a290-4574-a977-363eb21d43ad`. The `ServiceSource`
hypothesis in *The one variable that fits* is **dead**: episode 12 disconnected
`frontend-admin`'s staging git source (job `134961866826`, `source.repo` `""` re-read
before and after) and it refused indistinguishably from the two instances that kept
theirs, in the same run, minutes apart — so no probe straddling a refusal window is
needed for that variable. What remains of *The ask* is narrower and entirely
server-side: the HTTP status and body that staging's upload-initiate returns to a
project-token runner during a refusal window — the CLI prints a decode error with no
URL, no bytes and no status, so only your edge logs can say what status was actually
sent. The mutation path is not offered as a fix to you — it is our workaround, and
this file's title still describes a fault on your side that we can no longer
characterise from ours.

---

## Episode 14 — 2026-11-19 08:31Z: the development arm became a second fault, and the two signatures stayed cleanly apart

Two release runs of `main` ran today, both real attempts (gate verdict
`proceed`, staging `supabase db push` success in both), and both ended
`completed/failure` with **all six deploy legs red**:

| run | started | tip | release gate | dev legs | staging migrate | staging legs |
|---|---|---|---|---|---|---|
| `44482224276` | 07:46:41Z | `138d7a906` | `135417090118` success | `135437246412` / `135437246386` / `135437246677` **all failure** | `135437246903` success | `135437519699` / `135437519804` / `135437519816` **all failure** |
| `44488725106` | 08:34:19Z | `8c8db6bee` | `135449002409` success | `135459329473` / `135459329245` / `135459329446` **all failure** | `135459329612` success | `135459608343` / `135459608026` / `135459608032` **all failure** |

**The development legs fail differently from the staging legs, in the same
run, twelve minutes apart.** Verbatim from the retained job logs
(`gh api repos/paymax2022/spotlight-latest1/actions/jobs/<id>/logs`):

Development, `deploy Development (backend)`, job `135437246412`, first two and
last of nine attempts:

```
2026-11-19T08:31:42.7145184Z Indexing...
2026-11-19T08:31:42.9537368Z Uploading...
2026-11-19T08:31:43.2437091Z Your trial has expired. Please select a plan to continue using Railway.
2026-11-19T08:32:58.4359994Z Indexing...
2026-11-19T08:32:58.6658628Z Uploading...
2026-11-19T08:32:58.9930151Z Your trial has expired. Please select a plan to continue using Railway.
2026-11-19T08:50:17.3962031Z Indexing...
2026-11-19T08:50:17.6275792Z Uploading...
2026-11-19T08:50:18.0704361Z Your trial has expired. Please select a plan to continue using Railway.
```

Measured over all **54** dev attempts (six legs × nine), the refusal lands
**0.120-0.940 s** after `Uploading...` opens — per leg: run 1's `backend`
`135437246412` **0.276-0.443 s**, `frontend-admin` `135437246386`
**0.272-0.303 s**, `frontend-web` `135437246677` **0.322-0.405 s**; run 2's
`backend` `135459329473` **0.120-0.177 s**, `frontend-web` `135459329245`
**0.186-0.201 s**, `frontend-admin` `135459329446` **0.184-0.940 s**. So the CLI
does reach the transfer step — which for this report has always been the
dividing line — and the message is Railway's own plan/billing sentence, printed
clean. Contrast the staging arm of the same runs: no `Indexing...` line, no
`Uploading...` line, and an unparseable body instead of a sentence — the two
arms never even reach the same step.

Staging, `deploy Staging (backend)`, job `135459608343` (run `44488725106`),
first three of its nine attempts, with the command repeated on each retry
warning elided as `…`:

```
2026-11-19T09:16:54.6825441Z Attempting to download 20...
2026-11-19T09:17:00.5324118Z Failed to fetch: error decoding response body
2026-11-19T09:17:00.5327689Z     1: expected value at line 1 column 1
2026-11-19T09:17:00.5383593Z ##[warning]with-retry: attempt 1/9 failed (exit 1); retrying in 84s — railway up backend --path-as-root … --environment staging …
2026-11-19T09:18:24.8818557Z Failed to fetch: error decoding response body
2026-11-19T09:21:00.2026783Z Failed to fetch: error decoding response body
```

`grep -c 'trial has expired'` over that whole staging job returns **0**. Staging
produces zero `Indexing...` lines and zero `Uploading...` lines, exactly as in
every episode since 2026-11-16, so **staging never gets far enough to be told
about the plan** — we cannot say from this evidence whether staging is also
plan-gated, and we do not claim it is.

**Per-line census of all twelve legs today** (counts of literal log lines per job,
so the two arms can be compared without reading any log at all):

| leg | job | `Indexing...` | `Uploading...` | trial lines | decode lines | note |
|---|---|---|---|---|---|---|
| dev `backend` (run 1) | `135437246412` | 9 | 9 | 9 | 0 | |
| dev `frontend-admin` (run 1) | `135437246386` | 9 | 9 | 9 | 0 | |
| dev `frontend-web` (run 1) | `135437246677` | 9 | 9 | 9 | 0 | |
| staging `backend` (run 1) | `135437519699` | 0 | 0 | 0 | 0 | **never reached the CLI** — `actions/checkout` died with `RPC failed; curl 56 GnuTLS recv error (-24)`, `fatal: early EOF`, `fetch-pack: invalid index-pack output`, git exit 128 |
| staging `frontend-web` (run 1) | `135437519804` | 0 | 0 | 0 | 18 | |
| staging `frontend-admin` (run 1) | `135437519816` | 0 | 0 | 0 | 18 | |
| dev `backend` (run 2) | `135459329473` | 9 | 9 | 9 | 0 | |
| dev `frontend-web` (run 2) | `135459329245` | 9 | 9 | 9 | 0 | |
| dev `frontend-admin` (run 2) | `135459329446` | 9 | 9 | 9 | 0 | |
| staging `backend` (run 2) | `135459608343` | 0 | 0 | 0 | 18 | |
| staging `frontend-web` (run 2) | `135459608026` | 0 | 0 | 0 | 18 | |
| staging `frontend-admin` (run 2) | `135459608032` | 0 | 0 | 0 | 18 | |

So today's totals are **54 plan-gated development refusals** (6 legs × 9) and
**90 pre-row staging refusals** (5 legs × 9, 2 log lines each), with one staging
leg excluded because it failed in checkout on the GitHub side — that leg is not
counted as F2 evidence anywhere in this pack, and 18 decode lines per leg is the
"2 lines × 9 attempts" shape, not eighteen attempts.

**Two signatures, not one fault.** A plan gate that refuses *after* the upload
is initiated, on the development token, and a non-JSON response *before* any
row is created, on the staging token, in the same pipeline, one hour apart.
The second one is what this pack is about. The first one is ours.

**Read-only account state, queried 2026-11-19 ~09:50Z** with `railway api`
against the project and workspace (no mutations, no deployment created):

```
project(id: e7dca861-3667-4d9a-8090-6d2f4d179ec2) {
  subscriptionType  -> "trial"
  expiredAt         -> null
  isTempProject     -> false
  workspaceId       -> fdc5d434-58a6-44be-8f67-32d39fc33dc7
}
workspace(workspaceId: fdc5d434-…) { name -> "My Projects", plan -> "HOBBY" }
```

and `serviceInstance(serviceId, environmentId) { isUpdatable latestDeployment {
createdAt status snapshotId } }` for all nine instances:

| environment | backend | frontend-web | frontend-admin |
|---|---|---|---|
| development | `2026-11-18T21:26:41Z` SUCCESS snap=Y | `21:26:38Z` SUCCESS snap=Y | `21:26:41Z` SUCCESS snap=Y |
| staging | `2026-11-18T21:54:16Z` SUCCESS snap=Y | `18:33:39Z` SUCCESS snap=Y | `18:34:07Z` SUCCESS snap=Y |
| production | `2026-11-18T16:37:12Z` SUCCESS snap=Y | `14:35:15Z` FAILED snap=Y | `14:47:15Z` SUCCESS snap=Y |

`isUpdatable` is `false` on all nine. **The census is the part that matters:**
the newest deployment row anywhere in this project is 2026-11-18T21:54:16Z —
arm B of the probe in *Resolution*. Today's six red legs created **no rows**,
and nothing between 21:54Z yesterday and now created a row either. So the
honest summary of 2026-11-19 is *zero deploys to zero environments*, and the
development-side reason for that is a billing state, not F2.

**Three of today's Release runs read green and deployed nothing** — worth
stating in a vendor ticket because the row alone misleads: `44478442712`
(07:17:15Z, `757f0a229`), `44480631166` (07:34:14Z, `62a47a710`) and
`44481476457` (07:40:51Z, `83c7cac73`) are `completed/success` with
`release gate` success and **every** `deploy`, `migrate` and `smoke` job
`completed/skipped` — the merge-train `superseded`/`noop_docs_only` verdict
from `scripts/ci/release-gates.py`. Only the two runs in the table above
actually attempted uploads today.

**What this invalidates, and what it does not.** Every episode in this pack
rests part of its force on "the development legs in the same job succeeded".
That statement is true for every run it is made about (2026-11-16 through
episode 13 at 21:47Z on 2026-11-18, and the 21:54:16Z arm-B accept) and is no
longer true going forward: from 08:31:42Z today the same development path
refuses, for a different reason. Two consequences:

1. The *same-basis* pairing — one runner, one minute, dev accepted, staging
   refused — cannot be re-produced from CI while the plan gate is up, because
   the dev arm no longer returns. Until we clear the billing state, the tight
   intervals quoted in *The differential* and in episodes 7-13 are historical,
   and the reproducible live datum is staging's own 27-for-27 pre-row refusal,
   which is unchanged and still reproducible on demand.
2. We cannot date the billing change more finely than this: the last accepted
   development upload was 2026-11-18T21:26:41Z and the first plan-gated
   refusal was 2026-11-19T08:31:43.243Z, and CI exercised neither path in
   between, so the account state may have changed at any point in that
   window. `Project.expiredAt` is `null` while `subscriptionType` is still
   `"trial"`, which is why we do not present the account fields as proof of a
   timestamp — the proof of the gate is the CLI's own message in the logs.

**One asymmetry we would like your view on.** The plan-gate refusal reaches the
CLI as a legible, actionable sentence, while F2 reaches it as a body the client
cannot parse (`expected value at line 1 column 1`, no URL, no status). Both
come from the same CLI build against the same project within the same hour.
Whatever the staging upload-initiate returns during a refusal window, it is
not the same error path — which is further evidence that the staging refusal
is not a policy response with a nice message and a different transport, but a
malformed one.

**What we did not do, and what we could not find out.** No plan was selected and
no payment was touched; that is an owner action on our side. We did **not**
establish whether the `serviceInstanceDeploy(commitSha:)` workaround of
*Resolution* still works after 08:31Z today: a successful refresh is a write that
would have destroyed today's datum, so the only probe we ran used deliberately
non-existent ids —
`serviceInstanceDeploy(serviceId:"00000000-0000-0000-0000-000000000000",
environmentId:"00000000-…", commitSha:"0…0")` — and it returned
`{"code":"INTERNAL_SERVER_ERROR","message":"Not Authorized",
"path":["serviceInstanceDeploy"]}`. That answer is about id authorization, not
about billing: the resolver rejects a phantom service before any plan check, so
**this probe proves nothing either way** and the mutation path's behaviour behind
the gate stays open. Nothing in this file claims it still works.
`railway whoami` reads logged in; no token was printed, moved, or opened.

## Episode 15 — 2026-11-19 15:19-15:49Z: the plan gate came off, the same-basis pairing came back, and it said the same thing

Episode 14 had to concede that "*the same-basis* pairing — one runner, one minute, dev
accepted, staging refused — cannot be re-produced from CI while the plan gate is up". The
gate is no longer up: the owner added a plan (no agent touched billing;
`Project.subscriptionType` reads `"hobby"` as of 15:45Z). The pairing has now been
re-produced on one commit, and nothing about F2 moved.

**The run.** `44547867538`, head `773fe0285`, gate `### Release gate: **proceed**` at
15:19:02.5Z, `migrate staging database` success.

| leg | started | ended | outcome | `Indexing...` | `Uploading...` | `bytes:` | refused | plan line |
|---|---|---|---|---|---|---|---|---|
| dev frontend-admin | 15:19:16 | 15:20:07 | success | 1 | 1 | `1930791` | 0 | 0 |
| dev frontend-web | 15:19:16 | 15:21:40 | success | 1 | 1 | `103327180` | 0 | 0 |
| dev backend | 15:19:16 | 15:22:45 | success | 1 | 1 | `7516645` | 0 | 0 |
| staging frontend-web | 15:19:57 | 15:38:15 | failure | **0** | **0** | **0** | 9 | 0 |
| staging frontend-admin | 15:19:57 | 15:39:13 | failure | **0** | **0** | **0** | 9 | 0 |
| staging backend | 15:19:57 | 15:39:47 | failure | **0** | **0** | **0** | 9 | 0 |

Mind the arithmetic, because our own census invites a wrong reading of it: each attempt
emits **two** lines containing `error decoding response body` — `Failed to fetch: error
decoding response body` and `    0: error decoding response body`, alongside a third line
`    1: expected value at line 1 column 1` that does *not* match that phrase — so the
"18 decode lines per leg" of episode 14's census is **9 attempts**, the same number of
tries the dev legs show for the plan sentence during the 08:31-14:45 window. Nine per leg
on both sides of the billing change. This is why the tables below count *refusals*, not
matched lines.

**What this run adds that episodes 1-14 could not.** Three dev legs and three staging legs
of one commit ran inside the same two minutes. All three staging refusals land in a 2.03 s
burst — 15:20:10.433, 15:20:12.360, 15:20:12.466 — and in every staging log
**`Indexing...` never prints once**, while the dev legs print `Indexing...` →
`Uploading...` → a byte count and finish. The backend archive reaches `bytes: 7516645` on
dev and never reaches a byte count on staging. So the failing request is not the archive
transfer: it is the call that *obtains the upload destination*, which precedes `Indexing...`.

The same flag, same conclusion. `--verbose` **was on the staging command** (checked in the
invocation, not assumed) and printed no URL, no `bytes:`, no status — because it emits only
once the CLI holds a destination and an archive. Whatever status code is behind this, our
logs cannot surface it by any flag we control; it exists only in your edge/origin log.

**Size is confirmed irrelevant, not newly argued.** *The CI arm reproduced cleanly* section
already retired the episode-11 boundary from inside CI: the ~7.5 MB backend archive was
refused 9/9 in the same minutes as the 133 MB frontend archives, so small and large behave
identically on that arm, and the `7,511,269 B` / `133,527,512 B` split was our laptop's
11.217 Mbps uplink against Cloudflare's ~100 s window. Today adds the other half of the
comparison, which that section could not make: the *dev* frontend-web leg of run
`44547867538` shipped `103,327,180 B` and completed inside the minute the *staging*
frontend-web leg of the same commit refused. And the staging side still has no CLI-reported
size — that section established that `--verbose` prints no URL, `bytes:` or status on the CI
arm, and all three legs here repeat exactly that: the flag is on the invocation, and the
output jumps from `stamped backend/BUILD_COMMIT` (15:20:11.7597533Z) to `Failed to fetch`
(15:20:12.4661144Z) — **0.71 s**, nothing in between.

**The narrowed ask.** For environment `6b5f27a3-a290-4574-a977-363eb21d43ad`, services
`70de07d8-c058-4221-b645-61c4f1ac7aa5` (backend), `dda6372c-0bb7-4014-a2b1-aa646c11a281`
(frontend-web), `c4f1086e-0a2d-4367-b503-209c14a2ce6f` (frontend-admin): the status and
body of the upload-initiate request at **2026-11-19 15:20:10-15:20:13Z**, retried nine
times per service until 15:39:47Z. **Zero deployment rows came of it.** At 15:45Z the
staging instances' latest rows were still `560e4287d` (backend, 2026-11-18T21:54:16Z) and
`5ec5870ce` (both frontends, 2026-11-18T18:33-18:34Z) — yesterday's manual refresh, not
today's CI.

**The asymmetry Episode 14 asked about is now measured, not inferred.** During the plan
gate, the dev legs printed `Your trial has expired. Please select a plan…` nine times each
and the staging legs printed it **zero** times while printing nine decode refusals each. A
staging upload therefore never reaches whatever check emits the plan message: the malformed
response preempts the policy response. That is the strongest evidence in this file that F2
is not "the same refusal on a prettier transport".

**Episode 14's open question, answered for the post-plan state.** We deliberately did not
exercise the pull-based workaround while the gate stood, because a successful refresh would
have destroyed the datum. With billing restored we ran it, and it behaves as it did on
2026-11-18: three `serviceInstanceDeploy(serviceId, environmentId, commitSha:)` calls —
flat args; `input:` is rejected as `Unknown argument` — each returned `true`. Both frontends
were already `SUCCESS` at the first read ~80 s after the calls (rows created 15:46:22 and
15:46:52, `commitHash 773fe0285`); the backend was still `DEPLOYING` at that read and
`SUCCESS` at the next one ~70 s later (row `d07620c7…`, created 15:45:59).
`backend-staging-new` `/api/v1/public/build` then
served `{"commit":"773fe0285…","started_at":"2026-11-19T15:48:54Z"}`. Still untested
*behind* a plan gate, and we will not test it there.

**What it costs us.** 18.3-19.8 min of staging lane per release, production legs `skipped`
because `smoke Staging` gates them, and a staging environment that stays one CI cycle
behind `main` until a human pulls the commit.

**What we changed on our side.** PR #1091 (landed as `c88138353`) teaches `with-retry.sh`
an opt-in `RETRY_NON_RETRYABLE` so an account-state refusal stops at one try instead of
nine. F2's decode error is deliberately **not** in that pattern, and this table is the
reason: a window that closes on its own must be ridden out, so staging keeps its full
900 s ladder on purpose. The guard cannot fire on staging legs anyway — they are never
told why they failed.

## Episode 16 — 2026-11-19 23:09-23:30Z: the pairing re-produced on a commit that changes no application code, and the window reopened

Episode 15 proved the same-basis pairing on `773fe0285`, a commit whose payload was a CI
probe removal. Run `44629671567` proves it again on `d446dfd9e`, whose entire diff is
`docker-compose.yml` (+11 / −3, one file) — local orchestration that Railway never builds.
There is no application delta available to explain a difference in outcome, and the
outcome still differs.

**The run.** Head `d446dfd9e`. `integration-verify` (`44629671413`) went green and the gate
rendered `### Release gate: **proceed**` at 23:09:32.392Z. The run concluded `failure`;
the only failures are the three staging legs, whose last job ended at 23:30:14Z.

| leg | job | started | ended | outcome | `Indexing...` | `Uploading...` | `bytes:` | decode refusals | retry notices | plan sentence |
|---|---|---|---|---|---|---|---|---|---|---|
| dev frontend-admin | `135951837272` | 23:09:42 | 23:10:30 | success | 1 | 1 | `1930743` | 0 | 0 | 0 |
| dev frontend-web | `135951837723` | 23:09:43 | 23:11:17 | success | 1 | 1 | `103321303` | 0 | 0 | 0 |
| dev backend | `135951837290` | 23:09:44 | 23:13:12 | success | 1 | 1 | `7516251` | 0 | 0 | 0 |
| staging backend | `135952256616` | 23:10:50 | 23:29:13 | failure | **0** | **0** | **0** | 9 | 8 | 0 |
| staging frontend-web | `135952256565` | 23:11:08 | 23:29:38 | failure | **0** | **0** | **0** | 9 | 8 | 0 |
| staging frontend-admin | `135952256542` | 23:10:54 | 23:30:13 | failure | **0** | **0** | **0** | 9 | 8 | 0 |

Nine refusals against eight retry notices per staging leg: the notice prints only before a
retry, so 9 is the ladder's full budget — the same count episode 15 settled, and the same
27 staging requests in the run.

**Sub-second refusal, re-measured on episode 15's own rule.** The staging backend stamps
`backend/BUILD_COMMIT` at 23:11:02.9384113Z and its first refusal lands at
23:11:03.6274782Z — **0.689 s**, against 0.71 s in episode 15 and inside the 0.120-0.940 s
band. What is *not* repeated: episode 15's three first refusals fell in a 2.03 s burst,
while here they are 23:11:03.627Z, 23:11:08.421Z and 23:11:22.142Z — an 18.5 s spread,
because the legs started minutes apart. The invariant is the sub-second refusal after a leg
starts, not a burst between legs, and this paragraph exists so nobody reads "burst" into
this window.

**Same archives as episode 15, to the byte class.** `1930743` vs `1930791`, `7516251` vs
`7516645`, `103321303` vs `103327180`. Size stays irrelevant on the CI arm.

**Zero staging rows, three dev rows — read live, all six instances.** Census taken across
23:56Z on 2026-11-19 and 00:00Z on 2026-11-20 with
`serviceInstance(serviceId, environmentId) { isUpdatable latestDeployment { createdAt status meta } }`:
dev's three instances report rows created 23:09:56 (frontend-admin), 23:10:02
(frontend-web) and 23:10:04 (backend), all `SUCCESS`; staging's three still report
`773fe0285` created 15:45:59.288Z (backend), 15:46:22.677Z (frontend-web) and
15:46:52.238Z (frontend-admin) — episode 15's manual refresh, eight hours old, not this
CI run. `isUpdatable` is `false` on all six.

**Billing is no longer even a candidate.** `Project.subscriptionType` reads `hobby` live,
and each staging instance's own deployment meta carries `"plan": "hobby"`, while the
staging legs printed the trial sentence zero times. Episode 14's second fault is closed;
what remains is F2, and F2 behaves as a window: refused 23:10-23:30Z here, accepted at
15:45Z the same afternoon through the pull path.

**Requests to pull from your edge logs, to the millisecond.** Environment
`6b5f27a3-a290-4574-a977-363eb21d43ad`, ref `d446dfd9e`, the request that obtains the
upload destination:

| service | id | first refusal | last refusal |
|---|---|---|---|
| backend | `70de07d8-c058-4221-b645-61c4f1ac7aa5` | 2026-11-19T23:11:03.627Z | 2026-11-19T23:29:12.074Z |
| frontend-web | `dda6372c-0bb7-4014-a2b1-aa646c11a281` | 2026-11-19T23:11:22.142Z | 2026-11-19T23:29:36.185Z |
| frontend-admin | `c4f1086e-0a2d-4367-b503-209c14a2ce6f` | 2026-11-19T23:11:08.421Z | 2026-11-19T23:30:11.890Z |

**The cost chain is identical to episode 15's, and one step of it is easy to miss.**
`migrate staging database / supabase db push (staging)` **succeeded** at 23:10:28 — so
staging's schema is current with `main` while its code is not, which is the worst of the
two states for anyone testing there. `smoke Staging` then came back `skipped` at 23:30:14Z,
and that skip is what left `migrate production database`, `smoke Production` and
`deploy Production` skipped in the same second. `smoke Development` passed on all three
services at 23:13:15-23:13:37.


## Episode 17 — 2026-11-20 17:13-20:39Z: one commit refused twice in one run, 54 staging requests, and what a deployment row actually marks

Episode 12 re-ran a release with `--failed` to test `ServiceSource`. This lap applies the
same technique to the clock: run `44774228871` refused 27 of 27 staging calls in its first
attempt and, after `gh run rerun 44774228871 --failed` re-executed exactly those three
legs three hours later, another 27 of 27 — **54 refused requests from one commit**, the
same total episode 5 reached with two separate dispatches, but here with nothing rebuilt,
nothing re-decided, no credential changed and no argument changed between the two waves.
Its same-basis pairing is also timed from Railway's own deployment rows instead of the leg
logs.

**The run.** Head `9cedaad870791374d02f891c750f4956a1f3bf09` — the PR #1107 squash, 52
files, `frontend-admin/**` plus `docs/ops/**` only, **no `backend/` file in it**. The
checkout in each leg prints `HEAD is now at 9cedaad` and
`/usr/bin/git log -1 --format=%H` returns that sha. `release gate (CI green for this
commit)` (`136419609995`) ended `success` at 17:12:52Z with
`### Release gate: **proceed**`. Both attempts conclude `failure`, and in both the only
failures are the three staging upload legs.

**Attempt 1 — 27 refused, 27.5-30.0 s after the same service's development row.**

| leg | job | started | ended | outcome | `Indexing...` | `Uploading...` | `bytes:` | decode refusals | retry notices | plan sentence |
|---|---|---|---|---|---|---|---|---|---|---|
| dev frontend-admin | `136443674247` | 17:12:55 | 17:14:47 | success | 1 | 1 | `1979720` | 0 | 0 | 0 |
| dev frontend-web | `136443674367` | 17:12:56 | 17:16:00 | success | 1 | 1 | `103327021` | 0 | 0 | 0 |
| dev backend | `136443674034` | 17:12:55 | 17:16:20 | success | 1 | 1 | `7523897` | 0 | 0 | 0 |
| staging backend | `136443975834` | 17:13:27 | 17:31:40 | failure | **0** | **0** | **0** | 9 | 8 | 0 |
| staging frontend-web | `136443975819` | 17:13:27 | 17:31:44 | failure | **0** | **0** | **0** | 9 | 8 | 0 |
| staging frontend-admin | `136443975848` | 17:13:27 | 17:32:25 | failure | **0** | **0** | **0** | 9 | 8 | 0 |

`serviceInstance(...){ latestDeployment{ createdAt } }` gives the development rows as
17:13:09.146Z (backend), 17:13:10.560Z (frontend-admin) and 17:13:11.662Z (frontend-web).
The same service's first staging refusal follows at 17:13:37.826Z, 17:13:38.042Z and
17:13:41.643Z — **28.68 s, 27.48 s and 29.98 s**, all three inside episode 9's
25.8-33.3 s band and below episode 7's minimum pair (29.3 s). Episode 9's 25.8 s stays the
tightest figure in this pack; what differs here is the instrument — these three come from
`latestDeployment.createdAt` read off the API, while episodes 7 and 9 timed from the
deployment-ID line the CLI prints — so the numbers are comparable but not interchangeable.

**Why the two arms overlap, and what a row actually marks.** `deploy-staging` declares
`needs: [gates, migrate-staging]` — **not** `deploy-development` — so the development and
staging lanes of one release run concurrently by design. Their legs started 17:13:27Z while
two of the three development jobs were still running (`frontend-admin` ended 17:14:47Z,
`frontend-web` 17:16:00Z, `backend` 17:16:20Z) and all three `smoke Development` legs
still lay ahead at 17:16:35-17:16:39Z, even though every development archive had already
been accepted by then (`Uploading...` printed 17:13:10.918Z, 17:13:11.806Z and
17:13:21.539Z). Episodes 15 and 16 interleave for the same reason; this paragraph exists
so nobody reads a deliberate A/B into it.

**The instrument, measured.** On those three accepted legs the row's
`latestDeployment.createdAt` (17:13:09.146Z, 17:13:10.560Z, 17:13:11.662Z) lands
**1.25-9.88 s before the CLI prints `Indexing...`** — the deployment row is created at the
initiation, not when the bytes arrive. So "no deployment row" and "no `Indexing...` line"
are the same event read from the two ends of the call, and staging's 54 refusals are absent
from your logs in both senses at once. That is also why the pairing above is quoted to the
initiation: it compares initiation with initiation.

**Sub-second on both attempts, six legs, two runner images.** Measured from the leg's own
`##[group]Run bash scripts/ci/railway-deploy.sh` line to its first refusal:

| leg attempt | service | step group starts | first refusal | latency |
|---|---|---|---|---|
| 1 | backend | 17:13:37.1247892Z | 17:13:37.8262446Z | **0.701 s** |
| 1 | frontend-admin | 17:13:37.4961192Z | 17:13:38.0416578Z | **0.545 s** |
| 1 | frontend-web | 17:13:41.1358438Z | 17:13:41.6425303Z | **0.507 s** |
| 2 | frontend-web | 20:19:04.7794177Z | 20:19:05.5521565Z | **0.773 s** |
| 2 | frontend-admin | 20:19:05.4176398Z | 20:19:06.0916359Z | **0.674 s** |
| 2 | backend | 20:19:14.5868172Z | 20:19:15.0847968Z | **0.498 s** |

All six are inside the 0.120-0.940 s band episode 15 set as the discriminator, and all
six are far under the ~5 s a 7.5 MB archive takes to move. Attempt 1 placed the three
staging legs on runner image `20261111.635`; attempt 2 placed backend and frontend-admin
there and frontend-web on `20261103.629` — six refused legs over two images with one
signature, so the refusal is not an image artifact.

**Attempt 2 — `gh run rerun 44774228871 --failed`, launched 20:18:52Z.** GitHub
re-executed *only* the three failed legs (new job ids) and re-evaluated the downstream as
`skipped` at 20:39:16-17Z; every job that had succeeded kept its attempt-1 row and its
17:1x timing, including `migrate staging database / supabase db push (staging)`
(`136443674430`, success, 17:12:55-17:13:23Z). That is why attempt 2 has **no fresh
development upload in its window** — its positive control is attempt 1's, three hours
earlier in the same run on the same commit — and it is the honest limit of this lap.

| leg | job | started | ended | outcome | `Indexing...` | `Uploading...` | `bytes:` | decode refusals | retry notices | plan sentence |
|---|---|---|---|---|---|---|---|---|---|---|
| staging frontend-web | `136544501180` | 20:18:52 | 20:37:45 | failure | **0** | **0** | **0** | 9 | 8 | 0 |
| staging frontend-admin | `136544501171` | 20:18:52 | 20:37:44 | failure | **0** | **0** | **0** | 9 | 8 | 0 |
| staging backend | `136544501170` | 20:18:53 | 20:39:16 | failure | **0** | **0** | **0** | 9 | 8 | 0 |

The `railway up` argument strings are **identical, character for character, between the
attempts** — `--no-gitignore --service {backend|frontend-web|frontend-admin} --environment
staging --project e7dca861-… --detach --verbose --message 9cedaad870791374d02f891c750f4956a1f3bf09`
(with `backend --path-as-root` leading the backend leg) — as is the CLI they came from
(`npm install --global @railway/cli@5.40.1` in both), the credential
(`RAILWAY_TOKEN: ${{ secrets.RAILWAY_TOKEN_STAGING }}` on the `Deploy …` step,
`release.yml`), and the ladder's own conclusion:
each leg ends `with-retry: '…' still failing after 9 attempts (last exit 1)`. The refusal
block is the one this report was written about, printed inside 280 µs:

```
2026-11-20T20:19:15.0847968Z Failed to fetch: error decoding response body
2026-11-20T20:19:15.0848506Z Caused by:
2026-11-20T20:19:15.0848841Z     0: error decoding response body
2026-11-20T20:19:15.0849292Z     1: expected value at line 1 column 1
```

**Fifty-four staging requests, zero rows — and the row count is the cleanest datum.**
Read live after the second attempt ended, `serviceInstance(serviceId, environmentId)`
across all six instances: development reports rows created 2026-11-20T17:13:09.146Z,
17:13:10.560Z and 17:13:11.662Z, all `SUCCESS`, all this commit; staging still reports
2026-11-19T15:45:59.288Z (backend), 15:46:22.677Z (frontend-web) and 15:46:52.238Z
(frontend-admin), all `SUCCESS` — **episode 15's manual `serviceInstanceDeploy` refresh,
still the newest thing that environment has**. Between that refresh and 20:39:13Z today
the staging upload path created no row from any of 54 CI requests, while the pull path had
created the rows it still shows.

**Size stays irrelevant, and this lap says so with a real delta.** The `frontend-admin`
archive is `1979720` bytes against episode 16's `1930743` and episode 15's `1930791` —
48,977 bytes heavier than episode 16's, on a release that changes 50 files under
`frontend-admin/`. Development accepted those bytes; the staging leg for the same service
died before it ever printed a size, which is the point — nothing about the archive enters
the failure. `backend` moved 7,646 bytes (from `7,516,251`) although no `backend/` file is
in the commit, consistent with `backend/BUILD_COMMIT`, which each leg stamps with the sha
before uploading. `frontend-web` is `103327021`, the same 103 MB class as always.

**Two things we changed on our side, so the record is complete.** Before the rerun we
temporarily added a required-reviewers gate to the GitHub `Production` environment,
because a green staging lane would have released `main` into production as a side effect
of a diagnostic. It never had to act: `migrate production database`,
`deploy Production (${{ matrix.service }})` and `smoke Production` came back `skipped` in
both attempts, and the environment is now restored to its prior policy (one
`branch_policy` rule, no reviewers, `can_admins_bypass: true`). The consequence is the
one this episode exists to explain: PR #1107's operator-visible fixes are live on
development and on `main`, and reach staging or production only through the pull path or
a manual upload — `docs/ops/admin-console-production-errors-2026-11-20.md` records that
as Command 5.

**Requests to pull from your edge logs, to the millisecond.** Environment
`6b5f27a3-a290-4574-a977-363eb21d43ad`, ref `9cedaad870791374d02f891c750f4956a1f3bf09`,
the request that obtains the upload destination, **both attempts**:

| service | id | attempt 1 first / last refusal | attempt 2 first / last refusal |
|---|---|---|---|
| backend | `70de07d8-c058-4221-b645-61c4f1ac7aa5` | 2026-11-20T17:13:37.826Z / 17:31:38.575Z | 2026-11-20T20:19:15.085Z / 20:39:13.398Z |
| frontend-web | `dda6372c-0bb7-4014-a2b1-aa646c11a281` | 2026-11-20T17:13:41.643Z / 17:31:42.926Z | 2026-11-20T20:19:05.552Z / 20:37:43.444Z |
| frontend-admin | `c4f1086e-0a2d-4367-b503-209c14a2ce6f` | 2026-11-20T17:13:38.042Z / 17:32:23.507Z | 2026-11-20T20:19:06.092Z / 20:37:42.770Z |

**How this updates the "time-windowed" reading.** Episodes 13 and 16 made the fault look
like a window that opens and shuts; the phrase is still true of *when* it refuses, but
this lap sharpens what distinguishes accepted from refused. From 17:13:37.826Z to
20:39:13.398Z — **3 h 25 m 36 s**, across two attempts and three services — the CI upload
path to this environment refused 54 of 54. The development lane of the same attempt was
accepted 27.5-30.0 s before the first refusal and its jobs and smokes ran on *inside* that
span (to 17:14:47, 17:16:00, 17:16:20 and 17:16:39Z), so the two outcomes are not even
separated in time. The rows still on `staging` right now were created by
`serviceInstanceDeploy` on 2026-11-19, while episode 9's laptop `railway up` to that very
staging backend was accepted at 15:18:18Z on 2026-11-18. The accepted staging calls in
this pack are the API/pull call and a laptop call; the refused ones are, without a single
exception in 54 tries, `railway up` from a GitHub runner holding
`RAILWAY_TOKEN_STAGING`. That is episode 12's last surviving suspect, and these 54 are the
largest sample of it the pipeline can produce without your logs.

**What it costs us.** 18.2-20.4 minutes of runner time per attempt (attempt 1's legs ran
18 m 13 s, 18 m 17 s and 18 m 58 s; attempt 2's 18 m 52 s, 18 m 53 s and 20 m 23 s), a
`failure` conclusion on a run whose code passed its own development smoke, staging's
schema current with `main` since 17:13:23Z while its three apps are still the
2026-11-19T15:46Z refresh, and a production console that cannot receive the fix this
commit contains without a human upload.

**The retry ladder, leg by leg, so the twenty minutes is auditable.** The waits are not
ours to invent — `scripts/ci/railway-deploy.sh` exports `RETRY_ATTEMPTS=9` and
`RETRY_BASE_DELAY_S=60`, and `scripts/ci/with-retry.sh` doubles the step, caps it at 120 s
and adds a uniform 0–½·delay jitter. That makes the sleep floor 60 + 7 × 120 = **900 s** and
the ceiling 90 + 7 × 180 = **1,350 s**, both numbers already written in that script's own
comments. Below are the eight `retrying in Ns` values each of the six staging legs actually
printed, and every sum lands inside that band:

| attempt | staging leg job | service | the eight sleeps, in order (s) | Σ sleep | leg wall clock | not sleep |
|---|---|---|---|---|---|---|
| 1 | `136443975834` | backend | 89, 156, 123, 128, 141, 145, 141, 153 | 1,076 s | 1,093 s (18 m 13 s) | 17 s |
| 1 | `136443975848` | frontend-admin | 64, 180, 137, 157, 164, 131, 133, 156 | 1,122 s | 1,138 s (18 m 58 s) | 16 s |
| 1 | `136443975819` | frontend-web | 67, 160, 129, 156, 123, 136, 176, 130 | 1,077 s | 1,097 s (18 m 17 s) | 20 s |
| 2 | `136544501170` | backend | 73, 180, 145, 173, 166, 132, 156, 171 | 1,196 s | 1,223 s (20 m 23 s) | 27 s |
| 2 | `136544501171` | frontend-admin | 64, 178, 153, 133, 161, 129, 171, 123 | 1,112 s | 1,132 s (18 m 52 s) | 20 s |
| 2 | `136544501180` | frontend-web | 86, 123, 156, 173, 137, 146, 152, 141 | 1,114 s | 1,133 s (18 m 53 s) | 19 s |

The shape is the designed one: the first wait in every leg is 64–89 s (the 60 s step plus
jitter) and the remaining seven are 123–180 s (the capped 120 s step plus jitter). The last
column is the one that matters for reading these logs — **16 to 27 seconds**, and it is the
whole of a leg that is not sleep, spread over the five steps GitHub lists for the job
(`Set up job`, `actions/checkout@v4`, `actions/setup-node@v7`, `Install Railway CLI`, and the
failing `Deploy <service>` step, which contains the archive build and all nine refused CLI
calls). Nine refusals inside ~20 s of the 1,076–1,196 s a leg spends is the arithmetic form
of the sub-second signature above, and it means the twenty minutes proves nothing about the
payload — it is a timer, not work.

Two consequences for anyone sampling these legs. A status check taken before ~20 minutes is
blind, because the ladder has not reached attempt 9 yet, so only the *first* refusal
timestamp is informative — which is why the pull list above is expressed to the
millisecond. And anyone re-counting attempts from a raw log should grep
`failed (exit 1); retrying in` (**exactly 8 lines in each of these six logs**), because the
notice prints only *before* a retry and the ninth attempt ends instead with
`still failing after 9 attempts (last exit 1)`; a bare `grep -c retry` returns 9 and
double-counts that terminal line.

## Episode 18 — 2026-11-22 13:53-14:56Z: staging left the upload fault behind, and the lane that does it needs an explicit sha

F2 reproduced on the way in. Train `45027694563` (head `df6676406`, the PR #1148 squash)
cleared its gate, deployed all three development services (`SUCCESS` rows at 14:10:58Z,
14:11:02Z and 14:11:04Z), kept `migrate staging database / supabase db push (staging)`
green, and then lost all three staging legs. Those logs were pulled before this paragraph
was written, and each carries the F2 signature and none of the other two:

| leg (job id) | `Failed to fetch: error decoding response body` | retry notices | `GnuTLS recv error` | `trial has expired` | `Indexing` |
|---|---|---|---|---|---|
| `deploy Staging (backend)` `137235706730` | 9 | 8 | 0 | 0 | 0 |
| `deploy Staging (frontend-web)` `137235706713` | 9 | 8 | 0 | 0 | 0 |
| `deploy Staging (frontend-admin)` `137235706716` | 9 | 8 | 0 | 0 | 0 |

`smoke Staging` → `migrate production database` → `deploy Production (…)` → `smoke
Production` were skipped, which is the usual blast radius. Nine attempts per leg, eight
notices, nothing indexed — the request that obtains the upload destination still refuses to
return a decodable body.

**Staging, however, no longer needs the upload path.** At 13:59:00Z, 13:59:05Z and
13:59:25Z the same three staging instances were deployed by GraphQL instead of by upload,
and each reached `SUCCESS` inside four minutes with a `snapshotId`, `meta.branch = "main"`
and `meta.reason = "deploy"` — the git-source signature, no archive anywhere in the request.
The point of this section is the argument that made that work, because the obvious one does
not:

| call, same account, same three instances, minutes apart | result |
|---|---|
| `serviceInstanceDeploy(serviceId, environmentId, latestCommit: true)` — 13:53:24Z / 13:53:39Z / 13:53:54Z | **refused 3/3** — `{"extensions":{"code":"INTERNAL_SERVER_ERROR"},"message":"Not Authorized","path":["serviceInstanceDeploy"]}`, traceIds `7638569940617653028`, `8666048400144838034`, `245729836332584137` |
| `serviceInstanceDeploy(serviceId, environmentId, commitSha: "b557573795e7e13540d1254901ad4bdcd42fe057")` — 13:59:00Z / 13:59:05Z / 13:59:25Z | **accepted 3/3** — `{"data":{"serviceInstanceDeploy":true}}`, rows `faa7ff43`/`032caf24`/`95ed7740` `SUCCESS` by 14:02:44Z |

The bearer is the same in both rows of that table, so the difference is the argument.
`railway whoami` printed `spec.ng@gmail.com`, and that account id (`bbb8bca4…`, matched
against the config's own `user.id`) is also the `creator.id` recorded on the staging rows —
this is not a token-class mix-up. Reads were healthy throughout: `project`, `environments`,
`serviceInstance` and `deployments` all returned data in the same minute the mutation was
refused.

This is a **change on Railway's side, not a myth about the past**. This file's own positive
control (2026-11-18 17:16-17:22Z, above) called `latestCommit: true` on these same staging
services and got `true` three times, with rows that built from `branch: "main"` and reached
`SUCCESS` inside two minutes. Whatever made that call work then makes it `Not Authorized`
now, for the same user, on the same three instances. One caveat stated plainly: the
`02:18:30Z` staging rows that promoted this environment to `f9309845c` earlier today carry
the same git-source signature, and a deployment row does not record which of the two
arguments produced it — so this section does not claim `latestCommit` was used then.

The nearest read that tracks the refusal is `serviceInstance { isUpdatable }`, which is
`false` on `backend` in both staging and production. It is a correlate, not a proven cause:
`isUpdatable` was already `false` on the instance that accepted `commitSha` five minutes
later, so the field cannot be the gate. It is reported because it is the only boolean the
API offers next to the refusal.

**Six staging dispatches reproduce F2 on a read, and that is new.** Six `workflow_dispatch`
runs of `.github/workflows/ops-railway-upload.yml` targeting staging — `45029642480`,
`45029655782`, `45029668211` (13:51Z) and `45030318903`, `45030322482`, `45030326422`
(13:59Z), all at head `df6676406` — die inside thirty seconds at their own step
`Confirm the token resolves the intended environment and service`, before any archive is
built. The step is one command:

```bash
railway status --json > /tmp/railway-status.json
```

and job `137230172408` (run `45029642480`) shows what that command printed back, 0.3 s after
it started (13:51:21.380Z):

```
Failed to fetch: error decoding response body
    0: error decoding response body
```

That is F2's string, verbatim, on an endpoint that has nothing to do with uploads. So two
things held at once, on the same runner, within an hour: `railway api` with the staging
project token **decodes fine** and answers the GraphQL read with `Not Authorized` at HTTP
200 (the probe's own cells, run `45027737590`), while `railway status --json` with that same
token **cannot decode the response at all**. **[Corrected by Episode 19: that is what these
six dispatches did on 2026-11-22, not what a project token always does — at 12:07Z on
2026-11-23 the same pinned CLI with the same staging token decoded the same read into
52,349 bytes, rc=0. So the refusal is time-windowed, and the narrowing below — "at least two
CLI requests, one of which is a plain status read" — holds as a set of requests that CAN
refuse, not as a property of the credential.]** The decode refusal therefore tracks a request
shape, not the upload-initiate call — which narrows the hypothesis in this file's "what is
F2" section from "the request that obtains the upload destination" to "at least two CLI
requests, one of which is a plain status read, and not the raw `railway api` path".

One confound was controlled here rather than assumed. That runner installs
`@railway/cli@5.40.1` (`ops-railway-upload.yml`, step *Install the pinned Railway CLI*), and
this laptop runs 5.71.0, so "the CLI is too old for the response" was a live alternative. It
is not the whole story: `npx @railway/cli@5.40.1 status --json` against this workspace with
the owner's user token exits 0 and writes 213,691 bytes of parseable JSON. The pinned version
decodes this project's status when a *user* credential asks for it. What has never been
measured is the same pinned binary running `railway status --json` on a runner holding the
development project token: if that decodes, the staging response differs by environment and
the variable is Railway's data; if it refuses too, the variable is the credential class, and
the support thread gets a two-line repro — `railway api` decodes a refusal, `railway status`
cannot decode anything.

**Production `frontend-web` had a different fault, and both halves of it are now read.**
Three `ops-railway-upload.yml` dispatches fire inside ten minutes, all three aimed at
production `frontend-web`, and the one that worked is the one running different lane code:

| run | time | branch the workflow ran from | payload sha | where it died |
|---|---|---|---|---|
| `45021408276` | 12:16:17Z | `main` (`1002ec24e`) | `528382b26a…` | step *Resolve the upload shape…* — `UPLOAD_PATH: unbound variable` |
| `45021663624` | 12:19:19Z | `main` (`1002ec24e`) | `1002ec24e…` | step *Upload frontend-web to production* — `scripts/ci/railway-deploy.sh: line 66: RAILWAY_ENV: required: RAILWAY_ENV` |
| `45022257571` | 12:26:10Z | `ops/upload-tooling-split` (`fa3146287`) | `1002ec24e…` | nothing — success |

Neither failure reached the network: each exited within four seconds of its step starting,
so F2 is not in either log and no deployment row was created for them. They are variable
wiring. The job exported `ENVIRONMENT`, while `railway-deploy.sh` demands `RAILWAY_ENV`, and
the inline shape-resolution step echoed `UPLOAD_PATH`/`ROOT_FLAG`/`BUILD_DIR` before
`eval` had set them under `set -u`. PR #1147 — "fix(ops): give the upload lane a harness that
outlives the payload" — fixes exactly those two lines: it adds `RAILWAY_ENV: ${{ inputs.environment
}}` at job level and `${UPLOAD_PATH:-}` / `${ROOT_FLAG:-}` / `${BUILD_DIR:-}` in the echo, and
its comments quote both error strings verbatim, so the lane now names its own failure modes.
Its branch tip `fa3146287` merged fifty-three minutes *after* the successful dispatch (13:19:59Z,
squash `e7b229172`), so the run that worked was executing lane code main did not yet have. The
row it produced is `SUCCESS` at 12:26:33Z with `meta.cliMessage = 1002ec24ec6eab39…` — the
first sha production `frontend-web` has served since `ea71b561` (2026-11-16).

The row underneath it was a separate cause, and Railway names it. The `FAILED` row at
11:00:31Z carries `meta.cliMessage = 2f51561fb0e3f329…` — PR #1068's squash — and its
`diagnosis` is `build_error`: `npm ci` completed, `[builder 5/5] RUN npm run build` exited
1, "Turbopack build failed with 28 errors", each `Module not found: Can't resolve
'@vercel/turbopack-next/internal/font/google/font'`, traced through the Kumbh Sans
`next/font/google` import in `app/layout.js`. Railway's own words: "This build ran Next.js
16.4.0, while the last successful build (`ea71b561`) ran 16.4.3." The repository supplies the
detail the diagnosis could not see: `2f51561fb` pins `"next": "^16.4.0"` in
`frontend-web/package.json` and its lockfile resolves **16.4.0**, while `ce977589e` (#1010,
"bump the npm-minor-patch group", 2026-11-18) — the commit that raises that pin to
`^16.4.6` — is **not** an ancestor of `2f51561fb`. `1002ec24e` is a descendant, resolves
16.4.6, and builds. So the streak was an upload lane carrying pre-#1010 trees, and it ended
for two reasons at once: the lane got a harness that survives the payload, and the payload
moved past the Next bump.

One signature in that history belongs to neither cause. The 2026-11-21T15:58:45Z `FAILED`
row uploaded `bd1b2aa3e` (post-#1010, Next 16.4.6) yet failed with `configErrors: ["Failed
to create code snapshot…"]` and `cliCaller: automation:launchd:webdeploy` — a scheduled job
on somebody's machine, a third failure mode. "Prod web wouldn't build" was never one cause,
and PR #1142 (`528382b26`, "cut staging frontend upload archives from the commit", merged
09:01:45Z) is not the fix either — it changes how the *staging* legs derive an archive, and
the row it did produce is production `frontend-admin` serving `528382b26` from 10:55:27Z.

**State at 14:53Z, read from `latestDeployment` per service, not from HTTP:**

| environment | backend | frontend-web | frontend-admin |
|---|---|---|---|
| development | `df6676406` 14:11:04Z (train) | `df6676406` 14:11:02Z (train) | `df6676406` 14:10:58Z (train) |
| staging | `df6676406` 14:03:00Z (mutation) | `df6676406` 14:03:05Z (mutation) | `df6676406` 14:03:09Z (mutation) |
| production | `e43c64557` 2026-11-21T23:32:45Z | `1002ec24e` 12:26:33Z (ops lane) | `528382b26` 10:55:27Z |

Development and staging therefore match, which they have not done since 2026-11-21. One
honest wrinkle in that row: the staging rows above are *not* the ones this session created.
`commitSha: b55757379…` (main's tip after PR #1150) was promoted at 13:59Z and was serving
staging at 14:02:44Z; at 14:03:00-14:03:09Z another caller replaced all three rows with
`df6676406`, one commit older and differing only by a documentation commit. Nothing was
broken by that — it is the same lane pointed at the previous sha — but it is why the recipe
below says to re-read `latestDeployment` before promoting, and it is the second time this
week a staging row appeared that this session did not create.

**The recipe, as it now works (owner-side, no upload, ~4 min per service):**

```bash
SHA=$(git rev-parse origin/main)
DOC='mutation($s:String!,$e:String!,$sha:String){ serviceInstanceDeploy(serviceId:$s, environmentId:$e, commitSha:$sha) }'
for s in 70de07d8-c058-4221-b645-61c4f1ac7aa5 dda6372c-0bb7-4014-a2b1-aa646c11a281 c4f1086e-0a2d-4367-b503-209c14a2ce6f; do
  railway api "$DOC" --compact --raw-var "s=$s" \
    --raw-var "e=6b5f27a3-a290-4574-a977-363eb21d43ad" --raw-var "sha=$SHA"
done
```

`--raw-var` matters: `--var` tries to parse its value as JSON, and a 40-hex sha that happens
to be all digits would arrive as a number rather than a string. Pin the sha to a commit the
gates approved. `latestCommit` is both refused today and the wrong thing to want on a merge
train: it deploys whatever HEAD happens to be when the call lands, which is exactly how a
staging row ended up one documentation commit behind the one this session promoted.

**The ask, amended.** Add to the support thread: why does `serviceInstanceDeploy` with
`latestCommit: true` return `Not Authorized` (wrapped in `INTERNAL_SERVER_ERROR`, traceIds
above) for a user session that deploys the same three services with `commitSha` five minutes
later, when the identical call succeeded on these same instances on 2026-11-18? The F2
question itself is unchanged: staging's upload-initiate still never returns a body, and this
episode removes only staging's *dependence* on it — and the episode adds one line to that
question, because `railway status --json` with the same staging project token returns a body
the CLI cannot decode in 0.3 s, which is the same failure string on an endpoint with no
upload anywhere in it. **[Episode 19 measures the same command succeeding with the same
token eleven hours later on a runner, so this line is now a window, not a standing property
of the credential — and the transport cells exist to say whether the `Not Authorized` half of
this paragraph was ever a statement about the tokens at all.]**

**What this does not fix.** No code, no secret, no workflow changed here. `release.yml`'s
staging legs still upload with a project token and still die 9/9; production still receives
nothing from a train; and the mutation lane is reachable only from the owner's session
because of the credential-class answer, not because of anything episode 18 discovered.

## Episode 19 — 2026-11-23 12:06-12:07Z: the same pinned CLI decoded the same read with the same staging token, and the credential answer got narrower

PR #1155 put four status cells into `ci-railway-token-class.yml` to ask the
question episode 18 could only assert: does F2 reproduce on `railway status
--json` **with a project token in a runner**? Run `45171097305` (dispatched on
`main` at `d56314415` at 12:06:12Z, job `compare` = `137680533814`,
`@railway/cli@5.40.1` — the version `ops-railway-upload.yml` installs):

| credential | rc | bytes | verdict | link state |
|---|---|---|---|---|
| `anonymous` control | 1 | 0 | `other-failure` | `no-config` |
| `RAILWAY_TOKEN_DEVELOPMENT` | 0 | 43,753 | `decoded` | `no-config` |
| `RAILWAY_TOKEN_STAGING` | 0 | 52,349 | `decoded` | `no-config` |
| `RAILWAY_TOKEN_PRODUCTION` | 0 | 36,979 | `decoded` | `no-config` |

That closes one line of the support question and opens another.

**Closed:** the plain read is not a standing F2 path. Six staging dispatches died
0.3 s into exactly this call on 2026-11-22 (job `137230172408`), and none of them
reproduced here — with the same credential class, the same binary, the same
runner image. So the decode refusal is **time-windowed** rather than a property of
staging's environment payload, which is how episode 17 already described the
upload path. The F2 census in this file is unchanged: staging legs still refuse
`railway up` 9/9 per attempt.

**Opened:** the credential answer. Episode 18's closing paragraph rested on
"the mutation lane is reachable only from the owner's session because of the
credential-class answer". The class answer was built from twelve curl samples in
which `project(id)` and `serviceInstance` were refused identically by all three
project tokens *and* by the token-less control. Tonight's table shows those same
tokens decoding a 43–52 KB status body, so "project tokens cannot read the graph"
was never supported by that data — only "project tokens are not answered by these
two fields on this surface".

Two clients, one document, is what separates them, so this PR adds the second
client rather than a new argument: four `PROBE_TRANSPORT=cli` cells that send the
sampler's own documents through `railway api`, plus
`scripts/ci/f2-transport-verdict.py` to compare the answers per credential. Its
reading table is in `docs/ops/railway-f2-token-probe.md`; the short version is
that refused-on-both keeps the class story alive (now field-scoped), while
refused-on-curl-and-`ok`-on-cli retires it and re-opens the mutation lane for CI.

Measured before writing a word of that, because each one would have silently
produced a false verdict:

- `Authorization: Bearer` **is** the header backboard honours. Same document, same
  endpoint, owner's CLI credential: Bearer returned `project.name =
  spotlight-platform`, while `X-Railway-Token` and no credential at all both
  returned `Not Authorized` at HTTP 200. (Without a curl-like `User-Agent` all
  four variants answer `HTTP 403` with 17 non-JSON bytes — an edge refusal, not a
  token statement. That dead end is worth recording so nobody reads it as scope.)
  So the curl sampler is not a broken instrument for credentials that can use it,
  and the runner's refusals are about the tokens — the open question is only which
  kind of "about".
- `railway api` appends a sentence to the body on non-200 responses, which makes
  the body unparseable and would have classified a refused credential as a
  transport fault; the cli branch now keeps only line 1 and passes
  `--allow-errors`.
- `f2-status-probe.sh` printed the version the workflow *pinned* rather than the
  version it had just measured, in a block whose comment promised the opposite.
  The cell now says `cli=<measured> pin=<requested>` and caveats a mismatch — a
  stub run of the probe against a fake `railway 9.9.9` is part of the offline
  suite, which is how the bug was found at all.

**No deployment, secret, or workflow behaviour changed in this episode.** The
cells are read-only (`PROBE_MODE` is a literal in the YAML, the file has no
`inputs:` block), and the answer they will produce decides whether the next change
belongs in `release.yml` or in a Railway support reply.

## Episode 20 — 2026-11-23 12:36-12:57Z: F2 reproduced on the train that carried the status probe

Run `45171028615` (push-triggered at 12:05:36Z, head `d5631441510aaaa27fa28993b36dfa364fc62fc7`
— PR #1155, the four status cells) is the plainest F2 demonstration in this file,
because its own gate and development arms succeeded minutes before the refusals:
`release gate` green 12:05:39-12:36:00Z, all three `deploy Development (…)` legs
green (12:36:03-12:39:50Z), `migrate staging database` green (12:36:03-12:36:31Z).
Then the three staging legs of the same commit, same runners, same binary, same
credential class:

| leg | job | first → last refusal | span | `Failed to fetch` | decode lines | retry notices | GnuTLS | trial | `Indexing` | `Uploading` |
|---|---|---|---|---|---|---|---|---|---|---|
| `frontend-admin` | `137696986827` | 12:36:45.088 → 12:57:39.990 | 1,254.9 s | 9 | 18 | 8 | 0 | 0 | 0 | 0 |
| `backend` | `137696987689` | 12:36:46.079 → 12:54:44.230 | 1,078.2 s | 9 | 18 | 8 | 0 | 0 | 0 | 0 |
| `frontend-web` | `137696986800` | 12:36:53.212 → 12:55:11.882 | 1,098.7 s | 9 | 18 | 8 | 0 | 0 | 0 | 0 |

Nine attempts per leg, the Episode 17 ladder, and the refusal is still the first
network call: zero `Indexing...`, zero `Uploading...`, zero byte counts. The
ladder spans its designed 900-1,350 s window and the fault is still there at the
end of it, so the window reading from Episode 19 cannot be stretched over a
staging leg either.

`deploy Staging (…)` failing is what skips `smoke Staging` → `migrate production
database` → `deploy Production (…)` → `smoke Production`; all four were `skipped`,
and the run concluded `failure`. **Zero staging deployment rows were created in
that window** — see Episode 21's row diff, which is the cheap live tell.

## Episode 21 — 2026-11-23 13:42-15:17Z: nine legs, twenty-seven refusals, zero rows — and the same commit reaches staging by mutation 27 minutes later

Two more trains of the same hour reproduce the identical signature, so this is no
longer a sample of one. Both are push trains whose gate and development arms and
`migrate staging database` all passed:

| run | head | leg | job | first → last refusal | span | FTF / decode / notices | GnuTLS / trial / Indexing / Uploading |
|---|---|---|---|---|---|---|---|
| `45179479514` | `0329a903a…` | `backend` | `137733900111` | 13:43:10.529 → 14:02:07.234 | 1,136.7 s | 9 / 18 / 8 | 0 / 0 / 0 / 0 |
| `45179479514` | `0329a903a…` | `frontend-web` | `137733899932` | 13:43:15.241 → 14:01:55.559 | 1,120.3 s | 9 / 18 / 8 | 0 / 0 / 0 / 0 |
| `45179479514` | `0329a903a…` | `frontend-admin` | `137733900558` | 13:43:15.800 → 14:01:18.240 | 1,082.4 s | 9 / 18 / 8 | 0 / 0 / 0 / 0 |
| `45194518587` | `09921c258…` | `backend` | `137780874302` | 14:59:13.707 → 15:16:32.647 | 1,038.9 s | 9 / 18 / 8 | 0 / 0 / 0 / 0 |
| `45194518587` | `09921c258…` | `frontend-web` | `137780874224` | 14:59:14.291 → 15:17:01.636 | 1,067.3 s | 9 / 18 / 8 | 0 / 0 / 0 / 0 |
| `45194518587` | `09921c258…` | `frontend-admin` | `137780874613` | 14:59:16.043 → 15:16:46.663 | 1,050.6 s | 9 / 18 / 8 | 0 / 0 / 0 / 0 |

Three trains × three legs × nine attempts = **27 refusals in the 12:36:45-15:17:01Z
band**, and the row history says what that costs. `railway deployment list
--service <n> --environment staging --project e7dca861-… --limit 30` filtered to
2026-11-23 returns **three rows in total** — one per service — and not one of them
falls inside any leg window:

| service | rows on 2026-11-23 | created | by |
|---|---|---|---|
| `backend` | `d1fb169d` (REMOVED), `2df11e51` (SUCCESS) | 14:27:13.595Z, 14:29:10.823Z | mutation |
| `frontend-web` | `d7abcc2e` (SUCCESS) | 14:29:24.779Z | mutation |
| `frontend-admin` | `6e39f119` (SUCCESS) | 14:29:38.077Z | mutation |

Every one of those four rows carries `meta.reason = "deploy"`, `meta.cliMessage =
null` and a `meta.commitHash` — the mutation signature. Upload rows look
different (`meta.cliMessage = <sha>`), and no upload row exists for staging on
this date at all. So: **27 refused uploads mint zero rows; 4 mutations mint 4 rows
and deploy three services in 28 seconds.** That asymmetry is the strongest single
fact in this pack, because it locates the fault inside the upload-initiate path
rather than in the environment, the service, the plan, the archive or the network.

**The write cell answered in the same hour, and it answered `yes`.** Run
`45194092365` (`ci-railway-token-class.yml` dispatched on `d91a6e2e9` at 14:25:44Z,
job `compare` = `137759803757`) checked `write_cell` with `deploy_sha = df6676406`
— the sha staging already served, so an authorized call could not change the
running tree:

```
14:27:12.918Z --- cell 3: the missing cell — project token x serviceInstanceDeploy(commitSha:)
14:27:14.200Z {"data":{"serviceInstanceDeploy":true}}
14:27:14.216Z PROBE_CELL mutation=accepted (http=cli-transport) sha=df6676406
14:27:29.777Z   [+15s] row=d1fb169d status=BUILDING isNew=true read=ok
14:27:45.405Z   [+30s] row=d1fb169d status=SUCCESS isNew=true read=ok
14:27:45.438Z PROBE_VERDICT[backend]=project-token-can-deploy
```

CI's own `RAILWAY_TOKEN_STAGING` therefore resolves staging's deployment target and
deploys it, with no upload — the reading table's `project-token-can-deploy` row
says propose the `release.yml` swap, and Episode 21 is where that happens. Two
traps worth recording from the same log: at 14:27:03.450Z the run's **curl** branch
still printed `Verdict: CLASS`, four seconds before its own **cli** branch produced
the deploy above, so a summary line inherited from the retired sampler must never
be read as this run's answer; and the same run's read-only cells only resolved
`serviceInstance` for the staging token — development's and production's tokens
stay refused that field, so the scope is per-token and the swap is staging-only.

**What we changed as a result (this is ours, not yours).** The three
`deploy Staging (…)` legs no longer call `railway up`. They call
`serviceInstanceDeploy(serviceId, environmentId, commitSha)` for the same three
services against environment `6b5f27a3-a290-4574-a977-363eb21d43ad`, and the leg is
**not** judged on the `true` return: `scripts/ci/staging-deploy-watch.py` decides
`deployed` / `build-failed` / `no-new-row` / `other-commit` / `rows-unparseable`
from the row list, because Episode 18 measured a `true` that created nothing on a
git-less service, and a short sha created a `FAILED` row for a commit that does not
exist. A row is only credited when it was **created after this leg fired** (the leg
stamps `STARTED_AT` between the baseline read and the mutation): `release.yml` has
no workflow-level concurrency and two trains on one sha have been seen, so another
train's — or a re-run's — SUCCESS row names this very commit, is not the baseline,
and would read `deployed` for a mutation that minted nothing. The cutoff's own
second counts as ours, because a fast edge can create our row inside it; a row with
an unrecognised timestamp is never filtered, and over-filtering lands on
`mutation-is-noop` — a loud red, never a green.
`deploy Development (…)` and `deploy Production (…)` still upload; production
is untouched by this and its `frontend-admin` remains a git-less service where the
mutation is a silent no-op. The behaviour is pinned offline by
`scripts/ci/test-staging-deploy-watch.sh` (98 checks, and mutation-proven: deleting
the filter in the classifier turns 7 of them red, deleting the argument in the leg
turns 3 red — including the leg scenario that would otherwise exit 0 on another
train's row) wired into `ci.yml`.

**Served state read back after all of it** (`serviceInstance.latestDeployment`,
not inferred from a run conclusion): development `backend`, `frontend-web` and
`frontend-admin` all at `09921c258…` (rows 14:58:40-14:58:42Z, `SUCCESS`); staging
all three at `0329a903a…` (14:29:10 / 14:29:24 / 14:29:38Z, `SUCCESS`); production
`backend` `e43c64557…` (2026-11-21T23:32:45Z), `frontend-web` `f3407986d…`
(12:51:27Z), `frontend-admin` `528382b26…` (2026-11-22T10:55:27Z). Three other runs
in this window conclude `success` (`45184035823` verdict `noop_docs_only`,
`45193856472` and `45176930855` both `superseded`) with every deploy leg `skipped`,
which is the standing reason a green Release is not evidence of a deploy.

**Pull list now — three refs, one environment, 27 refused requests:**

- environment `6b5f27a3-a290-4574-a977-363eb21d43ad`, ref `d5631441510aaaa27fa28993b36dfa364fc62fc7`
  — first refusals 12:36:45.088Z (`frontend-admin`), 12:36:46.079Z (`backend`), 12:36:53.212Z (`frontend-web`)
- ref `0329a903a5ffccc96e8b080f9467f62fe185e32b` — 13:43:10.529Z (`backend`), 13:43:15.241Z (`frontend-web`), 13:43:15.800Z (`frontend-admin`)
- ref `09921c258f4d044c3cc5443efa8776252a84243b` — 14:59:13.707Z (`backend`), 14:59:14.291Z (`frontend-web`), 14:59:16.043Z (`frontend-admin`)

Each leg retried nine times across ~1,040-1,255 s and was refused every time, with
`project.id = e7dca861-3667-4d9a-8090-6d2f4d179ec2` and the same
`@railway/cli` upload path in all three. Meanwhile `serviceInstanceDeploy` with a
commit sha deployed the *same three staging services* to `0329a903a…` in 28 seconds
and produced the rows above. So the question for Railway stays exactly the one
Episode 15 narrowed it to — **the status and body of the request that obtains the
upload destination for this environment** — and Episode 21 adds the strongest form
of the control: the environment is deployable, the services are deployable, the
token is authorized to deploy them, and only the upload-destination call refuses.

## Episode 22 — 2026-11-23 18:33Z and 2026-11-24 00:10Z: the swap's own first two trains died in 13-22 s, and the refusal was our read

The fast leg is not F2. Two trains after Episode 21's swap reproduce a signature
that has never appeared in this file, and it is worth putting beside the F2
signature precisely because from the run page the two look alike — three red
staging legs and a skipped production:

| run | head | leg | job | window | length | `Failed to fetch` | decode lines | rows minted |
|---|---|---|---|---|---|---|---|---|
| `45234100845` | `dda9d2569…` (the swap) | `frontend-web` | `137920169670` | 18:32:56 → 18:33:13Z | 17 s | 0 | 0 | 0 |
| `45234100845` | `dda9d2569…` | `frontend-admin` | `137920169677` | 18:32:56 → 18:33:14Z | 18 s | 0 | 0 | 0 |
| `45234100845` | `dda9d2569…` | `backend` | `137920170069` | 18:32:57 → 18:33:19Z | 22 s | 0 | 0 | 0 |
| `45289639755` | `b215276b5…` | `frontend-web` | `138107532949` | 00:10:28 → 00:10:41Z | 13 s | 0 | 0 | 0 |
| `45289639755` | `b215276b5…` | `frontend-admin` | `138107533062` | 00:10:28 → 00:10:41Z | 13 s | 0 | 0 | 0 |
| `45289639755` | `b215276b5…` | `backend` | `138107533199` | 00:10:29 → 00:10:46Z | 17 s | 0 | 0 | 0 |

F2 is ~1,050 s, nine refusals, eighteen decode lines, eight retry notices. These
legs are 13-22 s, and the whole `deploy Staging (backend)` log of the first train
is 14,745 bytes whose last two content lines are

```
2026-11-23T18:33:15.5987956Z === deploying backend to staging (dda9d2569d5cae25b6fd4e2cb5014330af00dfc3) ===
2026-11-23T18:33:16.7078078Z ##[error]Process completed with exit code 1.
```

One point one one seconds, and nothing between them. No `baseline row before the
mutation:`, no `mutation fired at:`, no `waiting for`, no `::error::` — not one of
the three sentences the mutation branch writes. The gate verdict was `proceed`
(both trains' `deploy Development (…)` and `smoke Development (…)` legs ran and
passed), so this is a release chain stopped by a leg that could not explain
itself.

**Root cause, and it is ours.** The swap aimed the *deploy* with ids
(`serviceId` / `environmentId`) but left both *reads* — the pre-mutation baseline
row and every watch page — on `railway deployment list --service <name>
--environment <name>`, the one CLI call in the leg that asks Railway to resolve
names. That call was written as `… 2>/dev/null | jq …` inside
`BASELINE_ROW="$(…)"`. With `set -euo pipefail`, a non-zero CLI exit travels
through `pipefail`, the command substitution returns non-zero, and `set -e` ends
the script at that line — so the guard two lines below it,
`[ -n "$BASELINE_ROW" ] || { echo "::error::could not read the pre-mutation …"; exit 1; }`
which exists for exactly this condition, was unreachable. The `2>/dev/null` was
what Railway's own sentence died in. That is why the log stops at the header: the
leg was not refusing, it was aborting before it could refuse.

**What was checked before concluding that**, because "the read is broken" is the
same shape as "the token is broken" and this file has already been fooled once by
reading one transport as another's answer:

- The development legs of the *same commit* in the *same train* read their rows
  with the same name-resolved command — upload mode's poll is
  `railway deployment list --service <name> --environment <name> --project <id>
  --limit 10 --json`, which differs from the staging baseline call only in the
  limit and in the `2>/dev/null` — and it worked there: job `137919832426`
  (backend, train `45234100845`) polled **13** times, 18:32:41 → 18:36:01Z, and
  ended `=== backend/development deployed dda9d2569d… ===`; job `138112622097`
  (backend, train `45289639755`) polled **11** times, 00:10:12 → 00:13:02Z, and
  ended `=== backend/development deployed b215276b5… ===`. The statuses those
  polls saw are `INITIALIZING` then `BUILDING` — the leg's own terminal line is
  the `deployed` sentence, so this file should not claim a `DEPLOYING` row it did
  not read. Either way: the flags, the pinned `@railway/cli@5.40.1`, `jq` and the
  polling budget were all fine on that runner class, in that train.
- The same command line, run locally against the real project, exits 0 on both
  5.40.1 and 5.71.0 and returns row `2df11e51` — so it is not a usage error either,
  and the difference left is the credential and the call path, not the syntax.
- The environment name is unambiguous: the project has exactly one `staging`
  (`6b5f27a3…`), and `staging-Old` (`acf4b4fe…`) is a separate name, so no prefix
  collision explains it. (Checked because a two-answer question is what the decoy
  id exists to make dangerous.)
- `railway api` — the transport the mutation itself uses, and the one Episode 21
  measured against `RAILWAY_TOKEN_STAGING` in a runner — answers
  `deployments(input:{projectId,serviceId,environmentId})` with the same rows,
  newest-first, carrying `id`, `status`, `createdAt` and a flat `meta`.

**Why the name-resolved call refuses in that job is deliberately not settled
here.** The leg no longer depends on the answer, and inventing one (token scope,
link context, the `staging-Old` decoy) would put an unmeasured claim in the place
where the measured defect lives. What is recorded is the shape: with this
credential, in a mutation job, that call exits non-zero, and the code that
surrounded it turned a loud condition into a silent one.

**What changed.** Mutation mode now reads with ids, through the same document
family as the mutation: `rows_page_api <limit>` sends
`query($in:DeploymentListInput!,$n:Int){ deployments(input:$in, first:$n){ edges{
node{ id status createdAt meta } } } }` and converts the connection to a bare JSON
array, so `scripts/ci/staging-deploy-watch.py` — the decision rule, its 98 pinned
classifier checks, and every fixture — is untouched by the transport change. Both
the baseline and the watch page come from it, and the pin is now explicit: a
mutation leg must not ask the CLI to resolve a name at all. A failed read prints
`row page read failed (rc=N) service=… env=… :: <the CLI's own sentence>` **on
stderr**, redacted, and hands back `[]` so the pre-existing guard ends the leg —
the reader can no longer abort the script, and the reason can no longer vanish.
Upload mode is unchanged: development and production still name-resolve, because
that is the path that works and this episode must not disturb it.

**The stderr detail is a defect we found with the test, not before it.** The first
version printed that diagnostic to stdout. `baseline_row_id` pipes its reader into
`jq`, so the sentence became the page, jq died on
`parse error: Invalid numeric literal at line 1, column 6`, and the leg exited 5 —
the silent death, just wearing a different number. Reversed, the suite says so.

**Verification.** `scripts/ci/test-staging-deploy-watch.sh` grows from 98 checks
over 11 legs to **115 checks over 13 legs** (measured 112 s on a laptop
2026-11-24), and the two new legs are the two failure modes above: `list-refused`
makes the name-resolved reader fail and requires the leg to deploy anyway and to
never have called that reader; `rows-refused` removes the id-addressed reader too
and requires a red leg that names the failure, never a bare exit. Both were
written red against the unpatched script first (9 checks failing, every pre-existing
check passing). Two mutants prove the pins: putting the baseline read back on
`railway deployment list` reddens 8 checks; printing the diagnostic to stdout
instead of stderr reddens 4. Each mutant was applied by `cp` to a /tmp copy, then
restored and the restore asserted by sha256 against that pre-mutation copy — so
the proof is the equality, not a hash worth quoting after the file changes. (The
first draft of this episode pinned the restore to a literal sha256, `eb6855ff…`;
a comment-only edit to that same script later moved it to `4ff4a2e3…`, which is
exactly why a restore assertion belongs in this file as an assertion and not as a
permanent file hash.)
The five sibling Railway suites — `test-railway-deploy-retry`,
`test-railway-deploy-archive`, `test-railway-root-shape`,
`test-railway-status-guard`, `test-f2-token-probe` — all still pass, which is how
this change is not allowed to touch upload mode.

**Served state when this was written** (`serviceInstance.latestDeployment`, read at
2026-11-24 ~00:20Z, not inferred from a run conclusion): development `backend`
`430b717d`, `frontend-web` `e28b1757`, `frontend-admin` `fb21b7d4`, all `SUCCESS`
at 00:10:09-00:10:12Z naming `b215276b5…` (`meta.cliMessage` set — an upload).
Staging is **unchanged since Episode 21**: `2df11e51` / `d7abcc2e` / `6e39f119`,
all still `0329a903a…` at 14:29Z on 2026-11-23 — neither post-swap commit ever
reached it, because both trains died in the read. Production is untouched:
`d4bf7af7` `e43c64557…` (backend, 11-21), `531cfcdc` `f3407986d…` (frontend-web,
11-23 12:51Z), `33254f63` `528382b26…` (frontend-admin, 11-22 10:55Z).

**Consequence for the next reader.** A `deploy Staging` leg under half a minute is
now a third signature to sort out, and it is separable from F2 on the spot: F2
prints nine `Failed to fetch` lines and mints no row; ours printed *nothing* and
minted no row either. The cheap live tell still works — zero staging rows in the
leg window — and the new tell is the log's last line: if the leg ends one second
after its own `=== deploying … ===` header, read `railway-deploy.sh`, not
Railway's status page. The fix only bites from the train whose gate sha contains
it, so the first train to prove it is the one that follows this commit.

## Episode 23 — 2026-11-24 01:51Z: that first train proves the loud guard, and the new reader is itself refused — HTTP 503

> **[Corrected by Episode 24 — the causal claim, not the observations.]** This
> episode concludes that `deployments(input:)` is the document the edge drops for
> the staging token in CI and that `serviceInstance{latestDeployment}` is the
> readable replacement. Train `45315222075` ran the replacement and was refused
> nine times in thirty-six seconds with the same HTTP 503 sentence, and the same
> document answered in a probe job forty seconds later. The refusal is therefore
> not the document. Everything else in this episode — the three refused legs, the
> loud stderr line, the guard firing, zero mutations, zero new rows — stands as
> measured.

The train that follows Episode 22 is `45302515868`, head
`8bdc29b9cbf8069aa611297861b94bd11c3649ee` (PR #1163), `push`, created 01:06:42Z,
completed `failure` at 01:53:38Z. Its gate sha contains `368e4028f`, so this is
the first run in which the id-addressed reader actually decides what staging does:

| job | leg | conclusion | window / terminal evidence |
|---|---|---|---|
| `138138489455` | `release gate (CI green for this commit)` | success | 01:07:53 → 01:50:05Z, verdict `proceed` |
| `138156270449` | `deploy Development (backend)` | success | `=== backend/development deployed 8bdc29b9c… ===` at 01:53:15.093442Z |
| `138156270463` | `deploy Development (frontend-admin)` | success | `=== frontend-admin/development deployed 8bdc29b9c… ===` at 01:50:56.091663Z |
| `138156270599` | `deploy Development (frontend-web)` | success | `=== frontend-web/development deployed 8bdc29b9c… ===` at 01:52:29.237060Z |
| — | `smoke Development (…)` ×3 | success | all three, after their legs |
| `138156270776` | `migrate staging database / supabase db push (staging)` | success | 01:50:09 → 01:50:52Z |
| `138156575365` | `deploy Staging (backend)` | **failure** | 01:51:14.136781Z header → 01:51:14.678153Z exit 1 (0.54 s) |
| `138156575373` | `deploy Staging (frontend-admin)` | **failure** | 01:51:07.276338Z → 01:51:08.069273Z (0.79 s) |
| `138156575394` | `deploy Staging (frontend-web)` | **failure** | 01:51:06.840444Z → 01:51:07.664818Z (0.82 s) |
| `138156746680` / `138156746118` / `138156747315` / `138156747204` | `smoke Staging`, `migrate production`, `deploy Production`, `smoke Production` | skipped | the chain Episode 18 documented |

**Episode 22's fix is proven by this table, and it is not the episode's news.** The
silent 13–22 s abort is gone. Each staging leg now ends with the platform's own
sentence on stderr, redacted, followed by the guard that Episode 22 said was
unreachable — verbatim, backend, job `138156575365`:

```
2026-11-24T01:51:14.1367816Z === deploying backend to staging (8bdc29b9cbf8069aa611297861b94bd11c3649ee) ===
2026-11-24T01:51:14.6751910Z   row page read failed (rc=1) service=70de07d8-c058-4221-b645-61c4f1ac7aa5 env=6b5f27a3-a290-4574-a977-363eb21d43ad :: unconditional drop overloadRailway API request failed with HTTP 503 Service Unavailable 
2026-11-24T01:51:14.6774490Z ##[error]could not read the pre-mutation backend/staging deployment row; refusing to guess at 'new row'
2026-11-24T01:51:14.6781537Z ##[error]Process completed with exit code 1.
```

The two sentences are glued because the diagnostic prints the response body and the
CLI's trailing lines in one field; nothing was lost. The three service ids the legs
aimed are all in the three logs — backend `70de07d8-c058-4221-b645-61c4f1ac7aa5`,
frontend-admin `c4f1086e-0a2d-4367-b503-209c14a2ce6f` (refused 01:51:08.065320Z),
frontend-web `dda6372c-0bb7-4014-a2b1-aa646c11a281` (01:51:07.655981Z) — one
environment id `6b5f27a3…`, one refusal per leg, zero retries, zero mutations
fired, and **zero new staging rows**, which remains the cheapest live tell.

**Root cause, and it is still ours.** *[Episode 24 measured this claim and
falsified it: the substituted document is refused exactly the same way in a
release job, so the document was never the variable.]* The document Episode 22 chose —
`deployments(input:{projectId,serviceId,environmentId})`, i.e.
`DeploymentListInput` — was refused by the edge with HTTP 503 `unconditional drop
overload` for the staging project token in a runner, in all three legs. It is
refused the same way for all three service ids, so the variable is not which
service was asked. Episode 22 adopted it on two measurements: locally it exits 0 and
returns the rows, and `railway api` answers it *in general*. Neither measurement was
this-credential-in-a-CI-runner, which is the one place the leg lives. The file
already had the rule — read the transport your credential is measured against —
and the mistake was applying it to the transport while leaving the *document*
unproven.

**What this evidence does *not* establish, stated before the fix rather than
after.** Two things, and both survive the paragraph above:

- The connection is not universally refused from CI. `docs/ops/
  admin-console-production-errors-2026-11-20.md` ("Reconciling with #1150's CLASS
  verdict") records the **production** project token reading
  `deployments(input:{serviceId,environmentId})` from a runner at 12:26:29Z. So the
  honest claim is about this document **with this credential**, not about the
  document.
- One sample per leg separates "the staging token cannot read this document" from
  "the edge dropped it for eight seconds" — it does not choose between them. There
  was no retry in the pre-fix code, so the legs took the first drop as terminal.
  The 01:55:21Z cell below proves the *replacement* document answers minutes later,
  which is why it is the right thing to read; it does not prove the connection is
  permanently closed to this token.

That ambiguity is the second half of the fix: the leg now reads the document that
has been measured answering with this credential **and** it retries a bounded
number of times, so a next train can tell the two readings apart instead of
guessing from one refusal.

**Consequence beyond this lane, noted not fixed.** `ops-railway-upload.yml`'s
"Record what is serving now (the rollback handle)" step is the same document under
`set -euo pipefail`, with no retry and no fallback: a 503 there aborts the manual
upload before it records the rollback handle. It uses whichever
`RAILWAY_TOKEN_{DEVELOPMENT,STAGING,PRODUCTION}` the operator picked, so the
production leg is measured fine and the staging leg is where this refusal would
land. Changing it is outside this task, and the next person who dispatches a
staging upload should expect that step to be the one that fails.

**The discriminator ran four minutes later, on the same runner class, with the same
three secrets.** Run `45308408960`, job `138157787978`
(`ci-railway-token-class.yml`, `transport=cli`, steps in the file's order: control,
development, staging, production). Its `serviceInstance(serviceId, environmentId){
latestDeployment }` cell:

| step | cell 1 (`project` class read) | cell 2 (the staging row) |
|---|---|---|
| control, no credential | `auth=token-rejected (http=cli-transport)` 01:55:19.955001Z | `baseline=token-rejected row= status=` 01:55:20.436847Z |
| development token | `auth=ok (http=cli-transport)` 01:55:20.818617Z | `baseline=token-rejected row= status=` 01:55:21.193680Z |
| **staging token** | `auth=ok (http=cli-transport)` 01:55:21.566801Z | **`baseline=ok row=2df11e51 status=SUCCESS`** 01:55:21.927746Z |
| production token | `auth=ok (http=cli-transport)` 01:55:22.307711Z | `baseline=token-rejected row= status=` 01:55:22.673901Z |

Row `2df11e51` is the staging backend row this file has named since Episode 21, so
the cell says the staging credential resolves the newest staging deployment row at
01:55:21Z — 247 s after the backend leg was refused that same row list with 503.
The other two refusals are the environment diagonal, not a fault. So: the
credential, the ids, the pinned CLI and the transport are all sound; the
`deployments(input:)` connection is what the edge drops for this token in CI.

**Read the same run's own `Verdict: CLASS` line with care.** At 01:55:16.360138Z the
step summary of this very job asserts *"No project token reads the deployment
graph, so `serviceInstanceDeploy` is unreachable from CI whatever the secret value
says"* — from twelve curl samples, every one `PROBE_CELL baseline=token-rejected
(http=200)` between 01:54:12 and 01:55:11Z. That reading was retired in Episode 21
(run `45179580758`) for exactly this reason: it measures the sampler, not the
credential. Five seconds later the same job's cli-transport table answers the same
document `ok`. Both lines are in one log; only one of them is evidence, and the
cheap way to tell which is to look at `PROBE_TRANSPORT` in the step's env block.

**What changed.** Mutation mode reads rows through that measured document and
nothing else. `scripts/ci/railway-deploy.sh` now carries the probe's `DOC_ROW` —
the `serviceInstance(serviceId:$s, environmentId:$e){ latestDeployment{ id
createdAt status meta } }` query — and `latest_row_api` maps its single object to a
bare one-element JSON array (`[]` when the read fails), so
`scripts/ci/staging-deploy-watch.py`, its classifier checks and every fixture stay
untouched. Both the baseline and every watch page come from it; the name-resolved
CLI reader and the connection document are gone from mutation mode, pinned as
absent. The row document is byte-pinned against `scripts/ci/f2-token-probe.sh`'s
own `DOC_ROW` (a check diffs the two `^DOC_ROW=` lines), so the leg cannot drift
from the thing that was measured. Baseline reads get a bounded ladder —
`ROW_RETRY_ATTEMPTS=3`, `ROW_RETRY_BASE_DELAY_S=15` — because a 503 is a *drop*, and
the failure the ladder protects against is a leg that gives up on one transient
edge refusal before the mutation is ever aimed. Upload mode is untouched again, for
the same reason as Episode 22: development's uploads worked in this train.

**What the single-row page costs, said plainly.** The watch used to be handed ten
rows and now gets the newest one. Classification survives, because `mine()` only
ever acts on a row that names this sha and `newest_other()` only runs when nothing
does. What is lost: if another train's row becomes newest while ours is building —
`release.yml` still has no workflow-level concurrency — our leg reads
`row-naming-another-commit` and goes red on a deploy that did happen. That is the
safe direction (it cannot read green for a deploy that did not happen) and the
`row under watch (id / status / commit / which)` line prints the row it dismissed,
so the other train is visible in the log rather than inferred later. A read that
fails during the watch is not fatal either: `no-new-row` falls in the keep-waiting
arm, so each refused page costs one 15 s slot; only a budget that expires on
`no-new-row` prints `mutation-is-noop`, and that word then describes our blind read
rather than Railway's no-op — the leg is red either way, and the refusal lines
above it say which.

**Not yet measured, and deliberately not claimed.** The staging cell that came back
`ok` was for `PROBE_SERVICE_NAME: backend`, i.e. service id `70de07d8…`. The
frontend-admin and frontend-web ids ride the same document with a different `$s`.
The 503 was identical across all three on the connection, which is why the
difference is expected to be the document rather than the service — but the honest
statement is that two of the three ids are read on an extrapolation, and the loud
stderr line names the id so the next train can say which case it is.

**Verification.** `scripts/ci/test-staging-deploy-watch.sh` grows to **143 checks
over 15 legs** (measured 11 s on a laptop on 2026-11-24, three runs: 10, 11, 11 s —
Episode 22's "112 s for 115 checks" was never re-measured, and the honest
re-measurement of the enlarged suite is what that line should have said). Written
red first: 21 of the 143 failed against the unpatched script, including every
transport pin. One pre-fix green is worth recording as a defect in the *old* test,
not the old code: the new `latest-errors` leg — an HTTP 200 body carrying `errors[]`
— passed before the fix, which is how a refused read used to become an empty page
and then a blank slate. Added legs and pins: `latest-errors`, `baseline-5xx` (green
after two attempts, `rows1` counted twice, the refusal still in the log, and the
baseline printed as the pre-existing row id), `rows-refused` rewritten to require
exactly three baseline attempts and no fallback to either retired reader, "no
`deployments(input:)` connection call at all" for the leg and for every leg in the
suite, "the row read carried the service id, not the name", "the row read asked for
no service NAME", one-and-only-one `railway api "$DOC_ROW"` call site, and the poll
reading the newest row through the measured reader. Three mutants, each applied by
`cp` to a /tmp copy and restored with the restore asserted by sha256 against that
pre-mutation copy: dropping the `errors[]` shape check reddens **1** check, removing
the retry ladder reddens **7**, sending the diagnostic to stdout instead of stderr
reddens **6** (the Episode 22 failure mode, still caught). Final pristine sha256 of
the script at the time of writing:
`d88afb4332c730490d3668333d501f8bbc5f4ff7f3c0732869909738d0e9eab5` — quoted as a
checkpoint, not as a landing test; six sibling Railway suites pass.

**Served state when this was written.** Development serves `8bdc29b9c` on all three
services, read from the train's own terminal lines above — those lines are the
leg's measured evidence, and per Episode 22 this file does not dress a `DEPLOYING`
row as a served one. Staging is **unchanged for a third train running**:
`2df11e51` / `d7abcc2e` / `6e39f119`, all still `0329a903a…` since 2026-11-23T14:29Z
(the 01:55:21Z cell above re-reads `2df11e51` live, so this is an observation, not a
carry-over). Production is untouched: `e43c64557…` (backend), `f3407986d…`
(frontend-web), `528382b26…` (frontend-admin).

**Consequence for the next reader.** There are now four things that can kill a
`deploy Staging` leg, and the log says which in its own words: ~1,050 s with nine
`Failed to fetch` = F2; under 25 s and *nothing* printed = the Episode 22 silent
abort; under 25 s printing `could not read the pre-mutation … row` with no HTTP
line = a reader that exits non-zero; **under 25 s printing `HTTP 503 … unconditional
drop overload` = the edge dropping the document, which is this episode.** The rule
this arc converges on, stated once for whoever edits this leg next: *a mutation leg
may read only through a document that has been measured answering in a runner, with
the credential that leg uses. A local exit 0 is not that measurement, and a verdict
line from a sampler is not either.* *[Episode 24 keeps this rule and sharpens its
object: the measurement has to be taken in the same **command shape** as the leg that
relies on it. The probe job and the release leg share the token, the pinned CLI, the
ids, the endpoint, the runner image and this very document, and they still disagree —
so "measured answering in a runner" was never sufficient by itself, and the shape is
the missing term.]* The fix bites from the train whose gate sha
contains it; the train after that one is the first that can prove staging receives
a commit.

## Episode 24 — 2026-11-24 03:24-03:31Z: the replacement document is refused as well, and a probe job answers it forty seconds later

**What this episode establishes.** Episode 23's root cause — *the edge drops that
document, so swap it for one the staging token answers* — was wrong, and train
`45315222075` is the measurement that says so. The swap landed as PR #1165 → squash
`342cf106d1d02716a53326c3081d8257827f28c3`, and the runner prints the head it checked
out in each leg:

```
HEAD is now at 342cf10 ci(staging): the mutation leg reads its row through the document the staging token answers (#1165)
```

So the legs below ran the *new* reader, and the new reader was refused exactly like
the old one:

```
03:24:32.996Z  baseline row read failed (rc=1) service=70de07d8-… env=6b5f27a3-… :: unconditional drop overloadRailway API request failed with HTTP 503 Service Unavailable
03:24:48.614Z  baseline row read failed (rc=1) service=70de07d8-… env=6b5f27a3-… :: unconditional drop overloadRailway API request failed with HTTP 503 Service Unavailable
03:25:04.277Z  baseline row read failed (rc=1) service=70de07d8-… env=6b5f27a3-… :: unconditional drop overloadRailway API request failed with HTTP 503 Service Unavailable
##[error]could not read the pre-mutation backend/staging deployment row; refusing to guess at 'new row'
##[error]Process completed with exit 1.
```

Three refusals per leg × three legs — `138193544184` (backend), `138193544286`
(frontend-web), `138193544188` (frontend-admin), all starting inside one second
(03:24:18/03:24:19/03:24:19Z) — nine refusals in ~36 s per leg, zero `Failed to
fetch`, zero archive, zero upload: the loud guard from Episode 22 did its job and said
*which* read died, and `smoke Staging` (`138193873419`) skipped, so production again
received nothing. **The document was never the variable.**

**The counter-measurement, taken forty seconds later.** Run `45319901941`
(`ci-railway-token-class.yml`, same head `342cf106d…`, conclusion success), job
`138195671108`:

```
03:31:15.0331185Z PROBE_CELL baseline=ok row=2df11e51 status=SUCCESS
```

`row=2df11e51` is staging's own latest deployment, so that cell read the same
environment the leg had just failed to read. I checked the two calls are the same
call rather than assuming it:

| | release `deploy Staging` leg | probe `compare` job |
| --- | --- | --- |
| GraphQL document | `DOC_ROW='query($s:String!,$e:String!){ serviceInstance(serviceId:$s, environmentId:$e){ latestDeployment{ id createdAt status meta } } }'` | byte-identical string in `scripts/ci/f2-token-probe.sh:91` |
| flags | `railway api "$DOC_ROW" --compact --allow-errors --var s=… --var e=…` | `api "$doc" --compact --allow-errors --var …` (`:159`) |
| CLI | `@railway/cli@5.40.1` (`release.yml:397`) | `PROBE_RAILWAY_VERSION: 5.40.1`, printed 28× in the log |
| credential | `secrets.RAILWAY_TOKEN_STAGING` (`release.yml:401`) | `secrets.RAILWAY_TOKEN_STAGING` (`ci-railway-token-class.yml`, "cli transport - staging project token") |
| ids | service `70de07d8-…`, env `6b5f27a3-…` | `STAGING_ENV_ID` default `6b5f27a3-…` |
| runner | `ubuntu-latest` | `ubuntu-latest` |
| **result** | **HTTP 503 `unconditional drop overload`, 9/9** | **`baseline=ok row=2df11e51 status=SUCCESS`** |

Everything I can control is equal. What is not equal is visible in the logs: the
release job's action env blocks carry two workflow-level variables
(`release.yml:63` and `:67`) that appear **nowhere** in the probe log —

```
03:24:20.391Z   RAILWAY_PROJECT: e7dca861-3667-4d9a-8090-6d2f4d179ec2
03:24:20.391Z   RAILWAY_HTTP_TIMEOUT: 600
```

— and the release train issues three of these calls simultaneously while the probe
issues one at a time. `unconditional drop overload` is a load-shedding sentence, so
concurrency is a suspect, and `RAILWAY_HTTP_TIMEOUT: 600` (set so the 110 MB
frontend-web archive can upload) plausibly changes how the CLI's HTTP client shapes
the request. Those are the two remaining candidate variables; this episode does not
pick between them, because picking requires changing one at a time in a runner, which
is what the fix does.

**Why the obvious fix is not available.** Deleting the two vars job-wide would break
the things that need them: `scripts/ci/railway-root-shape.sh:47,55` fails without
`RAILWAY_PROJECT` (it feeds `--var "p=$RAILWAY_PROJECT"`), and the 600 s timeout is
the reason `railway up` can push frontend-web at all (the comment at `release.yml:64-66`).
So the strip has to be scoped to the read, not applied to the job.

**The fix in this PR — make the leg itself the experiment.** One change that
discriminates without confounding:

1. **Shape-alternating reads.** `latest_row_api` takes a shape; `baseline_row_id`
   uses the job's own environment (`inherited`) on attempt 1 and
   `env -u RAILWAY_PROJECT -u RAILWAY_HTTP_TIMEOUT railway` from attempt 2, and
   `lookup` polls in whichever shape answered. The leg prints
   `row reads run under command shape: inherited|stripped`, so the train log states
   which shape the edge accepts — the question this episode could only ask.
2. **The mutation fires anyway.** A refused baseline no longer aborts the leg. The
   decision rule is frozen and unchanged; reading its code is what licenses an empty
   baseline — `mine()` skips only `if baseline_id and r.get("id") == baseline_id`, so
   with no id nothing is skipped and nothing is guessed; `_predates()` returns False
   when `since_sec` is empty, and the leg always supplies a post-mutation cutoff, so
   a pre-existing row still cannot masquerade as the new one. Two new `cell()` cases
   pin that behaviour.
3. **A refusal after the mutation is its own verdict.** If the post-mutation read is
   refused the leg ends `read-refused`, red, with
   `could not read the deployment row after the mutation (command shape: X); the
   mutation was accepted and this leg cannot say what it did` — never a false green,
   never a silent `no-new-row`.
4. **`deploy-staging.strategy.max-parallel: 1`.** Removes the concurrency confound,
   so if the stripped shape answers there is only one explanation left. Uploads are
   unaffected (the other jobs keep their own strategies), and the three legs run in
   ~3× the wall time — acceptable for a lane that currently deploys nothing.

Firing the mutation despite a blind read is also the only way to reach the **write
cell under release-job conditions**, which has never been measured: the 2026-11-23
14:27Z probe (`project-token-can-deploy`) proved the staging token *can* deploy from a
probe job; nothing has yet proved what the same mutation does inside a release leg.

**Verification.** `scripts/ci/test-staging-deploy-watch.sh` now runs 171 checks, all
green, red-first at 30 before the script changed. Six mutants each reddened the cells
they should (9/3/3/4/6/16 checks) and every restore was asserted byte-identical by
sha256. Four sibling Railway suites pass. The upload path is pinned untouched: a new
source check asserts `env -u …` never wraps `railway up` (count 0) and appears at
least twice (the two read paths), plus the `env-shape` leg — stub refuses the inherited
shape with the real 503 sentence, leg goes red-but-fired, exactly one
`row read failed`, zero `kind=lookup shape=inherited timeout=`.

**What the next train can say.**
- *stripped answers* → staging receives the commit; the variable is the release job's
  env, and the follow-up is to stop inheriting those vars for the read permanently.
- *both shapes refuse* → the variable is the job itself (the edge, the parallelism,
  or something in the release environment not printed in the log), staging still
  needs owner-side promotion, and I hand over the owner-run `railway up` command.
- Either way the mutation attempt is now on the record, which is the cell this arc has
  never been able to read.

**Served as I write this** (staging project tokens, `serviceInstance.latestDeployment`,
read at 03:31Z): development `342cf106d1…` on all three services; staging still
`0329a903a5…` — no leg has replaced it since the 2026-11-23 14:29Z promotion;
production `e43c64557b…` backend, `f3407986d0…` frontend-web, `528382b26a…`
frontend-admin.

**There are now five things that can kill a `deploy Staging` leg**, and the log says
which in its own words: ~1,050 s with nine `Failed to fetch` = F2; under 25 s and
*nothing* printed = the Episode 22 silent abort; under 25 s printing
`could not read the pre-mutation … row` with no HTTP line = a reader that exits
non-zero; under 25 s printing `HTTP 503 … unconditional drop overload` = the edge
dropping the read **in this job shape** (Episodes 23 and 24); under 25 s printing
`could not read the deployment row after the mutation` = the write was accepted and
the leg is blind afterwards — this episode's `read-refused`.

## Episode 25 — 2026-11-24 05:10-05:50Z: F2 was a variable name — the CLI reads `RAILWAY_ENV` as its OWN internal API stage

**What this episode establishes.** Twenty-three episodes asked what makes
`railway up`, `railway api` and `railway status` refuse inside a `deploy Staging` leg
and answer outside it. The answer is one environment variable that this repo exported
into those legs and nowhere else:

```
RAILWAY_ENV: staging            # release.yml:403 (deploy-staging), :458 (smoke-staging)
RAILWAY_ENV: ${{ inputs.environment }}   # ops-railway-upload.yml:115, the manual lane
```

`RAILWAY_ENV` is **not** "my environment is called staging" to the Railway CLI. It is
the CLI's own internal API-stage selector, and one value of it moves the GraphQL host.
Measured 2026-11-24 against the pinned `@railway/cli@5.40.1` with a dead proxy, so the
CLI prints the URL it chose without a request ever leaving the machine:

```
$ env HTTPS_PROXY=http://127.0.0.1:9 RAILWAY_ENV=staging railway api 'query($p:String!){ project(id:$p){ id } }' --var p=…
error sending request for url (https://backboard.railway-staging.com/graphql/v2)

$ env HTTPS_PROXY=http://127.0.0.1:9 railway api 'query($p:String!){ project(id:$p){ id } }' --var p=…
error sending request for url (https://backboard.railway.com/graphql/v2)
```

Without the proxy the redirected host answers, and its answer is not JSON:

```
unconditional drop overloadRailway API request failed with HTTP 503 Service Unavailable
```

which is the sentence Episode 23 and Episode 24 recorded from the legs, verbatim
(`… :: unconditional drop overloadRailway API request failed with HTTP 503 Service
Unavailable`). And a command whose whole job is to *fetch and decode* a body from that
host, given the same variable, prints the F2 sentence itself:

```
$ env RAILWAY_ENV=staging railway whoami
Failed to fetch: error decoding response body          <-- F2, from a command with no document,
                                                          no ids, no archive, no upload
$ env railway whoami
Unauthorized. Please check that your RAILWAY_TOKEN is valid …   <-- the real API, answering
```

So the two signatures that this file spent eight episodes separating — F2's
`error decoding response body` and the legs' `HTTP 503 unconditional drop overload` —
are the **same fault at two layers**: the 503 is what `backboard.railway-staging.com`
sends, and "expected value at line 1 column 1" is what the CLI says when it tries to
JSON-parse that body. Nine ladder attempts against an internal Railway stage is nine
attempts that were never going to reach the API the credential belongs to.

**The value sweep, and what it exonerates.** Same document (`project(id:)`), same
binary, no credential at all (`RAILWAY_TOKEN=`), only `RAILWAY_ENV` varying — the
marker of every row below is whether the *real* API answered (`Not Authorized` is an
answer; the internal stage produces a 503 instead):

| `RAILWAY_ENV` | result |
| --- | --- |
| unset | GraphQL answer (real API) |
| `development` | GraphQL answer |
| `production` | GraphQL answer |
| `preview`, `dev`→see note, `prod`, `test`, `zzz`, `staging-Old`, `production-staging`, `""` | GraphQL answer |
| **`staging`** | **`unconditional drop overload` / HTTP 503** |
| **`STAGING`** | **same refusal — the match is case-insensitive** |

Note: `dev` is redirected too (with the proxy dead it printed no request URL because
the CLI short-circuits on that stage before the transport), and `staging-Old` — the
decoy environment in this very project — is *not* redirected, which is the proof that
this is not the CLI resolving my environment name. Three further controls, all
measured rather than assumed:

1. **The document is irrelevant.** `project(id:)`, the leg's
   `serviceInstance(serviceId, environmentId){ latestDeployment }`, and `whoami`'s own
   call all refuse identically under the var. Episode 23's "the edge drops *that*
   document" is retired.
2. **The ids are irrelevant.** Setting `RAILWAY_ENVIRONMENT_ID` to staging's real id,
   or aiming `--var p=` at an all-zero project id, changes nothing.
3. **`RAILWAY_API_URL` is not the lever.** Overriding it does not rescue the call —
   and the override cell is void anyway: with a dead `RAILWAY_API_URL` and the var
   unset the CLI still answered like the default host, so 5.40.1 does not read that
   variable. Do not "fix" this by pointing the CLI somewhere.

**Which readings this retires, in order.**

- *F2 is a time window on Railway's edge* (Episodes 9-21). Replaced: it is a host
  choice, and the window that made the sentence come and go is the availability of
  Railway's internal staging backboard, which no amount of client-side backoff spans.
  The retry ladder of Episode 17 is therefore not wrong, just aimed at the wrong wall —
  and it must stay for the dev legs' genuinely transient refusals.
- *The staging credential / token class cannot read the deployment graph*
  (Episode 21's controls, `docs/ops/railway-f2-token-probe.md`'s CLASS detour, and
  `docs/ops/admin-console-production-errors-2026-11-20.md`'s "the refusal follows the
  staging credential"). Replaced by the workflow line above: that lane derived
  `RAILWAY_ENV` from `inputs.environment`, so `environment=production` passed the
  pre-flight at 12:26:29Z and `environment=staging` refused it six times at 13:51Z and
  13:59Z **with the same CLI, same runner image, same document** — the asymmetry the
  file documented as "only production legs of this lane have ever worked" is exactly
  the one value that redirects. Corrected in place in that file.
- *The two remaining candidates are command shape (`RAILWAY_PROJECT` +
  `RAILWAY_HTTP_TIMEOUT`) and leg parallelism* (Episode 24). Both falsified by the
  train that carried that episode's experiment, `45328377363` (head `85f91969b5`): the
  leg ran alone under `max-parallel: 1`, asked in **both** shapes, and all three
  refused — `inherited` once, `stripped` twice — and then the mutation fired and was
  refused the same way (`mutation verdict: body-undecodable (exit 1) under command
  shape: stripped`). Locally the redirect happens with neither var set, which is why
  shape could never have mattered.
- *A document measured answering in a probe job is not licensed for a release leg
  because of the job shape* (Episode 24's closing rule, restated in the matrix). The
  observation stood; the explanation did not. What differs between the release legs and
  the probe jobs is that the probe workflows never export `RAILWAY_ENV` at all — which
  is also why `ci-railway-token-class.yml`'s write cell could deploy staging at 14:27Z
  on 2026-11-23 while no release leg ever could.

**The fix — the name was the bug, so the name is the fix.** One change, applied where
the CLI is reached:

1. **`RAILWAY_ENV` → `RAILWAY_ENV_NAME`** for this repo's own variable, in
   `scripts/ci/railway-deploy.sh`, `railway-root-shape.sh`, `railway-smoke.sh`, the six
   `env:` blocks of `release.yml`, the manual lane `ops-railway-upload.yml`, and every
   test that feeds the leg. The environment is addressed by **flag**
   (`--environment "$RAILWAY_ENV_NAME"`), which is where the CLI actually reads it.
2. **`unset RAILWAY_ENV`** in the two scripts that call `railway api`/`railway up`, as
   the belt: a caller that still exports the old name cannot route the leg.
   `railway-root-shape.sh` needs it most — it calls `railway api` with **no**
   `--environment`, so an inherited `RAILWAY_ENV` was the only thing deciding its host.
3. **A leg configured only the old way refuses loudly** (`required:
   RAILWAY_ENV_NAME`) instead of silently talking to Railway's internal stage. This is
   the property that makes the rename safe to land: no workflow can regress by
   forgetting one line.
4. **`scripts/ci/test-railway-env-name.sh`, wired into `ci.yml`'s Railway test lane** —
   17 checks: the stub CLI records for every call whether `RAILWAY_ENV` was in its
   environment (never the token), so the gate fails on *inheritance*, plus argv checks
   that `--environment staging` still reaches `railway up`, the refuse-without-the-name
   cells for both CLI-calling scripts, and two repo-wide scans that no workflow exports
   the poisoned key. Comment lines are exempt from the scans on purpose: the verbatim
   old error in `ops-railway-upload.yml:112` is evidence, and a gate that punishes
   quoting history gets its history deleted to go green.

Kept, with its purpose corrected: the shape-alternating reader and the fire-anyway
mutation from Episode 24 stay in `railway-deploy.sh`. The alternation is now a cheap
fallback rather than the experiment, and the mutation-fires-anyway plus
`read-refused` are what let the next train say something true about staging either way.
`deploy-staging` stays `max-parallel: 1` until one train proves the landing, then it can
go back to three at a time. That train ran on 2026-11-29 and both halves of this
"scaffolding" sentence were retired by it: see Episode 27.

**Verification.** The gate was red first — 12/17 checks failing on main `85f91969b5`,
including both inheritance cells — and 17/17 green after. Four mutants, each restored
byte-identical by sha256: deleting `unset RAILWAY_ENV` from the deploy leg reddens 2
checks (mutation and upload inheritance), deleting it from the shape resolver reddens 1,
putting `RAILWAY_ENV: staging` back into `release.yml` reddens 2, and restoring the old
required-variable name reddens 1. Four sibling suites pass untouched: the staging leg
(171 checks), the archive shapes, the retry ladder, the root-shape resolver, the ops
status guard (16 checks) and the token probe (203 checks). `actionlint` is not
installed on this machine, so the workflow lint lane runs unverified locally and is
CI's to judge.

**What the next train can say.** Staging legs now address the API the credential
belongs to, so the expected outcome is a baseline read that answers (or an honest empty
page), a mutation that is accepted, and a new row that names the commit. If a decode
refusal survives with the variable gone, this episode's claim is falsified by the train
that carries it — which is how Episodes 23 and 24 were settled, and the gate above is
what makes the difference measurable instead of arguable.
**Answered: it did not survive. See Episode 26 immediately below.**

**Served as I write this** (05:49:16Z, `serviceInstance.latestDeployment`, read-only):
development all three at `85f91969b5` (rows `48f35cfb`/`a66ae88a`/`96381462`, 05:25:19-20Z,
from train `45328377363`); **staging all three still `0329a903a5`** — rows
`2df11e51`/`d7abcc2e`/`6e39f119` from the 2026-11-23 14:29Z promotion, i.e. no CI train
has ever replaced a staging row; production `e43c64557b` backend (row `d4bf7af7`,
11-21 23:32Z), `f3407986d0` frontend-web (row `531cfcdc`, 11-23 12:51Z), `528382b26a`
frontend-admin (row `33254f63`, 11-22 10:55Z).

**The signature ladder, current count: six, and one of them is now explained to the
bottom.** Under ~25 s, printing nothing: Episode 22's name-resolved silent abort.
Under ~25 s printing `could not read the pre-mutation … row` with no HTTP line: a
reader that exits non-zero on its own refusal. `HTTP 503 … unconditional drop
overload`: **the leg exported `RAILWAY_ENV=staging` and is talking to
backboard.railway-staging.com** (Episodes 23, 24 — and this episode). `could not read
the deployment row after the mutation`: the write was accepted and only the read died.
~1,050 s with nine `Failed to fetch: error decoding response body`: the same internal
host, caught by the CLI's JSON parser instead of its status line — F2. `Your trial has
expired`: account state, and it hits the dev legs, not staging.

## Episode 26 — 2026-11-24 06:15-07:00Z: the train that carries Episode 25 is the first train in the retained history to reach production

**Cost to us:** none — this is the settlement. Twenty-five episodes of staging
refusals ended, and the release chain ran end to end: the only such run in the 100
most recent trains of this workflow, which is the whole retained history at the time
of writing.

**Run `45339054031`**, push-triggered on `e078dc00b9…` (the squash that landed #1167),
gate verdict `proceed` at 06:48:11Z with `at_main_tip: true`. **Every job succeeded.**

**Control, because a green Release has fooled this arc before.** Census over all **100
retained runs** of this workflow, judged from each run's job list rather than its
status: exactly one run has a `success` `smoke Staging` or `deploy Production` job,
and it is this one.

| shape | runs | `smoke Staging` / `deploy Production` |
|---|---|---|
| `45339054031` (`e078dc00b9`) | **1** | both `success` |
| earlier runs whose workflow has those jobs | **83** | present, never `success` |
| older runs predating that workflow shape | **16** | the jobs do not exist |

Four runs in the recent window do conclude `success` at the run level —
`45302407317`, `45193856472`, `45184035823`, `45176930855` — and each of those four is
exactly `1 success (the gate) + 8 skipped`, because their verdict was
`noop_docs_only`. So "the release is green" has never been evidence of a deploy, and
this time it is: **21 jobs, 21 success, 0 skipped**, six staging legs and six
production legs among them. GitHub retains 100 runs of this workflow, so never in
this episode means never in the retained history, not never since the file was first
written.

| step | evidence |
|---|---|
| `deploy Development` x3 | rows `4f073a73`/`cc10c8f2`/`e33861e8`, `SUCCESS` 06:48:39-40Z, `meta.cliMessage=e078dc00b9…` |
| `migrate staging database` | success |
| `deploy Staging (backend)` | row `34936e97-83f9-45fd-9fd7-8b8244ee9cab` `SUCCESS` **06:49:18Z**, `meta.commitHash=e078dc00b9699f396a89d9b58a3524d6a7a3ed3e`, `meta.branch=main`, `meta.reason=deploy` — the first staging row CI has ever written |
| `deploy Staging (frontend-web)` | row `840bfcc6` `SUCCESS` 06:52:31Z, same `commitHash` |
| `deploy Staging (frontend-admin)` | row `b45c7635` `SUCCESS` 06:54:23Z, same `commitHash` |
| `smoke Staging` x3 | success — in the 83 earlier runs that have the job it is never `success` |
| `migrate production database` | success; job log 06:55:44Z `SKIP_APPLY: false`, `DRY_RUN: false` and `production apply is enabled; dry_run=false.`, 06:56:00Z `supabase db push --linked`, 06:56:02Z `Remote database is up to date.` — so the apply really ran against production and found nothing pending (`include_all: false`; every migration in this tree had already been applied by the scoped lanes) |
| `deploy Production` x3 | rows `8ae9763d`/`93e61331`/`1202badf` `SUCCESS` 06:56:20-26Z, `meta.cliMessage=e078dc00b9…` |
| `smoke Production` | success |

Each staging leg took 2-3 minutes, with zero decode refusals, zero retries, zero
`Failed to fetch`, zero `HTTP 503`, zero `unconditional drop overload` and zero
`Your trial has expired` lines in all three logs. Every leg read its baseline, and the
lines are identical in shape across the three — the inherited command answered on the
first attempt, so Episode 24's env-stripped fallback never fired:

```
deploy Staging (backend)         baseline row before the mutation: 2df11e51-6300-4107-80de-1722a50e24ef
                                 row reads run under command shape: inherited
                                 mutation verdict: accepted (exit 0) under command shape: inherited
deploy Staging (frontend-web)    baseline row before the mutation: d7abcc2e-bd8f-462a-bdb9-9980d57804a8
                                 row reads run under command shape: inherited
                                 mutation verdict: accepted (exit 0) under command shape: inherited
deploy Staging (frontend-admin)  baseline row before the mutation: 6e39f119-567c-481c-9b8b-9a9af6e1922e
                                 row reads run under command shape: inherited
                                 mutation verdict: accepted (exit 0) under command shape: inherited
```

Those three baseline ids are the 2026-11-23 14:29Z promotion rows — the last thing
staging had before this train — so the reads that returned them are reads that used to
refuse nine times in a row. That is the cleanest statement of the fix available: the
same inherited command that used to die now succeeds untouched, because the only thing
removed from its environment was the key the CLI owns. The mutation path (`DEPLOY_METHOD=mutation` judged by
`scripts/ci/staging-deploy-watch.py` on the row that names the commit) did exactly what
its 171 checks say it does.

**Outcome read-back, not pipeline read-out.** `GET /api/v1/public/build` on the three
backends — hostnames from `docs/CLAUDE_CODE_DEVELOPMENT_HANDOFF.md:122` and this pack,
never guessed (`api.spotlightng.com` and `staging-api.spotlightng.com` do not resolve):

```
backend-development-502c.up.railway.app  {"commit":"e078dc00b9…","source":"ldflags","started_at":"2026-11-24T06:51:21Z"}
backend-staging-new.up.railway.app       {"commit":"e078dc00b9…","source":"env",   "started_at":"2026-11-24T06:51:56Z"}
backend-production-1b33d.up.railway.app  {"commit":"e078dc00b9…","source":"ldflags","started_at":"2026-11-24T06:59:00Z"}
```

**Reproduction clause.** The claim is falsifiable the same way: re-run a push to `main`
and read the staging rows; if `RAILWAY_ENV` ever comes back into a leg's environment,
`scripts/ci/test-railway-env-name.sh` reddens before the deploy step can reach it, and
the refusal reappears as `HTTP 503 unconditional drop overload` on
`backboard.railway-staging.com`.

**New blast radius for the next operator.** Staging no longer gates production by
accident. Merging to `main` is now a production release: `release.yml` triggers on every
push to `main` and the chain runs to `smoke Production` unless a leg genuinely fails.
A docs-only push still launches a run, but the gate verdict is `noop_docs_only` and every
leg skips, so documentation merges remain harmless — which is why this episode lands as
docs rather than as a cleanup PR that would redeploy three production services to
byte-identical app code.

**Scaffolding still standing, deliberately.** `deploy-staging.strategy.max-parallel: 1`
and the shape-alternating fallback reader in `scripts/ci/railway-deploy.sh` are both
provably unnecessary now, and neither is harmful. They ride the next code-bearing PR
instead of costing a production deploy on their own. That PR arrived on 2026-11-29; it is
the section below.

## Episode 27 — 2026-11-29: the two pieces of scaffolding come off, on the train that no longer needs them

Episode 26 deferred the removal to "the next code-bearing PR" because deleting a
`release.yml` line is never docs-only: `release.yml` has no `paths-ignore`, so any push to
`main` launches a real train and, with staging now unblocked, that train reaches
production. This PR is code-bearing for exactly that reason. It changes four files, none
of them application source, and the app tree it deploys is byte-for-byte the tree already
in production; what the train proves is the leg mechanics themselves.

**What came off.**

1. `deploy-staging.strategy.max-parallel: 1`. Added in Episode 24 to remove the
   concurrency confound from an experiment. Episode 25 moved the explanation to the
   `RAILWAY_ENV` redirect, and the concurrency question had in fact been answered earlier:
   run `44329801870` refused 4-for-4 with the whole matrix serialized, so serialising was
   never a protection. The cost is measured, not guessed, in the train below.
2. The shape-alternating row reader. `latest_row_api` used to be asked under the release
   job's own environment first (`inherited`) and then, from attempt 2, with
   `env -u RAILWAY_PROJECT -u RAILWAY_HTTP_TIMEOUT` (`stripped`), and the leg printed
   `row reads run under command shape: X` to record which shape answered. Both shapes are
   now one plain `railway api` call, and the printing is gone. Since Episode 25 neither
   shape carries information, so what was left was a second code path that the release
   depended on and no scenario owned.

**The train that made the call.** `46300481353`, head `6dc3727a5`, 22 jobs, every one
`success`, verdict `proceed development=shipped staging=shipped production=shipped`, read
again from the run's job table while this section was written (`started_at` /
`completed_at`, not the camelCase fields `gh run view --json` prints, which return empty
from the jobs endpoint):

| legs | started | finished | shape of execution |
| --- | --- | --- | --- |
| deploy Development x3 | 19:57:59, 19:58:00, 19:58:00 | last at 20:01:10 | concurrent, ~3.2 min total |
| deploy Staging x3 | 19:58:59, 20:02:11, 20:03:20 | 20:02:09, 20:03:16, 20:05:36 | **serialized, 6 min 37 s span** |
| deploy Production x3 | 20:06:42 all three | last at 20:09:36 | concurrent, ~2.9 min total |

Three staging legs that never overlapped took 397 s; the same three durations run
concurrently would take about 190 s, the longest leg. That is the ~3.5 minutes the control
was buying nothing, and it is the only behaviour this PR changes for the release.

The same train says the second reader shape was already dead code. Each of the three
staging job logs (jobs `141474739010`, `141474739017`, `141474739025`) prints
`row reads run under command shape: inherited` exactly once, then
`mutation verdict: accepted`, and contains zero `shape=stripped` lines: the first ask
answered, so on this train the stripped re-ask never fired at all. Since Episode 25
removed the redirect it has had no hypothesis to test, and deleting it removes a path, not
a behaviour. Whether any leg between 2026-11-24 and this train fell back to the stripped
shape is a log census nobody has run; it does not affect the removal, because the shape it
would have used is the one the reads are aimed with now.

**What is deliberately unchanged.** The mutation is still the deploy mechanism; the leg is
still judged by `scripts/ci/staging-deploy-watch.py` on the Deployment row that names the
full 40-hex commit, never on the mutation's `true`; the `STARTED_AT` cutoff is still taken
after the baseline read and before the mutation; a baseline read that fails is still
evidence, not a gate, so the mutation fires anyway; a leg that cannot read the rows after
the mutation still ends red under its own name `read-refused` rather than borrowing
`mutation-is-noop`; the retry ladders and `unset RAILWAY_ENV` stay; and the staging
environment id, the three service ids and the `staging-Old` decoy guard are untouched.

**Verification.** `scripts/ci/test-staging-deploy-watch.sh` is the durable statement: 172
checks, exit 0 (171 before this PR; the scenario formerly called `env-shape` is now
`env-refused`, which pins the same red outcome without the second path), 16 leg scenarios
with 7 exiting 0 and 9 exiting 1. Three mutants, each restored byte-identical by sha256,
each reddening exactly the pin it targets: re-adding `max-parallel: 1` as a real setting
fails 1 check, re-adding an `env -u` strip fails 1, and re-adding a second
`mutate_deploy 2>&1` call site fails 2 (the call-site count and the cutoff-ordering pin
that reads the same branch). The max-parallel pin ignores comment lines on purpose, since
the note that justifies removing it names the key it forbids. All ten `scripts/ci/test-*.sh`
suites pass, and `release.yml` still parses with `fail-fast: false`, the three
`service_id` entries, `DEPLOY_METHOD: mutation` and the staging environment id present.

**Reproduction clause.** Falsifiable from the next train's log in two lines: the three
`deploy Staging (…)` legs must start inside the same minute, and neither
`command shape` nor `row reads run under command shape` may appear anywhere in them. If
they serialize again, the setting came back; if the phrase comes back, so did the second
reader path.

## Episode 28 — 2026-11-29 23:08Z: the train that carries Episode 27 satisfies its clause, 22 jobs green to production

PR #1203 merged at 22:23:52Z as squash `5a4e75b69f28b6688163e60765060426616b80d1`, and its
train `46317557844` closed at 23:08:07Z `completed / success` with **22 jobs and 22
`success`**. Both halves of the clause above hold, and nothing else in the release chain
behaved differently.

**Clause 1 — concurrency.** The three staging legs started 1 second apart and the whole
staging block took 98 s of wall clock:

| leg | job | started | finished | baseline row | row that names the commit |
| --- | --- | --- | --- | --- | --- |
| frontend-web | `141528962548` | 23:02:04Z | 23:03:36Z | `81e31c73` | `6bde5b0c` |
| backend | `141528962531` | 23:02:05Z | 23:02:52Z | `d2d41992` | `1a364532` |
| frontend-admin | `141528962543` | 23:02:05Z | 23:03:42Z | `cae66468` | `bc2e274f` |

The same three legs on train `46300481353` occupied a 397 s span without ever overlapping —
391 s of leg work in line for a 98 s block. Episode 27 predicted about 3.5 min saved from the
leg durations alone, and the measured saving is the same thing: the two legs that used to
wait for their turn.

**Clause 2 — no shape vocabulary.** Each leg's full log (15.8–16.6 KB, pulled only after its
`status` flipped to `completed`) contains zero `command shape`, zero
`row reads run under` and zero `shape=stripped` lines. One plain `railway api` call is what
ran. The same is true of the three `deploy Production (…)` logs (`deployed
5a4e75b69f28b668…` in each, zero shape lines), so the phrase is gone from the whole chain,
not just from staging.

**F2 did not come back with concurrency.** Across all three legs: 0 `Failed to fetch`, 0
`error decoding response body`, 0 `Retrying in`. Each leg printed `mutation verdict:
accepted` and then a watch row `SUCCESS 5a4e75b69f28b6688163e60765060426616b80d1 mine`, and
each named the baseline row it deliberately excluded. The fear that the parallelism itself
was a confound (Episode 24's reason for `max-parallel: 1`) is now closed by a positive
result: three simultaneous mutation legs, every row read answered, zero refusals.

**The cascade the blast-radius model predicts.** `migrate staging database` green
23:01:31→23:02:01Z; three `smoke Staging` green 23:03:45→23:03:57Z; `migrate production
database` green 23:04:02→23:04:32Z answering `Remote database is up to date.`; three `deploy
Production (…)` created together at 23:04:37Z and finished 23:05:28 / 23:07:29 / 23:07:40Z;
three `smoke Production` green 23:07:42→23:07:55Z, printing `serving
5a4e75b69f28b668…` for the backend and `PASS: frontend-web/production` and
`PASS: frontend-admin/production`. `release outcome (per environment)` (job `141530751039`)
then printed the one line that is the record: `5a4e75b69 verdict=proceed
development=shipped staging=shipped production=shipped`.

**Independent read-back at 23:08:42Z**, `/api/v1/public/build`:

| host | commit | source | container started |
| --- | --- | --- | --- |
| backend-development-502c | `5a4e75b69f28b668…` | ldflags | 23:04:21Z |
| backend-staging-new | `5a4e75b69f28b668…` | env | 23:02:41Z |
| backend-production-1b33d | `5a4e75b69f28b668…` | ldflags | 23:07:21Z |
| www.spotlightng.com | `5a4e75b69f28b668…` | ldflags | 23:07:21Z |

**Cost of a merge, measured.** 44 m 15 s from merge (22:23:52Z) to the outcome line
(23:08:07Z), of which 37 m 36 s was the gate — the `release gate` job ran 22:24:41Z to
23:01:28Z waiting on `integration-verify` run `46317557818`, itself 37 m 10 s
(22:23:55Z → `success` 23:01:05Z). The whole deploy chain after the handover took 6 m 39 s.
So when a release feels slow, the gate is the only variable worth optimizing — the deploys
themselves are now under 7 minutes.

**Supersession corollary.** `da4ce0006` (#1202, the wallet DVA fix) is `5a4e75b69`'s parent
and its own train read `verdict=superseded`, so its code reached all three environments on
*this* train. Answering "was X deployed?" from X's own train is therefore wrong twice over:
a superseded train pauses the rollout without cancelling the content, and the successor tip
carries it.

**Method trap worth keeping.** Fetching a job log while that job is `in_progress` can return
a 215-byte body with no error at all, and an absence grep over it prints `0` — which is
exactly how a passing acceptance test is invented. Gate on `status == completed`, and print
`wc -c` next to every absence count: a real staging leg log is ~16 KB.

**Still not censused.** Whether any leg between 2026-11-24 and this train fell back to the
`stripped` shape remains unread; the census would only date the death of a path that no
train since Episode 25 has needed. With this section the F2 arc has no open item: root cause
(Episode 25), fix (Episode 25), first green production train (Episode 26), scaffolding
removed (Episode 27), scaffolding's removal confirmed live end to end (this episode).
