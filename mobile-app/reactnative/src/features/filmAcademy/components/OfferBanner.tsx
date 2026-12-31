import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';
import { Button } from './Button';

/**
 * Deep-violet promo panel. The action is the shared ghost Button so it inherits
 * the same 44px target and pressed state as every other CTA.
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
          <Button title={actionLabel} variant="ghost" onPress={onAction} />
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
    borderRadius: 20,
    padding: 20,
    backgroundColor: AcademyColors.deep,
  },
  copy: { flex: 1, gap: 6, minWidth: 0 },
  title: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
  body: { color: AcademyColors.lavender, fontSize: 13, lineHeight: 19 },
  action: { alignItems: 'flex-end' },
});
