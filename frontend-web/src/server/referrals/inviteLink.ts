/**
 * Invite-link resolution for `/j/<slug>` (fix/invite-link-alias).
 *
 * The mobile app has always printed an invite link as `/j/<CODE>`, and nothing on the web
 * served that path: the deployed host answered Next's prerendered 404 for every code, so
 * an invite became a dead end at the moment it was opened. This module is the part of the
 * fix that needs no database — what a slug is allowed to look like, which table answers it,
 * and where a visitor ends up — so those rules can be read and tested apart from the route
 * handler and the Supabase reads in `service.ts`.
 *
 * Two namespaces resolve here, in this order:
 *
 *   1. a referral CODE (`referral_links` / `finance_referral_codes` / `platform_users`),
 *      which is what every existing printed link carries;
 *   2. an approved custom ALIAS (`referral_alias_requests`), which is a second name for the
 *      SAME person — an alias never carries rewards of its own.
 *
 * A known slug always redirects with the owner's canonical code, never with the alias, so
 * attribution keeps the shape the money path already depends on: `referral_attributions
 * .code_used`, the per-code reward caps, and the grace/late-claim window all key on the
 * code. An alias is a vanity door onto a code, not a parallel identity.
 */

/** Upper bound on a slug before it is refused unread. Codes are ≤15, aliases ≤30. */
export const INVITE_SLUG_MAX_LEN = 64;

/**
 * Codes: 5 generated characters today, 3–15 when an admin assigns one (REF-004 unified two
 * generators on this column), and an inner hyphen belongs to the namespace — the seeded house
 * account is `SPOT-HOUSE` and REF-004's legacy rows are `SPOT-XXXXXX`. Framing hyphens are
 * already refused by `normalizeInviteSlug`.
 */
const CODE_SHAPE = /^[A-Za-z0-9-]{3,15}$/;

/**
 * Aliases: lowercase 3–30, letters/digits/hyphen, no leading or trailing hyphen. Doubled
 * hyphens are rejected on top of the class so a slug can never be confused with a
 * separator-boundary value in a copy-paste. Kept in step with the CHECK constraint in
 * 20273200000000_invite_alias_requests.sql.
 */
const ALIAS_SHAPE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

export type InviteOutcome =
  | { kind: 'known'; via: 'code' | 'alias'; slug: string; code: string }
  | { kind: 'unknown'; slug: string | null }
  | { kind: 'unavailable'; slug: string };

export interface InviteLookup {
  /** referral code → owning user id, folded case-insensitively across all three namespaces. */
  codeOwner(code: string): Promise<string | null>;
  /** approved alias → owning user id. A pending or rejected request must return null. */
  aliasOwner(alias: string): Promise<string | null>;
  /** user id → the code that person is actually holding right now. */
  codeOfUser(userId: string): Promise<string | null>;
}

/**
 * Strips the framing a pasted URL tends to carry and refuses anything that could not be a
 * code or an alias, before any lookup runs. This is the only guard between an unindexed
 * public URL path and the database, so it is deliberately shaped rather than sanitised:
 * `%2e%2e` decodes to `..`, and `..` contains a character neither namespace allows.
 */
export function normalizeInviteSlug(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().replace(/^\/+|\/+$/g, '');
  if (!value || value.length > INVITE_SLUG_MAX_LEN) return null;
  if (!/^[A-Za-z0-9-]+$/.test(value)) return null;
  if (value.startsWith('-') || value.endsWith('-')) return null;
  return value;
}

export function isCodeShape(slug: string): boolean {
  return CODE_SHAPE.test(slug);
}

export function isAliasShape(slug: string): boolean {
  return ALIAS_SHAPE.test(slug) && !slug.includes('--');
}

/**
 * Resolves a slug to the code that should ride along to sign-up. Never throws: an
 * unreachable database is reported as `unavailable` so the route can still hand the visitor
 * a page, and the caller decides what to log.
 */
export async function resolveInviteSlug(raw: string | null | undefined, deps: InviteLookup): Promise<InviteOutcome> {
  const slug = normalizeInviteSlug(raw);
  if (!slug) return { kind: 'unknown', slug: null };

  try {
    if (isCodeShape(slug)) {
      const code = slug.toUpperCase();
      const owner = await deps.codeOwner(code);
      if (owner) return { kind: 'known', via: 'code', slug, code };
    }

    const alias = slug.toLowerCase();
    if (isAliasShape(alias)) {
      const owner = await deps.aliasOwner(alias);
      // The alias row is keyed on the person, not on a frozen copy of their code: an admin
      // can rename a code after approval, and the link must follow the person.
      if (owner) {
        const code = await deps.codeOfUser(owner);
        if (code) return { kind: 'known', via: 'alias', slug: alias, code: code.trim().toUpperCase() };
      }
    }

    return { kind: 'unknown', slug };
  } catch {
    return { kind: 'unavailable', slug };
  }
}

/**
 * Where each outcome sends the visitor. A known slug goes to the sign-up surface with the
 * code in `ref`, which `app/login` reads and passes to `/api/auth/register` (the proxy
 * already forwards `referralCode` to Go, and Go writes the attribution row). An unknown one
 * goes to the referral landing rather than a 404, and without a `ref` — a mistyped code
 * should explain referrals, not silently credit whoever happens to own a similar slug.
 */
export function inviteRedirectTarget(outcome: InviteOutcome): string {
  if (outcome.kind === 'known') return `/login?tab=signup&ref=${encodeURIComponent(outcome.code)}`;
  if (outcome.kind === 'unavailable') return '/earn?invite=unavailable';
  return '/earn?invite=unknown';
}
