// iOS/Android counterpart of `ContestantVideo.tsx`. Same props, WebView instead of
// a DOM element — and deliberately a WebView rather than `expo-video`.
//
// The reason is delivery, not features: `expo-video` is a native module, so adding
// it changes the app binary and every installed phone has to take a store update
// before a voter can watch a clip. `react-native-webview` is already in the binary
// (the Paystack sheet, the mobility map and `filmAcademy/InlineVideo` all use it), so
// this ships as JavaScript and reaches installed builds through expo-updates.
//
// What the WebView buys that an RN `<Video>` view would not, in both shapes:
//   • `kind: 'file'`  → an injected document whose `<video>` is the system media
//     stack, which is what streams the reader's `206` slices as the voter scrubs.
//   • `kind: 'embed'` → the YouTube page, since no `<video>` element can open a
//     watch URL an admin pasted into the column.

import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, Image, Linking, ActivityIndicator } from 'react-native';
import { WebView } from 'react-native-webview';
import ExternalLink from 'lucide-react-native/icons/external-link';
import Play from 'lucide-react-native/icons/play';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { isPlayableHttpUrl } from '@/features/openmic/absolute-url';
import { videoPlayerDocument } from '../utils/contestantVideo';
import type { ContestantVideoProps } from './ContestantVideo';

/** Hosts the framed YouTube player is allowed to navigate inside. */
function isYouTubeEmbedUrl(url: string): boolean {
  return (
    url.startsWith('https://www.youtube-nocookie.com/') ||
    url.startsWith('https://www.youtube.com/embed/')
  );
}

export function ContestantVideo({ source, poster, label }: ContestantVideoProps) {
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const title = label ?? 'Contestant video profile';

  const openExternally = () => {
    void Linking.openURL(source.uri).catch(() => setFailed(true));
  };

  return (
    <View style={styles.wrap}>
      {/* The screen owns the section heading, so a caller that has one renders no
          second copy; the default above still names the player for a screen reader. */}
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <View style={styles.frame}>
        {playing ? (
          <>
            <WebView
              // A direct clip gets the injected document; an embed page is already a
              // player and loading it straight avoids wrapping YouTube in our markup.
              source={source.kind === 'embed' ? { uri: source.uri } : { html: videoPlayerDocument(source.uri, poster) }}
              style={styles.web}
              // Without these two a tap hands the clip to the system full-screen
              // player, which is the "leaves the app" behaviour this file exists to
              // remove. `allowsInlineMediaPlayback` is the iOS spelling and
              // `mediaPlaybackRequiresUserAction` is the Android one.
              allowsInlineMediaPlayback
              mediaPlaybackRequiresUserAction={false}
              javaScriptEnabled
              domStorageEnabled
              // Keep the profile inside the app: a related-video tap on the embed page
              // would wander off mid-clip, and a non-http scheme must not load at all.
              // Direct clips allow every http(s) address because the reader answers with
              // a redirect to the bucket, and refusing that means refusing the video.
              onShouldStartLoadWithRequest={(req) =>
                req.url === 'about:blank' ||
                req.url.startsWith('file://') ||
                (source.kind === 'embed' ? isYouTubeEmbedUrl(req.url) : isPlayableHttpUrl(req.url))
              }
              onLoadStart={() => setLoading(true)}
              onLoadEnd={() => setLoading(false)}
              onError={() => setFailed(true)}
              // The reader answers 404/410 for a key this deployment cannot serve, and
              // a presigned redirect can expire mid-watch. Both arrive here, not in
              // `onError`, so the affordance below is the voter's only sign.
              onHttpError={(e) => {
                const status = e?.nativeEvent?.statusCode ?? 0;
                if (status >= 400) setFailed(true);
              }}
            />
            {loading && !failed && (
              <View style={styles.loading}>
                <ActivityIndicator color={Colors.primary} />
              </View>
            )}
            {failed && (
              <View style={styles.errorPanel}>
                <Text style={styles.errorText} numberOfLines={2}>
                  This clip could not be played here.
                </Text>
                <Pressable
                  onPress={() => {
                    setFailed(false);
                    setLoading(true);
                    // Remount so the WebView re-requests: a stale signed redirect
                    // becomes a fresh one on the next load.
                    setPlaying(false);
                    setTimeout(() => setPlaying(true), 0);
                  }}
                  accessibilityRole="button"
                  hitSlop={8}
                >
                  <Text style={styles.errorAction}>Try again</Text>
                </Pressable>
                <Pressable onPress={openExternally} accessibilityRole="link" hitSlop={8}>
                  <Text style={styles.errorAction}>Open outside Spotlight</Text>
                </Pressable>
              </View>
            )}
          </>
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
            {poster ? <Image source={{ uri: poster }} style={styles.posterImage} resizeMode="cover" /> : null}
            {poster ? <View style={styles.scrim} /> : null}
            <View style={styles.playBadge}>
              <Play size={22} color={Colors.black} />
            </View>
            <Text style={styles.posterText}>Plays here</Text>
          </Pressable>
        )}
      </View>
      {source.kind === 'embed' && (
        <View style={styles.outsideRow}>
          <ExternalLink size={13} color={Colors.onSurfaceVariant} strokeWidth={2} />
          <Text style={styles.outsideNote}>YouTube — captions and quality live there</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.xs, marginTop: Spacing.sm },
  label: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  frame: {
    width: '100%',
    aspectRatio: 16 / 9,
    borderRadius: Radius.md,
    overflow: 'hidden',
    backgroundColor: Colors.black,
  },
  web: { flex: 1, backgroundColor: Colors.black },
  loading: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  poster: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, overflow: 'hidden' },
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
  errorPanel: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, backgroundColor: 'rgba(0,0,0,0.6)' },
  errorText: { ...Typography.labelSm, color: Colors.surface },
  errorAction: { ...Typography.labelSm, color: Colors.gold },
  outsideRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  outsideNote: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
});

export default ContestantVideo;
