// Shared presentation rules for the topic path, detail and result screens.
// The STATE itself is server-owned (deriveTopicState); this file only decides
// how it reads and which accent colour it wears. Never derive a state here.
//
// COLOUR SOURCE: the accents are Signature Studio values, taken from `studio.ts`
// wherever the prototype actually draws that state. Measured against App.js, the
// design contains no `#340075`, no `#48B8AC`, no `#4A4452` and no gold of any kind,
// while `#6C3BFF` (`T.primary`, the accent), `#168562` (`T.green`, the done mark at
// App.js:71 and the `Enrolled` pill text) and `#667085` (`T.muted`, the locked
// padlock at App.js:71) are all in it. Those three are what a mastered, in-review,
// in-progress or locked topic now wears.
//
// The three states the mock-up never drew keep the app's own semantic accents, and
// each was contrast-checked rather than assumed: `#8A6D00` (a passed quiz with an
// open hold) and `#A15C07` (ready to start) read 4.19:1 and 4.39:1 on their own pill
// wash, and `#BA1A1A` (retake needed) reads 5.20:1 — every one of them at or above
// the 4.01:1 of the design's own `Enrolled` pill. `Colors.gold` (#EAB308) is NOT
// usable as label ink (1.92:1 on white) and stays out of this map.

import { Colors } from '@/constants/tokens';
import { T } from './studio';
import type { TopicLearnerState } from './types';

export function topicStateLabel(state: TopicLearnerState): string {
  switch (state) {
    case 'MASTERED': return 'Mastered';
    case 'PASSED': return 'Passed — hold';
    case 'AVAILABLE': return 'Ready';
    case 'IN_PROGRESS': return 'In progress';
    case 'REMEDIATION_REQUIRED': return 'Retake needed';
    case 'UNDER_REVIEW': return 'Under review';
    case 'LOCKED':
    default: return 'Locked';
  }
}

export function topicStateColor(state: TopicLearnerState): string {
  switch (state) {
    // The design's own done/enrolled green, and its locked padlock grey — both
    // straight from the classroom module row (App.js:71).
    case 'MASTERED': return T.green;
    case 'PASSED': return Colors.onWarning;
    case 'AVAILABLE': return Colors.goldText;
    case 'IN_PROGRESS': return T.primary;
    case 'REMEDIATION_REQUIRED': return Colors.error;
    case 'UNDER_REVIEW': return T.primary;
    case 'LOCKED':
    default: return T.muted;
  }
}

/** Passed or mastered — the quiz gate itself is satisfied. */
export function topicStateQuizPassed(state: TopicLearnerState): boolean {
  return state === 'MASTERED' || state === 'PASSED';
}
