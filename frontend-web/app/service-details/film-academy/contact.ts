/**
 * Admissions contact lines for the Film Academy page.
 *
 * These come from the academy's own supplied site files, not from anything the
 * platform stores, so they live in one place and are easy to confirm or replace
 * before this page is relied on publicly.
 */
export const ACADEMY_CONTACT = {
  whatsappNumber: '2348159491618',
  phoneDisplay: '0815 949 1618',
  phoneHref: 'tel:+2348159491618',
  address: ['Lekki Garden Phase 2 Estate', 'Close to Abraham Adesanya, Lagos'],
  socials: [
    { label: 'Instagram', href: 'https://www.instagram.com/timeless247/' },
    { label: 'TikTok', href: 'https://www.tiktok.com/@timeless2472' },
    { label: 'YouTube', href: 'https://www.youtube.com/@timeless247' },
  ],
} as const;

/**
 * Programme payment terms for the Film Academy, as supplied by the academy team
 * — the STANDARD programme tuition. Registration is free — an application
 * charges nothing. Where a direct offer is listed on the page, the offer price
 * is what is payable in-app; these figures are presentation copy for the
 * offline route — weekly at the academy venue, or by bank transfer — not a
 * quote this block collects.
 */
export const ACADEMY_PAYMENTS = {
  tuitionNgn: 50000,
  weeklyNgn: 15000,
  bankName: 'Providus Bank',
  accountNumber: '1311026275',
} as const;

export function whatsappEnquiry(message: string): string {
  return `https://wa.me/${ACADEMY_CONTACT.whatsappNumber}?text=${encodeURIComponent(message)}`;
}
