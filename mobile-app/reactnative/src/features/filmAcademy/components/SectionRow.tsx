import React from 'react';
import { Pressable, View, Text } from 'react-native';
import { base } from '../studio';

/**
 * Section header with its right-hand action — the design's
 * "Upcoming cohorts ······ See all" row. The link is 13/700 in the pressed
 * violet, and the touch area is the text plus slop rather than a full-width
 * strip, so it never competes with the cards below it.
 */
export function SectionRow({ title, actionLabel, onAction }: {
  title: string; actionLabel?: string; onAction?: () => void;
}) {
  return (
    <View style={base.between}>
      <Text accessibilityRole="header" style={base.section}>{title}</Text>
      {actionLabel && onAction ? (
        <Pressable accessibilityRole="button" onPress={onAction} hitSlop={10}>
          <Text style={base.link}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
