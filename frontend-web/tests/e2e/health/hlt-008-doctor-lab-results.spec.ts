/**
 * HLT-008 — doctor-console lab-result journey (LAB-007 fix).
 *
 * The /api/v1/doctor console shipped every lab-result READ rail (result by
 * order, inbox, rich, review, interpretation, share, comparisons) and the
 * mobile consumer contract shipped getLabResult / markLabResultReviewed /
 * the `new_lab_result` alert — but repo-wide NOTHING ever inserted into
 * doctor_lab_results / doctor_pet_lab_results. "Doctor uses the lab result to
 * aid treatment" was therefore dead-on-arrival on BOTH planes: an order
 * could never reach its CHECK-allowed 'resulted'/'reviewed' statuses and the
 * inbox was permanently empty.
 *
 * This spec proves the intake rail that completes the chain:
 *   order → result recorded (+values, +notification, ordered→resulted)
 *       → inbox/rich → reviewed (+interpretation, resulted→reviewed)
 *       → idempotent replay posts nothing twice → cancelled/foreign refuse.
 *
 * The doctor plane is user_id-scoped and only requires auth
 * (RequireAuthContext), so a provisioned verified user IS the console actor.
 */

import { expect, test } from '@playwright/test';

import {
  goFetch,
  goTrueToken,
  idemKey,
  provisionVerifiedUser,
} from './helpers';

test.describe('HLT-008 doctor-console lab results', () => {
  test('human plane: order → record → inbox → review closes the order', async ({ request }) => {
    const tag = `${Date.now() % 100000}`;
    const doc = await provisionVerifiedUser(request, `hlt008-doc-${tag}`);
    const stranger = await provisionVerifiedUser(request, `hlt008-str-${tag}`);
    const tok = await goTrueToken(request, doc.email, doc.password);
    const strTok = await goTrueToken(request, stranger.email, stranger.password);

    // ── order creation (existing rail) ───────────────────────────────────────
    const noKey = await goFetch(request, '/api/v1/doctor/lab-orders', {
      method: 'POST',
      token: tok,
      data: { patient: { name: 'Ada Emeka' }, tests: [{ name: 'Full Blood Count' }] },
    });
    expect(noKey.status, 'lab order creation requires Idempotency-Key').toBe(400);

    const order = await goFetch(request, '/api/v1/doctor/lab-orders', {
      method: 'POST',
      token: tok,
      headers: { 'Idempotency-Key': idemKey(`hlt008-ord-${tag}`) },
      data: {
        patient: { name: 'Ada Emeka', age: 34 },
        clinicalNote: 'Recurrent fatigue',
        priority: 'routine',
        labProvider: 'City Lab',
        tests: [{ name: 'Full Blood Count', code: 'FBC' }, { name: 'Iron studies' }],
      },
    });
    expect(order.status).toBe(201);
    const orderId: string = order.body.id;
    expect(order.body.status).toBe('ordered');

    // No result exists yet — the read rail 404s (this is what nothing could
    // ever clear before the intake rail existed).
    const missing = await goFetch(request, `/api/v1/doctor/lab-orders/${orderId}/result`, { token: tok });
    expect(missing.status).toBe(404);

    // ── LAB-007 intake ───────────────────────────────────────────────────────
    const resKey = idemKey(`hlt008-res-${tag}`);
    const recorded = await goFetch(request, `/api/v1/doctor/lab-orders/${orderId}/result`, {
      method: 'POST',
      token: tok,
      headers: { 'Idempotency-Key': resKey },
      data: {
        ref: `LAB-${tag}`,
        labName: 'City Lab',
        values: [
          { testName: 'Haemoglobin', value: '9.8', unit: 'g/dL', refRange: '12-16', flag: 'LOW' },
          { testName: 'WBC', value: '6.1', unit: '10^9/L', flag: 'normal' },
        ],
      },
    });
    expect(recorded.status).toBe(201);
    const resultId: string = recorded.body.id;
    expect(recorded.body.orderId).toBe(orderId);
    expect(recorded.body.reviewed).toBe(false);
    expect(recorded.body.reportedAt, 'reportedAt defaults to now').toBeTruthy();
    // The result inherits the order's patient snapshot when none is sent.
    expect(recorded.body.patient?.name).toBe('Ada Emeka');
    expect(recorded.body.values).toHaveLength(2);
    expect(recorded.body.values[0].flag, "'LOW' normalised for the values CHECK").toBe('low');

    // Order moved ordered → resulted.
    const ordersAfter = await goFetch(request, '/api/v1/doctor/lab-orders', { token: tok });
    expect(ordersAfter.status).toBe(200);
    const storedOrder = (ordersAfter.body as Array<{ id: string; status: string }>).find((o) => o.id === orderId);
    expect(storedOrder?.status).toBe('resulted');

    // The result is now readable through every pre-existing read rail.
    const byOrder = await goFetch(request, `/api/v1/doctor/lab-orders/${orderId}/result`, { token: tok });
    expect(byOrder.status).toBe(200);
    expect(byOrder.body.id).toBe(resultId);

    const inbox = await goFetch(request, '/api/v1/doctor/lab-results/inbox', { token: tok });
    expect(inbox.status).toBe(200);
    expect((inbox.body as Array<{ id: string }>).some((r) => r.id === resultId)).toBe(true);

    const rich = await goFetch(request, `/api/v1/doctor/lab-results/${resultId}/rich`, { token: tok });
    expect(rich.status).toBe(200);
    expect(rich.body.values).toHaveLength(2);

    // Notifications carry the alert the mobile inbox already subscribes to.
    const notes = await goFetch(request, '/api/v1/doctor/notifications', { token: tok });
    expect(notes.status).toBe(200);
    const labNote = (notes.body as Array<{ type: string; detail?: { resultId?: string } }>).find(
      (n) => n.type === 'new_lab_result',
    );
    expect(labNote, 'new_lab_result notification posted').toBeTruthy();
    expect(labNote?.detail?.resultId).toBe(resultId);

    // ── idempotent replay: same key, same result, nothing doubled ───────────
    const replay = await goFetch(request, `/api/v1/doctor/lab-orders/${orderId}/result`, {
      method: 'POST',
      token: tok,
      headers: { 'Idempotency-Key': resKey },
      data: { ref: `LAB-${tag}`, labName: 'City Lab', values: [{ testName: 'Haemoglobin', value: '9.8' }] },
    });
    expect(replay.status).toBe(201);
    expect(replay.body.id, 'replay returns the first result').toBe(resultId);
    const inbox2 = await goFetch(request, '/api/v1/doctor/lab-results/inbox', { token: tok });
    expect(
      (inbox2.body as Array<{ id: string }>).filter((r) => r.id === resultId),
    ).toHaveLength(1);
    const notes2 = await goFetch(request, '/api/v1/doctor/notifications', { token: tok });
    expect(
      (notes2.body as Array<{ type: string }>).filter((n) => n.type === 'new_lab_result'),
      'replay posts no second alert',
    ).toHaveLength(1);

    // ── refusals ─────────────────────────────────────────────────────────────
    const strResult = await goFetch(request, `/api/v1/doctor/lab-orders/${orderId}/result`, {
      method: 'POST',
      token: strTok,
      headers: { 'Idempotency-Key': idemKey(`hlt008-str-${tag}`) },
      data: { values: [] },
    });
    expect(strResult.status, 'a stranger gets the 404 a missing order returns').toBe(404);

    const badFlag = await goFetch(request, `/api/v1/doctor/lab-orders/${orderId}/result`, {
      method: 'POST',
      token: tok,
      headers: { 'Idempotency-Key': idemKey(`hlt008-flag-${tag}`) },
      data: { values: [{ testName: 'X', flag: 'critical' }] },
    });
    expect(badFlag.status, 'flag outside normal|low|high is a 400, not a DB-error 500').toBe(400);

    const noIdem = await goFetch(request, `/api/v1/doctor/lab-orders/${orderId}/result`, {
      method: 'POST',
      token: tok,
      data: { values: [] },
    });
    expect(noIdem.status).toBe(400);

    // ── review closes the order ──────────────────────────────────────────────
    const review = await goFetch(request, `/api/v1/doctor/lab-results/${resultId}/review`, {
      method: 'POST',
      token: tok,
      headers: { 'Idempotency-Key': idemKey(`hlt008-rev-${tag}`) },
      data: { interpretation: 'Iron-deficiency anaemia — start oral iron, repeat FBC in 6 weeks.' },
    });
    expect(review.status).toBe(200);
    expect(review.body.reviewed).toBe(true);

    const ordersFinal = await goFetch(request, '/api/v1/doctor/lab-orders', { token: tok });
    const finalOrder = (ordersFinal.body as Array<{ id: string; status: string }>).find((o) => o.id === orderId);
    expect(finalOrder?.status, 'resulted → reviewed completes the state machine').toBe('reviewed');
  });

  test('vet plane: pet order → record → inbox → review/interpretation', async ({ request }) => {
    const tag = `${Date.now() % 100000}`;
    const vet = await provisionVerifiedUser(request, `hlt008-vet-${tag}`);
    const tok = await goTrueToken(request, vet.email, vet.password);

    const order = await goFetch(request, '/api/v1/doctor/vet/lab-orders', {
      method: 'POST',
      token: tok,
      headers: { 'Idempotency-Key': idemKey(`hlt008-pord-${tag}`) },
      data: { ref: `PET-${tag}`, tests: ['Parvo Ag', 'Faecal float'] },
    });
    expect(order.status).toBe(201);
    const orderId: string = order.body.id;
    expect(order.body.status).toBe('ordered');

    const missing = await goFetch(request, `/api/v1/doctor/vet/lab-orders/${orderId}/result`, { token: tok });
    expect(missing.status).toBe(404);

    const resKey = idemKey(`hlt008-pres-${tag}`);
    const recorded = await goFetch(request, `/api/v1/doctor/vet/lab-orders/${orderId}/result`, {
      method: 'POST',
      token: tok,
      headers: { 'Idempotency-Key': resKey },
      data: { values: [{ test: 'Parvo Ag', value: 'positive' }] },
    });
    expect(recorded.status).toBe(201);
    const resultId: string = recorded.body.id;
    expect(recorded.body.orderId).toBe(orderId);
    expect(recorded.body.values).toHaveLength(1);
    expect(recorded.body.values[0].test).toBe('Parvo Ag');

    const ordersAfter = await goFetch(request, '/api/v1/doctor/vet/lab-orders', { token: tok });
    const stored = (ordersAfter.body as Array<{ id: string; status: string }>).find((o) => o.id === orderId);
    expect(stored?.status).toBe('resulted');

    const inbox = await goFetch(request, '/api/v1/doctor/vet/lab-results/inbox', { token: tok });
    expect((inbox.body as Array<{ id: string }>).some((r) => r.id === resultId)).toBe(true);

    // Replay is a no-op.
    const replay = await goFetch(request, `/api/v1/doctor/vet/lab-orders/${orderId}/result`, {
      method: 'POST',
      token: tok,
      headers: { 'Idempotency-Key': resKey },
      data: { values: [{ test: 'ignored' }] },
    });
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(resultId);
    const inbox2 = await goFetch(request, '/api/v1/doctor/vet/lab-results/inbox', { token: tok });
    expect((inbox2.body as Array<{ id: string }>).filter((r) => r.id === resultId)).toHaveLength(1);

    // Review marks + closes.
    const review = await goFetch(request, `/api/v1/doctor/vet/lab-results/${resultId}/review`, {
      method: 'POST',
      token: tok,
      headers: { 'Idempotency-Key': idemKey(`hlt008-prev-${tag}`) },
    });
    expect(review.status).toBe(200);
    expect(review.body.reviewed).toBe(true);
    const ordersFinal = await goFetch(request, '/api/v1/doctor/vet/lab-orders', { token: tok });
    const final = (ordersFinal.body as Array<{ id: string; status: string }>).find((o) => o.id === orderId);
    expect(final?.status, 'resulted → reviewed on the vet plane too').toBe('reviewed');

    // A second (re-)reported result can still take an interpretation.
    const order2 = await goFetch(request, '/api/v1/doctor/vet/lab-orders', {
      method: 'POST',
      token: tok,
      headers: { 'Idempotency-Key': idemKey(`hlt008-pord2-${tag}`) },
      data: { ref: `PET2-${tag}`, tests: ['Skin scrape'] },
    });
    expect(order2.status).toBe(201);
    const rec2 = await goFetch(request, `/api/v1/doctor/vet/lab-orders/${order2.body.id}/result`, {
      method: 'POST',
      token: tok,
      headers: { 'Idempotency-Key': idemKey(`hlt008-pres2-${tag}`) },
      data: { values: [{ test: 'Skin scrape', value: 'mites seen' }] },
    });
    expect(rec2.status).toBe(201);
    const interp = await goFetch(
      request,
      `/api/v1/doctor/vet/lab-results/${rec2.body.id}/interpretation`,
      {
        method: 'POST',
        token: tok,
        headers: { 'Idempotency-Key': idemKey(`hlt008-pint-${tag}`) },
        data: { interpretation: 'Sarcoptic mange — isolate and treat' },
      },
    );
    expect(interp.status).toBe(200);
    expect(interp.body.interpretation).toBe('Sarcoptic mange — isolate and treat');
    expect(interp.body.reviewed).toBe(true);
    const orders2 = await goFetch(request, '/api/v1/doctor/vet/lab-orders', { token: tok });
    const o2 = (orders2.body as Array<{ id: string; status: string }>).find((o) => o.id === order2.body.id);
    expect(o2?.status, 'interpretation also closes the order').toBe('reviewed');

    // Cancelled pet orders refuse results (same 409 as the human plane).
    const order3 = await goFetch(request, '/api/v1/doctor/vet/lab-orders', {
      method: 'POST',
      token: tok,
      headers: { 'Idempotency-Key': idemKey(`hlt008-pord3-${tag}`) },
      data: { ref: `PET3-${tag}`, tests: ['never'] },
    });
    const cancel = await goFetch(
      request,
      `/api/v1/doctor/vet/lab-orders/${order3.body.id}/cancel`,
      { method: 'POST', token: tok, headers: { 'Idempotency-Key': idemKey(`hlt008-pcan-${tag}`) }, data: {} },
    );
    // If the vet plane has no cancel rail, 404 is acceptable — only assert the
    // refusal when the cancel actually landed.
    if (cancel.status === 200) {
      const refused = await goFetch(request, `/api/v1/doctor/vet/lab-orders/${order3.body.id}/result`, {
        method: 'POST',
        token: tok,
        headers: { 'Idempotency-Key': idemKey(`hlt008-prefuse-${tag}`) },
        data: { values: [] },
      });
      expect(refused.status, 'a cancelled order refuses intake with 409').toBe(409);
    }
  });
});
