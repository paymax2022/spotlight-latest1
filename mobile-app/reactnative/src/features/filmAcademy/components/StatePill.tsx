import React from 'react';
import { Text } from 'react-native';
import { base } from '../studio';

/**
 * A domain-state badge: the prototype's `enrolled` pill (`s.enrolled`, App.js:30 —
 * 6 padding, radius 7, 10/700) wearing the state's own accent.
 *
 * ALIGNMENT IS THE ROW'S BUSINESS, NOT THE PILL'S. The design draws its one pill as
 * the last child of a centred row (`classBanner` is `alignItems:'center'`), and
 * `s.enrolled` carries no `alignSelf` at all — so neither does this component. Every
 * live site sits in `base.row` / `base.between` / `base.summaryRow`, which already
 * centre; a hard-coded `alignSelf:'flex-start'` here would top-align the pill against
 * a vertically-centred title in all of them, and would fight the centred `base.enrolled`
 * usages in `certificate.tsx` if they were ever migrated here. The one place a pill
 * must not stretch is a wrapped chip row, and that is fixed once, on `base.chips`
 * (which the design itself solves per-chip with `s.chip.alignSelf`).
 *
 * THE FILL. The prototype ships exactly one of these — "Enrolled" in `T.green` over
 * `T.enrolledBg`, 4.011:1. This app has seven learner states, so the shape is reused
 * and the ground follows the accent (`accent + '20'` over white) unless the caller
 * passes the design's own pair as `fill`. Measured per accent on its own wash, text
 * against ground: `T.primary` 4.68, `#BA1A1A` 5.20, `Colors.goldText` 4.39,
 * `Colors.onWarning` 4.19, `T.green` 3.92. All five sit at or beside the design's own
 * 4.01 — and the wash default is NOT what keeps them there. When MASTERED wore the
 * app's bright `#48B8AC`, the same pill measured 2.17:1 and no fill in the palette
 * rescued it, because the ink itself was too light. That is why the state accents come
 * from `topicStateColor`, which now maps the states the design does draw onto the
 * design's own hexes (see the note there).
 *
 * So: pass the accent from `topicStateColor` (or a `T.*` colour for a screen's own
 * states) and let the wash follow it. When the pair is one the design already ships —
 * the green "Passed" on `T.enrolledBg`, a violet on `T.lavender` — pass that token as
 * `fill` instead of approximating it with a wash. Never inline a hex here, and never
 * build a pill out of `base.enrolled` in a screen — that is how the same derivation
 * ended up written twice with two different spellings.
 */
export function StatePill({ label, accent, fill }: {
  label: string;
  /**
   * A 6-digit `#RRGGBB` — every `T.*`/token colour in the module is one. The default
   * fill appends the alpha byte (`accent + '20'`), which is only a valid CSS/RN
   * colour for that shape; passing an 8-digit or `rgb()` value silently produces no
   * fill and a pill on white.
   */
  accent: string;
  /** Omitted: the accent's own wash. See the note above. */
  fill?: string;
}) {
  return (
    <Text style={[base.enrolled, { backgroundColor: fill ?? `${accent}20`, color: accent }]}>
      {label}
    </Text>
  );
}
