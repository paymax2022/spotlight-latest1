// Behaviour: a commuter can REACH shared rides by tapping, and cannot reach them
// at all on a plane where pooling is not mounted. Run with npm run test:mobility
//
// Why this file exists. The audit found the rider pooling feed unreachable: the
// only strings `mobility/ride-share` appears in, outside that folder itself, are
// the invite screen's own fallbacks, so the hub (`app/mobility/index.tsx`) had no
// route into discovery or the offer screen. Everything the rider journey does —
// browse pools, take a seat, get invited — was reachable only from a deep link a
// friend sent, which answers a different question than "can I share this ride?".
//
// These are source guards, the convention in this folder: they pin the wiring, not
// a render. What they must catch is a regression of reachability (the tile removed,
// pointed at a screen that does not exist, or turned into a greyed "Soon" row that
// leads to a 404 on a plane whose backend mounts nothing — `ride_pooling_routes.go:57-59`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url).slice(0, fileURLToPath(import.meta.url).lastIndexOf('/'));
const appRoot = join(here, '..', '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(appRoot, rel), 'utf8');

const MODES = 'src/features/mobility/constants/modes.constants.ts';
const FLAGS = 'src/features/mobility/constants/mobility.constants.ts';
const HUB = 'app/mobility/index.tsx';
const FEED = 'app/mobility/ride-share/index.tsx';
const LAYOUT = 'app/mobility/_layout.tsx';

const tileLine = (src: string) => src.split('\n').find((l) => l.includes("id: 'pool'")) ?? '';

test('the mobility hub offers shared rides as a way to move', () => {
  const src = read(MODES);
  assert.match(src, /POOLING_MODE_TILE/, 'the registry owns the pooling entry');
  assert.ok(tileLine(src), 'no tile with id "pool" in MODE_TILES');
  assert.match(tileLine(src), /route:\s*'\/mobility\/ride-share'/, 'the tile targets the pooling feed route');
  // The hub renders the registry rather than a duplicated hard-coded list, so a
  // tile added here cannot silently fail to appear.
  assert.match(read(HUB), /MODE_TILES\.map\(/, 'the hub must render the registry');
  assert.match(read(HUB), /ModeTileRow/, 'the hub renders mode rows, not a bespoke card');
});

test('with pooling off the tile is absent, not a dead "Soon" row', () => {
  const src = read(MODES);
  // Conditional spread: the entry does not exist in the array when the client
  // mirror is off. `enabled: false` would render the "Soon" affordance
  // (ModeTileRow, app/mobility/index.tsx:243), which promises a later release for
  // a module that is simply not deployed on this plane.
  assert.match(src, /\.\.\.\(POOLING_ENABLED \? \[POOLING_MODE_TILE\] : \[\]\)/, 'the tile must be spread on POOLING_ENABLED');
  assert.match(tileLine(src), /enabled:\s*true/, 'a visible tile is a live tile');
  // The mirror itself fails closed — an unset env var must not open this UI.
  assert.match(read(FLAGS), /EXPO_PUBLIC_POOLING_ENABLED\s*\?\?\s*'false'/);
});

test('the route the tile declares resolves to a screen Expo actually registers', () => {
  const route = tileLine(read(MODES)).match(/route:\s*'([^']+)'/)?.[1] ?? '';
  assert.ok(route, 'the pooling tile carries a route');
  // A router path maps onto the `app/` directory: /mobility/ride-share is
  // app/mobility/ride-share, which Expo resolves as `<seg>.tsx` or `<seg>/index.tsx`.
  const rel = 'app/' + route.replace(/^\//, '');
  // Expo resolves a directory route either as `<rel>.tsx` or `<rel>/index.tsx`.
  const asFile = existsSync(join(appRoot, `${rel}.tsx`));
  const asIndex = existsSync(join(appRoot, rel, 'index.tsx'));
  assert.ok(asFile || asIndex, `nothing resolves ${route} under app/`);
  // Expo Router only navigates to a declared Stack.Screen.
  assert.match(read(LAYOUT), /name="ride-share\/index"/, 'the feed screen is not registered in the group layout');
});

test('the entry point promises a journey, never a price', () => {
  const line = tileLine(read(MODES));
  assert.ok(!/₦|kobo|naira/i.test(line), 'a tile must not state a fare or a saving — the manifest prices the seat');
  const label = line.match(/label:\s*'([^']+)'/)?.[1] ?? '';
  const desc = line.match(/description:\s*'([^']+)'/)?.[1] ?? '';
  assert.ok(label.length > 0 && label.length <= 20, `label too long for a mode row: "${label}"`);
  assert.match((desc + ' ' + label).toLowerCase(), /share|split/, 'the row says what it is in the words a commuter uses');
});

test('the feed still guards its own flag, so the tile cannot bypass it', () => {
  // Reachability must not become a hole: entering the feed on a plane where the
  // backend mounts nothing has to read as "not available here", not as an error.
  const src = read(FEED);
  assert.match(src, /import \{[^}]*POOLING_ENABLED[^}]*\} from/, 'the feed reads the client mirror');
  assert.match(src, /if \(!POOLING_ENABLED\) \{/, 'the feed bails before rendering pools');
});
