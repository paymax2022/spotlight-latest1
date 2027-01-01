// Learner: "the sheet says paid" is not proof. This route proxies the Go confirm
// rail (provider re-verify + ledger journal, same as installments/pay) and only
// on rail success runs the seat-guarded confirm_direct_enrolment RPC.
// Timeout/failure -> honest pending; the webhook path may still settle it.
import { errorResponse, handleApiError, successResponse } from '@/src/lib/api/responses';
import { requireRequestUser } from '@/src/lib/auth/request';
import { createAdminClient } from '@/lib/supabase/server';
import { proxyToGoBackend } from '@/src/lib/go-backend';
import { sendTransactionalEmail } from '@/src/lib/email';
import { ensureEnrollment } from '@/src/server/services/academy';
import { settleSelfEnrolment } from '@/src/server/services/academy/directEnrol';

export async function POST(request: Request) {
  try {
    const user = await requireRequestUser(request);
    const body = (await request.json().catch(() => null)) as { enrolmentId?: string; reference?: string } | null;
    if (!body?.enrolmentId) return errorResponse('enrolmentId is required', 400);

    const supabase = createAdminClient();
    // IM-1: all three row reads fail CLOSED. A transport error used to fall
    // through as "not found" (404) or "plan missing" (500) — both lie about
    // the order. 503 + a log line instead; the deliberate rail-fault→pending
    // behaviour further down (R14) stays exactly as it was.
    const { data: enrolment, error: enrolmentReadError } = await supabase
      .from('academy_self_enrolments').select('*').eq('id', body.enrolmentId).maybeSingle();
    if (enrolmentReadError) {
      console.error('[academy/enrol/verify] enrolment read failed', enrolmentReadError);
      return errorResponse('We could not check this enrolment — try again in a moment.', 503);
    }
    if (!enrolment) return errorResponse('Enrolment not found', 404);
    if (enrolment.user_id !== user.id) return errorResponse('Forbidden', 403);

    const status = String(enrolment.status);
    if (status === 'paid') return successResponse({ success: true, status: 'approved' });
    if (status !== 'pending' && status !== 'failed') {
      return errorResponse('This enrolment needs academy staff review', 409);
    }

    // R15: canonical reference from the row. A client-echoed reference could mint
    // fresh idempotency keys for the same payment and diverge from the ledger.
    const reference = String(enrolment.paystack_reference);
    const applicationId = String(enrolment.application_id);
    const { data: plan, error: planReadError } = await supabase
      .from('academy_installment_plans').select('id').eq('application_id', applicationId).maybeSingle();
    if (planReadError) {
      console.error('[academy/enrol/verify] plan read failed', planReadError);
      return errorResponse('We could not check this enrolment — try again in a moment.', 503);
    }
    if (!plan) return errorResponse('Tuition plan not found for this enrolment', 500);
    const planId = String((plan as { id: string }).id);
    const { data: payment, error: paymentReadError } = await supabase
      .from('academy_installment_payments').select('id').eq('plan_id', planId).eq('installment_number', 1).maybeSingle();
    if (paymentReadError) {
      console.error('[academy/enrol/verify] first-payment read failed', paymentReadError);
      return errorResponse('We could not check this enrolment — try again in a moment.', 503);
    }
    if (!payment) return errorResponse('First payment row not found', 500);
    const paymentId = String((payment as { id: string }).id);

    const upstream = await proxyToGoBackend(request, '/api/finance/academy/tuition/confirm', {
      method: 'POST',
      body: { planId, paymentId, reference },
      headers: { 'Idempotency-Key': `academy-tuition-confirm:${paymentId}:${reference}` },
    });

    if (upstream.status === 409) {
      const passthrough = upstream.clone(); // R16: the .json() read below consumes the body; keep a clone for passthrough
      const collision = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      if (collision.code !== 'idempotency_collision') return passthrough;
    } else if (!upstream.ok) {
      // R14: honest pending, but never silent — a broken confirm wire (401/403/400
      // contract drift, proxy 429/504) must be attributable in logs.
      console.warn('[academy/enrol/verify] confirm rail not ok', { status: upstream.status, paymentId, reference });
      return successResponse({ success: true, status: 'pending' });
    }

    const settled = await settleSelfEnrolment(supabase, String(enrolment.id));
    if (settled.result === 'approved' && settled.applicationId) {
      await ensureEnrollment(supabase, settled.applicationId).catch((e) => {
        console.error('[academy/enrol/verify] enrolment failed after settle', e);
      });
      const { data: app } = await supabase
        .from('academy_applications').select('full_name, email').eq('id', settled.applicationId).maybeSingle();
      const applicant = app as { full_name?: string; email?: string } | null;
      if (applicant?.email) {
        const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3001';
        await sendTransactionalEmail({
          to: applicant.email,
          subject: 'Spotlight Film Academy — Enrolment Confirmed',
          text: `Hello ${applicant.full_name},\n\nYour payment is verified and your classroom is unlocked.\n\n${siteUrl}/film-academy/dashboard\n\nSpotlight Film Academy Team`,
          html: `<div style="font-family:Arial,sans-serif;color:#111827;"><h2>Enrolment Confirmed</h2><p>Hello <strong>${applicant.full_name}</strong>, your payment (ref ${reference}) is verified and your classroom is unlocked.</p><p><a href="${siteUrl}/film-academy/dashboard">Open your dashboard</a></p></div>`,
        }).catch(() => {});
      }
    }
    return successResponse({ success: true, status: settled.result === 'noop' ? 'approved' : settled.result });
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') {
      return errorResponse('Authentication required', 401);
    }
    return handleApiError(error, 'Failed to verify enrolment payment');
  }
}
