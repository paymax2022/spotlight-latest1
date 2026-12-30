import Play from 'lucide-react-native/icons/play';
import React, { useState } from 'react';
import { Animated, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import KitButton from '@/components/welcome/KitButton';
import KitDots from '@/components/welcome/KitDots';
import KitLink from '@/components/welcome/KitLink';
import KitLogo from '@/components/welcome/KitLogo';
import KitPhoto from '@/components/welcome/KitPhoto';
import {
  KitColor, KitScrim, KitShape, KitSheet, KitType, isCompactViewport, kitPad,
} from '@/constants/welcomeKit';
import { useKitPress } from '@/lib/kitMotion';
import { useWelcomeFonts } from '@/lib/welcomeFonts';

/**
 * The welcome screen, built to concept 4 "Signature" of the Spotlight_Welcome_Kit — `welcome()` from
 * app.js:75-81 and styles.css:60-81.
 *
 * A full-bleed photographic window on top (life.webp, cycled by the four dots under it), the brand
 * lockup floating over it in the safe area, and a white panel with 32px top corners pulled 30px up
 * over the photo. The panel holds the two-line headline — "Your world." in ink, "One Spotlight." in
 * brand purple, which is the concept's whole thesis — the one-line lede, the two account buttons, and
 * the legal footnote.
 *
 * What the concept ships that this app does not, and why:
 *  • the topline's settings dial (`pref()`) opens the kit's own concept/theme picker. It is a control
 *    over the prototype, not over Spotlight, so it is absent.
 *  • the dots stay, because they are not a demo affordance: they change the picture, and the kit
 *    drives them from the same `frame` state this screen holds.
 *  • the tour pill routes to /onboarding, the app's real guided tour, rather than the kit's
 *    `story()` screen, which is a four-slide mockup of a product surface.
 *  • no `backdrop-filter` on the glass pill — the module is not installed, so it is a flat tint.
 *
 * Reachable signed-out on purpose: src/lib/authRoutes.ts lists it as a landing route, and a
 * signed-in user who lands here is sent to the home grid by the AuthGate.
 */

export default function WelcomeScreen() {
  // Subscribed for its re-render, not its value: once the Manrope faces land, every Text on this
  // screen switches from the system font to the design font, and nothing would repaint without it.
  useWelcomeFonts();
  const { width, height } = useWindowDimensions();
  const compact = isCompactViewport(width, height);
  const insets = useSafeAreaInsets();
  const [frame, setFrame] = useState(0);
  const tour = useKitPress();

  return (
    <View style={styles.screen}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* `.visual{flex:1 0 260px;overflow:hidden}` */}
        <View
          style={[
            styles.visual,
            { minHeight: compact ? KitShape.heroMinHeightCompact : KitShape.heroMinHeight },
          ]}
        >
          <KitPhoto
            sheet="life"
            cell={KitSheet.life.frames[frame]}
            animateCellChange
            style={StyleSheet.absoluteFill}
          />
          {/* `.visual:after` — vertical vignette, heaviest at the top edge and the bottom edge. */}
          <LinearGradient
            colors={KitScrim.hero.colors}
            locations={KitScrim.hero.locations}
            style={StyleSheet.absoluteFill}
          />
          <View
            style={[
              styles.topline,
              {
                paddingTop: (compact ? KitShape.toplinePadCompact.top : KitShape.toplinePad.top) + insets.top,
                paddingRight: compact ? KitShape.toplinePadCompact.right : KitShape.toplinePad.right,
                paddingBottom: compact ? KitShape.toplinePadCompact.bottom : KitShape.toplinePad.bottom,
                paddingLeft: compact ? KitShape.toplinePadCompact.left : KitShape.toplinePad.left,
              },
            ]}
          >
            <KitLogo onDark />
          </View>

          {/* `.photoActions{position:absolute;bottom:44px;left:18px;right:20px}` */}
          <View style={[styles.photoActions, { bottom: compact ? KitShape.photoActionsBottomCompact : KitShape.photoActionsBottom }]}>
            <KitDots
              count={4}
              index={frame}
              onSelect={setFrame}
              testID="welcome-frame"
            />
            <Animated.View style={{ transform: [{ scale: tour.scale }] }}>
              <Pressable
                onPress={() => router.push('/onboarding')}
                onPressIn={tour.onPressIn}
                onPressOut={tour.onPressOut}
                accessibilityRole="button"
                accessibilityLabel="Take a tour"
                testID="welcome-tour"
                style={[
                  styles.tour,
                  { paddingHorizontal: compact ? KitShape.pillPadHCompact : KitShape.pillPadH },
                ]}
              >
                <Play size={14} color={KitColor.paper} />
                <Text style={styles.tourText}>Take a tour</Text>
              </Pressable>
            </Animated.View>
          </View>
        </View>

        {/* `.intro{margin-top:-30px;border-radius:32px 32px 0 0;padding:27px var(--pad) 8px+safe}` */}
        <View
          style={[
            styles.intro,
            {
              marginTop: KitShape.panelPullUp,
              paddingHorizontal: kitPad(compact),
              paddingTop: compact ? KitShape.panelPadTopCompact : KitShape.panelPadTop,
              paddingBottom: KitShape.panelPadBottom + insets.bottom,
            },
          ]}
        >
          <Text style={[styles.title, compact && styles.titleCompact]}>
            {'Your world.'}
            {'\n'}
            <Text style={styles.titleEm}>One Spotlight.</Text>
          </Text>
          <Text style={[styles.lede, compact && styles.ledeCompact]}>
            From everyday essentials to extraordinary experiences. It all starts here.
          </Text>

          <View style={styles.actions}>
            <KitButton
              label="Create free account"
              hero
              onPress={() => router.push('/(auth)/signup')}
              testID="welcome-signup"
            />
            <KitButton
              label="Sign in"
              variant="secondary"
              hero
              style={{ marginTop: KitShape.secondaryGap }}
              onPress={() => router.push('/(auth)/login')}
              testID="welcome-login"
            />
            {/* Concept 4 puts the documents under the buttons rather than a third "Take a tour" link
                — the tour is already the pill on the photo. */}
            <View style={[styles.legal, { marginTop: compact ? KitShape.legalMarginTopCompact : KitShape.legalMarginTop }]}>
              <KitLink
                label="Terms & Conditions"
                size="legal"
                onPress={() => router.push('/legal/terms')}
                testID="welcome-terms-link"
              />
              <Text style={styles.legalDot}>·</Text>
              <KitLink
                label="Privacy Policy"
                size="legal"
                onPress={() => router.push('/legal/privacy')}
                testID="welcome-privacy-link"
              />
            </View>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: KitColor.paper },
  scroll: { flex: 1 },
  // `.welcome{min-height:100%}` — the panel must be able to push below the fold on a short screen.
  scrollContent: { flexGrow: 1 },
  visual: { overflow: 'hidden' },
  topline: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    // `.topline{position:relative;z-index:2}` — above the art and the vignette.
    position: 'relative',
  },
  photoActions: {
    position: 'absolute',
    left: KitShape.photoActionsLeft,
    right: KitShape.photoActionsRight,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    zIndex: 2,
  },
  /**
   * `.tour{background:#18132154;color:white;border:1px solid #ffffff56;border-radius:30px;
   * padding:0 15px;font-size:.85rem}` plus the global `button{min-height:44px}`. The kit adds
   * `backdrop-filter:blur(12px)`; expo-blur is not a dependency of this app, so the tint is flat.
   */
  tour: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7, // `.tour svg{margin-right:7px}`
    minHeight: KitShape.roundSize,
    borderRadius: KitShape.pillRadius,
    paddingHorizontal: KitShape.pillPadH,
    backgroundColor: KitColor.glass,
    borderWidth: 1,
    borderColor: KitColor.glassLine,
  },
  tourText: { ...KitType.pill, color: KitColor.paper },
  intro: {
    backgroundColor: KitColor.paper,
    borderTopLeftRadius: KitShape.panelRadius[0],
    borderTopRightRadius: KitShape.panelRadius[1],
    alignItems: 'center',
  },
  // `.intro h1{font-size:2.52rem;line-height:1.08;letter-spacing:-1.94px}`, 2.08rem compact.
  title: { ...KitType.heroTitle, color: KitColor.ink, textAlign: 'center' },
  titleCompact: { ...KitType.heroTitleCompact, color: KitColor.ink },
  // `em{font-style:normal;color:var(--brand)}`
  titleEm: { color: KitColor.brand },
  // `.intro p{margin:12px auto 22px;max-width:355px;font-size:1rem;line-height:1.48}`
  lede: {
    ...KitType.heroBody,
    color: KitColor.sub,
    textAlign: 'center',
    maxWidth: KitShape.heroLeadMaxWidth,
    marginTop: KitShape.heroLeadGap,
    marginBottom: KitShape.heroLeadBottom,
  },
  ledeCompact: { ...KitType.heroBodyCompact, marginTop: KitShape.heroLeadGapCompact, marginBottom: KitShape.heroLeadBottomCompact },
  actions: { width: '100%' },
  // `.legal{display:flex;align-items:center;justify-content:center;color:var(--sub)}`
  legal: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  // `.legal span{margin:0 9px}`
  legalDot: { ...KitType.legalLink, color: KitColor.sub, marginHorizontal: KitShape.legalGap },
});
