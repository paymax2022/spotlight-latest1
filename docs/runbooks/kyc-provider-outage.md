# Runbook — KYC provider outage ("couldn't reach the verification service")

> Audience: on-call engineer and the owner. Use when an ID-number check (BVN/NIN)
> fails in the mobile app with a generic provider-unreachable message. Nothing in
> this runbook fires a live lookup: one ID check debits provider balance and creates
> a real record, so never use a member's identifier as a smoke test.

## 1. Separate the member's sentence from the server's fact

`handler.go`'s `writeErr` publishes a machine-readable `code` while `httperr.Msg`
deliberately collapses 5xx text. The mobile screen
(`mobile-app/reactnative/src/features/kycverify/checkError.ts`) maps the code to copy,
so a member's wording tells you almost nothing — read the code, then the two audit
lines below.

| `body.code` | HTTP | Meaning | First action |
|---|---|---|---|
| `no_provider` | 503 | Nothing in the chain answered, or nothing was reachable | §2 |
| `provider_timeout` | 503 | A provider was reached and used up its slice of the budget | §3 |
| `consent_required` | 403 | No consent row for this scope | Member must accept consent (K3) |
| `id_type_already_used` | 409 | That ID type already passed a lower tier | Member picks a different ID |

## 2. Read the boot line — what the build could ever reach

```
audit kycverify event=registry_built providers=dojah=sandbox youverify=unconfigured smileid=unconfigured mock=unavailable
```

One `name=mode` per provider, in chain order. This is emitted by `BuildRegistry`, so it
also proves which environment the process resolved at start — the thing that used to
require comparing the deploy against `sandboxBaseURL` in
`backend/internal/provider/dojah/adapter.go`.

| Mode | What it means | What to do |
|---|---|---|
| `unconfigured` | Credentials absent, so no port was registered at all | Set the credentials (§5), restart (§6) |
| `sandbox` | Registered, and calls `https://sandbox.dojah.io` | Correct in staging. In production this *is* the outage |
| `live` | Registered, and calls `https://api.dojah.io` | Charged per check; creates real records |
| `mock=available` | Only when `APP_ENV` is exactly `development` | A production chain legitimately has no last resort |

## 3. Read the request line — which hop failed and why

```
audit kycverify event=gateway.hop_skipped provider=youverify type=ID_NUMBER reason=not-configured
audit kycverify event=gateway.no_provider type=ID_NUMBER hops=dojah=error,youverify=not-configured,mock=not-configured
```

| Reason | Cause |
|---|---|
| `not-configured` | No port registered for that name — credentials missing |
| `breaker-open` | It failed recently and is resting out the cooldown (60s) |
| `error` | Called; the adapter returned an error (auth, balance, 5xx) |
| `timeout` | Called; used up its slice of the 25s gateway budget / 10s hop |

The detail is names and reasons only. Adapter error text never rides along, because a
vendor message can echo the identifier it was queried with. Keep it that way:
`app/kyc-verify/failed.tsx` renders a stored check `reason` verbatim, so hop syntax must
never be written into a stored reason — only into the error and the audit log.

## 4. The real causes

| Boot + request lines say | Cause | Fix |
|---|---|---|
| `dojah=unconfigured` | No `DOJAH_APP_ID`/`DOJAH_SECRET_KEY` | Add both, restart |
| `dojah=sandbox` in production, `hops=dojah=error` | Sandbox pair, or `DOJAH_PROD` missing/misspelled | §5 — the flag is the only thing that switches hosts |
| `dojah=live`, `hops=dojah=error` | Live key rejected: wrong field pasted (public/private/token instead of **secret key**), rotated key, or zero balance | Re-copy the Secret Key from the Dojah dashboard; check balance |
| `hops=youverify=not-configured` | The documented second hop has no credentials, so there is no failover | Configure it, or shorten the chain (§5) |
| `dojah=error` on **both** hosts | The Secret Key is dead — rotated, revoked, or from another account | §4a. `DOJAH_PROD` cannot fix this |

## 4a. Telling a misplaced key from a dead key, for free

A key in the wrong environment and a key that no longer exists both arrive as
`hops=dojah=error`, and only one of them is answered by the `DOJAH_PROD` flag. Asking Dojah
directly settles it, and the request can be built so that it cannot bill or create a record:
the BVN route **without its `bvn` parameter** authenticates and then fails validation, so no
identifier ever leaves the terminal.

```
curl -s -o /dev/null -w '%{http_code}\n' -K - <<'PROBE'
url = "https://api.dojah.io/api/v1/kyc/bvn/full"
PROBE
```

Fill the two headers in the live shell (`Authorization: $DOJAH_SECRET_KEY`, `Appid:
$DOJAH_APP_ID`) rather than typing values into the command: `-K -` reads the config from
stdin, so the credential stays out of `ps`, out of shell history, and out of any file.

| Reply | Meaning | Action |
|---|---|---|
| 401 `Your Secret Key is Missing` | the header never arrived — empty variable, or the name Go does not read (§5) | fix the names/values, restart (§6) |
| 401 `Your Secret Key could not be Authorized` | Dojah received the key and rejected it: **the credential is dead** | issue/rotate at Dojah. Setting `DOJAH_PROD=true` only relocates the 401 |
| 400 or 422 | authenticated; the missing identifier was rejected | the key is good — look at the host flag (§5) or balance |

Run it against `sandbox.dojah.io` too. One host accepting and the other rejecting is an
environment mismatch; **both rejecting the same key is a dead credential**, which is the case
where flipping `DOJAH_PROD` is actively harmful — it spends a live API round trip to fail the
same way and leaves the operator believing the fix was applied.

Do not use `/api/v1/general/states` (or any `general/*` reference route) as the probe: it
answers 200 with the same 347-byte body with no credentials at all, so it reports "the key
works" for a key that Dojah has revoked.

## 5. The environment contract, exactly as the code reads it

Go reads four Dojah names and no others:

```
DOJAH_APP_ID        # dashboard field "App ID"
DOJAH_SECRET_KEY    # dashboard field "Secret Key"  — not public, not private, not token
DOJAH_PROD          # exactly `true` / `1` / `yes` (lowercase) selects api.dojah.io
DOJAH_WEBHOOK_SECRET# required for signature-verifying webhook-terminal results
```

`getEnvBool` matches those three strings only: `True`, `TRUE`, quotes, or a trailing
space all fall back to `false` and keep the sandbox host. `DOJAH_BASE_URL`,
`DOJAH_PUBLIC_KEY(S)`, `DOJAH_PRIVATE_KEY(S)` and `DOJAH_TOKEN_ID` are read by nothing —
they linger in deployed environments and are a reliable way to "set" a credential that
the app will never look at.

The chain itself: `KYC_ROUTE_ID_NUMBER` (default `dojah,youverify`) seeds
`kycverify.RoutingSeed`; `DefaultRoutingTable()` maps `ID_NUMBER → dojah,youverify,mock`.
Admins can change chains at runtime via `PUT /api/finance/admin/kyc/routing-rules/:check_type`
(RBAC `finance.admin.kyc`), so the routing table in the docs is not proof of what a
deployed instance is doing. Sandbox and live keys belong to different Dojah App IDs —
putting a live pair in one environment and a sandbox pair in the other is the shape that
keeps a test app from spending real money.

## 6. Restart or it didn't happen

`config.go` loads the environment once, into a struct, at process start; Railway injects
variables when the container is created. A variable edit therefore changes nothing until
the service is redeployed. Confirm with:

```
curl -s https://<backend-host>/api/v1/public/build
```

`started_at` moving forward is the proof the new environment was read; `commit` tells you
which build is serving.

## 7. Confirm a credential edit landed, without printing the credential

Compare fingerprints rather than values — the check is whether a value *changed*, which
no log or chat transcript needs to reveal:

```
railway variable list -s backend -e production -p <project-id> --json \
  | jq -r '.DOJAH_APP_ID' | tr -d '\n' | shasum -a 256 | cut -c1-12
```

Run it before and after the edit; identical prefixes mean the edit never saved. Do the
same for `DOJAH_SECRET_KEY`. `railway variable list` JSON carries raw values, so never
redirect it to a file or paste its output anywhere; if you must inspect it, do it in your
own terminal. The Dojah dashboard's live pair belongs in `backend` → `production` only —
staging and production sharing one pair is how a sandbox key ends up answering for both.

### When "I set it" is true and the variable is still absent

Three mechanisms produce a confident report of success with nothing written. All three are
worth ruling out before re-typing credentials.

1. **The dashboard row never committed.** Railway's variables table writes the row on Enter or
   the ✓; clicking elsewhere discards the edit and the cell still looks filled.
2. **`railway variable set KEY --stdin` is waiting for EOF, not for Enter.** It reads standard
   input until end-of-file, so pasting a value and pressing Return leaves the command sitting
   there; the operator presses Ctrl-C and the variable was never sent. An empty stdin is
   likewise a silent no-op — it prints `Empty value provided via stdin` and changes nothing
   (`echo`-style input is fine once it terminates; Railway strips the trailing newline).
   Pipe a value that ends its own stream instead:

   ```
   read -rs 'DOJAH_SECRET_KEY?Secret Key: '; echo
   printf '%s' "$DOJAH_SECRET_KEY" | railway variable set DOJAH_SECRET_KEY --stdin \
     -s backend -e production -p <project-id> --skip-deploys
   unset DOJAH_SECRET_KEY
   ```

   `read -rs` keeps the value out of history, the pipe supplies the EOF, and `--skip-deploys`
   lets all three variables land before the one restart.
3. **The edit went to another project, environment or service.** `railway status -e production`
   names the linked project and the domains it owns; the production `backend` of the plane
   members reach is the one `frontend-web`'s `GO_BACKEND_URL` points at. A census of every
   service/environment pair (`railway variable list -s <svc> -e <env> -p <project> --json |
   jq 'keys'`) shows in one pass whether the key exists anywhere at all.

To prove the write path itself, without touching a credential or restarting anything, set a
worthless variable and read it back:

```
printf '1' | railway variable set QODER_CANARY --stdin -s backend -e production \
  -p <project-id> --skip-deploys
railway variable list -s backend -e production -p <project-id> --json | jq 'has("QODER_CANARY")'
railway variable delete QODER_CANARY -s backend -e production -p <project-id>
```

If the key count moves and the canary reads back, credentials typed on that machine will land;
the operator's own command then failed for reason 1 or 2. If the canary does not appear, the
CLI is authenticated to a different account than the dashboard being edited — compare
`railway whoami` with the account in the browser.

## 8. What members see when this is broken

The failure is classified, not flattened: an outage reads as "We can't reach the ID
checks" with a working **Try again**, a slow provider as "The ID check is taking too
long", a dead network as "You're offline", an expired session as "Your session ended", and
a used ID type as "Use a different ID". Retrying is safe by construction: `api.ts` mints a
fresh `Idempotency-Key` per call so a retry inserts a new check row, `id_reuse.go` counts
only `PASSED` rows so an outage never burns the member's ID type, and `retryHopBefore`
carries a `TIER_FAILED` session back through `TIER_PENDING` to `TIER_VERIFIED` when a
re-run passes.

The mobile app's JavaScript does not ship through CI — a change to
`mobile-app/reactnative` reaches members only through an EAS update on the right channel.

Related: [`../adr/ADR-PR722-kyc-verified-identity.md`](../adr/ADR-PR722-kyc-verified-identity.md),
[`../../launch/CREDENTIALS.md`](../../launch/CREDENTIALS.md),
[`SECRET-ROTATION.md`](SECRET-ROTATION.md)
