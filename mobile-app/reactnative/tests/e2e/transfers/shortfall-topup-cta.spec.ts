/**
 * The transfer shortfall is a fork in the road, not a wall.
 *
 * A member with ₦0 who types ₦3,000 gets the right sentence — "Insufficient wallet
 * balance — you need ₦3,000.00 (incl. fee) but have ₦0.00." — and Continue is
 * disabled by that same guard. Before this change the footer stopped there, so the
 * screen named the problem and offered no way to fix it: the member had to leave
 * Send Money, find the wallet, and fund it, then come back and retype everything.
 * `/services/transfer` was the one money surface still missing the shared
 * `TopUpWalletButton` that the invest, FX, bills, telemedicine and checkout rails
 * already carry (see tests/unit/payments/walletTopUpCta.spec.ts for the source-level
 * pin; this file proves it renders, sits in the viewport, and actually navigates).
 *
 * Why an e2e test rather than only the unit pin: whether the pill is VISIBLE and
 * tappable under the guard depends on the footer's real layout on a 390px phone, and
 * the second case below is the one a careless fix gets wrong — a pill rendered
 * outside the shortfall branch would tell a funded member to add money.
 *
 * Session is seeded rather than logged in (see kyc-blocked-sheet.spec.ts for why),
 * and the balance is mocked at the network layer: `walletGuard` only computes once
 * the balance query has succeeded, so an unmocked wallet leaves the screen with no
 * message to test against.
 */
import { expect, Page, test } from '@playwright/test';
import { mockAuth, mockPinStatus, seedSession } from '../helpers/auth';
import { mockAmbientRequests } from '../helpers/common';
import { mockWallet } from '../helpers/wallet';

// Metro compiles each route on first request; the transfers feature and then
// /wallet/add are both heavy, so the widened budget belongs on the waits.
const BUNDLE_TIMEOUT = 150_000;

// Bank list for the funding screen's payout-account section. See the note on
// openTransferWithBalance for why leaving it live loses the navigation.
async function mockBankList(page: Page) {
  await page.route('**/api/v1/transfers/banks**', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { banks: [] } }),
    });
  });
}

/**
 * Sign in, land on Send Money, and type an amount over the given naira balance.
 *
 * Two live calls stand between the pill and the funding screen, and either one can
 * cancel the navigation this test asserts: the root-layout push bridges (visitor
 * notifications, active elections), covered by mockAmbientRequests, and
 * GET /api/v1/transfers/banks, fetched as /wallet/add mounts its bank picker.
 * This Metro serves a mockless build — src/config/mockPolicy.ts short-circuits the
 * transfers mock default on EXPO_PUBLIC_APP_ENV — so an unmocked call really goes out
 * with the seeded fake token and answers 401. The traces of the first two runs showed
 * what that costs:
 *   401 → POST /auth/v1/logout?scope=local → /login
 * The axios interceptor in src/api/client.ts signs the member out, so the pill's
 * router.push lands on the sign-in screen instead of the funding form. The click was
 * right; the fixture was incomplete.
 */
async function openTransferWithBalance(page: Page, balanceNaira: number, amountNaira: string) {
  await mockAuth(page);
  await mockPinStatus(page, true);
  await seedSession(page);
  await mockAmbientRequests(page);
  await mockBankList(page);
  // Registered last on purpose: mockAmbientRequests stubs /wallet/balance with 0 too,
  // and Playwright matches routes in reverse registration order — this is the figure
  // the guard compares against, so it has to win. The funded case below is the proof:
  // if the ambient stub took precedence, ₦5,000 would read as ₦0 and the pill would
  // appear where the test expects none.
  await mockWallet(page, balanceNaira);

  await page.goto('/services/transfer', { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder('₦0.00').fill(amountNaira, { timeout: BUNDLE_TIMEOUT });
}

test.describe('Wallet transfer — the shortfall escape hatch', () => {
  test.describe.configure({ timeout: 240_000 });

  test('an empty wallet turns the refusal into one tap to fund', async ({ page }) => {
    await openTransferWithBalance(page, 0, '3000');

    await expect(page.getByText(/Insufficient wallet balance — you need/))
      .toBeVisible({ timeout: BUNDLE_TIMEOUT });

    const cta = page.getByRole('button', { name: 'Top up wallet' });
    await expect(cta).toBeVisible();
    // The footer is a fixed bar above the tab bar: a pill that renders below the
    // fold is invisible on a small phone, which is the whole point of the change.
    await expect(cta).toBeInViewport();
    // The guard really is what stops this transfer, so the pill is the only way
    // forward — and it must be reachable while Continue is inert.
    await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();

    await cta.click();
    await expect(page).toHaveURL(/\/wallet\/add/);
    // The subtitle, not the heading: "Add Money" is rendered twice on this screen
    // (nav title and amount-card label), and the sentence below it is the form's own.
    await expect(page.getByText('Fund your Spotlight wallet securely with Paystack.'))
      .toBeVisible({ timeout: BUNDLE_TIMEOUT });
  });

  test('a funded wallet grows no invitation to top up', async ({ page }) => {
    await openTransferWithBalance(page, 5000, '3000');

    await expect(page.getByPlaceholder('₦0.00')).toHaveValue('3000', { timeout: BUNDLE_TIMEOUT });
    await expect(page.getByText(/Insufficient wallet balance/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Top up wallet' })).toHaveCount(0);
  });
});
