import Send from 'lucide-react-native/icons/send';
import X from 'lucide-react-native/icons/x';
import React, { useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Modal, Pressable } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, router } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import PrimaryButton from '@/components/PrimaryButton';
import TextInputField from '@/components/TextInputField';
import TicketPass from '@/features/events/components/TicketPass';
import { useTicket, useTicketToken, useGiftTicket, useEvent } from '@/features/events/hooks';
import { EventColors, EVENTS_COMMERCE_ENABLED } from '@/features/events/constants/events.constants';

export default function TicketPassScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: t, isLoading, isError, refetch } = useTicket(id ?? '');
  const { data: gateToken } = useTicketToken(id ?? '');
  const gift = useGiftTicket(id ?? '');
  const { data: event } = useEvent(t?.event_id ?? '');

  const [showTransfer, setShowTransfer] = useState(false);
  const [cashtag, setCashtag] = useState('');
  const [err, setErr] = useState<string | null>(null);

  if (isLoading) return <Shell><StateView kind="loading" message="Loading pass…" /></Shell>;
  if (isError || !t) return <Shell><StateView kind="error" title="Couldn't load pass" message="Please try again." actionLabel="Retry" onAction={() => refetch()} /></Shell>;

  // The real, server-issued rotating token (see getTicketToken/useTicketToken) —
  // JSON-serialized so a scanner's JSON.parse round-trips it straight into the
  // shape POST /scan expects (backend/internal/credential.Token's cid/w/n/sig).
  // Empty until the first fetch resolves; TicketPass should treat that as loading.
  const qrPayload = gateToken ? JSON.stringify(gateToken) : '';
  const canTransfer = t.state === 'ISSUED';
  const tier = event?.tiers.find((x) => x.id === t.tier_id);
  // Eligibility detail (window, cancelled event, open request) is explained on
  // the request screen; here we only hide it for seats with nothing to return.
  const canAskRefund = EVENTS_COMMERCE_ENABLED && t.price_paid_kobo > 0 && t.state !== 'REFUNDED' && t.state !== 'USED';

  const doTransfer = async () => {
    setErr(null);
    const tag = cashtag.trim();
    if (!tag.startsWith('@') || tag.length < 3) { setErr('Enter a valid cashtag, e.g. @bisi'); return; }
    try {
      await gift.mutateAsync(tag);
      setShowTransfer(false);
      refetch();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Transfer failed. Please try again.');
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Ticket pass" />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <TicketPass ticket={t} event={event} tierName={tier?.name} qrPayload={qrPayload} />

        {canTransfer ? (
          <PrimaryButton
            label="Transfer / gift ticket"
            variant="secondary"
            onPress={() => { setCashtag(''); setErr(null); setShowTransfer(true); }}
            style={{ marginTop: Spacing.lg }}
          />
        ) : (
          <Text style={styles.note}>
            {t.state === 'USED' ? 'This ticket has already been used at the gate.' : 'This ticket has been transferred to another user.'}
          </Text>
        )}
        {canAskRefund ? (
          <PrimaryButton
            label="Request refund"
            variant="ghost"
            onPress={() => router.push({ pathname: '/events/refunds/request', params: { ticketId: t.id } })}
            style={{ marginTop: Spacing.sm }}
          />
        ) : null}
        <View style={{ height: Spacing.xxl }} />
      </ScrollView>

      <Modal visible={showTransfer} transparent animationType="slide" onRequestClose={() => setShowTransfer(false)}>
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>Transfer or gift</Text>
              <Pressable onPress={() => setShowTransfer(false)} hitSlop={10}><X size={22} color={EventColors.muted} /></Pressable>
            </View>
            <Text style={styles.sheetSub}>Send this ticket to another Spotlight user by cashtag. They receive it instantly; your copy is voided.</Text>
            <TextInputField
              label="Recipient cashtag"
              placeholder="@username"
              autoCapitalize="none"
              value={cashtag}
              onChangeText={setCashtag}
              leftIcon={<Send size={18} color={EventColors.muted} />}
              error={err ?? undefined}
            />
            <PrimaryButton label="Send ticket" onPress={doTransfer} loading={gift.isPending} />
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Ticket pass" />
      {children}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  scroll: { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.sm },
  note: { ...Typography.bodyMd, color: EventColors.muted, textAlign: 'center', marginTop: Spacing.lg },
  backdrop: { flex: 1, backgroundColor: 'rgba(11,28,48,0.45)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: Colors.surfaceContainerLowest, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl, padding: Spacing.lg, paddingBottom: Spacing.xl, gap: Spacing.sm },
  sheetHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sheetTitle: { ...Typography.titleLg, color: Colors.onSurface },
  sheetSub: { ...Typography.bodySm, color: EventColors.muted, marginBottom: Spacing.sm },
});
