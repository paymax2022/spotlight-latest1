/**
 * The void dialog's 409 path, rendered.
 *
 * The contract says a void against a SETTLED pool is refused with 409 and the answer is
 * the refund rail, not another void. That distinction only exists if the UI actually
 * stops offering the retry — a red toast plus an enabled button trains operators to
 * click until something changes, which is precisely how a settled commission gets
 * poked at. So this test pins three things:
 *   1. the refusal names the refund rail, and does not promise anything will change;
 *   2. the "Void pool" button is GONE afterwards (no retry affordance in the dialog);
 *   3. the reason is required before any request goes out, and exactly one request goes
 *      out for the attempt the operator made.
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

function conflict(): PoolAdminError {
  return new PoolAdminError(
    'Pool already SETTLED — a settled commission is refunded through the existing refund rail, not void [POOL_STATE_CONFLICT]',
    409,
    'POOL_STATE_CONFLICT',
  );
}

beforeEach(() => { mockVoid.mockReset(); });
afterEach(() => cleanup());

async function voidWith(reason: string) {
  render(
    <VoidPoolDialog
      poolId="pool_9f3a"
      poolState="IN_TRIP"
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

  it('409: says refund rail, not retry, and removes the retry affordance', async () => {
    mockVoid.mockImplementation(async () => { throw conflict(); });
    await voidWith('Driver abandoned the trip mid-route; two commuters had already been picked up.');

    expect(await screen.findByText(/already SETTLED — void is not the way out/i)).toBeTruthy();
    expect(screen.getAllByText(/refunded through the existing refund rail/i).length).toBeGreaterThan(0);
    // An instruction, not a stack trace: the rail is named and linked (twice — the
    // refusal panel and the settled notice both point at it).
    expect(screen.getAllByRole('link', { name: /Open the refund rail/i }).length).toBeGreaterThan(0);
    // Nothing in the dialog invites a second attempt.
    expect(screen.queryByRole('button', { name: /Void pool/i })).toBeNull();
    expect(mockVoid).toHaveBeenCalledTimes(1);
  });

  it('403: names the missing slug instead of a generic failure', async () => {
    mockVoid.mockImplementation(async () => { throw new PoolAdminError('Missing mobility.pooling.manage', 403, null); });
    await voidWith('Commuter reported the driver never arrived; pool was never formed.');
    expect(await screen.findByText(/Missing permission: mobility\.pooling\.manage/i)).toBeTruthy();
    // A permission refusal is retryable in principle (a grant could land), so the button
    // stays — unlike the 409, where the state itself rules void out forever.
    expect(screen.getByRole('button', { name: /Void pool/i })).toBeTruthy();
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
});
