'use client';

// Inline direct-enrolment checkout for one offer card (spec §6, brief Task 10).
//
// MONEY: what Paystack charges is `accepted.amountKobo`, passed VERBATIM from the
// 201 — the enrol route already converted the server's naira quote to kobo, so
// scaling it here would charge ten times over. Naira figures on screen are
// display-only (`formatNaira`; the instalment split divides for the label, never
// for a charge). A malformed 201 (NaN amount, empty/'undefined' reference) stops
// the flow BEFORE the popup — no gateway window opens on an order nobody priced.
//
// REPEATS: `paying` is the double-tap lock and `keyRef` one idempotency key per
// checkout attempt. A retried Pay replays the key and the server replays its own
// order instead of minting a second transaction; switching the plan changes the
// amount owed, so that is the ONLY thing that clears the key.
//
// TRUTH: the Paystack callback is not proof. `onSuccess` runs
// POST /api/academy/enrol/verify and the panel renders the RAW 200 `status`
// through the same four-way split the mobile rails use (mapVerifyStatus): only
// approved|noop confirm; pending|unpaid poll (15s tick + visibilitychange wake,
// 40-tick cap, cleanup on unmount); failed|expired declined; every other verdict
// — and any 409 — goes to staff review. Refusal copy comes from the server's own
// { error, code } envelope through the mirrored `enrolCopyFor` table.

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { authHeaders } from '@/src/lib/auth/client';
import { loadPaystackClient } from '@/src/lib/payments';
import { academyCheckoutConfig } from '@/src/lib/payments/academy-checkout';
import { PAYSTACK_ALL_CHANNELS } from '@/src/lib/payments/channels';
import type { PublicDirectOffer } from '@/src/server/services/academy/directEnrol';
import { formatNaira } from './format';
import styles from './academy.module.css';

type PayMode = 'full' | 'instalments';
type Phase = 'form' | 'submitting' | 'gateway' | 'pending' | 'approved' | 'declined' | 'review' | 'refused';
type Verdict = 'approved' | 'pending' | 'declined' | 'review';

/** Re-verify cadence, mirroring the mobile rails (resultState.ts): 15s per tick. */
const POLL_INTERVAL_MS = 15_000;
/** ~10 min of patience; past it the panel settles into honest pending, quoting the reference. */
const MAX_VERIFY_TICKS = 40;

/**
 * Server enrol codes -> honest copy. Mirrors `enrolCopyFor` in the mobile
 * rails (src/features/filmAcademy/direct.ts) — duplicated here on purpose:
 * no cross-package imports, and the table is the §8 refusal contract.
 */
export const enrolCopy: Record<string, { headline: string; body: string }> = {
  invalid: {
    headline: 'Check your details',
    body: 'Some required details are missing or invalid — fix them and try again.',
  },
  no_offer: {
    headline: 'This offer is no longer listed',
    body: 'The cohort closed or was retired while you were checking out.',
  },
  window_closed: {
    headline: 'Enrolment is not open',
    body: "This cohort's enrolment window is not open right now.",
  },
  already_enrolled: {
    headline: 'You are already enrolled',
    body: 'You have an active enrolment for this cohort — go to your classroom instead of paying again.',
  },
  terms_stale: {
    headline: 'The terms have changed',
    body: 'Please review the terms again and continue.',
  },
};
export const enrolCopyFallback = {
  headline: 'Something went wrong',
  body: 'The server refused the enrolment. Quote the reference to support if money left your account.',
};

/**
 * Same total mapping as the mobile rails' `mapVerifyStatus`: only a transient
 * wait stays `pending`; a terminal state is never folded into it, or a dead
 * order would poll forever. Unknown verdicts (sold_out | not_found | flagged |
 * captured_no_seat) need staff, not a false terminal.
 */
export function mapVerifyStatus(status: string): Verdict {
  if (status === 'approved' || status === 'noop') return 'approved';
  if (status === 'pending' || status === 'unpaid') return 'pending';
  if (status === 'failed' || status === 'expired') return 'declined';
  return 'review';
}

/** A key body that is filler, not an account id: `xxx` as shipped, or any body
 *  built only from `x`, `*`, `#`, `.` and `-`. Matched case-insensitively, so
 *  `pk_test_XXX` halts too. */
const FILLER_KEY_BODY = /^[-_.#*x]+$/i;

/**
 * Is this a publishable key, or a config value that merely has one's shape?
 * Requires a lower-case `pk_test_`/`pk_live_` prefix longer than the prefix
 * itself, no `placeholder` substring (the token ApplyForm checks for,
 * ApplyForm.tsx:374-379), and a body that is not filler. Each of these halts:
 * `pk_test_xxx` (the literal `.env.example:25` ships) and `pk_live_xxx`, whose
 * `xxx` is a non-empty body and so passes a prefix-with-body rule alone;
 * `replace-with-paystack-test-key` and `CHANGE_ME` (no prefix); `''` and
 * `'   '` (blank after trim); the bare prefix `pk_test_`. Only a real body like
 * `pk_test_academye2efake123` opens the popup — which matters, because a popup
 * opened on a placeholder charges an account nobody can look up afterwards,
 * after we have already created the unpaid enrolment.
 *
 * Deliberately STRICTER than the mobile rails' `paystackKeyClass`
 * (src/features/payments/paystackGateway.ts:26-36), which mirrors only the
 * prefix-with-a-body rule and therefore still calls `pk_test_xxx` a test key.
 * By ruling: this gate spends a server-served display key on a third-party
 * popup, so it fails closed here; the rails-side hole is parked for the final
 * branch audit rather than patched from this file. Never returns or logs the
 * key itself.
 */
export function isUsablePublishableKey(key: string): boolean {
  const value = key.trim();
  if (!value || value.toLowerCase().includes('placeholder')) return false;
  if (value.length <= 'pk_live_'.length) return false;
  if (!value.startsWith('pk_live_') && !value.startsWith('pk_test_')) return false;
  // Both accepted prefixes are exactly 8 characters, so the tail is the body.
  return !FILLER_KEY_BODY.test(value.slice('pk_live_'.length));
}

/**
 * One idempotency key per checkout attempt. `crypto.randomUUID` exists only in
 * secure contexts, so the global is probed (the mobile rails follow the same
 * rule for Hermes) and a non-secure origin builds the uuid locally instead of
 * throwing on bare `crypto.randomUUID()`.
 */
function newIdempotencyKey(): string {
  const c = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function DirectEnrolPanel({ offer }: { offer: PublicDirectOffer }) {
  const router = useRouter();

  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('form');
  const [mode, setMode] = useState<PayMode | null>(null);
  const [termsChecked, setTermsChecked] = useState(false);
  const [details, setDetails] = useState({ fullName: '', email: '', phone: '' });
  const [notice, setNotice] = useState('');
  const [refusal, setRefusal] = useState<{ headline: string; body: string; enrolled: boolean } | null>(null);
  const [accepted, setAccepted] = useState<{ enrolmentId: string; reference: string } | null>(null);
  const [capped, setCapped] = useState(false);

  const paying = useRef(false); // double-tap lock
  const keyRef = useRef<string | null>(null); // one key per checkout attempt; reset only on mode change
  const prefilled = useRef(false);
  // Refs, not state, because the Paystack callbacks close over the checkout
  // synchronously — `accepted` state below only drives what is rendered.
  const acceptedRef = useRef<{ enrolmentId: string; reference: string } | null>(null);

  // The login path ApplyForm routes guests through (ApplyForm.tsx:147-150).
  const signIn = useCallback(() => {
    const target = `${window.location.pathname}${window.location.search}`;
    router.push(`/login?next=${encodeURIComponent(target)}`);
  }, [router]);

  // Details prefill from the account, the same read ApplyForm does on mount
  // (ApplyForm.tsx:164): `applicant` is what /api/academy/apply already serves.
  const openPanel = useCallback(() => {
    setOpen(true);
    if (prefilled.current) return;
    prefilled.current = true;
    void (async () => {
      try {
        const res = await fetch('/api/academy/apply', { headers: await authHeaders() });
        if (!res.ok) return;
        const json = await res.json().catch(() => ({}));
        const known = json?.applicant as { full_name?: string; email?: string; phone?: string } | undefined;
        if (!known) return;
        // Never clobber anything already typed — this resolves after the panel opened.
        setDetails((p) => ({
          fullName: p.fullName || String(known.full_name ?? ''),
          email: p.email || String(known.email ?? ''),
          phone: p.phone || String(known.phone ?? ''),
        }));
      } catch {
        // Prefill is best-effort; the inputs stay editable and the server validates.
      }
    })();
  }, []);

  // `runVerify` is the whole post-payment truth loop: the Paystack callback runs
  // it once, then the interval below keeps running it until a verdict lands.
  const runVerify = useCallback(async () => {
    const enrolmentId = acceptedRef.current?.enrolmentId;
    if (!enrolmentId) return;
    try {
      const res = await fetch('/api/academy/enrol/verify', {
        method: 'POST',
        headers: await authHeaders(true),
        body: JSON.stringify({ enrolmentId }),
      });
      // The refused order IS the review state (mobile resultState.ts:95-99).
      if (res.status === 409) {
        setPhase('review');
        return;
      }
      if (!res.ok) return; // 5xx / transport noise: honest pending, the next tick retries
      const json = (await res.json().catch(() => ({}))) as { status?: unknown };
      // An undecodable 200 body says nothing about the money — keep waiting.
      const verdict = mapVerifyStatus(String(json?.status ?? 'pending'));
      if (verdict !== 'pending') setPhase(verdict);
    } catch {
      // Network dropped; the interval tries again.
    }
  }, []);

  useEffect(() => {
    // Pending is the ONLY state that polls, and a capped panel never restarts the
    // loop; the cleanup is what stops everything on a terminal flip and unmount.
    if (phase !== 'pending' || capped) return;

    let ticks = 0;
    let inFlight = false;
    const guarded = () => {
      if (inFlight) return; // a tab wake during a slow tick must not double-fire
      inFlight = true;
      void runVerify().finally(() => {
        inFlight = false;
      });
    };

    const interval = setInterval(() => {
      ticks += 1;
      if (ticks >= MAX_VERIFY_TICKS) {
        setCapped(true); // settles into the pending display, reference quoted
        return;
      }
      guarded();
    }, POLL_INTERVAL_MS);

    const wake = () => {
      if (document.visibilityState === 'visible') guarded();
    };
    document.addEventListener('visibilitychange', wake);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [phase, capped, runVerify]);

  function chooseMode(next: PayMode) {
    // The mobile rails' rule (enrol.tsx:109-116): no re-deciding mid-flight, and
    // a switch to the SAME plan is not a new attempt. A switch changes the
    // amount owed, so it is a NEW checkout attempt and gets a fresh key — the
    // ONLY thing that clears it.
    if (busy || next === mode) return;
    setMode(next);
    keyRef.current = null;
    setNotice('');
  }

  // Mirrors ApplyForm's field validation (ApplyForm.tsx:320-336) for the three
  // fields the enrol body carries; the server re-validates regardless.
  function validateDetails(): string {
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!details.fullName.trim()) return 'Your full name is required.';
    if (!details.email.trim() || !emailPattern.test(details.email.trim())) return 'A valid email address is required.';
    if (!details.phone.trim()) return 'A phone number is required.';
    return '';
  }

  async function pay() {
    if (paying.current) return;
    if (!termsChecked || !mode) return;
    const validation = validateDetails();
    if (validation) {
      setNotice(validation);
      return;
    }

    paying.current = true;
    setNotice('');
    setPhase('submitting');
    try {
      // Guest check, exactly the ApplyForm pay-path rule (ApplyForm.tsx:368-372):
      // no session token means there is no enrolment to create — route to login.
      const headers = await authHeaders(true);
      if (!headers.Authorization) {
        signIn();
        setPhase('form');
        paying.current = false;
        return;
      }
      // ONE key per checkout attempt; a retry replays it and the server replays
      // the same checkout instead of opening a second transaction.
      const key = (keyRef.current ||= newIdempotencyKey());
      headers['Idempotency-Key'] = key;

      const res = await fetch('/api/academy/enrol', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          batchId: offer.batchId,
          areaSlug: offer.areaSlug,
          paymentMode: mode,
          fullName: details.fullName,
          email: details.email,
          phone: details.phone,
          termsVersion: offer.termsVersion ?? '',
        }),
      });
      if (res.status === 401) {
        signIn();
        setPhase('form');
        paying.current = false;
        return;
      }
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        // §8 refusal envelope { error, code } -> the mirrored enrolCopyFor table.
        paying.current = false;
        setPhase('form');
        const code = typeof json?.code === 'string' ? json.code : '';
        const copy = enrolCopy[code] ?? enrolCopyFallback;
        if (code === 'terms_stale') {
          // Their acceptance no longer binds anything: uncheck, and re-read the
          // catalogue so the version they now tick is the current one (mobile
          // enrol.tsx:205-211 — refresh() re-renders the server wall, the only
          // "refetch" a server-component page has).
          setTermsChecked(false);
          setNotice(`${copy.headline} — ${copy.body}`);
          router.refresh();
          return;
        }
        if (code === 'already_enrolled') {
          setRefusal({ ...copy, enrolled: true });
          setPhase('refused');
          return;
        }
        if (code === 'window_closed' || code === 'no_offer') {
          setRefusal({ ...copy, enrolled: false });
          setPhase('refused');
          return;
        }
        // A code the table does not know (route drift, a non-envelope body) is
        // exactly what `enrolCopyFallback` exists for, and mobile shows it as a
        // headline + body panel, not a line of small print
        // (result.tsx:176-183 -> `enrolCopyFor('unknown')`). Rendering only the
        // server's sentence would leave a refusal that reads like a validation
        // hint; `copy` IS the fallback here, and this card is terminal.
        if (!Object.prototype.hasOwnProperty.call(enrolCopy, code)) {
          setRefusal({ ...copy, enrolled: false });
          setPhase('refused');
          return;
        }
        setNotice(String(json?.error || '') || copy.body);
        return;
      }

      // Malformed-201 gate (mobile enrol.tsx:149-167), BEFORE any popup: a
      // server-side drift can hand back a NaN amount or the literal 'undefined'
      // reference, and opening Paystack on either would charge an amount nobody
      // computed under a reference support cannot look up.
      const amountKobo = json.amountKobo as number;
      const reference = typeof json.reference === 'string' ? json.reference : '';
      const usableRef = reference.length > 0 && reference !== 'undefined';
      if (!(Number.isFinite(amountKobo) && usableRef)) {
        paying.current = false;
        setPhase('form');
        setNotice(
          'Your enrolment was created, but the checkout did not come back with a usable amount and reference, so no payment has been started.' +
            (usableRef
              ? ` Your reference is ${reference} — quote it to support instead of paying again.`
              : ' Please contact support before trying to pay again.'),
        );
        return;
      }

      // Key: the route serves its own publishable key in the 201; env is the
      // fallback. The `||` must compare KEYS, not truthiness — a half-filled
      // value the route handed back (`pk_test_xxx`, `replace-with-…`, blank
      // spaces) used to win the chain and then sail past a `placeholder`
      // substring test into `newTransaction`. Only an unserved key falls through
      // to the bundle's env: a key the server did name stays authoritative, so
      // the client can never swap in an account the server cannot verify.
      const servedKey = String(json.paystackPublicKey ?? '').trim();
      const publicKey = servedKey || (process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY || '').trim();
      if (!isUsablePublishableKey(publicKey)) {
        paying.current = false;
        setPhase('form');
        setNotice('The payment gateway is not configured. Please contact admissions.');
        return;
      }

      const checkout = { enrolmentId: String(json.enrolmentId ?? ''), reference };
      acceptedRef.current = checkout;
      setAccepted(checkout);
      setCapped(false);
      setPhase('gateway');

      const PaystackPop = await loadPaystackClient();
      const handler = new PaystackPop();
      // ApplyForm's setup idiom verbatim (ApplyForm.tsx:404-435): builder config
      // first, callbacks at the call site, SDK bootstrapped by loadPaystackClient.
      handler.newTransaction({
        ...academyCheckoutConfig({
          publicKey,
          email: details.email,
          amountKobo, // VERBATIM — already kobo, never re-scaled client-side
          reference,
          channels: PAYSTACK_ALL_CHANNELS,
          // plan_id + installment_number mirror the server webhook claim pair.
          metadata: {
            custom_fields: [
              { display_name: 'Plan', variable_name: 'plan_id', value: String(json.planId ?? '') },
              { display_name: 'Instalment', variable_name: 'installment_number', value: '1' },
              { display_name: 'Purpose', variable_name: 'purpose', value: 'Film Academy direct enrolment' },
            ],
          },
        }),
        onSuccess: () => {
          // Sheet said paid is not proof: verify against the server, and a
          // throw/failed read stays honest pending while the poll continues.
          setPhase('pending');
          void runVerify();
        },
        onCancel: () => {
          paying.current = false;
          setPhase('form');
          setNotice('Payment closed — nothing was charged. You can try again.');
        },
        onError: (paymentError) => {
          paying.current = false;
          setPhase('form');
          setNotice(
            `We could not complete the charge: ${paymentError.message}. If money left your account, your reference is ${reference} — quote it to support instead of paying again.`,
          );
        },
      });
    } catch (err) {
      paying.current = false;
      setPhase('form');
      setNotice(err instanceof Error ? `${err.message} Your payment may not have started — try again or contact support.` : 'We could not reach the academy. Nothing has been charged — try again.');
    }
  }

  function tryAgain() {
    // Same attempt: the key stays, and the server replays its own order.
    setRefusal(null);
    setNotice('');
    acceptedRef.current = null;
    setAccepted(null);
    setPhase('form');
    paying.current = false;
  }

  function closePanel() {
    setOpen(false);
    setPhase('form');
    setNotice('');
    setRefusal(null);
    acceptedRef.current = null;
    setAccepted(null);
    setCapped(false);
    paying.current = false;
  }

  // DISPLAY division only, and guarded — `count` comes from the server, and a
  // 0/absent count must not produce `Infinity` next to a ₦ sign (mobile rule).
  const instalments = offer.instalments;
  const perNgn = instalments && instalments.count > 0 ? offer.fullPayPriceNgn / instalments.count : offer.fullPayPriceNgn;
  const payAmount = mode === 'instalments' ? perNgn : offer.fullPayPriceNgn;
  const ctaLabel =
    phase === 'submitting'
      ? 'Opening payment…'
      : phase === 'gateway'
        ? 'Waiting for Paystack…'
        : mode === null
          ? 'Choose a payment plan'
          : `Pay ${formatNaira(payAmount)}`;
  const busy = phase === 'submitting' || phase === 'gateway' || phase === 'pending';
  const uid = (name: string) => `${name}-${offer.offerId}`;
  // The offer's own seat verdict, read the way the mobile rails read it:
  // `seatsLeft === 0` is sold out, `null` is uncapped (direct.ts:70). Strict
  // equality, so a missing/undefined count can never be mistaken for full.
  const soldOut = offer.seatsLeft === 0;

  if (!open) {
    // Parity with the mobile CTA rule: a sold-out cohort reads as an inert
    // "Sold out" statement rather than a button the learner has to be refused by
    // (offer/[batchId]/[areaSlug].tsx:321, label from direct.ts:56). The web
    // needs this more than the rails do: `createSelfEnrolment` guards the window,
    // the terms and the instalment rule, but never the seat count (capacity is
    // only read for `seatsLeft`, directEnrol.ts:186) — the seat check happens at
    // fulfilment, so a live CTA here can take money for a full cohort and the
    // `sold_out` verdict leaves a PAID learner on staff goodwill.
    if (soldOut) {
      return (
        <button type="button" className={`${styles.offerEnrolBtn} ${styles.offerEnrolBtnGhost}`} disabled>
          Sold out
        </button>
      );
    }
    return (
      <button type="button" className={`${styles.offerEnrolBtn} ${styles.offerEnrolBtnGhost}`} onClick={openPanel}>
        Enrol now <span aria-hidden="true">↗</span>
      </button>
    );
  }

  return (
    <div className={styles.offerPanel} aria-label={`Enrol in ${offer.areaLabel}`}>
      {phase === 'approved' && (
        <div className={styles.offerResult} role="status">
          <p className={styles.offerResultHead}>Confirmed — open your dashboard.</p>
          <p className={styles.offerSmall}>Your payment is verified and your classroom is unlocked.</p>
          <Link className={`${styles.offerEnrolBtn} ${styles.offerEnrolBtnPrimary}`} href="/film-academy/dashboard">
            Open your dashboard <span aria-hidden="true">↗</span>
          </Link>
        </div>
      )}

      {phase === 'pending' && (
        <div className={styles.offerResult} role="status" aria-live="polite">
          <p className={styles.offerResultHead}>
            <span className={styles.offerSpinner} aria-hidden="true" /> Confirming your payment
          </p>
          <p className={styles.offerSmall}>
            {capped
              ? `Still confirming — the payment may settle on its own. Reference ${accepted?.reference ?? '—'} — quote it to admissions if it does not finish.`
              : 'This usually takes a moment — we verify every payment with Paystack before unlocking.'}
          </p>
          <p className={styles.offerSmall}>Reference: {accepted?.reference ?? '—'}</p>
          <button type="button" className={`${styles.offerEnrolBtn} ${styles.offerEnrolBtnGhost}`} onClick={closePanel}>
            Back to the academy
          </button>
        </div>
      )}

      {phase === 'declined' && (
        <div className={styles.offerResult} role="alert">
          <p className={styles.offerResultHead}>Payment not completed</p>
          <p className={styles.offerSmall}>
            Paystack did not confirm this charge, so your seat was released. You can try again — reference{' '}
            {accepted?.reference ?? '—'}.
          </p>
          <button type="button" className={`${styles.offerEnrolBtn} ${styles.offerEnrolBtnPrimary}`} onClick={tryAgain}>
            Try again
          </button>
        </div>
      )}

      {phase === 'review' && (
        <div className={styles.offerResult} role="alert">
          <p className={styles.offerResultHead}>Needs staff review</p>
          <p className={styles.offerSmall}>
            Academy staff have been flagged — we&apos;ll email you. Quote reference {accepted?.reference ?? '—'} if you
            need to reach them sooner.
          </p>
          <button type="button" className={`${styles.offerEnrolBtn} ${styles.offerEnrolBtnGhost}`} onClick={closePanel}>
            Back to the academy
          </button>
        </div>
      )}

      {phase === 'refused' && refusal && (
        <div className={styles.offerResult} role="alert">
          <p className={styles.offerResultHead}>{refusal.headline}</p>
          <p className={styles.offerSmall}>{refusal.body}</p>
          {refusal.enrolled ? (
            <Link className={`${styles.offerEnrolBtn} ${styles.offerEnrolBtnPrimary}`} href="/film-academy/dashboard">
              Go to your classroom <span aria-hidden="true">↗</span>
            </Link>
          ) : (
            <button type="button" className={`${styles.offerEnrolBtn} ${styles.offerEnrolBtnGhost}`} onClick={closePanel}>
              Back to the academy
            </button>
          )}
        </div>
      )}

      {/* Seats can reach zero under an open panel — a `terms_stale` refresh
          re-reads the wall, or the card re-renders from the server. The rest of
          the flow is untouched (an in-flight submit/gateway keeps its real
          verdict), but an idle form for a full cohort must not stay payable. */}
      {soldOut && phase === 'form' && (
        <div className={styles.offerResult} role="status">
          <p className={styles.offerResultHead}>Sold out</p>
          <p className={styles.offerSmall}>
            This cohort has no seats left, so there is nothing to pay for — nothing has been charged.
          </p>
          <button type="button" className={`${styles.offerEnrolBtn} ${styles.offerEnrolBtnGhost}`} onClick={closePanel}>
            Back to the academy
          </button>
        </div>
      )}

      {(phase === 'form' || phase === 'submitting' || phase === 'gateway') && !(soldOut && phase === 'form') && (
        <>
          <label className={styles.offerLabel} htmlFor={uid('academy-enrol-name')}>
            Full name <span className={styles.offerReq}>*</span>
          </label>
          <input
            id={uid('academy-enrol-name')}
            className={styles.offerInput}
            autoComplete="name"
            placeholder="As it should appear on your certificate"
            value={details.fullName}
            onChange={(e) => setDetails((p) => ({ ...p, fullName: e.target.value }))}
          />

          <label className={styles.offerLabel} htmlFor={uid('academy-enrol-email')}>
            Email <span className={styles.offerReq}>*</span>
          </label>
          <input
            id={uid('academy-enrol-email')}
            className={styles.offerInput}
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={details.email}
            onChange={(e) => setDetails((p) => ({ ...p, email: e.target.value }))}
          />

          <label className={styles.offerLabel} htmlFor={uid('academy-enrol-phone')}>
            Phone <span className={styles.offerReq}>*</span>
          </label>
          <input
            id={uid('academy-enrol-phone')}
            className={styles.offerInput}
            type="tel"
            autoComplete="tel"
            placeholder="080…"
            value={details.phone}
            onChange={(e) => setDetails((p) => ({ ...p, phone: e.target.value }))}
          />

          <label className={styles.offerCheck}>
            <input
              type="checkbox"
              className={styles.offerCheckbox}
              checked={termsChecked}
              disabled={busy}
              onChange={(e) => {
                setNotice('');
                setTermsChecked(e.target.checked);
              }}
            />
            <span>
              I have read and accept the enrolment terms and the refund policy
              {offer.termsVersion ? ` (v${offer.termsVersion})` : ''}.
            </span>
          </label>

          <div className={styles.offerModes} role="radiogroup" aria-label="Payment plan">
            <label className={`${styles.offerMode} ${mode === 'full' ? styles.offerModeOn : ''}`}>
              <input
                type="radio"
                name={uid('academy-enrol-mode')}
                value="full"
                checked={mode === 'full'}
                disabled={busy}
                onChange={() => chooseMode('full')}
              />
              <span>
                Full payment <b>{formatNaira(offer.fullPayPriceNgn)}</b>
              </span>
            </label>
            {instalments && (
              <label className={`${styles.offerMode} ${mode === 'instalments' ? styles.offerModeOn : ''}`}>
                <input
                  type="radio"
                  name={uid('academy-enrol-mode')}
                  value="instalments"
                  checked={mode === 'instalments'}
                  disabled={busy}
                  onChange={() => chooseMode('instalments')}
                />
                <span>
                  Instalments <b>{formatNaira(perNgn)} × {instalments.count} · {instalments.frequency}</b>
                </span>
              </label>
            )}
          </div>

          {notice && (
            <p className={styles.offerNotice} role="alert">
              {notice}
            </p>
          )}

          <button
            type="button"
            className={`${styles.offerEnrolBtn} ${styles.offerEnrolBtnPrimary}`}
            disabled={busy || !termsChecked || !mode}
            onClick={() => void pay()}
          >
            {phase === 'submitting' && <span className={styles.offerSpinner} aria-hidden="true" />}
            {ctaLabel}
          </button>
          <p className={styles.offerSmall}>
            Seats are checked again when you pay, and nothing is charged until you complete the Paystack checkout.
          </p>
        </>
      )}
    </div>
  );
}
