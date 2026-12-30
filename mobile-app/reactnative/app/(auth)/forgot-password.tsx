import React, { useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useForm, Controller } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'expo-router';
import AuthScreenWrapper from '@/components/AuthScreenWrapper';
import KitButton from '@/components/welcome/KitButton';
import KitField from '@/components/welcome/KitField';
import { KitPrompt } from '@/components/welcome/KitLink';
import { goBack } from '@/lib/navigation';
import { KitColor, KitShape, KitType } from '@/constants/welcomeKit';
import * as authApi from '@/api/auth.api';
import { accountNotFoundMessage, clearPendingReset } from '@/api/authOtp';
import { getErrorMessage } from '@/utils/errorMapper';

/**
 * Step 1 of the OTP reset, drawn to concept 4's `auth()` in its `forgot` variant (app.js:107-122):
 * title "Reset your password", one identity field, a centred submit, and the `.prompt` line that gets
 * a person back to sign-in when they remember after all.
 *
 * What the variant shows that this screen does not:
 *  • `identity()`'s Phone/Email `.tabs` — recovery accepts either in one field, because the backend
 *    resolves an email address and an E.164 number from the same column and never reveals which it
 *    found (404 account_not_found is answered in the caller's own words, ADR-PR801).
 *  • `.demo` ("Interactive demo · Use fictional details only") and `.example` ("Fill sample details")
 *    are prototype furniture.
 *  • The Mail icon the previous version drew inside the box: the kit has no leading icon on a plain
 *    `.field input`. Only `.entry` gets slots, and only for the dial and the reveal button.
 *
 * Step 1 of the OTP reset: email OR phone number. The code is emailed to the
 * account's address either way; the server resolves a phone number and never
 * reveals the address. When nothing matches it says so (404 account_not_found,
 * ADR-PR801) and the screen names what was typed.
 */
const schema = z.object({ identifier: z.string().trim().min(3, 'Enter your email or phone number') });
type Form = z.infer<typeof schema>;

export default function ForgotPasswordScreen() {
  const router = useRouter();
  const [apiError, setApiError] = useState('');

  const { control, handleSubmit, formState: { errors, isSubmitting } } = useForm<Form>({
    resolver: zodResolver(schema),
  });

  const onSubmit = async (values: Form) => {
    setApiError('');
    try {
      clearPendingReset();
      await authApi.forgotPassword({ identifier: values.identifier });
      router.push({ pathname: '/(auth)/reset-code', params: { identifier: values.identifier.trim() } });
    } catch (err) {
      setApiError(accountNotFoundMessage(err, values.identifier) ?? getErrorMessage(err));
    }
  };

  return (
    <AuthScreenWrapper
      title="Reset your password"
      subtitle="Enter your email or phone number and we’ll email a one-time code."
      showBack
    >
      <Controller
        name="identifier"
        control={control}
        render={({ field }) => (
          <KitField
            label="Email or phone number"
            placeholder="you@example.com or 0803 000 0000"
            testID="forgot-identifier"
            // 'email-address' rather than a numeric pad: this one field takes either.
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            error={errors.identifier?.message}
            value={field.value}
            onChangeText={field.onChange}
          />
        )}
      />

      {/* `.error:not(:empty){margin:12px 0}` — the field above it keeps 6px in CSS and collapses
          against this, so 12 is the whole gap and only the bottom half is kept for the button. */}
      {apiError ? (
        <Text style={styles.apiError} accessibilityRole="alert" testID="forgot-api-error">{apiError}</Text>
      ) : null}

      <KitButton
        label="Send code"
        onPress={handleSubmit(onSubmit)}
        loading={isSubmitting}
        testID="forgot-submit"
        // `#page .field+.primary,#page .error:empty+.primary{margin-top:8px}`
        style={{ marginTop: apiError ? 0 : KitShape.fieldButtonGap }}
      />

      {/* `.prompt` — the kit's `forgot` copy, and a route that exists. */}
      <KitPrompt
        text="Remembered it?"
        linkLabel="Sign in"
        onPress={() => goBack('/(auth)/login')}
        testID="forgot-prompt"
        linkTestID="forgot-signin-link"
        style={styles.prompt}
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
  prompt: { textAlign: 'center', marginTop: KitShape.promptGap },
});
