// The state behind a call screen: ask the module for a room, hand the answer to the
// media hook, and make "leave" mean the same thing on every module — drop the join,
// which tears the room down through the media hook's own cleanup.
//
// No SDK import lives here. The LiveKit client is reached only through
// features/consult/useConsultMedia(.native), so this file runs unchanged on web,
// iOS and Android, and one validated connection gate covers consults and calls alike.

import { useCallback, useEffect, useRef, useState } from 'react';

import { useConsultMedia } from '@/features/consult/useConsultMedia';

import { requestCall, type CallJoin } from './api';
import { callLabel } from './endpoints';
import { callErrorMessage } from './failure';
import type { CallTarget } from './route';

export interface CallRoomState extends ReturnType<typeof useConsultMedia> {
  /** The room the server handed out, or null before it arrives and after a leave. */
  join: CallJoin | null;
  /** A refusal or an SDK failure, in the user's terms — never a status code. */
  error: string | null;
  /** The first requestCall is still in flight. */
  starting: boolean;
  /** Re-runs the request after a failure (the media retry path). */
  retry: () => void;
  leave: () => void;
}

export function useCallRoom(target: CallTarget | null): CallRoomState {
  const [join, setJoin] = useState<CallJoin | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(Boolean(target));
  // One automatic request per target. A failure must not re-fire on every render;
  // the screen shows a Retry instead.
  const attempted = useRef<string | null>(null);

  const media = useConsultMedia(join, target?.mode ?? 'voice', Boolean(join));

  const start = useCallback(async () => {
    if (!target) return;
    const key = `${target.kind}:${target.id}:${target.mode}`;
    attempted.current = key;
    setStarting(true);
    setError(null);
    try {
      setJoin(await requestCall(target.kind, target.id, target.mode));
    } catch (e) {
      setError(callErrorMessage(e, callLabel(target.kind)));
      setJoin(null);
    } finally {
      setStarting(false);
    }
  }, [target?.kind, target?.id, target?.mode]);

  useEffect(() => {
    if (!target) return;
    const key = `${target.kind}:${target.id}:${target.mode}`;
    if (attempted.current === key) return;
    void start();
  }, [start, target?.kind, target?.id, target?.mode]);

  const leave = useCallback(() => {
    // Clearing the join ends the room: the media hook's effect cleanup disconnects.
    setJoin(null);
    attempted.current = null;
  }, []);

  const retry = useCallback(() => {
    attempted.current = null;
    void start();
  }, [start]);

  // One error surface: a refusal to open the room outranks an SDK fault, because it
  // is the reason the user is looking at an empty screen.
  return { ...media, error: error ?? media.error, join, starting, retry, leave };
}
