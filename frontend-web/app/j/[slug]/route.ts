/**
 * GET /j/[slug] — the invite link the mobile app has always printed. (fix/invite-link-alias)
 *
 * Until now nothing served this path: `www.spotlightng.com/j/MKP9V` answered Next's
 * prerendered 404, so an invite died at the moment it was opened. The rules live in
 * `src/server/referrals/inviteLink.ts` and the reads in `src/server/referrals/service.ts`;
 * this file is deliberately thin and owns only the three things a route decides:
 *
 *   1. the response is generated per request. A build-time snapshot of a public, per-user
 *      URL is exactly how the 404 got deployed, so `force-dynamic` is part of the fix rather
 *      than boilerplate.
 *   2. the redirect is 302 + `no-store`. A 301 would be remembered by WhatsApp/Instagram/
 *      Chrome for months, which outlives an admin renaming a code or rejecting an alias, and
 *      a CDN that caches an invite can serve the wrong referrer after the fact.
 *   3. an invite never ends on an error page. Unknown and broken go to `/earn` with a reason;
 *      a referral link that opens a wall of text loses the signup as surely as a 404 does.
 *
 * Attribution itself is not decided here: the target carries the owner's canonical CODE (see
 * `inviteRedirectTarget`), and `app/login` + `/api/auth/register` hand it to the same Go
 * endpoint the in-app invite flow uses.
 */
import { NextResponse } from 'next/server';
import { inviteRedirectTarget, resolveInviteSlug, type InviteLookup } from '@/src/server/referrals/inviteLink';
import { canonicalCodeForUser, findApprovedAliasUser, recordAliasClick, resolveCodeToReferrer } from '@/src/server/referrals/service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const LOOKUP: InviteLookup = {
  codeOwner: resolveCodeToReferrer,
  aliasOwner: findApprovedAliasUser,
  codeOfUser: canonicalCodeForUser,
};

export async function GET(request: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const outcome = await resolveInviteSlug(slug, LOOKUP);

  if (outcome.kind === 'known' && outcome.via === 'alias') {
    // Fire-and-forget: the visitor should not wait on a counter, and the counter is a
    // reviewer signal, not part of the attribution contract. `.catch` is required because an
    // un-awaited rejection here would surface as an unhandled rejection in the process that
    // serves the rest of the site.
    void recordAliasClick(outcome.slug).catch(() => {});
  }

  return NextResponse.redirect(new URL(inviteRedirectTarget(outcome), request.url), {
    status: 302,
    headers: { 'Cache-Control': 'no-store, max-age=0' },
  });
}
