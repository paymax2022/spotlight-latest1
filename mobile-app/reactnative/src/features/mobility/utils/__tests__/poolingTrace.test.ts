// Behaviour: the pool ladder, step by step, renders the fixture's bill at every
// rung — run with npm run test:mobility
//
// `poolTrace` walks REQUESTED → OPEN → one joiner approved at a time → CONFIRMED.
// The rider's own share SHRINKS as others join (1000000 → 666667 → 555555 →
// 500000). That is the number a rider is shown mid-decision, so it is the number
// most likely to be "recalculated" by a well-meaning client. It must not be.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billQuote, golden } from './poolingGolden.ts';
import { toPoolShareRows, toMoneySummary, toDisclosure, isPoolJoinable } from '../poolingWire.ts';

const opening = golden.poolTrace[0];
const soloReference = opening.bill?.primary ?? 0;

test('every billed step renders the fixture bill, hosts and joiners alike', () => {
  const billed = golden.poolTrace.filter((s) => s.bill);
  assert.ok(billed.length >= 5, `expected the full ladder, got ${billed.length} billed steps`);
  for (const step of billed) {
    const bill = step.bill!;
    const q = billQuote(bill, soloReference, step.step, step.held);
    const rows = toPoolShareRows(q);
    assert.equal(rows.find((r) => r.role === 'primary')?.dueKobo, bill.primary, `${step.step}: host due`);
    bill.fares.forEach((f, i) => {
      const row = rows.filter((r) => r.role === 'joiner')[i];
      assert.equal(row?.dueKobo, f.due, `${step.step}: ${f.id ?? i} due`);
      assert.equal(row?.shareKobo, f.base, `${step.step}: ${f.id ?? i} base`);
      assert.equal(row?.bonusKobo, f.bonus, `${step.step}: ${f.id ?? i} bonus`);
    });
    const s = toMoneySummary(q)!;
    assert.equal(s.grossKobo, bill.gross, `${step.step}: gross`);
    assert.equal(s.feeKobo, bill.fee, `${step.step}: fee`);
    assert.equal(s.netKobo, bill.net, `${step.step}: net`);
    if (step.held !== undefined) {
      // The driver screen's "held" line is the server's `reservedKobo`, which is
      // NOT the fee: at `created` the fee is 50000 and nothing is held yet.
      assert.equal(s.reservedKobo, step.held, `${step.step}: commission held`);
    }
  }
});

test('nothing is held on the driver wallet before the driver accepts sharing', () => {
  const created = golden.poolTrace.find((s) => s.step === 'created')!;
  const accepted = golden.poolTrace.find((s) => s.step === 'acceptSharing')!;
  assert.equal(created.held, 0, 'fixture says so');
  assert.equal(accepted.held, 50_000);
  assert.equal(toMoneySummary(billQuote(created.bill!, soloReference, 'created', created.held))!.reservedKobo, 0);
  assert.equal(
    toMoneySummary(billQuote(accepted.bill!, soloReference, 'acceptSharing', accepted.held))!.reservedKobo,
    50_000,
  );
});

test('the host share falls as joiners are approved, and never on the client', () => {
  const billed = golden.poolTrace.filter((s) => s.bill);
  const dues = billed.map((s) => toPoolShareRows(billQuote(s.bill!, soloReference, s.step))[0]?.dueKobo);
  assert.deepEqual(
    dues.slice(0, 4),
    [1_000_000, 1_000_000, 666_667, 555_555],
    'created / acceptSharing / decide:B / decide:C — the fixture ladder',
  );
});

test('the preview pair for each request is due vs that leg’s solo price', () => {
  for (const step of golden.poolTrace) {
    if (!step.preview) continue;
    const p = step.preview;
    const decide = golden.poolTrace.find((s) => s.step === `decide:${p.id}`);
    const fare = decide?.bill?.fares.find((f) => f.id === p.id);
    assert.ok(fare, `${p.id}: the same rider appears in the bill after approval`);
    // Pre-decision and post-decision show the same initial and bonus for that
    // rider; only `due` for OTHERS may move, and only because the server said so.
    assert.equal(fare.initial, p.initial, `${p.id} initial`);
    assert.equal(fare.bonus, p.bonus, `${p.id} bonus`);
    const q = billQuote(decide!.bill!, soloReference, `decide:${p.id}`);
    const d = toDisclosure(q, `p-${p.id}`);
    assert.equal(d.dueKobo, fare.due, `${p.id} due on the disclosure line`);
    assert.equal(d.soloReferenceKobo, p.initial, `${p.id} same-route solo reference`);
  }
});

test('seats drive joinability from the server’s fields only', () => {
  const q = billQuote(golden.poolTrace[0].bill!, soloReference, 'created');
  assert.equal(toPoolShareRows(q).length, 1, 'a pool with no joiners lists only the host');
  assert.equal(
    isPoolJoinable({ id: 'x', state: 'OPEN', maxSeatsOffered: 2 } as never),
    true,
    'OPEN with seats is joinable',
  );
  assert.equal(isPoolJoinable({ id: 'x', state: 'OPEN', maxSeatsOffered: 0 } as never), false, 'no seats, no join');
  assert.equal(isPoolJoinable({ id: 'x', state: 'CONFIRMED', maxSeatsOffered: 3 } as never), false, 'closed ladder');
  assert.equal(isPoolJoinable(null), false, 'a missing pool is not joinable');
});

test('the withdrawal figures the banner may quote are the fixture’s, not a delta we computed', () => {
  // Golden `withdrawal`: after_C 58000 → after_C_leaves 55000, available 45000.
  const w = golden.withdrawal;
  assert.equal(w.after_C, 58_000);
  assert.equal(w.after_C_leaves, 55_000);
  assert.equal(w.available, 45_000);
  const before = billQuote(
    golden.poolTrace.find((s) => s.step === 'decide:C')!.bill!,
    soloReference,
    'decide:C',
  );
  assert.equal(toMoneySummary(before)!.reservedKobo, w.after_C, 'held before C leaves');
});
