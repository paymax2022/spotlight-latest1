// Spotlight Terms & Conditions as displayed inside the app (the sign-up screen links
// here, and the modal is the only place a user reads them before ticking acceptance).
//
// DRAFT — NOT LEGALLY REVIEWED. Written from what the app actually does (each clause
// below is traceable to shipped screens: KYC tiers in src/features/kycverify/constants.ts,
// the 5-free-votes-per-day rule in src/features/voting/constants/voting.constants.ts,
// campaign types in app/crowdfunding/create/index.tsx, organiser refund policies in
// src/features/events/createBody.ts, referral caps in
// app/referral/onboarding/disclosure-terms.tsx) rather than copied from a template.
// A payments-and-entertainment superapp handling third-party money in Nigeria needs
// counsel to review this before it is what the company contracts on. Until then treat
// every number in here as a product fact, not a legal position.
//
// Facts that must stay aligned with the published privacy policy (operator name,
// website, contact address, governing data-protection law): tests/unit/auth/legalDocs.spec.ts
// fails if they drift apart, because a user who reads both should not meet two companies.

import type { LegalDoc } from './types';

export const termsDoc: LegalDoc = {
  slug: 'terms',
  eyebrow: 'Spotlight SuperApp',
  title: 'Terms & Conditions',
  meta: [
    { label: 'Effective Date', value: '29 December 2026' },
    { label: 'Last Updated', value: '29 December 2026' },
    { label: 'Application', value: 'Spotlight SuperApp' },
    { label: 'Website', value: 'https://spotlightng.com' },
    { label: 'Operator', value: 'Timeless Entertainment, operator of Spotlight SuperApp' },
    { label: 'Contact', value: 'info@spotlightng.com' },
  ],
  sections: [
    {
      heading: '1. Agreement to these Terms',
      blocks: [
        {
          kind: 'p',
          text: 'These Terms & Conditions form a contract between you and Timeless Entertainment, the operator of Spotlight SuperApp (“Spotlight”, “we”, “us”). They apply every time you use the app, the website at https://spotlightng.com and any service made available through either.',
        },
        {
          kind: 'p',
          text: 'You accept them by ticking **I accept the Terms & Conditions and acknowledge the Privacy Policy** while creating your account. That tick is recorded with the date, the app version and your device details, and we keep the history rather than overwriting it — so if we ever disagree about what you agreed to, we can show you.',
        },
        {
          kind: 'p',
          text: 'If you do not accept them, do not create an account. You can read them as often as you like before you decide — they open from the welcome screen and from the sign-up screen — and opening them is never itself an acceptance.',
        },
      ],
    },
    {
      heading: '2. What Spotlight is',
      blocks: [
        {
          kind: 'p',
          text: 'Spotlight is a platform that brings entertainment and everyday money services into one app: talent contests and voting, crowdfunding and creator support, events and tickets, payments, transfers and bill payments, referrals and rewards, and the commerce services available in your area.',
        },
        {
          kind: 'list',
          items: [
            'We are not a bank. Money moved or held through Spotlight is processed by licensed partners, and the protections that apply to those partners are theirs to give.',
            'We are not your investment adviser, and nothing in the app is a recommendation to buy, fund, vote for or back anything.',
            'We are not the seller of most things you find here. Creators, organisers, vendors and providers set their own promises; we provide the place to make and keep them.',
          ],
        },
        {
          kind: 'p',
          text: 'Not every feature is available to every person or in every place. We switch modules on and off as licences, partners and regulations allow.',
        },
      ],
    },
    {
      heading: '3. Eligibility and your account',
      blocks: [
        {
          kind: 'p',
          text: 'You must be at least 18 to create an account. Where the law allows a younger person to use a service with an adult’s consent, that adult is responsible for the account.',
        },
        {
          kind: 'p',
          text: 'When you sign up we ask for your name, an **email address** and a **phone number**, and a password you choose. Both contact details are real requirements, not preferences: email is how we confirm your account and send receipts and security notices, and your phone number is how we reach you about transactions, verify that it is you, and let people pay you. Give us details you control — an account you cannot get back into is an account you cannot withdraw from.',
        },
        {
          kind: 'list',
          items: [
            'One person, one account. Do not create accounts for other people without their authority.',
            'Keep your password and PIN private and do not share your device unlock. Activity under your account is treated as activity by you.',
            'Tell us promptly at info@spotlightng.com if you believe someone else can get into your account, and we will help you lock it down.',
            'If you stop being eligible, or the details you gave turn out to be someone else’s, your account may be closed.',
          ],
        },
      ],
    },
    {
      heading: '4. Identity verification and limits',
      blocks: [
        {
          kind: 'p',
          text: 'Nigerian financial rules require us to know who is moving money. Your **verification tier** decides what you can do, and each tier asks for more than the last:',
        },
        {
          kind: 'list',
          items: [
            'Tier 1 — a BVN or NIN data match. Indicative limits of ₦50,000 a day and a ₦300,000 balance.',
            'Tier 2 — the data match plus a selfie and a liveness check. Indicative limits of ₦500,000 a day and a ₦2,000,000 balance.',
            'Tier 3 — everything above plus a government ID document and address screening. Indicative limits of ₦5,000,000 a day, with no balance cap.',
          ],
        },
        {
          kind: 'p',
          text: 'The figures are indicative and may change with the rules we are operating under, with your history, or with a risk decision about a specific transaction. Some features ask for verification earlier than others; a contest vote does not need what a payout needs.',
        },
        {
          kind: 'p',
          text: 'Verification data is checked with third-party identity providers. We keep what we need for compliance and delete the rest, as described in our **Privacy Policy**.',
        },
      ],
    },
    {
      heading: '5. Wallet, payments and transfers',
      blocks: [
        {
          kind: 'p',
          text: 'Amounts in Spotlight are calculated in kobo and shown in naira; a transfer of ₦1,000.50 is ₦1,000.50 and never rounded on your behalf. You fund your wallet and pay charges through licensed payment providers, and the card, bank or transfer details you type go to those providers rather than being stored by us.',
        },
        {
          kind: 'list',
          items: [
            'Fees, network charges and settlement times are shown before you confirm. A debit note or a reversal can arrive after the moment you tapped pay.',
            'Transactions need your transaction PIN or another step-up check. Approving a payment is your act and it is final once settled, except where a dispute succeeds.',
            'Failed, duplicated or misdirected payments should be reported the same day to info@spotlightng.com with the reference from your receipt. We investigate, and where the error is ours or a partner’s we make it right.',
            'Do not use Spotlight to receive or move money you did not earn or are not authorised to hold. We may reverse transactions that appear to be fraud, and we may be required to report them.',
          ],
        },
      ],
    },
    {
      heading: '6. Crowdfunding, creators and campaigns',
      blocks: [
        {
          kind: 'p',
          text: 'Campaigns on Spotlight come in three kinds, and the difference between them matters:',
        },
        {
          kind: 'list',
          items: [
            '**Donation** — a gift. You give because you want the cause or person to succeed. A gift is not a purchase, and it is not refundable just because the campaign later underdelivers.',
            '**Reward** — you pledge against a promise, such as a signed poster or an early copy. That promise is the creator’s to keep. Spotlight lists it and helps you track it; we do not manufacture it, and we do not guarantee fulfilment.',
            '**Investment** — equity, debt or revenue-share terms offered by a campaign owner. Your capital is at risk and returns are not guaranteed. You can lose the whole amount. Investment campaigns open only when the relevant licensing is in place, and you will be asked to confirm that you understand the risk before you commit.',
          ],
        },
        {
          kind: 'p',
          text: 'Creators set their own budgets, milestones and reward tiers and are solely responsible for the accuracy of what they describe, for tax on what they raise, and for delivering what they promise. Read the campaign, not just the headline.',
        },
      ],
    },
    {
      heading: '7. Contests, auditions and voting',
      blocks: [
        {
          kind: 'list',
          items: [
            'Voting is limited per contestant per day — currently 5 free votes per contestant daily, resetting at midnight (WAT) — and an organiser may set a further cap.',
            'Where extra votes can be bought, they apply only after payment is confirmed. Buying votes on someone else’s behalf, or farming votes with accounts you do not personally control, is fraud.',
            'One identity, one vote. We may discount or void votes that come from duplicate, bought, bot-driven or otherwise dishonest accounts.',
            'Entering a contest or audition means you have the right to submit what you submit, and that the organiser’s own rules for that contest apply to prizes, elimination and conduct.',
            'Results are decided by the rules published for that contest, not by the app. Organisers and Spotlight may disqualify entries that breach them.',
          ],
        },
      ],
    },
    {
      heading: '8. Events, tickets, bookings and refunds',
      blocks: [
        {
          kind: 'p',
          text: 'When you buy a ticket, book a stay or order from a vendor through Spotlight, the contract for the underlying experience is between you and that organiser, venue, host or vendor. Their policy — including whether a refund is available, and until when — is shown on the listing and is what applies.',
        },
        {
          kind: 'list',
          items: [
            'Check the refund policy and cutoff time before you pay. “No refunds” and “refundable up to 48 hours before” are both common, and both are the organiser’s choice.',
            'Service charges paid to Spotlight for running the marketplace are usually retained even where the ticket price itself is refunded.',
            'Events can be cancelled, rescheduled or moved online. What happens then follows the organiser’s published policy and applicable consumer law; we help you reach them and escalate if they do not respond.',
            'Tickets are for the person named on them where the organiser says so. Do not resell at a markup, and expect a venue to refuse an entry that has already been scanned.',
          ],
        },
      ],
    },
    {
      heading: '9. Content you post',
      blocks: [
        {
          kind: 'p',
          text: 'You keep ownership of what you upload — videos, auditions, photos, comments, campaign copy, profiles. What you give us is permission to make the app work: hosting it, displaying it to other users, transmitting it, caching it, resizing or transcoding it, quoting it when you appear in a promotional campaign for the platform, and moderating it.',
        },
        {
          kind: 'p',
          text: 'That permission lasts while your account is open and for the period we need to keep records lawfully or unwind what we shared. You confirm that you have the rights you are relying on, including from anyone appearing with you, and that your content is lawful.',
        },
        {
          kind: 'p',
          text: 'We moderate. We do not editorially endorse what users post, and removal of content does not mean the poster was guilty of anything.',
        },
      ],
    },
    {
      heading: '10. Referrals, rewards and promotional offers',
      blocks: [
        {
          kind: 'p',
          text: 'Referral rewards, cashback, badges and campaign bonuses are ours to run. There is **no income guarantee**: you earn only when a referred person genuinely uses the app, rewards can be capped per campaign, they may vest over time before withdrawal, and a programme can change or end with notice in the app.',
        },
        {
          kind: 'p',
          text: 'Fake accounts, self-referral, and paying people to join lead to clawbacks, withheld balances and account review — and the same goes for exploiting a glitch, or using an offer in a way it was not intended for.',
        },
        {
          kind: 'p',
          text: 'The **promotional offer** tickbox at sign-up is separate from all of this and entirely optional. Ticking it means we may message you about features, campaigns, contests and offers. Leaving it unticked changes nothing else about your account, and you can withdraw it at any time by writing to **info@spotlightng.com** — the tickbox records the choice, and that email takes it back. Your right to object to direct marketing is unconditional, so we do not ask you to give a reason.',
        },
      ],
    },
    {
      heading: '11. Third-party services',
      blocks: [
        {
          kind: 'p',
          text: 'Payments, identity checks, messaging, hosting, maps, cloud storage and partner content run on other companies’ systems under their own terms and privacy notices. Where they act independently, they are responsible for their own processing and failures. We choose them carefully and pass their problems on, but we cannot make them do what their own rules forbid.',
        },
      ],
    },
    {
      heading: '12. Acceptable use',
      blocks: [
        { kind: 'p', text: 'You agree not to use Spotlight to:' },
        {
          kind: 'list',
          items: [
            'break any law, including fraud, theft, money laundering, financing harm, or dealing in prohibited goods or services;',
            'impersonate anyone, fake an identity or verification result, or use another person’s BVN, NIN, card or phone number;',
            'abuse payments or campaigns — fabricated invoices, self-funded campaigns, cycling money to earn rewards, or laundering proceeds through gifts and tickets;',
            'harass, threaten, defame, sexually exploit or endanger anyone, including minors, or post content that incites violence or ethnic, religious or gender hatred;',
            'infringe copyright, trademarks or privacy, or upload what is not yours to upload;',
            'scrape, reverse-engineer, overload, or probe the app for weaknesses without our written permission, or build automated clients that act as a person;',
            'spam users, manipulate voting or rankings, or misuse support and dispute processes with false claims.',
          ],
        },
      ],
    },
    {
      heading: '13. Restrictions, suspension and closing your account',
      blocks: [
        {
          kind: 'p',
          text: 'We may limit a feature, freeze a transaction, suspend or close an account where we reasonably believe these Terms or the law have been broken, where your account or a transaction is at risk, where our payment or identity partners require it, or where we must protect other users. We will tell you why unless we are legally prevented from doing so or warning you would enable the harm, and you can always reply and we will review it.',
        },
        {
          kind: 'p',
          text: 'You can close your account at any time. Before we do, we will settle what you are owed and tell you how to claim any remaining balance; some balances need verification first. Records we are required to keep — transaction logs, tax records, compliance files and anything connected to an open investigation — survive closure, as described in the **Privacy Policy**.',
        },
      ],
    },
    {
      heading: '14. Privacy and your personal data',
      blocks: [
        {
          kind: 'p',
          text: 'How we collect, use, share, retain and protect your personal information is set out in our **Privacy Policy**, which these Terms incorporate by reference. We process personal data in line with the **Nigeria Data Protection Act 2023** and, where they apply, other data-protection laws. Consent choices you make at sign-up — the Terms and the promotional offer — are separate, recorded individually, and can be changed without affecting the other.',
        },
      ],
    },
    {
      heading: '15. Availability and disclaimers',
      blocks: [
        {
          kind: 'p',
          text: 'The app is provided “as is”. We work to keep it up, but networks fail, partners have outages, batteries die at the worst moment, and we sometimes take things down for maintenance or because a licence changed. We do not promise uninterrupted access, that a campaign will reach its target, that a contest result will please you, that a reward will arrive, or that any price, ranking or figure displayed is error-free.',
        },
      ],
    },
    {
      heading: '16. Your liability and ours',
      blocks: [
        {
          kind: 'p',
          text: 'If you breach these Terms, or get someone else to, and that costs us or another user money, you are responsible for that loss to the extent the law allows.',
        },
        {
          kind: 'p',
          text: 'We are liable to you only where we are legally responsible for the loss. Our total liability for anything arising out of your use of Spotlight is limited to the greater of the fees you paid us in the three months before the event giving rise to the claim and ₦100,000. We are not liable for lost profits, lost opportunities, lost content or indirect losses. These limits do not exclude liability that cannot be excluded under Nigerian law — including for death or personal injury caused by our negligence, fraud, and your rights under consumer protection and data protection legislation.',
        },
      ],
    },
    {
      heading: '17. Changes to these Terms',
      blocks: [
        {
          kind: 'p',
          text: 'We update these Terms as the product and the rules change. For anything that materially reduces your rights or adds an obligation, we will give clear notice in the app and ask you to accept the new version at your next sign-in; your previous acceptance stays on record. Continuing to use paid features after a change takes effect means the new Terms apply to what you do next.',
        },
      ],
    },
    {
      heading: '18. Governing law and disputes',
      blocks: [
        {
          kind: 'p',
          text: 'These Terms are governed by the laws of the Federal Republic of Nigeria, with the courts of Lagos State having jurisdiction, without regard to conflict-of-law rules, and without removing any non-waivable protection you have where you normally live.',
        },
        {
          kind: 'p',
          text: 'Tell us first: most problems are transaction timing or a missing reward, and info@spotlightng.com with your reference resolves them faster than anything else. Data protection complaints can also be raised with the Nigeria Data Protection Commission at https://ndpc.gov.ng.',
        },
      ],
    },
    {
      heading: '19. Contact',
      blocks: [
        { kind: 'p', text: '**Spotlight SuperApp — Legal & Terms**' },
        { kind: 'p', text: 'Operator: Timeless Entertainment' },
        { kind: 'p', text: 'Website: https://spotlightng.com' },
        { kind: 'p', text: 'Email: info@spotlightng.com' },
        { kind: 'p', text: '**End of Terms & Conditions**' },
      ],
    },
  ],
};
