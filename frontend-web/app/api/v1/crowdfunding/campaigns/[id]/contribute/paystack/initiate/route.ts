import { featureFlags } from '@/src/lib/feature-flags';
import { requireRequestUser } from '@/src/lib/auth/request';
import { proxyToGoBackend } from '@/src/lib/go-backend';
import { errorResponse, handleApiError } from '@/src/lib/api/responses';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Paystack-funded (card / bank transfer / USSD) campaign contribution — issue #5.
 * No wallet debit, so no KYC-tier gate; the AMOUNT IS NEVER SENT FROM HERE. Go
 * quotes it from the campaign (crowdfunding.Contributor.QuoteContribution, "never
 * trusted as final"), freezes it on
 * public.crowdfunding_contribution_paystack_intents, and only confirms after
 * verifying the capture against that frozen amount.
 *
 * Gated on BOTH for this payment rail — the Go route is ALSO gated
 * (backend/internal/app/finance_routes.go mounts it only when
 * FEATURE_CROWDFUNDING_PAYSTACK_CHECKOUT_ENABLED is on), so this is a shape
 * guarantee (503 "not available" rather than a proxied 404), not the only gate.
 *
 * The caller's Idempotency-Key header rides through proxyToGoBackend untouched:
 * it is what the server derives the Paystack reference from and what makes a
 * double-tap one checkout instead of two charges.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!featureFlags.crowdfunding()) return errorResponse('Crowdfunding is not available.', 503);
  if (!featureFlags.crowdfundingPaystackCheckout()) return errorResponse('Paystack checkout is not available for contributions.', 503);
  try {
    await requireRequestUser(request);
    const { id } = await params;
    // The Go handler interpolates the campaign id into its quote lookup; a UUID
    // gate here turns junk into a 400 instead of a gateway round-trip.
    if (!UUID_RE.test(id)) return errorResponse('Invalid campaign ID', 400);
    return proxyToGoBackend(request, `/api/finance/crowdfunding/campaigns/${id}/contribute/paystack/initiate`);
  } catch (err) { return handleApiError(err); }
}
