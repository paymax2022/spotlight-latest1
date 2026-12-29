/**
 * The legal documents the app shows in-app, keyed by the slug used in the route
 * (`/legal/terms`, `/legal/privacy`).
 *
 * A registry rather than two imports at every call site: the sign-up screen, the
 * settings screen and the deep link all need the same lookup, and a document added here
 * becomes reachable from all three without touching them.
 */
import { privacyDoc } from './privacy';
import { termsDoc } from './terms';
import type { LegalDoc, LegalSlug } from './types';

export const LEGAL_DOCS: Record<LegalSlug, LegalDoc> = {
  terms: termsDoc,
  privacy: privacyDoc,
};

/** Labels for links and the modal's back affordance. */
export const LEGAL_LABELS: Record<LegalSlug, string> = {
  terms: 'Terms & Conditions',
  privacy: 'Privacy Policy',
};

/**
 * Resolve a route param to a document.
 *
 * `app/legal/[doc].tsx` receives a string from the URL, which may be anything — a stale
 * link, a typo, someone editing the address bar. Returning undefined lets the route show
 * a real "document not found" state instead of rendering `undefined` as an empty sheet.
 */
export function legalDocFor(slug: string | undefined): LegalDoc | undefined {
  if (!slug) return undefined;
  return LEGAL_DOCS[slug as LegalSlug];
}

export type { LegalDoc, LegalSlug } from './types';
