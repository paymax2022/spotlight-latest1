// The kit tokens, checked against the kit.
//
// src/constants/welcomeKit.ts is a transcription of `docs/design/spotlight-welcome-kit/kit-styles.css`
// (the reference copy described in NOTICE.md). Comments in that module cite the rule each number came
// from, but a comment cannot fail, so this file parses the stylesheet and compares the two. It is the
// only place in the suite that can say the redesign still matches the handoff rather than merely still
// matches itself.
//
// Three parsing decisions carry the whole file:
//  • Rules keep their selector *group* as well as its parts. `.entry,.field input,.body>input` sets the
//    input geometry and `.entry` later overrides only its padding; matching parts but not groups answers
//    `inputPadH` with `.entry`'s `0 6px 0 14px` — that is, 0.
//  • Each lookup takes the last declaration of that *property*, which is how CSS resolves the tie.
//    `header:after` (styles.css:139 and :260), `.dots button` (:75 and :258) and `.done h1` (:80 and :197)
//    all depend on it.
//  • `@media` conditions are carried per rule rather than flattened, because the compact tier restates
//    the same selectors with different numbers (`.sheet h1` is 1.87rem at base, 1.67rem under 365px).
//
// Deliberately NOT checked: `line-height`. The stylesheet mixes unitless ratios with inherited ones and
// the tokens resolve each against a font size already rounded to a whole pixel, so a formula would fail
// on the transcription rule rather than on the design. Line heights are verified on screen instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const KIT = fs.readFileSync(path.join(APP, 'docs/design/spotlight-welcome-kit/kit-styles.css'), 'utf8');
const TOKENS = fs.readFileSync(path.join(APP, 'src/constants/welcomeKit.ts'), 'utf8');
const SHEET = fs.readFileSync(path.join(APP, 'src/lib/kitMotion.ts'), 'utf8');

const BASE = '';
const COMPACT = '(max-width:365px),(max-height:730px)';
const css = KIT.replace(/\/\*[\s\S]*?\*\//g, '');
const src = TOKENS.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

interface Rule { at: string; group: string; selectors: string[]; body: string }

function parseRules(text: string, at = BASE): Rule[] {
  const out: Rule[] = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i);
    if (open < 0) break;
    const header = text.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < text.length && depth > 0) {
      if (text[j] === '{') depth += 1;
      else if (text[j] === '}') depth -= 1;
      j += 1;
    }
    const inner = text.slice(open + 1, Math.max(open + 1, j - 1));
    if (header.startsWith('@keyframes')) {
      // `from`/`to` blocks, not element rules. keyframeFrom() reads those out of the raw text.
    } else if (header.startsWith('@media')) {
      out.push(...parseRules(inner, header.slice(6).trim()));
    } else if (header.startsWith('@')) {
      out.push(...parseRules(inner, at));
    } else if (header) {
      const group = header.replace(/\s*,\s*/g, ',');
      out.push({ at, group, selectors: group.split(','), body: inner });
    }
    i = j;
  }
  return out;
}

const RULES = parseRules(css);

/** Every declaration of `prop` for `selector`, in cascade order, inside one at-condition. */
function found(selector: string, prop: string, cond = BASE): string[] {
  const hits: string[] = [];
  for (const rule of RULES) {
    if (rule.at !== cond) continue;
    if (!rule.selectors.includes(selector) && rule.group !== selector) continue;
    const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:([^;]+)`).exec(rule.body);
    if (m) hits.push(m[1].trim());
  }
  return hits;
}

function decl(selector: string, prop: string, cond = BASE): string {
  const hits = found(selector, prop, cond);
  assert.ok(hits.length, `the kit never declares ${prop} on ${selector}${cond ? ` under @media ${cond}` : ''}`);
  return hits[hits.length - 1];
}

const num = (v: string) => parseFloat(/-?[\d.]+/.exec(v)![0]);
const length = (s: string, p: string, cond?: string) => num(decl(s, p, cond));
/** One value of a shorthand: `margin:15px 0 6px` → `part('.field','margin',2)` is the bottom gap. */
const part = (s: string, p: string, i: number, cond?: string) => num(decl(s, p, cond).trim().split(/\s+/)[i]);
const remPx = (s: string, p: string, cond?: string) => Math.round(length(s, p, cond) * ROOT);
const seconds = (s: string, p: string, cond?: string) =>
  Math.round(parseFloat(decl(s, p, cond).match(/(\.?\d*\.?\d+)s/)![1]) * 1000);
// 8-digit first: `#18132154` is one colour, and a 6-digit-first pattern would cut it into `#181321` and
// drop the alpha that makes the glass pill translucent.
const hexIn = (s: string, p: string, cond?: string) =>
  (decl(s, p, cond).match(/#[0-9a-f]{8}|#[0-9a-f]{6}|#[0-9a-f]{3}/i) ?? [''])[0].toLowerCase();
const hexes = (s: string, p: string, cond?: string) =>
  (decl(s, p, cond).match(/#[0-9a-f]{8}|#[0-9a-f]{6}|#[0-9a-f]{3}/gi) ?? []).map((h) => h.toLowerCase());
const norm = (v: string) => {
  const value = v.trim().toLowerCase();
  if (value === 'white') return '#ffffff';
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  // `--on:#fff` and `onBrand:'#ffffff'` are the same colour; compare them as one thing.
  return hex ? (hex[1].length === 3 ? `#${hex[1].split('').map((c) => c + c).join('')}` : `#${hex[1]}`) : value;
};

const ROOT = num(decl(':host', 'font'));

/** `#rrggbbaa` → the rgba() string the tokens carry. A 6-digit hex comes back as itself. */
function rgba(hex: string): string {
  const body = hex.length === 4 ? hex.slice(1).split('').map((c) => c + c).join('') : hex.slice(1);
  if (body.length < 8) return `#${body}`;
  const [r, g, b, a] = [0, 2, 4, 6].map((i) => parseInt(body.slice(i, i + 2), 16));
  return `rgba(${r},${g},${b},${(a / 255).toFixed(2).replace(/0$/, '')})`;
}

function keyframeFrom(name: string, prop: string): number {
  const m = new RegExp(`@keyframes\\s+${name}\\s*\\{[\\s\\S]*?from\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(m, `the kit has no @keyframes ${name} with a from block`);
  const v = new RegExp(`${prop}\\s*:?\\s*\\(?(-?[\\d.]+)`).exec(m[1]);
  assert.ok(v, `@keyframes ${name} has no ${prop} in its from block`);
  return parseFloat(v[1]);
}

// ── Reading the module without importing it (it pulls in react-native) ─────────────────────────
function blockOf(exportName: string): string {
  const start = src.indexOf(`export const ${exportName} = {`);
  assert.ok(start >= 0, `welcomeKit.ts has no ${exportName} — the token module was renamed or split`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}' && (depth -= 1) === 0) return src.slice(start, i + 1);
  }
  return assert.fail(`${exportName} is never closed`) as never;
}

/** A nested object literal inside an exported table, e.g. KitType.heroTitle or KitScrim.hero. */
function role(exportName: string, name: string): string {
  const block = blockOf(exportName);
  const at = new RegExp(`[,{]\\s*${name}:\\s*\\{`).exec(block);
  assert.ok(at, `${exportName} has no ${name} — the kit no longer guards that token`);
  let depth = 0;
  for (let i = block.indexOf('{', at.index); i < block.length; i += 1) {
    if (block[i] === '{') depth += 1;
    else if (block[i] === '}' && (depth -= 1) === 0) return block.slice(block.indexOf('{', at.index), i + 1);
  }
  return assert.fail(`${exportName}.${name} is never closed`) as never;
}

function field(scope: string, name: string, where: string): string {
  const m = new RegExp(`[,{]\\s*${name}:\\s*('[^']*'|-?[\\d.]+)`).exec(scope);
  assert.ok(m, `${where} has no ${name} — the kit's value for it is unpinned`);
  return m[1].replace(/^['"]|['"]$/g, '');
}

const color = (name: string) => field(blockOf('KitColor'), name, 'KitColor').toLowerCase();
const shape = (name: string) => Number(field(blockOf('KitShape'), name, 'KitShape'));
const typeNum = (name: string, prop: string) => Number(field(role('KitType', name), prop, `KitType.${name}`));
const motion = (name: string, prop: string) => Number(field(role('KitMotion', name), prop, `KitMotion.${name}`));
// pressScale and pressDuration sit on KitMotion itself, not inside a named transition.
const flat = (name: string) => Number(field(blockOf('KitMotion'), name, 'KitMotion'));

function numList(exportName: string, name: string, sub?: string): number[] {
  const scope = sub ? role(exportName, name) : blockOf(exportName);
  // A list can follow `{`, a comma, or the `]` that closed the entry before it.
  const m = new RegExp(`[,{\\]]\\s*${sub ?? name}:\\s*\\[([\\d.,\\s]+)\\]`).exec(scope);
  assert.ok(m, `${exportName}.${name} is not a list of numbers`);
  return m[1].split(',').map((v) => Number(v.trim()));
}

test('the root size every rem converts against is the kit’s own', () => {
  assert.equal(ROOT, 16, ':host no longer sets 16px — the whole type scale needs re-rounding');
});

test('the palette reads the phone scope, not the stage scope', () => {
  // `.stage` and `#phone` both declare --muted, --sub and --line, and inside the frame #phone wins.
  // Transcribing from `.stage` gives inputs of #ebeaf4 and body copy of #68667a.
  for (const name of ['sub', 'muted', 'line'] as const) {
    const phone = decl('#phone', `--${name}`);
    assert.notEqual(phone, decl('.stage', `--${name}`), `${name} stopped being re-declared — check the scope`);
    assert.equal(color(name), norm(phone), `KitColor.${name} is not the #phone value`);
  }
  for (const [token, cssVar] of [
    ['brand', 'brand'], ['ink', 'ink'], ['paper', 'paper'], ['soft', 'soft'], ['onBrand', 'on'],
  ] as const) {
    assert.equal(color(token), norm(decl('.stage', `--${cssVar}`)), `KitColor.${token} is not the kit’s --${cssVar}`);
  }
  assert.equal(color('error'), hexIn('.error:not(:empty)', 'color'), 'KitColor.error is not the validation red');
  assert.equal(color('boxLine'), hexIn('.consent input', 'border'), 'KitColor.boxLine is not the unchecked box border');
  assert.equal(color('focus'), hexIn('button:focus-visible', 'outline'), 'KitColor.focus is not the focus ring');
  assert.equal(color('headerBase'), norm(decl('header', 'background')), 'KitColor.headerBase is not the header fill');
  assert.equal(decl('#toast:not(:empty)', 'background'), 'var(--ink)', 'the toast stopped taking --ink');
  assert.equal(color('toastBg'), color('ink'), 'KitColor.toastBg is not the resolved --ink');
  assert.equal(color('photoFallback'), hexIn('.photo', 'background'), 'KitColor.photoFallback is not the photo backing');
});

test('concept 4 ships the default purple, with no theme or concept override', () => {
  // The kit re-declares --brand for c1, c2, c3 and c5 and for `#phone.dark`. Concept 4 — the concept this
  // app copies — declares no palette of its own, which is what lets the app ship one hard-coded theme and
  // no toggle. If that changes, the purple here has to change with it.
  const branded = RULES.filter((r) => /--brand/.test(r.body) && r.selectors.some((s) => /\.c\d/.test(s)));
  assert.ok(branded.length, 'the kit stopped offering per-concept palettes — one brand needs re-justifying');
  assert.deepEqual(
    branded.filter((r) => r.selectors.some((s) => /\.c4(\W|$)/.test(s))).map((r) => r.group),
    [],
    'concept 4 now declares its own --brand; KitColor.brand must follow',
  );
  assert.equal(color('brand'), norm(decl('.stage', '--brand')), 'KitColor.brand is not the default palette value');
  assert.doesNotMatch(src, /\bdark\b|\.c[1235]\b/, 'welcomeKit.ts picked up a palette the app never renders');
});

test('the kit sets two weights, and the app renders them in its own face', () => {
  const weights = [
    ...new Set(RULES.filter((r) => r.at === BASE)
      .flatMap((r) => [...r.body.matchAll(/(?:^|;)\s*font-weight:\s*(\d+)/g)].map((m) => m[1]))),
  ].sort();
  assert.deepEqual(weights, ['400', '700'], 'the kit started using a third weight; the app ships two cuts');

  // The one deliberate departure from the handoff, pinned rather than assumed. `:host` sets the
  // prototype in SWMan — the @font-face alias the kit gives the Manrope cuts it embeds — and this
  // product ships no such face: the home grid, the wallet and every module screen render Plus Jakarta
  // Sans, so a second typeface arriving at "Create free account" reads as two apps. The family is the
  // only token in welcomeKit.ts that is not the kit's; the weights above and the sizes below still are.
  const family = decl(':host', 'font');
  assert.ok(family.includes('SWMan'), 'the kit no longer sets its prototype in SWMan (Manrope) — re-read the handoff');
  assert.ok(!/Jakarta/i.test(family), 'the kit started shipping the app’s own face; the deviation needs re-justifying');

  // Taken by token, not by literal: change the brand face in `tokens.ts` and the kit screens follow it.
  // A hard-coded string here would keep asking for a family nothing loads.
  assert.match(
    src,
    /^import \{ BRAND_FONT_FAMILIES \} from '@\/constants\/tokens';$/m,
    'the kit’s family no longer comes from the app theme',
  );
  const kitFont = blockOf('KitFont');
  assert.match(kitFont, /regular:\s*BRAND_FONT_FAMILIES\['400'\]/, 'KitFont.regular is not the app’s 400 cut');
  assert.match(kitFont, /bold:\s*BRAND_FONT_FAMILIES\['700'\]/, 'KitFont.bold is not the app’s 700 cut');

  // …and those two keys resolve to the faces src/lib/brandFonts.ts loads, which app/_layout.tsx waits
  // on before it paints — so no kit route can render half in the system font.
  const tokens = fs.readFileSync(path.join(APP, 'src/constants/tokens.ts'), 'utf8');
  assert.match(tokens, /'400':\s*'PlusJakartaSans_400Regular'/, 'the app’s 400 cut is no longer Plus Jakarta Sans');
  assert.match(tokens, /'700':\s*'PlusJakartaSans_700Bold'/, 'the app’s 700 cut is no longer Plus Jakarta Sans');
});

test('every type token asks for one of the two kit faces', () => {
  // `KitType` is the only place a kit screen gets a family from, so a literal that slips past `KitFont`
  // names a face nothing loads — invisible until someone reads the screen and it is set in Arial.
  const asked = [...blockOf('KitType').matchAll(/fontFamily:\s*([^,}\n]+)/g)].map((m) => m[1].trim());
  assert.ok(asked.length >= 20, `only ${asked.length} KitType tokens declare a family; this test guards nothing`);
  for (const f of asked) {
    assert.match(f, /^KitFont\.(regular|bold)$/, `a KitType token sets ${f} directly instead of through KitFont`);
  }
});

test('buttons, fields and pills take their geometry from the stylesheet', () => {
  assert.equal(shape('buttonHeight'), length('.primary,.secondary,.outline', 'min-height'));
  assert.equal(shape('buttonRadius'), length('.primary,.secondary,.outline', 'border-radius'));
  assert.equal(shape('buttonPadH'), part('.primary,.secondary,.outline', 'padding', 1));
  assert.equal(shape('buttonHeightCompact'), length('.intro .primary', 'min-height', COMPACT));
  assert.equal(shape('secondaryGap'), length('.secondary', 'margin-top'));
  assert.equal(shape('roundSize'), length('.round', 'width'));
  assert.equal(shape('focusRing'), length('button:focus-visible', 'outline'));
  assert.equal(shape('inputHeight'), length('.entry,.field input,.body>input', 'min-height'));
  assert.equal(shape('inputRadius'), length('.entry,.field input,.body>input', 'border-radius'));
  assert.equal(shape('inputBorder'), length('.entry,.field input,.body>input', 'border'));
  assert.equal(shape('inputPadH'), part('.entry,.field input,.body>input', 'padding', 1));
  assert.equal(shape('entryPadRight'), part('.entry', 'padding', 1));
  assert.equal(shape('entryPadLeftCompact'), length('.entry', 'padding-left', COMPACT));
  assert.equal(shape('entryInputHeight'), length('.entry input', 'min-height'));
  assert.equal(shape('labelGap'), length('.field>label', 'margin-bottom'));
  assert.equal(shape('hintGap'), length('#strength', 'margin-top'));
  assert.equal(shape('dialPadRight'), length('.dial', 'padding-right'));
  assert.equal(shape('dialGap'), length('.dial', 'margin-right'));
  assert.equal(shape('dialGapCompact'), length('.dial', 'margin-right', COMPACT));
  assert.equal(shape('dialRuleWidth'), length('.dial:after', 'width'));
  assert.equal(shape('dialRuleHeight'), length('.dial:after', 'height'));
  assert.equal(shape('dialIconGap'), length('.dial svg', 'margin-left'));
  assert.equal(shape('tabsPad'), length('.tabs', 'padding'));
  assert.equal(shape('tabsRadius'), length('.tabs', 'border-radius'));
  assert.equal(shape('tabRadius'), length('.tabs button', 'border-radius'));
  assert.equal(shape('pillRadius'), length('.tour', 'border-radius'));
  assert.equal(shape('pillPadH'), part('.tour', 'padding', 1));
  assert.equal(shape('pillPadHCompact'), part('.tour', 'padding', 1, '(max-width:360px)'));
  assert.equal(shape('regionPadV'), part('.region', 'padding', 0));
  assert.equal(shape('regionMinHeight'), length('.region', 'min-height'));
});

test('the sheet, header, panel and dialog take the kit’s radii and offsets', () => {
  // margin-top is negative in the stylesheet and stored negative here: taking the absolute value would
  // let a sign flip — which pushes the sheet down off the photo — pass.
  assert.equal(shape('sheetPullUp'), length('.sheet', 'margin-top'));
  assert.equal(shape('sheetPadTop'), part('.sheet', 'padding', 0));
  assert.equal(shape('sheetPadTopCompact'), length('.sheet', 'padding-top', COMPACT));
  assert.deepEqual(numList('KitShape', 'sheetRadius'), [0, 1, 2, 3].map((i) => part('.sheet', 'border-radius', i)));
  assert.equal(shape('headerHeight'), length('header', 'height'));
  assert.equal(shape('headerHeightCompact'), length('header', 'height', COMPACT));
  assert.equal(shape('headerToplinePadCompactTop'), part('header .topline', 'padding-top', 0, COMPACT));
  assert.equal(shape('panelPullUp'), length('.intro', 'margin-top'));
  assert.equal(shape('panelPadTop'), part('.intro', 'padding', 0));
  assert.equal(shape('panelPadTopCompact'), length('.intro', 'padding-top', COMPACT));
  assert.deepEqual(numList('KitShape', 'panelRadius'), [0, 1, 2, 3].map((i) => part('.intro', 'border-radius', i)));
  assert.equal(shape('dialogMaxHeight'), length('.dialog', 'max-height') / 100);
  assert.deepEqual(numList('KitShape', 'dialogRadius'), [0, 1, 2, 3].map((i) => part('.dialog', 'border-radius', i)));
  assert.equal(shape('dialogTopPadTop'), part('.dialogtop', 'padding', 0));
  assert.equal(shape('dialogTopPadH'), part('.dialogtop', 'padding', 1));
  assert.equal(shape('dialogTopPadBottom'), part('.dialogtop', 'padding', 2));
  assert.equal(shape('dialogBodyPadBottom'), part('.body', 'padding', 2));
  assert.deepEqual(
    [...found('#phone', '--pad'), ...found('#phone', '--pad', COMPACT)].map(num),
    [shape('pad'), shape('padCompact')],
    '--pad is re-declared inside the compact query, not next to the base value',
  );
  assert.equal(shape('photoActionsBottom'), length('.photoActions', 'bottom'));
  assert.equal(shape('photoActionsBottomCompact'), length('.photoActions', 'bottom', COMPACT));
  assert.equal(shape('photoActionsLeft'), length('.photoActions', 'left'));
  assert.equal(shape('photoActionsRight'), length('.photoActions', 'right'));
});

test('the vertical rhythm is the kit’s margins, top then bottom', () => {
  // Three-value shorthands: `margin:15px 0 6px` is top 15, bottom 6, so the bottom gap always comes from
  // index 2. Index 1 reports 0 for a gap every sheet depends on.
  assert.equal(shape('fieldTopGap'), part('.field', 'margin', 0));
  assert.equal(shape('fieldBottomGap'), part('.field', 'margin', 2));
  assert.equal(shape('sheetLeadGap'), part('.sheet>p', 'margin', 0));
  assert.equal(shape('sheetLeadBottom'), part('.sheet>p', 'margin', 2));
  assert.equal(shape('errorGap'), length('.error:not(:empty)', 'margin'));
  assert.equal(shape('promptGap'), length('.prompt,.help,.resend', 'margin-top'));
  assert.equal(shape('fieldButtonGap'), length('#page .field+.primary', 'margin-top'));
  assert.equal(shape('consentBlockGap'), part('.consent', 'margin', 0));
  assert.equal(shape('consentBlockBottom'), part('.consent', 'margin', 2));
  assert.equal(shape('consentRowGap'), part('.consent>div', 'margin', 0));
  assert.equal(shape('consentRowHeight'), length('.consent>div', 'min-height'));
  assert.equal(shape('consentHitSlop'), -length('.consent input:after', 'top'));
  assert.equal(shape('boxGap'), part('.consent input', 'margin', 1));
  assert.equal(shape('heroLeadGap'), part('.intro p', 'margin', 0));
  assert.equal(shape('heroLeadBottom'), part('.intro p', 'margin', 2));
  assert.equal(shape('heroLeadGapCompact'), part('.intro p', 'margin', 0, COMPACT));
  assert.equal(shape('heroLeadBottomCompact'), part('.intro p', 'margin', 2, COMPACT));
  assert.equal(shape('heroLeadMaxWidth'), length('.intro p', 'max-width'));
  assert.equal(shape('heroMinHeight'), part('.visual', 'flex', 2));
  assert.equal(shape('heroMinHeightCompact'), length('.visual', 'flex-basis', COMPACT));
  assert.equal(shape('legalMarginTop'), length('.legal', 'margin-top'));
  assert.equal(shape('legalMarginTopCompact'), length('.legal', 'margin-top', COMPACT));
  assert.equal(shape('legalGap'), part('.legal span', 'margin', 1));
});

test('the code cells, the tick box and the pager are the kit’s boxes', () => {
  assert.equal(shape('codeGap'), length('.codewrap', 'gap'));
  assert.equal(shape('codeTopGap'), part('.codewrap', 'margin', 0));
  assert.equal(shape('codeBottomGap'), part('.codewrap', 'margin', 2));
  assert.equal(shape('codeCellHeight'), length('.codewrap span', 'height'));
  assert.equal(shape('codeCellRadius'), length('.codewrap span', 'border-radius'));
  assert.equal(shape('codeCellBorder'), length('.codewrap span', 'border'));
  assert.equal(shape('codeRingWidth'), length('.codewrap:focus-within', 'outline'));
  assert.equal(shape('codeRingOffset'), length('.codewrap:focus-within', 'outline-offset'));
  assert.equal(typeNum('codeCell', 'fontSize'), remPx('.codewrap span', 'font-size'));
  assert.equal(shape('boxSize'), length('.consent input', 'width'));
  assert.equal(shape('boxRadius'), length('.consent input', 'border-radius'));
  assert.equal(shape('boxBorder'), length('.consent input', 'border'));
  assert.equal(shape('dotSize'), length('.dots button span', 'width'));
  assert.equal(shape('dotActiveWidth'), length('.dots button.active span', 'width'));
  assert.equal(shape('dotTapWidth'), length('.dots button', 'width'));
  assert.equal(shape('dotTapWidthCompact'), length('.dots button', 'width', '(max-width:360px)'));
  assert.equal(shape('dotHeight'), length('.dots button', 'min-height'));
  assert.equal(shape('dotIdleOpacity'), length('.dots button span', 'opacity'));
});

test('the success panel is the kit’s celebrate block', () => {
  assert.equal(shape('celebrateSize'), length('.celebrate', 'width'));
  // `box-shadow:0 0 0 16px var(--soft)` is offset-x, offset-y, blur, SPREAD — the spread is the halo, so
  // index 3. Index 2 would pin a blur the kit never applies.
  assert.equal(shape('celebrateHalo'), part('.celebrate', 'box-shadow', 3));
  assert.equal(shape('celebrateBottomGap'), length('.celebrate', 'margin-bottom'));
  assert.equal(shape('starSizeLarge'), length('.celebrate svg:last-child', 'width'));
  assert.equal(shape('doneParaTop'), part('.done p', 'margin', 0));
  assert.equal(shape('doneParaBottom'), part('.done p', 'margin', 2));
  assert.match(decl('.celebrate', 'box-shadow'), /var\(--soft\)/, 'the halo colour is no longer --soft');
  assert.match(decl('.celebrate', 'background'), /var\(--brand\)/, 'the halo disc is no longer --brand');
  assert.match(decl('.done', 'background'), /linear-gradient\(var\(--soft\),\s*var\(--paper\)\)/, '.done fade changed');
});

test('motion durations and keyframe values are the kit’s', () => {
  assert.equal(motion('rise', 'duration'), seconds('.sheet', 'animation'), 'KitMotion.rise vs .sheet');
  assert.equal(motion('riseDialog', 'duration'), seconds('.dialog', 'animation'), 'KitMotion.riseDialog vs .dialog');
  assert.equal(motion('fade', 'duration'), seconds('.art', 'animation'), 'KitMotion.fade vs .art');
  assert.equal(motion('reveal', 'duration'), seconds('.splash .logo', 'animation'), 'KitMotion.reveal vs .splash');
  assert.equal(motion('revealDone', 'duration'), seconds('.celebrate', 'animation'), 'KitMotion.revealDone');
  assert.equal(flat('pressDuration'), seconds('button', 'transition'));
  assert.equal(motion('rise', 'fromY'), keyframeFrom('rise', 'translateY'));
  assert.equal(motion('rise', 'fromOpacity'), keyframeFrom('rise', 'opacity'));
  assert.equal(motion('fade', 'fromOpacity'), keyframeFrom('fade', 'opacity'));
  assert.equal(motion('reveal', 'fromScale'), keyframeFrom('reveal', 'scale'));
  assert.equal(motion('reveal', 'fromOpacity'), keyframeFrom('reveal', 'opacity'));
  assert.equal(flat('pressScale'), num(decl('button:active', 'transform')), 'button:active scale');
  assert.equal(motion('riseDialog', 'fromY'), motion('rise', 'fromY'), 'the dialog sheet no longer shares @keyframes rise');

  // Reduced motion is a requirement in the kit, not a nicety: `*{animation:none!important}`.
  assert.ok(RULES.some((r) => r.at === '(prefers-reduced-motion:reduce)'), 'the kit dropped its reduced-motion rule');
  assert.match(SHEET, /isReduceMotionEnabled/, 'kitMotion.ts stopped honouring it');
});

test('gradients and translucent fills are the kit’s colours', () => {
  // The header's scrim is declared twice (:139 at 100deg, :260 at 120deg); the later rule is the design.
  assert.equal(color('headerScrimFrom'), rgba(hexes('header:after', 'background')[0]));
  assert.equal(color('headerScrimTo'), rgba(hexes('header:after', 'background')[1]));
  assert.equal(color('heroScrimTop'), rgba(hexes('.visual:after', 'background')[0]));
  assert.equal(color('heroScrimBottom'), rgba(hexes('.visual:after', 'background')[1]));
  // `transparent` is written as the first stop's hue at zero alpha because RN interpolates in
  // non-premultiplied space, so a mid colour that disagrees is a visible band across the photo.
  const top = hexes('.visual:after', 'background')[0];
  const [tr, tg, tb] = [1, 3, 5].map((i) => parseInt(top.slice(i, i + 2), 16));
  assert.equal(color('heroScrimMid'), `rgba(${tr},${tg},${tb},0)`, 'the vignette’s transparent stop drifted');
  assert.deepEqual(
    numList('KitScrim', 'hero', 'locations'),
    [0, ...[...decl('.visual:after', 'background').matchAll(/(\d+)%/g)].map((m) => Number(m[1]) / 100)],
    'KitScrim.hero.locations vs .visual:after stops',
  );
  assert.equal(color('glass'), rgba(hexIn('.topline .round', 'background')));
  assert.equal(color('glassLine'), rgba(hexIn('.topline .round', 'border')));
  assert.equal(color('veil'), rgba(hexIn('.veil', 'background')));
  // `.splash{background:radial-gradient(ellipse at 50% 15%,#925fff,transparent 70%),#5323dd}` — the glow
  // is the first colour in the stack and the flat base is the last.
  const splash = hexes('.splash', 'background');
  assert.equal(splash.length, 2, 'the splash background no longer has a glow over a flat base');
  assert.equal(color('splashGlow'), splash[0]);
  assert.equal(color('splashBase'), splash[splash.length - 1]);
  assert.ok(src.includes(decl('.primary', 'box-shadow')), 'KitShadow.primary.web is not the kit’s own shadow string');
  assert.ok(src.includes(decl('.tabs .on', 'box-shadow')), 'KitShadow.tab.web is not the kit’s own shadow string');
});

test('the type scale converts from rem at the kit’s root', () => {
  // `p` inherits :host's 16px — the stylesheet never restyles it, which is what makes 16 correct.
  assert.deepEqual(found('p', 'font-size', BASE), [], 'p gained a font-size; body copy needs re-measuring');
  assert.equal(typeNum('body', 'fontSize'), ROOT);
  const scale: readonly [string, string, string][] = [
    ['heroTitle', '.intro h1', BASE],
    ['heroTitleCompact', '.intro h1', COMPACT],
    ['doneTitle', '.done h1', BASE],
    ['sheetTitle', '.sheet h1', BASE],
    ['sheetTitleCompact', '.sheet h1', COMPACT],
    ['sheetBody', '.sheet>p', BASE],
    ['heroBody', '.intro p', BASE],
    ['heroBodyCompact', '.intro p', COMPACT],
    ['fieldLabel', '.field', BASE],
    ['button', '.primary,.secondary,.outline', BASE],
    ['buttonOutline', '.outline,.device', BASE],
    ['link', '.link', BASE],
    ['linkQuiet', '.example .link', BASE],
    ['consent', '.consent>div', BASE],
    ['error', '.error:not(:empty)', BASE],
    ['legalLink', '.legal .link', BASE],
    ['legalLinkCompact', '.legal .link', COMPACT],
    ['logo', '.logo', BASE],
    ['splashLogo', '.splash .logo', BASE],
    ['pill', '.tour', BASE],
    ['tab', '.tabs button', BASE],
    ['dial', '.dial', BASE],
    ['region', '.region', BASE],
    ['docH2', 'h2', BASE],
    ['utility', 'small', BASE],
    ['prompt', '.prompt,.help,.resend', BASE],
  ];
  for (const [name, selector, cond] of scale) {
    assert.equal(
      typeNum(name, 'fontSize'),
      remPx(selector, 'font-size', cond),
      `KitType.${name} ≠ ${selector}{font-size}${cond ? ` @media ${cond}` : ''}`,
    );
  }
  // `.intro h1,.done h1` share a rule at styles.css:80 and `.done h1` narrows it at :197. Taking the first
  // match would set the success heading in the welcome size.
  assert.ok(typeNum('doneTitle', 'fontSize') < typeNum('heroTitle', 'fontSize'), 'the later .done h1 rule was skipped');
});

test('letter-spacing crosses over as the absolute value the kit wrote', () => {
  const tracking: readonly [string, string][] = [
    ['heroTitle', '.intro h1'],
    ['doneTitle', '.done h1'],
    ['sheetTitle', '.sheet h1'],
    ['body', 'p'],
    ['button', 'button'],
    ['logo', '.logo'],
    ['splashLogo', '.splash .logo'],
    ['docH2', 'h1,h2'],
  ];
  for (const [name, selector] of tracking) {
    assert.equal(typeNum(name, 'letterSpacing'), length(selector, 'letter-spacing'), `KitType.${name} tracking vs ${selector}`);
  }
});

test('the compact query the app tests is the kit’s compact query', () => {
  assert.match(src, /width <= 365 \|\| height <= 730/, 'isCompactViewport drifted from the media query');
  assert.ok(RULES.some((r) => r.at === COMPACT), `the kit no longer has a @media ${COMPACT} block`);
});
