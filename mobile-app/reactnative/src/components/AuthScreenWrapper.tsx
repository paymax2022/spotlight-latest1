import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import React, { useEffect, useRef } from 'react';
import {
  Animated,
  Easing,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import KitLogo from '@/components/welcome/KitLogo';
import KitPhoto from '@/components/welcome/KitPhoto';
import { KitColor, KitMotion, KitShape, KitSheet, KitType, isCompactViewport, kitPad } from '@/constants/welcomeKit';
import { useReduceMotion } from '@/lib/kitMotion';
import { useWelcomeFonts } from '@/lib/welcomeFonts';

/** Concept 4 draws events cell 3 in `header`: `photo([4,5,7,7,3][3])` → photo(7) → events index 3. */
const HEADER_CELL = KitSheet.headerCell;
const HEADER_CENTER_Y = KitSheet.headerCenterY;

/**
 * The kit's form shell — `wrap()` from app.js:90 plus `header`, `.topline`, `.sheet` from
 * styles.css:137-143.
 *
 * One photo band across the top (events cell 3, which is what concept 4 draws), a glass back
 * button and wordmark floating on it, and a white panel that rises 35px over the band's bottom edge
 * with 32px top corners. Everything inside — h1, the one-line description, the fields — sits in
 * that panel, so the six auth screens keep their `{title, subtitle, children, showBack}` contract
 * and inherit the redesign without each one being rebuilt.
 *
 * The header photo and the sheet paddings respond to the kit's own compact query
 * (`max-width:365px, max-height:730px`), and the panel's entrance follows `.sheet{animation:rise
 * .29s ease-out}`, skipped when the OS asks for reduced motion.
 */

interface Props {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  showBack?: boolean;
}

export default function AuthScreenWrapper({ title, subtitle, children, showBack }: Props) {
  const { width, height } = useWindowDimensions();
  const compact = isCompactViewport(width, height);
  const insets = useSafeAreaInsets();
  const reduced = useReduceMotion();
  const pad = kitPad(compact);
  const rise = useRef(new Animated.Value(0)).current;

  // See welcomeFonts.ts: the sheet starts the Manrope download on mount and re-renders when it
  // lands. Nothing waits on it to paint — the system font carries the first few hundred ms.
  useWelcomeFonts();

  useEffect(() => {
    if (reduced) {
      rise.setValue(1);
      return;
    }
    Animated.timing(rise, {
      toValue: 1,
      duration: KitMotion.rise.duration,
      easing: Easing.out(Easing.ease), // CSS `ease-out`
      useNativeDriver: true,
    }).start();
  }, [reduced, rise]);

  const sheetStyle = {
    transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [KitMotion.rise.fromY, 0] }) }],
    opacity: rise.interpolate({ inputRange: [0, 1], outputRange: [KitMotion.rise.fromOpacity, 1] }),
  };

  return (
    <View style={styles.screen}>
      {/* `header{height:132px;background:#34147f}` with the sprite cell behind it. */}
      <View style={[styles.header, { height: compact ? KitShape.headerHeightCompact : KitShape.headerHeight }]}>
        <KitPhoto sheet="events" cell={HEADER_CELL} centerY={HEADER_CENTER_Y} style={StyleSheet.absoluteFill} />
        <LinearGradient
          colors={[KitColor.headerScrimFrom, KitColor.headerScrimTo]}
          start={KitColor.headerScrimStart}
          end={KitColor.headerScrimEnd}
          style={StyleSheet.absoluteFill}
        />
        <View
          style={[
            styles.topline,
            {
              paddingTop: (compact ? KitShape.headerToplinePadCompactTop : KitShape.headerToplinePad.top) + insets.top,
              paddingHorizontal: KitShape.headerToplinePad.right,
            },
          ]}
        >
          {showBack ? (
            <Pressable
              onPress={() => router.back()}
              accessibilityRole="button"
              accessibilityLabel="Back"
              hitSlop={6}
              testID="auth-back"
              style={styles.back}
            >
              <ChevronLeft size={21} color={KitColor.paper} />
            </Pressable>
          ) : (
            // `.topline{justify-content:space-between}`, so the leading slot has to stay for the
            // wordmark to keep its place on the trailing edge. It stays invisible: styles.css:71
            // gives the glass ring to `.topline .round` — the back button itself — so a screen with
            // no back affordance has no ring, and a bare one reads as a control that failed to load.
            <View style={styles.slot} />
          )}
          <KitLogo onDark />
        </View>
      </View>

      <KeyboardAvoidingView
        style={styles.sheetOuter}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Animated.View
          style={[
            styles.sheet,
            sheetStyle,
            {
              marginTop: KitShape.sheetPullUp,
              paddingHorizontal: pad,
              // `.sheet{padding-top:25px}`, 22px in the compact query.
              paddingTop: compact ? KitShape.sheetPadTopCompact : KitShape.sheetPadTop,
            },
          ]}
        >
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={{ paddingBottom: KitShape.sheetPadBottom + insets.bottom }}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={[styles.title, compact && styles.titleCompact]}>{title}</Text>
            {/*
              `.sheet>p{margin:7px 0 14px}` — the 7px top is the collapsed distance under the h1
              (h1 has no bottom margin), and the 14px bottom is deliberately NOT carried here.
              React Native adds adjacent margins instead of collapsing them, and every block the
              screens put next is a `.field` (margin-top 15), a `.tabs` (18) or a `.codewrap` (29),
              all of which are already ≥ 14. Writing 14 here would turn the kit's 15px gap into 29.
            */}
            {subtitle ? <Text style={[styles.lead, { marginTop: KitShape.sheetLeadGap }]}>{subtitle}</Text> : null}
            <View style={styles.content}>{children}</View>
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: KitColor.paper },
  header: { position: 'relative', overflow: 'hidden', backgroundColor: KitColor.headerBase },
  topline: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    // `.topline{position:relative;z-index:2}` — above the scrim.
    position: 'relative',
  },
  /** `.topline .round{background:#18132154;border:1px solid #ffffff56}` — no backdrop-filter in RN. */
  back: {
    width: KitShape.roundSize,
    height: KitShape.roundSize,
    borderRadius: KitShape.roundSize / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: KitColor.glass,
    borderWidth: 1,
    borderColor: KitColor.glassLine,
  },
  // Same 44px footprint as `back` so the topline's space-between keeps the wordmark pinned to the
  // trailing edge, but no glass and no border: an empty ring would read as a back button that
  // failed to load, which is worse than the plain space this is.
  slot: {
    width: KitShape.roundSize,
    height: KitShape.roundSize,
  },
  sheetOuter: { flex: 1 },
  sheet: {
    flex: 1,
    backgroundColor: KitColor.paper,
    borderTopLeftRadius: KitShape.sheetRadius[0],
    borderTopRightRadius: KitShape.sheetRadius[1],
    // `.sheet{overflow:hidden}` — the rounded top corners clip the scrolling content.
    overflow: 'hidden',
  },
  scroll: { flex: 1 },
  title: { ...KitType.sheetTitle, color: KitColor.ink },
  titleCompact: { ...KitType.sheetTitleCompact, color: KitColor.ink },
  lead: { ...KitType.sheetBody, color: KitColor.sub },
  content: { width: '100%' },
});
