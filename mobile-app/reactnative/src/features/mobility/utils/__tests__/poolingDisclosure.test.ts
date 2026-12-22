// Behaviour: §11 item 3 — the join preview pairs the amount due with the same-route
// solo price. Run with npm run test:mobility
//
// This is a disclosure rule, not a nicety: "₦4,333 to share" without "₦5,000 solo"
// is an incomplete price quote. `PoolDisclosurePair.tsx` renders both fields from
// this view model and refuses to render a bare due when the reference is missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allCases, previewFor, golden } from './poolingGolden.ts';
import { toDisclosure } from '../poolingWire.ts';

test('a preview always carries both halves of the disclosure pair', () => {
  for (const { label, c } of allCases()) {
    const { quote, meId } = previewFor(c);
    const d = toDisclosure(quote, meId);
    assert.equal(typeof d.dueKobo, 'number', `${label}: amount due is a number`);
    assert.ok(Number.isInteger(d.dueKobo), `${label}: kobo stays an integer`);
    assert.ok(Number.isInteger(d.soloReferenceKobo), `${label}: the reference is kobo too`);
    assert.ok(d.hasSoloReference, `${label}: the pair is renderable`);
    assert.ok(d.dueKobo > 0, `${label}: a commuter always pays something`);
  }
});

test('pooling is cheaper than solo on every case except the rounding stress', () => {
  // `tiny_leg_rounding_stress` is in the fixture precisely because the 20% bonus on
  // a 1 km leg can outweigh the share of a very short ride. The pair must show that
  // honestly; clamping it to make pooling look cheaper is a pricing lie.
  const worse = allCases().filter(({ c }) => {
    const d = toDisclosure(previewFor(c).quote, previewFor(c).meId);
    return d.dueKobo > d.soloReferenceKobo;
  });
  assert.deepEqual(worse.map((w) => w.label), ['tiny_leg_rounding_stress'], 'exactly one known case');
  const d = toDisclosure(previewFor(worse[0].c).quote, previewFor(worse[0].c).meId);
  assert.equal(d.dueKobo, 103_333, 'the server figure is rendered untouched');
  assert.equal(d.soloReferenceKobo, 100_000);
});

test('the two figures are distinct fields — the pair is never one number with a label', () => {
  const c = golden.quotes[1]; // plus_B_half_route
  const { quote, meId } = previewFor(c);
  const d = toDisclosure(quote, meId);
  assert.equal(d.dueKobo, 433_333);
  assert.equal(d.soloReferenceKobo, 500_000);
  assert.equal(d.bonusKobo, 100_000);
  assert.notEqual(d.dueKobo, d.soloReferenceKobo, 'a saving has to be visible to be a saving');
});

test('a commuter is never compared against the organiser’s solo fare', () => {
  // The contract sends `soloReferenceKobo` once per quote, and WP-A fills it with
  // A's fare (the pooling engine cannot price a joiner's leg). Pairing that number
  // with a joiner's `dueKobo` is the mismatch /tmp/ride/requests/
  // wpA-solo-reference-pairing.md warns about, so the preview uses the joiner's own
  // `initialKobo` — "F*d/D, the reference for the bonus" in the contract's words —
  // and keeps the quote-level figure visible as a labelled pool reference.
  const c = golden.quotes[1]; // plus_B_half_route: F = 1 000 000, B's leg = 500 000
  const { quote, meId } = previewFor(c);
  assert.equal(quote.soloReferenceKobo, 1_000_000, 'the fixture models the host-level reading');
  const d = toDisclosure(quote, meId);
  assert.equal(d.soloReferenceKobo, 500_000, 'the pair shows B’s own route');
  assert.equal(d.soloScope, 'own_leg');
  assert.equal(d.poolSoloReferenceKobo, 1_000_000, 'the server’s number is still on screen, labelled');
});

test('a per-participant reference from the server wins outright', () => {
  const c = golden.quotes[2];
  const { quote, meId } = previewFor(c);
  const enriched = {
    ...quote,
    participants: quote.participants.map((p) =>
      p.id === meId ? { ...p, soloReferenceKobo: 275_000 } : p,
    ),
  };
  const d = toDisclosure(enriched, meId);
  assert.equal(d.soloScope, 'participant');
  assert.equal(d.soloReferenceKobo, 275_000, 'the backend’s own figure, untouched');
});

test('a response with no solo figure at all is detected, not silently priced', () => {
  // The UI must not fall back to "₦0 solo" or to a guess. `hasSoloReference` is what
  // PoolDisclosurePair keys its "Not available" state on.
  const c = golden.quotes[2];
  const { quote, meId } = previewFor(c);
  const broken = {
    ...quote,
    soloReferenceKobo: undefined as unknown as number,
    participants: quote.participants.map((p) => ({ ...p, initialKobo: undefined as unknown as number })),
  };
  const d = toDisclosure(broken, meId);
  assert.equal(d.soloScope, 'organiser');
  assert.equal(d.hasSoloReference, false, 'the gap is visible to the UI');
  assert.equal(d.soloReferenceKobo, undefined, 'no stand-in number is invented');
  assert.equal(d.dueKobo, 226_667, 'the amount due is still the server’s');
});

test('a preview response prices the caller’s own pending row', () => {
  // /mobility/pools/{id}/preview projects a row for the caller. When it is present
  // the pair must come from it, not from whoever joined last.
  const c = golden.quotes[2];
  const { quote } = previewFor(c);
  const me = { ...quote.participants[1], id: 'preview-me', state: 'PENDING' as const, dueKobo: 226_667, initialKobo: 300_000 };
  const withMe = { ...quote, participants: [...quote.participants, me] };
  const d = toDisclosure(withMe);
  assert.equal(d.dueKobo, 226_667);
  assert.equal(d.soloReferenceKobo, 300_000, 'that leg’s own solo price');
  assert.equal(d.soloScope, 'own_leg');
});

test('with no pending row the preview pairs with the newest joiner', () => {
  const c = golden.quotes[3]; // full_pool_A_B_C_D
  const d = toDisclosure(previewFor(c).quote);
  const last = c.output.fares[c.output.fares.length - 1];
  assert.equal(d.dueKobo, last.due, 'the last row of joinerDueKobo is the next seat');
  assert.equal(d.soloReferenceKobo, last.initial, 'and the reference is that leg’s solo price');
});
