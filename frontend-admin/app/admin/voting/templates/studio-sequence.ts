/**
 * The one-line guard that stops a slow studio write from stamping over a row
 * the admin has already moved on from.
 *
 * The race the 2026-11-28 review found, concretely: press Publish on row A
 * (slow request), and while it spins click row B — the panel now shows B's
 * stored values as the draft. When A's publish resolves, `refreshStudioRow`
 * unconditionally wrote A's stored photo mode, blend settings and slots back
 * into the draft state, and the next "Save studio changes" would then write
 * A's values into B's rows. Every studio write now draws a sequence number
 * when the admin expresses the intent, and state derived from that request is
 * applied only while its number is still the newest one issued.
 *
 * Extracted as a pure function because the panel renders through
 * `renderToStaticMarkup` on this machine (jsdom cannot boot on Node 22.14.0 —
 * see the header of template-studio.test.tsx), so the page's async callbacks
 * have no executable test; this makes the decision itself testable, and the
 * source-scan test in studio-sequence.test.ts pins the page to routing its
 * writes through it.
 */
export function isCurrent(seq: number, op: number): boolean {
  return seq === op;
}
