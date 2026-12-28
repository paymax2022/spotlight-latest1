import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';

interface Props {
  title:  string;
  right?: React.ReactNode;
  onBack?: () => void;
  showBack?: boolean;
}

export default function TeleHeader({ title, right, onBack, showBack = true }: Props) {
  return (
    <View style={styles.bar}>
      {showBack && (
        <Pressable onPress={onBack ?? (() => router.back())} style={styles.iconBtn}>
          <ArrowLeft size={22} color={Colors.primary} strokeWidth={2.2} />
        </Pressable>
      )}
      <Text style={styles.title} numberOfLines={1}>{title}</Text>
      <View style={styles.right}>{right ?? (showBack ? <View style={styles.iconBtn} /> : null)}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar:     { height: 64, paddingHorizontal: Spacing.containerMargin, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: 'rgba(248,249,255,0.92)', borderBottomWidth: 1, borderBottomColor: Colors.surfaceContainerHigh },
  iconBtn: { width: 40, height: 40, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.surfaceContainerLow },
  title:   { ...Typography.titleLg, color: Colors.primary, flex: 1, textAlign: 'center', marginHorizontal: Spacing.sm },
  right:   { minWidth: 40, alignItems: 'flex-end' },
});
