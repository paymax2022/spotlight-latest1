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
 * THE 409 IS AN INSTRUCTION, NOT A FAILURE. "Pool already SETTLED — a settled commission
 * is refunded through the existing refund rail, not void" (the void operation's 409). So the dialog
 * stops offering a retry: the button is replaced by the refund-rail note. Retrying a
 * refused void with the same idempotency key would just replay the same refusal.
 */
import { useState } from 'react';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { colors } from '@/components/ui/vuexy';
import { Card, StateNote, btn, btnPrimary, btnDisabled, input, money } from './_ui';
import {
  voidPool, voidReasonError, isSettledConflict, isForbidden, PoolAdminError,
} from '@/services/poolingAdminService';
import { VOID_REASON_MAX, VOID_REASON_MIN } from '@/types/poolingAdmin';

export type VoidPoolDialogProps = {
  poolId: string;
  /** Current pool state, so a SETTLED pool is told about the refund rail up front. */
  poolState?: string | null;
  /** The optimistic-concurrency token shown in the header; keys the idempotency. */
  stateVersion?: number | null;
  seatsTaken?: number | null;
  onClose: () => void;
  /** Called with the released reservation so the page can refresh and show it. */
  onVoided?: (releasedKobo: number | null) => void;
};

type Failure = { title: string; body: ReactNode };

/** SETTLED is the one state the void ladder can never come back from (void → 409). */
function settledAlready(state: string | null | undefined): boolean {
  return state === 'SETTLED';
}

/** Contract-status → operator instruction. Each branch says what to do NEXT. */
export function voidFailure(e: unknown): Failure & { status: number } {
  if (e instanceof PoolAdminError && e.code === 'FEATURE_DISABLED') {
    return {
      status: e.status,
      title: 'Pooling is switched off in this deployment',
      body: 'The admin proxy refuses pooling traffic while FEATURE_RIDE_POOLING_ENABLED is off, so no money mutation can go through this console here. Nothing was changed.',
    };
  }
  if (isSettledConflict(e)) {
    return {
      status: 409,
      title: 'This pool is already SETTLED — void is not the way out',
      body: (
        <>
          A settled commission is refunded through the existing refund rail, not void.
          Nothing was changed.{' '}
          <Link href="/admin/finance/disputes" style={{ color: colors.primary }}>
            Open the refund rail
          </Link>{' '}
          and process it there. (The refund rail the contract points at is not named in
          the fragment — see /tmp/ride/requests/wpF-void-409.md.)
        </>
      ),
    };
  }
  if (isForbidden(e)) {
    return {
      status: 403,
      title: 'Missing permission: mobility.pooling.manage',
      body: 'Your role may read pools but not void them. The pool is untouched — signing in again will not help, a super admin has to grant the permission.',
    };
  }
  if (e instanceof PoolAdminError && e.status === 404) {
    return {
      status: 404,
      title: 'No pool with that id',
      body: 'The pool does not exist on this environment, or it was deleted. Check the id you came from; nothing was changed.',
    };
  }
  if (e instanceof PoolAdminError && e.status === 0) {
    return {
      status: 0,
      title: 'Could not reach the pooling service',
      body: `${e.message} The void may or may not have been recorded — refresh the pool before trying again, and note the idempotency key prevents a double void if you do.`,
    };
  }
  return {
    status: e instanceof PoolAdminError ? e.status : -1,
    title: 'The void was refused',
    body: <>{String((e as Error)?.message ?? e)}</>,
  };
}

export function VoidPoolDialog({
  poolId, poolState, stateVersion, seatsTaken, onClose, onVoided,
}: VoidPoolDialogProps) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<{ status: number } & Failure | null>(null);
  const [done, setDone] = useState<{ releasedKobo: number | null } | null>(null);

  const trimmed = reason.trim();
  const invalid = trimmed.length === 0 ? `Required. ${VOID_REASON_MIN}–${VOID_REASON_MAX} characters; it is stored in the audit trail.` : voidReasonError(reason);
  // A refusal that void can never fix: the pool was SETTLED (409), or the page already
  // knew it was. Showing a live "Void pool" button there would invite the retry the
  // contract says is the wrong move.
  const settled = settledAlready(poolState) || failure?.status === 409;
  const blocked = settled || done !== null;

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
      setFailure(voidFailure(e));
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

          {settled ? (
            <StateNote kind="error">
              This pool is SETTLED. A settled commission is refunded through the existing
              refund rail, not void, so voiding is refused here before sending.{' '}
              <Link href="/admin/finance/disputes" style={{ color: colors.primary }}>Open the refund rail</Link>
            </StateNote>
          ) : null}

          {failure ? (
            <div style={{ border: `1px solid ${colors.danger}`, borderRadius: '.5rem', padding: '.7rem .8rem', marginBottom: '.9rem', background: 'rgba(217,72,15,.06)' }}>
              <div style={{ fontWeight: 700, fontSize: '.9rem', color: colors.danger, marginBottom: 3 }}>{failure.title}</div>
              <div style={{ fontSize: '.82rem', color: colors.text }}>{failure.body}</div>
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
                {done ? 'Pool voided — reload the list.' : 'Void is not available for this pool.'}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void submit()}
                style={invalid ? btnDisabled() : btnPrimary(colors.danger)}
                disabled={!!invalid || submitting}
                title={invalid ?? undefined}
              >
                {submitting ? 'Voiding…' : 'Void pool'}
              </button>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
