import Lock from 'lucide-react-native/icons/lock';
import React, { useEffect, useState } from 'react';
import { Text, StyleSheet } from 'react-native';
import { useForm, Controller } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'expo-router';
import AuthScreenWrapper from '@/components/AuthScreenWrapper';
import TextInputField from '@/components/TextInputField';
import PrimaryButton from '@/components/PrimaryButton';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import * as authApi from '@/api/auth.api';
import { getPendingReset, clearPendingReset } from '@/api/authOtp';
import { getErrorMessage } from '@/utils/errorMapper';

// Step 3 of the OTP reset. Reachable only with a verified code: the single-use
// token from reset-code.tsx is read from memory. With none (app restarted, or a
// deep link straight here) there is nothing to authorise the change, so the user
// is sent back to the start rather than shown a form that cannot succeed.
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
      <AuthScreenWrapper title="Password updated" subtitle="Your password has been changed. You can now sign in with your new password.">
        <PrimaryButton label="Go to Sign In" onPress={() => router.replace('/(auth)/login')} style={{ marginTop: Spacing.md }} />
      </AuthScreenWrapper>
    );
  }

  return (
    <AuthScreenWrapper
      title="Set new password"
      subtitle="Your code is verified. Choose a new password of at least 8 characters."
    >
      <Controller
        name="password"
        control={control}
        render={({ field }) => (
          <TextInputField
            label="New password"
            placeholder="Min. 8 characters"
            secureTextEntry
            leftIcon={<Lock size={18} color={Colors.outline} strokeWidth={1.8} />}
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
          <TextInputField
            label="Confirm password"
            placeholder="Re-enter your password"
            secureTextEntry
            leftIcon={<Lock size={18} color={Colors.outline} strokeWidth={1.8} />}
            error={errors.confirmPassword?.message}
            value={field.value}
            onChangeText={field.onChange}
          />
        )}
      />
      {apiError ? <Text style={styles.error}>{apiError}</Text> : null}
      <PrimaryButton
        label="Update Password"
        onPress={handleSubmit(onSubmit)}
        loading={isSubmitting}
        style={{ marginTop: Spacing.sm }}
      />
    </AuthScreenWrapper>
  );
}

const styles = StyleSheet.create({
  error: { ...Typography.labelSm, color: Colors.error, textAlign: 'center', marginBottom: Spacing.sm },
});
