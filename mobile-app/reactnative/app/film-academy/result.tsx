// Enrolment RESULT for a Signature Studio direct purchase (spec §6, brief Task 7).
//
// TRUTH: nothing on this screen claims an outcome the server has not given. The
// checkout arrives here by `router.replace` with `enrolmentId` + one of seven state
// words, plus the Paystack `reference` on the post-payment transitions only (IM-3 —
// quoted in the pending-capped, declined and review bodies; never invented); verdict
// states render verbatim, code-driven arrivals (`already_enrolled`,
// `window_closed`, `no_offer`) keep the server-owned `enrolCopyFor` wording, and
// `pending` is the only state allowed to wait — backed by a real re-verify loop
// against `verifyDirectEnrolment`, never by optimism.
//
// POLLING (the honest part): only a non-empty `enrolmentId` in `pending` polls
// (`isPollable` in resultState.ts). One check per 15s tick, one extra immediate check
// whenever the app returns to the foreground, both stopping the moment a verdict
// flips the state (effect cleanup clears everything; unmount included). After
// 40 ticks (~10 min) the panel SETTLES into the pending display with a "Back to
// academy" exit: still confirming, the webhook may finish it — a capped timer must
// not pretend a dead order is being chased forever.
//
// FAILURES: the verify route's 409 ("this order cannot settle", surfaced as a thrown
// ApiFail) flips into `review` — staff are needed, polling stops. Any other error
// (status 0 network, 5xx) is transient: stay pending and let the next tick retry,
// because one dropped poll says nothing about the money.
//
// EXIT: approved's ghost "Done" uses `router.dismissTo('/film-academy')`, the repo's
// payment-outcome idiom — it dismisses the flow when this screen sits on a stack and
// degrades to a replace to the academy hub when the href isn't on the stack (cold deep
// link included). Every other panel leaves through "Back to academy" via `goBack`, the
// shared cold-entry-safe back (a bare `router.back()` on a replace-arrived web deep link
// does nothing). The primary exit sits in the sticky dock, as the design's result page
// draws it; the panel keeps only what is not an exit — the live spinner, and approved's
// secondary "Done".
//
// DESIGN: the prototype's `result` (App.js:65) — the centred block (85px ring, 27/800
// title, muted body), then a `box` of receipt rows echoing what the server actually
// returned, then the closing notice. Nothing here echoes the prototype's own closing
// line: its "Simulated outcome — not a real transaction" would be a lie in this app,
// where the charge is real, so the box states the identifiers instead.

import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, ActivityIndicator, AppState } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { verifyDirectEnrolment } from '@/features/filmAcademy/api';
import { enrolCopyFor } from '@/features/filmAcademy/direct';
import { T, base, GAP } from '@/features/filmAcademy/studio';
import {
  parseResultParams, isPollable, isStaffReviewFailure,
  RESULT_POLL_INTERVAL_MS, RESULT_MAX_VERIFY_TICKS,
  type ResultUiState,
} from '@/features/filmAcademy/resultState';
import { Button, ListRow, Notice, ResultState, Spacer, StickyBar, StudioHeader } from '@/features/filmAcademy/components';
import { Glyph } from '@/features/filmAcademy/icons';

// Glyph pairings follow the prototype's result page (App.js:65): the 85px ring takes a
// 43px glyph, green over the success tint when the enrolment landed, violet otherwise.
// Pending and failed share the lavender ring and the violet glyph — the design separates
// them by silhouette (clock vs alert) and by the headline, not by a red that appears
// nowhere on this screen.
const ICON_SUCCESS = <Glyph name="done" size={43} color={T.green} />;
const ICON_PENDING = <Glyph name="clock" size={43} color={T.primary} />;
const ICON_FAIL = <Glyph name="failed" size={43} color={T.primary} />;

export default function FilmAcademyResultScreen() {
  const params = useLocalSearchParams<{ enrolmentId?: string; state?: string; reference?: string }>();
  const { enrolmentId, state: initial, reference } = parseResultParams(params);
  // IM-3 / RR-4: the web panel words the reference per state (DirectEnrolPanel.tsx:517
  // capped pending, :530 declined, :545 review); mobile mirrors those three tails, each
  // owing its own punctuation — pending/review open with the stop the base sentence
  // doesn't carry, declined continues with an em dash — so an absent reference degrades
  // to a bare '.' and a present one never welds two sentences together.
  // tests/unit/filmAcademy/result-reference-punctuation.spec.ts pins that seam.
  const tailPending = reference ? `. Reference ${reference} — quote it to admissions if it does not finish.` : '.';
  const tailDeclined = reference ? ` — reference ${reference}.` : '.';
  const tailReview = reference ? `. Quote reference ${reference} if you need to reach them sooner.` : '.';

  const [state, setState] = useState<ResultUiState>(initial);
  const [capped, setCapped] = useState(false);

  useEffect(() => {
    // Ruling 1 + 2: pending with a real id is the ONLY thing that polls, and a capped
    // panel never restarts the loop — this effect re-runs on [state, capped] changes,
    // and its cleanup is what stops polling on every terminal flip and on unmount.
    if (capped || !isPollable(state, enrolmentId)) return;

    let ticks = 0;
    let inFlight = false;

    async function reverify() {
      if (inFlight) return; // an AppState wake during a slow tick must not double-fire
      inFlight = true;
      try {
        const verdict = await verifyDirectEnrolment(enrolmentId);
        if (verdict !== 'pending') setState(verdict); // approved | declined | review — terminal, timer stops
      } catch (e) {
        // The server-refused order (409) IS the review state; anything else (status 0,
        // 5xx) is transport noise and waits for the next tick until the cap settles us.
        // `verifyDirectEnrolment` already throws a normalised ApiFail, so read its
        // top-level status directly — re-wrapping would flatten 409 to 0 (see helper).
        if (isStaffReviewFailure(e)) setState('review'); // total: a non-object throw yields false, never a TypeError in the catch
      } finally {
        inFlight = false;
      }
    }

    const interval = setInterval(() => {
      ticks += 1;
      if (ticks >= RESULT_MAX_VERIFY_TICKS) {
        setCapped(true); // the effect re-runs and tears this down; panel settles, honest pending
        return;
      }
      void reverify();
    }, RESULT_POLL_INTERVAL_MS);

    const sub = AppState.addEventListener('change', (status) => {
      if (status === 'active') void reverify(); // one immediate re-check, never a second interval
    });

    return () => {
      clearInterval(interval);
      sub.remove();
    };
  }, [state, capped, enrolmentId]);

  const back = <Button title="Back to academy" variant="ghost" onPress={() => goBack('/film-academy')} testID="film-academy-result-back" />;

  function done() {
    // Ghost "Done" leaves the flow to the academy hub. dismissTo is the repo's
    // payment-outcome idiom (~30 screens): it pops back to `/film-academy` when the
    // hub is on the stack and degrades to a replace when it isn't — which is exactly
    // the cold-deep-link case the old canDismiss branch hand-rolled.
    router.dismissTo('/film-academy');
  }

  let panel: React.ReactNode;
  // The design docks the one action a state has in the sticky bar; a panel with no
  // honest action yet (an un-capped pending) simply gets no bar rather than a fake exit.
  let cta: React.ReactNode = null;
  if (state === 'approved') {
    cta = <Button title="Go to classroom" onPress={() => router.replace('/film-academy/learn')} testID="film-academy-result-classroom" />;
    panel = (
      <ResultState icon={ICON_SUCCESS} tone="success" title="You're in" body="Classroom unlocked.">
        <Button title="Done" variant="ghost" onPress={done} testID="film-academy-result-done" />
      </ResultState>
    );
  } else if (state === 'pending') {
    if (capped) cta = back;
    panel = (
      <ResultState
        icon={ICON_PENDING}
        tone="pending"
        title="Confirming your payment"
        body="This usually takes a moment — we verify every payment with Paystack before unlocking."
      >
        {capped ? (
          <Notice tone="info" text={`Still confirming — the payment may settle on its own. You can go back and check again later${tailPending}`} />
        ) : (
          <View style={styles.checking}>
            <ActivityIndicator color={T.primary} />
            <Text style={styles.checkingText}>We're still checking with Paystack…</Text>
          </View>
        )}
      </ResultState>
    );
  } else if (state === 'declined') {
    cta = back;
    panel = (
      <ResultState
        icon={ICON_FAIL}
        tone="fail"
        title="Payment not completed"
        body={`Paystack did not confirm this charge, so your seat was released. You can try again from the academy${tailDeclined}`}
      />
    );
  } else if (state === 'review') {
    cta = back;
    panel = (
      <ResultState icon={ICON_FAIL} tone="fail" title="Needs staff review" body={`Academy staff have been flagged — we'll email you${tailReview}`} />
    );
  } else if (state === 'already_enrolled' || state === 'window_closed' || state === 'no_offer') {
    // Refusal copy stays server-owned: these three arrived from an enrol-route code with
    // no enrolment to verify, so they are display-only (never poll an empty id).
    cta = back;
    const copy = enrolCopyFor(state);
    panel = (
      <ResultState icon={state === 'already_enrolled' ? ICON_PENDING : ICON_FAIL}
        tone={state === 'already_enrolled' ? 'pending' : 'fail'}
        title={copy.headline} body={copy.body} />
    );
  } else {
    // Cold entry or a state word we cannot decode without an id: the feature's own
    // unknown-code fallback, not an invented sentence.
    cta = back;
    const copy = enrolCopyFor('unknown');
    panel = (
      <ResultState icon={ICON_FAIL} tone="fail" title={copy.headline} body={copy.body} />
    );
  }

  // What the order actually is, in the design's receipt box. Both values come from the
  // checkout's own navigation params; an absent one renders no row rather than a blank.
  const echo = (
    <View style={base.box}>
      {!!enrolmentId && <ListRow icon="film" title="Enrolment" detail={enrolmentId} />}
      {!!reference && <ListRow icon="receipts" title="Payment reference" detail={reference} />}
    </View>
  );

  return (
    <SafeAreaView style={base.root} edges={['top']}>
      <StudioHeader
        title="Enrolment status"
        onBack={() => goBack('/film-academy')}
        backTestID="film-academy-result-header-back"
        onBell={() => router.push('/notifications')}
      />
      <ScrollView style={base.flex} contentContainerStyle={styles.scroll}>
        <View style={base.body}>
          {/* ResultState carries the design's own 24px vertical block, so the receipt box
              follows it with no extra spacer — exactly how App.js:65 stacks them. */}
          {panel}
          {(enrolmentId || reference) && echo}
          <Spacer h={16} />
          <Notice text="Access follows the academy's own record of this payment — this page checks that record again while a payment is still confirming." />
        </View>
      </ScrollView>
      {cta && <StickyBar>{cta}</StickyBar>}
    </SafeAreaView>
  );
}

/** Screen-only shapes. Anything the design has a value for lives in `base`. */
const styles = StyleSheet.create({
  scroll:       { paddingBottom: 24 },
  checking:     { alignItems: 'center', gap: GAP.sm },
  checkingText: { ...base.muted, textAlign: 'center' },
});
