import { featureFlags } from '@/src/lib/feature-flags';
import { proxyToGoBackend } from '@/src/lib/go-backend';
import { errorResponse, handleApiError } from '@/src/lib/api/responses';

// Public pool-invite resolve: Go mounts GET /api/finance/mobility/public/pool-invites/:token
// without auth (backend/internal/app/ride_pooling_routes.go — `mobPublic.GET("/pool-invites/:token")`),
// because the person holding an invite link is a stranger: no account, no Supabase session, and the
// sibling [...path] catch-all puts requireRequestUser on every verb, which answered 401 on a link
// that promised the reader a seat. The 43-char base64url token IS the credential here — 32 random
// bytes, single-use, stored only as SHA-256, TTL-clamped to the pool's own join window — exactly as
// the live-share /public/track/:token route already treats its token.
//
// Shape mirrors app/api/v1/mobility/public/track/[token]/route.ts line-for-line: feature gate, then
// token-shape guard, then proxy, then handleApiError. The guard rejects a path that cannot be a
// token before it reaches Go, so a misted or probed path never costs a DB round trip.
export async function GET(request: Request, ctx: { params: Promise<{ token: string }> }) {
  if (!featureFlags.transport()) return errorResponse('Transport is not available.', 503);
  try {
    const { token } = await ctx.params;
    if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) return errorResponse('Invalid invitation', 400);
    const res = await proxyToGoBackend(
      request,
      `/api/finance/mobility/public/pool-invites/${encodeURIComponent(token)}`,
    );
    // The answer names a real trip's coarse route, its seats and its price, and it is only good
    // once: a cached copy lets a second reader see a manifest whose seat is already gone. Go sets
    // the same header on its own response; setting it here covers the 503/400/504 answers this
    // gateway produces, and survives a proxy that forwards an upstream that forgot it.
    res.headers.set('Cache-Control', 'no-store');
    return res;
  } catch (err) { return handleApiError(err); }
}
