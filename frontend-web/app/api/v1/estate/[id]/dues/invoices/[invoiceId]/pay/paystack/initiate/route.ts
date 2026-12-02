import { featureFlags } from '@/src/lib/feature-flags';
import { requireRequestUser } from '@/src/lib/auth/request';
import { proxyToGoBackend } from '@/src/lib/go-backend';
import { errorResponse, handleApiError } from '@/src/lib/api/responses';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Paystack-funded (card/bank-transfer) dues payment for one invoice — the card
// sibling of app/api/v1/estate/dues/[id]/pay, which is wallet-only.
//
// Go owns this rail (backend/internal/estate/paystackcheckout): it creates the
// intent row in public.estate_dues_paystack_intents and reads the SAME
// public.estate_dues_invoices table the wallet path uses, so there is no second
// source of truth here. Both the estate module gate and the rail's own gate are
// checked, and the Go route is gated again server-side (it is not even mounted
// without FEATURE_ESTATE_DUES_PAYSTACK_CHECKOUT_ENABLED), so this is
// belt-and-braces — the same shape as the restaurant initiate route.
//
// Params are validated as UUIDs before proxying: the Go handler interpolates
// them into SQL, and a malformed id would surface as a 500 instead of a 400.
export async function POST(request: Request, ctx: { params: Promise<{ id: string; invoiceId: string }> }) {
  if (!featureFlags.estate()) return errorResponse('Estate management is not available.', 503);
  if (!featureFlags.estateDuesPaystackCheckout()) return errorResponse('Paystack checkout is not available for estate dues.', 503);
  try {
    await requireRequestUser(request);
    const { id, invoiceId } = await ctx.params;
    if (!UUID_RE.test(id)) return errorResponse('Invalid estate ID', 400);
    if (!UUID_RE.test(invoiceId)) return errorResponse('Invalid invoice ID', 400);
    return proxyToGoBackend(request, `/api/finance/estate/${id}/dues/invoices/${invoiceId}/pay/paystack/initiate`);
  } catch (err) { return handleApiError(err); }
}
