import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { formatNgn, seatsLabel } from '../direct';
import { base } from '../studio';
import { Button } from './Button';
import { Photo } from './Photo';

/**
 * The storefront's cohort card, shaped as the design draws it: a film still on
 * the left 44%, then title (17/800), the muted caption lines, the fee in deep
 * violet, and a secondary "View cohort" button. The card is a container, not a
 * second button — one touch target per cohort, matching the prototype.
 */
export function CohortCard({ title, meta, priceNgn, seatsLeft, onPress, actionLabel = 'View cohort', slot = 0, image, testID }: {
  title: string;
  meta: string[];
  priceNgn?: number | null;
  seatsLeft?: number | null;
  onPress?: () => void;
  actionLabel?: string;
  /** Photo slot — the design's sprite index, kept as a number for parity. */
  slot?: number | string;
  /** A real image URL (server-supplied) wins over the slot. */
  image?: string | null;
  testID?: string;
}) {
  const lines = seatsLeft == null ? meta : [...meta, seatsLabel(seatsLeft)];
  return (
    <View style={base.cohortCard}>
      <Photo slot={slot} uri={image} style={styles.thumb} borderRadius={11} />
      <View style={[base.flex, styles.copy]}>
        <Text style={base.cohortTitle}>{title}</Text>
        {lines.map((line, i) => (
          <Text key={i} style={base.muted}>{line}</Text>
        ))}
        {priceNgn != null && priceNgn > 0 ? (
          <Text style={base.cohortPrice}>₦{formatNgn(priceNgn)}</Text>
        ) : null}
        <Button
          title={actionLabel}
          variant="secondary"
          icon="arrow"
          onPress={onPress}
          testID={testID}
          style={base.cohortAction}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  thumb: { width: '44%', height: 115 },
  copy: { gap: 5 },
});
