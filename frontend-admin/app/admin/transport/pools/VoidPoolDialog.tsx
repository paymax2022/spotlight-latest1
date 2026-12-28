'use client';

/**
 * Void a shared-rides pool (POST /api/finance/admin/transport/pools/{id}/void).
 *
 * THE TWO THINGS THE CONTRACT MAKES MANDATORY, both enforced here before anything is
 * sent (contracts/transport.openapi.yaml, `paths./admin/transport/pools/{id}/void`):
 *   1. `reason` — required, 3..500 characters, and it goes into the audit trail. There
 *      is no pre-filled boilerplate: an empty excuse field is how meaningless audit
 *      rows get written.
 *   2. `Idempotency-Key` — added by `voidPool()` from the pool id + the state_version the
 *      operator is looking at, so a double-click cannot post two voids.
 *
 * WHAT A VOID DOES NOT DO, said out loud on the confirmation (brief §71-§77): it stops
 * the pool collecting and releases the reservation RECORDS. Every participant row,
 * every hold/release journal line and every settlement reference stays in the ledger.
 * An operator who thinks voiding erases the money trail will make the wrong call.
 *
 * THE 409 IS AN INSTRUCTION, NOT A FAILURE — AND IT IS FIVE INSTRUCTIONS. One code
 * (POOL_STATE_CONFLICT) carries five live sentences from `poolVoidGate` in
 * backend/internal/transport/admin_pooling.go, plus a sixth from the trip read failing inside
 * `VoidPool`, and each wants a different thing from the operator:
 *   1. SETTLED — refund rail, not a void. Nothing further here.
 *   2. already CANCELLED — this attempt is a replay; read who voided it and why.
 *   3. IN_TRIP, ride live — patience; reload and follow the trip on dispatch.
 *   4. IN_TRIP, trip completed — NOT patience: the settlement step has not landed, so read the
 *      exceptions. Telling this operator to "wait for the ride" is the harm this split exists
 *      to prevent, and rank 13 made the case reachable by writing IN_TRIP at handover.
 *   5. an unknown pool state — the gate prints the token on purpose; report it.
 *   6. the ride could not be read — a broken read is a bug report, not a pool to retry.
 * (The retired `this pool is IN_TRIP and cannot be voided`, which a build on another
 * environment still sends, classifies as 3.)
 *
 * One banner for the first three used to tell operators their pool was settled when it was
 * mid-ride. So the copy comes from `poolFailureCopy` (src/services/poolingAdminService.ts over
 * POOL_FAILURE_COPY in src/types/poolingAdmin.ts), keyed on the code and the server's own
 * sentence, and only the two TERMINAL refusals remove the retry affordance. Everything else —
 * a live ride, a stuck settlement, an unreadable trip, a stale version, a 500 whose outcome is
 * unknown — keeps the button and says what to re-read first.
 */
import { useState } from 'react';
import Link from 'next/link';
import { colors } from '@/components/ui/vuexy';
import { Card, StateNote, btn, btnPrimary, btnDisabled, input, money, POOL_PERMS } from './_ui';
import { voidPool, voidReasonError, poolFailureCopy } from '@/services/poolingAdminService';
import type { PoolFailureCopy } from '@/types/poolingAdmin';
import { VOID_REASON_MAX, VOID_REASON_MIN } from '@/types/poolingAdmin';

export type VoidPoolDialogProps = {
  poolId: string;
  /** Current pool state, so a terminal one is told about its real exit up front. */
  poolState?: string | null;
  /** The optimistic-concurrency token shown in the header; keys the idempotency. */
  stateVersion?: number | null;
  seatsTaken?: number | null;
  onClose: () => void;
  /** Called with the released reservation so the page can refresh and show it. */
  onVoided?: (releasedKobo: number | null) => void;
};

export type VoidFailure = PoolFailureCopy & { kind: string; status: number; detail: string };

/**
 * A void refused before it is sent. SETTLED has the refund rail as its exit; CANCELLED means
 * this very operation already ran. IN_TRIP is deliberately NOT here — the ladder can still
 * move, so the operator keeps the button and is told to re-read the pool.
 */
export function voidTerminalState(state: string | null | undefined): 'SETTLED' | 'CANCELLED' | null {
  if (state === 'SETTLED' || state === 'CANCELLED') return state;
  return null;
}

/**
 * Status → operator instruction. The JSX-free part of the mapping lives in
 * `poolFailureCopy` (service) over `POOL_FAILURE_COPY` (types) so the list and detail reads
 * can use the SAME table (A-14); this wrapper only adds the raw server line, which the
 * dialog prints under the instruction as the evidence for it.
 */
export function voidFailure(e: unknown, knownState?: string | null): VoidFailure {
  const f = poolFailureCopy(e, knownState, POOL_PERMS.manage);
  return { ...f, detail: e instanceof Error ? e.message : String(e) };
}

/**
 * The dialog's whole gating decision, with no JSX in it, so the rule A-4 is about is a
 * tested function instead of a ternary chain inside a `<div>`:
 *
 *   blocked      ⇒ the submit button does not exist (terminal refusal, or it already worked)
 *   not blocked  ⇒ the button exists, and its LABEL says what the attempt was
 *
 * The label matters as much as the affordance: after an IN_TRIP refusal the button must not
 * read "Void pool" again as if nothing happened, and it must not vanish either — the pool
 * can still finish its ride, so the next step is a re-read, not a funeral.
 *
 * `failureRetry` is the `retry` field of the mapped copy, i.e. of
 * `POOL_FAILURE_COPY[poolFailureKind(e)]` — never of the HTTP status.
 */
export function voidGate(input: {
  poolState?: string | null;
  failureRetry?: 'never' | 'after-refresh' | 'yes' | null;
  done?: boolean;
  submitting?: boolean;
}): {
  preTerminal: 'SETTLED' | 'CANCELLED' | null;
  terminal: boolean;
  blocked: boolean;
  submitLabel: string;
  blockedNote: string;
} {
  const preTerminal = voidTerminalState(input.poolState);
  const terminal = preTerminal !== null || input.failureRetry === 'never';
  const blocked = terminal || input.done === true;
  const submitLabel = input.submitting
    ? 'Voiding…'
    : input.failureRetry === 'after-refresh'
      ? 'Void again after reloading'
      : input.failureRetry
        ? 'Try the void again'
        : 'Void pool';
  const blockedNote = input.done
    ? 'Pool voided — reload the list.'
    : preTerminal === 'CANCELLED'
      ? 'Already voided — there is nothing left for this button to do.'
      : preTerminal === 'SETTLED'
        ? 'Settled — use the refund rail above.'
        : 'Void is not available for this pool.';
  return { preTerminal, terminal, blocked, submitLabel, blockedNote };
}


export function VoidPoolDialog({
  poolId, poolState, stateVersion, seatsTaken, onClose, onVoided,
}: VoidPoolDialogProps) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<VoidFailure | null>(null);
  const [done, setDone] = useState<{ releasedKobo: number | null } | null>(null);

  const trimmed = reason.trim();
  const invalid = trimmed.length === 0 ? `Required. ${VOID_REASON_MIN}–${VOID_REASON_MAX} characters; it is stored in the audit trail.` : voidReasonError(reason);
  // Which refusals end the conversation. A pool the page already read as SETTLED or
  // CANCELLED cannot be voided by anything this console can do, so the button goes away
  // rather than inviting a click the state machine will refuse again. Everything else
  // (IN_TRIP, a stale read, a permission gap, an unreachable service) keeps the affordance,
  // because for those a re-read or a grant genuinely is the next step.
  const gate = voidGate({
    poolState, failureRetry: failure?.retry ?? null, done: done !== null, submitting,
  });
  const { preTerminal, blocked } = gate;

  async function submit() {
    if (invalid || submitting || blocked) return;
    setSubmitting(true);
    setFailure(null);
    try {
      const out = await voidPool(poolId, { reason, stateVersion });
      const released = typeof out?.releasedKobo === 'number' ? out.releasedKobo : null;
      setDone({ releasedKobo: released });
      onVoided?.(released);
    } catch (e) {
      // `poolState` is passed as the FALLBACK discriminator only: when the server's 409
      // message names no state, the state this page last read is the next best evidence.
      setFailure(voidFailure(e, poolState));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Void pool"
      style={{ position: 'fixed', inset: 0, background: 'rgba(47,43,61,.45)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '3rem 1rem', zIndex: 50, overflowY: 'auto' }}
      onClick={(ev) => { if (ev.target === ev.currentTarget && !submitting) onClose(); }}
    >
      <div style={{ width: '100%', maxWidth: 620 }}>
        <Card title={`Void pool ${poolId}`}>
          <p style={{ fontSize: '0.85rem', color: colors.muted, margin: '0 0 .6rem' }}>
            The pool stops collecting and its reservation records are released.{' '}
            <strong style={{ color: colors.text }}>
              This does not delete the money history:
            </strong>{' '}
            every participant row, every hold and release, and every settlement reference
            stays in the ledger and the audit trail. Seats currently taken:{' '}
            {typeof seatsTaken === 'number' ? seatsTaken : '—'}. State version:{' '}
            {typeof stateVersion === 'number' ? stateVersion : '—'}
            {stateVersion != null ? ' (this number is what makes the retry safe)' : ''}.
          </p>

          {preTerminal === 'SETTLED' ? (
            <StateNote kind="error">
              This pool is SETTLED. A settled commission is refunded through the existing
              refund rail, not void, so voiding is refused here before sending.{' '}
              <Link href="/admin/finance/disputes" style={{ color: colors.primary }}>Open the refund rail</Link>
            </StateNote>
          ) : null}
          {preTerminal === 'CANCELLED' ? (
            <StateNote kind="error">
              This pool is already CANCELLED — it was voided once, its holds were reversed and
              its members set VOIDED. A second void would try to return money that is already
              back, so it is refused here before sending. Read who voided it, and why, in the{' '}
              <Link href={`/admin/transport/pools/${encodeURIComponent(poolId)}`} style={{ color: colors.primary }}>
                pool&apos;s audit card
              </Link>.
            </StateNote>
          ) : null}

          {failure ? (
            // role="alert": a refused void leaves the dialog open with focus where it was, so
            // without a live region a screen-reader operator hears nothing at all and only learns
            // the money did not move by hunting for the reason in the text below the fold. The rest
            // of this console already treats that as the rule — app/admin/fx/_ui.tsx:66 spells out
            // that role="alert" is what separates "the console said why" from "the console went
            // quiet", and the open-mic and property-role screens follow it.
            <div
              role="alert"
              style={{ border: `1px solid ${colors.danger}`, borderRadius: '.5rem', padding: '.7rem .8rem', marginBottom: '.9rem', background: 'rgba(217,72,15,.06)' }}>
              <div style={{ fontWeight: 700, fontSize: '.9rem', color: colors.danger, marginBottom: 3 }}>{failure.title}</div>
              <div style={{ fontSize: '.82rem', color: colors.text }}>
                {failure.body}{' '}
                {failure.action ? (
                  <Link href={failure.action.href} style={{ color: colors.primary }}>{failure.action.label}</Link>
                ) : null}
              </div>
              {/* The server's own sentence stays visible: it is the evidence for the state
                  this copy was chosen from, and the only thing to reconcile if the two
                  disagree. */}
              <div style={{ fontSize: '.72rem', color: colors.muted, marginTop: 4 }}>
                The service answered: {String(failure.detail ?? 'no message')}
              </div>
            </div>
          ) : null}

          {done ? (
            <StateNote kind="loading">
              Voided. Released reservation: {money(done.releasedKobo)} — the row stays in the ledger as a record of what was reserved.
            </StateNote>
          ) : null}

          <label htmlFor="pool-void-reason" style={{ display: 'block', fontSize: '.8rem', color: colors.muted, marginBottom: 4 }}>
            Reason for the void ({VOID_REASON_MIN}–{VOID_REASON_MAX} characters, required, audited)
          </label>
          <textarea
            id="pool-void-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={VOID_REASON_MAX + 50}
            disabled={blocked || submitting}
            placeholder="e.g. Driver cancelled the trip before the join deadline; all three commuters had already approved."
            style={{ ...input(), minHeight: 72, resize: 'vertical', fontFamily: 'inherit' }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.72rem', color: invalid ? colors.danger : colors.muted, marginTop: 4 }}>
            <span>{invalid ?? 'Looks good.'}</span>
            <span>{trimmed.length}/{VOID_REASON_MAX}</span>
          </div>

          <div style={{ display: 'flex', gap: '.5rem', justifyContent: 'flex-end', marginTop: '1rem', flexWrap: 'wrap' }}>
            <button type="button" onClick={onClose} style={btn()} disabled={submitting}>{done ? 'Close' : 'Cancel'}</button>
            {blocked ? (
              <span style={{ fontSize: '.8rem', color: colors.muted, alignSelf: 'center' }}>
                {gate.blockedNote}
              </span>
            ) : failure ? (
              // A refusal that is NOT terminal keeps the affordance, and the label says what
              // the operator has to do before it can succeed.
              <button
                type="button"
                onClick={() => void submit()}
                style={invalid ? btnDisabled() : btnPrimary(colors.danger)}
                disabled={!!invalid || submitting}
                title={invalid ?? undefined}
              >
                {gate.submitLabel}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void submit()}
                style={invalid ? btnDisabled() : btnPrimary(colors.danger)}
                disabled={!!invalid || submitting}
                title={invalid ?? undefined}
              >
                {gate.submitLabel}
              </button>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
