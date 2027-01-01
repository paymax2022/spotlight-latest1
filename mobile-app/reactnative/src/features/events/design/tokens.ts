import { Colors, Radius, Spacing, Typography, shadow1, shadow2, shadow3 } from '@/constants/tokens';

/**
 * Events design layer — the token contract that the supplied Spotlight React Kit
 * (`styles.css`) expresses as CSS custom properties, restated on top of the
 * app's own tokens.
 *
 * The kit declares `--ink --muted --paper --surface --edge --accent --on --pad`
 * plus six category `tone` pairs. It hardcodes hex (a static HTML demo can);
 * this module may not — `events.constants.ts` states the repo rule "module
 * colors must be built on @/constants/tokens, never hardcode hex", so every
 * value below is a reference into `Colors`/`Radius`/`Spacing`. Where the kit's
 * literal and the token differ (its accent is #6136ee violet, ours is #340075
 * deep purple; its radii are 14/18/23/26/15/40px), the token wins deliberately:
 * the app ships one accent family, and a second violet would read as a
 * different product. `docs/EVENTS_DESIGN_KIT.md` records each substitution.
 *
 * Light mode only. The kit also ships a `.dark` palette; no file under `app/`
 * or `src/` imports `useColorScheme` today, so there is no theme mechanism to
 * hang it on. Adding one is an app-wide change, not an events change.
 */
export const EventsInk = {
  /** kit --ink: titles, body copy */
  text: Colors.onSurface,
  /** kit --muted: dates, venues, secondary copy */
  muted: Colors.onSurfaceVariant,
  /** kit --paper: card and sheet ground */
  paper: Colors.surfaceContainerLowest,
  /** kit --surface: rails, chips, unselected controls */
  surface: Colors.surfaceContainerLow,
  /** kit --surface raised: wells inside paper */
  surfaceRaised: Colors.surfaceContainer,
  /** kit --edge: hairlines and dividers */
  edge: Colors.outlineVariant,
  /** kit --accent: the one saturated colour on screen */
  accent: Colors.primary,
  /** kit --on: text/icons sitting on --accent */
  onAccent: Colors.onPrimary,
  /** accent at 8% — the kit's `.chip.active`-adjacent soft fills */
  accentSoft: Colors.iconBgPurple,
  /** focus ring, the kit's #8c6cff outline */
  focus: Colors.onPrimaryContainer,
  /** scrims for hero/CTA photography, where white copy sits on an image */
  scrim: Colors.backdropDark,
  onPhoto: Colors.onPrimary,
} as const;

/**
 * The kit's `tone0..tone5` (saturated glyph + 10% tint behind it), assigned per
 * server category rather than by rail index, so "Music" is the same colour on
 * the category rail, a card and the detail screen. `all` stays neutral because
 * it is a reset, not a genre.
 */
export type EventTone = { text: string; bg: string };

const TONES = {
  neutral: { text: Colors.onSurfaceVariant, bg: Colors.surfaceContainerLow },
  violet:  { text: Colors.primary,          bg: Colors.iconBgPurple },
  blue:    { text: Colors.secondary,        bg: Colors.iconBgBlue },
  teal:    { text: Colors.tertiary,         bg: Colors.iconBgTeal },
  gold:    { text: Colors.onWarning,        bg: Colors.iconBgGold },
  orange:  { text: Colors.onWarning,        bg: Colors.iconBgOrange },
} as const satisfies Record<string, EventTone>;

export const CATEGORY_TONE: Record<string, EventTone> = {
  all: TONES.neutral,
  music: TONES.violet,
  tech: TONES.blue,
  sports: TONES.teal,
  comedy: TONES.gold,
  faith: TONES.orange,
};

/** Falls back to neutral for a category the server adds later. */
export function categoryTone(category: string | null | undefined): EventTone {
  return (category && CATEGORY_TONE[category]) || TONES.neutral;
}

/**
 * Kit geometry → token geometry. The kit's cover radii (18/23px) sit between
 * Radius.lg (16) and Radius.xl (24); each takes the token that keeps the
 * hierarchy monotone (thumb < cover < hero < sheet) rather than the nearest
 * pixel value.
 */
export const EventRadius = {
  control: Radius.md,      // kit buttons 14px
  thumb: Radius.md,        // kit thumbs 15px
  cover: Radius.lg,        // kit covers 18px
  hero: Radius.xl,         // kit hero 23px
  sheet: Radius.xl,        // kit sheet top corners 26px
  pill: Radius.full,       // kit chips 40px → a true pill
} as const;

export const EventSpacing = {
  /** kit --pad, which is the app's own container margin (20 vs the kit's 18) */
  gutter: Spacing.containerMargin,
  gap: Spacing.md,
  section: Spacing.sectionGap,
  /** kit .tap{min-height:44px} — the platform's own minimum target */
  tap: 44,
} as const;

export const EventShadow = { card: shadow1, pass: shadow2, sheet: shadow3 } as const;

/**
 * Kit type scale → app scale. The kit's `h1` is 1.86rem and `.headline` 1.93rem
 * with negative tracking; `Typography` already carries the equivalent levels and
 * documents the tracking rule (re-state `letterSpacing` when you re-state
 * `fontSize`), so the two display slots below are the only places the kit scale
 * does not map one-to-one, and both keep the -0.02em relationship.
 */
export const EventType = {
  /** kit .headline (hero title, white on photography) */
  heroTitle: { ...Typography.headlineMd, letterSpacing: 24 * -0.02 },
  /** kit h1 (page title, e.g. the section eyebrow block) */
  pageTitle: { ...Typography.headlineLgMobile, letterSpacing: 28 * -0.02 },
  eyebrow: Typography.labelSm,
  section: Typography.titleLg,
  cardTitle: Typography.titleMd,
  meta: Typography.bodySm,
  price: Typography.labelLg,
} as const;

/** Money in the kit is naira integers (`fmt`); here it is always kobo minor units. */
export { formatNaira, formatNairaCompact } from '../constants/events.constants';
