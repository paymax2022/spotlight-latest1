// Pure-logic regression test for the K11 poll mapping.
// Run with `npm run test:kyc-verify` (node --test, strip-types).
//
// What these guard: `GET /api/finance/kyc/session/{id}` answers with the named
// envelope {"session":…,"checks":…}. Mapping that body to a session must expose
// `status`, because K11 decides success/failure purely from that field. Before
// this existed, the envelope reached the screen as the session, `status` was
// undefined, and the member sat on "Checking for updates…" forever while the
// backend had already auto-verified them through Dojah.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapSession, mapCheck } from '../sessionResponse.ts';
import { isSessionSettled } from '../statusRules.ts';

// Verbatim shape of handler.go's GetSession response.
const ENVELOPE = {
  session: {
    id: '0f0e1d2c-3b4a-5968-7a1b-2c3d4e5f6a7b',
    user_id: '9d8c7b6a-5e4f-3210-9876-543210fedcba',
    target_tier: 2,
    status: 'TIER_VERIFIED',
    created_at: '2026-12-01T13:00:00Z',
    updated_at: '2026-12-01T13:00:05Z',
  },
  checks: [
    {
      id: 'c1',
      session_id: '0f0e1d2c-3b4a-5968-7a1b-2c3d4e5f6a7b',
      type: 'ID_NUMBER',
      provider: 'dojah',
      status: 'PASSED',
      match: true,
      confidence: 100,
      matched_name: 'ADEBANJO TOLU',
      matched_dob: '1994-02-11',
      reason: 'dojah: identity verified',
      created_at: '2026-12-01T13:00:05Z',
    },
  ],
};

test('the {"session":…,"checks":…} envelope exposes status (the K11 stuck bug)', () => {
  const s = mapSession(ENVELOPE);
  assert.equal(s.status, 'TIER_VERIFIED');
  assert.equal(s.id, ENVELOPE.session.id);
  assert.equal(s.targetTier, 2, 'target_tier must land on camelCase targetTier');
  assert.ok(isSessionSettled(s.status), 'a verified session must read as settled');
});

test('envelope checks are mapped, with the backend enum translated', () => {
  const s = mapSession(ENVELOPE);
  assert.equal(s.checks?.length, 1);
  assert.equal(s.checks?.[0].type, 'id-number');
  assert.equal(s.checks?.[0].provider, 'dojah');
  assert.equal(s.checks?.[0].matchedName, 'ADEBANJO TOLU');
});

test('a failed session reads as settled too (K11 must leave on both outcomes)', () => {
  const s = mapSession({ ...ENVELOPE, session: { ...ENVELOPE.session, status: 'TIER_FAILED' } });
  assert.equal(s.status, 'TIER_FAILED');
  assert.ok(isSessionSettled(s.status));
});

test('the still-waiting status is not settled', () => {
  const s = mapSession({ ...ENVELOPE, session: { ...ENVELOPE.session, status: 'TIER_PENDING' } });
  assert.equal(isSessionSettled(s.status), false);
});

test('a bare session (POST /session, and the cache seed) still maps', () => {
  const bare = { id: 'vs_9', target_tier: 1, status: 'TIER_PENDING' };
  const s = mapSession(bare);
  assert.equal(s.id, 'vs_9');
  assert.equal(s.status, 'TIER_PENDING');
  assert.deepEqual(s.checks, []);
});

test('a doubly-wrapped {data:{…}} body is unwrapped once', () => {
  const s = mapSession({ data: ENVELOPE });
  assert.equal(s.status, 'TIER_VERIFIED');
});

test('an error body never fabricates a verified status', () => {
  const s = mapSession({ error: 'no_provider' });
  assert.equal(s.status, undefined);
  assert.equal(isSessionSettled(s.status as never), false);
});

test('mapCheck falls back to the caller type when the server omits it', () => {
  assert.equal(mapCheck({ id: 'c2', status: 'PENDING' }, 'liveness').type, 'liveness');
});

// The bug, pinned. `unwrap` only strips `{ data }`, so on this route it returns
// the envelope itself — which is why K11 read `status: undefined` and spun. This
// assertion is the reason mapSession exists; if someone routes getSession back
// through bare `unwrap`, the tests above go red and this one says why.
test('bare unwrap of this route loses the status (do not use it here)', () => {
  const bareUnwrap = (res: { data: { data?: unknown } }) => (res.data?.data ?? res.data) as any;
  const broken = bareUnwrap({ data: ENVELOPE });
  assert.equal(broken.status, undefined);
  assert.equal(isSessionSettled(broken.status), false);
  assert.equal(mapSession(ENVELOPE).status, 'TIER_VERIFIED');
});
