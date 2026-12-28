// Turning a call refusal into a sentence.
//
// The six call endpoints share one answer shape, and their statuses mean the same
// things everywhere: 503 = this build has no LiveKit rail, 409 = the resource is
// closed or moderated, 403 = you are not one of its people, 404 = it is not there,
// 400 = that mode is not a thing. A caller gets the reason, in terms of the trip /
// order / match it is holding — never a code and never "something went wrong".

import { callLabel, type CallKind } from './endpoints';

export function describeCallFailure(status: number | undefined, label: string, serverMessage?: string): string {
  switch (status) {
    case 503:
      return 'Voice and video calls are not available on this build yet.';
    case 409:
      return `${firstWord(label)} is closed, so calls are no longer available.`;
    case 403:
      return `Only the people in ${label} can call each other.`;
    case 404:
      return `We could not find ${label}.`;
    case 400:
      return 'That kind of call is not supported here.';
    case undefined:
      return 'Your connection dropped. Check your internet and try again.';
    default:
      return serverMessage?.trim() || 'The call could not start. Try again.';
  }
}

function firstWord(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * Reads an thrown-from-`api` value: an AxiosError carries `response.status`, a
 * network failure carries neither response nor status, and neither case may throw
 * while describing itself.
 */
export function callErrorMessage(err: unknown, label: string): string {
  const response = (err as { response?: { status?: number; data?: { error?: unknown } } } | null)?.response;
  if (!response) return describeCallFailure(undefined, label);
  const raw = response.data?.error;
  return describeCallFailure(response.status, label, typeof raw === 'string' ? raw : undefined);
}

/** Convenience for a screen that only holds its kind. */
export function callErrorMessageForKind(err: unknown, kind: CallKind): string {
  return callErrorMessage(err, callLabel(kind));
}
