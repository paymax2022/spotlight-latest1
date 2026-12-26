/**
 * The void dialog's 409 path, rendered.
 *
 * The contract says a void is refused with 409 / POOL_STATE_CONFLICT — and the handler uses
 * that ONE code for THREE states (backend/internal/transport/admin_pooling.go `VoidPool`):
 * SETTLED, an already-voided CANCELLED pool, and anything off the voidable part of the ladder
 * (IN_TRIP in practice). Only the first two are terminal. So this test pins:
 *   1. the SETTLED refusal names the refund rail and promises nothing will change;
 *   2. its retry affordance is GONE (a red toast plus an enabled button trains operators to
 *      click until something changes, which is how a settled commission gets poked at);
 *   3. an IN_TRIP refusal says something DIFFERENT and keeps the button, because there the
 *      next step is a re-read, not a refund;
 *   4. the reason is required before any request goes out, and exactly one request goes out
 *      for the attempt the operator made.
 *
 * The JSX-free half of the same rule — which retry value blocks what — is specified in
 * VoidPoolDialog.gate.test.ts, which runs in the node environment.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockVoid = vi.fn();
// The real module is spread back in, so `PoolAdminError` here is the actual class and
// `isSettledConflict` inside the dialog still recognises the instances the test throws.
vi.mock('@/services/poolingAdminService', async () => ({
  ...(await vi.importActual<typeof import('@/services/poolingAdminService')>('@/services/poolingAdminService')),
  voidPool: (...a: unknown[]) => mockVoid(...a),
}));

import { PoolAdminError } from '@/services/poolingAdminService';
import { VoidPoolDialog } from './VoidPoolDialog';

/** Verbatim from the Go handler, so a paraphrase in the copy table cannot pass this. */
function settledConflict(): PoolAdminError {
  return new PoolAdminError(
    'this pool is settled — a captured commission goes back through the refund rail, not a void [POOL_STATE_CONFLICT]',
    409,
    'POOL_STATE_CONFLICT',
  );
}

function inTripConflict(): PoolAdminError {
  return new PoolAdminError(
    'this pool is IN_TRIP and cannot be voided [POOL_STATE_CONFLICT]',
    409,
    'POOL_STATE_CONFLICT',
  );
}

beforeEach(() => { mockVoid.mockReset(); });
afterEach(() => cleanup());

async function voidWith(reason: string, poolState = 'IN_TRIP') {
  render(
    <VoidPoolDialog
      poolId="pool_9f3a"
      poolState={poolState}
      stateVersion={4}
      seatsTaken={3}
      onClose={() => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText(/Reason for the void/i), { target: { value: reason } });
  fireEvent.click(screen.getByRole('button', { name: /Void pool/i }));
  await waitFor(() => expect(mockVoid).toHaveBeenCalled());
}

describe('VoidPoolDialog', () => {
  it('refuses to send a void without a reason, and says why', () => {
    render(
      <VoidPoolDialog poolId="pool_9f3a" poolState="CONFIRMED" stateVersion={2} seatsTaken={2} onClose={() => {}} />,
    );
    const submit = screen.getByRole('button', { name: /Void pool/i }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(screen.getByText(/Required\. 3–500 characters/i)).toBeTruthy();
    expect(mockVoid).not.toHaveBeenCalled();

    // Too short is still no reason at all.
    fireEvent.change(screen.getByLabelText(/Reason for the void/i), { target: { value: 'x' } });
    expect((screen.getByRole('button', { name: /Void pool/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/at least 3 characters/i)).toBeTruthy();
    expect(mockVoid).not.toHaveBeenCalled();
  });

  it('tells the operator the money history survives the void', () => {
    render(
      <VoidPoolDialog poolId="pool_9f3a" poolState="CONFIRMED" stateVersion={2} seatsTaken={2} onClose={() => {}} />,
    );
    expect(screen.getByText(/does not delete the money history/i)).toBeTruthy();
    expect(screen.getByText(/ledger and the audit trail/i)).toBeTruthy();
  });

  it('409 SETTLED: says refund rail, not retry, and removes the retry affordance', async () => {
    mockVoid.mockImplementation(async () => { throw settledConflict(); });
    await voidWith('Driver abandoned the trip mid-route; two commuters had already been picked up.');

    expect(await screen.findByText(/already SETTLED — void is not the way out/i)).toBeTruthy();
    expect(screen.getAllByText(/refund rail/i).length).toBeGreaterThan(0);
    // An instruction, not a stack trace: the rail is named and linked (twice — the
    // refusal panel and the settled notice both point at it).
    expect(screen.getAllByRole('link', { name: /Open the refund rail/i }).length).toBeGreaterThan(0);
    // Nothing in the dialog invites a second attempt.
    expect(screen.queryByRole('button', { name: /Void pool/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Try the void again|Void again/i })).toBeNull();
    // The server's own sentence stays on screen as the evidence for the branch taken.
    expect(screen.getByText(/this pool is settled — a captured commission/i)).toBeTruthy();
    expect(mockVoid).toHaveBeenCalledTimes(1);
  });

  it('409 IN_TRIP: a different sentence, and the button survives with a re-read on it', async () => {
    mockVoid.mockImplementation(async () => { throw inTripConflict(); });
    await voidWith('Driver reported the ride started without the pool being confirmed.');

    const title = await screen.findByText(/already on the road/i);
    expect(title).toBeTruthy();
    // The bug this replaces: the SETTLED banner for a mid-ride pool.
    expect(screen.queryByText(/void is not the way out/i)).toBeNull();
    expect(screen.getByRole('button', { name: /Void again after reloading/i })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Follow the trip on dispatch/i })).toBeTruthy();
    expect(screen.getByText(/this pool is IN_TRIP and cannot be voided/i)).toBeTruthy();
  });

  it('409 already CANCELLED: says it was voided once, and does not talk about settlement', async () => {
    mockVoid.mockImplementation(async () => {
      throw new PoolAdminError('this pool was already voided [POOL_STATE_CONFLICT]', 409, 'POOL_STATE_CONFLICT');
    });
    await voidWith('An earlier shift voided this pool and the note was lost.');

    // Anchored, and it has to be: the headline deliberately repeats the server's own
    // words, so the evidence line below it ("The service answered: this pool was already
    // voided [POOL_STATE_CONFLICT]") matches an unanchored regex too and findByText fails
    // on two nodes. This ran for the first time on a Node build with zlib zstd, which is
    // what undici needs to boot a jsdom worker; on 22.14 the file never started.
    expect(await screen.findByText(/^This pool was already voided$/i)).toBeTruthy();
    expect(screen.queryByText(/SETTLED/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Void pool|Try the void/i })).toBeNull();
  });

  it('403: names the missing slug instead of a generic failure', async () => {
    mockVoid.mockImplementation(async () => { throw new PoolAdminError('Missing mobility.pooling.manage', 403, null); });
    await voidWith('Commuter reported the driver never arrived; pool was never formed.');
    expect(await screen.findByText(/lacks the permission this call needs/i)).toBeTruthy();
    expect(screen.getByText(/this call needs mobility\.pooling\.manage/i)).toBeTruthy();
    // A permission refusal is retryable in principle (a grant could land), so the button
    // stays — unlike the SETTLED 409, where the state itself rules void out forever.
    expect(screen.getByRole('button', { name: /Try the void again/i })).toBeTruthy();
  });

  it('404: says the pool is not there rather than pretending it voided', async () => {
    mockVoid.mockImplementation(async () => { throw new PoolAdminError('pool not found', 404, 'POOL_NOT_FOUND'); });
    await voidWith('Pool was created against a trip that no longer exists.');
    expect(await screen.findByText(/No pool with that id/i)).toBeTruthy();
  });

  it('sends the reason and reports what was released', async () => {
    mockVoid.mockResolvedValue({ pool: { id: 'pool_9f3a', tripId: 't', state: 'CANCELLED' }, releasedKobo: 145_000 });
    await voidWith('All commuters withdrew before the join deadline; nothing to settle.');

    expect(mockVoid).toHaveBeenCalledWith('pool_9f3a', {
      reason: 'All commuters withdrew before the join deadline; nothing to settle.',
      stateVersion: 4,
    });
    expect(await screen.findByText(/Voided\. Released reservation/i)).toBeTruthy();
    // The naira figure AND the kobo it came from — a rounded display cannot be reconciled.
    expect(screen.getByText(/₦1,450\.00/)).toBeTruthy();
  });

  it('a pool the page already knows is SETTLED is not offered a void at all', () => {
    render(
      <VoidPoolDialog poolId="pool_9f3a" poolState="SETTLED" stateVersion={9} seatsTaken={3} onClose={() => {}} />,
    );
    expect(screen.getByText(/refunded through the existing refund rail, not void/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Void pool/i })).toBeNull();
    expect(mockVoid).not.toHaveBeenCalled();
  });

  it('a pool the page already knows is CANCELLED is refused the same way, and sends nobody to the refund rail', () => {
    render(
      <VoidPoolDialog poolId="pool_9f3a" poolState="CANCELLED" stateVersion={9} seatsTaken={3} onClose={() => {}} />,
    );
    expect(screen.getByText(/already CANCELLED — it was voided once/i)).toBeTruthy();
    expect(screen.getByRole('link', { name: /audit card/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Void pool/i })).toBeNull();
    expect(mockVoid).not.toHaveBeenCalled();
  });
});
