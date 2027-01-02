// Signature Studio — the one design source for app/film-academy/**.
//
// Every value below is transcribed from the approved prototype (`App.js`
// StyleSheet, lines 93-102) so a reviewer can diff this file against the design
// instead of re-deriving it from a screenshot. Screens and kit components must
// take colours, sizes and metrics from here rather than the app-wide `Colors` /
// `Typography` / `Radius` scales; that substitution is what let the storefront
// drift from the approved look.
//
// Two deliberate departures from the prototype, both ruled by the spec:
//   • the `film-stills.png` sprite is not shipped (spec §3 out-of-scope). The
//     `still`/`hero`/`craft` slots are filled by `stills.ts` photo URIs.
//   • the prototype draws with Ionicons; this app's icon set is
//     lucide-react-native. `icons.ts` maps each design glyph to its lucide
//     counterpart so the silhouette of the UI is unchanged.

import { StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';

/**
 * Prototype palette (`T` in App.js:9). The seven brand hexes are spread from
 * `AcademyColors` rather than repeated here: that object is pinned to the
 * approved D4 values by tests/unit/filmAcademy/academy-theme.spec.ts, so the
 * token file stays the single authority. This adds the design's two aliases
 * (`purple`, `bg`) and the functional tints the brand set never carried.
 */
export const T = {
  ...AcademyColors,
  purple: AcademyColors.deep,
  bg: AcademyColors.cloud,
  white: '#FFFFFF',
  border: '#E8E8F1',
  green: '#168562',
  /** Body-copy violet-grey (`para`) — not `ink`, and not the muted caption grey. */
  body: '#454458',
  /** Notice box (info). */
  noticeBorder: '#E4DCFF',
  noticeBg: '#F8F5FF',
  noticeText: '#4B3674',
  /** Notice box (success). */
  successBorder: '#CCEEE0',
  successBg: '#E7F7EF',
  /**
   * Warning and failure boxes. The prototype needed neither — every demo state
   * was reachable, so `Info` has one neutral tint and one green — but this app
   * has refusals, expired papers and unpaid plans. These are the kit `Notice`
   * tones' values, kept here so a screen never carries its own amber or red;
   * `Notice.tsx` reads them from this file.
   */
  warnText: '#8A4B10',
  warnBg: '#FDF3E7',
  warnBorder: '#F1DCC2',
  failText: '#B42318',
  failBg: '#FBEAE8',
  failBorder: '#F5D5D0',
  /** Filter chip when active. */
  filterOnBorder: '#D9C8FF',
  /** Progress track. */
  track: '#E6E0F1',
  /** Unchecked box outline. */
  checkIdle: '#BFBBCB',
  /** "Enrolled" pill, and the done state on a classroom/assignment row (App.js:71). */
  enrolledBg: '#DDF5E9',
  /** Locked / not-yet-available row fill (App.js:71) — the third state tint. */
  locked: '#F1F0F5',
  /** Selected choice row fill. */
  choiceOnBg: '#FAF8FF',
  /** Active module row fill. */
  moduleActiveBg: '#F7F3FF',
  /** Craft-label scrim, and the play button's disc. */
  scrim: '#171023A8',
  playDisc: '#17112299',
  /** Hero sub-copy over film. */
  heroSub: '#F4F1FF',
  /** Tile well inside the classroom banner. */
  tileDeep: '#E2D8FF',
} as const;


/**
 * Prototype stylesheet, names and values verbatim. Add a key only when the
 * prototype has it; screen-specific styles belong in the screen.
 */
export const base = StyleSheet.create({
  root: { flex: 1, backgroundColor: T.white },
  flex: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },

  // ── chrome ────────────────────────────────────────────────────────────────
  header: { paddingHorizontal: 17, paddingVertical: 13, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderColor: T.border, backgroundColor: T.white, gap: 8 },
  wordmark: { fontSize: 25, fontWeight: '900', letterSpacing: -1.4, color: T.purple },
  brandMark: { width: 13, height: 12, backgroundColor: T.primary, transform: [{ rotate: '-12deg' }, { skewY: '-20deg' }], marginTop: -8, marginLeft: -6 },
  subbrand: { fontSize: 13, fontWeight: '700', color: T.muted },
  heading: { fontSize: 16, fontWeight: '800', color: T.ink, flex: 1, textAlign: 'center' },
  iconButton: { width: 42, height: 42, borderRadius: 12, backgroundColor: T.lavender, alignItems: 'center', justifyContent: 'center' },
  nav: { flexDirection: 'row', borderTopWidth: 1, borderColor: T.border, backgroundColor: T.white, minHeight: 64, paddingHorizontal: 4, paddingTop: 7, paddingBottom: 5 },
  navItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 46 },
  navText: { fontSize: 10, color: T.muted, fontWeight: '600' },
  sticky: { padding: 15, borderTopWidth: 1, borderColor: T.border, backgroundColor: T.white },

  // ── type ──────────────────────────────────────────────────────────────────
  body: { padding: 18 },
  title: { fontSize: 27, fontWeight: '800', letterSpacing: -0.8, color: T.ink, lineHeight: 31, marginBottom: 9 },
  section: { fontSize: 18, fontWeight: '800', letterSpacing: -0.4, color: T.ink },
  label: { fontSize: 14, fontWeight: '700', color: T.ink },
  muted: { fontSize: 12, color: T.muted, lineHeight: 18 },
  link: { fontSize: 13, fontWeight: '700', color: T.pressed },
  para: { fontSize: 14, lineHeight: 22, color: T.body, marginVertical: 14 },

  // ── controls ──────────────────────────────────────────────────────────────
  /**
   * Press and disabled veils, from App.js:15 — `disabled&&{opacity:.45},
   * pressed&&{opacity:.78}`. The prototype states them inline on its Button (they
   * are not `s.*` keys), and they are the ONLY two dimming values in the whole
   * design. Named here so every pressable in the module dims alike: a screen that
   * invents 0.85 or 0.35 is a third and fourth press language the design never
   * speaks.
   */
  pressed: { opacity: 0.78 },
  disabledVeil: { opacity: 0.45 },
  button: { backgroundColor: T.primary, minHeight: 47, borderRadius: 12, justifyContent: 'center', alignItems: 'center', flexDirection: 'row', gap: 8, paddingHorizontal: 13, paddingVertical: 11 },
  buttonText: { color: T.white, fontSize: 14, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
  secondary: { backgroundColor: T.lavender },
  tile: { borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  check: { width: 22, height: 22, borderWidth: 1, borderColor: T.checkIdle, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  choice: { padding: 12, borderRadius: 12, borderWidth: 1, borderColor: T.border, flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 9, minHeight: 48 },
  choiceOn: { backgroundColor: T.choiceOnBg, borderColor: T.primary },
  filter: { paddingVertical: 9, paddingHorizontal: 11, borderWidth: 1, borderColor: T.border, borderRadius: 10 },
  filterOn: { backgroundColor: T.lavender, borderColor: T.filterOnBorder },
  search: { backgroundColor: T.bg, borderWidth: 1, borderColor: T.border, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 9, padding: 12 },
  inputFlex: { flex: 1, fontSize: 14, color: T.ink, padding: 0 },
  tabs: { flexDirection: 'row', borderBottomWidth: 1, borderColor: T.border },
  tab: { flex: 1, alignItems: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent', paddingVertical: 12, paddingHorizontal: 3 },
  tabText: { fontSize: 11, fontWeight: '700', color: T.muted },

  // ── image slots ───────────────────────────────────────────────────────────
  still: { overflow: 'hidden', backgroundColor: T.purple },
  hero: { height: 249, borderBottomLeftRadius: 16, borderBottomRightRadius: 16, justifyContent: 'flex-end' },
  heroCopy: { padding: 20, maxWidth: 275 },
  heroTitle: { fontSize: 35, fontWeight: '900', color: '#FFF', letterSpacing: -1, lineHeight: 37 },
  heroSub: { fontSize: 13, lineHeight: 19, color: T.heroSub, marginVertical: 10 },
  craftGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  craft: { width: '48%', borderRadius: 12, overflow: 'hidden' },
  craftLabel: { backgroundColor: T.scrim, justifyContent: 'space-between', alignItems: 'center', flexDirection: 'row', gap: 3, padding: 10, position: 'absolute', left: 0, right: 0, bottom: 0 },
  learningCard: { borderRadius: 14, overflow: 'hidden', borderWidth: 1, borderColor: T.border },
  playOverlay: { position: 'absolute', top: '50%', left: '50%', marginLeft: -28, marginTop: -28, width: 56, height: 56, borderWidth: 2, borderColor: '#fff', backgroundColor: T.playDisc, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },

  // ── cards & rows ──────────────────────────────────────────────────────────
  cohortCard: { borderWidth: 1, borderColor: T.border, borderRadius: 15, padding: 9, gap: 12, flexDirection: 'row', alignItems: 'center', backgroundColor: T.white },
  cohortTitle: { fontSize: 17, fontWeight: '800', color: T.ink, lineHeight: 20, letterSpacing: -0.3 },
  cohortPrice: { fontWeight: '800', color: T.purple, fontSize: 14 },
  cohortAction: { minHeight: 37, padding: 8, alignSelf: 'flex-start' },
  item: { flexDirection: 'row', alignItems: 'center', gap: 11, paddingVertical: 14, borderBottomWidth: 1, borderColor: T.border },
  itemTitle: { fontSize: 14, fontWeight: '700', color: T.ink, marginBottom: 3 },
  box: { borderWidth: 1, borderColor: T.border, borderRadius: 15, padding: 13, backgroundColor: T.white },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12, borderBottomWidth: 1, borderColor: T.border, gap: 12 },
  total: { fontWeight: '800', fontSize: 21, color: T.purple },
  classBanner: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 13, backgroundColor: T.lavender },
  enrolled: { padding: 6, backgroundColor: T.enrolledBg, borderRadius: 7, color: T.green, fontSize: 10, fontWeight: '700' },
  notice: { padding: 13, borderWidth: 1, borderColor: T.noticeBorder, backgroundColor: T.noticeBg, borderRadius: 12 },
  noticeText: { fontSize: 12, lineHeight: 19, color: T.noticeText },
  /**
   * The design solves chip-row alignment on the child (`s.chip.alignSelf`,
   * App.js:101) rather than on the row. Same rendering, one rule broader: a wrapped
   * row stretches its items to the tallest line, and a chip row carries more than
   * `Chip` now that a state pill can sit in it — so the row declares the alignment
   * every child would otherwise have to repeat.
   */
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 7, marginTop: 5 },
  chip: { alignSelf: 'flex-start', flexDirection: 'row', gap: 5, alignItems: 'center', backgroundColor: T.lavender, borderRadius: 9, padding: 8 },
  chipText: { fontSize: 11, fontWeight: '600', color: T.purple },
  progress: { height: 7, borderRadius: 6, overflow: 'hidden', backgroundColor: T.track, marginTop: 7 },
  progressFill: { height: '100%', backgroundColor: T.primary, borderRadius: 6 },
  /** The percentage that rides the progress row (`App.js:28`), inline in the prototype. */
  meterPct: { color: T.primary, fontSize: 12, fontWeight: '700' },
  resultCircle: { width: 85, height: 85, borderRadius: 44, alignItems: 'center', justifyContent: 'center' },
  moduleList: { borderWidth: 1, borderColor: T.border, borderRadius: 14, overflow: 'hidden' },
  module: { padding: 12, flexDirection: 'row', gap: 10, alignItems: 'center', borderBottomWidth: 1, borderColor: T.border },
  empty: { paddingVertical: 36, alignItems: 'center', gap: 12 },
  avatar: { width: 60, height: 60, borderRadius: 32, backgroundColor: T.lavender, alignItems: 'center', justifyContent: 'center' },
});

/** Vertical gap used between prototype blocks (`Spacer h`). */
export const GAP = { sm: 8, md: 12, lg: 16 } as const;
