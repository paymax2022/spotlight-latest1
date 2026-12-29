import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import ReceiptText from 'lucide-react-native/icons/receipt-text';
import Wallet from 'lucide-react-native/icons/wallet';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import { formatNaira } from '@/utils/money';

interface Props {
  /** Whole amount the merchant pays, kobo. */
  priceKobo: number;
  /**
   * Spotlight's share carved OUT of priceKobo, kobo. Omit it when the read does not return a split —
   * the quote rails give a total and CAC's own cost, and inventing a platform figure here would put
   * a number on the member's bill that the ledger does not hold. The receipt always has it.
   */
  platformFeeKobo?: number;
  /** Rail name from the server's price row, so the label is the admin's wording, not ours. */
  label?: string;
  /** Wallet balance in kobo. Omit to hide the affordability line entirely. */
  walletKobo?: number;
  /**
   * CAC's own stated charge for this job, kobo, when the rail reports one (annual returns and an
   * LLC receipt do). It is NOT one of the two ledger legs: the debit is always the rate card's
   * total split into the CAC credit and the platform share, so this renders as a separate,
   * clearly-labelled figure rather than being folded into the breakdown.
   */
  cacStatedKobo?: number;
  /** True while the price is still being read — never show a stale amount as the bill. */
  loading?: boolean;
  /** Replaces the affordability line when the rail cannot be bought as priced. */
  note?: string;
}

/**
 * The money card for every registry rail.
 *
 * POLARITY IS THE POINT. priceKobo is the whole bill and platformFeeKobo is a slice OF it, so
 * this renders one total plus an "includes" line. Two rows added to a third total would overstate
 * a ₦20,000 business-name registration as ₦37,000 and is the mistake this component exists to
 * prevent on every new screen.
 *
 * Amounts come from the caller's read of the price table, never from a constant: an admin edit in
 * the registry-pricing console must land here on the next render.
 */
export function FeeBreakdown({ priceKobo, platformFeeKobo, label, walletKobo, cacStatedKobo, loading, note }: Props) {
  const cacKobo = platformFeeKobo == null ? 0 : Math.max(0, priceKobo - platformFeeKobo);
  const affordable = walletKobo == null || walletKobo >= priceKobo;

  return (
    <View style={[styles.card, shadow1]}>
      <View style={styles.head}>
        <ReceiptText size={18} color={Colors.primary} strokeWidth={2} />
        <Text style={styles.headTitle}>{label ?? 'Amount payable'}</Text>
      </View>

      {loading ? (
        <Text style={styles.loading}>Loading the live price…</Text>
      ) : (
        <>
          <Text style={styles.total}>{formatNaira(priceKobo)}</Text>
          <View style={styles.rows}>
            <Row k="You pay" v={formatNaira(priceKobo)} strong />
            {platformFeeKobo != null ? (
              <>
                <Row k="Includes Spotlight platform fee" v={formatNaira(platformFeeKobo)} />
                <Row k="Passed to CAC for the filing" v={formatNaira(cacKobo)} />
              </>
            ) : null}
          </View>
          {cacStatedKobo != null ? (
            <Text style={styles.stated}>
              CAC's own charge for these returns is {formatNaira(cacStatedKobo)}; the amount you pay
              is our published rate for the rail, not a mark-up of that figure.
            </Text>
          ) : null}
        </>
      )}

      {note ? <Text style={styles.note}>{note}</Text> : null}

      {walletKobo != null && !loading ? (
        <View style={[styles.wallet, affordable ? styles.walletOk : styles.walletBad]}>
          <Wallet size={15} color={affordable ? Colors.onSurfaceVariant : Colors.error} strokeWidth={2} />
          <Text style={affordable ? styles.walletText : styles.walletError}>
            {affordable
              ? `Wallet balance ${formatNaira(walletKobo)} — the debit is taken at submission.`
              : `Wallet balance ${formatNaira(walletKobo)} is short of ${formatNaira(priceKobo)}. Top up to continue.`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function Row({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowKey}>{k}</Text>
      <Text style={[styles.rowVal, strong && styles.rowValStrong]}>{v}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card:        { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  head:        { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.xs },
  headTitle:   { ...Typography.labelMd, color: Colors.onSurface },
  loading:     { ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: Spacing.xs },
  total:       { ...Typography.titleLg, color: Colors.onSurface, marginTop: Spacing.xs, marginBottom: Spacing.sm },
  rows:        { gap: Spacing.xs },
  row:         { flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.md },
  rowKey:      { ...Typography.bodySm, color: Colors.onSurfaceVariant, flexShrink: 1 },
  rowVal:      { ...Typography.labelSm, color: Colors.onSurface },
  rowValStrong:{ ...Typography.labelMd, color: Colors.onSurface },
  note:        { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.sm, lineHeight: 18 },
  stated:      { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.sm, lineHeight: 17 },
  wallet:      { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.xs, marginTop: Spacing.md, paddingTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.surfaceContainerHigh },
  walletOk:    {},
  walletBad:   { borderTopColor: Colors.error },
  walletText:  { ...Typography.labelSm, color: Colors.onSurfaceVariant, flex: 1, lineHeight: 17 },
  walletError: { ...Typography.labelSm, color: Colors.error, flex: 1, lineHeight: 17 },
});
