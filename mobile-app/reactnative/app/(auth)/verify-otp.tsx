import React, { useState, useRef } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import AuthScreenWrapper from '@/components/AuthScreenWrapper';
import PrimaryButton from '@/components/PrimaryButton';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import * as authApi from '@/api/auth.api';
import { setSecureItem } from '@/lib/secureStorage';
import { useAuthStore } from '@/store/authStore';
import { getErrorMessage } from '@/utils/errorMapper';
import { showToast } from '@/store/toastStore';
import { otpLength, distributeOtpInput, nextOtpFocus, isOtpComplete, shouldAutoVerify } from '@/features/auth/otp';

// Was hardcoded 6 while PRODUCTION issues 8-digit codes, so a production user
// could not enter the code they were sent. Must match the project's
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
  const [resendMsg, setResendMsg] = useState('');
  const inputs = useRef<(TextInput | null)[]>([]);

  // One predicate for two promises: the button is inactive until every box holds a
  // digit, and the screen verifies on its own at exactly that moment. Written
  // separately they drift — a code could be complete but stuck, or sendable but
  // short enough to fail after a round trip.
  const complete = isOtpComplete(otp, OTP_LENGTH);

  const handleChange = (text: string, index: number) => {
    // and verification failed with nothing on screen to explain why.
    const next = distributeOtpInput(otp, index, text);
    setOtp(next);
    if (text) inputs.current[nextOtpFocus(next, index)]?.focus();
    // The last digit IS the submit. The code is single-use and already on screen,
    // so a tap between the final digit and the check buys nothing. `next` is passed
    // explicitly because `otp` is still the pre-edit state inside this closure.
    if (shouldAutoVerify(otp, next, OTP_LENGTH, loading)) void handleVerify(next.join(''));
  };

  const handleKeyPress = (key: string, index: number) => {
    if (key === 'Backspace' && !otp[index] && index > 0) {
      inputs.current[index - 1]?.focus();
    }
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
    setResendMsg(''); setApiError(''); setResending(true);
    try {
      if (isLoginStepUp) {
        // Sign-in codes are issued only by the password step — /otp/request
        // factor rather than passwordless sign-in. So resending means signing in
        // again.
        setApiError('To get a new sign-in code, enter your password again.');
        return;
      }
      await authApi.resendOtp({ email: email ?? '' });
      setResendMsg('A new code has been sent.');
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
      <View style={styles.otpRow}>
        {otp.map((digit, i) => (
          <TextInput
            key={i}
            ref={(r) => { inputs.current[i] = r; }}
            style={[styles.otpBox, digit ? styles.otpBoxFilled : null]}
            value={digit}
            onChangeText={(t) => handleChange(t, i)}
            onKeyPress={({ nativeEvent }) => handleKeyPress(nativeEvent.key, i)}
            keyboardType="number-pad"
            maxLength={OTP_LENGTH}
            selectTextOnFocus
          />
        ))}
      </View>

      {apiError  ? <Text style={styles.error}>{apiError}</Text>   : null}
      {resendMsg ? <Text style={styles.success}>{resendMsg}</Text> : null}

      {/* Inactive until the code is whole. It still reads as the next step (same
          control, same label, just dimmed) so the screen never looks like it is
          waiting on something else, and it stays pressable once a code has been
          sent and failed — that is the retry path. */}
      <PrimaryButton
        label="Verify Code"
        onPress={() => handleVerify()}
        loading={loading}
        disabled={!complete}
        style={{ marginTop: Spacing.md }}
      />

      <Pressable onPress={handleResend} disabled={resending} style={styles.resend}>
        <Text style={styles.resendText}>{resending ? 'Sending…' : "Didn't receive it? Resend code"}</Text>
      </Pressable>
    </AuthScreenWrapper>
  );
}

const styles = StyleSheet.create({
  otpRow:      { flexDirection: 'row', gap: Spacing.sm, justifyContent: 'center', marginVertical: Spacing.lg },
  otpBox:      { width: 48, height: 56, borderRadius: Radius.md, borderWidth: 1.5, borderColor: Colors.outlineVariant, textAlign: 'center', fontSize: 22, fontWeight: '700', color: Colors.onSurface, backgroundColor: Colors.surfaceContainerLow },
  otpBoxFilled:{ borderColor: Colors.primary, backgroundColor: Colors.primaryFixed },
  error:       { ...Typography.labelSm, color: Colors.error, textAlign: 'center', marginBottom: Spacing.sm },
  success:     { ...Typography.labelSm, color: Colors.teal, textAlign: 'center', marginBottom: Spacing.sm },
  resend:      { alignItems: 'center', marginTop: Spacing.lg },
  resendText:  { ...Typography.labelMd, color: Colors.secondary },
});
