import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';
import { Chip } from './Chip';

// Task 4 replaces this local formatter with `import { formatNgn } from '../direct'`;
// until that seam lands, grouping-only keeps the price honest.
const formatNgn = (n: number) => Math.round(n).toLocaleString('en-NG');

/**
 * One cohort in the browse / offer lists: copy on the left, price and the seats
 * verdict on the right. Sold out reads as a solid chip so it never looks like a
 * discount badge.
 */
export function CohortCard({ title, meta, priceNgn, seatsLeft, onPress, testID }: {
  title: string; meta: string[]; priceNgn?: number | null;
  seatsLeft?: number | null; onPress?: () => void; testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.copy}>
        <Text style={styles.title}>{title}</Text>
        {meta.map((line, i) => (
          <Text key={i} style={styles.metaLine}>{line}</Text>
        ))}
      </View>
      {(priceNgn != null || seatsLeft != null) && (
        <View style={styles.aside}>
          {priceNgn != null && <Text style={styles.price}>₦{formatNgn(priceNgn)}</Text>}
          {seatsLeft != null && (
            <Chip
              label={seatsLeft > 0 ? seatsLeft + ' seats left' : 'Sold out'}
              tone={seatsLeft > 0 ? 'default' : 'solid'}
            />
          )}
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 44,
    borderRadius: 16,
    padding: 16,
    backgroundColor: '#FFFFFF',
    shadowColor: AcademyColors.ink,
    shadowOpacity: 0.06,
    shadowOffset: { width: 0, height: 6 },
    shadowRadius: 16,
    elevation: 2,
  },
  pressed: { backgroundColor: AcademyColors.cloud },
  copy: { flex: 1, gap: 4, minWidth: 0 },
  title: { color: AcademyColors.ink, fontSize: 16, fontWeight: '700' },
  metaLine: { color: AcademyColors.muted, fontSize: 13 },
  aside: { alignItems: 'flex-end', gap: 8 },
  price: { color: AcademyColors.primary, fontSize: 15, fontWeight: '800' },
});
