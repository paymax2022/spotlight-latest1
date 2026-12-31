import React, { useEffect, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useForm, Controller } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'expo-router';
import AuthScreenWrapper from '@/components/AuthScreenWrapper';
import KitButton from '@/components/welcome/KitButton';
import KitDone from '@/components/welcome/KitDone';
import KitField from '@/components/welcome/KitField';
import { KitColor, KitShape, KitType } from '@/constants/welcomeKit';
import * as authApi from '@/api/auth.api';
import { getPendingReset, clearPendingReset } from '@/api/authOtp';
import { getErrorMessage } from '@/utils/errorMapper';

/**
 * Step 3 of the OTP reset, drawn to the kit's `reset` screen (`wrap('Choose a new password', …)` at
 * app.js:144 with `password(true)` from app.js:105).
 *
 * Step 3 of the OTP reset. Reachable only with a verified code: the single-use
 * token from reset-code.tsx is read from memory. With none (app restarted, or a
 * deep link straight here) there is nothing to authorise the change, so the user
 * is sent back to the start rather than shown a form that cannot succeed.
 *
 * `password(true)` is the kit's own password drawing: a `.field` label, an `.entry` with the 44px
 * reveal button, and `<small id="strength">Use at least 8 characters</small>` under it — which happens
 * to be this app's real policy, so the line ships instead of being demo copy. The label drops the
 * kit's "demo" word, the placeholder drops "Use a fictional example", and `.example` ("Fill sample
 * details") does not appear at all. The second field is ours: a reset with no confirmation step lets a
 * mistyped character become the new password silently.
 *
 * The success state is `.done` rather than another sheet — the concept switches layout entirely when a
 * flow finishes (KitDone), and the button goes where the kit's `resetDone` primary goes.
 */
const schema = z
  .object({
    password:        z.string().min(8, 'Password must be at least 8 characters'),
    confirmPassword: z.string(),
  })
  .refine((v) => v.password === v.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

type Form = z.infer<typeof schema>;

export default function ResetPasswordScreen() {
  const router = useRouter();
  const [done, setDone]         = useState(false);
  const [apiError, setApiError] = useState('');

  useEffect(() => {
    if (!getPendingReset()) router.replace('/(auth)/forgot-password');
  }, [router]);

  const { control, handleSubmit, formState: { errors, isSubmitting } } = useForm<Form>({
    resolver: zodResolver(schema),
  });

  const onSubmit = async (values: Form) => {
    setApiError('');
    const pending = getPendingReset();
    if (!pending) { router.replace('/(auth)/forgot-password'); return; }
    try {
      await authApi.resetPassword({ ...pending, password: values.password });
      clearPendingReset();
      setDone(true);
    } catch (err) {
      setApiError(getErrorMessage(err));
    }
  };

  if (done) {
    return (
      <KitDone
        title="Password updated"
        body="You can now sign in with your new password."
        actionLabel="Back to sign in"
        onAction={() => router.replace('/(auth)/login')}
        testID="reset-done"
      />
    );
  }

  return (
    <AuthScreenWrapper
      title="Choose a new password"
      subtitle="Your code is verified. Choose a new password of at least 8 characters."
      showBack
    >
      <Controller
        name="password"
        control={control}
        render={({ field }) => (
          <KitField
            label="New password"
            placeholder="Enter your password"
            hint="Use at least 8 characters"
            testID="reset-password"
            secure
            error={errors.password?.message}
            value={field.value}
            onChangeText={field.onChange}
          />
        )}
      />
      <Controller
        name="confirmPassword"
        control={control}
        render={({ field }) => (
          <KitField
            label="Confirm password"
            placeholder="Re-enter your password"
            testID="reset-confirm"
            secure
            error={errors.confirmPassword?.message}
            value={field.value}
            onChangeText={field.onChange}
          />
        )}
      />
      {/* `.error:not(:empty){margin:12px 0}` — 12 above beats the field's own 6, and 12 below beats
          the button's 8, so the submit keeps no top margin of its own. */}
      {apiError ? (
        <Text style={styles.apiError} accessibilityRole="alert" testID="reset-api-error">{apiError}</Text>
      ) : null}
      <KitButton
        label="Reset password"
        onPress={handleSubmit(onSubmit)}
        loading={isSubmitting}
        testID="reset-submit"
        style={{ marginTop: apiError ? 0 : KitShape.fieldButtonGap }}
      />
    </AuthScreenWrapper>
  );
}

const styles = StyleSheet.create({
  apiError: {
    ...KitType.error,
    color: KitColor.error,
    marginTop: KitShape.errorGap,
    marginBottom: KitShape.errorGap,
  },
});
