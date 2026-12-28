import React from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';

import StateView from '@/components/StateView';
import CallRoom from '@/features/calls/CallRoom';
import { parseCallRoute } from '@/features/calls/route';

// One screen for every free call in the app: /call/<module>/<id>?mode=voice|video.
// The module and id are validated before anything is posted, so an unknown module
// never reaches the network and never opens an empty room.
export default function CallRoute() {
  const p = useLocalSearchParams<{ module?: string; id?: string; mode?: string; peer?: string; back?: string }>();
  const target = parseCallRoute({ module: p.module, id: p.id }, { mode: p.mode });

  if (!target) {
    return (
      <SafeAreaView style={{ flex: 1 }} edges={['top']}>
        <StateView
          kind="error"
          icon="PhoneOff"
          title="Call not available"
          message="This call does not belong to a trip, order or match this app can reach."
          actionLabel="Go back"
          onAction={() => router.back()}
        />
      </SafeAreaView>
    );
  }

  return (
    <CallRoom
      kind={target.kind}
      id={target.id}
      mode={target.mode}
      peerName={p.peer ? String(p.peer) : undefined}
      backHref={p.back ? String(p.back) : undefined}
    />
  );
}
