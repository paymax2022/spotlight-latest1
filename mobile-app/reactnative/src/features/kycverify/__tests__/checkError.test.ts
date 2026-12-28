// Pure-logic tests for the ID-check error classifier.
// Run with `npm run test:kyc-verify` (node --test, strip-types).
//
// What these guard: the backend distinguishes four failure modes and says so with
// a stable `code` field (handler.go writeErr), while the screen had one sentence
// for all of them and no way to act on any of them. So the contract under test is
// (a) each code maps to its own, differently actionable answer, and (b) nothing the
// server or the vendor said verbatim ever reaches the member — the raw body can
// carry internal vocabulary and, from a vendor, an echoed identifier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyCheckError } from '../checkError.ts';

/** Shape an axios rejection arrives with (only the parts the classifier reads). */
const http = (status: number, data?: unknown) => ({
  isAxiosError: true,
  message: `Request failed with status code ${status}`,
  response: { status, data },
});

test('no_provider is its own case: on us, retryable, support offered', () => {
  const f = classifyCheckError(http(503, { error: 'internal server error', code: 'no_provider' }));
  assert.equal(f.kind, 'providersUnavailable');
  assert.equal(f.action, 'retry');
  assert.equal(f.retryable, true);
  assert.equal(f.support, true);
});

test('provider_timeout is "slow", not "unreachable"', () => {
  const f = classifyCheckError(http(503, { code: 'provider_timeout' }));
  assert.equal(f.kind, 'providersBusy');
  assert.equal(f.action, 'retry');
  assert.equal(f.retryable, true);
});

test('the two outage cases do not read the same as each other', () => {
  const a = classifyCheckError(http(503, { code: 'no_provider' }));
  const b = classifyCheckError(http(503, { code: 'provider_timeout' }));
  assert.notEqual(a.title, b.title);
  assert.notEqual(a.message, b.message);
});

test('consent_required sends the member back to consent, not to a retry', () => {
  const f = classifyCheckError(http(403, { code: 'consent_required' }));
  assert.equal(f.kind, 'consentMissing');
  assert.equal(f.action, 'consent');
  assert.equal(f.retryable, false);
});

test('id_type_already_used keeps the ID picker and names the ID type', () => {
  const f = classifyCheckError(http(409, { code: 'id_type_already_used' }), { idType: 'BVN' });
  assert.equal(f.kind, 'idTypeUsed');
  assert.equal(f.action, 'changeId');
  assert.match(f.message, /BVN/);
});

test('a 401 is a session problem — retrying the check cannot fix it', () => {
  const f = classifyCheckError(http(401, { error: 'unauthenticated' }));
  assert.equal(f.kind, 'unauthorized');
  assert.equal(f.action, 'back');
  assert.equal(f.retryable, false);
});

// A wait that expired on the phone is not the same claim as having no network: the
// backend may still be working on the check (its own budget is longer than the
// client's), and "check your connection" would send the member off to diagnose the
// wrong thing.
test('no network reads as offline; a client-side wait reads as still working', () => {
  const offline = [
    { isAxiosError: true, code: 'ERR_NETWORK', message: 'Network Error' },
    { isAxiosError: true, code: undefined, message: 'fetch failed' },
    { isAxiosError: true, code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND api.spotlightng.com' },
  ];
  for (const err of offline) {
    const f = classifyCheckError(err);
    assert.equal(f.kind, 'offline', `expected offline for ${JSON.stringify(err)}`);
    assert.equal(f.action, 'retry');
    assert.equal(f.retryable, true);
  }

  const f = classifyCheckError({ isAxiosError: true, code: 'ECONNABORTED', message: 'timeout of 15000ms exceeded' });
  assert.equal(f.kind, 'clientTimeout');
  assert.equal(f.action, 'retry');
  assert.equal(f.retryable, true);
  assert.doesNotMatch(`${f.title} ${f.message}`.toLowerCase(), /offline|connection|network/);
  assert.notEqual(f.title, classifyCheckError(offline[0]).title);
});

test('a thrown bug is not presented as the member being offline', () => {
  const f = classifyCheckError(new TypeError('Cannot read properties of undefined'));
  assert.equal(f.kind, 'unknown');
  assert.doesNotMatch(f.message.toLowerCase(), /offline|connection|wi-?fi/);
});

test('4xx without a code reads as a rejected request, 5xx as the service being down', () => {
  assert.equal(classifyCheckError(http(400, { error: 'invalid request body' })).kind, 'rejected');
  assert.equal(classifyCheckError(http(502, { error: 'Bad Gateway' })).kind, 'providersUnavailable');
  assert.equal(classifyCheckError(http(500, {})).kind, 'unknown');
});

// The reported symptom was one hard-coded sentence. These fail if the classifier
// starts pasting provider/server text through.
test('never repeats server vocabulary back to the member', () => {
  const f = classifyCheckError(
    http(503, {
      error: 'kycverify: no provider available for check type: hops=dojah=error,youverify=not-configured',
      code: 'no_provider',
    }),
  );
  for (const leak of ['kycverify', 'provider', 'hops=', 'not-configured', 'dojah', 'internal server error']) {
    const haystack = `${f.title} ${f.message}`.toLowerCase();
    assert.equal(haystack.includes(leak.toLowerCase()), false, `copy must not contain "${leak}"`);
  }
});

test('never echoes an identifier the vendor put in its error text', () => {
  const bvn = '12345678901';
  const f = classifyCheckError({
    isAxiosError: true,
    message: `dojah: lookup failed for ${bvn}`,
    response: { status: 502, data: { error: `dojah: lookup failed for ${bvn}` } },
  });
  assert.equal(`${f.title} ${f.message}`.includes(bvn), false);
});

test('null / undefined error degrades to the unknown case rather than throwing', () => {
  for (const err of [null, undefined, 'a string', 7, {}]) {
    const f = classifyCheckError(err);
    assert.equal(typeof f.title, 'string');
    assert.ok(f.title.length > 0);
    assert.ok(f.message.length > 0);
  }
});

test('every case carries copy, an action and a retryable flag', () => {
  const cases = [
    http(503, { code: 'no_provider' }),
    http(503, { code: 'provider_timeout' }),
    http(403, { code: 'consent_required' }),
    http(409, { code: 'id_type_already_used' }),
    http(401, {}),
    http(400, {}),
    http(500, {}),
    { code: 'ERR_NETWORK', message: 'Network Error' },
  ];
  const actions = new Set(['retry', 'changeId', 'consent', 'back']);
  for (const err of cases) {
    const f = classifyCheckError(err, { idType: 'NIN' });
    assert.ok(actions.has(f.action), `action ${f.action} must be one of the screen's four`);
    assert.equal(typeof f.retryable, 'boolean');
    assert.equal(typeof f.support, 'boolean');
    assert.ok(f.message.endsWith('.'), `message must be a sentence: ${f.message}`);
  }
});
