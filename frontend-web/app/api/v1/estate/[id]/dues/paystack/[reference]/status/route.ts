import { featureFlags } from '@/src/lib/feature-flags';
import { requireRequestUser } from '@/src/lib/auth/request';
import { proxyToGoBackend } from '@/src/lib/go-backend';
import { errorResponse, handleApiError } from '@/src/lib/api/responses';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Paystack references are the provider's own opaque string, not a UUID; the Go
// handler looks it up by exact match in estate_dues_paystack_intents, so the
// proxy only needs to refuse path-traversal and oversized junk.
const REFERENCE_RE = /^[A-Za-z0-9_-]{1,120}$/;

// Poll the state of a card dues checkout after the Paystack redirect returns.
// The webhook confirms the invoice when it can; this is the client-visible
// answer, and it is what a "we haven't seen your payment yet" screen needs.
export async function GET(request: Request, ctx: { params: Promise<{ id: string; reference: string }> }) {
  if (!featureFlags.estate()) return errorResponse('Estate management is not available.', 503);
  if (!featureFlags.estateDuesPaystackCheckout()) return errorResponse('Paystack checkout is not available for estate dues.', 503);
  try {
    await requireRequestUser(request);
    const { id, reference } = await ctx.params;
    if (!UUID_RE.test(id)) return errorResponse('Invalid estate ID', 400);
    if (!REFERENCE_RE.test(reference)) return errorResponse('Invalid payment reference', 400);
    return proxyToGoBackend(request, `/api/finance/estate/${id}/dues/paystack/${reference}/status`);
  } catch (err) { return handleApiError(err); }
}
