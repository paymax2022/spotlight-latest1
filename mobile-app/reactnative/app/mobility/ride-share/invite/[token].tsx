import React from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Users, Clock, MapPin } from 'lucide-react-native';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import MobilityEdgeState from '@/features/mobility/components/MobilityEdgeState';
import PrimaryButton from '@/components/PrimaryButton';
import { formatNaira } from '@/features/mobility/utils/mobilityFormatters';
import { errKind } from '@/features/mobility/utils/errKind';
import { POOLING_ENABLED } from '@/features/mobility/constants/mobility.constants';
import { mapQuote, toPoolError, isPoolJoinable } from '@/features/mobility/api/pooling.api';
import { useInviteResolve } from '@/features/mobility/hooks/usePooling';

/**
 * The app half of an invitation.
 *
 * `POST /pools/:id/invites` builds a web link (`pooling_service.go:2041` —
 * `<WEB_APP_BASE_URL>/ride/pool/invite/<token>`), that page offers one button, and the button
 * opens `paymaxrn://mobility/ride-share/invite/<token>`. Until this file existed that URL had no
 * route: Expo matched nothing under `ride-share/` except the dynamic `[offerId]`, so a first-time
 * commuter tapped a friend's invitation and landed on the router's unmatched-route screen. The
 * web page can show the ride but cannot take a seat — joining needs
 * `POST /pools/:id/join` with a bearer a stranger's browser does not have — so this screen is
 * the only place the invitation can become a ride.
 *
 * What it does, in order:
 *   1. Resolve the token through the AUTHENTICATED rail (`useInviteResolve` →
 *      GET /mobility/pool-invites/:token, mounted at `ride_pooling_routes.go:106`). The web page
 *      used the anonymous sibling; here the caller is signed in, and the answer they need is the
 *      one that carries the quote. A signed-out visitor never reaches this file — the root auth
 *      guard (`app/_layout.tsx`) sends them to sign-in with `returnTo` set to this path, and
 *      `currentPathForReturn()` preserves it across a cold boot.
 *   2. Show what was offered: coarse origin, seats, deadline, the price of the next seat. Nothing
 *      else. `pool.originArea` is the only location the projection carries, and the payload's
 *      coordinates, `quote.checksum` and other riders' identities are deliberately not rendered.
 *   3. Hand off to the screen that can actually join, carrying the pool id, the token and the
 *      `state_version` this read returned. `v` is not decoration: `[offerId]` otherwise takes its
 *      version from the discovery feed, and an invited pool is not necessarily in that feed
 *      (discovery is separately flagged, and the pool may be outside the reader's radius).
 *
 * The refusal copy is per-cause because the causes are different facts for the reader. Go
 * collapses every dead invite onto POOL_INVITE_INVALID / 410 (`pool_handler_test.go:80`) but
 * puts the reason in the sentence — `inviteWhy` returns "expired", "withdrawn" or "already used"
 * (`pooling_service.go:2283-2295`) — and `toPoolError` keeps that message verbatim, so the screen
 * prints the server's reason and adds what to do about it, instead of guessing "invalid".
 */
export default function RideShareInviteScreen() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  const q = useInviteResolve(token);

  if (!POOLING_ENABLED) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Shared ride invite" onBack={() => router.back()} />
        <StateView
          kind="empty"
          title="Shared rides aren't available here yet"
          message="This invitation can't be opened because ride sharing is switched off on this deployment. Nothing about your friend's ride has changed."
        />
      </SafeAreaView>
    );
  }

  if (!token) {
    // A link whose path carried no token is a broken link, not an expired invitation —
    // telling the reader to ask for a new one would be right, but "the link is incomplete"
    // is what they can actually report back.
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Shared ride invite" onBack={() => router.back()} />
        <StateView
          kind="empty"
          title="That link is incomplete"
          message="The invitation opened without its reference, so there is nothing to look up. Copy the full link from your friend's message, or ask them to send it again."
          actionLabel="Browse shared rides"
          onAction={() => router.replace('/mobility/ride-share')}
        />
      </SafeAreaView>
    );
  }

  if (q.isPending) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Shared ride invite" onBack={() => router.back()} />
        <StateView kind="loading" title="Checking your invitation…" />
      </SafeAreaView>
    );
  }

  if (q.isError) {
    const e = toPoolError(q.error);
    const gone = e.code === 'POOL_INVITE_INVALID';
    const notFound = e.code === 'POOL_NOT_FOUND';
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Shared ride invite" onBack={() => router.back()} />
        {gone || notFound ? (
          <StateView
            kind="empty"
            icon="Hourglass"
            title={gone ? 'This invitation is gone' : 'That ride is no longer here'}
            // The server sentence is the useful part: "expired", "already used" and "withdrawn"
            // each point at a different thing to ask for, and only the reader's friend can supply it.
            message={
              gone
                ? `${cap(firstLine(e.message))} Invitation links are only shown once and stop working when the ride's join window closes. Ask them to send you a fresh one, or to add you from the ride's share screen.`
                : 'The trip this invitation was for has been completed or cancelled. Nothing was charged to you.'
            }
            actionLabel="Browse shared rides"
            onAction={() => router.replace('/mobility/ride-share')}
            secondaryActionLabel="Try again"
            onSecondaryAction={() => void q.refetch()}
          />
        ) : e.code === 'POOL_NOT_AUTHORIZED' ? (
          <StateView
            kind="error"
            icon="ShieldAlert"
            title="This invitation isn't for this account"
            message="The ride exists, but the seat was offered to someone else. Sign in with the account it was sent to, or ask your friend to invite you again."
          />
        ) : errKind(q.error) === 'offline' ? (
          <MobilityEdgeState kind="offline" actionLabel="Try again" onAction={() => void q.refetch()} />
        ) : (
          <MobilityEdgeState
            kind="serviceUnavailable"
            title="We couldn't open this invitation"
            message={`${firstLine(e.message)} Nothing has been charged and no seat has been taken — check again in a moment.`}
            actionLabel="Try again"
            onAction={() => void q.refetch()}
          />
        )}
      </SafeAreaView>
    );
  }

  const { pool, invite } = q.data!;
  // `unwrap` casts; it does not validate (api/carhire.api.ts:34 shape — `res.data?.data ??
  // res.data`), so a 200 that carries no pool arrives here as a resolved query. Destructuring it
  // would throw and take the screen down with it, on the one journey where the reader has no
  // other way to find the ride. This is the same branch the web landing page has.
  if (!pool) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Shared ride invite" onBack={() => router.back()} />
        <StateView
          kind="empty"
          title="The invitation opened, but the ride did not come through"
          message="Nothing has been charged and no seat has been taken. Try again, and ask your friend to send the link fresh if it keeps happening."
          actionLabel="Try again"
          onAction={() => void q.refetch()}
        />
      </SafeAreaView>
    );
  }

  const quote = pool.quote ? mapQuote(pool.quote) : null;
  // The next seat's price, exactly as the discovery feed derives it: the last row of
  // `joinerDueKobo` is the amount a further joiner would owe, and the solo reference is the
  // fallback the server itself offers. Zero/negative renders no price line rather than "₦0.00",
  // because a free seat on a paid rail means the manifest did not price one.
  const seatKobo = quote?.joinerDueKobo[quote.joinerDueKobo.length - 1] ?? quote?.soloReferenceKobo ?? 0;
  const seatsLeft = Math.max(pool.seatsTotal - pool.seatsTaken, 0);
  const joinable = isPoolJoinable(pool);
  const deadline = pool.joinDeadlineAt ? new Date(pool.joinDeadlineAt) : null;
  // `invite.expiresAt` is the token's own life, which the join window can outlive or be outlived
  // by. Whichever comes first is the honest "you have until", and an unparseable date is omitted.
  const closesAt = earliest(deadline, invite?.expiresAt ? new Date(invite.expiresAt) : null);

  const openOffer = () =>
    router.replace({
      pathname: '/mobility/ride-share/[offerId]',
      params: { offerId: pool.id, token, v: String(pool.stateVersion) },
    } as never);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="You're invited" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text style={styles.headline}>Someone wants to share their ride with you</Text>

        {pool.originArea ? (
          <View style={styles.metaRow}>
            <MapPin size={14} color={Colors.onSurfaceVariant} />
            <Text style={styles.metaText}>Leaving from {pool.originArea}</Text>
          </View>
        ) : null}

        <View style={styles.metaRow}>
          <Users size={14} color={Colors.onSurfaceVariant} />
          <Text style={styles.metaText}>
            {seatsLeft} of {pool.seatsTotal} shared seats still open
          </Text>
        </View>

        {closesAt ? (
          <View style={styles.metaRow}>
            <Clock size={14} color={Colors.onSurfaceVariant} />
            <Text style={styles.metaText}>
              Your invitation closes {closesAt.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })}
            </Text>
          </View>
        ) : null}

        {seatKobo > 0 ? (
          <View style={styles.priceBlock}>
            <Text style={styles.price}>{formatNaira(seatKobo)}</Text>
            <Text style={styles.priceNote}>
              your share of this ride, from its manifest. You pick your own stops on the next
              screen, and nothing is charged until the trip completes.
            </Text>
          </View>
        ) : null}

        {joinable ? (
          <PrimaryButton label="Continue to this ride" onPress={openOffer} />
        ) : (
          <StateView
            kind="empty"
            compact
            hideIcon
            title={pool.seatsTotal - pool.seatsTaken <= 0 ? 'Every seat is taken' : 'This ride is no longer open for joining'}
            message={
              pool.seatsTotal - pool.seatsTaken <= 0
                ? 'The shared seats went to other commuters. Your invitation is still good for a later ride — ask your friend to send a new one.'
                : `The organiser has moved this ride past the point where seats can be added${pool.state ? ` (${label(pool.state)})` : ''}. Nothing was charged to you.`
            }
            actionLabel="Browse shared rides"
            onAction={() => router.replace('/mobility/ride-share')}
          />
        )}

        <Text style={styles.privacy}>
          The exact pickup and drop-off points, and the other riders on this trip, are only
          visible once you have joined.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

/** `that invitation is expired` → `That invitation is expired`. */
function cap(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/**
 * The Go error can carry a stack-ish tail in `message` when the rejection came from somewhere
 * other than the handler body (`toPoolError` falls back to `Error.message`). One line is what a
 * commuter should read; the rest is noise, and it is never a sentence we wrote.
 */
function firstLine(s?: string): string {
  return (s ?? '').split('\n')[0].trim();
}

function earliest(a: Date | null, b: Date | null): Date | null {
  const valid = (d: Date | null): d is Date => !!d && !Number.isNaN(d.getTime());
  if (valid(a) && valid(b)) return a.getTime() <= b.getTime() ? a : b;
  if (valid(a)) return a;
  if (valid(b)) return b;
  return null;
}

/** A pool state, in commuter words. An unrecognised value says nothing rather than echoing the token. */
function label(state: string): string {
  switch (state) {
    case 'CONFIRMED': return 'the organiser has confirmed the ride';
    case 'IN_TRIP': return 'the ride is already under way';
    case 'SETTLED': return 'the ride has finished';
    case 'CANCELLED': return 'the ride was cancelled';
    default: return '';
  }
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  body: { padding: Spacing.containerMargin, gap: Spacing.sm },
  headline: { ...Typography.titleMd, color: Colors.onSurface, marginBottom: Spacing.xs },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  metaText: { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  priceBlock: { marginTop: Spacing.sm, marginBottom: Spacing.md },
  price: { ...Typography.headlineMd, color: Colors.primary },
  priceNote: { ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: 4 },
  privacy: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.md, textAlign: 'center' },
});
