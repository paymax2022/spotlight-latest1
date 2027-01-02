// Topic-path presentation rules (src/features/filmAcademy/topicState.ts).
// Two guarantees, both born of the AVAILABLE-label contrast fix (4695ecb6f):
//   1. Each landed state's LABEL COLOUR is pinned twice over — to the exact hex
//      it paints today AND to the constant that supplies it — so a recolour in
//      either direction (screen switch, token value) fails here instead of
//      silently shipping a label nobody measured. Four of the seven states are
//      pinned to Signature Studio values (the design's green, violet and locked
//      grey); the three the prototype never drew keep the app's semantic accents.
//   2. The AVAILABLE label clears WCAG 1.4.3 (4.5:1) on BOTH surfaces it is
//      painted on. The ratio is computed in-test from the sRGB channels, never
//      pasted from a report, and the rejected `Colors.gold` is measured with the
//      same helper so the floor is shown to discriminate rather than to flatter.
//
// Pure module: no rendering, no react-native surface beyond the tokens barrel
// (stubbed by tests/unit/stubs/react-native.mjs), same idiom as the siblings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AcademyColors, Colors } from '@/constants/tokens';
import { T } from '@/features/filmAcademy/studio';
import { topicStateColor } from '@/features/filmAcademy/topicState';
import type { TopicLearnerState } from '@/features/filmAcademy/types';

const STATES: readonly TopicLearnerState[] = [
  'MASTERED', 'PASSED', 'AVAILABLE', 'IN_PROGRESS', 'REMEDIATION_REQUIRED', 'UNDER_REVIEW', 'LOCKED',
];

/** WCAG 1.4.3 floor for the small label text these colours carry. */
const AA_TEXT_RATIO = 4.5;

const hexToRgb = (hex: string): [number, number, number] => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  assert.ok(m, `not a 6-digit hex colour: ${JSON.stringify(hex)}`);
  return [parseInt(m![1]!, 16), parseInt(m![2]!, 16), parseInt(m![3]!, 16)];
};

/** Linearise one 8-bit sRGB channel (IEC 61966-2-1, as WCAG 2.x references). */
const channelLuminance = (byte: number): number => {
  const c = byte / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const relativeLuminance = (hex: string): number => {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
};

/** Contrast ratio, lighter channel first, so the pair order never matters. */
const contrastRatio = (a: string, b: string): number => {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

const r3 = (n: number) => n.toFixed(3);

test('topicStateColor pins every landed state to its specified token and hex', () => {
  const expected: Record<TopicLearnerState, { from: string; hex: string; value: string }> = {
    MASTERED: { from: 'T.green', hex: '#168562', value: T.green },
    PASSED: { from: 'Colors.onWarning', hex: '#8A6D00', value: Colors.onWarning },
    AVAILABLE: { from: 'Colors.goldText', hex: '#A15C07', value: Colors.goldText },
    IN_PROGRESS: { from: 'T.primary', hex: '#6C3BFF', value: T.primary },
    REMEDIATION_REQUIRED: { from: 'Colors.error', hex: '#BA1A1A', value: Colors.error },
    UNDER_REVIEW: { from: 'T.primary', hex: '#6C3BFF', value: T.primary },
    LOCKED: { from: 'T.muted', hex: '#667085', value: T.muted },
  };
  assert.deepEqual([...STATES], Object.keys(expected), 'the pin table covers every state the type admits');
  for (const state of STATES) {
    const { from, hex, value } = expected[state];
    const colour = topicStateColor(state);
    assert.equal(colour, value, `${state} must wear ${from}`);
    assert.equal(colour, hex, `${state} must stay ${hex}`);
  }
});

// The pair above could be satisfied by a JOINT drift (switch repointed at a
// recoloured token), so the token values are pinned on their own.
test('the pinned tokens still carry the hexes the screens were measured on', () => {
  assert.equal(Colors.goldText, '#A15C07');
  assert.equal(Colors.gold, '#EAB308', 'the rejected accent keeps its identity as the contrast foil');
  assert.equal(Colors.onWarning, '#8A6D00');
  assert.equal(Colors.error, '#BA1A1A');
  assert.equal(T.primary, AcademyColors.primary, 'the studio accent is the approved brand violet');
  assert.equal(T.primary, '#6C3BFF');
  assert.equal(T.green, '#168562', 'the design\'s done mark (App.js:71) and Enrolled pill text');
  assert.equal(T.muted, AcademyColors.muted, 'the design\'s locked treatment (App.js:71)');
  assert.equal(AcademyColors.cloud, '#F8F9FC', 'the second measured label surface');
});

test('the mapper is total: an unmapped state falls to the LOCKED treatment, never undefined', () => {
  for (const junk of ['NO_SUCH_STATE', '', 'locked', 'available'] as const) {
    assert.equal(topicStateColor(junk as TopicLearnerState), T.muted, junk);
  }
});

// A broken helper that returned, say, 99 for every pair would pass the floor
// test below by construction, so the maths is anchored to values WCAG itself
// states: pure black on white is 21:1, any colour against itself is 1:1.
test('the in-test WCAG maths reproduces its known anchors', () => {
  assert.equal(contrastRatio('#000000', '#FFFFFF'), 21);
  assert.equal(contrastRatio('#FFFFFF', '#000000'), 21, 'pair order is irrelevant');
  assert.equal(contrastRatio('#A15C07', '#A15C07'), 1);
});

test('the AVAILABLE label clears 4.5:1 on both surfaces it is painted on', () => {
  const label = topicStateColor('AVAILABLE');
  const onWhite = contrastRatio(label, '#FFFFFF');
  const onCloud = contrastRatio(label, '#F8F9FC');
  assert.ok(onWhite >= AA_TEXT_RATIO, `${label} on #FFFFFF = ${r3(onWhite)}:1 (need >=${AA_TEXT_RATIO})`);
  assert.ok(onCloud >= AA_TEXT_RATIO, `${label} on #F8F9FC = ${r3(onCloud)}:1 (need >=${AA_TEXT_RATIO})`);
  // Measured, not gated: the app surface Colors.background (#F8F9FF) gives
  // 4.936:1, and the tinted pill (colour+'20' over white ~= #F3EBE0) lands at
  // 4.389:1 — parked as a design follow-up in the ledger, not this floor.
});

test('the pre-fix Colors.gold fails the same floor, so the threshold discriminates', () => {
  const onWhite = contrastRatio(Colors.gold, '#FFFFFF');
  const onCloud = contrastRatio(Colors.gold, '#F8F9FC');
  assert.ok(onWhite < AA_TEXT_RATIO, `#EAB308 on #FFFFFF = ${r3(onWhite)}:1 should FAIL`);
  assert.ok(onCloud < AA_TEXT_RATIO, `#EAB308 on #F8F9FC = ${r3(onCloud)}:1 should FAIL`);
});

test('state colours stay separable: AVAILABLE is neither the raw accent nor PASSED', () => {
  assert.notEqual(topicStateColor('AVAILABLE'), Colors.gold);
  assert.notEqual(topicStateColor('AVAILABLE'), topicStateColor('PASSED'));
  // IN_PROGRESS and UNDER_REVIEW are the only deliberate twins (both primary);
  // the remaining five states must each wear their own colour.
  const singles = STATES.filter((s) => s !== 'IN_PROGRESS' && s !== 'UNDER_REVIEW').map(topicStateColor);
  assert.equal(new Set(singles).size, 5, singles.join(' '));
});
