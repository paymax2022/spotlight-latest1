import React from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import CardDirectStatusScreen from '@/features/mobility/components/CardDirectStatusScreen';
import { getDuesPaystackStatus } from '@/features/dues/api';
import { duesKeys } from '@/features/dues/hooks';

// Resolver for a card-direct (Paystack-funded, no wallet, no KYC-tier gate)
// estate dues payment. All behaviour lives in CardDirectStatusScreen; this file
// only says which invoice rail it is and where to go once confirmed.
//
// Both segments are needed because the Go status route is estate-scoped
// (GET /:id/dues/paystack/:reference/status) while the dues LIST the app renders
// is resident-scoped. Confirmation arrives either from the shared Paystack
// webhook or from this screen's own polling read, which self-heals (see
// paystackcheckout.Service.CheckStatus) — Paystack cannot webhook localhost.
//
// There is no per-payment screen to land on, so "confirmed" means: refresh the
// invoice list (the row must leave Pending/Overdue) and return to it.
export default function DuesPaystackIntentScreen() {
  const { estateId, reference } = useLocalSearchParams<{ estateId: string; reference: string }>();
  const qc = useQueryClient();

  if (!estateId || !reference) {
    // Without the estate id the status route cannot be built at all; send the
    // customer somewhere they can retry rather than a permanently PROCESSING card.
    return <CardDirectStatusScreen reference={reference} queryKey="estate-dues" fetchStatus={() => Promise.reject(new Error('missing estate id'))} onConfirmed={() => {}} noun="dues payment" processingText="This payment link is incomplete." homeRoute="/dues" />;
  }

  return (
    <CardDirectStatusScreen
      reference={reference}
      queryKey="estate-dues"
      fetchStatus={(ref) => getDuesPaystackStatus(estateId, ref)}
      onConfirmed={() => {
        qc.invalidateQueries({ queryKey: duesKeys.list() });
        router.replace('/dues' as never);
      }}
      noun="dues payment"
      processingText="Confirming your payment with Paystack and recording it against your invoice. This may take a few moments."
      homeRoute="/dues"
    />
  );
}
