/**
 * Invite-alias review queue (INVITE-001). The queue is a DECISION surface: a
 * reviewer approves a public URL name on behalf of a stranger, so the specs
 * pin the two things that must never drift from the Go contract
 * (backend/internal/referral/invite/alias_handlers.go):
 *   - the reviewer sees WHO is asking (social handles + follower context) and
 *     WHAT the alias would point at (the requester's canonical code) before any
 *     decision button is reachable — the panel is the decision surface;
 *   - approve/reject only exist for pending rows, revoke only for approved ones
 *     — a decided row renders as decided, and no button re-decides history.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

const { listAliasRequests, reviewAliasRequest } = vi.hoisted(() => ({
  listAliasRequests: vi.fn(),
  reviewAliasRequest: vi.fn(),
}));
vi.mock('@/services/referralAliasService', () => ({ listAliasRequests, reviewAliasRequest }));

import AliasRequestsPage from './page';

beforeEach(() => {
  listAliasRequests.mockReset();
  reviewAliasRequest.mockReset();
});

const row = (o: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  user_id: '22222222-2222-4222-8222-222222222222',
  alias: 'chidi-lagos',
  status: 'pending',
  payload: {
    platforms: [{ platform: 'instagram', handle: '@chidi.eats', followers: 1500 }],
    note: 'I run a food page in Lagos',
  },
  code: 'MKP9V',
  clicks: 0,
  created_at: new Date(Date.now() - 3600_000).toISOString(),
  ...o,
});

describe('invite alias review queue', () => {
  it('shows the alias, the code it would point at, and the social context', async () => {
    listAliasRequests.mockResolvedValue([row()]);
    render(<AliasRequestsPage />);

    await waitFor(() => expect(screen.getByText('chidi-lagos')).toBeTruthy());
    // The reviewer must see what the door points at before deciding.
    expect(screen.getByText('MKP9V')).toBeTruthy();
    // The reviewer must see who is asking (platform + handle + claimed reach).
    expect(screen.getByText(/instagram/)).toBeTruthy();
    expect(screen.getByText(/chidi\.eats/)).toBeTruthy();
    expect(screen.getByText(/1,500/)).toBeTruthy();
    // A pending row offers review.
    expect(screen.getByRole('button', { name: /review/i })).toBeTruthy();
  });

  it('sends {id, decision approve} through the review endpoint from the panel', async () => {
    listAliasRequests.mockResolvedValue([row()]);
    reviewAliasRequest.mockResolvedValue({ status: 'approved' });
    render(<AliasRequestsPage />);

    await waitFor(() => expect(screen.getByRole('button', { name: /review/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /review/i }));
    // The panel repeats the context the decision is made on.
    await waitFor(() => expect(screen.getAllByText('MKP9V').length).toBeGreaterThan(1));
    fireEvent.click(screen.getByRole('button', { name: /^approve/i }));

    await waitFor(() => expect(reviewAliasRequest).toHaveBeenCalledTimes(1));
    expect(reviewAliasRequest).toHaveBeenCalledWith({
      id: '11111111-1111-4111-8111-111111111111',
      decision: 'approve',
      reason_code: '',
    });
    // The queue reloads after a decision.
    await waitFor(() => expect(listAliasRequests).toHaveBeenCalledTimes(2));
  });

  it('renders a decided row as decided — no approve, revoke instead', async () => {
    listAliasRequests.mockResolvedValue([row({ status: 'approved', clicks: 34 })]);
    render(<AliasRequestsPage />);

    await waitFor(() => expect(screen.getByText('approved')).toBeTruthy());
    expect(screen.queryByRole('button', { name: /approve/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /reject/i })).toBeNull();
    // An approved alias is a live public door: the reviewer can retire it.
    expect(screen.getByRole('button', { name: /revoke/i })).toBeTruthy();
    // Clicks are the reviewer's reachability signal for a live door.
    expect(screen.getByText('34')).toBeTruthy();
  });

  it('names the failure instead of silently swallowing a rejection', async () => {
    listAliasRequests.mockResolvedValue([row()]);
    reviewAliasRequest.mockRejectedValue(new Error('Request failed (409)'));
    render(<AliasRequestsPage />);

    await waitFor(() => expect(screen.getByRole('button', { name: /review/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /review/i }));
    fireEvent.click(screen.getByRole('button', { name: /^approve/i }));
    await waitFor(() => expect(screen.getByText(/Request failed \(409\)/)).toBeTruthy());
    // A failed decision must NOT close the panel or clear the queue.
    expect(screen.getAllByText('chidi-lagos').length).toBeGreaterThan(0);
  });
});
