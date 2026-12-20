/** @vitest-environment jsdom */
/**
 * The trading KYC surfaces must state only what `kyc.Record` answers (Pillar: honest rendering,
 * same rule as app/admin/referral/honestRendering.test.tsx and the fund tab's wire test).
 *
 * backend/internal/trading/kyc/service.go marshals NINE fields — user_id, status, submitted_at,
 * reviewed_at, reviewer_id, reason_code, bypass_expires_at, exposure_cap_kobo, version. There is no
 * display_name, no email_masked, and `trading_kyc` has no screening columns at all, so
 * sanctions_hit/pep_hit arrive as undefined on the live plane. Two consequences, and only one of them
 * is cosmetic:
 *
 *   1. the queue's name cell is blank, which reads as "no such person";
 *   2. the Screening row's `!sanctions_hit && !pep_hit` guard passes on two undefineds and prints a
 *      GREEN "clear" — a compliance assurance nobody assessed. On a KYC case that is the same class of
 *      lie this repo spent ADMIN_SIMULATED_WRITES.md killing, and the fixtures (lines 64–66 of the
 *      service) hide it: they DO carry the flags, so fixture mode renders a proper assessment and the
 *      live plane silently does not.
 *
 * So an assessment is only claimed when a boolean was actually sent. These cases pin all four states:
 * absent (not assessed), assessed-clean, assessed-hit, and never the word "undefined".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { TradingBypassEntry, TradingKycRecord } from '@/types/tradingAdmin';

const api = vi.hoisted(() => ({
  listReviewQueue: vi.fn(),
  getKycCase: vi.fn(),
  listBypassRegister: vi.fn(),
}));

vi.mock('@/services/tradingAdminService', async () => ({
  ...(await vi.importActual<typeof import('@/services/tradingAdminService')>('@/services/tradingAdminService')),
  listReviewQueue: api.listReviewQueue,
  getKycCase: api.getKycCase,
  listBypassRegister: api.listBypassRegister,
}));

// The case page reads its subject from the route; jsdom has no Next router.
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'usr_live_1' }) }));

import QueuePage from './page';
import CasePage from './[id]/page';
import RegisterPage from '../bypass/page';

const SUBMITTED_AT = new Date(Date.now() - 45 * 60_000).toISOString();

/** Exactly the nine keys `kyc.Record` marshals. `version` is served but unmodelled on purpose:
 *  keeping it here is what makes the drift visible instead of type-erased. */
const LIVE_SHAPE = {
  user_id: 'usr_live_1',
  status: 'SUBMITTED',
  submitted_at: SUBMITTED_AT,
  reviewed_at: null,
  reviewer_id: null,
  reason_code: null,
  bypass_expires_at: null,
  exposure_cap_kobo: null,
  version: 3,
};

const liveRecord = (over: Record<string, unknown> = {}) =>
  ({ ...LIVE_SHAPE, ...over }) as unknown as TradingKycRecord;

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getKycCase.mockResolvedValue({ record: liveRecord(), events: [] });
});

afterEach(() => cleanup());

describe('the KYC queue states what the server answered', () => {
  it('a nine-field record renders no screening verdict', async () => {
    api.listReviewQueue.mockResolvedValue([liveRecord()]);
    const { container } = render(<QueuePage />);
    await screen.findByText('SUBMITTED');

    // The fabrication this file exists to stop.
    expect(screen.queryByText('clear')).toBeNull();
    expect(screen.getByText(/not assessed/i)).toBeTruthy();
    // Name falls back to the id instead of an empty cell, and never prints the word undefined.
    expect(screen.getAllByText('usr_live_1').length).toBeGreaterThan(1);
    expect(container.textContent).not.toMatch(/undefined/);
  });

  it('an explicit clean assessment still renders "clear", so the guard is not a blanket ban', async () => {
    api.listReviewQueue.mockResolvedValue([liveRecord({ sanctions_hit: false, pep_hit: false })]);
    render(<QueuePage />);
    await screen.findByText('SUBMITTED');
    expect(screen.getByText('clear')).toBeTruthy();
    expect(screen.queryByText(/not assessed/i)).toBeNull();
  });

  it('a sanctions hit renders the hit and never "clear"', async () => {
    api.listReviewQueue.mockResolvedValue([liveRecord({ sanctions_hit: true, pep_hit: false, risk_flags: ['sanctions_review'] })]);
    render(<QueuePage />);
    await screen.findByText('SUBMITTED');
    // Exact wording, not /sanctions/: the row also carries the risk flag "sanctions_review", and a
    // substring query would match the flag too and prove nothing about the verdict span.
    expect(screen.getByText('sanctions hit')).toBeTruthy();
    expect(screen.getByText(/sanctions_review/)).toBeTruthy();
    expect(screen.queryByText('clear')).toBeNull();
  });
});

describe('the KYC case page keeps its own honesty', () => {
  it('no "KYC — undefined" title and no invented screening verdict', async () => {
    const { container } = render(<CasePage />);
    await screen.findByText(/not assessed/i);
    expect(screen.getByText(/KYC — usr_live_1/)).toBeTruthy();
    expect(screen.queryByText('clear')).toBeNull();
    expect(container.textContent).not.toMatch(/undefined/);
  });

  it('the exposure cap and bypass window still render from the nine served fields', async () => {
    api.getKycCase.mockResolvedValue({
      record: liveRecord({ status: 'BYPASSED', bypass_expires_at: new Date(Date.now() + 12 * 864e5).toISOString(), exposure_cap_kobo: 5_000_000 }),
      events: [],
    });
    const { container } = render(<CasePage />);
    await screen.findByText('BYPASSED');
    expect(screen.getByText(/₦50,000/)).toBeTruthy();
    expect(screen.getByText(/not assessed/i)).toBeTruthy();
    expect(container.textContent).not.toMatch(/undefined/);
  });
});

describe('the bypass register does not invent a name', () => {
  it('a served entry (kyc.Bypass has no display_name) links the user id', async () => {
    api.listBypassRegister.mockResolvedValue([
      {
        id: 'byp_live', user_id: 'usr_live_1', maker_id: 'adm_a', checker_id: 'adm_b',
        reason: 'audited exception', exposure_cap_kobo: 5_000_00,
        granted_at: SUBMITTED_AT, expires_at: new Date(Date.now() + 864e5).toISOString(), revoked_at: null,
      },
    ] as unknown as TradingBypassEntry[]);
    const { container } = render(<RegisterPage />);
    await screen.findByText('adm_a');
    expect(screen.getAllByText('usr_live_1').length).toBeGreaterThan(1);
    expect(container.textContent).not.toMatch(/undefined/);
  });
});
