// Behaviour: the organiser of a shared ride can see and answer the requests their own
// invite produced, from the screen they are already on. Run with npm run test:mobility
//
// Why this file exists. `DecidePoolRequest` accepts the pool's driver OR its organiser and
// records which one answered (`backend/internal/transport/pooling_service.go:3182-3187`), and
// the rider rail mounts both the queue read and the decide POST
// (`backend/internal/app/ride_pooling_routes.go:117-118`). The driver screen wired all of it.
// The rider screen — the only place A ever is — did not: it told A that a request "still needs
// the driver's approval", which is what a one-sided reading of the flow looks like from the
// outside, and A's passengers sat unanswered unless a driver happened to open their own app.
//
// These are source guards, the convention in this folder: they pin the wiring, not a render.
// What they must catch is the wiring silently falling away again — a hook dropped, the buttons
// offered on a pool that can no longer answer, or the version-stale guard removed so a lost race
// double-decides.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url).slice(0, fileURLToPath(import.meta.url).lastIndexOf('/'));
const appRoot = join(here, '..', '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(appRoot, rel), 'utf8');

const SHARE = 'app/mobility/trip/[id]/share.tsx';
const src = read(SHARE);

/**
 * What the screen actually renders, with the comments taken out.
 *
 * The corrections below are explained in comments that quote the sentence they replace — so a
 * bare `src.includes` would fail on the explanation. Only the visible copy is the contract.
 */
const visible = src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^\s*\/\/.*$/gm, '');

test('the rider screen reads the request queue and can answer it', () => {
  assert.match(src, /const queue = usePoolRequests\(pool\.data\?\.id/, 'the queue hook must be mounted');
  assert.match(src, /const decide = useDecidePoolRequest\(pool\.data\?\.id, id\)/, 'the decide mutation, on the same pool');
  assert.ok(src.includes('onDecide(r.id, \'approved\')'), 'an approvable row offers Approve');
  assert.ok(src.includes('onDecide(r.id, \'declined\')'), 'and Decline, because a decline also frees the seat');
  assert.ok(src.includes('testID={`request-${r.id}`}'), 'so an end-to-end walk can find a row by id');
});

test('the queue only polls while an answer is still possible', () => {
  // A CONFIRMED pool cannot be decided on (`pooling_service.go:3189-3191`), so keeping a
  // poll running there would be a timer that produces an error the rider cannot act on.
  assert.match(
    src,
    /usePoolRequests\(pool\.data\?\.id, \{ poll: pool\.data\?\.state === 'OPEN' \}\)/,
    'poll must be tied to the pool being OPEN, not left on always',
  );
});

test('a decision carries the version we are holding, and a lost race refetches', () => {
  assert.match(src, /body: \{ decision, expected_version: p\.stateVersion \}/, 'no blind replay');
  assert.ok(src.includes('queue.refetch();'), 'the refusal path re-reads the queue');
});

test('buttons exist only while they can succeed, per row for the pending one', () => {
  assert.match(src, /const canDecide = p\?\.state === 'OPEN'/, 'the gate mirrors the server rule');
  assert.ok(src.includes('{canDecide ? ('), 'the action row is conditional');
  assert.ok(
    src.includes('decide.isPending && decide.variables?.participantId === r.id'),
    'loading is keyed to the row that was tapped, not to every waiting row',
  );
  assert.ok(
    src.includes('decide.isPending && decide.variables?.participantId !== r.id'),
    'the others are disabled rather than silently double-firing',
  );
});

test('answered requests stay visible after the pool closes', () => {
  // The card itself survives OPEN ending — "what happened to the people who asked" is a
  // question A keeps asking — but an empty closed pool adds no card.
  assert.ok(src.includes('{requests.length > 0 || canDecide ? ('), 'the queue card is guarded, not unconditional');
  assert.ok(src.includes('const answered = requests.filter((r) => r.state !== \'PENDING\')'), 'answered rows are separated');
  assert.ok(src.includes('Already answered'), 'and labelled as finished');
});

test('the screen no longer promises an approval step that does not exist', () => {
  // Pre-consent there is no pool and no quote at all (`pooling_service.go:1153-1155`), so the
  // number A was said to approve cannot be shown, and the consent checksum gate only runs on a
  // checksum the client has no way to obtain (`pooling_service.go:1861-1872`).
  assert.ok(!visible.includes('you approve the number before it is'), 'no unverifiable money promise');
  assert.ok(!visible.includes("needs the driver's approval"), 'the driver is not the only decider');
  // Removal is half a fix; what replaced it has to be the true sentence, not a blank.
  assert.match(visible, /shows you the new number/, 'the recalculation is still explained');
  assert.match(visible, /You and the driver can each answer a request/, 'both deciders are named');
});

test('the organiser is not left with the driver-side error voice', () => {
  assert.ok(src.includes('poolDecideErrorMessage(e)'), 'a decide refusal is explained in decide context');
  const handler = src.slice(src.indexOf('const onDecide'), src.indexOf('const onRevoke'));
  assert.ok(!handler.includes('poolErrorMessage('), 'and not with the join-path copy that says "your balance"');
});
