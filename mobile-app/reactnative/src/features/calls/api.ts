// HTTP for the free call rail: one POST per resource, and the answer is always the
// same three fields the consult engine sends — `token` plus `rtc{provider,url,room}`
// — which is why one media hook serves ride, food, pharmacy, lab and connect.
//
// An incomplete body is treated as a failure rather than passed to the SDK: a room
// without a url is how a stubbed deployment would silently "connect" to nothing.

import { api } from '@/api/client';

import { callUrl, type CallKind, type CallMode } from './endpoints';

export interface CallJoin {
  token: string;
  rtc: { provider: string; url: string; room: string };
}

export async function requestCall(kind: CallKind, id: string, mode: CallMode): Promise<CallJoin> {
  const { data } = await api.post<{
    success?: boolean;
    token?: string;
    rtc?: { provider?: string; url?: string; room?: string };
  }>(callUrl(kind, id), { mode });
  const token = data?.token;
  const url = data?.rtc?.url;
  const room = data?.rtc?.room;
  if (!token || !url || !room) throw new Error('The call response was incomplete.');
  return { token, rtc: { provider: data?.rtc?.provider ?? 'livekit', url, room } };
}
