import React, { useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { router } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useForm, Controller } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import AuthScreenWrapper from '@/components/AuthScreenWrapper';
import PhoneNumberInput from '@/components/PhoneNumberInput';
import KitButton from '@/components/welcome/KitButton';
import KitField from '@/components/welcome/KitField';
import KitConsent, { ConsentLink, ConsentWords, KitConsentBlock } from '@/components/welcome/KitConsent';
import { KitPrompt } from '@/components/welcome/KitLink';
import { isValid as isValidPhone } from '@/lib/phone/phone';
import { KitColor, KitShape, KitType } from '@/constants/welcomeKit';
import { useAuthStore } from '@/store/authStore';
import { getErrorMessage } from '@/utils/errorMapper';

/**
 * Sign-up, drawn to concept 4 "Signature" of the Spotlight_Welcome_Kit (`auth()` from app.js:107-122
 * with `wrap()` and `termsRow()`), while keeping the app's own contract: both an email address and a
 * phone number are collected, then a password.
 *
 * What that means against the concept, field by field:
 *  • The kit offers Phone *or* Email through `.tabs` and a `method` switch. Spotlight needs both at
 *    registration — email is the verification and receipt channel, the E.164 number is what the
 *    backend's NormalizePhone resolves at sign-in — so the tabs are replaced by two `.field`s rather
 *    than traded between. The geometry each one uses is still the kit's.
 *  • `social()` (Google/Apple) and the passkey `device` button are not rendered: nothing in the app
 *    completes them, and the e2e suite asserts the words never appear.
 *  • `.demo` ("Interactive demo · Use fictional details only") and `.example` ("Fill sample details")
 *    are prototype furniture and stay in the kit.
 *  • `password()` in the kit is labelled "Demo password" with a fictional placeholder. This is the
 *    real form, so the label is "Password" and the hint is the actual policy (min. 8), which the
 *    schema below enforces.
 *  • The referral code is ours, not the kit's (Direct Referral Rewards, PRD §5.2). It takes the
 *    standard field shape so it reads as part of the same form.
 *
 * Vertical rhythm: every gap below is the kit's, converted for a renderer that adds margins instead
 * of collapsing them — so spacing is written as a top margin on the block that follows, and a block
 * that would have collapsed (a 14px consent bottom against a 12px error top) keeps only the larger.
 */

const schema = z.object({
  fullName: z.string().min(2, 'Enter your full name'),
  email:    z.string().email('Enter a valid email'),
  // Validated with the shared util rather than a length check: "0801234567"
  // is ten characters and passes min(10) while being one digit short.
  phone:    z.string().refine((v) => isValidPhone(v), 'Enter a valid phone number'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  // Optional. Attribution is invisible to the referred user; a blank or bad code never blocks signup.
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

  const openTerms = () => router.push('/legal/terms');
  const openPrivacy = () => router.push('/legal/privacy');

  return (
    <AuthScreenWrapper
      title="Let’s get you started."
      subtitle="Your email and phone number are both required — they are how we send receipts and get your account back for you."
      showBack
    >
      <Controller name="fullName" control={control} render={({ field }) => (
        <KitField label="Full name" placeholder="Jane Smith" autoCapitalize="words"
          testID="signup-fullname" error={errors.fullName?.message}
          value={field.value} onChangeText={field.onChange} />
      )} />
      <Controller name="email" control={control} render={({ field }) => (
        <KitField label="Email address" placeholder="you@example.com" keyboardType="email-address"
          autoCapitalize="none" testID="signup-email" error={errors.email?.message}
          value={field.value} onChangeText={field.onChange} />
      )} />
      <Controller name="phone" control={control} render={({ field }) => (
        // Stores E.164 ("+2348012345678"). The value submitted is therefore the
        // same shape the backend's NormalizePhone resolves at sign-in, so an
        // account can always be found by the number it was created with.
        // `tone="welcome"` is the kit's `.entry`/`.dial`/`.region` drawing; the design-system
        // version stays behind it for the other 31 screens that use this component.
        <PhoneNumberInput tone="welcome" label="Phone number"
          value={field.value} onChange={({ e164, nsn }) => field.onChange(e164 || nsn)}
          error={errors.phone?.message} testID="signup-phone" />
      )} />
      <Controller name="password" control={control} render={({ field }) => (
        <KitField label="Password" placeholder="Min. 8 characters" secure
          testID="signup-password" error={errors.password?.message}
          value={field.value} onChangeText={field.onChange} />
      )} />
      <Controller name="referralCode" control={control} render={({ field }) => (
        <KitField label="Referral code (optional)" placeholder="Enter a friend’s code"
          autoCapitalize="characters" testID="signup-referral" error={errors.referralCode?.message}
          value={field.value ?? ''} onChangeText={field.onChange} />
      )} />

      {/*
        The two permissions, asked for separately because they mean different things, in one
        `.consent` block because they are one decision to read. The document links sit inside the
        sentence the way the kit sets them — but the checkbox is a sibling of the text, not its
        ancestor, so opening a document cannot tick a box. `accessibilityLabel` carries the whole
        sentence because the visible label is split into five spans: src/legal/terms.ts quotes that
        sentence as the words a person accepts, and legalDocs.spec.ts proves the two agree.
      */}
      <KitConsentBlock>
        <Controller name="acceptsTerms" control={control} render={({ field }) => (
          <KitConsent
            checked={field.value}
            onToggle={field.onChange}
            error={errors.acceptsTerms?.message}
            testID="signup-terms"
            accessibilityLabel="I accept the Terms & Conditions and acknowledge the Privacy Policy."
            label={<>
              <ConsentWords label="I accept the " onToggle={() => field.onChange(!field.value)} />
              <ConsentLink label="Terms & Conditions" onPress={openTerms} testID="signup-terms-link" />
              <ConsentWords label=" and acknowledge the " onToggle={() => field.onChange(!field.value)} />
              <ConsentLink label="Privacy Policy" onPress={openPrivacy} testID="signup-privacy-link" />
              <ConsentWords label="." onToggle={() => field.onChange(!field.value)} />
            </>}
          />
        )} />
        <Controller name="marketingOptIn" control={control} render={({ field }) => (
          <KitConsent
            checked={field.value}
            onToggle={field.onChange}
            testID="signup-marketing"
            label="Send me offers, updates and promotions. (Optional)"
          />
        )} />
      </KitConsentBlock>

      {/* `div.error[role=alert]` between the consents and the button. The block above already leaves
          14px, which is more than `.error{margin:12px 0}` would collapse to, so only the 12 below is
          kept — that is the gap the submit button sees. */}
      {apiError ? (
        <Text style={styles.apiError} accessibilityRole="alert" testID="signup-api-error">{apiError}</Text>
      ) : null}

      <KitButton
        label="Create free account"
        onPress={handleSubmit(onSubmit)}
        loading={isSubmitting}
        testID="signup-submit"
      />

      {/* `.prompt` — the kit's own line and link labels for a person who already has an account. */}
      <KitPrompt
        text="Already have an account?"
        linkLabel="Sign in"
        onPress={() => goBack('/(auth)/login')}
        testID="signup-prompt"
        linkTestID="signup-signin-link"
        style={styles.prompt}
      />
    </AuthScreenWrapper>
  );
}

const styles = StyleSheet.create({
  // `.error:not(:empty){color:#b32623;font-size:.9rem;line-height:1.45;margin:12px 0}` — flush left,
  // centring it would break the column every other block in the sheet keeps.
  apiError: {
    ...KitType.error,
    color: KitColor.error,
    marginTop: 0,
    marginBottom: KitShape.errorGap,
  },
  // `.prompt,.help,.resend{font-size:.91rem;text-align:center;margin-top:9px}`
  prompt: { textAlign: 'center', marginTop: KitShape.promptGap },
});
