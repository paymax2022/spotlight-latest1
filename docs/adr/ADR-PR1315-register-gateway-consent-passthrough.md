# ADR-PR1315: The register gateway forwards consent answers only when the caller asked

Status: implemented. Fixes a silent gap in what ADR-PR1314 recorded as shipped.

## Context

ADR-PR1314 decided that a sign-up consent tick becomes provable only if the server files
it, and built that writer: `handlers.Register` calls `signupConsent(...)` when
`in.AcceptsTerms || in.MarketingOptIn`, inserting one `granted` row per kind into the
append-only `public.user_consents`. The mobile redesign (PR #1314) made the sign-up screen
ask both questions and send `acceptsTerms` / `marketingOptIn`.

What neither change accounted for is the hop between them. The RN app resolves its API base
to `http://localhost:3000` (`src/lib/apiBaseUrl.ts`), and that route
(`frontend-web/app/api/auth/register/route.ts`) is a BFF that does not stream the request
body: it reads three fields, validates them, and re-serialises a new object naming
`fullName, email, phone, password, referralCode`. Consent keys were not named, so Go bound
`AcceptsTerms` and `MarketingOptIn` to their zero value, the handler's guard was false, and
nothing was written. Registration returned 201.

The gap survived PR #1314's review because every test on either side of the seam passed. Go's
tests posted a `RegisterRequest` directly; the gateway's tests asserted on the fields the
route already forwarded; the app's tests asserted the payload it sent. Only the composed
path was wrong, and nothing on CI exercises it — Actions is disabled on this repository, and
no E2E job signs up a real account.

## Decision

1. **Forward the two keys, conditionally.** `consent.acceptsTerms = body.acceptsTerms` only
   when `typeof body.acceptsTerms === 'boolean'`, same for marketing, spread into the
   upstream body. Absent in, absent out.
2. **Do not default to false.** `domain.RegisterRequest` marks both fields deliberately not
   `binding:"required"` because the endpoint is shared: web sign-up
   (`frontend-web/src/features/auth/loginFlow.ts`) and `apps/mobile-starter` post here and
   neither asks the questions. `?? false` would make every existing web registration a
   recorded refusal — replacing "not asked" with a confident wrong answer in the one table
   whose whole purpose is not to guess.
3. **Keep the truth table at the client.** The app that asks is the app that answers; the
   gateway's job is to stop losing the answer, not to synthesise one.

## Consequences

**Bought:** the write PR #1314 built actually runs for the mobile path, and the ledger means
what the Terms say it means. Existing callers are byte-for-byte unaffected — a body that
never mentions consent produces the same upstream JSON as before, which the second new test
asserts directly.

**Paid, and knowingly:**

- **A field-listing BFF is a lossy seam by construction.** This route names every field it
  forwards, so adding a request field anywhere downstream requires editing this file, and
  forgetting is silent: 200/201 out, nothing stored. The alternative — passing the body
  through and validating at the edge — gives up the normalisation this route exists for
  (`email` lowercasing, `phone` trimming, `referralCode` defaulting). The hazard is recorded
  here rather than fixed by a type, and the same class of bug will recur on any new field
  until a test spans the composed path.
- **Nothing here proves the end-to-end path on a live stack.** Verification is a mocked
  upstream plus the live-DB suite in `backend/internal/app/signup_consent_live_db_test.go`;
  no test signs up through :3000 into :8080 and reads the row back. That test is worth
  writing and needs a local-only plane, so it is deferred rather than faked.
- **Consent still fails open.** Unchanged from ADR-PR1314: a failed insert logs the user id
  and registration succeeds. Forwarding the answer does not make losing it loud.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| `acceptsTerms: body?.acceptsTerms ?? false` | Records a refusal for callers that were never asked. Worse than the bug: the ledger would be confidently wrong instead of silent. |
| Forward the whole body untouched | Loses the normalisation this route exists for, and lets arbitrary client keys reach Go's binder. |
| Move consent capture into the gateway (write the row from Next) | Second writer outside Go, no shared pool, and it duplicates the audit semantics ADR-PR1314 deliberately centralised. |
| Ask Go to treat a missing key as `false` | Cannot distinguish "web caller, not asked" from "mobile caller, refused" — the distinction the endpoint's own comments protect. |

## Related

- ADR-PR1314 — the writer this PR connects; its Consequences section assumed the write
  happens, and is amended in this PR to say when it started to.
- `backend/internal/domain/auth_rbac.go` — the comment that explains why these fields are
  optional, which is what made conditional forwarding the correct shape rather than a
  convenience.
