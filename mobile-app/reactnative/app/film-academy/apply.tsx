// Posts to /api/academy/apply, the same endpoint the web form uses. Required by
// the server: full_name, email, phone, batch_id, at least one area of interest,
// and motivation. Those are validated here too so a user is not sent a 400 for
// something the form could have told them immediately.
// IDENTITY IS NOT RE-ASKED. Name, email and phone come from the signed-in
// account (the overview payload's `applicant`, with the auth store as an
// immediate fallback) and are shown read-only. Only a field the account genuinely
// lacks gets an input — and what the user types there is saved back to the
// profile by the server, so the next module does not ask for it either. The
// email is never editable: it is the account's address, and the server uses the
// session's own value regardless of what is posted.
//
// Design: the prototype's `checkout` page (App.js:59) — one page title, then
// hairline boxes that hold labelled rows, a section head per field group, the
// design's `search` field shape for a text input, `choice` rows for the selects,
// and the CTA in the sticky dock, dead until the form is actually submittable.

import ChevronDown from 'lucide-react-native/icons/chevron-down';
import React, { useEffect, useMemo } from 'react';
import {
  View, Text, StyleSheet, ScrollView, Pressable, TextInput, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { T, base } from '@/features/filmAcademy/studio';
import { Glyph } from '@/features/filmAcademy/icons';
import {
  Button, ChoiceRow, Notice, RowItem, Spacer, StickyBar, StudioHeader, Tile,
} from '@/features/filmAcademy/components';
import { getOverview, applyToBatch, FILM_ACADEMY_STATUS_KEY } from '@/features/filmAcademy/api';
import { ACADEMY_PAYMENTS } from '@/features/filmAcademy/payments';
import { alertAsync } from '@/lib/confirm';
import { useAuthStore } from '@/store/authStore';
import { normalizeAccountName } from '@/features/account/name';
import { usePaystackGateway, PAYSTACK_PUBLIC_KEY, PAYSTACK_ALL_CHANNELS } from '@/features/payments';
import { FILM_ACADEMY_KEY } from './index';

export default function FilmAcademyApplyScreen() {
  const { batchId, area, formats } = useLocalSearchParams<{
    batchId?: string; area?: string; formats?: string;
  }>();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: FILM_ACADEMY_KEY, queryFn: getOverview });
  const batch = data?.batches.find((b) => b.id === batchId);

  // When the programme charges an application fee, the server requires a
  // verified Paystack reference — the submit would be rejected without one. Say
  // so BEFORE the user fills anything in, rather than failing them at the end.
  // Registration is free now (the fee has been removed, so people can register
  // without paying), so the expected path is feeRequired === false and the form
  // submits with no charge; the paid branch stays for a settings flip back.
  const feeRequired =
    String(data?.settings?.registration_type ?? '').toLowerCase() === 'paid' &&
    Number(data?.settings?.application_fee ?? 0) > 0;
  // The server gates charging on registration_type alone — even with a zero
  // fee it still expects the first tuition instalment — so this flag, not
  // feeRequired, decides whether anything is collected here.
  const registrationPaid =
    String(data?.settings?.registration_type ?? '').toLowerCase() === 'paid';
  const baseFee = Number(data?.settings?.application_fee ?? 0);
  // Only the areas this batch offers — exactly. An empty entry means the batch
  // has no trainings set, and the form shows none rather than inventing the
  // full catalogue; only a wholly absent entry (an older server) is treated as
  // unrestricted.
  const offeredSlugs = batchId ? data?.batchAreas?.[batchId] : undefined;
  const interestAreas = useMemo(
    () => (offeredSlugs === undefined
      ? (data?.interestAreas ?? [])
      : (data?.interestAreas ?? []).filter((a) => offeredSlugs.includes(a.slug))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data?.interestAreas, data?.batchAreas, batchId],
  );

  const gateway = usePaystackGateway();
  // Without a publishable key the gateway cannot open at all, so say that
  // rather than letting the user tap Pay into a dead sheet.
  const payReady = Boolean(PAYSTACK_PUBLIC_KEY);

  // What the platform already knows. The server payload wins (it reads the
  // the card is never briefly blank on a warm cache.
  const account = useAuthStore((s) => s.user);
  const accountName = normalizeAccountName(account?.fullName, account?.email);
  const known = {
    fullName: (data?.applicant?.full_name || accountName || '').trim(),
    email:    (data?.applicant?.email     || account?.email  || '').trim(),
    phone:    (data?.applicant?.phone     || account?.phone  || '').trim(),
  };

  // Only ever hold what the ACCOUNT could not supply. A field the account has is
  // not editable here — changing it belongs in the profile, not in one form.
  const [fullName, setFullName]     = React.useState('');
  const [phone, setPhone]           = React.useState('');
  // Accordion state: { areaSlug: formatKey } — presence of a slug means the
  // area is selected, and the value is the format line (sub) the applicant
  // tapped. An empty value only ever appears on a legacy server with no
  // format table, where the header tap selects the area directly.
  const [selections, setSelections] = React.useState<Record<string, string>>({});
  const [openSlug, setOpenSlug]     = React.useState<string | null>(null);
  const [motivation, setMotivation] = React.useState('');
  const [experience, setExperience] = React.useState('');
  const [pref, setPref]             = React.useState<'one_off' | 'installment'>('installment');
  const [busy, setBusy]             = React.useState(false);
  const [error, setError]           = React.useState<string | null>(null);

  // zone until its declaration runs — computing the total above the useState
  // threw "Cannot access 'areas' before initialization" on every render.
  // The SERVER recomputes this total from the same admin-managed rows when the
  // application is submitted, so it is a display convenience and cannot be used
  // to pay less.
  // TUITION for the chosen areas — payable on ACCEPTANCE and refundable. It is
  // shown so the applicant knows the commitment, but it is NOT collected here:
  // charging it at submit would take hundreds of thousands of naira, before
  // anyone had read the application, under a fee the settings mark
  // non-refundable.
  // Pricing comes from the composite format table (five formats per area).
  // The server recomputes the same sum from its own rows, so this total is a
  // display convenience and cannot be used to pay less.
  const structure = data?.pricingStructure ?? [];
  const hasStructure = structure.length > 0
    && interestAreas.some((a) => (a.pricing_options?.length ?? 0) > 0);
  const priceOf = (a: (typeof interestAreas)[number], key: string) =>
    (a.pricing_options ?? []).find((o) => o.key === key)?.price_ngn ?? 0;
  const selectedAreas = interestAreas.filter((a) => selections[a.slug] !== undefined);
  const areaFee = (a: (typeof interestAreas)[number]) =>
    hasStructure ? priceOf(a, selections[a.slug] ?? '') : Number(a.fee_ngn ?? 0);
  const areasTotal = selectedAreas.reduce((sum, a) => sum + areaFee(a), 0);
  // Without the format table (an older server) keep the previous behaviour:
  // the chosen areas' sum, falling back to the batch's flat fee when zero.
  const tuitionTotal = hasStructure
    ? areasTotal
    : areasTotal > 0
      ? areasTotal
      : selectedAreas.length > 0
        ? Number(batch?.training_fee_ngn ?? 0)
        : 0;

  // The only amount charged at submit. Non-refundable.
  const applicationFee = baseFee;

  // ONE payment at submit: the application fee plus the FIRST tuition
  // instalment. Mirrors tuitionPlanShape on the server, which verifies it.
  const billedTuition = tuitionTotal > 0 ? tuitionTotal : Number(batch?.training_fee_ngn ?? 0);
  const payUpfront = pref === 'one_off'
    || !['weekly', 'biweekly', 'monthly'].includes(String(batch?.fee_frequency ?? 'monthly'));
  const instalmentCount = payUpfront ? 1 : Math.min(12, Math.max(1, Number(batch?.installments_count ?? 1)));
  const discountPct = pref === 'one_off' ? Number(batch?.one_off_discount_pct ?? 0) : 0;
  const discountedTuition = Math.round(billedTuition * (1 - discountPct / 100) * 100) / 100;
  const firstTuitionPayment = billedTuition > 0
    ? (instalmentCount === 1 ? discountedTuition : Math.round((discountedTuition / instalmentCount) * 100) / 100)
    : 0;
  const applicationFeeDue = feeRequired ? applicationFee : 0;
  // ONE payment at submit — ONLY when registration is paid. With registration
  // free the server expects nothing at submit (expectedTotalPayment = 0, and it
  // records payment_status 'not_required'): charging the first tuition
  // instalment here would take real money the server would not record. Tuition
  // is instead settled offline, weekly, at the venue or by bank transfer.
  const payNow = registrationPaid ? applicationFeeDue + firstTuitionPayment : 0;
  // What is still owed once today's payment lands. Only meaningful on a real
  // instalment plan (more than one charge), and it uses the same rounded unit
  // the server's tuitionPlanShape bills against, so the figure cannot drift
  // from the schedule created on submit.
  const balanceOutstanding = firstTuitionPayment > 0 && instalmentCount > 1
    ? Math.round((discountedTuition - firstTuitionPayment) * 100) / 100
    : 0;

  // The cap is served by the API, not hardcoded here: it is a commercial rule and
  // the server is what enforces it. This only stops the user reaching a rejection.
  const maxAreas = data?.maxInterestAreas ?? 2;
  const selectedCount = Object.keys(selections).length;
  const atLimit = selectedCount >= maxAreas;

  // The hub hands over what was picked there: `area` lists the trainings,
  // `formats` the slug:key pairs whose format line was tapped. A format choice
  // only lands when the area is offered by this batch AND carries that key —
  // a crafted query cannot select something the server would reject. An area
  // named with no format just opens its accordion; with the legacy fee-per-area
  // server, a named area is selected directly.
  const preselectedSlugs = typeof area === 'string' ? area.split(',').filter(Boolean) : [];
  const preselectedFormats = typeof formats === 'string'
    ? formats.split(',').map((pair) => pair.split(':')).filter((kv) => kv.length === 2)
    : [];
  useEffect(() => {
    if (interestAreas.length === 0) return;
    if (preselectedSlugs.length === 0 && preselectedFormats.length === 0) return;
    setSelections((prev) => {
      const next = { ...prev };
      for (const [slug, key] of preselectedFormats) {
        if (slug in next) continue;
        const areaRow = interestAreas.find((a) => a.slug === slug);
        const knownKey = (areaRow?.pricing_options ?? []).some((o) => o.key === key);
        if (knownKey && Object.keys(next).length < maxAreas) next[slug] = key;
      }
      if (!hasStructure) {
        for (const slug of preselectedSlugs) {
          if (!(slug in next) && interestAreas.some((a) => a.slug === slug)
            && Object.keys(next).length < maxAreas) next[slug] = '';
        }
      }
      return next;
    });
    const first = preselectedFormats[0]?.[0] ?? preselectedSlugs[0];
    if (first) setOpenSlug((prev) => prev ?? first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [area, formats, interestAreas, maxAreas, hasStructure]);

  // What actually gets submitted: the account's value, or — only where the
  // account had none — what the user typed into the one input we still show.
  const applicantName  = known.fullName || fullName.trim();
  const applicantEmail = known.email;
  const applicantPhone = known.phone || phone.trim();

  // Tapping a sub (format line) selects that area in that format; tapping the
  // selected one again deselects the area. At the cap, a new area cannot be
  // added — its subs are disabled and the limit note explains why.
  const pickSub = (slug: string, key: string) =>
    setSelections((prev) => {
      if (prev[slug] === key) {
        const next = { ...prev };
        delete next[slug];
        return next;
      }
      if (!(slug in prev) && Object.keys(prev).length >= maxAreas) return prev;
      return { ...prev, [slug]: key };
    });

  // Legacy server without the format table: the header itself selects.
  const toggleArea = (slug: string) =>
    setSelections((prev) => {
      if (slug in prev) {
        const next = { ...prev };
        delete next[slug];
        return next;
      }
      if (Object.keys(prev).length >= maxAreas) return prev;
      return { ...prev, [slug]: '' };
    });

  const submitApplication = async (reference?: string) => {
    const selectedSlugs = Object.keys(selections);
    setBusy(true);
    try {
      await applyToBatch({
        batch_id: batchId!,
        // Sent for older servers that still require them. A current server
        // ignores the email and re-derives all three from the session.
        full_name: applicantName,
        email: applicantEmail,
        phone: applicantPhone,
        areas_of_interest: selectedSlugs,
        // The accordion choices: each area with the format line tapped. The
        // server records these pairs on the application; its own rows decide
        // what is invoiced.
        ...(hasStructure
          ? { area_selections: selectedSlugs.map((slug) => ({ slug, key: selections[slug] })) }
          : {}),
        motivation: motivation.trim(),
        experience: experience.trim() || undefined,
        payment_preference: pref,
        application_fee_reference: reference,
      });
      await qc.invalidateQueries({ queryKey: FILM_ACADEMY_KEY });
      await qc.invalidateQueries({ queryKey: FILM_ACADEMY_STATUS_KEY });
      // The charged path settled a payment; the free path filed an application
      // whose tuition is paid weekly, offline. Each is told what actually
      // happened rather than one shared sentence.
      await alertAsync(reference
        ? { title: 'You are in', message: 'Your payment was received and your place is secured. You can start learning now.' }
        : {
            title: 'Application submitted',
            message:
              `Your application is in. Tuition is ₦${ACADEMY_PAYMENTS.tuitionNgn.toLocaleString('en-NG')}, payable in instalments of ₦${ACADEMY_PAYMENTS.weeklyNgn.toLocaleString('en-NG')} weekly — at the Film Academy venue or by transfer to ${ACADEMY_PAYMENTS.bankName}, ${ACADEMY_PAYMENTS.accountNumber}.`,
          });
      router.replace('/film-academy/learn');
    } catch (e) {
      const msg = (e as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setError(msg || 'Could not submit your application. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = async () => {
    setError(null);
    // Mirror the server's required fields rather than discovering them via a 400.
    if (!batchId)            return setError('No cohort selected.');
    // The server decides who can apply — say so rather than showing an input we would ignore.
    if (!applicantEmail)     return setError('Please sign in to apply.');
    if (!applicantName)      return setError('Enter your full name.');
    if (!applicantPhone)     return setError('Enter your phone number.');
    if (selectedCount === 0) return setError('Tap a training, then tap the format you want to choose it.');
    if (selectedCount > maxAreas) {
      return setError(`Choose at most ${maxAreas} areas of interest for this batch.`);
    }
    if (hasStructure && Object.values(selections).some((k) => !k)) {
      return setError('Choose a training format for each training you selected.');
    }
    if (!motivation.trim())  return setError('Tell us why you want to join.');

    // Nothing due (free intake, no tuition) — submit straight away.
    if (payNow <= 0) return submitApplication();

    if (!payReady) {
      return setError('The payment gateway is unavailable right now. Please try again later.');
    }

    // Collect the single payment FIRST, then submit with its reference. The
    // server re-verifies the reference and amount against Paystack, so nothing
    // here is trusted. Amounts are NAIRA; Paystack takes kobo (x100).
    setBusy(true);
    gateway.open({
      email: applicantEmail,
      amountKobo: Math.round(payNow * 100),
      domain: 'academy_application',
      // Every Paystack option the integration enables: card, bank transfer / Pay
      // with Transfer, USSD, QR, EFT, Apple Pay and Google Pay. Applications are
      // ₦10k+ and many applicants fund them from a bank, not a card.
      channels: PAYSTACK_ALL_CHANNELS,
      metadataFields: [
        { display_name: 'Purpose',  variable_name: 'purpose',  value: 'Film Academy application + tuition' },
        { display_name: 'Cohort',   variable_name: 'batch_id', value: String(batchId) },
      ],
      onSuccess: (reference) => { void submitApplication(reference); },
      onCancel: () => { setBusy(false); setError('Payment cancelled — your application was not submitted.'); },
      onError: (m) => { setBusy(false); setError(m || 'Payment failed. Please try again.'); },
    });
  };

  // Read-only lines for what the account already holds — the same three rows the
  // shared account card drew, and only the ones it had a value for.
  const knownRows = [
    { label: 'Name',  value: known.fullName },
    { label: 'Email', value: known.email },
    { label: 'Phone', value: known.phone },
  ].filter((row) => Boolean(row.value));

  // The sticky CTA opens only on a form the server would accept — the exact
  // conditions onSubmit re-checks before it posts. Nothing is invented here: the
  // gateway branch is included because submitting without it files nothing.
  const canSubmit = Boolean(batchId) && Boolean(applicantEmail) && Boolean(applicantName)
    && Boolean(applicantPhone) && selectedCount > 0 && selectedCount <= maxAreas
    && !(hasStructure && Object.values(selections).some((k) => !k))
    && Boolean(motivation.trim()) && !(payNow > 0 && !payReady);
  const submitLabel = payNow > 0
    ? `Pay ₦${payNow.toLocaleString('en-NG')} & apply`
    : 'Submit application';
  // DISPLAY ONLY. The CTA is inert until `canSubmit` holds, so a half-filled form
  // would say nothing at all; this names the first condition still unmet, walking
  // the same clauses of `canSubmit` in the same order from the same derivations.
  // It gates nothing, submits nothing and changes no amount.
  const waitingFor = !batchId
    ? 'a selected cohort'
    : !applicantName
      ? 'your full name'
      : !applicantPhone
        ? 'your phone number'
        : selectedCount === 0
          ? 'a training and the format you want'
          : selectedCount > maxAreas
            ? `at most ${maxAreas} areas of interest`
            : hasStructure && Object.values(selections).some((k) => !k)
              ? 'a training format for each training you selected'
              : !motivation.trim()
                ? 'your motivation'
                : payNow > 0 && !payReady
                  ? 'the payment gateway to be available'
                  : null;

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title="Enrolment"
        onBack={() => goBack('/film-academy')}
        onBell={() => router.push('/notifications')}
      />

      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={base.body}>
          <Text accessibilityRole="header" style={base.title}>Your application</Text>
          <Text style={base.muted}>
            Tell us who you are, which training you want, and why you want to join.
          </Text>
          <Spacer h={16} />

          {payNow > 0 && !payReady && (
            <>
              <Notice
                tone="warn"
                text="The payment gateway is unavailable right now, so this application cannot be submitted yet."
              />
              <Spacer h={16} />
            </>
          )}

          {!!batch && (
            <>
              <View style={base.classBanner}>
                <Tile name="film" size={40} background={T.tileDeep} />
                <View style={base.flex}>
                  <Text style={base.muted}>Applying to</Text>
                  <Text style={base.itemTitle}>{batch.batch_name}</Text>
                </View>
              </View>
              <Spacer h={20} />
            </>
          )}

          {/* Your details, as the account already holds them — read-only. */}
          <Text accessibilityRole="header" style={base.section}>Your details</Text>
          <Spacer h={8} />
          {/* The email is never an input here — it IS the account — so a visitor
              who is not signed in gets the reason in the form, not a grey button.
              Same sentence onSubmit already uses as its guard. */}
          {!known.email && (
            <>
              <Notice tone="warn" text="Please sign in to apply." />
              <Spacer h={12} />
            </>
          )}
          {knownRows.length > 0 && (
            <View style={base.box}>
              {knownRows.map((row) => (
                <RowItem key={row.label} label={row.label} value={row.value} />
              ))}
              <Text style={styles.note}>
                Taken from your account. Update them in your profile if anything has changed.
              </Text>
            </View>
          )}

          {/* Only what the account could NOT supply. Answered once: the server
              saves it to the profile, so no other module asks again. */}
          {!known.fullName && (
            <>
              <Spacer h={12} />
              <Field label="Full name" value={fullName} onChange={setFullName} placeholder="Your full name" />
            </>
          )}
          {!known.phone && (
            <>
              <Spacer h={12} />
              <Field label="Phone number" value={phone} onChange={setPhone} placeholder="0801 234 5678"
                     keyboardType="phone-pad" />
            </>
          )}

          <Spacer h={20} />
          <Text accessibilityRole="header" style={base.section}>Areas of interest</Text>
          <Spacer h={8} />
          <Text style={base.muted}>
            Tap a training to open it, then tap the training format you want.
          </Text>
          <Text style={[base.muted, styles.note, atLimit && styles.limitReached]}>
            {atLimit
              ? `You have chosen ${maxAreas} of ${maxAreas}. Deselect one to swap it.`
              : `Choose up to ${maxAreas} for this batch — ${selectedCount} of ${maxAreas} selected.`}
          </Text>
          {interestAreas.length === 0 ? (
            <Notice text="No areas are available to choose right now. Please try again later." />
          ) : (
            <View style={base.moduleList}>
              {interestAreas.map((a) => {
                const chosenKey = selections[a.slug];
                const picked = chosenKey !== undefined;
                const hasFormats = hasStructure && (a.pricing_options?.length ?? 0) > 0;
                const isOpen = openSlug === a.slug;
                const chosenOpt = hasFormats
                  ? (a.pricing_options ?? []).find((o) => o.key === chosenKey)
                  : undefined;
                return (
                  <View key={a.slug}>
                    <Pressable
                      onPress={() => (hasFormats ? setOpenSlug(isOpen ? null : a.slug) : toggleArea(a.slug))}
                      disabled={!hasFormats && !picked && atLimit}
                      accessibilityRole="button"
                      accessibilityState={{ expanded: isOpen, selected: picked }}
                      accessibilityLabel={chosenOpt
                        ? `${a.label}, ${chosenOpt.label} selected`
                        : `${a.label}${picked ? ', selected' : ''}`}
                      style={({ pressed }) => [
                        styles.areaRow, picked && styles.areaRowOn, pressed && styles.pressed,
                      ]}
                    >
                      {!hasFormats && (
                        <View style={[base.check, picked && styles.boxOn]}>
                          {picked && <Glyph name="check" size={17} color={T.white} />}
                        </View>
                      )}
                      <View style={base.flex}>
                        <Text style={base.itemTitle}>{a.label}</Text>
                        {chosenOpt ? (
                          // Format only — the programme tuition is flat, so the
                          // per-format price figures are not shown.
                          <Text style={base.muted}>{chosenOpt.label}</Text>
                        ) : (
                          !picked && !!a.description && (
                            <Text style={base.muted} numberOfLines={1}>{a.description}</Text>
                          )
                        )}
                      </View>
                      {hasFormats && (
                        <ChevronDown
                          size={18}
                          color={T.muted}
                          style={{ transform: [{ rotate: isOpen ? '180deg' : '0deg' }] }}
                        />
                      )}
                    </Pressable>
                    {isOpen && hasFormats && (
                      <View style={styles.subs}>
                        {(a.pricing_options ?? []).map((o) => {
                          const on = chosenKey === o.key;
                          const blocked = !on && !picked && atLimit;
                          return (
                            <Pressable
                              key={o.key}
                              onPress={() => pickSub(a.slug, o.key)}
                              disabled={blocked}
                              accessibilityRole="radio"
                              accessibilityState={{ selected: on, disabled: blocked }}
                              accessibilityLabel={`${o.label}${o.note ? `, ${o.note}` : ''}`}
                              style={({ pressed }) => [
                                base.choice, styles.subRow, on && base.choiceOn,
                                blocked && styles.blocked, pressed && styles.pressed,
                              ]}
                            >
                              {/* The design's single-select rows carry the radio
                                  glyph, filled when chosen — not an empty slot. */}
                              <Glyph
                                name={on ? 'radio' : 'radioOff'}
                                size={19}
                                color={T.primary}
                              />
                              <Text style={[base.label, styles.flex]}>
                                {o.label}{o.note ? ` (${o.note})` : ''}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          )}

          {/* What this application costs. Registration is free, so applying
              charges nothing: the card states the programme's payment terms
              instead of a charge. A paid registration (settings flipped back)
              keeps the original pay-now breakdown. */}
          <Spacer h={20} />
          <Text accessibilityRole="header" style={base.section}>What this costs</Text>
          <Spacer h={8} />
          {payNow > 0 ? (
            <View style={base.box}>
              <RowItem label="Pay now" value={`₦${payNow.toLocaleString('en-NG')}`} strong />
              <Text style={[base.muted, styles.note]}>
                {applicationFeeDue > 0
                  ? `Application fee ₦${applicationFeeDue.toLocaleString('en-NG')} (non-refundable) + `
                  : ''}
                {instalmentCount > 1 ? 'first tuition instalment' : 'tuition'}. You start learning as soon as you pay.
              </Text>
              <Spacer h={12} />

              {tuitionTotal > 0 && (
                <>
                  <RowItem
                    label={`Total tuition${instalmentCount > 1 ? ` (${instalmentCount} instalments)` : ''}`}
                    value={`₦${tuitionTotal.toLocaleString('en-NG')}`}
                  />
                  {selectedAreas
                    .filter((a) => areaFee(a) > 0)
                    .map((a) => (
                      <RowItem
                        key={a.slug}
                        label={a.label
                          + (hasStructure && selections[a.slug]
                            ? ` — ${(a.pricing_options ?? []).find((o) => o.key === selections[a.slug])?.label ?? selections[a.slug]}`
                            : '')}
                        value={`₦${areaFee(a).toLocaleString('en-NG')}`}
                      />
                    ))}
                  {!hasStructure && areasTotal === 0 && selectedAreas.length > 0 && (
                    <RowItem
                      label="Cohort tuition"
                      value={`₦${Number(batch?.training_fee_ngn ?? 0).toLocaleString('en-NG')}`}
                    />
                  )}
                  {balanceOutstanding > 0 && (
                    <RowItem
                      label={`Balance after today (${instalmentCount - 1} instalment${instalmentCount === 2 ? '' : 's'})`}
                      value={`₦${balanceOutstanding.toLocaleString('en-NG')}`}
                    />
                  )}
                  <Text style={[base.muted, styles.note]}>
                    {instalmentCount > 1
                      ? 'The first instalment is paid now; the rest fall due on your plan. '
                      : ''}
                    Tuition excludes feeding and project fees
                    (script print-out, make-up, props &amp; set design, location —
                    ₦20,000 per movie project).
                  </Text>
                </>
              )}
            </View>
          ) : (
            <View style={base.box}>
              <RowItem
                label="Programme tuition"
                value={`₦${ACADEMY_PAYMENTS.tuitionNgn.toLocaleString('en-NG')}`}
                strong
              />
              <Text style={[base.muted, styles.note]}>
                {registrationPaid
                  ? 'Nothing is charged today.'
                  : 'Registration is free — nothing is charged to apply.'}
              </Text>
              <Spacer h={10} />
              <Text style={base.muted}>
                Tuition can be paid in instalments — ₦{ACADEMY_PAYMENTS.weeklyNgn.toLocaleString('en-NG')} weekly, at
                the Film Academy venue or by bank transfer to {ACADEMY_PAYMENTS.bankName}, Account:{' '}
                {ACADEMY_PAYMENTS.accountNumber}.
              </Text>
              <Text style={base.muted}>
                Tuition excludes feeding and project fees
                (script print-out, make-up, props &amp; set design, location —
                ₦20,000 per movie project).
              </Text>
            </View>
          )}

          {/* What the tuition buys, and what it does not — server-owned copy so
              the phone and the admin console cannot drift apart on promises. */}
          {((data?.deliverables.length ?? 0) > 0 || (data?.feeExclusions.length ?? 0) > 0) && (
            <>
              <Spacer h={16} />
              <View style={base.notice}>
                <Text style={base.label}>Your tuition includes</Text>
                {(data?.deliverables ?? []).map((d) => (
                  <Text key={d} style={base.noticeText}>• {d}</Text>
                ))}
                <Text style={[base.label, styles.note]}>Fees exclude</Text>
                {(data?.feeExclusions ?? []).map((d) => (
                  <Text key={d} style={base.noticeText}>• {d}</Text>
                ))}
              </View>
            </>
          )}

          <Spacer h={20} />
          <Text accessibilityRole="header" style={base.section}>Your motivation</Text>
          <Spacer h={12} />
          <Field label="Why do you want to join?" value={motivation} onChange={setMotivation}
                 placeholder="A few sentences" multiline />
          <Spacer h={12} />
          <Field label="Relevant experience (optional)" value={experience} onChange={setExperience}
                 placeholder="Any prior work or training" multiline />

          <Spacer h={20} />
          <Text accessibilityRole="header" style={base.section}>How would you like to pay?</Text>
          <Spacer h={10} />
          {(['installment', 'one_off'] as const).map((p) => (
            <ChoiceRow
              key={p}
              label={p === 'installment' ? 'In instalments' : 'One-off'}
              selected={pref === p}
              onPress={() => setPref(p)}
            />
          ))}
        </View>
      </ScrollView>

      {/* Hosts the Paystack checkout WebView on native; renders nothing on web. */}
      <gateway.Sheet />

      {/* Outside the scroll and directly above the dock: a charge that failed at
          the end of this form must not leave the reason below the fold. */}
      {!!error && (
        <View style={styles.errorDock}>
          <Notice tone="warn" text={error} />
        </View>
      )}

      <StickyBar>
        {busy ? (
          <View
            style={base.button}
            accessibilityRole="button"
            accessibilityState={{ disabled: true }}
            accessibilityLabel={submitLabel}
          >
            <ActivityIndicator color={T.white} />
            <Text style={base.buttonText}>{submitLabel}</Text>
          </View>
        ) : (
          <Button title={submitLabel} onPress={onSubmit} disabled={!canSubmit} />
        )}
        {!busy && !!waitingFor && (
          <Text style={base.muted}>Waiting for: {waitingFor}.</Text>
        )}
      </StickyBar>
    </SafeAreaView>
  );
}

function Field(props: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string;
  multiline?: boolean; keyboardType?: 'default' | 'email-address' | 'phone-pad';
  autoCapitalize?: 'none' | 'sentences';
}) {
  return (
    <View style={styles.field}>
      <Text style={base.label}>{props.label}</Text>
      {/* The design composes a field as its `search` box — cloud fill, hairline
          border, radius 12, 12 padding — WRAPPING an `inputFlex` input, so the
          typed value renders at the design's 14px in T.ink instead of the
          platform default. Same composition as `browse.tsx`. */}
      <View style={base.search}>
        <TextInput
          style={[base.inputFlex, props.multiline && styles.inputMulti]}
          value={props.value}
          onChangeText={props.onChange}
          placeholder={props.placeholder}
          placeholderTextColor={T.muted}
          multiline={props.multiline}
          keyboardType={props.keyboardType ?? 'default'}
          autoCapitalize={props.autoCapitalize ?? 'sentences'}
        />
      </View>
    </View>
  );
}

/** Screen-only shapes. Anything the design has a value for lives in `base`. */
const styles = StyleSheet.create({
  scroll:      { paddingBottom: 24 },
  // The failure strip shares the body's 18px gutter but lives outside the scroll.
  errorDock:   { paddingHorizontal: 18, paddingTop: 12 },
  field:       { gap: 8 },
  inputMulti:  { minHeight: 96, textAlignVertical: 'top' },
  note:        { marginTop: 4 },
  areaRow:     { ...base.module },
  areaRowOn:   { backgroundColor: T.moduleActiveBg },
  // The design's own `choice` row carries a 9px bottom margin; inside an open
  // accordion the stack is spaced by `gap` instead so the last row cannot pad
  // the group twice.
  subs:        { paddingHorizontal: 12, paddingBottom: 12, gap: 9 },
  subRow:      { marginBottom: 0 },
  flex:        { flex: 1 },
  pressed:     base.pressed,
  blocked:     base.disabledVeil,
  boxOn:       { backgroundColor: T.primary, borderColor: T.primary },
  limitReached: { color: T.warnText },
});
