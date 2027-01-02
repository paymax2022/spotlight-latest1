import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { T, base } from '../studio';
import { Button } from './Button';

/**
 * Featured-open-offer panel. The prototype has no promo strip on the entry
 * screen (spec §6 adds this one because this app sells a real cohort), so it
 * borrows the design's own parts rather than inventing new ones: the `box`
 * radius and padding, the deep violet the hero sits on, lavender body copy, and
 * the secondary button used inside every card.
 */
export function OfferBanner({ title, body, actionLabel, onAction }: {
  title: string; body: string; actionLabel?: string; onAction?: () => void;
}) {
  return (
    <View style={styles.panel}>
      <View style={styles.copy}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.body}>{body}</Text>
      </View>
      {actionLabel ? (
        <View style={styles.action}>
          <Button title={actionLabel} variant="secondary" icon="arrow" onPress={onAction} style={styles.cta} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 15,
    padding: 15,
    backgroundColor: T.purple,
  },
  copy: { flex: 1, gap: 5, minWidth: 0 },
  title: { color: T.white, fontSize: 16, fontWeight: '800', letterSpacing: -0.3 },
  body: { color: T.heroSub, fontSize: 12, lineHeight: 18 },
  action: { alignItems: 'flex-end' },
  cta: { minHeight: 37, padding: 8 },
});
