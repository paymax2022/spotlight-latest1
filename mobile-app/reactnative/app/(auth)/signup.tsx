import Gift from 'lucide-react-native/icons/gift';
import Lock from 'lucide-react-native/icons/lock';
import Mail from 'lucide-react-native/icons/mail';
import User from 'lucide-react-native/icons/user';
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useForm, Controller } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import AuthScreenWrapper from '@/components/AuthScreenWrapper';
import ConsentToggle from '@/components/ConsentToggle';
import PhoneNumberInput from '@/components/PhoneNumberInput';
import { isValid as isValidPhone } from '@/lib/phone/phone';
import TextInputField from '@/components/TextInputField';
import PrimaryButton from '@/components/PrimaryButton';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { useAuthStore } from '@/store/authStore';
import { getErrorMessage } from '@/utils/errorMapper';

const schema = z.object({
  fullName: z.string().min(2, 'Enter your full name'),
  email:    z.string().email('Enter a valid email'),
  // Validated with the shared util rather than a length check: "0801234567"
  // is ten characters and passes min(10) while being one digit short.
  phone:    z.string().refine((v) => isValidPhone(v), 'Enter a valid phone number'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  // Direct Referral Rewards (PRD §5.2) — optional. Attribution is invisible to
  // the referred user; a blank or bad code never blocks signup.
  referralCode: z.string().optional(),
  // Required, and required IN THE SCHEMA rather than as a check inside onSubmit: a
  // tickbox that only the button handler respects can be bypassed by pressing Enter in a
  // field, which is exactly the path a person in a hurry takes. An unaccepted Terms box
  // must make the form invalid, not merely the button dim.
  acceptsTerms: z.boolean().refine((v) => v, 'Accept the Terms & Conditions to continue'),
  // Explicitly NOT refined. The promotional offer is a separate permission, and folding it
  // into the price of an account would void the Terms acceptance next to it.
  marketingOptIn: z.boolean(),
});
type Form = z.infer<typeof schema>;

export default function SignupScreen() {
  const { register } = useAuthStore();
  const [apiError, setApiError] = useState('');

  const { control, handleSubmit, formState: { errors, isSubmitting } } = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: { acceptsTerms: false, marketingOptIn: false },
  });

  const onSubmit = async (values: Form) => {
    setApiError('');
    try {
      // The referral code travels WITH registration: Go attributes it server-side
      // before any session exists. A separate client call after register() cannot
      // work on the OTP path (no session yet, so the authenticated attribute request
      // 401s) and its error was swallowed, so referred users were never recorded.
      // The two consent choices ride the same request for the same reason — Go files
      // them against the id the account is created with, so the record is as old as
      // the account.
      const result = await register({ ...values, referralCode: values.referralCode?.trim() || undefined });
      if (result.needsOtp) {
        router.push({ pathname: '/(auth)/verify-otp', params: { email: result.email } });
      }
      // If no OTP needed, AuthGate redirects to home
    } catch (err) {
      setApiError(getErrorMessage(err));
    }
  };

  return (
    <AuthScreenWrapper
      title="Create your account"
      subtitle="Your email and phone number are both required — they are how we send receipts and get your account back for you."
      showBack
    >
      <Controller name="fullName" control={control} render={({ field }) => (
        <TextInputField label="Full name" placeholder="Jane Smith" autoCapitalize="words"
          leftIcon={<User size={18} color={Colors.outline} strokeWidth={1.8} />}
          error={errors.fullName?.message} value={field.value} onChangeText={field.onChange} />
      )} />
      <Controller name="email" control={control} render={({ field }) => (
        <TextInputField label="Email address" placeholder="you@example.com" keyboardType="email-address" autoCapitalize="none"
          leftIcon={<Mail size={18} color={Colors.outline} strokeWidth={1.8} />}
          error={errors.email?.message} value={field.value} onChangeText={field.onChange} />
      )} />
      <Controller name="phone" control={control} render={({ field }) => (
        // Stores E.164 ("+2348012345678"). The value submitted is therefore the
        // same shape the backend's NormalizePhone resolves at sign-in, so an
        // account can always be found by the number it was created with.
        <PhoneNumberInput label="Phone number"
          value={field.value} onChange={({ e164, nsn }) => field.onChange(e164 || nsn)}
          error={errors.phone?.message} testID="signup-phone" />
      )} />
      <Controller name="password" control={control} render={({ field }) => (
        <TextInputField label="Password" placeholder="Min. 8 characters" secure
          leftIcon={<Lock size={18} color={Colors.outline} strokeWidth={1.8} />}
          error={errors.password?.message} value={field.value} onChangeText={field.onChange} />
      )} />
      <Controller name="referralCode" control={control} render={({ field }) => (
        <TextInputField label="Referral code (optional)" placeholder="Enter a friend's code" autoCapitalize="characters"
          leftIcon={<Gift size={18} color={Colors.outline} strokeWidth={1.8} />}
          error={errors.referralCode?.message} value={field.value ?? ''} onChangeText={field.onChange} />
      )} />

      {/* The two permissions, asked for separately because they mean different things.
          The document links are their own row rather than links inside the tickbox label:
          a link nested in a control toggles it as a side effect of being read on web, and
          reading the Terms should never be able to accept them. */}
      <View style={styles.consents}>
        <Controller name="acceptsTerms" control={control} render={({ field }) => (
          <ConsentToggle
            checked={field.value}
            onToggle={field.onChange}
            error={errors.acceptsTerms?.message}
            testID="signup-terms"
            // The exact sentence src/legal/terms.ts quotes when it explains how the
            // contract is formed. legalDocs.spec.ts fails if the two drift apart: a
            // document that describes a tickbox the screen does not show is describing
            // a consent nobody gave.
            label="I accept the Terms & Conditions and acknowledge the Privacy Policy."
          />
        )} />
        <View style={styles.legalLinks}>
          <Pressable onPress={() => router.push('/legal/terms')} accessibilityRole="link" hitSlop={8} testID="signup-terms-link">
            <Text style={styles.link}>Read the Terms & Conditions</Text>
          </Pressable>
          <Text style={styles.dot}>·</Text>
          <Pressable onPress={() => router.push('/legal/privacy')} accessibilityRole="link" hitSlop={8} testID="signup-privacy-link">
            <Text style={styles.link}>Privacy Policy</Text>
          </Pressable>
        </View>
        <Controller name="marketingOptIn" control={control} render={({ field }) => (
          <ConsentToggle
            checked={field.value}
            onToggle={field.onChange}
            testID="signup-marketing"
            label="Send me offers, updates and promotions. (Optional)"
          />
        )} />
      </View>

      {apiError ? <Text style={styles.apiError}>{apiError}</Text> : null}

      <PrimaryButton label="Create free account" onPress={handleSubmit(onSubmit)} loading={isSubmitting} style={{ marginTop: Spacing.sm }} />

      <Pressable onPress={() => goBack('/(auth)/login')} style={styles.signIn}>
        <Text style={styles.signInText}>Already have an account? <Text style={styles.signInLink}>Sign in</Text></Text>
      </Pressable>
    </AuthScreenWrapper>
  );
}

const styles = StyleSheet.create({
  consents:   { marginTop: Spacing.md, gap: Spacing.xs },
  legalLinks: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginLeft: 22 + Spacing.sm, marginBottom: Spacing.xs },
  link:       { ...Typography.labelSm, color: Colors.secondary },
  dot:        { ...Typography.labelSm, color: Colors.outlineVariant },
  apiError:   { ...Typography.labelSm, color: Colors.error, textAlign: 'center', marginBottom: Spacing.sm },
  signIn:     { alignItems: 'center', marginTop: Spacing.md },
  signInText: { ...Typography.bodyMd, color: Colors.onSurfaceVariant },
  signInLink: { color: Colors.secondary, fontWeight: '600' },
});
