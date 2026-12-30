// The sign-up screen asks a person to tick a box that says they have read the Terms.
// That promise is only worth anything if the document behind the link exists, says what
// the app actually does, and agrees with the Privacy Policy next to it. These are the
// checks that keep the tick honest.
//
// These are content guards rather than behaviour tests: they fail when a legal document
// is edited into something the interface no longer represents (a clause deleted, the
// operator renamed, the app's copy drifting from the published policy).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEGAL_DOCS, legalDocFor } from '@/legal';
import type { LegalDoc } from '@/legal/types';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PUBLISHED_PRIVACY = path.join(APP, '..', '..', 'frontend-web', 'app', 'privacy-policy', 'privacy-policy.md');

const textOf = (doc: LegalDoc) =>
  doc.sections
    .flatMap((s) => [s.heading, ...s.blocks.flatMap((b) => (b.kind === 'list' ? b.items : [b.text]))])
    .join('\n');

const has = (doc: LegalDoc, re: RegExp) => assert.match(textOf(doc), re);

test('both documents resolve from the registry, and an unknown slug does not', () => {
  assert.equal(legalDocFor('terms')?.slug, 'terms');
  assert.equal(legalDocFor('privacy')?.slug, 'privacy');
  assert.equal(legalDocFor('refund-policy'), undefined);
  assert.equal(legalDocFor(undefined), undefined);
});

test('every block carries content, and no markdown survives the transcription', () => {
  for (const doc of Object.values(LEGAL_DOCS)) {
    assert.ok(doc.sections.length >= 10, `${doc.slug}: expected a real document, got ${doc.sections.length} sections`);
    for (const section of doc.sections) {
      assert.ok(section.heading.trim().length > 0, `${doc.slug}: section with no heading`);
      assert.ok(section.blocks.length > 0, `${doc.slug}/${section.heading}: section with no blocks`);
      for (const block of section.blocks) {
        if (block.kind === 'list') {
          assert.ok(block.items.length > 0, `${doc.slug}/${section.heading}: empty list`);
          block.items.forEach((item, i) => assert.ok(item.trim().length > 0, `${doc.slug}/${section.heading}: blank list item ${i}`));
          continue;
        }
        assert.ok(block.text.trim().length > 0, `${doc.slug}/${section.heading}: blank ${block.kind}`);
        // Emphasis markers are the renderer's contract; an odd count would print literal
        // asterisks to the user.
        assert.equal(block.text.split('**').length % 2, 1, `${doc.slug}/${section.heading}: unbalanced ** in ${block.text.slice(0, 60)}`);
      }
    }
    // Links were flattened to their words on purpose (nothing is tappable in this
    // renderer), so a surviving "](" means the transcription regressed.
    assert.doesNotMatch(textOf(doc), /\]\(/, `${doc.slug}: a markdown link survived into the app copy`);
  }
});

test('the Terms state what the sign-up screen is asking someone to accept', () => {
  const terms = LEGAL_DOCS.terms;
  has(terms, /I accept the Terms & Conditions/);          // the exact label the checkbox uses
  has(terms, /recorded with the date/);                   // acceptance is stored, not assumed
  has(terms, /email address/);                            // both contact details are required
  has(terms, /phone number/);
  has(terms, /promotional offer.*tickbox|tickbox.*promotional offer/is);
  has(terms, /optional/);                                 // marketing is opt-in, never bundled
});

test('the Terms quote the tickbox the sign-up screen actually renders', () => {
  // The clause says acceptance happens "by ticking <these words>". If the screen's label
  // changes and the document does not, the contract describes a control nobody was shown —
  // so compare the quoted sentence against the real JSX rather than trusting a comment.
  //
  // The kit renders that sentence as five spans — prose around two document links — because each link
  // has to be its own pressable. So two things must agree with the quote: the accessibilityLabel, which
  // is what a screen reader announces for the row, and the concatenation of the spans, which is what a
  // sighted person reads. The document leaves off the sentence-final period, so it is ignored here.
  const quoted = textOf(LEGAL_DOCS.terms).match(/\*\*(I accept the Terms & Conditions[^*]*)\*\*/);
  assert.ok(quoted, 'the Terms no longer quote the acceptance tickbox in bold');
  const sentence = (value: string) => value.replace(/\.\s*$/, '').trim().toLowerCase();
  const signup = fs.readFileSync(path.join(APP, 'app', '(auth)', 'signup.tsx'), 'utf8');

  const accessible = /accessibilityLabel="(I accept[^"]*)"/.exec(signup);
  assert.ok(
    accessible,
    `the sign-up checkbox no longer reads "${quoted[1]}" — the document and the UI disagree`,
  );
  assert.equal(sentence(accessible[1]), sentence(quoted[1]), 'the accessible name is not the sentence the Terms quote');

  const spans = [...signup.matchAll(/<Consent(?:Words|Link) label="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(spans.length >= 3, 'the consent sentence is no longer split into prose spans and document links');
  assert.equal(sentence(spans.join('')), sentence(quoted[1]), 'the words on screen are not the words the Terms quote');
});

test('the Terms describe the money and entertainment paths the app actually ships', () => {
  const terms = LEGAL_DOCS.terms;
  // Payments: kobo precision, licensed processors, the PIN, dispute route.
  has(terms, /kobo/);
  has(terms, /transaction PIN/);
  // Verification tiers with the limits the app advertises (kycverify/constants.ts).
  has(terms, /BVN/);
  has(terms, /₦50,000/);
  has(terms, /₦5,000,000/);
  // Crowdfunding's three kinds, and the risk difference between them
  // (app/crowdfunding/create/index.tsx, investment/invest/[id].tsx).
  has(terms, /Donation/);
  has(terms, /Reward/);
  has(terms, /Investment/);
  has(terms, /capital is at risk/);
  // Voting: the per-day rule from voting.constants.ts.
  has(terms, /5 free votes/);
  // Referrals: the caps and clawback the disclosure screen already promises.
  has(terms, /no income guarantee/i);
  has(terms, /clawback/);
  // Jurisdiction and the data-protection law the consent record exists to satisfy.
  has(terms, /Nigeria/);
  has(terms, /Nigeria Data Protection Act 2023/);
});

test('the two documents describe one company, not two', () => {
  // Drift here is the quiet failure: the sign-up sheet shows a Privacy Policy naming one
  // operator and a Terms naming another.
  const meta = (doc: LegalDoc, label: string) => doc.meta.find((m) => m.label === label)?.value;
  for (const label of ['Operator', 'Website', 'Application']) {
    assert.equal(meta(LEGAL_DOCS.terms, label), meta(LEGAL_DOCS.privacy, label), `${label} differs between Terms and Privacy`);
  }
  assert.match(meta(LEGAL_DOCS.terms, 'Contact') ?? '', /@/);
  assert.equal(meta(LEGAL_DOCS.privacy, 'Privacy Contact'), meta(LEGAL_DOCS.terms, 'Contact'));
});

test('the documents only promise navigation this build actually has', () => {
  // Found twice while drafting: the Terms pointed at "Settings → Notifications" for the
  // marketing opt-out and at "Settings → Legal" for re-reading the agreement. Neither hub
  // exists in the app, and an app-store listing was claimed for documents nobody had
  // published there. A consent document that tells a person to go somewhere they cannot
  // find is worse than a shorter one — so the copy stays pinned to routes in app/.
  const ROUTED_SCREEN_NAMES = ['welcome', 'sign-up'];
  for (const doc of Object.values(LEGAL_DOCS)) {
    const text = textOf(doc);
    assert.doesNotMatch(text, /Settings\s*(?:→|->)/, `${doc.slug}: promises a Settings path the app does not have`);
    assert.doesNotMatch(text, /\bapp store\b/i, `${doc.slug}: promises a store listing outside this build`);
    for (const m of text.matchAll(/([A-Za-z][A-Za-z-]+)\sscreen\b/gi)) {
      assert.ok(
        ROUTED_SCREEN_NAMES.includes(m[1].toLowerCase()),
        `${doc.slug}: "${m[1]} screen" is not a screen the app routes to`,
      );
    }
  }
});

test('the bundled Privacy Policy still matches the published one', () => {
  // The app must not promise a policy that differs from spotlightng.com's. The web
  // workspace is not always in the build context (a mobile-only checkout, a CI image),
  // so this skips rather than fails when the file is absent.
  if (!fs.existsSync(PUBLISHED_PRIVACY)) return;

  const published = fs.readFileSync(PUBLISHED_PRIVACY, 'utf8');
  const headings = published
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('## '))
    .map((l) => l.slice(3).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ').trim());

  const bundled = LEGAL_DOCS.privacy.sections.map((s) => s.heading);
  assert.deepEqual(bundled, headings, 'the published policy changed sections; re-transcribe src/legal/privacy.ts');
});
