import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useForm, Controller } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import AuthScreenWrapper from '@/components/AuthScreenWrapper';
import KitButton from '@/components/welcome/KitButton';
import KitField from '@/components/welcome/KitField';
import KitLink, { KitPrompt } from '@/components/welcome/KitLink';
import { KitColor, KitShape, KitType } from '@/constants/welcomeKit';
import { useAuthStore } from '@/store/authStore';
import { EmailNotConfirmedError, MfaRequiredError } from '@/api/auth.api';
import { getErrorMessage } from '@/utils/errorMapper';
import ServerSwitch from '@/components/dev/ServerSwitch';

/**
 * Sign-in, drawn to concept 4 "Signature" of the Spotlight_Welcome_Kit (`auth()` from app.js:107-122).
 *
 * Three things the concept shows that this app does not, each left out rather than faked:
 *  • `identity()`'s Phone/Email `.tabs` switch picks one channel per attempt in the prototype. Real
 *    sign-in accepts either in one field, because backend NormalizePhone resolves an email address
 *    and an E.164 number from the same column, and a toggle that only changes a keyboard would be a
 *    control that lies about what the app does.
 *  • `.between`'s first link, "Use a code", swaps the kit's form to an OTP flow. There is no
 *    passwordless sign-in endpoint; the code screen this app has (verify-otp mode 'login') is only
 *    reachable after a correct password with MFA enabled, so the link would lead nowhere. Recovery —
 *    the row's second link — is a real screen and stays, on the trailing side where the app had it.
 *  • `social()` and the passkey `device` button have no implementation behind them either.
 *  • `.help` ("Need help?") sits under the kit's form. Every support surface in this app belongs to a
 *    module a person must already be signed in to reach (app/(doctor)/support, app/stays/support,
 *    app/voting/support), so there is nowhere to send a signed-out visitor.
 *
 * Copy is the concept's: title "Welcome back.", submit "Sign in", prompt "New to Spotlight? Create
 * account". The submit label changed case from the previous screen ("Sign In"), which is what the
 * kit's own `submit()` renders and what tests/e2e/auth/login.spec.ts now asserts.
 */

// Sign in with EITHER an email or a phone number. The field is validated loosely on
// phone regex would reject valid formats users type (+234…, 0803…, spaces, dashes).
const schema = z.object({
  identifier: z.string().trim().min(3, 'Enter your email or phone number'),
  password:   z.string().min(6, 'Password must be at least 6 characters'),
});
type Form = z.infer<typeof schema>;

export default function LoginScreen() {
  const { login } = useAuthStore();
  const [apiError, setApiError] = useState('');
  const { returnTo } = useLocalSearchParams<{ returnTo?: string }>();

  const { control, handleSubmit, formState: { errors, isSubmitting } } = useForm<Form>({
    resolver: zodResolver(schema),
  });

  const onSubmit = async (values: Form) => {
    setApiError('');
    try {
      await login(values.identifier, values.password);
      // Navigate to the originating module screen, or the home grid as fallback.
      // Validate returnTo is a ROOTED, non-protocol-relative path to prevent an
      // open redirect. startsWith('/') alone was not enough: "//evil.example"
      // passes it and a browser treats it as an absolute URL to another host, so
      // a crafted ?returnTo= could bounce a freshly-signed-in user off-site.
      const dest = (typeof returnTo === 'string' && returnTo.startsWith('/') && !returnTo.startsWith('//'))
        ? returnTo
        : '/(tabs)/home';
      router.replace(dest as never);
    } catch (err) {
      // The password was right and only verification is missing, so send them to
      // enter their code rather than showing a credentials error they cannot act on.
      if (err instanceof EmailNotConfirmedError) {
        router.push({ pathname: '/(auth)/verify-otp', params: { email: err.email } });
        return;
      }
      // The password was CORRECT and a second factor is now required. Same code
      // sign-in code (which returns a session) rather than a sign-up code.
      if (err instanceof MfaRequiredError) {
        router.push({ pathname: '/(auth)/verify-otp', params: { email: err.email, mode: 'login' } });
        return;
      }
      // the shared mapper returns 'Your session has expired. Please sign in
      // again.' — which is what a lapsed token means, and is nonsense on the
      // sign-in screen where there is no session yet.
      setApiError(getErrorMessage(err, { authAttempt: true }));
    }
  };

  return (
    <AuthScreenWrapper title="Welcome back." subtitle="Sign in to continue your Spotlight experience.">
      <Controller
        name="identifier"
        control={control}
        render={({ field }) => (
          <KitField
            label="Email or phone number"
            placeholder="you@example.com or 0803 000 0000"
            testID="login-identifier"
            // 'email-address' rather than a numeric pad: this one field takes either,
            // and a numeric keyboard would make the email case unusable.
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            error={errors.identifier?.message}
            value={field.value}
            onChangeText={field.onChange}
          />
        )}
      />
      <Controller
        name="password"
        control={control}
        render={({ field }) => (
          <KitField
            label="Password"
            placeholder="Enter your password"
            testID="login-password"
            secure
            error={errors.password?.message}
            value={field.value}
            onChangeText={field.onChange}
          />
        )}
      />

      {/* `.between{justify-content:space-between}` — the kit's row holds two links, and the empty
          slot stands in for the one this app cannot offer, so recovery keeps the trailing edge. */}
      <View style={styles.forgotRow}>
        <View />
        <KitLink label="Forgot password?" size="quiet" onPress={() => router.push('/(auth)/forgot-password')} testID="login-forgot" />
      </View>

      {apiError ? (
        <Text style={styles.apiError} accessibilityRole="alert" testID="login-api-error">{apiError}</Text>
      ) : null}

      <KitButton
        label="Sign in"
        onPress={handleSubmit(onSubmit)}
        loading={isSubmitting}
        testID="login-submit"
        // `#page .error:empty+.primary{margin-top:8px}` — with no message the button still gets the
        // kit's 8px; with one, the error's own 12px bottom margin is the gap.
        style={{ marginTop: apiError ? 0 : KitShape.fieldButtonGap }}
      />

      <KitPrompt
        text="New to Spotlight?"
        linkLabel="Create account"
        onPress={() => router.push('/(auth)/signup')}
        testID="login-prompt"
        linkTestID="login-signup-link"
        style={styles.prompt}
      />

      {/* Development-only host picker; renders null outside the dev build. */}
      <ServerSwitch />
    </AuthScreenWrapper>
  );
}

const styles = StyleSheet.create({
  // `.between{display:flex;align-items:center;justify-content:space-between}` — one item, so the
  // empty first slot keeps the recovery link on the trailing edge it has always had here.
  forgotRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  // `.error:not(:empty){color:#b32623;font-size:.9rem;line-height:1.45;margin:12px 0}`
  apiError: {
    ...KitType.error,
    color: KitColor.error,
    marginTop: KitShape.errorGap,
    marginBottom: KitShape.errorGap,
  },
  // `.prompt,.help,.resend{font-size:.91rem;text-align:center;margin-top:9px}`
  prompt: { textAlign: 'center', marginTop: KitShape.promptGap },
});
