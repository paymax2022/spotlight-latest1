import React from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import Clock from 'lucide-react-native/icons/clock';
import MapPin from 'lucide-react-native/icons/map-pin';
import Users from 'lucide-react-native/icons/users';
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
import {
  mapQuote,
  toPoolError,
  poolJoinBlocker,
  poolRideMovedWords,
} from '@/features/mobility/api/pooling.api';
import { useInviteResolve } from '@/features/mobility/hooks/usePooling';
import type { Pool } from '@/features/mobility/types/pooling';

/**
 * The app half of an invitation.
 *
 * `POST /pools/:id/invites` builds a web link (`pooling_service.go:2078` —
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
 *   2. Show what was offered — but only what a join could still honour. Coarse origin always; seats,
 *      the countdown and the price of the next seat only while the pool is `OPEN`, because resolve
 *      authorises the invitation and not the ride (`pooling_service.go:2291` loads the pool with no
 *      state guard), so a ride that has been confirmed, boarded, finished or called off arrives here
 *      as a 200 with its numbers intact. Nothing else: `pool.originArea` is the only location the
 *      projection carries, and the payload's coordinates, `quote.checksum` and other riders'
 *      identities are deliberately not rendered.
 *   3. Hand off to the screen that can actually join, carrying the pool id, the token and the
 *      `state_version` this read returned. `v` is not decoration: `[offerId]` otherwise takes its
 *      version from the discovery feed, and an invited pool is not necessarily in that feed
 *      (discovery is separately flagged, and the pool may be outside the reader's radius).
 *
 * The refusal copy is per-cause because the causes are different facts for the reader. Go
 * collapses every dead invite onto POOL_INVITE_INVALID / 410 (`pool_handler_test.go:80`) but
 * puts the reason in the sentence — `inviteWhy` returns "expired", "withdrawn" or "already used"
 * (`pooling_service.go:2320-2332`) — and `toPoolError` keeps that message verbatim, so the screen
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
  // Which of the join rail's four refusals applies, from the same predicate that decides the button
  // (`pooling_service.go:263-276`). `moved` is the one that outranks everything else on this screen:
  // a CONFIRMED / IN_TRIP / SETTLED / CANCELLED pool still reports seats and a price, and until now
  // this file printed them ABOVE its own refusal, so the page argued with itself — "3 of 4 seats
  // still open, ₦2,100, nothing is charged until the trip completes … this ride is no longer open".
  // `0243dd273` made the web landing page read the ride's state first; this is the app half.
  const blocker = poolJoinBlocker(pool);
  const rideOpen = pool.state === 'OPEN';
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

        {rideOpen ? (
          <View style={styles.metaRow}>
            <Users size={14} color={Colors.onSurfaceVariant} />
            <Text style={styles.metaText}>
              {seatsLeft} of {pool.seatsTotal} shared seats still open
            </Text>
          </View>
        ) : null}

        {/* A deadline is only a promise while there is something to do before it. On a ride that has
            already left, "Your invitation closes 14 March, 08:12" reads as a countdown that can be
            waited out. */}
        {rideOpen && closesAt ? (
          <View style={styles.metaRow}>
            <Clock size={14} color={Colors.onSurfaceVariant} />
            <Text style={styles.metaText}>
              Your invitation closes {closesAt.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })}
            </Text>
          </View>
        ) : null}

        {/* The seat's price is the amount the join would reserve, so it belongs to a joinable ride
            only. `nothing is charged until the trip completes` is a true sentence about the rail and a
            wrong one about a ride that completed, or was called off, before this reader arrived. */}
        {rideOpen && seatKobo > 0 ? (
          <View style={styles.priceBlock}>
            <Text style={styles.price}>{formatNaira(seatKobo)}</Text>
            <Text style={styles.priceNote}>
              your share of this ride, from its manifest. You pick your own stops on the next
              screen, and nothing is charged until the trip completes.
            </Text>
          </View>
        ) : null}

        {blocker === null ? (
          <PrimaryButton label="Continue to this ride" onPress={openOffer} />
        ) : (
          <StateView
            kind="empty"
            compact
            hideIcon
            {...BLOCKER_COPY[blocker](pool.state)}
            onAction={
              // Each card's button has to do the thing its own sentence promises. "Check again" on a
              // driver who has not consented yet re-reads this invitation; everything else sends the
              // reader to the feed, where another ride might genuinely be open.
              blocker === 'driver' ? () => void q.refetch() : () => router.replace('/mobility/ride-share')
            }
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

/**
 * The refusal, one entry per reason `poolJoinBlocker` can return, so the screen cannot show a
 * sentence for a cause the gate did not answer with. Each one states the fact, states that no money
 * moved, and points at the thing that actually helps — which differs per case, and "ask your friend
 * for a new link" is the right advice for a spent invitation and the wrong advice for a ride that
 * simply left on time.
 *
 * `moved` no longer interpolates the state: `poolRideMovedWords` says it in words, which is rank 13's
 * rule (the old code printed `(IN_TRIP)` into a commuter's face), and it now lives with the other
 * shared pool wording instead of a fourth private copy per surface.
 */
const BLOCKER_COPY: Record<
  NonNullable<ReturnType<typeof poolJoinBlocker>>,
  (state: Pool['state']) => { title: string; message: string; actionLabel: string }
> = {
  moved: (state) => ({
    title: 'This ride is no longer open for joining',
    message: `Your invitation is real, but ${poolRideMovedWords(state)}. Nothing was charged to you — ask your friend about a later ride.`,
    actionLabel: 'Browse shared rides',
  }),
  full: () => ({
    title: 'Every seat is taken',
    message: 'The shared seats went to other commuters. Your invitation is still good for a later ride — ask your friend to send a new one.',
    actionLabel: 'Browse shared rides',
  }),
  driver: () => ({
    title: 'The driver has not agreed to share this ride yet',
    message:
      'The organiser invited you, but the driver behind this trip has still to say yes to sharing. Nothing was charged to you, and your invitation stays valid — it is worth opening again shortly.',
    actionLabel: 'Check again',
  }),
  window: () => ({
    title: 'The joining window on this ride has closed',
    message:
      'The organiser set a time after which no more seats could be added, and it has passed. Nothing was charged to you. Ask them about a later ride — this invitation cannot be used on another one.',
    actionLabel: 'Browse shared rides',
  }),
};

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
