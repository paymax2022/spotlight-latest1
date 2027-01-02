import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { HomeMenuButton } from '@/components/HomeMenu';
import { Glyph } from '../icons';
import { T, base } from '../studio';

/**
 * The academy wordmark lockup — "spotlight" at 25/900 with a tracking of -1.4,
 * the violet parallelogram riding its baseline, and "Film Academy" beneath it.
 * The design shows this only on the entry screens; a titled screen gets a
 * centred heading instead (see StudioHeader).
 */
export function BrandLockup() {
  return (
    <View>
      <View style={base.row}>
        <Text style={base.wordmark}>spotlight</Text>
        <View style={base.brandMark} />
      </View>
      <Text style={base.subbrand}>Film Academy</Text>
    </View>
  );
}

/**
 * Screen chrome, exactly as the prototype composes it: a back chevron whenever
 * the screen has a parent, the brand lockup on the un-titled screens, a centred
 * 16/800 heading elsewhere, and the notification bell pinned right on every
 * screen. Both buttons are the 42px lavender wells.
 *
 * The one control the prototype cannot show is the app-wide home menu, because
 * the demo is a single module with no app to leave. `app/_layout.tsx` mounts
 * `<HomeMenuHost/>` above the whole navigator, and on a bespoke header it paints
 * its fallback at `insets.top + 52` — inside this 13+42+13 band, over the bell.
 * HomeMenu's own documented fix is to mount `<HomeMenuButton/>` inline, which
 * registers the header and drops the floating copy (src/components/HomeMenu.tsx,
 * src/lib/homeMenuSuppression.ts; `ScreenHeader` and `TransferScreen` both do
 * this). It therefore sits at the far right, where every other module in the app
 * puts it, and the heading is pinned to the true centre of the bar rather than to
 * the space the controls leave behind, so the extra control cannot push it aside.
 */
export function StudioHeader({ title, onBack, onBell, backTestID, bellTestID }: {
  title?: string;
  onBack?: () => void;
  onBell?: () => void;
  /** Screens that had a named back target before the shared chrome existed keep it here. */
  backTestID?: string;
  bellTestID?: string;
}) {
  return (
    <View style={base.header}>
      {onBack ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back"
          onPress={onBack}
          hitSlop={6}
          testID={backTestID}
          style={({ pressed }) => [base.iconButton, pressed && styles.pressed]}
        >
          <Glyph name="back" />
        </Pressable>
      ) : null}
      {title ? (
        <Text style={[base.heading, styles.headingCentred]} numberOfLines={1}>{title}</Text>
      ) : (
        <BrandLockup />
      )}
      <View style={styles.right}>
        {onBell ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Notifications"
            onPress={onBell}
            hitSlop={6}
            testID={bellTestID}
            style={({ pressed }) => [base.iconButton, pressed && styles.pressed]}
          >
            <Glyph name="bell" />
          </Pressable>
        ) : null}
        <HomeMenuButton />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: base.pressed,
  right: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  // Out of the row flow so the heading centres on the bar, not on the leftover
  // space between clusters of unequal width; the inset keeps a long title clear
  // of both control clusters instead of sliding under them.
  //
  // `numberOfLines={1}` then ellipsises, and the prototype never shows that because
  // its demo titles are two words. It is a deliberate contract, not an oversight:
  // the bar is a fixed-height strip with two 42px wells and a home menu in it, so a
  // second line would either push the header open (the design's header is one line
  // tall) or run under the controls. The full string is never lost — every screen
  // that passes a server title prints it again as the page H1 in the body
  // (e.g. topic/[topicId].tsx, `base.title`), and the accessibility label carries
  // the whole text regardless of what the line shows.
  headingCentred: { position: 'absolute', left: 0, right: 0, paddingHorizontal: 96, textAlign: 'center' },
});
