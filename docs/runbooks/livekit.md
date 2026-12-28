# Runbook: self-hosted LiveKit (live classes, and later calls)

Decisions: ADR-PR789. Reference server config: `infra/livekit/`.

## What runs where

```
 mobile / web client ──wss:443──▶ reverse proxy ──▶ LiveKit :7880   (signalling)
        │                                              │
        └──── UDP 7882 / TCP 7881 / TURN 3478+5349 ───▶ LiveKit  (media)   ◀── Redis (rooms across nodes)

 backend (Railway) ── HTTPS ──▶ LiveKit server API    (create/close rooms, health)
 LiveKit ── HTTPS signed webhook ──▶ backend  POST /api/v1/webhooks/livekit
```

The backend never touches media. It mints short-lived join tokens, creates and closes rooms and
receives events. **The media path needs a host that accepts inbound client traffic.** Railway has no UDP
ingress, so a LiveKit node there is reachable over ICE/TCP through a Railway TCP proxy only — which does
carry audio and video, and was measured doing it on 2026-12-12 (see "Railway deployment" below). A Linux VM
with a public IP can additionally offer ICE/UDP and TURN; UDP is what gives acceptable quality on lossy
links, and a TCP-only node has no such option.

Where the server actually is, measured 2026-12-07: staging and production both hold `LIVEKIT_URL`,
`LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` for a **hosted LiveKit Cloud project** (same key in both),
which has its own media ingress, so nothing needs a VM to work. `development` holds no `LIVEKIT_*`
variables at all. `FEATURE_LIVEKIT_ENABLED` is **unset in all three environments**, so every LiveKit
path is currently dormant: the call rail and the consult engine refuse media with 503 and academy live
classes run on the previous provider. Setting that one variable per environment is what turns this
feature on, and it is a deploy, not a config edit — do it after step 8 below passes for that server.

## Environment (backend, on Railway)

| Variable | Value | Notes |
|---|---|---|
| `FEATURE_LIVEKIT_ENABLED` | `true` | off = previous provider, untouched |
| `LIVEKIT_URL` | `wss://rtc.example.com` | `wss://` required outside development |
| `LIVEKIT_API_KEY` | key name | same as the server's key |
| `LIVEKIT_API_SECRET` | ≥ 32 random chars | server-side only; never returned or logged |
| `LIVEKIT_TOKEN_TTL_SECONDS` | `600` | 1–21600. A token only has to be valid when the client connects |

A half-set or invalid configuration does **not** crash the backend: it logs
`[livekit][ALERT] ... NOT available` and live rooms keep using the previous provider.

## Server (LiveKit host)

1. Provision a VM with a public IPv4. Open: `443/tcp` (reverse proxy → 7880), `7881/tcp`,
   `7882/udp`, `3478/udp`, `5349/tcp`. Keep `7880`, `6789` (metrics) and Redis private.
2. DNS: `rtc.example.com` (signalling) and `turn.example.com` (TURN) → the VM.
3. TLS: terminate `wss://` at the reverse proxy; give TURN a certificate (`infra/livekit/livekit.yaml`).
4. `cd infra/livekit && cp .env.example .env`; set an **exact** image tag you tested, the key name
   and `openssl rand -base64 48 | tr -d '\n'` for the secret. Edit `webhook.api_key` and
   `webhook.urls` in `livekit.yaml`. `docker compose up -d`.
5. Put the same key/secret into Railway and set `FEATURE_LIVEKIT_ENABLED=true`.

`room.auto_create: false` is deliberate: rooms exist only because the backend created them, so a
token can never create one. The backend re-creates a room on rejoin (idempotent), so the empty-room
timeout cannot strand a live class.

## Railway deployment (signalling + media over ICE/TCP) — measured 2026-12-12

Railway project `remarkable-determination` (`e0b75c1d-6e61-4cae-bf80-9db652d0883e`), environment
`production`, already holds a complete self-hosted LiveKit: services **LiveKit**, **Redis** and **Egress**,
deployed 2026-10-15 and `RUNNING` when measured, region `ams`, hobby plan, one replica. **Nothing in the
backend points at it yet** — see "Where the server actually is" above.

| What | Where |
|---|---|
| Signalling + room API | `wss://livekit-production-b799.up.railway.app` (container `PORT=7880`) |
| Media (ICE/TCP only) | TCP proxy `yamabiko.proxy.rlwy.net:12828` → container port `7881` |
| Node credentials | key `22zqxqxn3mdvt7yr558f2921`; the secret lives in that service's Railway Variables and is deliberately not copied into this repo |
| Rooms across replicas | Redis `redis.railway.internal:6379` (service **Redis**, `redis:8.2`, persisted volume) |
| Recording egress | service **Egress** (`livekit/egress`, private, no domain), `LIVEKIT_WS_URL` = the signalling URL, S3 target = the project bucket `livekit-egress` |

The image comes from [gridalpha/livekit-railway](https://github.com/gridalpha/livekit-railway)
(`server/Dockerfile` over `livekit/livekit-server:latest`). Its `server/entrypoint.sh` is what makes the
media path work on a host without UDP, and it is worth reading before this shape is copied anywhere else:
Railway maps a **random public port** onto a **fixed container port**, while LiveKit advertises the same
port it binds — so the entrypoint binds ICE/TCP on the public port number, bridges the container port onto
it with `socat` (dialling the container's own interface address, never `127.0.0.1`, or pion's TCP mux
mis-pairs the connection), advertises the proxy's resolved IPv4 as `rtc.node_ip`, and sets `rtc.force_tcp`
so clients are never handed a UDP candidate that cannot work. Everything is re-derived at boot, so a
regenerated proxy port heals on the next deploy. **`latest` floats**; pin the tag before real classes run
here.

Measured from this machine on 2026-12-12:

- Step 8 below, green: `LIVEKIT_TEST_URL=wss://livekit-production-b799.up.railway.app` plus that server's
  key/secret → `ok` for `./internal/calls/`, `./internal/app/`, `./internal/connect/live/` and
  `./internal/health/consultengine/` (13.7 s / 9.3 s / 4.0 s / 4.9 s). The server's own log shows the rooms
  this code names — `consult-tele-*`, `consult-vet-*`, `call-pharmacy-*`, `call-lab-*`, `academy-live-*` —
  created and deleted again.
- `GET /` → `200 OK`; `/rtc/validate` → `401 no permissions to access the room`. Alive, and token-gated.
- **A real browser published and received video through it.** livekit-client 2.26.3 in Chromium, two `Room`
  objects, a 320×240 `canvas.captureStream(15)` track: publisher `outbound-rtp` 37 frames encoded;
  subscriber `TrackSubscribed` → `inbound-rtp` 9 frames decoded with **0 packets lost**, the `<video>`
  element at 320×240 with `currentTime` advancing; a reliable data-channel message round-tripped. Both peer
  connections selected the same remote candidate — **`66.33.22.235:12828/tcp`**, the TCP proxy's address,
  which is `yamabiko.proxy.rlwy.net` — so the media did ride ICE/TCP. RTT 0.20–0.25 s to `ams`.

Three ways this server differs from the reference config in `infra/livekit/`, all of them matter before
anything real runs on it:

- `room.auto_create` is **true** (the entrypoint's default), so any valid token can create its room — the
  opposite of the deliberate `false` documented above.
- `LIVEKIT_WEBHOOK_URLS` is unset, so `POST /api/v1/webhooks/livekit` receives nothing from this host.
- No UDP path and no TURN: quality is TCP-bound, and a participant on a network that blocks TCP WebRTC has
  no fallback. `docs/runbooks/livekit.md` "Known limits" still applies.

Moving the backend onto it is four variables in the Railway environment that should use it — `LIVEKIT_URL`,
`LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` (the pair already on the LiveKit service) and
`FEATURE_LIVEKIT_ENABLED=true` — followed by a deploy. Staging and production hold a **different** server's
pair (the hosted LiveKit Cloud project), so this is a switch, not a fix: pick one server per environment,
and note that redeploying the SFU drops every call in progress.

## Render deployment (signalling + room API — no media)

Render can host the SFU's **signalling and room API** tier. It cannot host the media path, and that is
a property of the two platforms' own documentation, not a configuration mistake:

| Fact | Source |
|---|---|
| "Render forwards inbound traffic to only **one HTTP port** per web service. However, your web service **can bind to additional ports to receive traffic over your private network**." | render.com/docs/web-services |
| "Render's load balancer **terminates SSL** for inbound HTTPS requests, then forwards those requests to your web service over HTTP." | render.com/docs/web-services |
| LiveKit's signalling port 7880 is listed as *not* exposed to clients; the client-facing ports are **ICE/UDP 50000-60000**, **ICE/TCP 7881** and optionally TURN 3478/5349 — all marked "yes" (exposed) | docs.livekit.io/transport/self-hosting/ports-firewall |
| "The default expected port is `10000`"; a service may bind another port, and Render detects it | render.com/docs/web-services |

So on Render: room create/close and join-token minting work, and `wss://<service>.onrender.com` is the
client signalling URL. Audio/video does not, because the ICE ports are not publicly reachable and there
is no public UDP ingress. Media therefore still belongs to the hosted LiveKit Cloud project that
staging and production already use, or to a VM with UDP ingress.

What is in the repo for this path:

- `infra/livekit/Dockerfile` — the pinned `livekit/livekit-server:v1.9.1` image plus
  `infra/livekit/livekit.render.yaml` (binds `0.0.0.0:7880`, single node, no Redis, `auto_create:false`).
- `render.yaml` — a `spotlight-livekit` web service (`runtime: docker`, `plan: standard`, `region: ohio`,
  `PORT=7880`, `LIVEKIT_KEYS` supplied at apply time, `autoDeploy: false`).
- `scripts/deploy-render-livekit.sh` — one-shot API path (create or reuse the service, replace its env
  vars, trigger the deploy, wait for `live`, print the URL). It needs `RENDER_API_KEY` from the
  environment; **no Render credential exists in this repository**, so this is an owner-run command:

  ```sh
  RENDER_API_KEY=<key> scripts/deploy-render-livekit.sh
  ```

  The key/secret pair lives in `infra/livekit/.env.render` (gitignored). The **same** pair must be set
  on the backend (`LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET`) or it cannot mint join tokens.

Local verification of the exact Render artifact (same Dockerfile, same config) — built and booted on
this machine against the production LiveKit client:

```sh
cd backend
LIVEKIT_TEST_URL=http://localhost:7890 LIVEKIT_TEST_API_KEY=<key> LIVEKIT_TEST_API_SECRET=<secret> \
  go test -count=1 -run TestLiveSFU ./internal/calls/ ./internal/app/ ./internal/connect/live/ ./internal/health/consultengine/
```

## Verify (do this on staging before enabling anywhere real)

1. `GET /api/v1/admin/rtc/livekit` (needs `audit.logs.view`) → `reachable: true`. If `false`, the
   `error` says whether it is the network or the credentials (the secret is scrubbed from it).
2. Start a class (`POST .../academy/admin/live/sessions/{id}/start`): the room appears in the status
   `rooms` count.
3. Join twice (host + attendee). Response has `token` and `rtc.url`. Decode the token (jwt.io):
   `video.room` is `academy-live-<session id>`; the attendee has `canPublish:false`.
4. From a real device on mobile data and on office Wi-Fi, connect with the LiveKit CLI:
   `lk room join` (see `lk room join --help` for your CLI version); confirm media flows, and repeat
   with the client forced onto the TURN relay to prove the relay path works.
5. End the class: everyone is disconnected and the room disappears.
6. In the LiveKit logs confirm the webhook deliveries returned 200. A `401` means the key/secret
   differ between server and backend, or a proxy altered the body.
7. Load test before launch: `lk load-test --url ... --room load --video-publishers 5 --subscribers 50`
   from a separate host, and watch CPU, bandwidth and packet loss on the VM.
8. Automated version of steps 2, 3 and 5, against any server you point it at:

   ```sh
   cd backend
   LIVEKIT_TEST_URL=wss://rtc.example.com LIVEKIT_TEST_API_KEY=<key> LIVEKIT_TEST_API_SECRET=<secret> \
     go test -count=1 -timeout 300s -run TestLiveSFU ./internal/calls/ ./internal/app/ ./internal/connect/live/
   ```

   It asks the server whether the room the code named exists and re-verifies every token with
   LiveKit's own parser — the two things a fake SFU cannot prove. Without the three variables each
   test skips, so CI never needs a media server. The helper is `backend/internal/testsupport/livekit_sfu.go`.

### Measured on a real server (2026-12-07)

Against the hosted LiveKit Cloud project that staging and production are configured for, and against
a local `livekit/livekit-server:v1.9.1` container:

- A room appears in `ListRooms` up to ~13 s after `CreateRoom` answers, and disappears a few seconds
  after `DeleteRoom`. The harness polls rather than sleeping; anything that watches room state in
  product code must do the same, because a hosted project is replicated and a single node is not.
- Rooms created and never joined were still listed after ~7 minutes even though `CreateRoom` sends
  `empty_timeout: 300`: on the hosted project the empty-room timer does not appear to run for a room
  that never had a participant. Every `Open` provisions its room, so a party that taps call and leaves
  without joining leaks one room until something closes it — modules end the interaction (trip
  completes, order delivered), a Connect live broadcast closes its room when the host ends it, and
  `Close` is the fix, not the timeout. Do not rely on reaping.
- A single-node container reflects create and delete immediately, so a local pass is necessary but not
  sufficient: run step 8 against the environment's own server too.
- The hosted project answers `ListRooms` from a replicated index and sometimes misses the client's deadline —
  one request timed out and the next call on the same server answered. The harness therefore asks up to
  three times before it calls the server unreachable, and its room wait survives a failed listing instead
  of failing on it (`backend/internal/testsupport/livekit_sfu.go`); a red "not reachable" line means three
  answers were lost, not one.

## Mobile build

LiveKit needs native code, so the app must be built as a development or EAS build (it cannot run in Expo Go;
it already cannot, because of maps and Sentry). After pulling this change: reinstall (`npm ci`), then rebuild the
native app (`npx expo run:android`, `npx expo run:ios`, or an EAS build). An old dev build without the LiveKit
modules opens everything else normally; only the live-class screen reports an error.

Device verification checklist (do this once on a real Android and a real iPhone, on Wi-Fi and on mobile data):
1. Host account: start a class, open the room, tap the camera and mic buttons. The OS asks for camera and
   microphone permission with the text from `app.json`.
2. Learner account on a second device: join. The host's video appears; the participant count is 2.
3. Learner raises a hand: the host sees the name. Learner sends a chat message: it appears on both devices with
   the sender's display name. A message with RTL-override characters shows without them.
4. Turn off Wi-Fi on the learner for 20 seconds: status shows "Reconnecting…", then recovers.
5. Host ends the class: the learner sees "This class has ended." and the room disappears from the status endpoint.
6. Put the learner app in the background for the token lifetime (10 minutes), return, and rejoin: it fetches a
   fresh token rather than reusing the expired one.

`npx expo prebuild` works on both platforms in this repo. Until 2026-12-02 it failed on iOS because a flat
`@xmldom/xmldom` npm override pushed `@expo/plist` past the API it calls, and this runbook recorded that failure
as permanent; PR #1228 scoped the override per consumer and added a required `hygiene` step that rejects an
override outside its consumer's declared range, plus a non-required `mobile (expo prebuild smoke)` lane. Verified
on `a3f958631`: `npx expo prebuild --no-install --clean` exits 0, generates `ios/` and `android/`, and the
generated `ios/PaymaxReactNative/Info.plist` carries the plugin-applied permission keys, so iOS native
configuration — including the microphone and camera permission strings — IS checkable by that route now. Android
prebuild includes CAMERA, RECORD_AUDIO and MODIFY_AUDIO_SETTINGS.

## Rotating the secret

LiveKit accepts more than one key at once. Add the new pair alongside the old one in the server's
key list (use the syntax in the LiveKit docs for your release), restart LiveKit, switch the backend to the new pair, confirm the
status endpoint, then remove the old pair. Webhook signing uses `webhook.api_key`: change it with the
switch. Tokens already issued stay valid until they expire (≤ `LIVEKIT_TOKEN_TTL_SECONDS`).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Status `reachable:false`, error `401`/`permission_denied` | key/secret mismatch between Railway and the server |
| Status `reachable:false`, error mentions timeout | firewall, DNS, proxy not forwarding `/twirp` |
| Client: token rejected | server clock skew (>1 min), wrong key, or expired token (rejoin via the API) |
| Client: connects, no media | UDP blocked and TURN not reachable: check 3478/5349 and the cert |
| Join fails with "room does not exist" | `auto_create:false` and the backend could not create it: check the status endpoint |
| Webhooks 401 | secret mismatch, or a reverse proxy rewrites/gzips the body |
| Audio but no video for some users | codec list in `room.enabled_codecs`; add what your clients need |

## Rollback

Set `FEATURE_LIVEKIT_ENABLED=false`. Live rooms revert to the previous provider on the next backend
restart. Sessions already started on LiveKit keep their `academy-live-*` room reference, which the
previous provider cannot join, so roll back between classes, not during one.

## Known limits

- **Joining a class needs no enrollment.** The existing academy join only requires an authenticated user
  and a live session, so anyone who knows a live session ID gets a subscribe-and-chat token. This predates
  LiveKit but now reaches a real media room: decide whether live classes must be gated on enrollment or
  booking before enabling this for paid classes.
- **TURN ships disabled** (it needs a certificate and the server will not start without one). Without it,
  users on networks that block UDP will not get media. Enable it before launch (`infra/livekit/livekit.yaml`).
- Attendees can send data messages (chat, raise-hand), so a malicious attendee can spam them; there is no
  server-side filter. Revoke by removing the participant.
- A join that races with the end of a class can re-create the room (it lives until the empty-room timeout,
  5 minutes) and its token stays valid for up to 10 minutes. Closing the room is best effort and only logged.
- Webhooks are replayable inside their one-minute validity window. Events are only logged today; add
  de-duplication on the event ID before acting on them.
- If `FEATURE_LIVEKIT_ENABLED` is on but LiveKit cannot be used, live classes refuse (HTTP 502 on start and
  join) rather than falling back to the dev stub. Check the `[livekit][ALERT]` log line.

- **The mobile client exists but has not been run on a device.** The Android and iOS app joins academy live
  classes through `src/features/academy/live/` (host: mic and camera, raised hands; learner: watch, chat, raise
  hand). It type-checks against the real SDK and its logic is unit-tested, but no one has joined a real room from
  a phone yet. There is **no web client**: on web the screen says to open the app. See "Mobile build" below.
- **What the flag turns on** (measured 2026-12-07). With it off, the consult engine and the call rail refuse
  media with HTTP `503` (fail closed) and academy live classes revert to the previous provider:
  - academy live classes — `academy-live-*`, via `registerLiveKit`;
  - paid consult rooms for **telemedicine and vet** — the shared engine in `internal/health/consultengine`
    answers `rtc.provider = livekit` on join (VideoSDK is no longer in that path);
  - the **free 1:1 call rail** (`internal/calls`) behind `POST …/call` on ride trips (rider and driver
    endpoints, one room), restaurant orders, pharmacy orders, lab orders and Connect conversations. Rooms are
    `call-<namespace>-<uuid>`; the party rules per module live with the rail itself in
    `backend/internal/calls/calls.go` and each module's `call.go`.
  - **Connect live** sessions — `POST /api/v1/connect/live/sessions/:id/rtc-token` now mints a LiveKit join
    token for room `live-connect-<session>` (host and accepted co-hosts publish, viewers subscribe only). It
    falls back to the `CONNECT_RTC_*` HMAC issuer only when no LiveKit client was built, and the boot log says
    which: `RTC issuer = livekit` or `RTC issuer = hmac`. The credential names the room under **both**
    `room` and `channel`, so it reads the same as the free-call ticket and the consult engine's `rtc`
    (`provider`, `url`, `room`); the HMAC stub names no room and no server. Ending the broadcast — the host's
    `POST /live/sessions/:id/end`, or an admin terminate — closes the room, because the issuer is what
    created it and the hosted project does not reliably reap an empty one.
- No recording or egress, and no domain action on webhooks (events are logged only).
- A user joining the same room from two devices is disconnected from the first (same identity).
- Single node reference. Scale-out needs several LiveKit nodes behind the same Redis and a load balancer
  that is aware of WebSocket stickiness; test it before relying on it.
