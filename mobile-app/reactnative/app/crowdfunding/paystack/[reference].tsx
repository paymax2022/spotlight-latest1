import React from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import CardDirectStatusScreen from '@/features/mobility/components/CardDirectStatusScreen';
import { getContributionPaystackStatus } from '@/features/crowdfunding/api/crowdfunding.api';
import { CF_REFERENCE_RE } from '@/features/crowdfunding/api/cardCheckout';

// Resolver for a card-direct (Paystack-funded, no wallet, no KYC-tier gate)
// campaign contribution. All behaviour lives in CardDirectStatusScreen; this file
// only says which rail it is and where a confirmed donation goes.
//
// One segment is enough here, unlike estate dues: the status route is scoped to
// the CONTRIBUTOR (Go compares the intent's owner to the token's user id), not to
// the campaign. `campaignId` rides along as a query param purely so the
// thank-you/receipt screen — which lives under /crowdfunding/contribute/[id]/… —
// can be reached. A deep link without it still works; it lands on the
// contribution detail screen instead.
//
// Confirmation arrives either from the shared Paystack webhook (which routes on the
// "cfcontrib-" prefix BEFORE its wallet-topup fallback) or from this screen's own
// polling read, which self-heals — Paystack cannot webhook localhost, and a payer
// who closes the tab mid-charge still has to be able to find out what happened.
export default function ContributionPaystackIntentScreen() {
  const { reference, campaignId } = useLocalSearchParams<{ reference: string; campaignId?: string }>();
  const qc = useQueryClient();

  const campaign = campaignId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(campaignId)
    ? campaignId
    : undefined;

  if (!reference || !CF_REFERENCE_RE.test(reference)) {
    // A malformed reference cannot be polled at all. Say so instead of leaving the
    // donor on a permanently PROCESSING card after a charge that may have landed.
    return (
      <CardDirectStatusScreen
        reference={reference}
        queryKey="crowdfunding"
        fetchStatus={() => Promise.reject(new Error('missing or malformed reference'))}
        onConfirmed={() => {}}
        noun="contribution"
        processingText="This payment link is incomplete."
        homeRoute="/crowdfunding/contributions"
      />
    );
  }

  return (
    <CardDirectStatusScreen
      reference={reference}
      queryKey="crowdfunding"
      fetchStatus={(ref) => getContributionPaystackStatus(ref)}
      onConfirmed={(status) => {
        // The donation is real now: refresh the campaign (raised/goal moved, and a
        // goal reached changes the page the donor is about to land on) and their own
        // contribution list.
        qc.invalidateQueries({ queryKey: ['crowdfunding'] });
        const id = status.contributionId ?? '';
        if (campaign && id) {
          router.replace(`/crowdfunding/contribute/${campaign}/success?reference=${encodeURIComponent(id)}` as never);
        } else if (id) {
          router.replace(`/crowdfunding/contributions/${encodeURIComponent(id)}` as never);
        } else {
          // Confirmed with no contribution id is a server contradiction; keep the
          // donor on the status card rather than sending them to a screen with no
          // receipt to show.
          router.replace('/crowdfunding/contributions' as never);
        }
      }}
      noun="contribution"
      processingText="Confirming your payment with Paystack and recording it against the campaign. This may take a few moments."
      homeRoute={campaign ? `/crowdfunding/campaign/${campaign}` : '/crowdfunding/contributions'}
    />
  );
}
