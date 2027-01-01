// frontend-web/tests/unit/academy-direct/panel-figure-contrast.spec.ts
//
// IM-4 (RR-2 pin): the SELECTED payment-plan chip is the load-bearing price line of
// the enrolment panel — `DirectEnrolPanel.tsx` renders `Full payment ₦…` and
// `Instalments ₦… × n` inside `.offerModeOn b`, and the selected state paints that
// figure on `.offerModeOn`'s lavender background. The mobile plane already has a
// computed-ratio guard for its recolour (mobile-app/reactnative/tests/unit/
// filmAcademy/topic-state.spec.ts); this is the web counterpart, modelled on it.
//
// Nothing here restates a hex: the figure colour, the surface colour and the foil all
// come from the CSS the browser actually loads —
//   * the `--academy-*` token declarations supply the hexes;
//   * the `.offerModeOn b` / `.offerModeOn` rules supply WHICH token each side wears.
// So repointing the figure at a lower-contrast token fails this spec at the source,
// and renaming a token value fails it too. The ratio is computed in-test from the sRGB
// channels (WCAG 1.4.3, IEC 61966-2-1 linearisation), never pasted from a report, and
// the maths is anchored to values WCAG states itself so a helper that returned, say,
// 99 for every pair cannot pass. Like the copy-parity guard in this folder, every
// extraction failure is a loud assertion — a guard that quietly stops seeing the
// stylesheet is worse than no guard.

import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../..'); // frontend-web/tests/unit/academy-direct -> repo root
const CSS_PATH = path.join(ROOT, 'frontend-web/app/service-details/film-academy/academy.module.css');

/** WCAG 1.4.3 floor for the small (13px/600, not "large text") figure this paints. */
const AA_TEXT_RATIO = 4.5;

function readCss(): string {
  if (!existsSync(CSS_PATH)) throw new Error(`contrast guard: ${CSS_PATH} is missing — the guard cannot be silently skipped`);
  const css = readFileSync(CSS_PATH, 'utf8');
  expect(css.length, 'academy.module.css read empty').toBeGreaterThan(0);
  return css;
}

/** Block comments can name tokens in prose; strip them so rules below are declarations only. */
function stripComments(css: string): string {
  const out = css.replace(/\/\*[\s\S]*?\*\//g, '');
  expect(out, 'comment stripping emptied the stylesheet').toContain('.offerModeOn');
  expect(out, 'a stray /* left the file unbalanced').not.toContain('/*');
  return out;
}

/** Every `--name: #hex;` custom-property declaration in the file, last write wins. */
function tokenHexes(css: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of css.matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    map.set(m[1]!, m[2]!);
  }
  expect(map.size, 'no custom-property hexes found — the token block moved or changed shape').toBeGreaterThan(0);
  return map;
}

/** The declaration body of the rule whose selector is EXACTLY `selector`. */
function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(m, `${selector} { … } not found in academy.module.css — the selected-chip rule moved`).not.toBeNull();
  return m![1]!;
}

/** The `var(--academy-…)` a given property of a rule resolves to (property must exist). */
function varOf(body: string, property: string, where: string): string {
  const m = new RegExp(`${property}\\s*:\\s*var\\((--[a-zA-Z0-9-]+)\\)`).exec(body);
  expect(m, `${where} declares no ${property}: var(…) — the guard can no longer see what it paints`).not.toBeNull();
  return m![1]!;
}

function hexToken(map: Map<string, string>, token: string): string {
  const hex = map.get(token);
  expect(hex, `${token} carries no 6-digit hex value in the theme block`).toBeTruthy();
  return hex!;
}

const hexToRgb = (hex: string): [number, number, number] => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  expect(m, `not a 6-digit hex colour: ${JSON.stringify(hex)}`).not.toBeNull();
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

/** Resolve the selected chip's figure colour and its background straight from the CSS. */
function selectedFigurePair(css: string) {
  const map = tokenHexes(css);
  const figureToken = varOf(ruleBody(css, '.offerModeOn b'), 'color', '.offerModeOn b');
  const surfaceToken = varOf(ruleBody(css, '.offerModeOn'), 'background', '.offerModeOn');
  return {
    map,
    figureToken,
    surfaceToken,
    figure: hexToken(map, figureToken),
    surface: hexToken(map, surfaceToken),
  };
}

describe('selected plan figure — WCAG 1.4.3 against its own painted background', () => {
  const css = stripComments(readCss());

  it('resolves both sides of the pair from the stylesheet, not from literals', () => {
    const pair = selectedFigurePair(css);
    // Structural pins: the selected figure wears the accent, the chip paints lavender
    // behind it. A repoint to any other token — including the pre-fix muted — fails
    // here even before the ratio is measured, which is the point RR-2 asked to pin.
    expect(pair.figureToken).toBe('--academy-primary');
    expect(pair.surfaceToken).toBe('--academy-lavender');
    expect(pair.figure).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(pair.surface).toMatch(/^#[0-9a-fA-F]{6}$/);
  });

  it('the in-test WCAG maths reproduces its known anchors', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 6);
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 6); // pair order is irrelevant
    expect(contrastRatio('#F0EBFF', '#F0EBFF')).toBeCloseTo(1, 6); // any colour against itself
  });

  it('the selected figure clears 4.5:1 on the surface it is painted on', () => {
    const { figure, surface, figureToken, surfaceToken } = selectedFigurePair(css);
    const ratio = contrastRatio(figure, surface);
    expect(
      ratio,
      `${figureToken} ${figure} on ${surfaceToken} ${surface} = ${r3(ratio)}:1 (need >=${AA_TEXT_RATIO})`,
    ).toBeGreaterThanOrEqual(AA_TEXT_RATIO);
  });

  it('the pre-fix muted figure fails the same floor, so the threshold discriminates', () => {
    const { surface, surfaceToken, map } = selectedFigurePair(css);
    const muted = hexToken(map, '--academy-muted');
    const ratio = contrastRatio(muted, surface);
    expect(
      ratio,
      `${muted} on ${surfaceToken} ${surface} = ${r3(ratio)}:1 should FAIL — the guard would pass a repointed figure`,
    ).toBeLessThan(AA_TEXT_RATIO);
  });

  it('the unselected chip keeps the muted figure it was measured on (white surface)', () => {
    // `.offerMode b` sits on the card's white, not on the lavender the selected state
    // introduces; muted-on-white is the pair that justified leaving it alone.
    const { map } = selectedFigurePair(css);
    const unselectedToken = varOf(ruleBody(css, '.offerMode b'), 'color', '.offerMode b');
    expect(unselectedToken).toBe('--academy-muted');
    expect(contrastRatio(hexToken(map, unselectedToken), '#FFFFFF')).toBeGreaterThanOrEqual(AA_TEXT_RATIO);
  });
});
