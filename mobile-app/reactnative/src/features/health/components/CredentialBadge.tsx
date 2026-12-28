import { iconByName } from '@/lib/icons/byName';
import type { LucideIcon } from 'lucide-react-native';
import BadgeCheck from 'lucide-react-native/icons/badge-check';
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { CREDENTIAL_STATUS_META } from '../constants/health.constants';
import type { ProviderCredential } from '../types';
import { formatDate } from '../constants/health.constants';

/**
 * Verified-credential badge (HL-2). Surfaces the regulator (VCN/PCN/MLSCN),
 * licence number and verification status anywhere a provider is shown.
 */
export default function CredentialBadge({
  credential,
  showLicense,
}: {
  credential: ProviderCredential;
  showLicense?: boolean;
}) {
  const meta = CREDENTIAL_STATUS_META[credential.status];
  const Icon = iconByName(meta.icon) ?? BadgeCheck;

  return (
    <View style={[styles.pill, { backgroundColor: meta.bg }]} accessibilityRole="text">
      <Icon size={14} color={meta.color} strokeWidth={2.2} />
      <Text style={[styles.text, { color: meta.color }]} numberOfLines={1}>
        {credential.authority} {meta.label}
        {showLicense ? ` · ${credential.licenseNo}` : ''}
        {credential.status === 'expired' && credential.expiresAt ? ` (${formatDate(credential.expiresAt)})` : ''}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    paddingHorizontal: Spacing.sm + 2,
    paddingVertical: 5,
    borderRadius: Radius.full,
  },
  text: { ...Typography.labelSm, fontWeight: '700' as const },
});
