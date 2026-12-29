# ADR-PR1313: Invite aliases as a second name for the same person, gated by admin approval

Status: implemented, fail-closed (`FEATURE_REFERRAL_INVITE_ALIAS_ENABLED` defaults to
false, so the four alias endpoints 404 until ops raises it). The `/j/` resolver and the
sign-up attribution fix are **not** behind the flag and are correct with it off.

## Context

Two separate defects met in one report: *"the invite link on the mobile app is wrong:
example: https://spotlight.ng/j/MKP9V"*, plus the ask that members be able to create a
custom link, validated against existing aliases, with admin approval before it takes
effect, and social-platform details supplied with the request.

The first is not a wrong path. `spotlight.ng` has no DNS record at all, and six places in
the referral feature interpolated it — so an invitee received "server could not be found"
and the referral never happened. The vanity-link surface meant to offer custom doors
(`referral_vanity_links`, M-INV-05) was worse than unused: it keyed `UNIQUE (user_id,
alias)`, so two members could hold the same name, and it printed links on
`https://spot.ng/r/…`, another host that does not exist. Nothing it produced ever
resolved. Those rows are not a namespace and were not migrated.

The second is a moderation problem wearing a URL problem. A short invite door is a claim
on a name that strangers will type, and behind it sits the referral engine: whoever owns
`/j/chidi-lagos` is credited with the signups that arrive through it. Letting a member
mint that name themselves would put attribution — a money-adjacent decision — in the hands
of whoever typed fastest, with the door being exactly the kind of surface impersonation
targets (`spot-house`, `paymax`, a journalist's handle). So approval is not process for its
own sake; it is the only human check between "I want this name" and "signups land here".

## Decision

1. **An alias is a second name for the same person, not a new attribution target.** The
   resolver redirects with the owner's **canonical code**, looked up fresh at redirect time
   (`referral_links` first, `finance_referral_codes` second — the same preference order
   `resolveCodeToReferrer` already encodes). Attribution, per-code caps, the grace and
   late-claim window all continue to key on the code. Storing the code *on* the alias row
   was rejected: an admin can rename a link with `SetLinkCode`, and a stored copy would
   credit the rename's victim. The consequence of reading fresh is the one we want — a
   renamed code takes effect on every existing door without a migration.

2. **One alias per member, in one namespace shared with codes.** `one_live` and
   `alias_live` are partial unique indexes on `status='approved'`. A request and an
   approval both test the alias against everything `/j/` can already serve —
   `referral_links.code`, `finance_referral_codes.code` (case-folded, because REF-004 left
   mixed-case rows and the seeded house account is literally `SPOT-HOUSE`) and
   `platform_users.referral_code` — with the requester's own rows excluded so re-aliasing
   never 409s on self. Rejected: a per-user alias namespace, which is precisely what made
   the old table useless, and rejected: allowing an alias to shadow a code, which would put
   two people's traffic behind one string.

3. **Approval is a storage state, not a client-side check.** `status='approved'` is the
   only value the resolver reads; a request the moment it is filed cannot resolve a URL, and
   the member-facing GET returns a `url` solely while approved. The mobile mock is
   deliberately *pending with an empty url*, because a mock that returned approved would
   teach the screen to treat an unapproved request as shareable.

4. **A dedicated review queue with its own permission pair.**
   `referral.alias.view` / `referral.alias.review`, seeded by
   `20273200000001_invite_alias_rbac.sql`, presented as its own tab rather than folded into
   the attribution or case surfaces. Borrowing `referral.attribution.reassign` was rejected:
   it is a coarser power (moving an existing referral), and one permission that both reassigns
   attribution and mints doors makes the audit trail ambiguous about which act authorized a
   change. Only super/system admin hold `review`, because approving an alias decides whose
   ledger a stranger's signups land in. The slugs are seeded rather than merely referenced:
   `RequirePermission` fails closed on an unseeded guard string, so an unseeded permission is
   a locked door for everyone including a full admin — the failure already recorded at
   `20271700000000_connect_contests_view_rbac_seed.sql:5-13`.

5. **Social platforms are required on the request and are reviewer context only.** At least
   one of Instagram / Facebook / X / YouTube / Snapchat with the handle the member actually
   posts under; follower counts optional; an optional note. Nothing unlocks on a threshold and
   `clicks` is never a payout input — the whole feature is non-money: no ledger rows, no
   reward accrual, nothing in the alias path can move kobo. Auto-approval above a follower
   count was rejected on the record: it would make a self-reported, unverifiable number a
   gate on attribution, which is an invitation to inflate it, and it would replace the human
   check the feature exists to have. A platform-ownership challenge (OAuth) was rejected as
   out of scope — it needs per-platform app review and is not what the ask was.

6. **The resolver is a Next.js route in frontend-web (`app/j/[slug]`), not a Go handler.**
   The invite must land on the host that carries attribution through sign-up, and that is the
   web app. Ordering is: approved alias → code → 410 for a revoked alias → 302 to
   `/earn?invite=<slug>` for an unknown name. The 410 is load-bearing: a retired name must
   not fall through to "unknown", which would tell the person holding the old link that the
   name is free. Implementing `/j/` in Go was rejected because the API host is not the share
   host, and the Next rewrites would be needed anyway.

7. **The alias shape is one rule written three times.** 3–30 of `[a-z0-9-]`, no framing or
   doubled hyphen: the DB CHECK, `ALIAS_SHAPE` in the web resolver, and the normalizers in
   `backend/internal/referral/invite/alias.go` and `aliasRules.ts`. This duplication is
   chosen, not accidental. A resolver that accepts a shape the writer forbids reads rows
   nobody can create; a writer that accepts what the resolver forbids creates unreachable
   doors. Normalization is forgiving inbound (case, underscores, whitespace runs, doubled and
   framing hyphens fold) and returns `''` for anything the shape forbids, because a dot or an
   apostrophe is a different door name, not a rewrite of this one. A string that spells an
   existing code (`spot-house`) is **shape-valid on purpose** — that is a 409 collision, not a
   400, and conflating them would hide the real reason a name was refused.

8. **The client rules are UX; the server rules are the gate.** `aliasRules.ts` imports
   nothing so it runs under `node --test`, and it cannot be trusted to have decided anything:
   Go re-validates the shape, the platform set, and the namespace, and the DB decides the race.
   `share-host.test.ts` is the guard the module could not enforce by convention — a host
   literal reappearing anywhere under `src/features/referral` or `app/referral` fails the
   suite, which is the failure mode that let six copies of a dead domain survive review.

## Consequences

**A revoked name is free again.** `alias_live` is partial on `status='approved'`, so after
`revoke` another member may request and hold that door. The old link 410s in the meantime,
but not forever, and not pointing at nobody. If a name must be permanently burned — abuse,
impersonation, a legal takedown — that needs a separate blocklist; this table's `rejected`
and `revoked` states do not provide one. This is the sharpest edge the design carries.

**Reviewing becomes manual work with a queue behind it.** The queue is oldest-first with a
LIMIT 200 and the handler does not re-sort, so two admins see the same order and the only
fairness the endpoint can guarantee is FIFO. Nothing expires a pending request, so an
unattended queue is a silent no: the member sees a pending state forever and never learns
why. A follow-up worth doing before promotion is a reviewer SLA plus a "still waiting"
nudge, or an auto-expiry that files the request as rejected.

**Approving an alias is a small power with a large blast radius.** It changes where a
stranger's signups are credited. The decision is recorded (`reviewed_by`, `reviewed_at`,
`reason_code`) and the queue shows the requester's code and click history before the buttons,
but there is no second-reviewer rule and no undo beyond `revoke`. Deliberate for now — the
volume is expected to be low and revocation is instant — and it should be revisited if
approval becomes routine.

**`referral_vanity_links` is dead code with live rows.** Left untouched rather than dropped,
per the additive-only rule. It has no reader after this change except the old M-INV-05
screen, which no longer writes to it. Its rows should be reviewed before anything reuses
that table, since they were written under a per-user uniqueness rule that this design
explicitly rejects.

**Two gates now govern the invite path.** The referrals flag gates the proxy and the module;
the alias flag gates the four alias endpoints. Turning the alias flag off does not break
`/j/<code>` — the resolver and the attribution fix stand alone — but a member holding an
approved alias would see their status endpoint 404. Ops should raise the flag only after the
migrations are applied, since the handlers read `referral_alias_requests` on the GET path.

**Fixed for real, and worth remembering as the reason this ADR exists:** web sign-up was
attributing every invite to the house. `requestSignUp` never sent `referralCode` although the
proxy and Go accepted it, so `AUTH-016`'s move off the direct Supabase call silently dropped
the code that made attribution work. The same link credited the referrer in the app and the
platform on the web. `ADR-PR1313` is the record for why the web path now reads `?ref`, shape-
checks it, and omits the key entirely when unusable.
