// Metro picks this file on web and InlineVideo.native.tsx on iOS/Android, the
// same split the payments gateway uses.
// The point of this component is that a learner never leaves Spotlight to watch
// a lesson. The previous behaviour called Linking.openURL, which handed them to
// the YouTube app or a new browser tab and lost their place in the course.

import ExternalLink from 'lucide-react-native/icons/external-link';
import Play from 'lucide-react-native/icons/play';
import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, Linking } from 'react-native';
import { T, base, GAP } from './studio';
import { youtubeEmbedUrl } from './youtube';

export interface InlineVideoProps {
  url: string;
  /** Shown above the player. */
  label?: string;
}

/**
 * Not every stored link is an embeddable video — a resource may be a PDF or an
 * article, and arbitrary sites refuse to be framed (X-Frame-Options). Rather than
 * render a silently blank box, an unembeddable link falls back to an explicit
 * "opens outside Spotlight" affordance so the departure is the learner's choice.
 */
function ExternalFallback({ url, label }: InlineVideoProps) {
  return (
    <Pressable
      onPress={() => void Linking.openURL(url).catch(() => {})}
      style={styles.fallback}
      accessibilityRole="link"
    >
      <ExternalLink size={16} color={T.primary} />
      <Text style={styles.fallbackText} numberOfLines={2}>
        {label || 'Open resource'} — opens outside Spotlight
      </Text>
    </Pressable>
  );
}

export function InlineVideo({ url, label }: InlineVideoProps) {
  const embed = youtubeEmbedUrl(url);
  // The player is mounted only after a tap: a lesson with three videos would
  // otherwise load three YouTube players on render, which is slow and starts
  // network traffic for videos the learner may never watch.
  const [playing, setPlaying] = useState(false);

  if (!embed) return <ExternalFallback url={url} label={label} />;

  return (
    <View style={styles.wrap}>
      {!!label && <Text style={styles.label}>{label}</Text>}
      <View style={styles.frame}>
        {playing ? (
          // react-native-web renders to the DOM, so a real iframe is available
          // here. createElement avoids needing the DOM lib in tsconfig.
          React.createElement('iframe', {
            src: embed,
            title: label || 'Lesson video',
            allow: 'accelerometer; encrypted-media; picture-in-picture; fullscreen',
            allowFullScreen: true,
            frameBorder: '0',
            // No inner radius: `styles.frame` is the design's media slot
            // (`base.still` — `overflow:'hidden'`, 13px corner), and the browser
            // clips the iframe to it. An inner 8px here drew a second, tighter
            // corner inside the 13px one and left the field colour showing at the
            // four tips, which the native twin (WebView, no radius) never does.
            style: { width: '100%', height: '100%', border: 0, display: 'block' },
          })
        ) : (
          <Pressable onPress={() => setPlaying(true)} style={styles.poster} accessibilityRole="button">
            <View style={styles.playBadge}>
              <Play size={28} color={T.white} />
            </View>
            <Text style={styles.posterText}>Play here — you stay in Spotlight</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

// Signature Studio only (`./studio`). The frame is the design's media slot and the
// play control is the design's overlay, so both come from `base`/`T` rather than
// the app-wide scales.
const styles = StyleSheet.create({
  wrap:   { gap: 4, marginTop: GAP.sm },
  label:  base.muted,
  // `base.still`: clipped, deep-violet field, so an unloaded frame reads as brand
  // colour rather than a grey well. 13px is the lesson still's corner (App.js:74).
  // 16:9 keeps the player the shape of the video on every screen width.
  frame:  { ...base.still, width: '100%', aspectRatio: 16 / 9, borderRadius: 13 },
  poster: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: GAP.sm },
  // `base.playOverlay`'s control minus its absolute centring, which this poster's
  // flex layout already does: a 56px `T.playDisc` disc under a 2px white ring.
  playBadge: { width: 56, height: 56, borderRadius: 30, borderWidth: 2,
               borderColor: T.white, backgroundColor: T.playDisc,
               alignItems: 'center', justifyContent: 'center' },
  // The caption sits on a film field, so it takes the design's sub-copy over film
  // (`base.heroSub`) rather than the kit's `T.muted`, which is illegible there.
  posterText: { ...base.heroSub, marginVertical: 0, textAlign: 'center' },
  // The design's `box` carrying a `row`: hairline border, white fill, 13px inset.
  fallback: { ...base.box, ...base.row, marginTop: GAP.sm },
  fallbackText: { ...base.para, marginVertical: 0, flex: 1 },
});
