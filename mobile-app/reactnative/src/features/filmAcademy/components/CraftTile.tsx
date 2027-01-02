import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { Glyph } from '../icons';
import { T, base } from '../studio';
import { Photo } from './Photo';

/**
 * Craft tile — the design's two-up entry into a training. A film still with the
 * label on a bottom scrim, and the whole tile is the touch target (not just the
 * caption strip), which is what carries it past the 44px rule for a 102px cell.
 */
export function CraftTile({ label, slot, onPress, testID }: {
  label: string;
  slot?: number | string;
  onPress?: () => void;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Explore ${label}`}
      onPress={onPress}
      disabled={!onPress}
      testID={testID}
      style={({ pressed }) => [base.craft, pressed && styles.pressed]}
    >
      <Photo slot={slot ?? label} style={styles.photo}>
        <View style={base.craftLabel}>
          <Text style={styles.labelText}>{label}</Text>
          <Glyph name="arrow" size={16} color={T.white} />
        </View>
      </Photo>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // The scrim itself comes from base.craftLabel; these are its contents.
  photo: { width: '100%', height: 102 },
  labelText: { fontSize: 13, color: T.white, fontWeight: '800', flexShrink: 1 },
  pressed: { opacity: 0.85 },
});
