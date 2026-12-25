// Behaviour: the roster and the money card show the SERVER's allocation.
// Replay of contracts/fixtures/ride-pooling-golden.json — run with
//   npm run test:mobility
//
// 20 allocations (9 named quotes + 11 matrix cases), every kobo integer on the
// screen asserted equal to the fixture integer. If a future edit divides a share
// "to be helpful", this fails before a rider is charged for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allCases, quoteFor } from './poolingGolden.ts';
import { toPoolShareRows, toMoneySummary, poolStopOrder, poolStopLabel } from '../poolingWire.ts';

const cases = allCases();

test(`roster rows carry the fixture's own integers, verbatim (${cases.length} allocations)`, () => {
  assert.ok(cases.length >= 20, `expected the full fixture, got ${cases.length} cases`);
  for (const { label, c } of cases) {
    const rows = toPoolShareRows(quoteFor(c));
    assert.equal(rows.find((r) => r.role === 'primary')?.dueKobo, c.output.primary, `${label}: host due`);
    assert.equal(
      rows.filter((r) => r.role === 'joiner').length,
      c.output.fares.length,
      `${label}: one row per approved joiner, none invented`,
    );
    c.output.fares.forEach((f, i) => {
      const row = rows.filter((r) => r.role === 'joiner')[i];
      assert.equal(row.dueKobo, f.due, `${label}: joiner ${i} amount due`);
      assert.equal(row.shareKobo, f.base, `${label}: joiner ${i} share`);
      assert.equal(row.bonusKobo, f.bonus, `${label}: joiner ${i} bonus`);
      assert.equal(row.initialKobo, f.initial, `${label}: joiner ${i} initial charge`);
      assert.equal(row.authorisedMaxKobo, f.initial, `${label}: joiner ${i} consent cap`);
    });
  }
});

test('the money card shows gross, fee and net exactly as allocated', () => {
  for (const { label, c } of cases) {
    const s = toMoneySummary(quoteFor(c));
    assert.ok(s, `${label}: a quote always projects a summary`);
    assert.equal(s.grossKobo, c.output.gross, `${label}: gross`);
    assert.equal(s.feeKobo, c.output.fee, `${label}: platform fee`);
    assert.equal(s.netKobo, c.output.net, `${label}: driver net`);
    assert.equal(s.primaryKobo, c.output.primary, `${label}: host share`);
    assert.equal(s.checksum, c.name ?? 'golden', `${label}: manifest is echoed, not rebuilt`);
  }
});

test('the host (A) never pays a bonus, on any allocation', () => {
  for (const { label, c } of cases) {
    const host = toPoolShareRows(quoteFor(c)).find((r) => r.role === 'primary');
    assert.equal(host?.bonusKobo, 0, `${label}: brief §52-54`);
  }
});

test('a pending request is listed but changes nobody else’s figure', () => {
  // The fixture's invariants say pending/declined riders contribute nothing to
  // the split. The client must not "help" by reallocating: adding a PENDING row
  // leaves every existing due exactly where the server put it.
  const q = quoteFor(cases[1].c);
  const before = toPoolShareRows(q);
  const withPending = toPoolShareRows({
    ...q,
    participants: [
      ...q.participants,
      { ...q.participants[q.participants.length - 1], id: 'p-pending', state: 'PENDING' as const },
    ],
  });
  assert.ok(withPending.find((r) => r.id === 'p-pending')?.state === 'PENDING', 'the driver can still see it');
  assert.deepEqual(
    withPending.filter((r) => r.id !== 'p-pending').map((r) => `${r.id}:${r.dueKobo}:${r.shareKobo}`),
    before.map((r) => `${r.id}:${r.dueKobo}:${r.shareKobo}`),
    'a new request never rewrites an existing share on the client',
  );
});

test('no participant row is dropped or reordered by the mapper', () => {
  for (const { label, c } of cases) {
    const q = quoteFor(c);
    const rows = toPoolShareRows(q);
    assert.deepEqual(
      rows.map((r) => r.id),
      q.participants.map((p) => p.id),
      `${label}: roster order is the server's manifest order`,
    );
  }
});

test('an absent quote renders no rows and no totals rather than zeros', () => {
  assert.deepEqual(toPoolShareRows(null), []);
  assert.equal(toMoneySummary(null), null);
});

// DRV-07: the manifest arrives in decision order (`participantOrder`, pooling_service.go:323),
// so the stop sequence may only come from the server's own route positions.
test('the handover sequence follows the server’s route positions and refuses to guess', () => {
  const q = quoteFor(cases[3].c);
  const rows = toPoolShareRows(q);
  assert.ok(rows.length >= 2, 'the fixture has more than one seat to order');
  // Reversed positions ⇒ reversed stops: proof it is not the array index.
  const positioned = rows.map((r, i) => ({ ...r, pickupM: (rows.length - i) * 1000 }));
  const order = poolStopOrder(positioned);
  assert.ok(order, 'a fully projected manifest has a sequence');
  assert.equal(order.size, positioned.length);
  assert.equal(order.get(positioned[0].id)?.index, positioned.length - 1);
  assert.equal(order.get(positioned[positioned.length - 1].id)?.index, 0);
  assert.equal(poolStopLabel(order.get(positioned[0].id)), `Stop ${positioned.length} of ${positioned.length}`);

  const hole = positioned.map((r, i) => (i === 1 ? { ...r, pickupM: null } : r));
  assert.equal(poolStopOrder(hole), null, 'one unprojected stop and nothing is claimed about order');
  assert.equal(poolStopOrder([]), null);
  assert.equal(poolStopLabel(undefined), null);
});
