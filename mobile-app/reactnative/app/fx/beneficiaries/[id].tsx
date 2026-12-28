import BadgeCheck from 'lucide-react-native/icons/badge-check';
import Pencil from 'lucide-react-native/icons/pencil';
import Send from 'lucide-react-native/icons/send';
import ShieldAlert from 'lucide-react-native/icons/shield-exclamation-point';
import Star from 'lucide-react-native/icons/star';
import Trash2 from 'lucide-react-native/icons/trash';
import React, { useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import PrimaryButton from '@/components/PrimaryButton';
import StateView from '@/components/StateView';
import SummaryRow from '@/features/fx/components/SummaryRow';
import {
  useBeneficiaries, useToggleFavoriteBeneficiary, useDeleteBeneficiary,
} from '@/features/fx/hooks/useFx';
import { CURRENCIES, RAIL_LABEL } from '@/features/fx/constants/fx.constants';
import { confirmAsync } from '@/lib/confirm';

export default function BeneficiaryDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, isLoading } = useBeneficiaries();
  const toggleFav = useToggleFavoriteBeneficiary();
  const del = useDeleteBeneficiary();
  const [removing, setRemoving] = useState(false);
  const beneficiary = data?.find((b) => b.id === id);

  if (isLoading) {
    return <SafeAreaView style={styles.safe}><ScreenHeader title="Beneficiary" /><StateView kind="loading" /></SafeAreaView>;
  }
  if (!beneficiary) {
    return <SafeAreaView style={styles.safe}><ScreenHeader title="Beneficiary" /><StateView kind="error" title="Beneficiary not found" actionLabel="Back" onAction={() => goBack('/fx/beneficiaries')} /></SafeAreaView>;
  }

  const meta = CURRENCIES[beneficiary.currency];
  const initials = (beneficiary.name ?? '').split(' ').slice(0, 2).map((s) => s[0] ?? '').join('').toUpperCase();

  const confirmRemove = async () => {
    const ok = await confirmAsync({
      title: 'Remove beneficiary',
      message: `Remove ${beneficiary.name}? This can't be undone.`,
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    setRemoving(true); await del.mutateAsync(beneficiary.id); goBack('/fx/beneficiaries');
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader
        title="Beneficiary"
        rightSlot={
          <Pressable
            onPress={() => toggleFav.mutate({ id: beneficiary.id, favorite: !beneficiary.favorite })}
            hitSlop={8} accessibilityRole="button"
            accessibilityLabel={beneficiary.favorite ? 'Remove from favorites' : 'Add to favorites'}
          >
            <Star
              size={22}
              color={beneficiary.favorite ? Colors.gold : Colors.outline}
              fill={beneficiary.favorite ? Colors.gold : 'transparent'}
              strokeWidth={2}
            />
          </Pressable>
        }
      />

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        <View style={styles.hero}>
          <View style={styles.avatar}><Text style={styles.initials}>{initials}</Text></View>
          <Text style={styles.name}>{beneficiary.name}</Text>
          <View style={[styles.statusPill, beneficiary.validated ? styles.okPill : styles.badPill]}>
            {beneficiary.validated
              ? <BadgeCheck size={13} color={Colors.tertiaryContainer} strokeWidth={2} />
              : <ShieldAlert size={13} color={Colors.error} strokeWidth={2} />}
            <Text style={[styles.statusText, { color: beneficiary.validated ? Colors.tertiaryContainer : Colors.error }]}>
              {beneficiary.validated ? 'Verified' : 'Unverified'}
            </Text>
          </View>
        </View>

        <View style={styles.card}>
          <SummaryRow label="Payout rail" value={RAIL_LABEL[beneficiary.rail]} />
          <SummaryRow label="Receiving currency" value={`${meta?.flag ?? ''} ${beneficiary.currency} · ${meta?.name ?? ''}`} />
          {beneficiary.bankName ? <SummaryRow label={beneficiary.rail === 'mobile_money' ? 'Operator' : 'Institution'} value={beneficiary.bankName} /> : null}
          <SummaryRow label="Account" value={beneficiary.accountNumber} copyable />
          <SummaryRow label="Country" value={beneficiary.countryCode} />
        </View>

        <View style={styles.actions}>
          <Pressable style={styles.actionBtn} onPress={() => router.push({ pathname: '/fx/send/new-beneficiary', params: { editId: beneficiary.id } })} accessibilityRole="button">
            <Pencil size={18} color={Colors.secondary} strokeWidth={2} />
            <Text style={styles.actionText}>Edit</Text>
          </Pressable>
          <Pressable style={styles.actionBtn} onPress={confirmRemove} accessibilityRole="button">
            <Trash2 size={18} color={Colors.error} strokeWidth={2} />
            <Text style={[styles.actionText, { color: Colors.error }]}>Remove</Text>
          </Pressable>
        </View>
      </ScrollView>

      <SafeAreaView edges={['bottom']} style={styles.footer}>
        <PrimaryButton
          label={`Send to ${(beneficiary.name ?? '').split(' ')[0] || 'beneficiary'}`}
          onPress={() => router.push({ pathname: '/fx/send/amount', params: { beneficiaryId: beneficiary.id } })}
          loading={removing}
        />
      </SafeAreaView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  scroll: { padding: Spacing.containerMargin, gap: Spacing.md },
  hero: { alignItems: 'center', gap: 8, paddingVertical: Spacing.sm },
  avatar: { width: 72, height: 72, borderRadius: Radius.full, backgroundColor: Colors.primaryFixed, alignItems: 'center', justifyContent: 'center' },
  initials: { ...Typography.headlineMd, color: Colors.primary },
  name: { ...Typography.titleLg, color: Colors.onSurface },
  statusPill: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: Radius.full, paddingHorizontal: Spacing.sm, paddingVertical: 4 },
  okPill: { backgroundColor: Colors.iconBgTeal },
  badPill: { backgroundColor: Colors.errorContainer },
  statusText: { ...Typography.labelSm, fontWeight: '600' },
  card: { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.surfaceContainerHigh, paddingHorizontal: Spacing.md, paddingVertical: Spacing.xs },
  actions: { flexDirection: 'row', gap: Spacing.sm },
  actionBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 52, borderRadius: Radius.lg, borderWidth: 1.5, borderColor: Colors.surfaceContainerHigh },
  actionText: { ...Typography.labelLg, color: Colors.secondary },
  footer: { paddingHorizontal: Spacing.containerMargin, paddingBottom: Spacing.md, paddingTop: Spacing.sm },
});
