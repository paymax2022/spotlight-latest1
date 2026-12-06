import { featureFlags } from '@/src/lib/feature-flags';
import { requireRequestUser } from '@/src/lib/auth/request';
import { proxyToGoBackend } from '@/src/lib/go-backend';
import { errorResponse, handleApiError } from '@/src/lib/api/responses';

// Paystack references are the provider's own opaque string, not a UUID; the Go
// handler looks the intent up by exact match in
// crowdfunding_contribution_paystack_intents, so the proxy only needs to refuse
// path-traversal and oversized junk. The class is deliberately the SAME one Go
// accepts (paystackcheckout/model.go idempotencyKeyRe `^[A-Za-z0-9-]+$`, plus the
// 'cfcontrib-' prefix): '.' and '=' are legal to Paystack but no key the server
// will accept can contain them, and '_' — which the old class allowed — is a
// character the gateway refuses outright.
const REFERENCE_RE = /^[A-Za-z0-9-]{1,120}$/;

/**
 * Poll the state of a card contribution after the in-app SDK reports success —
 * issue #5's status resolver read.
 *
 * Two things make this route load-bearing rather than a convenience: the shared
 * webhook pipeline confirms when it can, but Paystack cannot reach a local or
 * preview backend, so the payer's own poll is what settles a donation in
 * development; and Go's CheckStatus VERIFIES with Paystack on the way through, so
 * this read is also the confirmation trigger. That is why it authenticates: Go
 * answers 404 for a reference the caller does not own, and an unguarded version of
 * this route would let any signed-in user drive the verify/claim/refund path for a
 * stranger's charge.
 */
export async function GET(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  if (!featureFlags.crowdfunding()) return errorResponse('Crowdfunding is not available.', 503);
  if (!featureFlags.crowdfundingPaystackCheckout()) return errorResponse('Paystack checkout is not available for contributions.', 503);
  try {
    await requireRequestUser(request);
    const { reference } = await ctx.params;
    if (!REFERENCE_RE.test(reference)) return errorResponse('Invalid payment reference', 400);
    return proxyToGoBackend(request, `/api/finance/crowdfunding/contributions/paystack/${reference}/status`);
  } catch (err) { return handleApiError(err); }
}
