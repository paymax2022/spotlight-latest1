// The one line a module screen needs to start a call. Keeping the href construction
// here means six screens cannot disagree about how a call route is spelled, and the
// peer name is encoded so a contact called "Ada & Co" survives the query.

import { callUrl, type CallKind, type CallMode } from './endpoints';

export function callHref(kind: CallKind, id: string, mode: CallMode = 'voice', peerName?: string): string {
  // Manual encoding rather than URLSearchParams: that helper writes `+` for a space,
  // which expo-router hands back verbatim inside a path segment it did not parse.
  const q = [`mode=${mode}`];
  if (peerName) q.push(`peer=${encodeURIComponent(peerName)}`);
  return `/call/${kind}/${encodeURIComponent(id)}?${q.join('&')}`;
}

/** The endpoint behind that href, for a screen that wants to say what it will call. */
export function callEndpointOf(kind: CallKind, id: string): string {
  return callUrl(kind, id);
}
