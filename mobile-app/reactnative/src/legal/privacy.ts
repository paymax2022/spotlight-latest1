// Privacy policy as displayed inside the app.
//
// GENERATED ONCE, THEN OWNED. Transcribed mechanically from the published document at
// frontend-web/app/privacy-policy/privacy-policy.md, because the app must not promise a
// policy that differs from the one the website publishes. Provenance of the copy taken:
//   sha256 051e04734bd5351b43f9f783202cabb66a69bdf316beb526e41a18182ea1b5ef
//   371 markdown lines · 19 numbered sections · 140 blocks · 6 header facts
//
// tests/unit/auth/legalDocs.spec.ts re-reads that markdown file and fails when the
// section headings here no longer match it (skipping when the web workspace is absent
// from the build context). To revise: edit the markdown, re-transcribe, review the diff.
// Never edit prose in this file to make a test green.

import type { LegalDoc } from './types';

export const privacyDoc: LegalDoc = {
  slug: 'privacy',
  eyebrow: 'Spotlight SuperApp',
  title: 'Privacy policy',
  meta: [
    { label: 'Effective Date', value: '4 November 2026' },
    { label: 'Last Updated', value: '4 November 2026' },
    { label: 'Application', value: 'Spotlight SuperApp' },
    { label: 'Website', value: 'https://spotlightng.com' },
    { label: 'Operator', value: 'Timeless Entertainment, operator of Spotlight SuperApp' },
    { label: 'Privacy Contact', value: 'info@spotlightng.com' },
  ],
  sections: [
    {
      heading: '1. Introduction',
      blocks: [
        { kind: 'p', text: 'Spotlight SuperApp (“Spotlight,” “we,” “our,” or “us”) respects your privacy and is committed to protecting your personal information.' },
        { kind: 'p', text: 'This Privacy Policy explains how we collect, use, store, disclose, protect and delete personal information when you download, register for, access or use Spotlight SuperApp, our website and any services made available through the platform.' },
        { kind: 'p', text: 'Depending on the features available to you, Spotlight SuperApp may provide access to entertainment, talent discovery, digital payments, event participation, bookings, business services, referrals, communications and other digital experiences.' },
        { kind: 'p', text: 'This Policy applies to information processed through the application, our website, customer support channels and authorised service providers supporting the platform.' },
        { kind: 'p', text: 'By using Spotlight SuperApp, you acknowledge that you have read this Policy. Where consent is required by applicable law, we will request it separately. Your use of the application does not constitute blanket consent to every form of data processing.' },
      ],
    },
    {
      heading: '2. Who Is Responsible for Your Personal Data?',
      blocks: [
        { kind: 'p', text: 'Spotlight SuperApp is operated by Timeless Entertainment.' },
        { kind: 'p', text: 'For privacy-related enquiries, requests or complaints, contact:' },
        {
          kind: 'list',
          items: [
            '**Organisation:** Timeless Entertainment / Spotlight SuperApp',
            '**Website:** https://spotlightng.com',
            '**Email:** info@spotlightng.com',
          ],
        },
        { kind: 'p', text: 'The precise legal entity responsible for each service may depend on the service concerned. Where a bank, payment processor, healthcare provider or other partner independently determines how your information is processed, that partner may also be a separate data controller under applicable law.' },
      ],
    },
    {
      heading: '3. Personal Information We May Collect',
      blocks: [
        { kind: 'p', text: 'The information we collect depends on the features you use, your settings, the permissions you grant and the applicable legal requirements.' },
        { kind: 'h3', text: '3.1 Personal and Account Information' },
        { kind: 'p', text: 'When you register or use your account, we may collect:' },
        {
          kind: 'list',
          items: [
            'Full name and username.',
            'Mobile phone number and email address.',
            'Date of birth, where required for eligibility, age verification or regulatory compliance.',
            'Profile photograph, biography and other information you choose to provide.',
            'Account credentials and authentication records.',
            'Account preferences, settings and verification status.',
          ],
        },
        { kind: 'p', text: 'We do not intend to collect more information than is reasonably necessary for the relevant service.' },
        { kind: 'h3', text: '3.2 Identity Verification Information' },
        { kind: 'p', text: 'For services that require identity verification, including regulated financial services where applicable, we may collect information such as:' },
        {
          kind: 'list',
          items: [
            'Government-issued identification details and verification results.',
            'Residential address and date of birth.',
            'Photographs or identity documents.',
            'Selfies or other verification materials, where required.',
            'Relevant compliance and fraud-prevention records.',
          ],
        },
        { kind: 'p', text: 'Identity documents and biometric information, if processed, will be handled only where necessary, legally permitted and appropriately disclosed.' },
        { kind: 'h3', text: '3.3 Financial and Transaction Information' },
        { kind: 'p', text: 'If you use payment, wallet, transfer, billing or other financial features, we or the relevant financial service providers may process:' },
        {
          kind: 'list',
          items: [
            'Transaction amounts, dates, references and status.',
            'Wallet balances and transaction histories.',
            'Sender and recipient details.',
            'Bank account details and virtual account information, where applicable.',
            'Payment method details and payment confirmations.',
            'Relevant know-your-customer (KYC), anti-money-laundering and fraud-prevention information.',
          ],
        },
        { kind: 'p', text: 'Payment card information and other sensitive payment credentials may be processed by authorised payment providers. We will disclose the relevant arrangements according to the services actually used.' },
        { kind: 'p', text: 'We do not intend to store full card security codes (CVV/CVC) after authorisation.' },
        { kind: 'h3', text: '3.4 Entertainment, Talent and User-Generated Content' },
        { kind: 'p', text: 'If you participate in talent competitions, entertainment programmes, auditions, community activities or content-sharing features, we may collect:' },
        {
          kind: 'list',
          items: [
            'Audition and application details.',
            'Videos, photographs, audio recordings and other submitted content.',
            'Talent categories, biographies and performance information.',
            'Competition entries, voting records and participation history.',
            'Comments, messages and content you choose to publish.',
            'Consent and release records for the use of submitted content.',
          ],
        },
        { kind: 'p', text: 'Where content is intended for public display or broadcasting, we will explain the relevant publication arrangements and obtain any consent or authorisation required by law.' },
        { kind: 'h3', text: '3.5 Bookings, Events and Other Services' },
        { kind: 'p', text: 'Where available, services such as event registration, restaurant bookings, accommodation, transport, recruitment, education or business listings may require information relevant to the requested service.' },
        { kind: 'p', text: 'This may include booking details, attendance records, service preferences, contact information, application documents or communications with the relevant provider.' },
        { kind: 'p', text: 'Sensitive information will not be requested unless it is necessary for the relevant service and there is a lawful basis for processing it.' },
        { kind: 'h3', text: '3.6 Device and Technical Information' },
        { kind: 'p', text: 'When you use Spotlight SuperApp, we and our authorised technical service providers may collect certain technical information, including:' },
        {
          kind: 'list',
          items: [
            'Device type, operating system and app version.',
            'IP address and general connection information.',
            'App diagnostics, crash reports and performance data.',
            'Device identifiers and push notification tokens, where applicable.',
            'Security logs, login events and information used to detect suspicious activity.',
            'App interaction and feature usage information, where analytics are enabled.',
          ],
        },
        { kind: 'p', text: 'We use this information to operate, maintain, troubleshoot and secure the application.' },
        { kind: 'h3', text: '3.7 Location Information' },
        { kind: 'p', text: 'Some features may request access to your device location to provide relevant services, such as transport, nearby businesses or location-specific bookings.' },
        { kind: 'p', text: 'Location access will be requested through the applicable device permission system where required.' },
        { kind: 'p', text: 'You can generally disable location permissions through your device settings. Some location-dependent features may not work without this permission.' },
        { kind: 'p', text: 'We do not claim to collect continuous background location unless such functionality is implemented, disclosed and appropriately authorised.' },
        { kind: 'h3', text: '3.8 Camera, Microphone, Photos and Files' },
        { kind: 'p', text: 'Certain features may request access to your camera, microphone or selected files for activities such as:' },
        {
          kind: 'list',
          items: [
            'Taking or uploading profile photographs.',
            'Recording or submitting audition videos.',
            'Participating in audio or video calls, where available.',
            'Uploading supporting documents.',
            'Creating or sharing user-generated content.',
          ],
        },
        { kind: 'p', text: 'These permissions are used for the relevant feature and subject to the permissions you grant. We do not intend to access these resources for unrelated purposes without appropriate authorisation.' },
        { kind: 'h3', text: '3.9 Contacts and Communications' },
        { kind: 'p', text: 'If Spotlight introduces a feature that requires access to your contacts, we will explain the purpose and request permission where required.' },
        { kind: 'p', text: 'We may process communications you send to our support team, including complaints, enquiries, feedback and attachments you voluntarily provide.' },
      ],
    },
    {
      heading: '4. How We Use Your Information',
      blocks: [
        { kind: 'p', text: 'We may use personal information for the following purposes:' },
        { kind: 'p', text: '1. **Account management:** To register users, authenticate accounts and maintain profiles.' },
        { kind: 'p', text: '2. **Service delivery:** To provide the features and services you request.' },
        { kind: 'p', text: '3. **Payments and transactions:** To facilitate transactions, maintain accurate records and reconcile payments where applicable.' },
        { kind: 'p', text: '4. **Security and fraud prevention:** To detect suspicious activity, protect accounts and investigate misuse.' },
        { kind: 'p', text: '5. **Identity and regulatory compliance:** To meet applicable legal, financial and regulatory obligations.' },
        { kind: 'p', text: '6. **Entertainment and competitions:** To administer auditions, talent programmes, voting, participation and authorised content publication.' },
        { kind: 'p', text: '7. **Bookings and events:** To process registrations, reservations and service requests.' },
        { kind: 'p', text: '8. **Customer support:** To respond to enquiries, resolve disputes and improve support.' },
        { kind: 'p', text: '9. **Product improvement:** To diagnose errors, monitor performance and improve usability.' },
        { kind: 'p', text: '10. **Notifications:** To send service updates, security alerts, transaction confirmations and relevant account notices.' },
        { kind: 'p', text: '11. **Marketing:** To send promotional communications where permitted by law and, where required, with your consent.' },
        { kind: 'p', text: '12. **Legal protection:** To establish, exercise or defend legal claims and enforce our terms and policies.' },
        { kind: 'p', text: 'We will not use personal information for purposes incompatible with the original purpose of collection without an appropriate lawful basis.' },
      ],
    },
    {
      heading: '5. Legal Basis for Processing',
      blocks: [
        { kind: 'p', text: 'Under the Nigeria Data Protection Act 2023 and other applicable privacy laws, we process personal information on one or more lawful bases, depending on the circumstances.' },
        { kind: 'p', text: 'These may include:' },
        {
          kind: 'list',
          items: [
            '**Consent:** Where you have freely agreed to a specific use of your information.',
            '**Contract:** Where processing is necessary to provide a service you requested or fulfil our contractual obligations.',
            '**Legal obligation:** Where processing is necessary to comply with applicable law or regulatory requirements.',
            '**Legitimate interests:** Where processing is necessary for legitimate operational, security or business interests and those interests do not override your rights.',
            '**Vital interests or other lawful grounds:** Where applicable law permits processing in specific circumstances.',
          ],
        },
        { kind: 'p', text: 'Where we rely on consent, you may withdraw it, subject to applicable law. Withdrawal does not invalidate processing lawfully performed before withdrawal.' },
      ],
    },
    {
      heading: '6. How We Share Your Information',
      blocks: [
        { kind: 'p', text: 'We do not sell your personal information to third parties for their own independent marketing purposes.' },
        { kind: 'p', text: 'We may disclose information to the following categories of recipients when necessary and lawful.' },
        { kind: 'h3', text: '6.1 Service Providers' },
        { kind: 'p', text: 'These may include providers of:' },
        {
          kind: 'list',
          items: [
            'Cloud hosting, databases and infrastructure.',
            'Application maintenance and technical support.',
            'Customer communication and notification services.',
            'Security monitoring and fraud detection.',
            'Analytics and crash reporting.',
            'File, image and video storage.',
            'Customer support systems.',
          ],
        },
        { kind: 'p', text: 'Such providers should process information under appropriate contractual and security arrangements.' },
        { kind: 'h3', text: '6.2 Banks and Payment Partners' },
        { kind: 'p', text: 'Where you use financial features, information may be shared with the relevant banks, payment processors, virtual account providers, identity verification services and other authorised financial partners to execute transactions, verify identities, resolve disputes, prevent fraud and comply with applicable law.' },
        { kind: 'p', text: 'The exact partners involved depend on the service you use.' },
        { kind: 'h3', text: '6.3 Service and Booking Partners' },
        { kind: 'p', text: 'Where you request a booking, event registration or another third-party service, we may share the information necessary to fulfil that request with the relevant provider.' },
        { kind: 'h3', text: '6.4 Competition, Media and Entertainment Partners' },
        { kind: 'p', text: 'Where you participate in a competition or entertainment programme, relevant information or submitted content may be shared with authorised judges, production teams, sponsors, broadcasters or event partners as disclosed for that programme.' },
        { kind: 'p', text: 'Public disclosure of your content or identity will be subject to the applicable terms, permissions and legal requirements.' },
        { kind: 'h3', text: '6.5 Professional Advisers and Authorities' },
        { kind: 'p', text: 'We may disclose information to legal advisers, auditors, regulators, law enforcement authorities or other competent bodies when required or permitted by law.' },
        { kind: 'h3', text: '6.6 Business Transfers' },
        { kind: 'p', text: 'If Spotlight or a relevant business operation undergoes a merger, acquisition, restructuring or transfer, personal information may be transferred where lawful and subject to appropriate safeguards.' },
        { kind: 'p', text: 'We require third parties receiving personal information on our behalf to protect it appropriately. Where a third party independently controls the information, its own privacy policy may also apply.' },
      ],
    },
    {
      heading: '7. International Data Transfers',
      blocks: [
        { kind: 'p', text: 'Some of our technology providers or service partners may process information outside Nigeria.' },
        { kind: 'p', text: 'Where personal information is transferred internationally, we will take the steps required by applicable data protection law, including assessing the transfer and implementing appropriate safeguards where necessary.' },
        { kind: 'p', text: 'You may contact us for further information about relevant international transfers and safeguards.' },
      ],
    },
    {
      heading: '8. Data Security',
      blocks: [
        { kind: 'p', text: 'We use appropriate technical and organisational measures designed to protect personal information against unauthorised access, disclosure, alteration, loss, destruction and misuse.' },
        { kind: 'p', text: 'Depending on the service and the information involved, safeguards may include:' },
        {
          kind: 'list',
          items: [
            'Access controls and authentication.',
            'Encryption in transit and, where appropriate, at rest.',
            'Security monitoring and audit logs.',
            'Restricted staff access based on business need.',
            'Secure software development and maintenance.',
            'Backup, recovery and incident response procedures.',
          ],
        },
        { kind: 'p', text: 'No internet-based service can guarantee absolute security. We will take reasonable steps to respond to security incidents and notify affected individuals and relevant authorities where required by law.' },
        { kind: 'p', text: 'Users should protect their passwords, authentication codes and devices and promptly report suspected unauthorised account activity.' },
      ],
    },
    {
      heading: '9. Data Retention and Deletion',
      blocks: [
        { kind: 'p', text: 'We retain personal information only for as long as reasonably necessary for the purposes for which it was collected, subject to applicable legal, regulatory, contractual and security requirements.' },
        { kind: 'p', text: 'Retention periods may vary according to the type of information and service.' },
        { kind: 'p', text: 'For example:' },
        {
          kind: 'list',
          items: [
            'Account information may be retained while your account remains active.',
            'Transaction and financial records may need to be retained for statutory, accounting, regulatory or dispute-resolution purposes.',
            'Audition and competition content may be retained for the administration, publication or archival purposes disclosed for the relevant programme.',
            'Technical and security logs may be retained for a period appropriate to security and troubleshooting.',
            'Support communications may be retained for the time reasonably needed to resolve enquiries and maintain necessary records.',
          ],
        },
        { kind: 'p', text: 'When information is no longer required, we will take appropriate steps to delete it, anonymise it or securely dispose of it, subject to applicable law.' },
      ],
    },
    {
      heading: '10. Your Rights',
      blocks: [
        { kind: 'p', text: 'Subject to applicable law and any relevant exceptions, you may have the right to:' },
        {
          kind: 'list',
          items: [
            '**Access:** Request confirmation of whether we process your personal information and obtain access to it.',
            '**Correction:** Request correction of inaccurate or incomplete information.',
            '**Deletion:** Request deletion of your personal information in appropriate circumstances.',
            '**Withdraw consent:** Withdraw consent where processing is based on consent.',
            '**Object:** Object to certain processing, including direct marketing.',
            '**Restrict processing:** Request restriction of processing in circumstances provided by law.',
            '**Data portability:** Request your information in a portable format where applicable.',
            '**Complain:** Lodge a complaint with the Nigeria Data Protection Commission or another competent authority.',
          ],
        },
        { kind: 'p', text: 'These rights are not absolute. Certain information may need to be retained or processed to comply with legal obligations, protect legitimate interests or establish, exercise or defend legal claims.' },
        { kind: 'p', text: 'To exercise your rights, contact info@spotlightng.com. We may need to verify your identity before acting on your request.' },
      ],
    },
    {
      heading: '11. Account Deletion',
      blocks: [
        { kind: 'p', text: 'You may request deletion of your Spotlight SuperApp account and associated personal information.' },
        { kind: 'p', text: 'Where account creation is available, we will provide an accessible account deletion mechanism within the app or through a clearly available external request method.' },
        { kind: 'p', text: 'To request deletion by email, send a message to info@spotlightng.com with the subject line:' },
        { kind: 'p', text: '**Spotlight SuperApp Account Deletion Request**' },
        { kind: 'p', text: 'Please provide the account information reasonably necessary to identify and verify your account. Do not send passwords, PINs or one-time authentication codes.' },
        { kind: 'p', text: 'After verifying your request, we will process deletion within the applicable legal timeframe. We will delete or anonymise information that we no longer have a lawful reason to retain.' },
        { kind: 'p', text: 'Some records, including certain transaction records, fraud-prevention records and information required by law, may be retained for the legally required period. Where appropriate, such retained information will be restricted to the purposes that justify its retention.' },
        { kind: 'p', text: 'Deleting your Spotlight account may not automatically close separate accounts held with an independent bank, payment provider or other third-party service. You may need to contact that provider directly.' },
        { kind: 'p', text: 'Uninstalling the application does not, by itself, delete your account or associated information.' },
      ],
    },
    {
      heading: '12. Cookies and Similar Technologies',
      blocks: [
        { kind: 'p', text: 'Our website and certain services may use cookies, local storage or similar technologies to support essential functionality, maintain preferences, improve security and understand usage.' },
        { kind: 'p', text: 'Where non-essential cookies or similar technologies require consent, we will provide an appropriate choice mechanism.' },
        { kind: 'p', text: 'You can manage cookies through your browser settings. Disabling certain technologies may affect website functionality.' },
        { kind: 'p', text: 'The technologies used by the mobile app will depend on its actual implementation and the third-party SDKs integrated into it.' },
      ],
    },
    {
      heading: '13. Children and Young Users',
      blocks: [
        { kind: 'p', text: 'Spotlight may offer entertainment, talent and other activities with age-specific eligibility requirements.' },
        { kind: 'p', text: 'We do not knowingly collect children\'s personal information in circumstances where collection is prohibited or where required consent or authorisation has not been obtained.' },
        { kind: 'p', text: 'Where a feature is available to minors, we will apply the age, consent, safeguarding and data protection requirements applicable to that feature. Additional protections may be required for auditions, public profiles, photographs, videos, communications and other content involving children.' },
        { kind: 'p', text: 'Parents or legal guardians who believe that a child has provided personal information inappropriately may contact us to request review and appropriate action.' },
      ],
    },
    {
      heading: '14. Third-Party Websites and Services',
      blocks: [
        { kind: 'p', text: 'Spotlight may contain links to third-party websites, payment services, booking platforms or other external services.' },
        { kind: 'p', text: 'We do not control the privacy practices of independent third parties. Their collection and use of personal information may be governed by their own privacy policies and terms.' },
        { kind: 'p', text: 'We encourage you to review those policies before providing information directly to third parties.' },
      ],
    },
    {
      heading: '15. Automated Processing and Artificial Intelligence',
      blocks: [
        { kind: 'p', text: 'Where Spotlight uses automated tools or artificial intelligence to support recommendations, customer service, content moderation, fraud detection or other features, information may be processed for those purposes as permitted by law.' },
        { kind: 'p', text: 'Where required, we will provide relevant information about the processing and respect your rights concerning decisions made solely through automated processing.' },
        { kind: 'p', text: 'We will not use automated processing to make decisions that unlawfully affect your rights.' },
      ],
    },
    {
      heading: '16. Marketing Communications',
      blocks: [
        { kind: 'p', text: 'We may send service-related messages, including account notifications, security alerts and transaction updates.' },
        { kind: 'p', text: 'Where permitted, we may also send promotional communications about Spotlight services, competitions, events and related offerings.' },
        { kind: 'p', text: 'You may opt out of promotional emails using the unsubscribe mechanism provided or by contacting us. You may also manage available notification permissions through your device settings.' },
        { kind: 'p', text: 'Opting out of marketing will not prevent us from sending essential service or security messages.' },
      ],
    },
    {
      heading: '17. Changes to This Privacy Policy',
      blocks: [
        { kind: 'p', text: 'We may update this Policy to reflect changes in our services, technology, legal requirements or data handling practices.' },
        { kind: 'p', text: 'The updated version will be published on our designated website or another accessible location, together with a revised “Last Updated” date.' },
        { kind: 'p', text: 'Where required by law, we will notify you of material changes and obtain any additional consent necessary before applying new processing practices.' },
      ],
    },
    {
      heading: '18. Contact Us',
      blocks: [
        { kind: 'p', text: 'If you have questions, concerns, complaints or requests relating to this Privacy Policy or the handling of your personal information, contact:' },
        { kind: 'p', text: '**Spotlight SuperApp — Privacy Enquiries**' },
        { kind: 'p', text: 'Operator: Timeless Entertainment' },
        { kind: 'p', text: 'Website: https://spotlightng.com' },
        { kind: 'p', text: 'Email: info@spotlightng.com' },
        { kind: 'p', text: 'You may also contact the Nigeria Data Protection Commission through its official website at https://ndpc.gov.ng if you wish to raise a data protection concern.' },
      ],
    },
    {
      heading: '19. Governing Law',
      blocks: [
        { kind: 'p', text: 'This Policy is intended to be interpreted consistently with the Nigeria Data Protection Act 2023 and other applicable laws and regulations.' },
        { kind: 'p', text: 'Where mandatory privacy or consumer protection laws in another jurisdiction apply to your use of Spotlight, those laws will also apply to the extent required.' },
        { kind: 'p', text: '**End of Privacy Policy**' },
      ],
    },
  ],
};
