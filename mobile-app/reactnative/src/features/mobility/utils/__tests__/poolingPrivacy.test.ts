// Behaviour: another passenger's private data never reaches a screen.
// Run with npm run test:mobility
//
// Brief §79: no screen may show another commuter's exact address, phone or PIN.
// The server projects that away today — but a client that renders `row.address`
// because the field happened to appear in a response is one backend widening away
// from a leak. So the mappers delete the forbidden keys themselves and this test
// proves they are gone even when the payload has them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quoteFor, golden } from './poolingGolden.ts';
import { mapPool, mapQuote, mapNearby, mapParticipant, toPoolShareRows } from '../poolingWire.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LEAKY_KEYS = ['pin', 'phone', 'email', 'riderId', 'address', 'pickupAddress', 'dropoffAddress', 'destAddress'];

/** A deliberately worse-than-reality response: the backend leaked everything. */
function leakyParticipant(over: Record<string, unknown> = {}) {
  return {
    id: 'p-b',
    displayName: 'Bola',
    initials: 'B',
    role: 'joiner',
    state: 'APPROVED',
    pickupM: 2000,
    dropoffM: 7000,
    travelledM: 5000,
    pickupArea: 'Yaba',
    dropoffArea: 'Surulere',
    initialKobo: 500_000,
    shareKobo: 333_333,
    bonusKobo: 100_000,
    dueKobo: 433_333,
    authorisedMaxKobo: 500_000,
    paymentMethod: 'wallet',
    joinedAt: '2026-12-21T00:00:00Z',
    ...over,
  };
}

test('a raw PIN, phone, email or address in the payload is dropped by the mapper', () => {
  const p = mapParticipant(
    leakyParticipant({
      pin: '4321',
      handoverPin: '4321',
      phone: '08012345678',
      email: 'bola@example.com',
      riderId: 'r-991',
      address: '14 Adeola Odeku St, Victoria Island',
      pickupAddress: '14 Adeola Odeku St',
      dropoffAddress: 'Flat 3, Allen Ave',
      destAddress: 'Flat 3, Allen Ave',
    }) as never,
  );
  const json = JSON.stringify(p);
  for (const key of LEAKY_KEYS) {
    assert.ok(!(key in p), `${key} survived mapping`);
  }
  assert.ok(!json.includes('4321'), 'the PIN is gone');
  assert.ok(!json.includes('08012345678'), 'the phone is gone');
  assert.ok(!json.includes('Adeola Odeku'), 'the street address is gone');
  assert.ok(!json.includes('r-991'), 'the rider id is gone');
  assert.equal(p.pickupArea, 'Yaba', 'the approximate area is kept — that is what may be shown');
});

test('a leak named differently from the list is still refused', () => {
  // The point of matching by name shape: `handoverPin` was never in FORBIDDEN_KEYS.
  const p = mapParticipant(leakyParticipant({
    handoverPin: '9876',
    pickupLat: 6.5244,
    dropoffLng: 3.3792,
    msisdn: '08099998888',
    riderId: 'r-1',
  }) as never);
  const json = JSON.stringify(p);
  assert.ok(!json.includes('9876'), 'handoverPin gone');
  assert.ok(!json.includes('6.5244'), 'raw coordinates gone — only metres-along-route stay');
  assert.ok(!json.includes('3.3792'), 'raw coordinates gone');
  assert.ok(!json.includes('08099998888'), 'msisdn gone');
  assert.ok(!json.includes('r-1'), 'riderId gone');
  assert.equal(p.pickupM, 2000, 'the projection the server allows survives');
});

test('mapping keeps every field a screen actually renders', () => {
  const p = mapParticipant(leakyParticipant() as never);
  for (const kept of [
    'id',
    'displayName',
    'initials',
    'role',
    'state',
    'pickupArea',
    'dropoffArea',
    'dueKobo',
    'shareKobo',
    'bonusKobo',
    'initialKobo',
    'authorisedMaxKobo',
    'paymentMethod',
    'joinedAt',
  ]) {
    assert.ok(kept in p, `${kept} was stripped — the roster would render a blank row`);
  }
});

test('a participant with no area labels renders an empty area, never an address', () => {
  const p = mapParticipant(leakyParticipant({
    pickupArea: undefined,
    dropoffArea: undefined,
    pickupAddress: '14 Adeola Odeku St',
  }) as never);
  assert.equal(p.pickupArea, '', 'no silent fallback to the precise location');
  assert.equal(p.dropoffArea, '');
});

test('mapping a whole quote cleans every participant and the quote itself', () => {
  const base = quoteFor(golden.quotes[2]);
  const leaked = {
    ...base,
    riderId: 'r-a',
    phone: '08012345678',
    participants: base.participants.map((x) => ({ ...x, phone: '08012345678', address: 'secret lane' })),
  };
  const q = mapQuote(leaked as never);
  assert.ok(!('phone' in q) && !('riderId' in q));
  for (const p of q.participants) {
    assert.ok(!('phone' in p) && !('address' in p), `${p.id} still leaks`);
  }
  // Money survives cleaning.
  assert.equal(q.grossKobo, base.grossKobo);
  assert.equal(q.soloReferenceKobo, base.soloReferenceKobo);
  assert.deepEqual(q.joinerDueKobo, base.joinerDueKobo);
});

test('the roster row a component receives has no free-form location slot', () => {
  const rows = toPoolShareRows({
    ...quoteFor(golden.quotes[1]),
    participants: [
      ...quoteFor(golden.quotes[1]).participants.map((p) => ({
        ...p,
        address: 'somewhere precise',
        pin: '0000',
      })),
    ],
  } as never);
  for (const row of rows) {
    const keys = Object.keys(row);
    assert.ok(!keys.some((k) => /address|pin|phone|email|riderId/i.test(k)), `row has ${keys.join(',')}`);
    assert.ok(['', 'Yaba', 'Lekki Phase 1', 'Ikeja GRA'].includes(row.area), `area is ${row.area}`);
  }
});

test('the pool read and the nearby feed are cleaned the same way', () => {
  const pool = {
    id: 'pool-1',
    tripId: 'trip-1',
    state: 'OPEN',
    seatsTotal: 4,
    seatsTaken: 1,
    capacityRaw: 4,
    capacityIncludesDriver: false,
    maxSeatsOffered: 3,
    bonusBps: 2000,
    maxDetourM: 1500,
    maxDetourS: 420,
    stateVersion: 3,
    phone: '08012345678',
    address: 'precise place',
    quote: quoteFor(golden.quotes[1]),
  };
  const mapped = mapPool(pool as never)!;
  assert.ok(!('phone' in mapped) && !('address' in mapped));
  const nearby = mapNearby({ ...pool, me: { joined: false, eligible: true } } as never);
  assert.ok(!('phone' in nearby), 'the public feed leaks nothing either');
  assert.deepEqual(nearby.me, { joined: false, eligible: true }, 'the caller’s own flags are kept');
  assert.equal(mapPool(null), null);
});

test('a mapped quote never mutates the response object it was given', () => {
  // React Query caches the raw response; cleaning in place would corrupt the cache.
  const base = quoteFor(golden.quotes[1]);
  const raw = { ...base, phone: '08012345678', participants: base.participants };
  const before = JSON.stringify(raw);
  mapQuote(raw as never);
  assert.equal(JSON.stringify(raw), before, 'the cached response is untouched');
});

test('DRV-09: a roster row shows a first name and an initial, never the commuter’s full name', () => {
  const base = quoteFor(golden.quotes[1]);
  const named = (displayName: string) =>
    toPoolShareRows({ ...base, participants: base.participants.map((p) => ({ ...p, displayName })) } as never);

  assert.equal(named('Chinedu Okafor')[0]?.name, 'Chinedu O.', 'the surname is not printed to the driver');
  assert.equal(named('Amaka')[0]?.name, 'Amaka', 'a single name survives');
  assert.equal(named('   ')[0]?.name, 'Passenger', 'an absent name gets the role word, not an empty row');
  for (const row of named('Chinedu Okechukwu Okafor')) {
    assert.ok(!row.name.includes('Okechukwu') && !row.name.includes('Okafor'), `row shows ${row.name}`);
  }
});

// The invitation screen is the first pooling surface a stranger ever sees, and it is the one
// where the temptation is strongest to "helpfully" show the route. It may not: the resolve answer
// carries the whole quote — coordinates, checksum, every other participant — because the same
// endpoint serves the signed-in organiser, and a landing page that renders any of it turns a
// one-tap link into a directory of other people's trips.
//
// Checked as literal substrings of the code (comments stripped), not as regular expressions: a
// pattern here would need to survive two escaping layers to mean ".lat", and a test that quietly
// matches prose is worse than no test — it reports a leak where there is none until someone
// weakens it, then reports nothing when there is one.
test('F-1: the invitation screen renders the coarse label and the price, and nothing else', () => {
  const here = fileURLToPath(import.meta.url).slice(0, fileURLToPath(import.meta.url).lastIndexOf('/'));
  const root = join(here, '..', '..', '..', '..', '..');
  const raw = readFileSync(join(root, 'app', 'mobility', 'ride-share', 'invite', '[token].tsx'), 'utf8');
  const code = raw
    .split('\n')
    .map((l) => l.trimStart())
    .filter((l) => !l.startsWith('//') && !l.startsWith('*') && !l.startsWith('/*'))
    .join('\n');

  // The one location field the projection is designed to show, and the price line.
  assert.ok(code.includes('pool.originArea'), 'it shows the coarse origin label');
  assert.ok(code.includes('formatNaira(seatKobo)'), 'and the next seat price, through the app formatter');

  for (const forbidden of [
    '.lat', '.lng', 'checksum', 'riderId', '.participants', 'displayName', 'initials',
    '.pickupM', '.dropoffM', '.phone', '.email', '.address',
  ]) {
    assert.ok(!code.includes(forbidden), `the invitation screen reads ${forbidden} off a payload`);
  }
}
);
