import React, { useEffect, useRef } from 'react';
import { View, Animated, Easing, StyleSheet } from 'react-native';
import { Spacing } from '@/constants/tokens';
import { EventsInk, EventRadius } from '../design/tokens';

/**
 * The kit's loading state is a block of pulsing shapes rather than one spinner in
 * the middle of the screen, which is the right call: the feed's skeleton has the
 * same silhouette as the feed, so the page does not jump when data lands.
 *
 * RN has no `progress` accessibility role, so the block is labelled rather than
 * typed: the shapes are decorative placeholders, and the label is what a screen
 * reader needs while the feed is in flight.
 *
 * It carries no horizontal gutters of its own — the screen it sits in owns the
 * padding — so the hero block lines up with the real hero and the rows with the
 * real rows instead of insetting a second time.
 */
function Pulse({ style }: { style?: object }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(v, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [v]);
  return <Animated.View style={[style, { opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0.9] }) }]} />;
}

export default function DiscoverySkeleton() {
  return (
    <View accessibilityLabel="Loading events" pointerEvents="none">
      <Pulse style={styles.hero} />
      <View style={styles.railRow}>
        {[64, 84, 72, 96].map((w, i) => <Pulse key={i} style={[styles.chip, { width: w }]} />)}
      </View>
      <View style={styles.railRow}>
        {[0, 1, 2, 3, 4].map((i) => <Pulse key={i} style={styles.category} />)}
      </View>
      {/* One whole card plus a sliver of the next: the same 65%-wide rail the
          loaded feed renders, so the peek is already in place when data lands. */}
      <View style={[styles.railRow, styles.cardRow]}>
        <Pulse style={[styles.card, { width: '65%', maxWidth: 290 }]} />
        <Pulse style={[styles.card, { width: '24%' }]} />
      </View>
      {[0, 1, 2].map((i) => <Pulse key={i} style={styles.row} />)}
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { height: 240, borderRadius: EventRadius.hero, backgroundColor: EventsInk.surface },
  railRow: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.lg },
  chip: { height: 44, borderRadius: EventRadius.pill, backgroundColor: EventsInk.surface },
  category: { width: 50, height: 50, borderRadius: EventRadius.cover, backgroundColor: EventsInk.surface },
  card: { height: 230, borderRadius: EventRadius.cover, backgroundColor: EventsInk.surface },
  cardRow: { overflow: 'hidden' },
  row: { height: 88, marginTop: Spacing.sm, borderRadius: EventRadius.cover, backgroundColor: EventsInk.surface },
});
