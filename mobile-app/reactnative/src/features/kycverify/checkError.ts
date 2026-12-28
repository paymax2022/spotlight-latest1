// What an ID-check failure means, in words a member can act on.
//
// The backend already distinguishes its failure modes and publishes a stable
// machine-readable field for each one: `handler.go`'s writeErr sets
// `body.code` to `consent_required` (403), `no_provider` (503), `provider_timeout`
// (503) or `id_type_already_used` (409), while `httperr.Msg` deliberately collapses
// the 5xx *text* to "internal server error" so nothing internal leaks. The ID
// screen read only the 409 case (`idTypeReused`) and flattened every other failure
// into one sentence — "Something went wrong reaching the verification service.
// Please try again." — printed above a button labelled "Back". An outage of our own
// making, a dead network, an expired session and a refused request all looked
// identical, and the one instruction the copy gave was something the screen could
// not do.
//
// So: classify on `code` (the contract), fall back to the status/transport signal
// when there is no code, and never pass server or vendor text through — a vendor
// message can echo the BVN/NIN it was queried with, which is the one thing this
// flow goes out of its way never to put on screen.
//
// Dependency-free (no `@/` alias, no React, no axios types) so the node:test lane
// can import it directly, matching providerReason.ts / idNumberRequest.ts.

/** Same address K13 (app/kyc-verify/failed.tsx) gives a member who cannot self-serve. */
export const KYC_SUPPORT_EMAIL = 'support@paymax.ng';

export type CheckFailureKind =
  /** Our gateway asked and nothing answered — an outage on our side. */
  | 'providersUnavailable'
  /** Something answered too slowly to be trusted with an answer. */
  | 'providersBusy'
  /** The app gave up before the backend did; the check may still have landed. */
  | 'clientTimeout'
  /** The request never left the device. */
  | 'offline'
  /** No consent row for the scope this check needs. */
  | 'consentMissing'
  /** This ID type already passed at a lower tier. */
  | 'idTypeUsed'
  /** Not recognised any more — signing in again is the only way forward. */
  | 'unauthorized'
  /** The request itself was refused (4xx with no code). */
  | 'rejected'
  /** Anything else. Says so, rather than pretending to know. */
  | 'unknown';

/** The four destinations this screen can offer. One button, plus optional support. */
export type CheckFailureAction = 'retry' | 'changeId' | 'consent' | 'back';

export interface CheckFailure {
  kind: CheckFailureKind;
  title: string;
  message: string;
  /** Which single action the footer shows. */
  action: CheckFailureAction;
  /** Re-sending the same check can plausibly succeed. */
  retryable: boolean;
  /** The member cannot fix this themselves, so offer support. */
  support: boolean;
}

export interface CheckFailureOptions {
  /** e.g. "BVN" — so the copy names the thing on screen instead of "your ID". */
  idType?: string;
}

type Dict = Record<string, unknown>;

const asDict = (v: unknown): Dict | null => (typeof v === 'object' && v !== null ? (v as Dict) : null);

const responseOf = (e: unknown): Dict | null => asDict(asDict(e)?.response);

/** `error.response.data` — the body the backend sent, if there was one. */
const dataOf = (e: unknown): Dict => asDict(responseOf(e)?.data) ?? {};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const statusOf = (e: unknown): number | null => {
  const s = responseOf(e)?.status;
  return typeof s === 'number' ? s : null;
};

// Cases built once so a code-matched failure and the same failure recognised only by
// its HTTP status cannot drift into two different sentences.

const unavailable = (idType: string): CheckFailure => ({
  kind: 'providersUnavailable',
  title: "We can't reach the ID checks",
  message: `Nothing answered when we sent your ${idType} to be verified. That is our side failing, not your details — nothing you entered was lost. Try again, and if it keeps happening we can finish this for you.`,
  action: 'retry',
  retryable: true,
  support: true,
});

const stillWaiting = (idType: string): CheckFailure => ({
  kind: 'clientTimeout',
  title: 'Still working on your check',
  message: `Your ${idType} check took longer than this screen will wait. It may have completed anyway — try again before you change anything.`,
  action: 'retry',
  retryable: true,
  support: true,
});

const unknownFailure = (idType: string): CheckFailure => ({
  kind: 'unknown',
  title: "Couldn't run the check",
  message: `Something went wrong on our side while verifying your ${idType}. Try again, and if it keeps happening we can finish this for you.`,
  action: 'retry',
  retryable: true,
  support: true,
});

export function classifyCheckError(error: unknown, options: CheckFailureOptions = {}): CheckFailure {
  const idType = (options.idType ?? '').trim() || 'ID';
  const code = str(dataOf(error).code);

  // The server said exactly which failure this is. Trust that over inference.
  switch (code) {
    case 'id_type_already_used':
      return {
        kind: 'idTypeUsed',
        title: 'Use a different ID',
        message: `Your ${idType} was already used for an earlier verification level. Choose a different ID to continue.`,
        action: 'changeId',
        retryable: false,
        support: false,
      };
    case 'consent_required':
      return {
        kind: 'consentMissing',
        title: 'Consent needed first',
        message: 'Checking an ID against government records needs your consent on file. Accept it and this check will run.',
        action: 'consent',
        retryable: false,
        support: false,
      };
    case 'no_provider':
      return unavailable(idType);
    case 'provider_timeout':
      return {
        kind: 'providersBusy',
        title: 'The ID check is taking too long',
        message: `The records service did not answer about your ${idType} in time. Nothing was lost — try again, and if it keeps happening we can finish this for you.`,
        action: 'retry',
        retryable: true,
        support: true,
      };
    default:
      break;
  }

  // No code. Did the request get an answer at all?
  const response = responseOf(error);
  if (response === null) {
    // Only claim "offline" when the transport actually says so — a bug thrown inside
    // the app must not be dressed up as the member's network.
    const signal = `${str(asDict(error)?.code)} ${str(asDict(error)?.message)}`.toLowerCase();
    if (/err_network|enotfound|econnrefused|econnreset|network error|fetch failed/.test(signal)) {
      return {
        kind: 'offline',
        title: "You're offline",
        message: `We could not send your ${idType} for verification. Check your internet and try again.`,
        action: 'retry',
        retryable: true,
        support: false,
      };
    }
    if (/econnaborted|etimedout|timed out|timeout/.test(signal)) return stillWaiting(idType);
    return unknownFailure(idType);
  }

  const status = statusOf(error);
  if (status === 401) {
    return {
      kind: 'unauthorized',
      title: 'Your session ended',
      message: 'Sign in again, then reopen verification. Your progress up to this point is saved.',
      action: 'back',
      retryable: false,
      support: false,
    };
  }
  if (status === 408) return stillWaiting(idType);
  // A 502/503/504 without a code came from the BFF or a proxy rather than the KYC
  // handler, but for the member it is the same truth: nothing answered.
  if (status !== null && status >= 502 && status <= 504) return unavailable(idType);
  if (status !== null && status >= 400 && status < 500) {
    return {
      kind: 'rejected',
      title: "We couldn't send that check",
      message: `Your ${idType} was refused before it reached the records service. Try again — if it keeps happening, go back and enter the number once more.`,
      action: 'retry',
      retryable: true,
      support: false,
    };
  }
  return unknownFailure(idType);
}
