// E4 close (landed on main after the storefront merge): result.tsx mirrors the three
// web post-payment reference tails — DirectEnrolPanel.tsx:517 capped pending, :530
// declined, :545 review. Round 2 moved the closing full stop INTO each tail, but the
// pending and review base sentences lost theirs, so WITH a reference the learner saw
// the run-ons "…check again later Reference AC-… — quote it…" and "…we'll email you
// Quote reference AC-…", while the no-reference branch fell through to '.' and stayed
// clean. The web originals keep ". " before the reference sentence; this pins the
// mobile seam to the same rule.
//
// The screen is JSX the `node --test` harness cannot import, so — like
// choice-row-contrast.spec.ts and academy-theme.spec.ts in this folder — the guard
// reads the component source and composes the strings itself. Nothing is restated
// here on purpose: a copy of these sentences inside the test would have passed the
// round that shipped the defect.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..',
  'app/film-academy/result.tsx',
);
const screen = readFileSync(SRC, 'utf8');

/** A reference-shaped stand-in; the screens print the real value straight from params. */
const REF = 'ACADEMY-7F31';

/** `tailX` -> that tail's with-reference branch, interpolated. The else-branch is '.'. */
function tailsWithReference(): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of screen.matchAll(/const (tail[A-Za-z]+) = reference \? `([^`]*)` : '\.';/g)) {
    out.set(m[1], m[2].split('${reference}').join(REF));
  }
  return out;
}

/** Every `` …base${tailX} `` interpolation that actually renders, with its line number. */
function renderedBodies(): { tail: string; base: string; line: number }[] {
  const rows: { tail: string; base: string; line: number }[] = [];
  for (const m of screen.matchAll(/`([^`]*)\$\{(tail[A-Za-z]+)\}`/g)) {
    rows.push({ base: m[1], tail: m[2], line: screen.slice(0, m.index).split('\n').length });
  }
  return rows;
}

const tails = tailsWithReference();
const bodies = renderedBodies();

test('the guard still sees the three reference tails and the three places they render', () => {
  // A silent stop-seeing is the failure mode that makes a copy guard worthless, so the
  // counts are asserted before any copy rule runs (same rule as the contrast specs).
  assert.deepEqual(
    [...tails.keys()].sort(),
    ['tailDeclined', 'tailPending', 'tailReview'],
    'result.tsx no longer declares the three per-state reference tails this guard exists for',
  );
  assert.equal(bodies.length, 3, `expected 3 interpolations of a reference tail, saw ${bodies.length}`);
  for (const b of bodies) {
    assert.ok(tails.has(b.tail), `${b.tail} is interpolated at result.tsx:${b.line} but is not a declared tail`);
    assert.ok(b.base.length > 0, `empty base sentence at result.tsx:${b.line}`);
  }
});

test('a tail that opens a new sentence cannot be welded onto a base that never ended one', () => {
  for (const b of bodies) {
    const rendered = tails.get(b.tail)!;
    const opensNewSentence = /^\s[A-Z]/.test(rendered); // " Reference X …" / " Quote reference X"
    if (!opensNewSentence) continue; // " — reference X." continues the sentence; no stop owed
    assert.match(
      b.base,
      /[.!?]$/,
      `result.tsx:${b.line} renders "${b.base.slice(-28)}${rendered.slice(0, 20)}…" — ` +
        'the base sentence has no terminator before a capitalised reference sentence',
    );
  }
});

test('with a reference every body ends one sentence and never echoes the placeholder', () => {
  for (const b of bodies) {
    const composed = b.base + tails.get(b.tail)!;
    assert.match(composed, /[.!?]$/, `result.tsx:${b.line} body does not end in punctuation: ${composed}`);
    assert.doesNotMatch(composed, /\$\{|undefined/, `result.tsx:${b.line} leaked an unrendered reference`);
    // The tails open with a leading space, so a base that keeps its own stop plus that
    // space is fine — but a second space anywhere means someone "fixed" the seam twice.
    assert.doesNotMatch(composed, / {2,}/, `result.tsx:${b.line} doubled space at the reference seam: ${composed}`);
  }
});

test('an absent reference degrades to a plain sentence, not a bare "Reference"', () => {
  for (const b of bodies) {
    const composed = `${b.base}.`; // the ternary's else-branch is exactly '.'
    assert.match(composed, /[.!?]$/, `result.tsx:${b.line} reference-free body is unterminated`);
    assert.doesNotMatch(composed, /Reference|reference/, `result.tsx:${b.line} mentions a reference the learner does not have`);
    assert.doesNotMatch(composed, /\s\s|[.!?]\s*[.!?]/, `result.tsx:${b.line} double space or doubled stop without a reference`);
  }
});
