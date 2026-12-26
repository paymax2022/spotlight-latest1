// The verify screen used to take a tap at any point in the code: the button was
// always live and a short code only failed AFTER a round trip, as "Enter all 6
// digits". What is being pinned here is the pair of rules that replace that, and
// the fact that they agree — the button is enabled exactly when the screen is
// willing to verify on its own, so there is no state where a code is complete but
// nothing happens, and none where an incomplete code can be sent.
//
// The length is a parameter, never a literal: dev and staging issue 6-digit codes
// and production issues 8 (Supabase's per-project mailer_otp_length), so a rule
// written against 6 would auto-fire on a partial production code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isOtpComplete, shouldAutoVerify } from '@/features/auth/otp';

test('a code with any empty box is not complete', () => {
  assert.equal(isOtpComplete(['1', '2', '3', '4', '5', ''], 6), false);
  assert.equal(isOtpComplete(Array(6).fill(''), 6), false);
});

test('a code where every box holds a digit is complete', () => {
  assert.equal(isOtpComplete(['1', '2', '3', '4', '5', '6'], 6), true);
});

test('completeness follows the configured length, not a hardcoded six', () => {
  assert.equal(isOtpComplete(['1', '2', '3', '4', '5', '6'], 8), false);
  assert.equal(isOtpComplete(Array(8).fill('7'), 8), true);
});

test('the configured length governs, not however many boxes are rendered', () => {
  // The parameter is the authority: the CODE has `length` digits, so that many
  // filled boxes is complete whether or not the row happens to hold more. Reading
  // the array's own size instead turns "all digits entered" into "all boxes
  // filled", and the two only agree while the numbers happen to match.
  assert.equal(isOtpComplete(['1', '2', '3', '4', '5', '6', '', ''], 6), true);
  assert.equal(isOtpComplete(['1', '2'], 6), false);
});

test('the last digit landing is what triggers verification', () => {
  assert.equal(shouldAutoVerify(['1', '2', '3', '4', '5', ''], ['1', '2', '3', '4', '5', '6'], 6, false), true);
});

test('nothing fires while a verification is already in flight', () => {
  assert.equal(shouldAutoVerify(['1', '2', '3', '4', '5', ''], ['1', '2', '3', '4', '5', '6'], 6, true), false);
});

test('editing one box of an already complete code does not fire again', () => {
  // The user retyping the last digit after a wrong-code error must not launch a
  // second request before the first one has settled.
  assert.equal(shouldAutoVerify(['1', '2', '3', '4', '5', '6'], ['1', '2', '3', '4', '5', '9'], 6, false), false);
});

test('a paste or autofill that completes the code fires once', () => {
  // Both deliver the whole code into a single box, so the jump from empty to
  // complete happens in one change event rather than six.
  assert.equal(shouldAutoVerify(Array(6).fill(''), ['1', '2', '3', '4', '5', '6'], 6, false), true);
});

test('deleting a digit never fires', () => {
  assert.equal(shouldAutoVerify(['1', '2', '3', '4', '5', '6'], ['1', '2', '3', '4', '5', ''], 6, false), false);
});

test('an incomplete code never fires, however many digits arrive', () => {
  assert.equal(shouldAutoVerify(['1', '2', '', '', '', ''], ['1', '2', '3', '4', '5', ''], 6, false), false);
});
