import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import BadgeCheck from 'lucide-react-native/icons/badge-check';
import Banknote from 'lucide-react-native/icons/banknote';
import Building2 from 'lucide-react-native/icons/building-complex';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Info from 'lucide-react-native/icons/info';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import User from 'lucide-react-native/icons/user';
import React, { useEffect, useMemo, useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import SegmentedControl from '@/components/SegmentedControl';
import TextInputField from '@/components/TextInputField';
import PrimaryButton from '@/components/PrimaryButton';
import StateView from '@/components/StateView';
import TopUpWalletButton from '@/components/TopUpWalletButton';
import { HomeMenuButton } from '@/components/HomeMenu';

import {
  resolvePaymaxRecipient,
  initiateWalletTransfer,
  calculateTransferFee,
} from '@/api/transfers.api';
import { fetchBeneficiaries } from '@/api/beneficiaries.api';
import { recipientAddressLine } from './recipientDisplay';
import { getWallet } from '@/api/wallet.api';
import type { TransferRecipient, WalletTransfer, Beneficiary } from '@/types/wallet';

import { formatNaira, nairaStringToKobo } from '@/utils/money';
import { getErrorMessage } from '@/utils/errorMapper';
import { Colors } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1, shadow2 } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';

import BankPicker from './components/BankPicker';
import AmountInput from './components/AmountInput';
import PinSheet from './components/PinSheet';
import TransferReceipt from './components/TransferReceipt';
import { kycBlockFor, type KycBlock } from './kycBlock';
import { useKycStepUp } from '@/features/kycverify/useKycStepUp';
import {
  useBanks,
  usePinStatus,
  useResolveAccount,
  useCreatePin,
  useWalletToBankTransfer,
  useBankToBankTransfer,
} from './hooks';
import { walletBankFee, bankToBankFee } from './api';
import type { TransferType, ResolvedAccount, TransferReceiptData } from './types';

const SEGMENTS: { value: TransferType; label: string }[] = [
  { value: 'wallet_wallet', label: 'Wallet 2 Wallet' },
  { value: 'wallet_bank', label: 'Wallet 2 Bank' },
];

type Step = 'form' | 'review' | 'success';

// Minimum transferable amount (kobo) — ₦1.
const MIN_TRANSFER_KOBO = 100;

/**
 * The transfer routes answer 403 `pin_not_set` when the caller has no PIN. The
 * cached pin-status can be stale — a PIN created on another device, or a mock
 * store left over from local development — which leaves the sheet asking for
 * digits the server says cannot exist. Match on the code, not the wording.
 */
function isPinNotSet(err: unknown): boolean {
  return (err as { response?: { data?: { code?: unknown } } })?.response?.data?.code === 'pin_not_set';
}

interface BankAccountState {
  bankCode: string;
  bankName: string;
  accountNumber: string;
  resolved: ResolvedAccount | null;
}

const emptyAccount: BankAccountState = { bankCode: '', bankName: '', accountNumber: '', resolved: null };

export default function TransferScreen() {
  const [type, setType] = useState<TransferType>('wallet_wallet');
  const [step, setStep] = useState<Step>('form');
  const [amount, setAmount] = useState('');
  const [narration, setNarration] = useState('');
  const [saveBeneficiary, setSaveBeneficiary] = useState(false);

  // wallet → wallet
  const [recipient, setRecipient] = useState('');
  const [resolvedRecipient, setResolvedRecipient] = useState<TransferRecipient | null>(null);

  // bank flows
  const [dest, setDest] = useState<BankAccountState>(emptyAccount);
  const [source, setSource] = useState<BankAccountState>(emptyAccount); // bank → bank only

  // PIN gate
  const [pinSheet, setPinSheet] = useState<null | 'create' | 'verify'>(null);
  const [pinError, setPinError] = useState<string | null>(null);
  // Server said the caller has no PIN, so no sheet can succeed until one exists.
  const [pinNotSet, setPinNotSet] = useState(false);
  // A refusal that needs a KYC verification rather than another digit. The
  // message and its call-to-action are one piece of state on purpose: setting
  // them separately would let the sheet render a KYC button under an
  // "Incorrect PIN." Use showPinError() for every PIN-sheet message.
  const [kycBlock, setKycBlock] = useState<KycBlock | null>(null);
  const showPinError = (message: string | null, kyc: KycBlock | null = null) => {
    setPinError(message);
    setKycBlock(kyc);
  };

  // receipt
  const [receipt, setReceipt] = useState<TransferReceiptData | null>(null);

  const amountKobo = useMemo(() => nairaStringToKobo(amount), [amount]);

  const banksQuery = useBanks();
  const pinStatusQuery = usePinStatus();
  const queryClient = useQueryClient();
  // Tier 1 is what switches the wallet on, so a refusal offers exactly the step-up
  // that clears it — and remembers this screen to come back to. Same gate the
  // checkout sheet uses (src/components/PaymentActionScreen.tsx). Lazy because
  // this screen only ever calls `open()`: reading the tier here would put a
  // network call in front of a member who is mid-transfer, for an answer the
  // button does not use.
  const kycStepUp = useKycStepUp(1, { lazy: true });
  const walletQuery = useQuery({ queryKey: ['wallet', 'balance'], queryFn: getWallet, staleTime: 30_000 });
  const beneficiariesQuery = useQuery({
    queryKey: ['beneficiaries'],
    queryFn: fetchBeneficiaries,
    staleTime: 60_000,
  });

  const bankOptions = useMemo(
    () => (banksQuery.data ?? []).map((b) => ({ label: b.name, value: b.code })),
    [banksQuery.data],
  );

  const resolveAccountMut = useResolveAccount();
  const createPinMut = useCreatePin();
  const walletBankMut = useWalletToBankTransfer();
  const bankBankMut = useBankToBankTransfer();

  const feeKobo = useMemo(() => {
    if (type === 'wallet_wallet') return calculateTransferFee(amountKobo);
    if (type === 'wallet_bank') return walletBankFee(amountKobo);
    return bankToBankFee(amountKobo);
  }, [type, amountKobo]);

  const balanceKobo = (walletQuery.data?.balance ?? 0) * 100; // wallet.balance is naira major units

  // The NGN wallet is active on account creation, so there is NO KYC/tier gate on a
  // basic send. The single hard rule: (amount + fee) must not exceed the wallet
  // bank→bank funds from an external source account and is exempt. The backend stays
  // authoritative (ledger insufficient-funds → 402); this blocks it earlier + clearer.
  const totalDebitKobo = amountKobo + feeKobo;
  const usesWallet = type === 'wallet_wallet' || type === 'wallet_bank';
  const walletGuard = useMemo(() => {
    if (!usesWallet || amountKobo < MIN_TRANSFER_KOBO) return { blocked: false, reason: null as string | null };
    if (walletQuery.isSuccess && totalDebitKobo > balanceKobo) {
      return {
        blocked: true,
        reason: `Insufficient wallet balance — you need ${formatNaira(totalDebitKobo)} (incl. fee) but have ${formatNaira(balanceKobo)}.`,
      };
    }
    return { blocked: false, reason: null as string | null };
  }, [usesWallet, amountKobo, totalDebitKobo, balanceKobo, walletQuery.isSuccess]);

  const switchType = (next: TransferType) => {
    setType(next);
    setStep('form');
    setAmount('');
    setNarration('');
    setSaveBeneficiary(false);
    setRecipient('');
    setResolvedRecipient(null);
    setDest(emptyAccount);
    setSource(emptyAccount);
    setReceipt(null);
    setPinNotSet(false);
    showPinError(null);
  };

  const resolveRecipientMut = useMutation({
    mutationFn: () => resolvePaymaxRecipient(recipient.trim()),
    onSuccess: (data) => {
      setResolvedRecipient(data);
      setStep('review');
    },
  });

  // A `pin_not_set` failure cannot be fixed by typing another PIN, so stop
  // asking for one: close the sheet and offer to create it. Every other failure
  // stays where it is, under the dots.
  const handleTransferError = (e: unknown) => {
    if (isPinNotSet(e)) {
      setPinSheet(null);
      showPinError(null);
      setPinNotSet(true);
      return;
    }
    // A tier refusal is the one failure the sheet must not return to the keypad
    // for: the PIN was correct, the wallet is simply switched off until KYC. Stay
    // open, say why, and put the verification one tap away.
    const kyc = kycBlockFor(e);
    if (kyc) {
      showPinError(kyc.message, kyc);
      return;
    }
    showPinError(getErrorMessage(e));
  };

  const walletTransferMut = useMutation({
    mutationFn: (pin: string) =>
      initiateWalletTransfer({
        recipientIdentifier: recipient.trim(),
        amountKobo,
        narration: narration.trim() || undefined,
        // WAL-001: this parameter used to be named `_pin` and was never
        // forwarded — the PinSheet above collected and "verified" a PIN that
        // the actual transfer request then silently discarded.
        pin,
      }),
    onSuccess: (data: WalletTransfer) => {
      setPinSheet(null);
      setReceipt({
        reference: data.reference,
        amountKobo: data.amountKobo,
        feeKobo: data.feeKobo,
        totalKobo: data.totalDebitKobo || data.amountKobo + data.feeKobo,
        destinationName: data.receiverDisplayName || (resolvedRecipient?.displayName ?? 'Spotlight user'),
        destinationDetail: resolvedRecipient ? recipientAddressLine(resolvedRecipient) : undefined,
        sourceLabel: 'Wallet',
        status: data.status === 'successful' ? 'successful' : data.status,
        createdAt: data.createdAt,
      });
      setStep('success');
    },
    onError: handleTransferError,
  });

  useEffect(() => {
    if (type === 'wallet_wallet') return;
    if (!dest.bankCode || !/^\d{10}$/.test(dest.accountNumber)) {
      setDest((d) => (d.resolved ? { ...d, resolved: null } : d));
      return;
    }
    const handle = setTimeout(() => {
      resolveAccountMut.mutate(
        { bankCode: dest.bankCode, accountNumber: dest.accountNumber },
        { onSuccess: (r) => setDest((d) => ({ ...d, resolved: r })) },
      );
    }, 500);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, dest.bankCode, dest.accountNumber]);

  const resolveSourceMut = useResolveAccount();
  useEffect(() => {
    if (type !== 'bank_bank') return;
    if (!source.bankCode || !/^\d{10}$/.test(source.accountNumber)) {
      setSource((s) => (s.resolved ? { ...s, resolved: null } : s));
      return;
    }
    const handle = setTimeout(() => {
      resolveSourceMut.mutate(
        { bankCode: source.bankCode, accountNumber: source.accountNumber },
        { onSuccess: (r) => setSource((s) => ({ ...s, resolved: r })) },
      );
    }, 500);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, source.bankCode, source.accountNumber]);

  const canReview = useMemo(() => {
    if (amountKobo < 100) return false;
    if (walletGuard.blocked) return false; // insufficient wallet balance (amount + fee)
    if (type === 'wallet_wallet') return recipient.trim().length > 0;
    if (type === 'wallet_bank') return !!dest.resolved;
    return !!dest.resolved && !!source.resolved;
  }, [type, amountKobo, recipient, dest.resolved, source.resolved, walletGuard.blocked]);

  const goToReview = () => {
    if (type === 'wallet_wallet') {
      resolveRecipientMut.mutate();
      return;
    }
    setStep('review');
  };

  const beginAuthorise = () => {
    showPinError(null);
    const hasPin = pinStatusQuery.data?.hasPin ?? false;
    setPinSheet(hasPin ? 'verify' : 'create');
  };

  // push, not replace: the set-PIN screen sits on top of this one, so its
  // goBack() lifts it again and the review step — amount, recipient, fee — is
  // still here waiting. The shared pin-status query key refills `hasPin` too.
  const goToPinSetup = () => {
    setPinNotSet(false);
    router.push('/security/set-pin?mode=manage');
    // The transfer's 403 is authoritative, so correct the shared cache the
    // set-PIN screen reads: otherwise a stale `hasPin: true` makes it demand a
    // current PIN the user does not have, and every wrong guess counts toward
    // the lockout. Pushed first so the root PIN gate sees the new route.
    queryClient.setQueryData(['transfers', 'pin-status'], { hasPin: false });
  };

  // The button on the refusal itself. Closes the sheet before navigating: a Modal
  // left mounted across a route change lingers on Android, and PaymentSheet.tsx
  // already pairs `close()` with its KYC push for the same reason.
  const goToKycVerify = () => {
    setPinSheet(null);
    showPinError(null);
    kycStepUp.open();
  };

  const submitTransfer = (pin: string) => {
    showPinError(null);
    // Defense-in-depth: re-assert amount + balance at authorise time so no state
    // manipulation between review and confirm can push through an invalid/over-balance
    // transfer. The backend re-validates fail-closed regardless.
    if (!Number.isInteger(amountKobo) || amountKobo < MIN_TRANSFER_KOBO) {
      showPinError('Enter a valid amount to continue.');
      return;
    }
    if (usesWallet && walletQuery.isSuccess && totalDebitKobo > balanceKobo) {
      showPinError('Insufficient wallet balance for this transfer.');
      return;
    }
    if (type === 'wallet_wallet') {
      walletTransferMut.mutate(pin);
      return;
    }
    if (type === 'wallet_bank' && dest.resolved) {
      walletBankMut.mutate(
        {
          bankCode: dest.bankCode,
          bankName: dest.bankName,
          accountNumber: dest.accountNumber,
          accountName: dest.resolved.accountName,
          amountKobo,
          narration: narration.trim() || undefined,
          saveBeneficiary,
          pin,
        },
        {
          onSuccess: (r) => { setPinSheet(null); setReceipt(r); setStep('success'); },
          onError: handleTransferError,
        },
      );
      return;
    }
    if (type === 'bank_bank' && dest.resolved && source.resolved) {
      bankBankMut.mutate(
        {
          source: {
            bankCode: source.bankCode,
            bankName: source.bankName,
            accountNumber: source.accountNumber,
            accountName: source.resolved.accountName,
          },
          destination: {
            bankCode: dest.bankCode,
            bankName: dest.bankName,
            accountNumber: dest.accountNumber,
            accountName: dest.resolved.accountName,
          },
          amountKobo,
          narration: narration.trim() || undefined,
          saveBeneficiary,
          pin,
        },
        {
          onSuccess: (r) => { setPinSheet(null); setReceipt(r); setStep('success'); },
          onError: handleTransferError,
        },
      );
    }
  };

  // After a successful create, immediately treat as verified and run transfer.
  const handlePinSubmit = (pin: string) => {
    if (pinSheet === 'create') {
      createPinMut.mutate(pin, {
        onSuccess: () => { void pinStatusQuery.refetch(); submitTransfer(pin); },
        onError: (e) => showPinError(getErrorMessage(e)),
      });
      return;
    }
    submitTransfer(pin);
  };

  const transferPending =
    walletTransferMut.isPending || walletBankMut.isPending || bankBankMut.isPending || createPinMut.isPending;

  const resetAll = () => switchType(type);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.topBar}>
        <Pressable onPress={() => (step === 'form' ? router.back() : setStep('form'))} style={styles.iconButton}>
          <ArrowLeft size={22} color={Colors.primary} strokeWidth={2.2} />
        </Pressable>
        <Text style={styles.topTitle}>Send Money</Text>
        {/* Inline mounting registers this header, which suppresses HomeMenuHost's
            floating ☰ — otherwise it lands at 52pt, under this 64pt bar. */}
        <HomeMenuButton />
      </View>

      {step === 'form' && (
        <View style={styles.segmentWrap}>
          <SegmentedControl options={SEGMENTS} value={type} onChange={switchType} />
        </View>
      )}

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        {step === 'success' && receipt ? (
          <TransferReceipt receipt={receipt} onDone={resetAll} />
        ) : (
          <>
            <Hero />

            {step === 'form' ? (
              <FormStep
                type={type}
                amount={amount}
                onAmount={setAmount}
                feeKobo={feeKobo}
                balanceKobo={type !== 'bank_bank' ? balanceKobo : undefined}
                recipient={recipient}
                onRecipient={setRecipient}
                narration={narration}
                onNarration={setNarration}
                bankOptions={bankOptions}
                banksLoading={banksQuery.isLoading}
                dest={dest}
                onDest={setDest}
                source={source}
                onSource={setSource}
                destResolving={resolveAccountMut.isPending}
                sourceResolving={resolveSourceMut.isPending}
                beneficiaries={beneficiariesQuery.data ?? []}
                onPickBeneficiary={(b) =>
                  setDest({
                    bankCode: b.bankCode,
                    bankName: b.bankName,
                    accountNumber: '',
                    resolved: { accountName: b.accountName, accountNumber: '', bankCode: b.bankCode },
                  })
                }
              />
            ) : (
              <ReviewStep
                type={type}
                amountKobo={amountKobo}
                feeKobo={feeKobo}
                narration={narration}
                resolvedRecipient={resolvedRecipient}
                dest={dest}
                source={source}
                saveBeneficiary={saveBeneficiary}
                onToggleSave={setSaveBeneficiary}
              />
            )}
          </>
        )}
      </ScrollView>

      {/* Sticky CTA */}
      {step !== 'success' && (
        <View style={styles.footer}>
          {/* The same guard disables Continue, so the sentence alone is a dead end.
              /wallet/add funds the wallet both wallet segments debit, and the shared
              pill keeps the wording identical to every other shortfall surface. */}
          {step === 'form' && walletGuard.reason ? (
            <>
              <Text style={styles.guardError}>{walletGuard.reason}</Text>
              <TopUpWalletButton style={styles.guardTopUp} />
            </>
          ) : null}
          {step === 'form' ? (
            <PrimaryButton
              label={resolveRecipientMut.isPending ? 'Looking up…' : 'Continue'}
              onPress={goToReview}
              loading={resolveRecipientMut.isPending}
              disabled={!canReview}
            />
          ) : pinNotSet ? (
            <>
              <Text style={styles.pinNotSetNote}>
                You haven’t set a transaction PIN yet. Set one now — you’ll come straight back here to finish this transfer.
              </Text>
              <PrimaryButton label="Set transaction PIN" onPress={goToPinSetup} />
            </>
          ) : (
            <PrimaryButton
              label={transferPending ? 'Processing…' : 'Confirm with PIN'}
              onPress={beginAuthorise}
              loading={transferPending}
            />
          )}
        </View>
      )}

      {resolveRecipientMut.isError && step === 'form' && (
        <Text style={styles.bottomError}>{getErrorMessage(resolveRecipientMut.error)}</Text>
      )}

      <PinSheet
        visible={pinSheet !== null}
        mode={pinSheet === 'create' ? 'create' : 'verify'}
        loading={transferPending}
        error={pinError}
        action={kycBlock ? { label: kycBlock.label, onPress: goToKycVerify } : null}
        onSubmit={handlePinSubmit}
        onClose={() => { setPinSheet(null); showPinError(null); }}
      />
    </SafeAreaView>
  );
}

const HERO_BANNER_URI =
  'https://res.cloudinary.com/paymax/image/upload/v1793144002/Effortless_money_transfers_in_modern_Lagos_fa37uu.png';

function Hero() {
  return (
    <Image
      source={{ uri: HERO_BANNER_URI }}
      style={[styles.heroBanner, shadow2]}
      resizeMode="cover"
      accessibilityLabel="Nigerian professional trades crypto with ease"
    />
  );
}

function FormStep(props: {
  type: TransferType;
  amount: string;
  onAmount: (v: string) => void;
  feeKobo: number;
  balanceKobo?: number;
  recipient: string;
  onRecipient: (v: string) => void;
  narration: string;
  onNarration: (v: string) => void;
  bankOptions: { label: string; value: string }[];
  banksLoading: boolean;
  dest: BankAccountState;
  onDest: (s: BankAccountState) => void;
  source: BankAccountState;
  onSource: (s: BankAccountState) => void;
  destResolving: boolean;
  sourceResolving: boolean;
  beneficiaries: Beneficiary[];
  onPickBeneficiary: (b: Beneficiary) => void;
}) {
  const {
    type, amount, onAmount, feeKobo, balanceKobo, recipient, onRecipient, narration, onNarration,
    bankOptions, banksLoading, dest, onDest, source, onSource, destResolving, sourceResolving,
    beneficiaries, onPickBeneficiary,
  } = props;

  return (
    <View style={[styles.card, shadow1]}>
      {type === 'wallet_wallet' && (
        <>
          <TextInputField
            label="Recipient Wallet"
            placeholder="@cashtag, phone, or email"
            value={recipient}
            onChangeText={onRecipient}
            autoCapitalize="none"
          />
        </>
      )}

      {type === 'bank_bank' && (
        <View style={styles.payinNote}>
          <Info size={14} color={Colors.onWarning} strokeWidth={2.2} />
          <Text style={styles.payinText}>
            You'll be asked to fund this transfer from your source bank (a secure pay-in step) before we disburse to the destination.
          </Text>
        </View>
      )}

      {type === 'bank_bank' && (
        <>
          <Text style={styles.sectionTitle}>Source account (pay-in)</Text>
          <BankPicker
            label="Source bank"
            value={source.bankCode}
            options={bankOptions}
            loading={banksLoading}
            onChange={(value, opt) => onSource({ ...source, bankCode: value, bankName: opt.label, resolved: null })}
          />
          <TextInputField
            label="Source account number"
            placeholder="10-digit NUBAN"
            value={source.accountNumber}
            onChangeText={(v) => onSource({ ...source, accountNumber: v.replace(/\D/g, '').slice(0, 10) })}
            keyboardType="number-pad"
            maxLength={10}
          />
          <ResolveHint resolving={sourceResolving} name={source.resolved?.accountName} />
          <View style={styles.spacer} />
        </>
      )}

      {(type === 'wallet_bank' || type === 'bank_bank') && (
        <>
          {type === 'wallet_bank' && beneficiaries.length > 0 && (
            <SavedBeneficiaries items={beneficiaries} onPick={onPickBeneficiary} />
          )}

          <Text style={styles.sectionTitle}>{type === 'bank_bank' ? 'Destination account' : 'Recipient bank'}</Text>
          <BankPicker
            label="Destination bank"
            value={dest.bankCode}
            options={bankOptions}
            loading={banksLoading}
            onChange={(value, opt) => onDest({ ...dest, bankCode: value, bankName: opt.label, resolved: null })}
          />
          <TextInputField
            label="Account number"
            placeholder="10-digit NUBAN"
            value={dest.accountNumber}
            onChangeText={(v) => onDest({ ...dest, accountNumber: v.replace(/\D/g, '').slice(0, 10) })}
            keyboardType="number-pad"
            maxLength={10}
          />
          <ResolveHint resolving={destResolving} name={dest.resolved?.accountName} />
        </>
      )}

      <View style={styles.spacer} />
      <AmountInput
        value={amount}
        onChange={onAmount}
        feeKobo={feeKobo}
        balanceKobo={balanceKobo}
      />

      <TextInputField
        label="Narration (optional)"
        placeholder="e.g. Rent, lunch money"
        value={narration}
        onChangeText={onNarration}
        maxLength={100}
      />
    </View>
  );
}

function ResolveHint({ resolving, name }: { resolving: boolean; name?: string }) {
  if (resolving) {
    return (
      <View style={styles.resolveRow}>
        <StateView kind="loading" message="Verifying account…" compact />
      </View>
    );
  }
  if (name) {
    return (
      <View style={styles.resolvedRow}>
        <BadgeCheck size={16} color={Colors.teal} strokeWidth={2.2} />
        <Text style={styles.resolvedName}>{name}</Text>
      </View>
    );
  }
  return null;
}

function SavedBeneficiaries({ items, onPick }: { items: Beneficiary[]; onPick: (b: Beneficiary) => void }) {
  return (
    <View style={styles.savedBlock}>
      <Text style={styles.savedTitle}>Saved accounts</Text>
      {items.slice(0, 4).map((b) => (
        <Pressable key={b.id} onPress={() => onPick(b)} style={styles.savedRow}>
          <View style={styles.savedIcon}>
            <Building2 size={18} color={Colors.primary} strokeWidth={2.2} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.savedName}>{b.nickname ?? b.accountName}</Text>
            <Text style={styles.savedSub}>{b.bankName} • •••• {b.accountNumberLast4}</Text>
          </View>
          <ChevronRight size={16} color={Colors.onSurfaceVariant} strokeWidth={2} />
        </Pressable>
      ))}
      <View style={styles.spacer} />
    </View>
  );
}

function ReviewStep(props: {
  type: TransferType;
  amountKobo: number;
  feeKobo: number;
  narration: string;
  resolvedRecipient: TransferRecipient | null;
  dest: BankAccountState;
  source: BankAccountState;
  saveBeneficiary: boolean;
  onToggleSave: (v: boolean) => void;
}) {
  const { type, amountKobo, feeKobo, narration, resolvedRecipient, dest, source, saveBeneficiary, onToggleSave } = props;

  const destName =
    type === 'wallet_wallet' ? resolvedRecipient?.displayName ?? 'Spotlight user' : dest.resolved?.accountName ?? '';
  const destDetail =
    type === 'wallet_wallet'
      ? (resolvedRecipient ? recipientAddressLine(resolvedRecipient) : undefined)
      : `${dest.bankName} • •••• ${dest.accountNumber.slice(-4)}`;

  return (
    <View style={[styles.card, shadow1]}>
      <Text style={styles.sectionTitle}>Review transfer</Text>

      {type === 'bank_bank' && source.resolved && (
        <>
          <PartyRow
            icon="source"
            label="Pay in from"
            name={source.resolved.accountName}
            detail={`${source.bankName} • •••• ${source.accountNumber.slice(-4)}`}
          />
          <View style={styles.divider} />
        </>
      )}

      <PartyRow icon="dest" label="Sending to" name={destName} detail={destDetail} />

      <View style={styles.divider} />

      <Breakdown amountKobo={amountKobo} feeKobo={feeKobo} />

      {narration.trim().length > 0 && (
        <>
          <View style={styles.divider} />
          <View style={styles.kvRow}>
            <Text style={styles.kvKey}>Narration</Text>
            <Text style={styles.kvVal} numberOfLines={2}>{narration.trim()}</Text>
          </View>
        </>
      )}

      {type !== 'wallet_wallet' && (
        <View style={styles.saveRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.saveLabel}>Save as beneficiary</Text>
            <Text style={styles.saveSub}>Re-use this account next time</Text>
          </View>
          <Switch
            value={saveBeneficiary}
            onValueChange={onToggleSave}
            trackColor={{ true: Colors.primary, false: Colors.outlineVariant }}
            thumbColor={Colors.onPrimary}
          />
        </View>
      )}

      {type === 'bank_bank' && (
        <View style={styles.payinNote}>
          <Info size={14} color={Colors.onWarning} strokeWidth={2.2} />
          <Text style={styles.payinText}>
            Funds are collected from your source bank, then disbursed to the destination via our payments provider.
          </Text>
        </View>
      )}

      <View style={styles.secureRow}>
        <ShieldCheck size={14} color={Colors.teal} strokeWidth={2.2} />
        <Text style={styles.secureText}>You'll authorise this with your transaction PIN.</Text>
      </View>
    </View>
  );
}

function PartyRow({ icon, label, name, detail }: { icon: 'source' | 'dest'; label: string; name: string; detail?: string }) {
  return (
    <View style={styles.partyRow}>
      <View style={styles.partyAvatar}>
        {icon === 'dest' ? (
          <User size={20} color={Colors.primary} strokeWidth={2.2} />
        ) : (
          <Building2 size={20} color={Colors.primary} strokeWidth={2.2} />
        )}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.partyLabel}>{label}</Text>
        <Text style={styles.partyName}>{name}</Text>
        {detail ? <Text style={styles.partySub}>{detail}</Text> : null}
      </View>
    </View>
  );
}

function Breakdown({ amountKobo, feeKobo }: { amountKobo: number; feeKobo: number }) {
  return (
    <View style={{ gap: Spacing.sm }}>
      <View style={styles.kvRow}>
        <Text style={styles.kvKey}>Amount</Text>
        <Text style={styles.kvVal}>{formatNaira(amountKobo)}</Text>
      </View>
      <View style={styles.kvRow}>
        <Text style={styles.kvKey}>Fee</Text>
        <Text style={[styles.kvVal, feeKobo === 0 && { color: Colors.teal }]}>
          {feeKobo === 0 ? 'Free' : formatNaira(feeKobo)}
        </Text>
      </View>
      <View style={[styles.kvRow, styles.totalRow]}>
        <Text style={styles.totalKey}>Total</Text>
        <Text style={styles.totalVal}>{formatNaira(amountKobo + feeKobo)}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  topBar: {
    height: 64,
    paddingHorizontal: Spacing.containerMargin,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(248,249,255,0.92)',
    borderBottomWidth: 1,
    borderBottomColor: Colors.surfaceContainerHigh,
  },
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.surfaceContainerLow,
  },
  topTitle: { ...Typography.titleLg, color: Colors.primary },
  segmentWrap: { paddingVertical: Spacing.md, backgroundColor: Colors.background },
  content: {
    paddingHorizontal: Spacing.containerMargin,
    paddingTop: Spacing.sm,
    paddingBottom: Platform.OS === 'ios' ? 140 : 120,
  },
  heroBanner: { width: '100%', aspectRatio: 2, borderRadius: Radius.lg, marginBottom: Spacing.md },
  hero: {
    minHeight: 132,
    borderRadius: Radius.xl,
    padding: Spacing.cardPadding,
    flexDirection: 'row',
    gap: Spacing.md,
    marginBottom: Spacing.lg,
    overflow: 'hidden',
  },
  heroIcon: {
    width: 52,
    height: 52,
    borderRadius: Radius.lg,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroEyebrow: { ...Typography.labelSm, color: Colors.inverseOnSurface, opacity: 0.9 },
  heroTitle: { ...Typography.headlineMd, color: Colors.onPrimary, marginTop: 2 },
  heroSubtitle: { ...Typography.bodySm, color: Colors.inverseOnSurface, marginTop: 2 },
  card: {
    backgroundColor: Colors.surfaceContainerLowest,
    borderRadius: Radius.xl,
    padding: Spacing.cardPadding,
    borderWidth: 1,
    borderColor: Colors.surfaceContainerHigh,
    marginBottom: Spacing.lg,
  },
  sectionTitle: { ...Typography.titleMd, color: Colors.onSurface, marginBottom: Spacing.sm },
  spacer: { height: Spacing.sm },
  // resolve hint
  resolveRow: { marginTop: -Spacing.sm, marginBottom: Spacing.sm, alignItems: 'flex-start' },
  resolvedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    marginTop: -Spacing.sm,
    marginBottom: Spacing.md,
    backgroundColor: Colors.iconBgTeal,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.md,
  },
  resolvedName: { ...Typography.labelMd, color: Colors.onSurface },
  // pay-in note
  payinNote: {
    flexDirection: 'row',
    gap: Spacing.xs,
    alignItems: 'flex-start',
    backgroundColor: Colors.iconBgGold,
    borderRadius: Radius.md,
    padding: Spacing.md,
    marginBottom: Spacing.md,
  },
  payinText: { ...Typography.bodySm, color: Colors.onWarning, flex: 1 },
  // saved beneficiaries
  savedBlock: { marginBottom: Spacing.sm },
  savedTitle: { ...Typography.labelMd, color: Colors.onSurfaceVariant, marginBottom: Spacing.xs },
  savedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingVertical: Spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: Colors.surfaceContainerLow,
  },
  savedIcon: {
    width: 38,
    height: 38,
    borderRadius: Radius.md,
    backgroundColor: Colors.iconBgPurple,
    alignItems: 'center',
    justifyContent: 'center',
  },
  savedName: { ...Typography.labelMd, color: Colors.onSurface },
  savedSub: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: 1 },
  // review
  partyRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xs },
  partyAvatar: {
    width: 42,
    height: 42,
    borderRadius: Radius.full,
    backgroundColor: Colors.iconBgPurple,
    alignItems: 'center',
    justifyContent: 'center',
  },
  partyLabel: { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  partyName: { ...Typography.titleMd, color: Colors.onSurface },
  partySub: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: 1 },
  divider: { height: 1, backgroundColor: Colors.surfaceContainerHigh, marginVertical: Spacing.md },
  kvRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.md },
  kvKey: { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  kvVal: { ...Typography.labelMd, color: Colors.onSurface, flexShrink: 1, textAlign: 'right' },
  totalRow: { paddingTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.surfaceContainerHigh, marginTop: Spacing.xs },
  totalKey: { ...Typography.labelMd, color: Colors.onSurface },
  totalVal: { ...Typography.titleMd, color: Colors.primary },
  saveRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.md },
  saveLabel: { ...Typography.labelMd, color: Colors.onSurface },
  saveSub: { ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: 2 },
  secureRow: {
    flexDirection: 'row',
    gap: Spacing.xs,
    alignItems: 'center',
    backgroundColor: Colors.surfaceContainerLow,
    borderRadius: Radius.md,
    padding: Spacing.sm,
    marginTop: Spacing.md,
  },
  secureText: { ...Typography.bodySm, color: Colors.onSurfaceVariant, flex: 1 },
  // footer
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: Spacing.containerMargin,
    paddingTop: Spacing.md,
    // The services tab bar sits under this CTA and already clears the home
    // indicator, so the old 32pt iOS-only inset just left a gap above it.
    paddingBottom: Spacing.md,
    backgroundColor: 'rgba(248,249,255,0.96)',
    borderTopWidth: 1,
    borderTopColor: Colors.surfaceContainerHigh,
  },
  bottomError: {
    ...Typography.labelSm,
    color: Colors.error,
    textAlign: 'center',
    paddingHorizontal: Spacing.containerMargin,
    paddingBottom: Spacing.sm,
  },
  guardError: {
    ...Typography.labelSm,
    color: Colors.error,
    textAlign: 'center',
    marginBottom: Spacing.sm,
    lineHeight: 18,
  },
  // The pill is `alignSelf: 'flex-start'` by default (it sits under a left-aligned
  // sentence on the other surfaces); this footer centres its content.
  guardTopUp: { alignSelf: 'center', marginBottom: Spacing.sm },
  pinNotSetNote: {
    ...Typography.labelSm,
    color: Colors.onSurfaceVariant,
    textAlign: 'center',
    marginBottom: Spacing.sm,
    lineHeight: 18,
  },
});
