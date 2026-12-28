// In-app playback of a contestant's uploaded video profile.
//
// Metro picks this file on web and `ContestantVideo.native.tsx` on iOS/Android —
// the same split `filmAcademy/InlineVideo` uses. This file is also the type that
// both halves share.
//
// Why a component exists at all: the profile screen already offered
// "Performance sample", which is a `Linking.openURL` affordance that says so on
// its face ("Opens outside the app"). A video *profile* is different — it is the
// contestant, and it should play where the voter already is. So this mounts a real
// player, and the only thing that may reach it is the address the API resolved.

import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, Image } from 'react-native';
import Play from 'lucide-react-native/icons/play';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import type { ContestantVideoSource } from '../utils/contestantVideo';

export interface ContestantVideoProps {
  /**
   * The resolved source, from `contestantVideoSource()`. The screen does the
   * resolving — it is the part that knows this device's origin — so this
   * component never has to guess whether an address is loadable, and a caller
   * that has nothing playable renders nothing instead of rendering this.
   */
  source: ContestantVideoSource;
  /** Still to draw before the first tap: the contestant's resolved photo. */
  poster?: string;
  /** Caption above the player, also the accessible name. */
  label?: string;
}

/**
 * A tap mounts the player rather than playing straight away, for two reasons that
 * both cost a voter something otherwise: autoplay burns mobile data on a clip
 * nobody asked for, and iOS refuses ungestured playback anyway, so an autoplaying
 * player is a dead box until a second tap.
 */
export function ContestantVideo({ source, poster, label }: ContestantVideoProps) {
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const title = label ?? 'Contestant video profile';

  return (
    <View style={styles.wrap}>
      {/* The screen owns the section heading, so a caller that has one renders no
          second copy; the default above still names the player for a screen reader. */}
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <View style={styles.frame}>
        {playing ? (
          source.kind === 'embed' ? (
            // react-native-web renders to the DOM, so a real iframe is available
            // here. createElement avoids needing the DOM lib in tsconfig — the same
            // trick `InlineVideo` uses for a YouTube lesson.
            React.createElement('iframe', {
              src: source.uri,
              title,
              allow: 'accelerometer; encrypted-media; picture-in-picture; fullscreen',
              allowFullScreen: true,
              frameBorder: '0',
              style: { width: '100%', height: '100%', border: 0, borderRadius: 8 },
            })
          ) : (
            React.createElement('video', {
              src: source.uri,
              poster,
              // `playsinline` is what keeps a rotated-away phone from losing the clip
              // to the system full-screen player.
              playsInline: true,
              controls: true,
              preload: 'metadata',
              controlsList: 'nodownload',
              onError: () => setFailed(true),
              style: { width: '100%', height: '100%', objectFit: 'contain', background: '#000' },
            })
          )
        ) : (
          <Pressable
            onPress={() => {
              setFailed(false);
              setPlaying(true);
            }}
            style={styles.poster}
            accessibilityRole="button"
            accessibilityLabel={`Play ${title}`}
          >
            {/* `Image`, not a DOM `img`: react-native-web maps it to one anyway, and
                the primitive is what the native half uses for the same still. */}
            {poster ? <Image source={{ uri: poster }} style={styles.posterImage} resizeMode="cover" /> : null}
            {/* A still is rarely dark enough to read white-on-photo text over. */}
            {poster ? <View style={styles.scrim} /> : null}
            <View style={styles.playBadge}>
              <Play size={22} color={Colors.black} />
            </View>
            <Text style={styles.posterText}>Plays here</Text>
          </Pressable>
        )}
      </View>
      {failed && <Text style={styles.errorNote}>This clip could not be played on this device.</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.xs, marginTop: Spacing.sm },
  label: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  // 16:9 is the shape the reader serves regardless of the phone that recorded it,
  // and `object-fit: contain` inside it letterboxes a portrait clip instead of
  // cropping a face.
  frame: {
    width: '100%',
    aspectRatio: 16 / 9,
    borderRadius: Radius.md,
    overflow: 'hidden',
    backgroundColor: Colors.surfaceVariant,
  },
  poster: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, overflow: 'hidden' },
  // The still sits under the badge, so it must not take the flex centre.
  posterImage: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.35)' },
  playBadge: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: Colors.gold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  posterText: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  errorNote: { ...Typography.labelSm, color: Colors.onWarning },
});

export default ContestantVideo;
