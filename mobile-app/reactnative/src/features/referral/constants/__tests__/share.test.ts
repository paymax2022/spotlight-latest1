// node --experimental-strip-types --test "src/features/referral/constants/__tests__/*.test.ts"
//
// The profile tab shows the signed-in user's own code beside a Share action. The pair
// has to be built from whatever the dashboard returned, and the two rules the screen
// cannot reason about inline live here: an account with no code must produce nothing at
// all, and the link that goes out has to carry the code that is on screen — the
// dashboard read and the code can come from different queries, and a stale pair invites
// people under someone else's attribution.
//
// The HOST is a third rule, and it was wrong: the module shipped
// `https://spotlight.ng/j/…`, a name that has no DNS record (`dig +short spotlight.ng`
// returns nothing; curl fails at resolution, so the link cannot even reach a 404). The
// web app everyone else links to is `https://www.spotlightng.com`. These specs pin the
// canonical host and its one override path, because a share sheet that hands out a
// dead domain costs every referral the app generates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inviteWebBase, referralShare, REFERRAL_SHARE_BASE } from '../share.ts';

test('builds the invite link on the host that actually resolves', () => {
  assert.deepEqual(referralShare('ABCDE'), {
    code: 'ABCDE',
    link: 'https://www.spotlightng.com/j/ABCDE',
  });
});

// The bug this file exists to prevent: an unresolvable host replayed from a mock, a
// stale constant, or a copy-paste. Any link the module produces must sit on the
// deployed web origin.
test('never hands out the unresolvable spotlight.ng host', () => {
  const cases = ['ABCDE', 'jide4', '  k7qx2  '];
  for (const code of cases) {
    const share = referralShare(code);
    assert.ok(share);
    assert.ok(!share!.link.includes('spotlight.ng/'), `link ${share!.link} points at a domain with no DNS`);
    assert.ok(share!.link.startsWith('https://'), `link ${share!.link} is not https`);
  }
  assert.ok(!REFERRAL_SHARE_BASE.includes('spotlight.ng/'));
});

test('keeps the link the engine returned', () => {
  assert.deepEqual(
    referralShare('JIDE4', 'https://www.spotlightng.com/j/JIDE4?src=profile'),
    { code: 'JIDE4', link: 'https://www.spotlightng.com/j/JIDE4?src=profile' },
  );
});

// A cached code paired with another fetch's link would invite people with the wrong
// attribution, so a link that does not carry the code counts as no link.
test('drops a link that does not contain the code', () => {
  assert.deepEqual(referralShare('ABCDE', 'https://www.spotlightng.com/j/ZZZZZ'), {
    code: 'ABCDE',
    link: 'https://www.spotlightng.com/j/ABCDE',
  });
});

// Nothing to show, nothing to share.
test('no code means no share payload', () => {
  for (const empty of [undefined, null, '', '   ']) {
    assert.equal(referralShare(empty), null, `expected null for ${JSON.stringify(empty)}`);
  }
});

// Codes are stored upper-cased; a legacy lower-case row has to be presented the way the
// attribution lookup resolves it, and without the padding a stored value can carry.
test('trims and upper-cases what is displayed and shared', () => {
  const share = referralShare('  k7qx2  ');
  assert.ok(share);
  assert.equal(share.code, 'K7QX2');
  assert.equal(share.link, 'https://www.spotlightng.com/j/K7QX2');
});

// Staging and preview builds point the same screen at another origin. The precedence is
// the one the voting share already uses: an explicit share base wins, then a web base,
// then the site URL, and a value that is empty after trimming falls back rather than
// producing a link that starts with "/j/".
test('share base precedence: explicit share, then web, then site, then production', () => {
  assert.equal(inviteWebBase({ share: 'https://share.example.com' }), 'https://share.example.com');
  assert.equal(inviteWebBase({ share: 'https://share.example.com', web: 'https://web.example.com' }), 'https://share.example.com');
  assert.equal(inviteWebBase({ web: 'https://web.example.com', site: 'https://site.example.com' }), 'https://web.example.com');
  assert.equal(inviteWebBase({ site: 'https://site.example.com' }), 'https://site.example.com');
  assert.equal(inviteWebBase({}), 'https://www.spotlightng.com');
});

// A configured host carrying a trailing slash would yield `//j/CODE`, and one that is
// whitespace-only would yield a relative link. Both must collapse to the canonical host.
test('trims padding and strips trailing slashes from a configured host', () => {
  assert.equal(inviteWebBase({ share: '  https://staging.spotlightng.com/  ' }), 'https://staging.spotlightng.com');
  assert.equal(inviteWebBase({ share: '   ' }), 'https://www.spotlightng.com');
  assert.equal(inviteWebBase({ share: undefined, web: '' }), 'https://www.spotlightng.com');
});
