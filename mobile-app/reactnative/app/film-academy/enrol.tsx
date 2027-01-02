// Direct-enrolment CHECKOUT for one Signature Studio cohort (spec §6): confirm what is
// being bought, accept the terms AS SERVED, pick a payment plan, pay once on the shared
// Paystack rails.
//
// DESIGN: this screen carries the prototype's `checkout` (App.js:59) and `payment` (62)
// pages as one flow, because this app charges once, on the plan picked here. So: the
// review box with its class banner and summary rows (checkout), then the details box,
// the agreement row and the single-select rows (payment), each block separated by the
// design's own spacers, with the money named in the sticky label.
//
// DATA: exactly one catalogue read — `getOverview()` under the hub's cache key, so the
// offer, its batch and its terms version all come from the payload the learner arrived on.
// The offer is derived per render, which is what lets a `terms_stale` refusal show the NEW
// version as soon as the refetch lands: the old text cannot stay on screen behind a
// re-tick, because there is no cached copy of it here.
//
// MONEY: `fullPayPriceNgn` is the server's NAIRA figure and is only ever formatted for
// grouping (`formatNgn`). The instalment line divides it for DISPLAY — that is the price
// breakdown, not a charge. What Paystack charges is `acc.amountKobo`, passed VERBATIM: the
// enrol route already converted to kobo, so scaling it here would charge ten times over.
//
// REPEATS: `paying` is the double-tap lock (spec §8) and `idemKey` one key per checkout
// attempt. A retried tap replays the key, and the server replays its own order instead of
// opening a second transaction; switching the plan is a different amount owed and therefore
// a new attempt, which is the only thing that clears the key.

import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { goBack } from '@/lib/navigation';
import { promptSignIn } from '@/lib/authRedirect';
import { useAuthStore } from '@/store/authStore';
import { getOverview, startDirectEnrolment, verifyDirectEnrolment } from '@/features/filmAcademy/api';
import { newIdempotencyKey, enrolCopyFor, formatNgn, type ApiFail } from '@/features/filmAcademy/direct';
import { T, base } from '@/features/filmAcademy/studio';
import {
  Button, CheckRow, ChoiceRow, Chip, EmptyState, ListRow, Notice, RowItem, Spacer, StickyBar,
  StudioHeader, Tile,
} from '@/features/filmAcademy/components';
import { usePaystackGateway, PAYSTACK_PUBLIC_KEY, PAYSTACK_ALL_CHANNELS } from '@/features/payments';
import { getErrorMessage } from '@/utils/errorMapper';
import { FILM_ACADEMY_KEY } from './index';

/** The two plans a learner can buy on. Mirrors `startDirectEnrolment`'s `paymentMode`. */
type PayMode = 'full' | 'instalments';

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function FilmAcademyEnrolScreen() {
  const { offerId } = useLocalSearchParams<{ offerId?: string }>();
  const gateway = usePaystackGateway();
  // Without a publishable key the gateway cannot open at all, so say that rather than
  // letting the learner tap Pay into a dead sheet (the rule apply.tsx already follows).
  const payReady = Boolean(PAYSTACK_PUBLIC_KEY);

  // `initialized` is read alongside `user` because the store hydrates from storage after
  // mount: a signed-in learner who cold-deep-links here has `user === null` for a moment,
  // and treating that as "guest" would send them to login and — since login bounces a
  // session-holder to the home grid — cost them the checkout they were on.
  const initialized = useAuthStore((s) => s.initialized);
  const account = useAuthStore((s) => s.user);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: FILM_ACADEMY_KEY,
    queryFn: getOverview,
  });

  const [termsChecked, setTermsChecked] = useState(false);
  const [mode, setMode] = useState<PayMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const paying = useRef(false);                  // double-tap lock (spec §8)
  const idemKey = useRef<string | null>(null);   // one key per checkout attempt, reset only on mode change
  const gatewayRef = useRef<string | null>(null); // the enrolment the open sheet belongs to

  const offer = (data?.directOffers ?? []).find((o) => o.offerId === offerId);
  const batch = data?.batches.find((b) => b.id === offer?.batchId);
  const degraded = data?.directOffersDegraded === true;

  const fullNgn = offer?.fullPayPriceNgn ?? 0;
  const instal = offer?.instalments ?? null;
  // DISPLAY division only, and guarded: `count` comes from the server, and a 0/absent
  // count must not produce `Infinity` next to a ₦ sign.
  const perNgn = instal && instal.count > 0 ? fullNgn / instal.count : fullNgn;

  const returnTo = offerId
    ? `/film-academy/enrol?offerId=${encodeURIComponent(offerId)}`
    : '/film-academy/enrol';
  // The design's checkout backs onto the cohort page it came from. Only once the
  // offer resolves can that href be named; otherwise the academy hub is the parent.
  const backTo = offer
    ? `/film-academy/offer/${encodeURIComponent(offer.batchId)}/${encodeURIComponent(offer.areaSlug)}`
    : '/film-academy';

  useEffect(() => {
    if (!initialized) return;
    if (!useAuthStore.getState().user) promptSignIn(returnTo);
  }, [initialized, returnTo]);

  /** Re-reads the catalogue. A `terms_stale` refusal needs the new `termsVersion` here. */
  function load() {
    refetch();
  }

  // The kit's rows expose no `disabled` prop and the sheet is modal over this screen, so a
  // late tap must not rewrite the attempt mid-flight — hence the `busy` bail-outs.
  function toggleTerms() {
    if (busy) return;
    setNotice(null);
    setTermsChecked((v) => !v);
  }

  function chooseMode(next: PayMode) {
    if (busy || next === mode) return;
    setMode(next);
    // A plan switch changes the amount owed, so it is a NEW checkout attempt and gets a
    // fresh key. A re-tapped Pay on the same plan is not: it replays the server's order.
    idemKey.current = null;
    setNotice(null);
  }

  async function pay() {
    if (!account || !offer || !mode) return;
    if (paying.current) return;
    // Nothing is locked yet on these two paths, so they only state the reason.
    if (!payReady) {
      setNotice('The payment gateway is unavailable right now. Please try again later.');
      return;
    }
    // Paystack needs an email to open a transaction and the server would refuse the enrol
    // without one — better to say so here than to hand the learner a gateway error.
    if (!account.email) {
      setNotice('Your account has no email address, which Paystack needs to take a payment. Add one in your profile, or contact support.');
      return;
    }

    paying.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const key = idemKey.current ||= newIdempotencyKey(); // ONE key per checkout attempt; retry reuses it and the server replays
      const acc = await startDirectEnrolment({
        batchId: offer.batchId,
        areaSlug: offer.areaSlug,
        paymentMode: mode,
        fullName: account.fullName ?? '',
        email: account.email ?? '',
        phone: account.phone ?? '',
        termsVersion: offer.termsVersion ?? '',
        idempotencyKey: key,
      });

      // Malformed-201 gate. `startDirectEnrolment` stringifies whatever the route sent, so
      // a server-side drift can hand back a NaN `amountKobo` or the literal 'undefined'
      // reference. Opening Paystack with either would charge an amount nobody computed
      // under a reference support cannot look up, so the checkout stops here — and it stops
      // BEFORE the sheet, so no money can move.
      const usableRef = typeof acc.reference === 'string'
        && acc.reference.length > 0
        && acc.reference !== 'undefined';
      // MN-10 / I-1 (mobile half, final-review round): `Number.isFinite` admitted 0
      // and negatives, so a drifted 201 could open Paystack on a non-positive
      // charge. Only a positive INTEGER kobo amount may reach the gateway.
      if (!(Number.isInteger(acc.amountKobo) && acc.amountKobo > 0 && usableRef)) {
        paying.current = false;
        setBusy(false);
        setNotice(
          'Your enrolment was created, but the checkout did not come back with a usable amount and reference, so no payment has been started.'
          + (usableRef
            ? ` Your reference is ${acc.reference} — quote it to support instead of paying again.`
            : ' Please contact support before trying to pay again.'),
        );
        return;
      }

      gatewayRef.current = acc.enrolmentId;
      gateway.open({
        email: account.email ?? '',
        amountKobo: acc.amountKobo,   // VERBATIM — already kobo
        domain: 'academy_direct_enrol',
        reference: acc.reference,
        channels: PAYSTACK_ALL_CHANNELS,
        metadataFields: [
          { display_name: 'Plan', variable_name: 'plan_id', value: acc.planId },
          { display_name: 'Instalment', variable_name: 'installment_number', value: '1' },
          { display_name: 'Purpose', variable_name: 'purpose', value: 'Film Academy direct enrolment' },
        ],
        onSuccess: () => finish(acc.enrolmentId, acc.reference),
        onCancel: () => {
          paying.current = false;
          setBusy(false);
          setNotice('Payment closed — nothing was charged. You can try again.');
        },
        // `PaystackChargeArgs.onError` carries a message STRING (both hook implementations
        // normalise the SDK's object), so the brief's `e.message` has nothing to read.
        onError: (m) => {
          paying.current = false;
          setBusy(false);
          setNotice(`We could not complete the charge: ${m}. If money left your account, your reference is ${acc.reference} — quote it to support instead of paying again.`);
        },
      });
    } catch (e) {
      paying.current = false;
      setBusy(false);
      const fail = e as ApiFail;
      // Task 7 maps the code via enrolCopyFor: the refusal copy stays server-owned on the
      // result screen rather than being re-decided here.
      if (fail.code === 'already_enrolled') {
        // No reference to thread: this POST never returned one (IM-3 only quotes
        // the paid transitions in `finish`).
        router.replace({ pathname: '/film-academy/result', params: { enrolmentId: '', state: 'already_enrolled' } });
        return;
      }
      if (fail.code === 'mode_conflict') {
        // The other open order IS the reason, and the form stays usable: the
        // learner either finishes that payment or asks admissions to close it.
        // Deliberately no `Your payment may not have started — try again` tail —
        // retrying repeats the same refusal through the same idempotency key.
        setNotice(enrolCopyFor('mode_conflict').body);
        return;
      }
      if (fail.code === 'terms_stale') {
        // Their acceptance no longer binds anything, so it is withdrawn — and the
        // catalogue is re-read so the version they now agree to is the current one.
        setTermsChecked(false);
        setNotice(enrolCopyFor('terms_stale').body);
        void load();
        return;
      }
      if (fail.code === 'window_closed' || fail.code === 'no_offer') {
        router.replace({ pathname: '/film-academy/result', params: { enrolmentId: '', state: fail.code } });
        return;
      }
      setNotice(`${getErrorMessage(e)} Your payment may not have started — try again or contact support.`);
    }
  }

  async function finish(enrolmentId: string, reference: string) {
    // Only the checkout this screen still owns may navigate. A sheet can report back after
    // the learner cancelled and switched plan, and that stale id would send the result
    // screen an enrolment they did not just pay for.
    if (gatewayRef.current !== enrolmentId) return;
    try {
      const st = await verifyDirectEnrolment(enrolmentId);
      // IM-3: the reference rides along — the paid order's only human handle, and
      // `review`/capped `pending` panels quote it (result.tsx).
      router.replace({ pathname: '/film-academy/result', params: { enrolmentId, state: st, reference } });
    } catch {
      // Sheet said paid; server truth is unproven -> honest pending, result screen keeps
      // polling. Claiming a place from the client's word alone is the failure this whole
      // screen exists to avoid.
      router.replace({ pathname: '/film-academy/result', params: { enrolmentId, state: 'pending', reference } });
    } finally {
      // MN-7: this attempt is over whatever the navigation did — release both locks
      // in a `finally` so a `router.replace` that never lands cannot strand the
      // screen busy (and the double-tap guard locked) forever.
      paying.current = false;
      setBusy(false);
    }
  }

  const shell = (children: React.ReactNode) => (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title="Enrolment"
        onBack={() => goBack(backTo)}
        onBell={() => router.push('/notifications')}
      />
      {children}
    </SafeAreaView>
  );

  // A guest is already being sent to sign in by the effect above; the screen says so rather
  // than rendering a CTA that could only be refused.
  if (initialized && !account) {
    return shell(
      <View style={base.body}>
        <EmptyState
          title="Sign in to enrol"
          body="Enrolment is tied to your account, so you need to be signed in to pay for a place. Taking you to sign in now."
          action={<Button title="Back to academy" variant="ghost" onPress={() => goBack('/film-academy')} />}
        />
      </View>,
    );
  }

  if (error && !data) {
    return shell(
      <View style={base.body}>
        <View style={base.empty}>
          <Text style={styles.stateText}>Could not load this checkout.</Text>
          <Pressable accessibilityRole="button" onPress={() => refetch()} hitSlop={styles.linkSlop}>
            <Text style={base.link}>Try again</Text>
          </Pressable>
        </View>
      </View>,
    );
  }

  if (!data || isLoading) {
    return shell(
      <View style={base.body}>
        <View style={base.empty}>
          <ActivityIndicator color={T.primary} />
          <Text style={styles.stateText}>Preparing your checkout…</Text>
        </View>
      </View>,
    );
  }

  // The offerId no longer resolves: the cohort closed, was retired, or the link is stale.
  // A paused catalogue read is its own case — the offer may still exist, and saying so is
  // what stops "unavailable" from reading as a decision about this learner.
  if (!offer) {
    return shell(
      <View style={base.body}>
        <EmptyState
          title={degraded ? 'Enrolment paused' : 'Offer unavailable'}
          body={degraded
            ? 'Live offer data is temporarily unavailable, so this checkout cannot be priced. Please try again shortly.'
            : 'This cohort is not open for direct enrolment right now.'}
          action={<Button title="Back to academy" variant="ghost" onPress={() => goBack('/film-academy')} />}
        />
      </View>,
    );
  }

  // The amount named on the CTA is the amount the chosen plan charges today. Before a plan
  // is picked there is no such figure, and inventing one (the full price) would quote money
  // for a plan the learner has not selected.
  const amountDue = mode === null
    ? 'Pick a plan below'
    : mode === 'instalments' && instal
      ? `₦${formatNgn(perNgn)} × ${instal.count} · ${instal.frequency}`
      : `₦${formatNgn(fullNgn)}`;
  const ctaTitle = mode === null ? 'Choose a payment plan' : `Pay · ₦${formatNgn(mode === 'instalments' ? perNgn : fullNgn)}`;
  // Duration · mode under the cohort name, the way the design's class banner states it.
  const bannerMeta = [
    batch?.duration_weeks ? `${batch.duration_weeks} weeks` : '',
    batch?.training_schedule ?? '',
  ].filter(Boolean).join(' · ');

  return shell(
    <>
      <ScrollView style={base.flex} contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={base.body}>
          <Text accessibilityRole="header" style={base.title}>Review your enrolment</Text>
          <Text style={base.muted}>Confirm your cohort and tuition.</Text>
          <Spacer h={16} />

          {/* The design's checkout box: the cohort banner, then the read-only summary
              rows, the last of which carries the 21px violet total. */}
          <View style={base.box}>
            <View style={base.classBanner}>
              <Tile name="film" size={40} background={T.tileDeep} />
              <View style={base.flex}>
                <Text style={base.itemTitle}>{batch?.batch_name || 'This cohort'}</Text>
                {!!bannerMeta && <Text style={base.muted}>{bannerMeta}</Text>}
              </View>
            </View>
            <RowItem label="Starts" value={formatDate(batch?.start_date) || 'Date to be announced'} />
            {/* Only shown when the plan can differ from it — otherwise it repeats the total. */}
            {instal && <RowItem label="Total tuition" value={`₦${formatNgn(fullNgn)}`} />}
            <RowItem label="Amount due" value={amountDue} strong />
          </View>

          <Spacer h={16} />
          <Text accessibilityRole="header" style={base.section}>Your details</Text>
          <Spacer h={8} />
          <View style={base.box}>
            <ListRow
              icon="profile"
              title={account?.fullName || 'Spotlight account'}
              detail={account?.email || 'Enrolment is tied to your account.'}
            />
          </View>

          <Spacer h={16} />
          <Text accessibilityRole="header" style={base.section}>Terms</Text>
          <Spacer h={8} />
          <CheckRow
            checked={termsChecked}
            onPress={toggleTerms}
            label="I have read and accept the enrolment terms and the refund policy."
          />
          {/* The version they are accepting, as served. A stale one fails `terms_stale`
              rather than binding them to text that has since changed. */}
          <View style={base.chips}>
            <Chip label={offer.termsVersion ?? 'current'} />
          </View>

          <Spacer h={16} />
          <Text accessibilityRole="header" style={base.section}>Payment plan</Text>
          <Spacer h={10} />
          <ChoiceRow
            icon="tuition"
            label="Full payment"
            sub={`One charge of ₦${formatNgn(fullNgn)}`}
            selected={mode === 'full'}
            onPress={() => chooseMode('full')}
          />
          {instal && (
            <ChoiceRow
              icon="tuition"
              label="Instalments"
              sub={`₦${formatNgn(perNgn)} × ${instal.count} · ${instal.frequency}`}
              selected={mode === 'instalments'}
              onPress={() => chooseMode('instalments')}
            />
          )}

          {!payReady && (
            <>
              <Spacer h={8} />
              <Notice tone="warn" text="The payment gateway is unavailable right now, so this enrolment cannot be paid for yet." />
            </>
          )}
          {/* The kit ships info / success / warn only — a refusal is `warn`, never a red
              tone invented here. Every notice says what happened and what to do next. */}
          {!!notice && (
            <>
              <Spacer h={8} />
              <Notice tone="warn" text={notice} />
            </>
          )}

          <Spacer h={16} />
          <Notice text="Seats are checked again when you pay, and nothing is charged until you complete the Paystack checkout. Your place is confirmed once the payment settles." />
        </View>
      </ScrollView>

      <StickyBar>
        <Button
          title={ctaTitle}
          onPress={() => { void pay(); }}
          disabled={!termsChecked || !mode || busy}
          testID="film-academy-enrol-pay"
        />
      </StickyBar>

      {/* Hosts the Paystack checkout WebView on native; renders nothing on web. */}
      <gateway.Sheet />
    </>,
  );
}

/** Screen-only shapes. Anything the design has a value for lives in `base`. */
const styles = StyleSheet.create({
  scroll:      { paddingBottom: 24 },
  stateText:   { ...base.muted, textAlign: 'center' },
  // 44px rule: base.link is a 13px line (~18px tall), so the slop carries the target.
  linkSlop:    { top: 14, bottom: 14, left: 8, right: 8 },
});
