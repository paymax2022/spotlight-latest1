/**
 * Sign-in / sign-up request logic for app/login/page.tsx, pulled out so it can
 * be pinned by a test without a browser or a real Supabase client.
 *
 * AUTH-016: this page used to call supabase.auth.signInWithPassword() and
 * supabase.auth.signUp() directly from the browser, which skipped the Go
 * backend entirely — no lockout, no rate limiting, no OTP-login step-up, no
 * audit event, no referral attribution. These functions call the Next.js proxy
 * routes instead (/api/auth/login, /api/auth/register, /api/auth/otp-verify),
 * which forward to Go — the same pattern mobile-app/reactnative/src/api/auth.api.ts
 * already uses.
 *
 * Adopting the returned session (supabase.auth.setSession) needs the real
 * Supabase client, so that step stays in the page component; everything here is
 * pure request/response shaping and takes its fetch as a parameter.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type SessionTokens = { accessToken: string; refreshToken: string };

/** Thrown for any non-2xx response that isn't one of the named outcomes below. */
export class AuthRequestError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'AuthRequestError';
    this.status = status;
  }
}

// which upstream answered (see app/api/auth/login/route.ts) — read either.
function readTokens(body: unknown): SessionTokens | null {
  const b = body as {
    tokens?: { accessToken?: unknown; refreshToken?: unknown };
    session?: { access_token?: unknown; refresh_token?: unknown };
  } | null;
  const accessToken = b?.tokens?.accessToken ?? b?.session?.access_token;
  const refreshToken = b?.tokens?.refreshToken ?? b?.session?.refresh_token;
  if (typeof accessToken === 'string' && accessToken && typeof refreshToken === 'string' && refreshToken) {
    return { accessToken, refreshToken };
  }
  return null;
}

export type SignInOutcome =
  | { kind: 'session'; tokens: SessionTokens }
  // FEATURE_OTP_LOGIN_MFA_ENABLED step-up returns via /api/auth/login.
  | { kind: 'mfaRequired'; email: string; message?: string }
  // Supabase `email_not_confirmed` code this page already special-cased.
  | { kind: 'emailNotConfirmed'; email: string };

export async function requestSignIn(
  fetchImpl: FetchLike,
  identifier: string,
  password: string,
): Promise<SignInOutcome> {
  const res = await fetchImpl('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password }),
  });
  const body = await res.json().catch(() => null);

  if (!res.ok) {
    if (res.status === 403 && (body as { code?: string } | null)?.code === 'email_not_confirmed') {
      return { kind: 'emailNotConfirmed', email: identifier };
    }
    throw new AuthRequestError(
      (body as { error?: string } | null)?.error || 'Sign in failed. Please try again.',
      res.status,
    );
  }

  if ((body as { mfaRequired?: boolean } | null)?.mfaRequired) {
    const b = body as { message?: string };
    return { kind: 'mfaRequired', email: identifier, message: b.message };
  }

  const tokens = readTokens(body);
  if (!tokens) throw new AuthRequestError('Sign in failed. Please try again.');
  return { kind: 'session', tokens };
}

export type SignUpOutcome =
  | { kind: 'session'; tokens: SessionTokens }
  // No session came back — confirmation is required, matching the old
  // `data?.session?.access_token` check this page used against Supabase.
  | { kind: 'needsVerification'; email: string };

/**
 * Codes are 3–15 characters (`referrals.generateCode` mints 5, admin-assigned links go to 15)
 * from `[A-Z0-9-]` with no framing or doubled hyphen — the seeded house account is literally
 * `SPOT-HOUSE` and REF-004's legacy rows are `SPOT-XXXXXX`. They are stored upper-case and
 * matched upper-case. Anything else arriving in `?ref=` is a typo or a probe, and forwarding it
 * would make Go record an entered-but-invalid code instead of a plain signup.
 */
function cleanInviteCode(raw?: string | null): string {
  const value = (raw ?? '').trim().toUpperCase();
  if (value.length < 3 || value.length > 15) return '';
  if (!/^[A-Z0-9-]+$/.test(value)) return '';
  if (value.startsWith('-') || value.endsWith('-') || value.includes('--')) return '';
  return value;
}

/**
 * The invite code an inbound `/j/<CODE>` redirect left on the URL. `''` when unusable.
 * Structural on `get` so both `URLSearchParams` and Next's `ReadonlyURLSearchParams` fit.
 */
export function inviteCodeFrom(params: { get(name: string): string | null } | null | undefined): string {
  return cleanInviteCode(params?.get('ref'));
}

export type AuthTab = 'signin' | 'signup';

/** Which tab to open. Only an explicit `tab=signup` moves off sign-in. */
export function initialAuthTab(tab: string | null | undefined): AuthTab {
  return (tab ?? '').trim().toLowerCase() === 'signup' ? 'signup' : 'signin';
}

export async function requestSignUp(
  fetchImpl: FetchLike,
  params: { fullName: string; email: string; password: string; referralCode?: string | null },
): Promise<SignUpOutcome> {
  // INVITE-001: `referralCode` used to be dropped here. The proxy and Go have always accepted
  // it (see app/api/auth/register/route.ts), so a web signup from an invite link attributed to
  // the house while the identical link in the app attributed to the referrer.
  const code = cleanInviteCode(params.referralCode);
  const res = await fetchImpl('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: params.fullName,
      email: params.email,
      password: params.password,
      ...(code ? { referralCode: code } : {}),
    }),
  });
  const body = await res.json().catch(() => null);

  if (!res.ok) {
    throw new AuthRequestError(
      (body as { error?: string } | null)?.error || 'Sign up failed. Please try again.',
      res.status,
    );
  }

  const tokens = readTokens(body);
  if (tokens) return { kind: 'session', tokens };
  return { kind: 'needsVerification', email: params.email };
}

/** Redeems the login second factor issued by requestSignIn's `mfaRequired` outcome. */
export async function requestLoginOtpVerify(
  fetchImpl: FetchLike,
  email: string,
  code: string,
): Promise<SessionTokens> {
  const res = await fetchImpl('/api/auth/otp-verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code }),
  });
  const body = await res.json().catch(() => null);

  if (!res.ok) {
    throw new AuthRequestError(
      (body as { error?: string } | null)?.error || 'Verification failed. Please try again.',
      res.status,
    );
  }

  const tokens = readTokens(body);
  if (!tokens) throw new AuthRequestError('Sign in failed. Please try again.');
  return tokens;
}
