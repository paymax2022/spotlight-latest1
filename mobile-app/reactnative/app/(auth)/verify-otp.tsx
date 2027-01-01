import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import AuthScreenWrapper from '@/components/AuthScreenWrapper';
import KitButton from '@/components/welcome/KitButton';
import KitCode from '@/components/welcome/KitCode';
import KitLink, { KitPrompt } from '@/components/welcome/KitLink';
import { goBack } from '@/lib/navigation';
import { KitColor, KitShape, KitType } from '@/constants/welcomeKit';
import * as authApi from '@/api/auth.api';
import { useAuthStore } from '@/store/authStore';
import { getErrorMessage } from '@/utils/errorMapper';
import { showToast } from '@/store/toastStore';
import { otpLength, isOtpComplete, shouldAutoVerify } from '@/features/auth/otp';

/**
 * Code entry, drawn to concept 4 "Signature" of the Spotlight_Welcome_Kit — `otp()` from app.js:118-122
 * for the block order and `.codewrap` from styles.css:178-182 for the cells (both via KitCode).
 *
 * Three places the flow, not the stylesheet, decides:
 *  • `button('fillcode','Use demo code 426 819','sample')` is prototype furniture. Real codes arrive by
 *    email; a button that fills one in would be a lie, so the row is absent and the grid's own 29px top
 *    margin is what separates it from the lead paragraph.
 *  • `.help` ("Need help?") has nowhere to go — every support surface in this app sits behind a
 *    signed-in module. `.resend` has a real action and stays, as the kit's centred 9px-below link row.
 *  • The kit's `say('Demo code renewed')` toast is what the inline resend confirmation becomes. The
 *    stylesheet has no success line inside a sheet, and this screen already reports its other outcome
 *    ("Email verified") through the app's toast host.
 *
 * Copy stays the app's rather than the kit's "Let’s verify it’s you." because one route redeems two
 * different codes: the one that CREATES an account and the one that FINISHES a 2FA sign-in. The heading
 * is the only place that difference is visible, so it is the one place the kit's line does not fit.
 *
 * Was hardcoded 6 while PRODUCTION issues 8-digit codes, so a production user
 * could not enter the code they were sent. Must match the project's
 */
const OTP_LENGTH = otpLength();

export default function VerifyOtpScreen() {
  // mode distinguishes the two things this screen redeems. 'login' is the
  // code, which confirms the account and returns none.
  const { email, mode } = useLocalSearchParams<{ email: string; mode?: string }>();
  const isLoginStepUp = mode === 'login';
  const { setUser } = useAuthStore();
  const [otp, setOtp]         = useState<string[]>(Array(OTP_LENGTH).fill(''));
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [apiError, setApiError]   = useState('');

  // One predicate for two promises: the button is inactive until every box holds a
  // digit, and the screen verifies on its own at exactly that moment. Written
  // separately they drift — a code could be complete but stuck, or sendable but
  // short enough to fail after a round trip.
  const complete = isOtpComplete(otp, OTP_LENGTH);

  const handleChange = (next: string[]) => {
    const prev = otp;
    // and verification failed with nothing on screen to explain why.
    setOtp(next);
    // The last digit IS the submit. The code is single-use and already on screen,
    // so a tap between the final digit and the check buys nothing. `next` is passed
    // explicitly because `otp` is still the pre-edit state inside this closure.
    if (shouldAutoVerify(prev, next, OTP_LENGTH, loading)) void handleVerify(next.join(''));
  };

  const handleVerify = async (codeArg?: string) => {
    const code = codeArg ?? otp.join('');
    if (code.length < OTP_LENGTH) { setApiError(`Enter all ${OTP_LENGTH} digits.`); return; }
    setApiError(''); setLoading(true);
    try {
      if (isLoginStepUp) {
        // "verified, now go and log in" step, because logging in is what this IS.
        const result = await authApi.verifyLoginOtp({ email: email ?? '', otp: code });
        setUser(result.user);
        router.replace('/(tabs)/home');
        return;
      }

      const { signedIn } = await authApi.verifyOtp({ email: email ?? '', otp: code });

      // The two verification backends differ here and the screen has to branch.
      // the account and stops, because control of a mailbox is not proof of the
      // password. Calling getMe() without a session would fail and show the user
      // an error after a verification that actually SUCCEEDED.
      if (!signedIn) {
        // Raised BEFORE the navigation on purpose: ToastHost is mounted at the
        // app root and its state lives outside the route tree, so the toast
        // outlives this screen and is still on screen once login renders.
        showToast({
          variant: 'success',
          title: 'Email verified',
          message: 'Please sign in to continue.',
        });
        router.replace('/(auth)/login');
        return;
      }

      const user = await authApi.getMe();
      setUser(user);
      router.replace('/(tabs)/home');
    } catch (err) {
      setApiError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    setApiError(''); setResending(true);
    try {
      if (isLoginStepUp) {
        // Sign-in codes are issued only by the password step — /otp/request
        // factor rather than passwordless sign-in. So resending means signing in
        // again.
        setApiError('To get a new sign-in code, enter your password again.');
        return;
      }
      await authApi.resendOtp({ email: email ?? '' });
      showToast({ variant: 'success', title: 'Code sent', message: 'A new code has been sent.' });
    } catch (err) {
      setApiError(getErrorMessage(err));
    } finally {
      setResending(false);
    }
  };

  return (
    <AuthScreenWrapper
      title={isLoginStepUp ? 'Finish signing in' : 'Verify your email'}
      subtitle={`Enter the ${OTP_LENGTH}-digit code sent to ${email ?? 'your email'}.`}
      showBack
    >
      <KitCode
        length={OTP_LENGTH}
        value={otp}
        onChange={handleChange}
        testID="otp-code"
      />

      {/*
        `.error:not(:empty){margin:12px 0}` against `.codewrap{margin:29px 0 12px}` collapses to 12 in
        the browser and would add to 24 here, so the message keeps only its bottom margin. The button
        has no top margin either way: `#page .error:empty+.primary{margin-top:8px}` loses to the 12
        above it, which is what a codeless sheet shows too.
      */}
      {apiError ? (
        <Text style={styles.apiError} accessibilityRole="alert" testID="otp-error">{apiError}</Text>
      ) : null}

      <KitButton
        label="Verify code"
        onPress={() => handleVerify()}
        loading={loading}
        disabled={!complete}
        testID="otp-verify"
      />

      {/* `.resend{font-size:.91rem;text-align:center;margin-top:9px}` holding a `button.link`. */}
      <View style={styles.resend}>
        <KitLink
          label={resending ? 'Sending…' : 'Resend code'}
          onPress={handleResend}
          navigates={false}
          testID="otp-resend"
        />
      </View>

      {/* `.prompt` — the kit's way out of a code screen: the address is wrong, so go back and change it. */}
      <KitPrompt
        text={isLoginStepUp ? 'Wrong account?' : 'Wrong address?'}
        linkLabel={isLoginStepUp ? 'Change account' : 'Change email'}
        onPress={() => goBack(isLoginStepUp ? '/(auth)/login' : '/(auth)/signup')}
        testID="otp-prompt"
        linkTestID="otp-change-link"
        style={styles.prompt}
      />
    </AuthScreenWrapper>
  );
}

const styles = StyleSheet.create({
  apiError: {
    ...KitType.error,
    color: KitColor.error,
    marginTop: 0,
    marginBottom: KitShape.errorGap,
  },
  resend: { alignItems: 'center', marginTop: KitShape.promptGap },
  prompt: { textAlign: 'center', marginTop: KitShape.promptGap },
});
