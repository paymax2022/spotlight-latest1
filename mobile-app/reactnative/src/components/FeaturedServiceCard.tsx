import { iconByName } from '@/lib/icons/byName';
import type { LucideIcon } from 'lucide-react-native';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Star from 'lucide-react-native/icons/star';
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';

interface Props {
  title:     string;
  subtitle:  string;
  icon:      string;
  iconColor: string;
  bgColor:   string;
  onPress:   () => void;
}

export default function FeaturedServiceCard({ title, subtitle, icon, iconColor, bgColor, onPress }: Props) {
  const IconComponent = iconByName(icon) ?? Star;

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.card, shadow1, pressed && styles.pressed]}
    >
      <View style={[styles.iconBox, { backgroundColor: bgColor }]}>
        <IconComponent size={22} color={iconColor} strokeWidth={1.8} />
      </View>
      <View style={styles.text}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.subtitle}>{subtitle}</Text>
      </View>
      <ChevronRight size={18} color={Colors.outline} strokeWidth={1.8} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection:   'row',
    alignItems:      'center',
    backgroundColor: Colors.surfaceContainerLowest,
    borderRadius:    Radius.lg,
    padding:         Spacing.md,
    marginHorizontal: Spacing.containerMargin,
    marginBottom:    Spacing.sm,
    borderWidth:     1,
    borderColor:     Colors.surfaceContainerHigh,
    gap:             Spacing.md,
  },
  pressed: {
    opacity: 0.8,
  },
  iconBox: {
    width:          48,
    height:         48,
    borderRadius:   Radius.md,
    alignItems:     'center',
    justifyContent: 'center',
    flexShrink:     0,
  },
  text: {
    flex: 1,
  },
  title: {
    ...Typography.labelMd,
    color: Colors.onSurface,
  },
  subtitle: {
    ...Typography.labelSm,
    color: Colors.onSurfaceVariant,
    marginTop: 2,
  },
});
