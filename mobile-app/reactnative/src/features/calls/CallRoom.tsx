// The room for a free call: the rider and the driver, the customer and the
// restaurant, the patient and the pharmacy or lab, two matched people. No timer, no
// chat, no extension sheet — those belong to a priced consult session, and a screen
// that shows them for a trip would promise a bill that never exists.
//
// Media comes from features/consult/useConsultMedia, the same validated LiveKit
// client the consult rooms use, so permission handling and the reconnect states are
// one implementation for every module. Ending the call drops the join, which
// disconnects the room, and then returns to the screen that opened it.

import Mic from 'lucide-react-native/icons/mic';
import MicOff from 'lucide-react-native/icons/mic-off';
import PhoneOff from 'lucide-react-native/icons/phone-off';
import VideoIcon from 'lucide-react-native/icons/video';
import VideoOff from 'lucide-react-native/icons/video-off';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';

import { Colors, Radius, Spacing, Typography } from '@/constants/tokens';
import StateView from '@/components/StateView';
import ConsultVideo from '@/features/consult/ConsultVideo';

import type { CallKind } from './endpoints';
import { useCallRoom } from './useCallRoom';
import type { CallTarget } from './route';

export interface CallRoomProps {
  kind: CallKind;
  id: string;
  mode: 'voice' | 'video';
  /** Who is on the other end, as the module screen knows them. */
  peerName?: string;
  /** Where End goes back to. Defaults to the previous screen. */
  backHref?: string;
}

function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const STATUS_LABEL: Record<string, string> = {
  idle: 'Getting your line ready…',
  connecting: 'Connecting…',
  connected: 'Connected',
  reconnecting: 'Reconnecting…',
  failed: 'Call ended',
};

export default function CallRoom({ kind, id, mode, peerName, backHref }: CallRoomProps) {
  const target: CallTarget = { kind, id, mode };
  const { status, error, starting, join, micOn, camOn, localVideo, remoteVideo, setMic, setCam, retry, leave } =
    useCallRoom(target);
  const [now, setNow] = useState(() => Date.now());
  const connectedAt = useRef<number | null>(null);
  const ended = useRef(false);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (status === 'connected' && connectedAt.current === null) connectedAt.current = now;
  }, [status, now]);

  // Nothing was ever opened, so there is nothing to end — the refusal screen owns
  // this state and Retry is the only way out of it.
  if (error && !join) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <StateView
          kind="error"
          icon={mode === 'video' ? 'VideoOff' : 'PhoneOff'}
          title="Call not connected"
          message={error}
          actionLabel="Try again"
          onAction={retry}
        />
      </SafeAreaView>
    );
  }

  const end = () => {
    if (ended.current) return;
    ended.current = true;
    leave();
    if (backHref) router.replace(backHref);
    else router.back();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.stage}>
        {mode === 'video' ? (
          <>
            <View style={styles.remote}>
              <ConsultVideo publication={remoteVideo} label="Waiting for them to join" />
            </View>
            <View style={styles.self}>
              <ConsultVideo publication={localVideo} label="You" mirrored muted />
            </View>
          </>
        ) : (
          <View style={styles.voice}>
            <View style={styles.avatar}>
              <Text style={styles.initial}>{(peerName ?? '?').charAt(0).toUpperCase()}</Text>
            </View>
            <Text style={styles.name}>{peerName ?? 'Your contact'}</Text>
          </View>
        )}

        <View style={styles.overlay}>
          <Text style={styles.heading}>{mode === 'video' ? (peerName ?? 'Video call') : 'Voice call'}</Text>
          <Text style={styles.status}>
            {status === 'connected' && connectedAt.current !== null
              ? elapsed(now - connectedAt.current)
              : (STATUS_LABEL[starting ? 'connecting' : status] ?? STATUS_LABEL.idle)}
          </Text>
        </View>
      </View>

      {error ? (
        <Pressable style={styles.banner} onPress={retry} accessibilityRole="button">
          <Text style={styles.bannerText}>{error} Tap to retry.</Text>
        </Pressable>
      ) : null}

      <View style={styles.controls}>
        <Pressable
          style={styles.ctrl}
          onPress={() => void setMic(!micOn)}
          accessibilityLabel={micOn ? 'Mute microphone' : 'Unmute microphone'}
        >
          {micOn ? <Mic size={24} color={Colors.white} /> : <MicOff size={24} color={Colors.white} />}
          <Text style={styles.ctrlLabel}>{micOn ? 'Mute' : 'Unmute'}</Text>
        </Pressable>

        {/* One token carries publish for both tracks, so a voice call can raise its
            camera without a second round trip — the mode only decides where it starts. */}
        <Pressable
          style={styles.ctrl}
          onPress={() => void setCam(!camOn)}
          accessibilityLabel={camOn ? 'Turn camera off' : 'Turn camera on'}
        >
          {camOn ? <VideoIcon size={24} color={Colors.white} /> : <VideoOff size={24} color={Colors.white} />}
          <Text style={styles.ctrlLabel}>{camOn ? 'Camera off' : 'Camera on'}</Text>
        </Pressable>

        <Pressable style={styles.end} onPress={end} accessibilityLabel="End call">
          {starting ? <ActivityIndicator color={Colors.white} /> : <PhoneOff size={26} color={Colors.white} />}
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.backdropDark },
  stage: { flex: 1, backgroundColor: Colors.surfaceContainerHigh },
  remote: { ...StyleSheet.absoluteFillObject },
  self: {
    position: 'absolute',
    top: Spacing.xl,
    right: Spacing.containerMargin,
    width: 96,
    height: 132,
    borderRadius: Radius.lg,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: Colors.white,
    backgroundColor: '#1f1b2d',
  },
  voice: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.md },
  avatar: {
    width: 96,
    height: 96,
    borderRadius: Radius.full,
    backgroundColor: Colors.primaryContainer,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initial: { ...Typography.displayLg, color: Colors.onSurfaceVariant },
  name: { ...Typography.headlineMd, color: Colors.white },
  overlay: { position: 'absolute', top: Spacing.xl, left: 0, right: 0, alignItems: 'center', gap: 4 },
  heading: { ...Typography.headlineMd, color: Colors.white },
  status: { ...Typography.bodyMd, color: Colors.inverseOnSurface },
  banner: { padding: Spacing.md, backgroundColor: Colors.errorContainer },
  bannerText: { ...Typography.bodyMd, color: Colors.onError, textAlign: 'center' },
  controls: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: Spacing.xl,
    paddingTop: Spacing.lg,
    paddingBottom: Spacing.xxl,
  },
  ctrl: { alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, minWidth: 68 },
  ctrlLabel: { ...Typography.labelSm, color: Colors.white },
  end: {
    width: 64,
    height: 64,
    borderRadius: Radius.full,
    backgroundColor: Colors.error,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
