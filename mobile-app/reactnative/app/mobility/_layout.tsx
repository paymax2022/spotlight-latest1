import { Stack } from 'expo-router';
import { Colors } from '@/constants/tokens';
import ProviderRouteGuard from '@/features/providerPortal/ProviderRouteGuard';
import { MOBILITY_PROVIDER_RULES } from '@/features/providerPortal/gate';

// Rules live in features/providerPortal/gate so the funnel contract is covered
// by node:test — /mobility/driver and the bus provider page must stay reachable
// (see the comment there for why).

export default function MobilityLayout() {
  return (
    <ProviderRouteGuard rules={MOBILITY_PROVIDER_RULES}>
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: Colors.background },
        animation: 'slide_from_right',
      }}
    >
      {/* Rider */}
      <Stack.Screen name="index" />
      <Stack.Screen name="estimate" />
      <Stack.Screen name="searching" options={{ gestureEnabled: false }} />
      <Stack.Screen name="trip/[id]" options={{ gestureEnabled: false }} />
      <Stack.Screen name="trip/[id]/pin" options={{ animation: 'slide_from_bottom', presentation: 'modal' }} />
      <Stack.Screen name="trip/[id]/rate" options={{ gestureEnabled: false }} />
      {/* Shared rides (pooling) — every route here renders nothing while
          EXPO_PUBLIC_POOLING_ENABLED is off, so an early screen is inert, not wrong. */}
      <Stack.Screen name="trip/[id]/share" options={{ gestureEnabled: false }} />
      <Stack.Screen name="ride-share/index" />
      <Stack.Screen name="ride-share/[offerId]" options={{ gestureEnabled: false }} />
      {/* The rider's own seat — the screen a join lands on and the only place their handover PIN
          renders. Registered because the join handler and the feed both route here; an unregistered
          file still resolves through expo-router's flat matcher, but the gesture back-swipe is
          deliberately off (this screen holds a live credential and a withdraw action), matching the
          sibling pooling routes. */}
      <Stack.Screen name="ride-share/seat/[tripId]" options={{ gestureEnabled: false }} />
      {/* The target of the web invite page's `paymaxrn://…/ride-share/invite/<token>` link.
          expo-router resolves by file structure, and its matcher ranks candidates by the number
          of static segments they carry (node_modules/expo-router/build/fork/
          getStateFromPath-forks.js:267 sorts `staticPartCount` descending), so `invite/<token>`
          wins over the sibling `[offerId]` — which in any case cannot match a three-segment path.
          The registration carries options; it does not order the match. */}
      <Stack.Screen name="ride-share/invite/[token]" options={{ gestureEnabled: false }} />
      <Stack.Screen name="history" />

      {/* Safety */}
      <Stack.Screen name="safety/contacts" />

      {/* Driver */}
      <Stack.Screen name="driver/index" />
      <Stack.Screen name="driver/onboarding" />
      <Stack.Screen name="driver/requests" />
      <Stack.Screen name="driver/trip/[id]" options={{ gestureEnabled: false }} />
      <Stack.Screen name="driver/pool/[id]" options={{ gestureEnabled: false }} />
      <Stack.Screen name="driver/earnings" />

      {/* Parcel delivery */}
      <Stack.Screen name="parcel/index" />
      <Stack.Screen name="parcel/describe" />
      <Stack.Screen name="parcel/[id]" options={{ gestureEnabled: false }} />
      <Stack.Screen name="parcel/[id]/rate" options={{ gestureEnabled: false }} />
      <Stack.Screen name="parcel/courier/requests" />
      <Stack.Screen name="parcel/courier/[id]" options={{ gestureEnabled: false }} />
      <Stack.Screen name="parcel/courier/earnings" />

      {/* Bus booking */}
      <Stack.Screen name="bus/index" />
      <Stack.Screen name="bus/results" />
      <Stack.Screen name="bus/seats" />
      <Stack.Screen name="bus/passenger" />
      <Stack.Screen name="bus/review" />
      <Stack.Screen name="bus/ticket/[id]" />
      <Stack.Screen name="bus/tickets" />

      {/* Bus provider marketplace */}
      <Stack.Screen name="bus/provider/index" />
      <Stack.Screen name="bus/provider/register" />
      <Stack.Screen name="bus/provider/[id]" />
      <Stack.Screen name="bus/provider/route/new" />
      <Stack.Screen name="bus/provider/route/[routeId]/schedule" />
      <Stack.Screen name="bus/provider/manifest/[scheduleId]" />

      {/* Towing */}
      <Stack.Screen name="towing/index" />
      <Stack.Screen name="towing/[id]" options={{ gestureEnabled: false }} />
      <Stack.Screen name="towing/[id]/rate" options={{ gestureEnabled: false }} />

      {/* Movers */}
      <Stack.Screen name="movers/index" />
      <Stack.Screen name="movers/[id]" options={{ gestureEnabled: false }} />
      <Stack.Screen name="movers/[id]/rate" options={{ gestureEnabled: false }} />

      {/* Car hire */}
      <Stack.Screen name="carhire/index" />
      <Stack.Screen name="carhire/gallery" options={{ presentation: 'modal' }} />
      <Stack.Screen name="carhire/[id]" options={{ gestureEnabled: false }} />

      {/* Business logistics */}
      <Stack.Screen name="business/index" />
      <Stack.Screen name="business/register" />
      <Stack.Screen name="business/create" />
      <Stack.Screen name="business/batch" />
      <Stack.Screen name="business/tracking" />
      <Stack.Screen name="business/delivery/[id]" options={{ gestureEnabled: false }} />
      <Stack.Screen name="business/invoices" />

      {/* Event transport */}
      <Stack.Screen name="events/index" />
      <Stack.Screen name="events/offer/[id]" />
      <Stack.Screen name="events/book/[id]" options={{ gestureEnabled: false }} />
      <Stack.Screen name="events/bookings" />

      {/* Scheduled trips (advance booking: ride / parcel / airport / bus) */}
      <Stack.Screen name="scheduled/index" />
      <Stack.Screen name="scheduled/new" />
      <Stack.Screen name="scheduled/[id]" options={{ gestureEnabled: false }} />
    </Stack>
    </ProviderRouteGuard>
  );
}
