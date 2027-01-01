// Programme payment terms for the Film Academy, as supplied by the academy team
// — the STANDARD programme tuition. Registration is free. Where a direct offer
// is listed, the offer price on the page is what is payable in-app; these
// figures are presentation copy for the offline route — weekly at the academy
// venue, or by bank transfer — not a quote the platform collects here. (They
// mirror ACADEMY_PAYMENTS on the web app; the two share an API but not UI code.)
export const ACADEMY_PAYMENTS = {
  tuitionNgn: 50000,
  weeklyNgn: 15000,
  bankName: 'Providus Bank',
  accountNumber: '1311026275',
} as const;
