import { Platform } from 'react-native';
import { BRAND_FONT_FAMILIES } from '@/constants/tokens';

/**
 * Spotlight Welcome Kit — concept 4 "Signature", transcribed for React Native.
 *
 * This module is the single source of truth for the redesigned pre-auth screens
 * (splash, welcome, sign-up, sign-in, the legal sheet). Every value below is copied from the
 * kit's `styles.css` for `#phone.c4` — the default purple theme, the only concept the kit
 * ships sign-up and sign-in previews for — converted from `rem` at the kit's own 16px root and
 * rounded to whole pixels. Where the kit uses a CSS feature React Native does not have, the
 * nearest faithful equivalent is used and the difference is recorded at the call site, so a
 * designer reading this file can tell a transcription from a substitution.
 *
 * WHY A SEPARATE MODULE RATHER THAN `Colors`/`Typography` IN src/constants/tokens.ts
 * `tokens.ts` feeds about sixty modules across the whole super-app (931 files import
 * PrimaryButton alone). The kit's purple #6633ed and the shipped brand purple #340075 are
 * different decisions, and rewriting the global tokens would push a pre-launch design
 * exploration into the home grid, the wallet and the marketplace in one commit. Keeping the
 * kit's values scoped here makes the boundary explicit: a screen that imports this file is a
 * screen that follows the kit, and nothing else moves. When the brand refresh is approved,
 * these tokens graduate into `tokens.ts` and this file is deleted.
 *
 * ONE IMPORT FROM `tokens.ts`, and it is deliberate: the typeface. `styles.css` sets the prototype
 * in `SWMan` — the kit's `@font-face` alias for the two Manrope cuts it embeds — and Manrope exists
 * nowhere else in this product. The home grid, the wallet and every module screen render Plus Jakarta
 * Sans, and a second typeface appearing the moment you tap
 * "Create free account" reads as two apps rather than a redesign of one. So `KitFont` below names the
 * shipped brand families and nothing else in this file comes from the app theme: the sizes, weights,
 * line-heights and tracking are still the kit's, transcribed from `styles.css` rule by rule. The
 * family is the only token in here that is not the kit's, and `tests/unit/auth/welcomeKit.spec.ts`
 * pins exactly that — it compares every type value against the stylesheet, and the one mismatch it
 * requires is on `font-family`.
 *
 * The kit's own caveats, carried over deliberately:
 *  • the four-point mark in the prototype is pre-final brand artwork ("replace with final
 *    approved brand artwork before launch"), so the screens keep the shipping app icon
 *    (SpotlightLogo) and take only the kit's wordmark typography;
 *  • the kit is a browser prototype, so `backdrop-filter` (the dialog veil) and
 *    `env(safe-area-inset-*)` have no direct RN equivalent — the veil is a flat tint and the
 *    insets come from react-native-safe-area-context;
 *  • every demo affordance is excluded by design, not by omission: the concept switcher, the
 *    theme toggle, "Fill sample details", the "Interactive demo · Use fictional details only"
 *    note and the fictional password rules. The kit's own release checklist asks for their
 *    removal in a shipping build.
 */

// ── Palette ───────────────────────────────────────────────────────────────────────────────
// `#phone` re-declares --muted, --sub and --line over `.stage`, so the phone-scoped values are
// the ones the screens use.
export const KitColor = {
  brand: '#6633ed',
  onBrand: '#ffffff',
  ink: '#19162b',
  paper: '#ffffff',
  /** Body copy, secondary labels. */
  sub: '#605f70',
  /** Input and segmented-control fill. */
  muted: '#f5f5f9',
  /** Hairline borders. */
  line: '#e4e4ed',
  /** Tinted fill: secondary button, checked-row background, focus ring. */
  soft: '#eee9ff',
  /** `:focus-visible` outline colour. */
  focus: '#9375ff',
  /** Validation copy — the kit's own red, not the app's #BA1A1A. */
  error: '#b32623',
  /** Unchecked tickbox border. */
  boxLine: '#878698',
  toastBg: '#19162b',

  // Hero and header photography.
  photoFallback: '#6746a1',
  headerBase: '#34147f',
  /**
   * `header:after`, last declaration wins: `linear-gradient(120deg,#200d55b0,#2c1053a3)`.
   * The earlier 100deg rule at styles.css:139 is overridden by styles.css:260, so the 120deg
   * pair is what actually renders — 120deg maps to start {0.067,0.25} / end {0.933,0.75}.
   */
  headerScrimFrom: 'rgba(32,13,85,0.69)',
  headerScrimTo: 'rgba(44,16,83,0.64)',
  headerScrimStart: { x: 0.067, y: 0.25 },
  headerScrimEnd: { x: 0.933, y: 0.75 },
  /**
   * `.visual:after,header:after{background:linear-gradient(#1606247a,transparent 29%,
   * transparent 58%,#150721a6 99%)}` — the hero vignette, top to bottom.
   * `transparent` is written as the same hue at zero alpha: React Native interpolates in
   * non-premultiplied space, so a literal `transparent` would fade through grey.
   */
  heroScrimTop: 'rgba(22,6,36,0.48)',
  heroScrimMid: 'rgba(22,6,36,0)',
  heroScrimBottom: 'rgba(21,7,33,0.65)',
  /** `.topline .round, .tour` — the glass pill. No backdrop-filter in RN: see the note above. */
  glass: 'rgba(24,19,33,0.33)',
  glassLine: 'rgba(255,255,255,0.34)',
  /** `.splash` — radial #925fff at 50% 15% over #5323dd. */
  splashGlow: '#925fff',
  splashBase: '#5323dd',
  /** `.veil` — #0c092456 (blur 4px is unavailable without a native module). */
  veil: 'rgba(12,9,36,0.34)',
} as const;

/**
 * The hero vignette as an `expo-linear-gradient` argument pair. `locations` matters here: CSS holds
 * the middle of the window clear from 29% to 58%, and a LinearGradient that is left to distribute
 * four stops evenly paints a grey band across the photograph instead.
 *
 * `transparent` is written as the same hue at zero alpha because React Native interpolates in
 * non-premultiplied space — a literal transparent stop would drag the fade through black.
 */
export const KitScrim = {
  /** `.visual:after{background:linear-gradient(#1606247a,transparent 29%,transparent 58%,#150721a6 99%)}` */
  hero: {
    colors: [
      KitColor.heroScrimTop,
      KitColor.heroScrimMid,
      KitColor.heroScrimMid,
      KitColor.heroScrimBottom,
    ],
    locations: [0, 0.29, 0.58, 0.99],
  },
} as const;

// ── Type ──────────────────────────────────────────────────────────────────────────────────
// The kit sets two weights, 400 and 700, and `em{font-style:normal;color:var(--brand)}` is its
// accent device — emphasis is a colour change, not a third weight. Those two weights map onto the
// brand families the rest of the app already loads, so the pre-auth screens keep the kit's type
// scale in the product's own face. See the note at the top of this file for why the family is the
// one token taken from `tokens.ts`, and src/lib/brandFonts.ts for why nothing has to wait on it:
// app/_layout.tsx gates the first paint on 400/500/600/700, so both faces a kit screen asks for
// exist before any route under that layout renders.
export const KitFont = {
  regular: BRAND_FONT_FAMILIES['400'],
  bold: BRAND_FONT_FAMILIES['700'],
} as const;

/**
 * `letterSpacing` is carried through from the kit as an absolute px value, which is what CSS
 * `letter-spacing` is. The repo's own warning in tokens.ts (39 drifted call sites) applies when
 * a size here is overridden: re-state the spacing too, or scale it with the size.
 */
export const KitType = {
  /** `.intro h1` — 2.52rem / 1.08 / -1.94px. */
  heroTitle: {
    fontFamily: KitFont.bold, fontSize: 40, lineHeight: 43, letterSpacing: -1.94, fontWeight: '700' as const,
  },
  /** `@media(max-width:365px),(max-height:730px) .intro h1` — 2.08rem. */
  heroTitleCompact: {
    fontFamily: KitFont.bold, fontSize: 33, lineHeight: 36, letterSpacing: -1.94, fontWeight: '700' as const,
  },
  /**
   * `.done h1` — line 80 gives `.intro h1,.done h1` 2.52rem / 1.08 / -1.94px, then line 197 narrows
   * the success heading to 2.1rem. The later rule wins, so the celebrate screen is smaller than the
   * welcome one rather than the same size.
   */
  doneTitle: {
    fontFamily: KitFont.bold, fontSize: 34, lineHeight: 36, letterSpacing: -1.94, fontWeight: '700' as const,
  },
  /** `.sheet h1` — 1.87rem / 1.17 / -1.3px. */
  sheetTitle: {
    fontFamily: KitFont.bold, fontSize: 30, lineHeight: 35, letterSpacing: -1.3, fontWeight: '700' as const,
  },
  sheetTitleCompact: {
    fontFamily: KitFont.bold, fontSize: 27, lineHeight: 32, letterSpacing: -1.3, fontWeight: '700' as const,
  },
  /** `p` — 1rem / 1.5 / -0.16px, in --sub. */
  body: {
    fontFamily: KitFont.regular, fontSize: 16, lineHeight: 24, letterSpacing: -0.16, fontWeight: '400' as const,
  },
  /** `.intro p` — 1rem / 1.48, centred, max-width 355. */
  heroBody: {
    fontFamily: KitFont.regular, fontSize: 16, lineHeight: 24, letterSpacing: -0.16, fontWeight: '400' as const,
  },
  heroBodyCompact: {
    fontFamily: KitFont.regular, fontSize: 15, lineHeight: 22, letterSpacing: -0.16, fontWeight: '400' as const,
  },
  /** `.sheet>p` — 0.98rem. */
  sheetBody: {
    fontFamily: KitFont.regular, fontSize: 16, lineHeight: 24, letterSpacing: -0.16, fontWeight: '400' as const,
  },
  /** `.field` label — 0.89rem / 700 / 1.4. */
  fieldLabel: {
    fontFamily: KitFont.bold, fontSize: 14, lineHeight: 20, fontWeight: '700' as const,
  },
  /** `.primary,.secondary,.outline` — 1rem / 700 / -0.23px. */
  button: {
    fontFamily: KitFont.bold, fontSize: 16, lineHeight: 22, letterSpacing: -0.23, fontWeight: '700' as const,
  },
  /** `.outline,.device` — 0.93rem. */
  buttonOutline: {
    fontFamily: KitFont.bold, fontSize: 15, lineHeight: 21, letterSpacing: -0.23, fontWeight: '700' as const,
  },
  /** `.link` — 0.91rem / 700. */
  link: {
    fontFamily: KitFont.bold, fontSize: 15, lineHeight: 20, letterSpacing: -0.23, fontWeight: '700' as const,
  },
  /** `.example .link,.between .link` — 0.84rem. */
  linkQuiet: {
    fontFamily: KitFont.bold, fontSize: 13, lineHeight: 18, letterSpacing: -0.23, fontWeight: '700' as const,
  },
  /** `.consent>div` — 0.875rem / 1.55. */
  consent: {
    fontFamily: KitFont.regular, fontSize: 14, lineHeight: 22, letterSpacing: -0.16, fontWeight: '400' as const,
  },
  /** `.error:not(:empty)` — 0.9rem / 1.45. */
  error: {
    fontFamily: KitFont.regular, fontSize: 14, lineHeight: 20, letterSpacing: -0.16, fontWeight: '400' as const,
  },
  /** `.legal .link` — 0.79rem / 400. */
  legalLink: {
    fontFamily: KitFont.regular, fontSize: 13, lineHeight: 18, letterSpacing: -0.16, fontWeight: '400' as const,
  },
  legalLinkCompact: {
    fontFamily: KitFont.regular, fontSize: 12, lineHeight: 17, letterSpacing: -0.16, fontWeight: '400' as const,
  },
  /** `.logo` — 1.38rem / 700 / 1.1 / -1.3px. */
  logo: {
    fontFamily: KitFont.bold, fontSize: 22, lineHeight: 24, letterSpacing: -1.3, fontWeight: '700' as const,
  },
  /** `.splash .logo` — 2.65rem / -2.3px. */
  splashLogo: {
    fontFamily: KitFont.bold, fontSize: 42, lineHeight: 47, letterSpacing: -2.3, fontWeight: '700' as const,
  },
  /** `.tour` — 0.85rem. */
  pill: {
    fontFamily: KitFont.bold, fontSize: 14, lineHeight: 20, letterSpacing: -0.23, fontWeight: '700' as const,
  },
  /** `.tabs button` — 0.91rem. */
  tab: {
    fontFamily: KitFont.bold, fontSize: 15, lineHeight: 20, letterSpacing: -0.23, fontWeight: '700' as const,
  },
  /**
   * `.dial` — the same 0.91rem, and the same 700/-0.23 the global `button` rule carries, because in
   * the kit the country selector *is* a button (`button('country',…,'dial')`, app.js:100).
   */
  dial: {
    fontFamily: KitFont.bold, fontSize: 15, lineHeight: 20, letterSpacing: -0.23, fontWeight: '700' as const,
  },
  /**
   * `.region` — 0.94rem on a `button`, so 700 / -0.23 from the global rule. It lands on the same
   * 15px as `.dial`'s 0.91rem, and is kept as a separate name so each screen reads the rule it
   * came from rather than a shared "medium button" alias the stylesheet does not have.
   */
  region: {
    fontFamily: KitFont.bold, fontSize: 15, lineHeight: 20, letterSpacing: -0.23, fontWeight: '700' as const,
  },
  /**
   * `h2` — 1.38rem / 1.12 / -1.25px (legal document section heads, and the dialog title).
   */
  docH2: {
    fontFamily: KitFont.bold, fontSize: 22, lineHeight: 25, letterSpacing: -1.25, fontWeight: '700' as const,
  },
  /**
   * `h3` — the one heading the stylesheet never restyles. `h1,h2,h3,p{margin:0}` (line 3) removes
   * the UA margin and `h1,h2{line-height:1.12;letter-spacing:-1.25px}` (line 5) skips h3, so the
   * browser's own `h3{font-size:1.17em}` survives on the 16px host font: 18.7px, normal line-height
   * (≈1.17 → 22), default tracking, weight 700 from line 4. Writing 17px or inheriting the h2
   * tracking would be inventing a rule the concept does not have.
   */
  docH3: {
    fontFamily: KitFont.bold, fontSize: 19, lineHeight: 22, fontWeight: '700' as const,
  },
  /** `.demo,.example` — 0.84/0.79rem utility copy. */
  utility: {
    fontFamily: KitFont.regular, fontSize: 13, lineHeight: 19, letterSpacing: -0.16, fontWeight: '400' as const,
  },
  /**
   * `.codewrap span` — 1.5rem on a bare span at weight 700. The stylesheet's letter-spacing rules
   * belong to `p` (-0.16) and `button` (-0.23); a span is neither, so the tracking is left alone.
   */
  codeCell: {
    fontFamily: KitFont.bold, fontSize: 24, lineHeight: 30, fontWeight: '700' as const,
  },
  /**
   * `.prompt,.help,.resend{font-size:.91rem;text-align:center;margin-top:9px}` — 0.91rem on a plain
   * div. No letter-spacing and a normal line-height: the stylesheet only sets those on `p` and
   * `button`, and the row itself is neither. What sits *inside* it is a `button.link`, and takes the
   * 15px/700/-0.23 brand treatment from there rather than anything from this rule.
   */
  prompt: {
    fontFamily: KitFont.regular, fontSize: 15, lineHeight: 19, fontWeight: '400' as const,
  },
} as const;

// ── Shape ─────────────────────────────────────────────────────────────────────────────────
export const KitShape = {
  /** `--pad`: 24px, 18px on a small viewport. */
  pad: 24,
  padCompact: 18,

  /** `.intro` — the raised panel on the welcome screen. */
  panelRadius: [32, 32, 0, 0] as [number, number, number, number],
  panelPullUp: -30,
  panelPadTop: 27,
  panelPadTopCompact: 21,
  panelPadBottom: 8,

  /** `.sheet` — the raised panel on the form screens. */
  sheetRadius: [32, 32, 0, 0] as [number, number, number, number],
  sheetPullUp: -35,
  sheetPadTop: 25,
  sheetPadTopCompact: 22,
  sheetPadBottom: 18,

  /** `header` — the photo band above the sheet. */
  headerHeight: 132,
  headerHeightCompact: 114,

  /**
   * `.topline` — `padding:calc(14px + safe-top) 18px 10px 22px` over the welcome hero,
   * `calc(9px + safe-top) 14px 9px` when compact. The version inside `header` is different
   * (see headerTopline) and the safe-area top is supplied by useSafeAreaInsets at the call site.
   */
  toplinePad: { top: 14, right: 18, bottom: 10, left: 22 },
  toplinePadCompact: { top: 9, right: 14, bottom: 9, left: 14 },
  /** `header .topline{padding:calc(20px + safe-top) 17px 0}`, 12px top when compact. */
  headerToplinePad: { top: 20, right: 17, bottom: 0, left: 17 },
  headerToplinePadCompactTop: 12,

  /** `.sheet>p{margin:7px 0 14px}` */
  sheetLeadGap: 7,
  sheetLeadBottom: 14,
  /** `.intro p{margin:12px auto 22px;max-width:355px}`, 10/16 when compact. */
  heroLeadGap: 12,
  heroLeadBottom: 22,
  heroLeadGapCompact: 10,
  heroLeadBottomCompact: 16,
  heroLeadMaxWidth: 355,
  /** `.field{margin:15px 0 6px}` and `.field input{margin-top:7px}`. */
  fieldTopGap: 15,
  fieldBottomGap: 6,
  /**
   * `.consent{margin:8px 0 14px}`, `.consent>div{margin:9px 0}`. The 8px top never renders: with no
   * padding or border on `.consent`, it collapses with the first row's 9px and the larger wins, so
   * the block's true gap above is 9 and below is 14 (max of 14 and the last row's 9). RN adds
   * instead of collapsing, so a block is written with the collapsed numbers and the 8 stays here as
   * the stylesheet's own value.
   */
  consentBlockGap: 8,
  consentBlockTop: 9,
  consentBlockBottom: 14,
  /** `#page .field+.primary,#page .error:empty+.primary{margin-top:8px}` — a submit right after a field. */
  fieldButtonGap: 8,
  /** `.error:not(:empty){margin:12px 0}` */
  errorGap: 12,
  /** `.prompt,.help,.resend{margin-top:9px}` */
  promptGap: 9,
  /** `.legal{margin-top:7px}`, 1px when compact. */
  legalMarginTop: 7,
  legalMarginTopCompact: 1,

  /** `.primary,.secondary,.outline` */
  buttonHeight: 54,
  buttonHeightCompact: 49,
  buttonRadius: 17,
  buttonPadH: 13,
  secondaryGap: 11,

  /** `.entry,.field input` */
  inputHeight: 54,
  inputRadius: 15,
  inputBorder: 1,
  inputPadH: 14,
  /** `.entry{padding:0 6px 0 14px}` with `.entry input{min-height:49px}` inside. */
  entryPadRight: 6,
  /** `@media(max-width:365px),(max-height:730px){.entry{padding-left:10px}}` */
  entryPadLeftCompact: 10,
  entryInputHeight: 49,
  focusRing: 3,
  labelGap: 7,
  /** `#strength{display:block;margin-top:7px}` — the `small` policy line under a password box. */
  hintGap: 7,

  /**
   * `.dial` — the country button inside `.entry`: `padding-right:10px` clears the hairline the
   * `:after` pseudo-element draws at its right edge (1×24 in --line), and `margin-right:12px` is the
   * gap to the number, 9px in the compact query (styles.css:152-154, 235).
   */
  dialPadRight: 10,
  dialGap: 12,
  dialGapCompact: 9,
  dialRuleWidth: 1,
  dialRuleHeight: 24,
  /** `.dial svg{margin-left:5px}` */
  dialIconGap: 5,
  /** `flag(code)` renders an emoji at `.dial`'s own size. */
  dialFlagSize: 15,

  /** `.tabs` segmented control. */
  tabsRadius: 15,
  tabsPad: 4,
  tabRadius: 12,

  /**
   * `.codewrap` — the six cells of a verification code. The kit lays them out as
   * `grid-template-columns:repeat(6,1fr)`; the port uses `flex:1` with the same 7px gap, which is
   * identical at six cells and keeps the geometry for the eight-digit codes this backend issues
   * (src/features/auth/otp.ts `otpLength`). `.codewrap{margin:29px 0 12px}`: the 29 is the gap under
   * the lead paragraph, the 12 sits above whatever follows.
   */
  codeGap: 7,
  codeTopGap: 29,
  codeBottomGap: 12,
  /** `.codewrap span{height:60px;border:1px solid var(--line);background:var(--muted);border-radius:14px}` */
  codeCellHeight: 60,
  codeCellRadius: 14,
  codeCellBorder: 1,
  /**
   * `.codewrap:focus-within{outline:2px solid var(--brand);outline-offset:4px;border-radius:14px}` —
   * one ring around the whole grid, not per cell. An outset CSS outline draws at
   * border-radius + offset, so the ring's own radius is 14 + 4.
   */
  codeRingWidth: 2,
  codeRingOffset: 4,

  /** `.consent input` — 22px box, 6px radius, 1.6px border. */
  boxSize: 22,
  boxRadius: 6,
  boxBorder: 1.6,
  boxGap: 12,
  consentRowHeight: 44,
  consentRowGap: 9,
  /** `.consent input:after{inset:-10px}` — the box's own 42px tap area. */
  consentHitSlop: 10,

  /** `.round` */
  roundSize: 44,

  /** `.tour` pill — `padding:0 15px`, 12px below 360. */
  pillRadius: 30,
  pillPadH: 15,
  pillPadHCompact: 12,

  /**
   * `.dots` — `.dots button{width:29px}` is overridden at the end of styles.css by
   * `.dots button{min-height:44px;width:35px}`, then back to 30px under `max-width:360px`.
   */
  dotSize: 7,
  dotActiveWidth: 23,
  dotTapWidth: 35,
  dotTapWidthCompact: 30,
  dotHeight: 44,
  dotIdleOpacity: 0.53,
  photoActionsBottom: 44,
  photoActionsBottomCompact: 37,
  photoActionsLeft: 18,
  photoActionsRight: 20,

  /** `.visual{flex:1 0 260px}` */
  heroMinHeight: 260,
  heroMinHeightCompact: 228,

  /** `.dialog{max-height:92%}` and `.dialogtop{padding:12px 13px 6px var(--pad)}`. */
  dialogRadius: [26, 26, 0, 0] as [number, number, number, number],
  dialogMaxHeight: 0.92,
  dialogTopPadTop: 12,
  dialogTopPadH: 13,
  dialogTopPadBottom: 6,
  /** `.body{padding:0 var(--pad) calc(20px + safe-bottom)}` */
  dialogBodyPadBottom: 20,
  /**
   * `.body p{margin:8px 0 18px}` against `h1,h2,h3,p{margin:0}`. `.body` is `overflow:auto`, which
   * makes it a block formatting context, so the first paragraph's 8px top margin renders instead of
   * escaping the container. Because headings have no margins, every gap in the sheet is decided by
   * the block that *precedes* it: 18px after a paragraph or list, 8px after a heading.
   */
  docParaGap: 8,
  docBlockGap: 18,
  /** `.account,.sample{margin:14px 0;background:var(--soft);border-radius:14px;padding:5px 12px}` */
  docMetaGap: 14,
  docMetaRadius: 14,
  docMetaPadV: 12,
  docMetaPadH: 14,
  /** Label column of the meta block — the app's own document shape, not the kit's. */
  docMetaLabelWidth: 104,
  /** `.region{padding:10px 0;min-height:52px;border-bottom:1px solid var(--line)}` */
  regionPadV: 10,
  regionMinHeight: 52,

  /**
   * `.done`/`.celebrate` — the success panel. `.celebrate{width:100px;background:var(--brand);
   * color:var(--on);border-radius:50%;box-shadow:0 0 0 16px var(--soft);margin-bottom:45px}` with a
   * 52px Check inside, and the two `star` SVGs at `left:-44px;bottom:10%` and
   * `right:-40px;top:-5px` (the trailing one drawn 45px, the leading one at its own 30). `.done p`
   * carries 16px above and 30 below.
   */
  celebrateSize: 100,
  celebrateHalo: 16,
  celebrateIcon: 52,
  celebrateBottomGap: 45,
  starSize: 30,
  starSizeLarge: 45,
  doneParaTop: 16,
  doneParaBottom: 30,

  /** `.legal` row. */
  legalGap: 9,
} as const;

// ── Motion ────────────────────────────────────────────────────────────────────────────────
// `rise .29s ease-out` (`.sheet`), `rise .24s` (`.dialog`), `fade .36s` (`.art`), `reveal .72s`
// (`.splash .logo`), `button:active{transform:scale(.97)}` with `transition:transform .14s`, and
// `@media(prefers-reduced-motion:reduce){animation:none;transition:none}` — the last one is
// honoured through AccessibilityInfo in src/lib/kitMotion.ts (useReduceMotion, useKitPress).
export const KitMotion = {
  rise: { duration: 290, fromY: 28, fromOpacity: 0.8 },
  riseDialog: { duration: 240, fromY: 28, fromOpacity: 0.8 },
  fade: { duration: 360, fromOpacity: 0.72 },
  reveal: { duration: 720, fromScale: 0.85, fromOpacity: 0 },
  /** `.celebrate{animation:reveal .44s ease-out}` — the same keyframes, half the splash's time. */
  revealDone: { duration: 440, fromScale: 0.85, fromOpacity: 0 },
  pressScale: 0.97,
  pressDuration: 140,
} as const;

/** `@media(max-width:365px),(max-height:730px)` — the kit's single compact breakpoint. */
export function isCompactViewport(width: number, height: number): boolean {
  return width <= 365 || height <= 730;
}

export function kitPad(compact: boolean): number {
  return compact ? KitShape.padCompact : KitShape.pad;
}

// ── Sprite geometry ───────────────────────────────────────────────────────────────────────
// The kit's photography is two square contact sheets, not individual pictures: `life.webp` is a
// 2×2 grid and `events.webp` is a 3×3 grid, each 1254px on a side. `.photo:before` is a square
// window onto the sheet, drawn at `background-size: 200% 200%` (life) or `300% 300%` (events)
// and slid to the cell by `background-position`, so one cell fills the window exactly.
//
// app.js:39 is the position arithmetic: `--x:${i>=4?(i-4)%3*50:i%2*100}%`,
// `--y:${i>=4?Math.floor((i-4)/3)*50:Math.floor(i/2)*100}%`. That is CSS percentage
// positioning, which aligns the pos% point of the image with the pos% point of the box, i.e. it
// shifts by -(imageWidth - boxWidth) * pos — for an n×n sheet that is `col/(n-1)*100`.
// sheetCell() + positionPercent() below reproduce it.
//
// Two more rules decide what the window is:
//  `.photo{container-type:size;--size:max(100cqw,100cqh)}` and
//  `.photo:before{width:var(--size);padding-top:var(--size);top:50%;transform:… scale(1.018)}`
// (styles.css:236-241, which override both the base `width:100%/scale(1.012)` at :57 and the
// hero's `top:53%` at :61). So the cell is a square whose side is the *larger* of the window's
// width and height, centred, drawn 1.8% overscale so no seam shows at the edge.
export const KitSheet = {
  /** life.webp — everyday life: the purple bomber jacket, the okrika ride, two friends laughing,
   *  a creator at a light panel. */
  life: {
    source: require('../../assets/images/welcome/life.webp'),
    cells: 2,
    /** Concept 4 cycles the four cells in this order (the kit's `[0,1,2,3][frame]`). */
    frames: [0, 1, 2, 3] as readonly number[],
  },
  /** events.webp — shows, food, campus, DJ, gallery. */
  events: {
    source: require('../../assets/images/welcome/events.webp'),
    cells: 3,
  },
  /** `.photo:before{top:50%}` — the cell is centred in the window by default. */
  centerY: 0.5,
  /** `header .photo:before{top:84%}` — the band sits high, so it shows the cell's lower part. */
  headerCenterY: 0.84,
  /** `transform:translate(-50%,-50%) scale(1.018)` — anti-seam overscale. */
  scale: 1.018,
  /** Concept 4's form-screen header cell: `photo([4,5,7,7,3][3])` → events cell index 3. */
  headerCell: 3,
} as const;

/** Cell index → {x,y} column/row on the sheet, matching the kit's own mapping. */
export function sheetCell(index: number, cells: number) {
  return { x: index % cells, y: Math.floor(index / cells) };
}

/**
 * The kit's `box-shadow` values, translated for both platforms.
 * `.primary{box-shadow:0 4px 12px #4d24b618}` — CSS blur 12px ≈ RN shadowRadius 6.
 */
export const KitShadow = {
  primary: Platform.select({
    default: {
      shadowColor: '#4d24b6',
      shadowOpacity: 0x18 / 255,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 4 },
      elevation: 2,
    },
    web: { boxShadow: '0 4px 12px #4d24b618' } as any,
  }),
  /** `.tabs .on{box-shadow:0 2px 7px #25204b0e}` */
  tab: Platform.select({
    default: {
      shadowColor: '#25204b',
      shadowOpacity: 0x0e / 255,
      shadowRadius: 3.5,
      shadowOffset: { width: 0, height: 2 },
      elevation: 1,
    },
    web: { boxShadow: '0 2px 7px #25204b0e' } as any,
  }),
} as const;
