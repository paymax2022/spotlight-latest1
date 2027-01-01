# ADR-PR1316: A configuration failure is typed, matched by name, and never an auth verdict

Status: implemented.

## Context

A review build with no `.env` files rendered this under the sign-in button, after the user
typed a correct password:

> Supabase is not configured. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY.

The message is accurate and useless. It names two variables nobody at a sign-in form can set,
and it appears exactly where a credential verdict belongs — so it is read as "your password is
wrong". In fact it is the opposite: `src/api/auth.api.ts` only calls `createSupabaseClient()`
after `login()` has returned a session (`readSession`, then `profileForUser`), so reaching this
message proves the backend accepted the credentials.

Two structural facts put it there. The request interceptor in `src/api/client.ts` wraps its own
`createSupabaseClient()` in `catch {}` and proceeds unauthenticated, so the config failure
cannot surface on any earlier call. And every auth screen's catch block hands the error to
`getErrorMessage(err, { authAttempt: true })`, whose whole purpose is to turn an unnamed 401
into "Incorrect email/phone number or password" (see ADR-PR1163). A plain `Error` reaching that
mapper falls through to "return the message as typed" and lands verbatim on the screen.

The fix has to survive three things at once: Metro may hand two chunks two copies of the same
class; `src/utils/errorMapper.ts` must stay loadable by `node --test`; and the developer text
must remain available for diagnosis.

## Decision

1. **Type the throw.** `createSupabaseClient()` raises `AuthNotConfiguredError` instead of a
   bare `Error`. The message is unchanged, so logs and crash reports keep their diagnostic.
2. **Match by `name`, not `instanceof`, and do not import the throw site.** `instanceof`
   fails when Metro duplicates a class across chunks, and importing `src/lib/supabase.ts` from
   the mapper would drag in `@supabase/supabase-js`, `react-native-url-polyfill/auto` and
   `expo-secure-store` — none of which parse under Node, which would take the mapper's specs
   with it.
3. **The class lives in `src/lib/authConfigError.ts`, which imports nothing.** This is the
   split already used for `serverProfile.ts` / `serverProfileStore.ts` and recorded in that
   file's comment: a dependency-free leaf so the contract is testable. It is the only reason
   the spec can construct the real error instead of a hand-marked stand-in.
4. **The guard sits above the AxiosError branch and ignores `authAttempt`.** A configuration
   failure has no HTTP status, and the same sentence is correct on sign-up, sign-in and
   password reset — gating it on the auth-attempt flag would reintroduce the screen-dependent
   reading this is meant to remove.
5. **Copy rules:** name no build internals, say whose fault it is, offer nothing false.
   "This app build is missing its server configuration, so it can't finish. The problem is on
   our side, not with what you typed." It does not say "try again" (retrying cannot help) and
   not "session expired" (there is no session on a sign-in screen).
6. **No feature flag.** This changes which sentence a user reads. It adds no module, route,
   column or behaviour anyone could opt out of. The repo's "no flag, no merge" rule targets new
   modules, and flagging a message map would mean shipping the wrong message as the default.

## Consequences

**Bought:** the failure class is now distinguishable by callers (`code: 'AUTH_NOT_CONFIGURED'`)
without parsing prose, the user sees an accurate sentence, and both ends of the seam are pinned
by tests rather than by review. Every pre-existing mapping is untouched — six mutations
confirming the new branch is load-bearing all turn the suite red, and the unrelated rules (401
on an authenticated call is still a lapsed session; `LOGIN_CAUSE_CODES` still render verbatim)
stay green across `tests/unit/social` (24) and `tests/unit/auth` (138).

**Paid, and knowingly:**

- **The throw site itself is not covered.** A spec cannot import `supabase.ts` under
  `node --test`, so reverting the throw to a bare `Error` turns nothing red. The mapper and the
  class are both tested; the two lines that join them are not. Closing it needs either a
  static-source guard in `scripts/ci/` (which is where `check-rn-env-plane.mjs` already proves
  things CI cannot run) or a Playwright case against a config-less bundle. Both are wider than
  a message fix, so the gap is recorded instead of papered over with a test that asserts on
  itself.
- **Name matching accepts any object carrying that string.** Deliberate: it is what makes the
  branch work across duplicated classes and plain serialized errors from a crash reporter. The
  cost is that `Object.assign(new Error(...), { name: 'AuthNotConfiguredError' })` from anywhere
  in the app now renders this copy — acceptable for a display-only mapping, and the reason the
  guard sits above the Axios branch rather than inside it.
- **A user facing this still cannot sign in.** The copy is honest, not a remedy. The real
  failure mode — a worktree or build with no gitignored env files, since `git worktree add`
  does not carry them — is an operational trap this ADR does not remove. `scripts/use-env.mjs`
  warns about the inlining half of it; nothing warns about the missing-file half.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Map on `error.message` matching `/Supabase is not configured/` | Breaks the moment the wording is edited, and reads like a string-parse of prose — which is what ADR-PR1163 moved away from. |
| `instanceof AuthNotConfiguredError` with a shared import | Metro chunk duplication makes it miss silently, and importing `supabase.ts` makes the mapper unloadable in tests. |
| Fix only the login screen's catch | The same leak exists on sign-up and both reset steps; four screens instead of one seam. |
| Suppress the error and stay unauthenticated | Would turn a loud build failure into a silent broken session — the interceptor's `catch {}` already does this on the request path, and it is why this reached a user at all. |
| Wrap every auth call in its own guard | Leaves the mapper dependent on call sites; the mapper is the last point before prose reaches a screen. |

## Related

- ADR-PR1163 — the login-cause codes, and the reason `authAttempt` exists. This ADR is the
  other half of the same distinction: 401 means different things in different places, and a
  non-HTTP failure means something else entirely.
- `src/lib/serverProfile.ts` / `serverProfileStore.ts` — the precedent for the leaf-module
  split, and the reason `errorMapper.ts` can be tested at all.
- `src/lib/supabase.ts` — the throw site; `getSupabaseConfigStatus()` already existed for
  callers that want to check rather than catch.
