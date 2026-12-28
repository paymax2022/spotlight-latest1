import CreditCard from 'lucide-react-native/icons/credit-card';
import ShieldAlert from 'lucide-react-native/icons/shield-exclamation-point';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import Wallet from 'lucide-react-native/icons/wallet';
import X from 'lucide-react-native/icons/x';
import React from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';

import { Colors } from '@/constants/tokens';
import type { PurchaseController } from './usePurchasePayment';
// Shared formatter. This screen carried its own copy with minimumFractionDigits:0,
// which trimmed the trailing zero — ₦13,645.20 rendered as "₦13,645.2" on the very
// screen where the customer authorises the charge, disagreeing with the checkout
// summary behind it. src/utils/money.ts exists precisely so amounts cannot drift.
import { formatNaira } from '@/utils/money';

// Shared checkout sheet: lets the user pay a purchase from their wallet balance
// OR directly via card (Paystack). Drop it once near a module's pay button and
// drive it with usePurchasePayment().
export default function PaymentSheet({ controller }: { controller: PurchaseController<any> }) {
  const { visible, phase, error, request, walletKobo, walletLoading, spendBlock, pay, submitPin, close, GatewaySheet } = controller;
  // Local PIN entry state, cleared whenever we leave the PIN step.
  const [pin, setPin] = React.useState('');
  React.useEffect(() => { if (phase !== 'pin') setPin(''); }, [phase]);
  if (!request) return null;

  const amount = request.amountKobo;
  const walletCovers = walletKobo >= amount;
  // 'confirming' waits on the top-up webhook and 'initializing' opens the
  // server-side transaction — both must block dismissal, or the sheet can close
  // mid-flight and strand a paid-for purchase the user thinks failed.
  // 'checking' resolves the KYC spend allowance before either rail starts.
  const busy = phase === 'awaiting' || phase === 'charging'
    || phase === 'initializing' || phase === 'confirming' || phase === 'checking';
  // When the caller preselected a method, this screen already chose how to pay —
  // don't show the in-sheet chooser; just surface progress (and retry on error).
  const preselected = !!request.method;

  const phaseLabel: Record<string, string> = {
    checking: 'Checking your limits…',
    initializing: 'Preparing secure payment…',
    awaiting: 'Opening secure payment…',
    confirming: 'Confirming your payment…',
    charging: 'Finalising your order…',
  };

  return (
  <>
    <Modal visible={visible} transparent animationType="slide" onRequestClose={busy ? undefined : close}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.handleRow}>
            <Text style={styles.title}>{request.title ?? 'Choose how to pay'}</Text>
            {!busy && (
              <Pressable onPress={close} hitSlop={10}>
                <X size={22} color={Colors.onSurfaceVariant} />
              </Pressable>
            )}
          </View>

          <Text style={styles.amount}>{formatNaira(amount)}</Text>

          {phase === 'blocked' && spendBlock ? (
            /* The caller's KYC tier will not permit this spend on ANY rail, so the
               payment options are replaced rather than dimmed — offering a card
               charge here would take the customer's money for an order the server
               is going to refuse. */
            <View style={styles.blockWrap}>
              <View style={styles.blockIcon}>
                <ShieldAlert size={26} color={Colors.error} strokeWidth={2} />
              </View>
              <Text style={styles.blockTitle}>
                {spendBlock.reason === 'wallet_disabled' ? 'Verification needed' : "Daily limit reached"}
              </Text>
              <Text style={styles.blockBody}>{spendBlock.message}</Text>
              <View style={styles.actionRow}>
                <Pressable
                  style={[styles.actionBtn, styles.retryBtn]}
                  onPress={() => { close(); router.push('/kyc'); }}
                >
                  <Text style={styles.retryText} numberOfLines={1}>
                    {spendBlock.reason === 'wallet_disabled' ? 'Verify my account' : 'Raise my limit'}
                  </Text>
                </Pressable>
                <Pressable style={[styles.actionBtn, styles.cancelBtn]} onPress={close}>
                  <Text style={styles.cancelText}>Not now</Text>
                </Pressable>
              </View>
            </View>
          ) : phase === 'pin' ? (
            <View style={styles.pinWrap}>
              <View style={styles.pinHeadRow}>
                <ShieldCheck size={16} color={Colors.primary} strokeWidth={2.2} />
                <Text style={styles.pinLabel}>Enter your 4-digit transaction PIN</Text>
              </View>
              <TextInput
                style={styles.pinInput}
                value={pin}
                onChangeText={(t) => setPin(t.replace(/\D/g, '').slice(0, 4))}
                keyboardType="number-pad"
                secureTextEntry
                maxLength={4}
                placeholder="••••"
                placeholderTextColor={Colors.onSurfaceVariant}
                autoFocus
                accessibilityLabel="Transaction PIN"
              />
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <Pressable
                style={[styles.pinBtn, pin.length !== 4 && styles.pinBtnDim]}
                disabled={pin.length !== 4}
                onPress={() => submitPin(pin)}
              >
                <Text style={styles.pinBtnText}>Confirm &amp; pay {formatNaira(amount)}</Text>
              </Pressable>
              <Text style={styles.secure}>Your PIN authorises this wallet debit.</Text>
            </View>
          ) : busy ? (
            <View style={styles.busy}>
              <ActivityIndicator color={Colors.primary} />
              <Text style={styles.busyText}>{phaseLabel[phase] ?? 'Processing…'}</Text>
              {phase === 'awaiting' && (
                <Text style={styles.hint}>Return to the app after paying — we’ll confirm automatically.</Text>
              )}
            </View>
          ) : preselected ? (
            <View style={styles.busy}>
              {phase === 'error' ? (
                <>
                  <Text style={styles.error}>{error ?? 'Payment failed. Please try again.'}</Text>
                  <View style={styles.actionRow}>
                    <Pressable style={[styles.actionBtn, styles.retryBtn]} onPress={() => pay(request.method!)}>
                      <Text style={styles.retryText}>Try again</Text>
                    </Pressable>
                    <Pressable style={[styles.actionBtn, styles.cancelBtn]} onPress={close}>
                      <Text style={styles.cancelText}>Cancel</Text>
                    </Pressable>
                  </View>
                </>
              ) : (
                <ActivityIndicator color={Colors.primary} />
              )}
            </View>
          ) : (
            <>
              {/* Pay with wallet */}
              <Pressable
                style={[styles.option, !walletCovers && styles.optionDim]}
                onPress={() => walletCovers && pay('wallet')}
                disabled={!walletCovers}
              >
                <View style={styles.optIcon}><Wallet size={22} color={Colors.primary} /></View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.optTitle}>Pay with wallet</Text>
                  <Text style={styles.optSub}>
                    {walletLoading ? 'Checking balance…' : `Balance: ${formatNaira(walletKobo)}`}
                    {!walletLoading && !walletCovers ? '  •  insufficient' : ''}
                  </Text>
                </View>
              </Pressable>

              {/* Pay with card / transfer via the Paystack gateway SDK */}
              <Pressable style={styles.option} onPress={() => pay('card')}>
                <View style={styles.optIcon}><CreditCard size={22} color={Colors.primary} /></View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.optTitle}>Pay with Card / Transfer</Text>
                  <Text style={styles.optSub}>Card, bank transfer or USSD via Paystack</Text>
                </View>
              </Pressable>

              {error ? <Text style={styles.error}>{error}</Text> : null}
              <Text style={styles.secure}>Payments are processed securely. Amounts are in Naira.</Text>
            </>
          )}
        </View>
      </View>
    </Modal>
    {/* Paystack gateway host — native shows the checkout WebView; web renders nothing. */}
    <GatewaySheet />
  </>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(11,28,48,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: Colors.surfaceContainerLowest,
    borderTopLeftRadius: 24, borderTopRightRadius: 24,
    padding: 20, paddingBottom: 32, gap: 12,
  },
  handleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 17, fontWeight: '700', color: Colors.onSurface },
  amount: { fontSize: 30, fontWeight: '800', color: Colors.primary, marginBottom: 4 },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    borderWidth: 1, borderColor: Colors.outlineVariant, borderRadius: 16,
    padding: 16, backgroundColor: Colors.surfaceContainerLow,
  },
  optionDim: { opacity: 0.55 },
  optIcon: {
    width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.surfaceContainerHigh,
  },
  optTitle: { fontSize: 15, fontWeight: '700', color: Colors.onSurface },
  optSub: { fontSize: 13, color: Colors.onSurfaceVariant, marginTop: 2 },
  busy: { alignItems: 'center', gap: 10, paddingVertical: 28 },
  busyText: { fontSize: 15, fontWeight: '600', color: Colors.onSurface },
  // alignSelf stretch: both parents (busy / blockWrap) centre their children, which
  // otherwise shrinks this row to its intrinsic width and leaves the two flex:1
  // buttons too narrow for their labels.
  actionRow: { flexDirection: 'row', gap: 12, marginTop: 8, alignSelf: 'stretch' },
  actionBtn: { flex: 1, borderRadius: 14, paddingVertical: 14, alignItems: 'center' },
  retryBtn: { backgroundColor: Colors.primary },
  retryText: { fontSize: 15, fontWeight: '700', color: Colors.surfaceContainerLowest },
  cancelBtn: { borderWidth: 1, borderColor: Colors.outlineVariant, backgroundColor: Colors.surfaceContainerLow },
  cancelText: { fontSize: 15, fontWeight: '700', color: Colors.onSurface },
  hint: { fontSize: 13, color: Colors.onSurfaceVariant, textAlign: 'center', paddingHorizontal: 12 },
  error: { color: Colors.error, fontSize: 13, marginTop: 4 },
  secure: { fontSize: 12, color: Colors.onSurfaceVariant, textAlign: 'center', marginTop: 4 },
  blockWrap: { alignItems: 'center', gap: 10, paddingVertical: 16 },
  blockIcon: {
    width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.surfaceContainerHigh,
  },
  blockTitle: { fontSize: 16, fontWeight: '700', color: Colors.onSurface },
  blockBody: { fontSize: 14, color: Colors.onSurfaceVariant, textAlign: 'center', paddingHorizontal: 8, lineHeight: 20 },
  pinWrap: { gap: 12, paddingTop: 4 },
  pinHeadRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pinLabel: { fontSize: 14, fontWeight: '600', color: Colors.onSurface },
  pinInput: {
    borderWidth: 1.5, borderColor: Colors.outlineVariant, borderRadius: 14,
    paddingVertical: 14, paddingHorizontal: 16, fontSize: 24, letterSpacing: 12,
    textAlign: 'center', color: Colors.onSurface, backgroundColor: Colors.surfaceContainerLow,
  },
  pinBtn: { backgroundColor: Colors.primary, borderRadius: 14, paddingVertical: 16, alignItems: 'center' },
  pinBtnDim: { opacity: 0.5 },
  pinBtnText: { fontSize: 15, fontWeight: '700', color: Colors.surfaceContainerLowest },
});
