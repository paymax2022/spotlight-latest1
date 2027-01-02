// IM-4 (mobile half, final-review round): the selected ChoiceRow's SUB line is
// 13px body text on a lavender-tinted surface. Painted with
// `AcademyColors.muted` it measures 4.272:1 — below the WCAG 1.4.3 4.5:1 floor
// for normal text — so the selected row now paints it with the brand accent
// (`primary`, measured 4.864:1; `deep` would pass too). ChoiceRow.tsx is a JSX
// screen this `node --test` harness cannot import, so the fix is pinned the way
// academy-theme.spec.ts reads source: regex on the component file, ratios
// computed in-test from the sRGB channels — the topic-state.spec.ts idiom.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcademyColors } from '@/constants/tokens';
import { T } from '@/features/filmAcademy/studio';

const SRC = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..',
  'src/features/filmAcademy/components/ChoiceRow.tsx',
);
const component = readFileSync(SRC, 'utf8');

/** WCAG 1.4.3 floor for the 13px sub-line this guards. */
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

test('the selected sub-line uses the studio accent and clears 4.5:1 on lavender', () => {
  // `T.*`, not `AcademyColors.*`: the studio barrel is the only colour import a kit
  // component may take (spec §6), so the pin reads the spelling the kit uses.
  const m = component.match(/subOn:\s*\{\s*color:\s*T\.(\w+)\s*\}/);
  assert.ok(m, 'ChoiceRow must define a `subOn` colour from a studio token');
  const token = m![1]! as keyof typeof T;
  assert.ok(token === 'primary' || token === 'deep', `subOn must be primary or deep, got ${token}`);
  assert.equal(T.primary, AcademyColors.primary, 'the studio accent is the approved brand violet');
  const ratio = contrastRatio(T[token], AcademyColors.lavender);
  assert.ok(
    ratio >= AA_TEXT_RATIO,
    `selected sub ${token} ${T[token]} on lavender measures ${r3(ratio)}:1 — below the AA floor`,
  );
});

test('the sub Text composes styles.sub with selected && styles.subOn', () => {
  // Without the composition the pin above is dead CSS; this is what paints it.
  assert.match(component, /<Text style=\{\[styles\.sub,\s*selected && styles\.subOn\]\}/);
});

test('the floor discriminates: the rejected muted-on-lavender pair measures below 4.5', () => {
  const rejected = contrastRatio(AcademyColors.muted, AcademyColors.lavender);
  assert.ok(rejected < AA_TEXT_RATIO, `muted on lavender now measures ${r3(rejected)}:1 (expected < 4.5)`);
});
