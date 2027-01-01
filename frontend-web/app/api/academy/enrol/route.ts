// Learner: start a self-service enrolment on a direct offer. Money is NOT taken here —
// this creates the application + plan + schedule and returns the checkout parameters.
// The client then initializes Paystack with { reference, amount: amountKobo,
// metadata: { plan_id: planId, installment_number: 1 } } and posts the reference to
// /api/academy/enrol/verify (or the webhook settles it).
import { errorResponse, handleApiError, successResponse } from '@/src/lib/api/responses';
import { requireRequestUser } from '@/src/lib/auth/request';
import { createAdminClient } from '@/lib/supabase/server';
import { createSelfEnrolment, type PaymentMode } from '@/src/server/services/academy/directEnrol';
import { isUsablePublishableKey } from '@/src/lib/payments/paystackKey';

export async function POST(request: Request) {
  try {
    const user = await requireRequestUser(request);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return errorResponse('Invalid JSON body', 400);

    const paymentMode = body.paymentMode === 'instalments' || body.paymentMode === 'full'
      ? (body.paymentMode as PaymentMode) : null;
    if (!body.batchId || !body.areaSlug || !paymentMode) {
      return errorResponse('batchId, areaSlug and paymentMode ("full" | "instalments") are required', 400);
    }

    // A4: never serve a checkout this deployment cannot pay. The gate moved
    // here from the panel: an unusable env key (blank, `pk_test_xxx`, no
    // prefix) used to mint a pending application/plan/payment/schedule set
    // first and only THEN halt the client — the learner got an order nobody
    // can charge. Fail closed BEFORE `createSelfEnrolment` so zero rows exist
    // after this refusal. The key itself is never logged.
    const paystackPublicKey = process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY ?? '';
    if (!isUsablePublishableKey(paystackPublicKey)) {
      console.error('[academy/enrol] NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY is unset or unusable — refusing before creating any row');
      return errorResponse('The payment gateway is not configured. Please contact admissions.', 503, 'invalid');
    }

    const idempotencyKey =
      request.headers.get('Idempotency-Key') || request.headers.get('idempotency-key') || crypto.randomUUID();

    const result = await createSelfEnrolment(createAdminClient(), {
      userId: user.id,
      batchId: String(body.batchId),
      areaSlug: String(body.areaSlug),
      paymentMode,
      fullName: String(body.fullName ?? ''),
      email: String(body.email ?? ''),
      phone: String(body.phone ?? ''),
      termsVersion: String(body.termsVersion ?? ''),
      idempotencyKey,
    });
    if (!result.ok) return errorResponse(result.message, result.status, result.code);

    return successResponse(
      { success: true, ...result, paystackPublicKey },
      201,
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') {
      return errorResponse('Authentication required', 401);
    }
    return handleApiError(error, 'Failed to start enrolment');
  }
}
