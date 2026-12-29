import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import React from 'react';
import { View, Text, ScrollView, StyleSheet, KeyboardAvoidingView, Platform, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import SpotlightLogo from '@/components/SpotlightLogo';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';

interface Props {
  title:       string;
  subtitle?:   string;
  children:    React.ReactNode;
  showBack?:   boolean;
}

export default function AuthScreenWrapper({ title, subtitle, children, showBack }: Props) {
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* Back button */}
          {showBack && (
            <Pressable onPress={() => router.back()} style={styles.back}>
              <ArrowLeft size={22} color={Colors.onSurface} />
            </Pressable>
          )}

          {/* The brand mark: the shipping adaptive-icon asset, not a drawn stand-in. */}
          <SpotlightLogo size={52} style={styles.logo} />

          {/* Heading */}
          <Text style={styles.title}>{title}</Text>
          {subtitle && <Text style={styles.subtitle}>{subtitle}</Text>}

          <View style={styles.content}>{children}</View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex:            1,
    backgroundColor: Colors.background,
  },
  scroll: {
    flexGrow:        1,
    paddingHorizontal: Spacing.containerMargin,
    paddingBottom:   Spacing.xxl,
  },
  back: {
    width:           40,
    height:          40,
    borderRadius:    20,
    alignItems:      'center',
    justifyContent:  'center',
    backgroundColor: Colors.surfaceContainerLow,
    marginTop:       Spacing.md,
    marginBottom:    Spacing.lg,
  },
  logo: {
    marginBottom:    Spacing.lg,
  },
  title: {
    ...Typography.headlineLgMobile,
    color:           Colors.onSurface,
    marginBottom:    Spacing.xs,
  },
  subtitle: {
    ...Typography.bodyMd,
    color:           Colors.onSurfaceVariant,
    marginBottom:    Spacing.xl,
  },
  content: {
    flex: 1,
  },
});
