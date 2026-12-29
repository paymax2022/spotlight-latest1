import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import SpotlightLogo from '@/components/SpotlightLogo';
import PrimaryButton from '@/components/PrimaryButton';
import { Colors, Radius, Spacing, Typography } from '@/constants/tokens';

/**
 * The first screen a new visitor chooses on.
 *
 * The splash is not a decision; the sign-in form is a decision made for you. This is the
 * screen that used to be missing between them: one hero, one primary action, one way back
 * in, one escape hatch for someone who wants to see the app before committing, and the two
 * documents a person is about to be bound by.
 *
 * Layout follows the approved welcome concept (hero, "Create free account", a secondary
 * "Sign in", a quiet "Take a tour", legal footnote). The concept's photographic collage is
 * NOT reproduced: it is placeholder artwork from the design kit, and the app's identity is
 * its mark and its gradient. The one decorative liberty is the light pooling behind the
 * mark — a spotlight, which is the only joke the brand is allowed to make about itself.
 *
 * Reachable signed-out on purpose: src/lib/authRoutes.ts lists it as a landing route, and a
 * signed-in user who somehow lands here is sent to the home grid by the AuthGate.
 */

export default function WelcomeScreen() {
  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.hero}>
          <LinearGradient
            colors={['#340075', '#1A0050', '#0051D5']}
            start={{ x: 0.1, y: 0 }}
            end={{ x: 0.9, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          {/* Light pooling: three translucent discs, largest and faintest at the back. */}
          <View style={styles.halo} />
          <View style={styles.haloMid} />
          <View style={styles.haloInner} />
          <View style={styles.mark}>
            <SpotlightLogo size={104} />
          </View>
          <Text style={styles.heroWord}>Spotlight</Text>
        </View>

        <View style={styles.intro}>
          <Text style={styles.title}>
            Your world.{'\n'}
            <Text style={styles.titleEm}>One Spotlight.</Text>
          </Text>
          <Text style={styles.lede}>
            From everyday essentials to extraordinary experiences. It all starts here.
          </Text>
        </View>

        <View style={styles.actions}>
          <PrimaryButton
            label="Create free account"
            onPress={() => router.push('/(auth)/signup')}
            testID="welcome-signup"
          />
          <PrimaryButton
            label="Sign in"
            variant="secondary"
            onPress={() => router.push('/(auth)/login')}
            testID="welcome-login"
          />
          <Pressable
            onPress={() => router.push('/onboarding')}
            style={styles.tour}
            accessibilityRole="button"
            testID="welcome-tour"
          >
            <Text style={styles.tourText}>Take a tour</Text>
          </Pressable>
        </View>

        <View style={styles.legal}>
          <Pressable onPress={() => router.push('/legal/terms')} accessibilityRole="link" hitSlop={8}>
            <Text style={styles.legalLink}>Terms & Conditions</Text>
          </Pressable>
          <Text style={styles.legalDot}>·</Text>
          <Pressable onPress={() => router.push('/legal/privacy')} accessibilityRole="link" hitSlop={8}>
            <Text style={styles.legalLink}>Privacy Policy</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.surfaceContainerLowest },
  scroll: { flexGrow: 1 },
  hero: {
    height: 340,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderBottomLeftRadius: Radius.xxl,
    borderBottomRightRadius: Radius.xxl,
  },
  halo: {
    position: 'absolute',
    width: 300,
    height: 300,
    borderRadius: 150,
    backgroundColor: 'rgba(255,255,255,0.05)',
    top: 40,
  },
  haloMid: {
    position: 'absolute',
    width: 210,
    height: 210,
    borderRadius: 105,
    backgroundColor: 'rgba(255,255,255,0.07)',
    top: 85,
  },
  haloInner: {
    position: 'absolute',
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: 'rgba(255,255,255,0.09)',
    top: 120,
  },
  mark: { marginBottom: Spacing.sm },
  heroWord: {
    ...Typography.labelLg,
    color: 'rgba(255,255,255,0.82)',
    letterSpacing: 4,
    textTransform: 'uppercase',
  },
  intro: { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.xl },
  title: { ...Typography.headlineLg, color: Colors.onSurface },
  // The emphasised second line carries the brand colour rather than a second typeface —
  // the kit set it in a display serif, which this app does not load.
  titleEm: { color: Colors.primary },
  lede: {
    ...Typography.bodyMd,
    color: Colors.onSurfaceVariant,
    lineHeight: 26,
    marginTop: Spacing.md,
  },
  actions: {
    paddingHorizontal: Spacing.containerMargin,
    paddingTop: Spacing.xl,
    gap: Spacing.sm,
  },
  tour: { alignItems: 'center', paddingVertical: Spacing.sm },
  tourText: { ...Typography.labelMd, color: Colors.secondary },
  legal: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: Spacing.sm,
    marginTop: 'auto',
    paddingTop: Spacing.xl,
    paddingBottom: Spacing.lg,
  },
  legalLink: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  legalDot: { ...Typography.labelSm, color: Colors.outlineVariant },
});
