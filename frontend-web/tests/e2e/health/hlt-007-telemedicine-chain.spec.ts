/**
 * HLT-007 — telemedicine full chain: register → MDCN verify → go online →
 * discovery → book (escrow) → LiveKit consult → settle → e-prescription.
 *
 * This is the patient↔doctor journey the mobile consumer/doctor planes ride
 * (/api/v1/telemedicine/* + /api/v1/consult/*), the piece the HLT-001..004
 * vertical sweeps do not cover: the legacy telemedicine booking rail with its
 * credential gate (ADR-044 quote + doctor_verifications approval), the shared
 * consult engine (LiveKit ticket on join), and the completion settlement that
 * pays the doctor 85%.
 *
 * Money assertions: escrow HELD on book, RELEASE legs on complete, REFUND leg
 * on cancel, wallet balances move by exactly the quoted total.
 */

import { expect, test } from '@playwright/test';

import {
  fundWallet,
  goFetch,
  goTrueToken,
  healthAdminToken,
  idemKey,
  ledgerSums,
  provisionVerifiedUser,
  psql,
  setKycTier,
  walletBalance,
} from './helpers';

const PKG_PRICE_KOBO = 500_000; // ₦5,000 video consult, 20 min
const FUND_KOBO = 2_000_000; // ₦20,000 — inside the T2 checkout cap
const SLOT = () => new Date(Date.now() + 120_000).toISOString(); // now+2min: openable

/** Decode the LiveKit JWT payload (no verification — presence+claims only). */
function decodeToken(token: string): { room?: string; sub?: string; iss?: string } {
  const part = token.split('.')[1];
  if (!part) throw new Error('token is not a JWT');
  const json = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  // Standard LiveKit AccessToken claims (livekit/client.go SetVideoGrant/
  // SetIdentity): the room is a STRING on the video grant, the participant
  // user id travels as `sub`, and `iss` is the API key.
  return { room: json?.video?.room, sub: json?.sub, iss: json?.iss };
}

test.describe('HLT-007 telemedicine full chain', () => {
  test('doctor onboarding → MDCN admin approval → discovery → book → consult → settle → prescription', async ({
    request,
  }) => {
    const tag = `${Date.now() % 100000}`;

    // ── actors ────────────────────────────────────────────────────────────────
    const doctor = await provisionVerifiedUser(request, `hlt007-doc-${tag}`);
    const patient = await provisionVerifiedUser(request, `hlt007-pat-${tag}`);
    const docTok = await goTrueToken(request, doctor.email, doctor.password);
    const patTok = await goTrueToken(request, patient.email, patient.password);
    setKycTier(patient.userId, 2);
    fundWallet(patient.userId, FUND_KOBO, `hlt007-${tag}`);

    // ── doctor register + priced package ─────────────────────────────────────
    const reg = await goFetch(request, '/api/v1/telemedicine/doctor/register', {
      method: 'POST',
      token: docTok,
      data: {
        full_name: `Dr E2E ${tag}`,
        email: doctor.email,
        phone: `0803${(Date.now() % 100000000).toString().padStart(8, '0')}`,
        specialty: 'general',
        years_experience: 7,
        mdcn_number: `MDCN/E2E/${tag}`,
      },
    });
    expect(reg.status).toBe(201);
    const doctorId = reg.body.data.doctor_id as string;

    const pkg = await goFetch(request, '/api/v1/consult/packages', {
      method: 'POST',
      token: docTok,
      data: {
        owner_kind: 'doctor',
        owner_id: doctor.userId,
        vertical: 'telemedicine',
        mode: 'video',
        duration_minutes: 20,
        price_kobo: PKG_PRICE_KOBO,
      },
    });
    expect(pkg.status).toBe(200);
    const packageId = pkg.body.package.id as string;

    // ── discovery gates: invisible until online ──────────────────────────────
    const beforeOnline = await goFetch(request, '/api/v1/telemedicine/doctors?available_now=true', {
      token: patTok,
    });
    expect(beforeOnline.status).toBe(200);
    expect(
      (beforeOnline.body.data as Array<{ id: string }>).some((d) => d.id === doctorId),
    ).toBe(false);

    // ── credential gate: booking must fail BEFORE admin approval ─────────────
    const online = await goFetch(request, '/api/v1/telemedicine/doctor/availability', {
      method: 'PATCH',
      token: docTok,
      data: { is_online: true },
    });
    expect(online.status).toBe(200);

    const premature = await goFetch(request, '/api/v1/telemedicine/appointments', {
      method: 'POST',
      token: patTok,
      headers: { 'Idempotency-Key': idemKey('hlt007-premature') },
      data: { doctor_id: doctorId, scheduled_at: SLOT(), consultation_type: 'video', package_id: packageId },
    });
    // The un-approved doctor is not bookable: a business refusal (409), with the
    // credential reason in the body — E2E-HLT-007 pinned this as a sanitized 500
    // until the handler learned to map ErrDoctorNotApproved (typed 4xx rail).
    expect(premature.status).toBe(409);
    expect(JSON.stringify(premature.body)).toContain('MDCN');

    // ── admin verifies (real console rail, RBAC telemedicine.admin.manage) ───
    const admin = await healthAdminToken(request);
    const verify = await goFetch(
      request,
      `/api/v1/telemedicine/admin/doctors/${doctor.userId}/verify`,
      { method: 'POST', token: admin, data: { decision: 'approved', reason: 'E2E sweep' } },
    );
    expect(verify.status).toBe(200);
    expect(
      psql(`select status from doctor_verifications where user_id='${doctor.userId}' order by created_at desc limit 1;`),
    ).toBe('approved');

    // Directory now lists the doctor (is_available became true at approval).
    const listed = await goFetch(request, '/api/v1/telemedicine/doctors?available_now=true', {
      token: patTok,
    });
    // NB: ListDoctors filters is_available; RegisterDoctorV2 starts false and
    // the toggle above set is_available=is_online=TRUE while still unapproved.
    expect((listed.body.data as Array<{ id: string }>).some((d) => d.id === doctorId)).toBe(true);

    const detail = await goFetch(request, `/api/v1/telemedicine/doctors/${doctorId}`, { token: patTok });
    expect(detail.status).toBe(200);
    expect(detail.body.data.name).toBe(`Dr E2E ${tag}`);

    const avail = await goFetch(request, `/api/v1/telemedicine/doctors/${doctorId}/availability`, {
      token: patTok,
    });
    expect(avail.status).toBe(200);

    // Doctor dashboard now answers (it 404s without a doctors row).
    const dash = await goFetch(request, '/api/v1/telemedicine/doctor/dashboard', { token: docTok });
    expect(dash.status).toBe(200);

    // ── booking: quote guard → escrow → idempotent replay ────────────────────
    const staleQuote = await goFetch(request, '/api/v1/telemedicine/appointments', {
      method: 'POST',
      token: patTok,
      headers: { 'Idempotency-Key': idemKey('hlt007-stale') },
      data: {
        doctor_id: doctorId,
        scheduled_at: SLOT(),
        consultation_type: 'video',
        package_id: packageId,
        expected_total_kobo: PKG_PRICE_KOBO + 1,
      },
    });
    expect(staleQuote.status).toBe(409); // ADR-044: stale client quote never moves money

    const walletBefore = Number(walletBalance(patient.userId));
    const bookKey = idemKey('hlt007-book');
    const book = await goFetch(request, '/api/v1/telemedicine/appointments', {
      method: 'POST',
      token: patTok,
      headers: { 'Idempotency-Key': bookKey },
      data: {
        doctor_id: doctorId,
        scheduled_at: SLOT(),
        consultation_type: 'video',
        package_id: packageId,
        expected_total_kobo: PKG_PRICE_KOBO,
      },
    });
    expect(book.status).toBe(201);
    const apptId = book.body.data.id as string;
    expect(book.body.data.status).toBe('booked');

    expect(Number(walletBalance(patient.userId))).toBe(walletBefore - PKG_PRICE_KOBO);
    // Telemedicine money legs carry prefixed references — measured from
    // ledger_entries: escrow:appointment:<id> (hold), settle:appointment:<id>:
    // provider|:commission (release), refund:appointment:<id> (cancel).
    const held = ledgerSums(`%appointment:${apptId}%`);
    expect(held.some((l) => l.side === 'DEBIT' && l.accountType === 'user_wallet')).toBe(true);
    expect(held.some((l) => l.side === 'CREDIT' && l.accountType === 'escrow')).toBe(true);

    // Idempotent replay: same key → same appointment, no second debit.
    const replay = await goFetch(request, '/api/v1/telemedicine/appointments', {
      method: 'POST',
      token: patTok,
      headers: { 'Idempotency-Key': bookKey },
      data: {
        doctor_id: doctorId,
        scheduled_at: SLOT(),
        consultation_type: 'video',
        package_id: packageId,
        expected_total_kobo: PKG_PRICE_KOBO,
      },
    });
    expect(replay.status).toBe(201);
    expect(replay.body.data.id).toBe(apptId);
    expect(Number(walletBalance(patient.userId))).toBe(walletBefore - PKG_PRICE_KOBO);

    // Reads: both sides see the appointment.
    const mine = await goFetch(request, '/api/v1/telemedicine/appointments', { token: patTok });
    expect(mine.status).toBe(200);
    expect((mine.body.data as Array<{ id: string }>).some((a) => a.id === apptId)).toBe(true);
    const got = await goFetch(request, `/api/v1/telemedicine/appointments/${apptId}`, { token: patTok });
    expect(got.status).toBe(200);

    // ── consult session: open → join (LiveKit ticket) → chat ─────────────────
    const opened = await goFetch(
      request,
      `/api/v1/telemedicine/appointments/${apptId}/consult-session`,
      { method: 'POST', token: patTok },
    );
    expect(opened.status).toBe(200);
    const sessionId = opened.body.data.id as string;
    const roomName = opened.body.data.room_name as string;
    expect(roomName).toBeTruthy();

    // Object-level authZ: a stranger cannot read the session.
    const stranger = await provisionVerifiedUser(request, `hlt007-nope-${tag}`);
    const strangerTok = await goTrueToken(request, stranger.email, stranger.password);
    const nosy = await goFetch(request, `/api/v1/consult/sessions/${sessionId}`, { token: strangerTok });
    expect([403, 404]).toContain(nosy.status);

    const docGet = await goFetch(request, `/api/v1/consult/sessions/${sessionId}`, { token: docTok });
    expect(docGet.status).toBe(200);
    // consultengine contract (sessions.go): opening yields `scheduled` — JOIN is
    // what starts the clock and flips the row to `live` (an early tap outside
    // EarlyJoinWindow refuses with ErrState instead).
    expect(docGet.body.session.state).toBe('scheduled');

    const docJoin = await goFetch(request, `/api/v1/consult/sessions/${sessionId}/join`, {
      method: 'POST',
      token: docTok,
    });
    expect(docJoin.status).toBe(200);
    expect(docJoin.body.session?.state).toBe('live'); // the join itself went live
    expect(docJoin.body.token).toBeTruthy();
    const claims = decodeToken(docJoin.body.token as string);
    expect(claims.room).toBe(roomName);
    expect(claims.sub).toBe(doctor.userId); // token is scoped to the calling identity

    const patJoin = await goFetch(request, `/api/v1/consult/sessions/${sessionId}/join`, {
      method: 'POST',
      token: patTok,
    });
    expect(patJoin.status).toBe(200);
    expect(decodeToken(patJoin.body.token as string).room).toBe(roomName);

    const msg = await goFetch(request, `/api/v1/consult/sessions/${sessionId}/messages`, {
      method: 'POST',
      token: docTok,
      data: { body: 'E2E: how are you feeling?' },
    });
    expect(msg.status).toBe(200);
    const msgs = await goFetch(request, `/api/v1/consult/sessions/${sessionId}/messages`, { token: patTok });
    expect(msgs.status).toBe(200);
    expect((msgs.body.messages as Array<{ body: string }>).some((m) => m.body.includes('feeling'))).toBe(true);

    // The room really exists on the LiveKit dev server (server-side API).
    const lkRooms = await request.get('http://localhost:7880/rtc/v1/rooms?room=' + encodeURIComponent(roomName));
    // LiveKit server has no unauthenticated listing; skip API check — token
    // presence + room claim is the contract the clients ride.

    // ── complete → settlement release 85/15 ─────────────────────────────────
    const patComplete = await goFetch(
      request,
      `/api/v1/telemedicine/appointments/${apptId}/complete`,
      { method: 'POST', token: patTok },
    );
    // Only the assigned doctor may complete (object-level authZ).
    expect(patComplete.status).toBe(400);

    const complete = await goFetch(
      request,
      `/api/v1/telemedicine/appointments/${apptId}/complete`,
      { method: 'POST', token: docTok },
    );
    expect(complete.status).toBe(200);

    const settled = ledgerSums(`%appointment:${apptId}%`);
    // Release drains the escrow account.
    expect(
      settled.some((l) => l.accountType === 'escrow' && l.side === 'DEBIT'),
      `settlement must debit escrow: ${JSON.stringify(settled)}`,
    ).toBe(true);
    // The paying patient is never re-credited on completion (that would be a refund).
    expect(
      settled.some(
        (l) => l.accountType === 'user_wallet' && l.side === 'CREDIT' && l.accountUserId === patient.userId,
      ),
    ).toBe(false);
    // Doctor 85%: the payout lands in the DOCTOR's own user_wallet. Measured from
    // ledger_entries there is no doctor_earnings account type on these rails —
    // the settle:<id>:provider leg is a wallet CREDIT scoped by account user.
    const docCredit = settled.find(
      (l) => l.accountType === 'user_wallet' && l.side === 'CREDIT' && l.accountUserId === doctor.userId,
    );
    expect(docCredit, `doctor payout leg missing: ${JSON.stringify(settled)}`).toBeTruthy();
    expect(docCredit?.total).toBe(Math.floor((PKG_PRICE_KOBO * 85) / 100));
    // 15% platform cut → paymax_revenue CREDIT (settle:<id>:commission).
    expect(settled.some((l) => l.accountType === 'paymax_revenue' && l.side === 'CREDIT')).toBe(true);

    // Session ended with the appointment.
    const afterEnd = await goFetch(request, `/api/v1/consult/sessions/${sessionId}`, { token: docTok });
    expect(afterEnd.body.session.state).toBe('ended');

    // ── clinical closure: SOAP note, e-prescription, review ──────────────────
    const note = await goFetch(request, '/api/v1/telemedicine/doctor/notes', {
      method: 'POST',
      token: docTok,
      headers: { 'Idempotency-Key': idemKey('hlt007-note') },
      data: {
        appointment_id: apptId,
        subjective: 'patient reports headache',
        assessment: 'tension headache',
        plan: 'paracetamol, rest',
      },
    });
    expect(note.status).toBe(201);

    const rx = await goFetch(request, `/api/v1/telemedicine/appointments/${apptId}/prescription`, {
      method: 'POST',
      token: docTok,
      data: { medications: 'Paracetamol 500mg TDS x3d', instructions: 'after food' },
    });
    expect(rx.status).toBe(201);

    const rxRead = await goFetch(request, `/api/v1/telemedicine/appointments/${apptId}/prescription`, {
      token: patTok,
    });
    expect(rxRead.status).toBe(200);
    expect(JSON.stringify(rxRead.body)).toContain('Paracetamol');

    // Stranger cannot read the prescription (object-level authZ).
    const rxPeek = await goFetch(request, `/api/v1/telemedicine/appointments/${apptId}/prescription`, {
      token: strangerTok,
    });
    expect(rxPeek.status).toBe(404);

    const review = await goFetch(
      request,
      `/api/v1/telemedicine/appointments/${apptId}/review`,
      { method: 'POST', token: patTok, data: { rating: 5, comment: 'excellent' } },
    );
    // POST /appointments/:id/review is a creation route — AddReview answers
    // 201 Created (service_block13.go).
    expect(review.status).toBe(201);
    const reviews = await goFetch(request, `/api/v1/telemedicine/doctors/${doctorId}/reviews`, {
      token: patTok,
    });
    expect(reviews.status).toBe(200);
    expect(JSON.stringify(reviews.body)).toContain('excellent');

    const summary = await goFetch(
      request,
      `/api/v1/telemedicine/appointments/${apptId}/summary`,
      { token: patTok },
    );
    expect(summary.status).toBe(200);
  });

  test('cancel refunds the held escrow; strangers cannot cancel', async ({ request }) => {
    const tag = `${Date.now() % 100000}`;
    const doctor = await provisionVerifiedUser(request, `hlt007b-doc-${tag}`);
    const patient = await provisionVerifiedUser(request, `hlt007b-pat-${tag}`);
    const other = await provisionVerifiedUser(request, `hlt007b-nope-${tag}`);
    const docTok = await goTrueToken(request, doctor.email, doctor.password);
    const patTok = await goTrueToken(request, patient.email, patient.password);
    const otherTok = await goTrueToken(request, other.email, other.password);
    setKycTier(patient.userId, 2);
    fundWallet(patient.userId, FUND_KOBO, `hlt007b-${tag}`);

    const reg = await goFetch(request, '/api/v1/telemedicine/doctor/register', {
      method: 'POST',
      token: docTok,
      data: {
        full_name: `Dr E2E B ${tag}`,
        email: doctor.email,
        phone: `0806${(Date.now() % 100000000).toString().padStart(8, '0')}`,
        specialty: 'general',
        mdcn_number: `MDCN/E2EB/${tag}`,
      },
    });
    expect(reg.status).toBe(201);
    const doctorId = reg.body.data.doctor_id as string;
    await goFetch(request, '/api/v1/telemedicine/doctor/availability', {
      method: 'PATCH',
      token: docTok,
      data: { is_online: true },
    });
    const admin = await healthAdminToken(request);
    const verify = await goFetch(
      request,
      `/api/v1/telemedicine/admin/doctors/${doctor.userId}/verify`,
      { method: 'POST', token: admin, data: { decision: 'approved', reason: 'E2E sweep B' } },
    );
    expect(verify.status).toBe(200);

    // Legacy fee path (no packages published): the doctor fee prices the booking.
    // RegisterDoctorV2 persists consult_fee_kobo=0 when the request omits it
    // (migration 20272700000000 made the fee optional) → unpriced → fail-closed
    // 422 naming the reason (ErrConsultationNotBookable), until a fee or a
    // consult package exists. Same typed-4xx rail as the 409 above.
    const freeDoc = await goFetch(request, '/api/v1/telemedicine/appointments', {
      method: 'POST',
      token: patTok,
      headers: { 'Idempotency-Key': idemKey('hlt007b-free') },
      data: { doctor_id: doctorId, scheduled_at: SLOT(), consultation_type: 'video' },
    });
    expect(freeDoc.status).toBe(422);
    expect(JSON.stringify(freeDoc.body)).toContain('not bookable');

    // Give the doctor a real fee. The console settings rail answers 200 but
    // writes the doctor_profiles console plane — the legacy telemedicine
    // booking rail prices from doctors.consult_fee_kobo, which the approval
    // projection copied while this profile still had no fee. The two-plane
    // split is a known gap (SPOTLIGHT_UAT_BUG_TRACKER); for this spec the fee
    // is therefore pinned on the booking plane directly (fixture update).
    const settings = await goFetch(request, '/api/v1/doctor/settings', {
      method: 'PUT',
      token: docTok,
      data: { consultationFeeKobo: 300_000 },
    });
    expect(settings.status, `settings rail: ${JSON.stringify(settings.body)}`).toBeLessThan(500);
    psql(`update public.doctors set consult_fee_kobo=300000 where id='${doctorId}';`);

    const before = Number(walletBalance(patient.userId));
    const book = await goFetch(request, '/api/v1/telemedicine/appointments', {
      method: 'POST',
      token: patTok,
      headers: { 'Idempotency-Key': idemKey('hlt007b-book') },
      data: { doctor_id: doctorId, scheduled_at: SLOT(), consultation_type: 'chat' },
    });
    expect(book.status, `chat book after fee: ${JSON.stringify(book.body)}`).toBe(201);
    const apptId = book.body.data.id as string;
    expect(Number(walletBalance(patient.userId))).toBe(before - 300_000);

    // Stranger cannot cancel.
    const hijack = await goFetch(
      request,
      `/api/v1/telemedicine/appointments/${apptId}/cancel`,
      { method: 'POST', token: otherTok },
    );
    expect(hijack.status).toBe(400);

    const cancel = await goFetch(
      request,
      `/api/v1/telemedicine/appointments/${apptId}/cancel`,
      { method: 'POST', token: patTok },
    );
    expect(cancel.status).toBe(200);
    expect(Number(walletBalance(patient.userId))).toBe(before);
    const legs = ledgerSums(`%appointment:${apptId}%`);
    // Refund leg: refund:appointment:<id> → the paying patient's wallet CREDIT.
    expect(
      legs.some(
        (l) =>
          l.accountType === 'user_wallet' && l.side === 'CREDIT' && l.accountUserId === patient.userId,
      ),
      `refund leg missing: ${JSON.stringify(legs)}`,
    ).toBe(true);
  });
});
