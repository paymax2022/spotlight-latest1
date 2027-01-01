import React, { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import AuthScreenWrapper from '@/components/AuthScreenWrapper';
import KitButton from '@/components/welcome/KitButton';
import KitCode, { type KitCodeHandle } from '@/components/welcome/KitCode';
import KitLink, { KitPrompt } from '@/components/welcome/KitLink';
import { goBack } from '@/lib/navigation';
import { KitColor, KitShape, KitType } from '@/constants/welcomeKit';
import * as authApi from '@/api/auth.api';
import { setPendingReset } from '@/api/authOtp';
import { getErrorMessage } from '@/utils/errorMapper';
import { showToast } from '@/store/toastStore';
import { otpLength, isOtpComplete } from '@/features/auth/otp';

/**
 * Step 2 of the password reset, drawn to the kit's code screen (`otp()` from app.js:118-122,
 * `.codewrap` from styles.css:178-182) — the same sheet verify-otp.tsx uses, because to a person in a
 * hurry it is the same task: type the digits that arrived.
 *
 * Step 2 of the OTP reset. The code is checked against the server HERE, so the
 * new-password screen is only ever reached with a verified code. The returned
 * single-use token is kept in memory (setPendingReset), never in the route.
 *
 * The kit's `.sample` ("Use demo code 426 819") is prototype furniture and its `.help` ("Need help?")
 * has nowhere to go — every support surface in this app sits behind a signed-in module. `.resend` and
 * the `.prompt` line are real here, so they stay.
 */
const OTP_LENGTH = otpLength();

export default function ResetCodeScreen() {
  const { identifier } = useLocalSearchParams<{ identifier?: string }>();
  const [otp, setOtp] = useState<string[]>(Array(OTP_LENGTH).fill(''));
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [apiError, setApiError] = useState('');
  const code = useRef<KitCodeHandle>(null);

  const clear = () => setOtp(Array(OTP_LENGTH).fill(''));

  const handleVerify = async () => {
    const value = otp.join('');
    if (value.length < OTP_LENGTH) { setApiError(`Enter all ${OTP_LENGTH} digits.`); return; }
    setApiError(''); setLoading(true);
    try {
      const resetToken = await authApi.verifyResetCode({ identifier: identifier ?? '', code: value });
      setPendingReset(identifier ?? '', resetToken);
      // replace, not push: backing out of the new-password screen must not return to a form that can
      // only fail.
      router.replace('/(auth)/reset-password');
    } catch (err) {
      setApiError(getErrorMessage(err));
      clear();
      // The code is spent either way, so the caret goes back to the first cell rather than to the one
      // that held the last digit of a wrong code.
      code.current?.focus(0);
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    setApiError(''); setResending(true);
    try {
      await authApi.forgotPassword({ identifier: identifier ?? '' });
      clear();
      // The kit reports a renewed code with `say()` — its toast — not with a line inside the sheet.
      showToast({
        variant: 'success',
        title: 'Code sent',
        message: 'A new code is on its way if an account matches.',
      });
    } catch (err) {
      setApiError(getErrorMessage(err));
    } finally {
      setResending(false);
    }
  };

  return (
    <AuthScreenWrapper
      title="Enter your reset code."
      subtitle={`If an account matches ${identifier ?? 'what you entered'}, a ${OTP_LENGTH}-digit code was emailed to it.`}
      showBack
    >
      <KitCode ref={code} length={OTP_LENGTH} value={otp} onChange={(next) => setOtp(next)} testID="reset-code-input" />

      {apiError ? (
        <Text style={styles.apiError} accessibilityRole="alert" testID="reset-code-error">{apiError}</Text>
      ) : null}

      <KitButton
        label="Verify code"
        onPress={handleVerify}
        loading={loading}
        disabled={!isOtpComplete(otp, OTP_LENGTH)}
        testID="reset-code-verify"
      />

      <View style={styles.resend}>
        <KitLink
          label={resending ? 'Sending…' : 'Resend code'}
          onPress={handleResend}
          navigates={false}
          testID="reset-code-resend"
        />
      </View>

      <KitPrompt
        text="Wrong account?"
        linkLabel="Change account"
        onPress={() => goBack('/(auth)/forgot-password')}
        testID="reset-code-prompt"
        linkTestID="reset-code-change"
        style={styles.prompt}
      />
    </AuthScreenWrapper>
  );
}

const styles = StyleSheet.create({
  // Same arithmetic as verify-otp.tsx: `.codewrap` already leaves 12px below the cells, and CSS would
  // collapse the message's own 12 against it.
  apiError: {
    ...KitType.error,
    color: KitColor.error,
    marginTop: 0,
    marginBottom: KitShape.errorGap,
  },
  resend: { alignItems: 'center', marginTop: KitShape.promptGap },
  prompt: { textAlign: 'center', marginTop: KitShape.promptGap },
});
