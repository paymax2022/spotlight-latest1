/**
 * The shape a legal document takes inside the app.
 *
 * Structured data rather than a markdown blob for three reasons: the app has no
 * markdown renderer and adding one to draw two documents is not worth the bundle;
 * a test can assert on the clauses a sign-up screen is relying on (see
 * tests/unit/auth/legalDocs.spec.ts) only if they are addressable; and rendering
 * through Typography keeps the document in the app's type system instead of a
 * WebView-shaped hole in it.
 *
 * Text carries inline `**bold**` markers, exactly as the source documents write them,
 * and the renderer splits them into styled runs. Keeping the emphasis inside the
 * sentence is what lets a reviewer read a legal diff as prose instead of as a tree of
 * one-word objects.
 */

export type LegalBlock =
  | { kind: 'p'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'h3'; text: string };

export type LegalSection = { heading: string; blocks: LegalBlock[] };

export type LegalMeta = { label: string; value: string };

export type LegalSlug = 'terms' | 'privacy';

export type LegalDoc = {
  slug: LegalSlug;
  /** Small line above the title, e.g. "Spotlight SuperApp". */
  eyebrow: string;
  title: string;
  /** Dates, operator, contact — the facts a reader checks first. */
  meta: LegalMeta[];
  sections: LegalSection[];
};
