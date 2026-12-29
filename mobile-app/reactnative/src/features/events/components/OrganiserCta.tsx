import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { Typography, Spacing, Colors, Radius, brandFont } from '@/constants/tokens';
import { EventsInk, EventRadius } from '../design/tokens';
import EventArt from './EventArt';

/**
 * The kit's `foot()`: a photo-led closing block that turns a browser into an
 * organiser — the one place the design reaches past discovery into supply.
 *
 * Height is fixed (210) rather than the kit's viewport clamp; the block sits at
 * the end of a scrolling feed where a viewport-relative height would make the
 * last card's size depend on the device.
 *
 * Copy says "Spotlight" per `docs/BRAND_NAMING.md` (everything a user reads is
 * Spotlight; machine identifiers keep their existing name), and both destinations
 * are real routes — the provider guard in `app/events/_layout.tsx` lists
 * `/events/organiser` with `open: ['create']`, so an ordinary signed-in user can
 * reach create but the dashboard is where the guard decides.
 */
const CTA_HEIGHT = 210;

export default function OrganiserCta() {
  return (
    <EventArt
      eventId="cta"
      category="music"
      style={styles.wrap}
      minSide={CTA_HEIGHT}
      accessibilityLabel="Organise an event with Spotlight"
    >
      <LinearGradient colors={[Colors.scrimTop, Colors.transparent, Colors.scrimBottom]} locations={[0, 0.45, 1]} style={StyleSheet.absoluteFill} />
      <View style={styles.content}>
        <Text style={styles.title}>Turn your idea into an experience.</Text>
        <Text style={styles.body}>Sell tickets, manage the door and get paid with Spotlight.</Text>
        <Pressable style={({ pressed }) => [styles.primary, pressed && styles.pressed]} onPress={() => router.push('/events/organiser/create')} accessibilityRole="button" accessibilityLabel="Create an event">
          <Text style={styles.primaryText}>Create an event</Text>
        </Pressable>
        <Pressable onPress={() => router.push('/events/organiser/dashboard')} hitSlop={6} accessibilityRole="button" accessibilityLabel="Open organiser dashboard" style={styles.secondary}>
          <Text style={styles.secondaryText}>I already organise →</Text>
        </Pressable>
      </View>
    </EventArt>
  );
}

const styles = StyleSheet.create({
  wrap: { height: CTA_HEIGHT, borderRadius: EventRadius.hero, backgroundColor: EventsInk.scrim, overflow: 'hidden', marginTop: Spacing.xl },
  content: { position: 'absolute', left: 0, top: 0, bottom: 0, width: '86%', padding: Spacing.lg, justifyContent: 'flex-end', gap: Spacing.xs },
  // The kit's .eyebrow/.title pairing, at the app's own display sizes.
  title: { ...Typography.headlineMd, letterSpacing: 24 * -0.02, color: Colors.onPrimary },
  body: { ...Typography.bodySm, color: Colors.inverseOnSurface, marginBottom: Spacing.sm },
  primary: { minHeight: 46, paddingHorizontal: 17, borderRadius: Radius.md, backgroundColor: EventsInk.accent, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start' },
  primaryText: { fontFamily: brandFont('700'), fontSize: 15, letterSpacing: -0.15, color: EventsInk.onAccent },
  pressed: { opacity: 0.85 },
  secondary: { alignSelf: 'flex-start', paddingVertical: Spacing.sm },
  secondaryText: { ...Typography.labelMd, color: Colors.inverseOnSurface },
});
