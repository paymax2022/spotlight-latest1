// iOS/Android counterpart of InlineVideo.tsx. Same contract, WebView instead of
// an iframe. react-native-webview is already a dependency (the Paystack sheet
// and the mobility map use it), so this adds no new package.

import ExternalLink from 'lucide-react-native/icons/external-link';
import Play from 'lucide-react-native/icons/play';
import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, Linking, ActivityIndicator } from 'react-native';
import { WebView } from 'react-native-webview';
import { T, base, GAP } from './studio';
import { youtubeEmbedUrl } from './youtube';
import type { InlineVideoProps } from './InlineVideo';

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
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(true);

  if (!embed) return <ExternalFallback url={url} label={label} />;

  return (
    <View style={styles.wrap}>
      {!!label && <Text style={styles.label}>{label}</Text>}
      <View style={styles.frame}>
        {playing ? (
          <>
            <WebView
              source={{ uri: embed }}
              style={styles.web}
              // Without this the video hands off to the system full-screen player,
              // which is the "leaves the app" behaviour this component exists to fix.
              allowsInlineMediaPlayback
              mediaPlaybackRequiresUserAction={false}
              javaScriptEnabled
              domStorageEnabled
              // Keep navigation inside the player: a tap on a related video or a
              // channel link would otherwise wander off mid-lesson.
              onShouldStartLoadWithRequest={(req) =>
                req.url.startsWith('https://www.youtube-nocookie.com/') ||
                req.url.startsWith('https://www.youtube.com/embed/') ||
                req.url === embed
              }
              onLoadEnd={() => setLoading(false)}
            />
            {loading && (
              <View style={styles.loading}>
                <ActivityIndicator color={T.white} />
              </View>
            )}
          </>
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

// Signature Studio only (`./studio`), and visually identical to the web twin in
// InlineVideo.tsx — only the player element differs.
const styles = StyleSheet.create({
  wrap:   { gap: 4, marginTop: GAP.sm },
  label:  base.muted,
  // `base.still`: clipped, deep-violet field, so an unloaded frame reads as brand
  // colour rather than a grey well. 13px is the lesson still's corner (App.js:74).
  // 16:9 keeps the player the shape of the video on every screen width.
  frame:  { ...base.still, width: '100%', aspectRatio: 16 / 9, borderRadius: 13 },
  web:    { flex: 1, backgroundColor: 'transparent' },
  // The spinner is `T.white`, and a WebView that has not painted yet is not
  // guaranteed transparent — Android hands back an opaque white surface, on which a
  // white ring is 1.00:1. The overlay therefore carries the design's own film
  // scrim (`T.scrim`, the craft-label veil): white on the scrim blended over white
  // measures 5.97:1, and over the violet field it is darker still.
  loading:{ ...StyleSheet.absoluteFillObject, backgroundColor: T.scrim,
            alignItems: 'center', justifyContent: 'center' },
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
