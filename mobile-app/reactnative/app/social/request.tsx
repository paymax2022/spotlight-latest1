import AtSign from 'lucide-react-native/icons/at-sign';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import React, { useEffect, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import TextInputField from '@/components/TextInputField';
import PrimaryButton from '@/components/PrimaryButton';
import { useRequestMoney } from '@/features/social/hooks';
import { SocialColors, formatNaira, normalizeHandle, CASHTAG_REGEX } from '@/features/social/constants/social.constants';
import { sanitizeMoneyInput } from '@/utils/money';

export default function RequestMoney() {
  const { handle } = useLocalSearchParams<{ handle?: string }>();
  const request = useRequestMoney();

  const [from, setFrom] = useState(handle ? String(handle) : '');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => { if (handle) setFrom(String(handle)); }, [handle]);

  const amountKobo = amount ? Math.round(parseFloat(amount) * 100) : 0;
  const validHandle = CASHTAG_REGEX.test(from);
  const canRequest = amountKobo > 0 && validHandle;

  const submit = async () => {
    if (!canRequest) return;
    try {
      await request.mutateAsync({ fromHandle: normalizeHandle(from), amountKobo, note: note.trim() || undefined });
      setDone(true);
    } catch {
      Alert.alert('Could not request', 'Please try again.');
    }
  };

  if (done) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Requested" showBack={false} />
        <View style={styles.successBody}>
          <View style={styles.successIcon}><CircleCheck size={40} color={SocialColors.ok} /></View>
          <Text style={styles.successTitle}>Request sent</Text>
          {/* The social module emits no push for a request, so this used to
              promise a notification nobody receives. Say where the other person
              actually finds it instead. */}
          <Text style={styles.successSub}>
            {normalizeHandle(from)} can pay {formatNaira(amountKobo)} from Money requests in your Social Pay.
            You’ll see it settle in your activity.
          </Text>
          <PrimaryButton label="Done" onPress={() => router.dismissAll?.() ?? goBack('/social')} style={{ marginTop: Spacing.lg }} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Request money" />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <TextInputField label="Request from" placeholder="@cashtag" autoCapitalize="none" autoCorrect={false} value={from} onChangeText={setFrom} leftIcon={<AtSign size={18} color={SocialColors.muted} />} />
        <TextInputField label="Amount" placeholder="0" keyboardType="decimal-pad" maxLength={13} value={amount} onChangeText={(t) => setAmount(sanitizeMoneyInput(t))} />
        <TextInputField label="Note (optional)" placeholder="What's it for?" value={note} onChangeText={setNote} maxLength={80} />

        <View style={styles.infoCard}>
          <Text style={styles.infoText}>
            A request asks the other person for money — it moves nothing until
            they pay it from their Money requests. You can only request for yourself.
          </Text>
        </View>

        <PrimaryButton label={amountKobo > 0 ? `Request ${formatNaira(amountKobo)}` : 'Request'} onPress={submit} disabled={!canRequest} loading={request.isPending} style={{ marginTop: Spacing.sm }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  scroll: { padding: Spacing.containerMargin, gap: Spacing.md },
  infoCard: { backgroundColor: SocialColors.surfaceAlt, borderRadius: Radius.md, padding: Spacing.md },
  infoText: { ...Typography.bodySm, color: SocialColors.muted },
  successBody: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xl, gap: Spacing.xs },
  successIcon: { width: 80, height: 80, borderRadius: Radius.full, backgroundColor: SocialColors.okBg, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.md },
  successTitle: { ...Typography.headlineMd, color: Colors.onSurface },
  successSub: { ...Typography.bodyMd, color: SocialColors.muted, textAlign: 'center' },
});
