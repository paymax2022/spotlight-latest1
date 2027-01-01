/**
 * The one classifier for "is this env value actually a Paystack publishable
 * key?" — moved out of `DirectEnrolPanel.tsx` by the final-review fix round so
 * the enrol ROUTE can gate on it BEFORE minting an order, not just the client
 * after the POST. A misconfigured deployment must answer 503 and write zero
 * rows, instead of creating a pending enrolment the learner cannot ever pay.
 *
 * The panel re-exports this function (its own served-key check stays — a 201
 * body could still carry a bad key from an older server) and
 * `tests/unit/academy-direct/panel-direct.spec.ts` keeps pinning it through
 * that re-export.
 *
 * Deliberately STRICTER than the mobile rails' `paystackKeyClass`
 * (mobile `src/features/payments/paystackGateway.ts`), which mirrors only the
 * prefix-with-a-body rule and therefore still calls `pk_test_xxx` a test key.
 * By ruling: this gate spends a server-served display key on a third-party
 * popup, so it fails closed here; the rails-side hole is filed as debt, not
 * patched from this file. Never returns or logs the key itself.
 */

/** A key body that is filler, not an account id: `xxx` as shipped, or any body
 *  built only from `x`, `*`, `#`, `.` and `-`. Matched case-insensitively, so
 *  `pk_test_XXX` halts too. */
const FILLER_KEY_BODY = /^[-_.#*x]+$/i;

/**
 * Is this a publishable key, or a config value that merely has one's shape?
 * Requires a lower-case `pk_test_`/`pk_live_` prefix longer than the prefix
 * itself, no `placeholder` substring (the token ApplyForm checks for,
 * ApplyForm.tsx:374-379), and a body that is not filler. Each of these halts:
 * `pk_test_xxx` (the literal `.env.example:25` ships) and `pk_live_xxx`, whose
 * `xxx` is a non-empty body and so passes a prefix-with-body rule alone;
 * `replace-with-paystack-test-key` and `CHANGE_ME` (no prefix); `''` and
 * `'   '` (blank after trim); the bare prefix `pk_test_`. Only a real body like
 * `pk_test_academye2efake123` opens the popup — which matters, because a popup
 * opened on a placeholder charges an account nobody can look up afterwards,
 * after we have already created the unpaid enrolment.
 */
export function isUsablePublishableKey(key: string): boolean {
  const value = key.trim();
  if (!value || value.toLowerCase().includes('placeholder')) return false;
  if (value.length <= 'pk_live_'.length) return false;
  if (!value.startsWith('pk_live_') && !value.startsWith('pk_test_')) return false;
  // Both accepted prefixes are exactly 8 characters, so the tail is the body.
  return !FILLER_KEY_BODY.test(value.slice('pk_live_'.length));
}
