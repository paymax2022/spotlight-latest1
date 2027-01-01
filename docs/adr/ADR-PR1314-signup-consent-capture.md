# ADR-PR1314: Sign-up consent recorded server-side in the existing append-only ledger

Status: implemented, merged with two findings open (see Consequences). The write shipped
inert and only runs from ADR-PR1315 onward.

## Context

The Welcome Kit redesign made the sign-up screen ask two consent questions — the Terms &
Conditions (mandatory) and promotional offers (optional) — and collected email *and* phone
number, with no Google/Apple path. Product's instruction was that the tick must be provable,
not merely stored on the device: "record it server-side".

Three constraints shaped how that could be done:

1. **The ledger already exists.** `public.user_consents` came in under FOOD-UAT-H-001 as an
   append-only, kind-keyed table where the newest row per `(user_id, kind)` is the effective
   state and the absence of a row means "never consented". Columns are `id, user_id, kind,
   status, source, user_agent, ip_hash, created_at`. The first writer is
   `internal/restaurant/consent.go`, behind authenticated food-checkout routes.
2. **The moment of truth is unauthenticated.** A new user has no session, so a client-side
   "save my consents" call after registration cannot work on the OTP path — it would 401 for
   every new account. Consent has to be captured in the request that creates the account.
3. **`/auth/v1/signup` does not say whether the account is new.** GoTrue answers a duplicate
   email with an *obfuscated user and HTTP 200* (the note above `isSignupTakenError` in
   `auth_service.go`); `AlreadyExisted` is set only when GoTrue replies ≥400 with a taken-error,
   and only when the OTP path is in use is the admin-create route taken instead (`auth_service.go` path selection).

## Decision

1. **A second writer in `app`, not a reuse of the restaurant Service.** `NewSignupConsenter`
   (backend/internal/app/signup_consent.go) inserts directly on the shared pool. Reusing the
   food Service would make the platform auth path depend on the Food module to write one row;
   the table is generic and the dependency should be too.
2. **One row per granted kind, only for grants.** `terms` and `marketing` are written with
   `status='granted'`, `source='signup_mobile'`, plus `user_agent` and `ip_hash`. An unchecked
   box writes nothing — absence already means "not consented", and a `withdrawn` row for a
   consent that was never granted would invent history.
3. **The write is best-effort and cannot fail registration.** A consent error is logged with
   the user id and signup still succeeds. Blocking account creation on the ledger converts an
   audit gap into a signup outage.
4. **`ip_hash` stays an unsalted SHA-256 hex digest**, matching the food writer rather than
   introducing a second representation of the same column. No raw address is stored, and the
   register handler deliberately logs the failure without the address.
5. **No mirror audit row.** Registration already files `register.success` with the same user
   id, so a second event for the same moment adds no fact.
6. **The app keeps its own typeface.** The kit specifies Manrope; the screens ship Plus
   Jakarta Sans, the family already used by every pre-existing screen. Home-screen typography
   was an explicit non-goal of the redesign, and one font across pre-auth and post-auth is
   worth more than fidelity to a handoff stylesheet.
7. **Terms live in the app as composed copy** (`src/legal/terms.ts`) opened in a modal from
   the sign-up screen, rather than as a remote document. The text is traceable clause-by-clause
   to shipped behaviour.

## Consequences

**Bought:** consent evidence lands in one queryable place, RLS-protected, with no schema
change on this branch — `user_consents` was already deployed. The auth path stays independent
of the Food module, and sign-up cannot be broken by the ledger.

**Paid, and knowingly:**

- **The writer was unreachable from every client until ADR-PR1315.** This branch made Go
  file the answer and the app send it, but `frontend-web/app/api/auth/register/route.ts`
  re-serialises the upstream body field by field and did not name the consent keys, so Go
  bound both to false and no row was ever written. The decision below was sound; the seam
  above it was not, and nothing in either side's tests could see it. Recorded as fixed in
  ADR-PR1315 rather than rewritten here.
- **A consent row can be written against a user id that is not a real account.** On the
  duplicate-email decoy path the handler cannot tell a new user from the obfuscated reply, so
  `res.AlreadyExisted` is false and the `if h.signupConsent != nil && res.UserID != "" && …`
  call files rows for a fabricated id. Raised HIGH in the security review on this PR and
  **unfixed at merge**.
- **The Terms overstate the record by exactly one field.** Append-only history and device
  details are real (`created_at`, `user_agent`), but there is **no app version** column and
  nothing writes one, while `terms.ts` promises "the date, the app version and your device
  details". Either the copy drops the version claim or the table gains the column.
- **Unsalted `ip_hash` is not pseudonymisation.** SHA-256 of an IPv4 address in a known range
  is enumerable in seconds, so the column should still be treated as personal data. Raised
  MEDIUM and unresolved.
- **`user_id` has no foreign key**, so consent rows outlive account deletion as orphans. This
  predates the branch and is now load-bearing for auth.
- **The module ships without a feature flag**, against the repo's "no flag, no merge" rule. The
  rewritten routes replace `/signup`, `/login` and `/forgot-password` in place; the flagging
  option discussed on the PR (one flag on the entry route, old screens left reachable but
  unreferenced) was not taken.

**Rollback:** revert the merge commit. No migration ships with this branch, so there is nothing
to unwind in the database; rows already written by a rolled-back build remain valid ledger
entries under the pre-existing semantics.

## Alternatives considered

- **Client-side consent after registration.** Rejected on constraint 2 — no session exists on
  the OTP path, and a tick saved to AsyncStorage is not evidence.
- **Write consent only when `issuer != nil` (the OTP path), where `AlreadyExisted` is
  trustworthy.** Narrows the fabricated-id window to the non-OTP deployment, but silently drops
  consent capture wherever OTP is off — a worse audit story than the bug it avoids.
- **Store the raw client IP.** Rejected: a consent record doubling as a location log is a
  disproportionate retention, and the existing column contract is a digest.
- **Add an `app_version` column in this branch.** Deferred — it needs its own migration, and the
  migration-version guard has to be re-run against the real merge order before a second writer
  changes the table's shape.

## Open questions

- The Welcome Kit's licence grant cannot be confirmed from the handoff, and this repo is public.
  `mobile-app/reactnative/docs/design/spotlight-welcome-kit/NOTICE.md` records what was taken
  and the checksums, not permission.
- `terms.ts` is headed DRAFT — NOT LEGALLY REVIEWED; shipping it makes it the contractual
  document. Marketing withdrawal is offered only by email (`info@spotlightng.com`), which needs
  to be a monitored mailbox, and the apex `spotlightng.com` needs to be the right host.
- `POST /api/auth/register` has no path in `contracts/openapi.yaml` at all, so spec-first could
  not be satisfied by a diff to this branch; documenting that endpoint is its own change.
