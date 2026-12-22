// THE CODE-NAMING GUARD. Run with npm run test:mobility
//
// Pooling refusals are named in one place on the server (`PoolErrorCode` in
// contracts/transport.openapi.yaml) and the client used to pattern-match them with
// `/^POOL_|^PIN_|^INVALID_PIN$/`. That regex had two holes: it named INVALID_PIN, which
// no Go handler has ever emitted (verify-pin answers PIN_MISMATCH at 422 and PIN_LOCKED
// at 429/423 — backend/internal/transport/model.go:72, pin_attempts.go:29), and a prefix
// test cannot tell a real code from a hypothetical one, so it silently discarded any
// future code outside those prefixes while admitting any inside them.
//
// The fix is an explicit set (`POOL_WIRE_ERROR_CODES` in utils/poolingWire.ts). These
// tests are what stop it from drifting again: the set is compared against the contract
// enum as parsed from the file, not against a copy of it written here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POOL_WIRE_ERROR_CODES, poolErrorMessage, toPoolError } from '../poolingWire.ts';
import { httpError } from './poolingGolden.ts';

const here = dirname(fileURLToPath(import.meta.url));
// .../mobile-app/reactnative/src/features/mobility/utils/__tests__ -> repo root
const repoRoot = resolve(here, '..', '..', '..', '..', '..', '..', '..');
const contractPath = join(repoRoot, 'contracts', 'transport.openapi.yaml');

/**
 * `components.schemas.PoolErrorCode.enum` — the block after that key, at its own indent,
 * read as list items. Kept dumb on purpose: a parser that guesses is a guard that lies.
 */
function contractPoolErrorCodes(src: string): string[] {
  const start = src.indexOf('\n    PoolErrorCode:\n');
  assert.ok(start >= 0, 'PoolErrorCode is gone from the contract — this guard needs its eye reopening');
  const rest = src.slice(start + '\n    PoolErrorCode:\n'.length);
  const lines = rest.split('\n');
  const codes: string[] = [];
  for (const line of lines) {
    if (line.trim() === '') continue;
    // Any line back at the schema-key indent (4 spaces) or shallower ends the block.
    if (/^ {0,4}\S/.test(line)) break;
    const item = /^\s+-\s+([A-Z][A-Z0-9_]+)\s*$/.exec(line);
    if (item) codes.push(item[1]);
    else if (codes.length > 0) break; // `description:` etc. ends the enum
  }
  return codes;
}

test('the contract enum parses (a guard that sees nothing guards nothing)', () => {
  const codes = contractPoolErrorCodes(readFileSync(contractPath, 'utf8'));
  assert.ok(codes.length >= 12, `parsed ${codes.length} codes from ${contractPath}: ${codes.join(',')}`);
  assert.ok(codes.includes('POOL_COMMISSION_UNFUNDED'), 'the 402 from reserveCommission must be in the parse');
});

test('every pooling code the client accepts is a contract code or the live PIN shape', () => {
  const contract = contractPoolErrorCodes(readFileSync(contractPath, 'utf8'));
  // The two PIN refusals are not pooling codes by design — the contract's own
  // PoolErrorCode description says hand-off refusals reuse the solo verify-pin shape.
  const soloPinShape = ['PIN_MISMATCH', 'PIN_LOCKED'];
  const accepted = Object.keys(POOL_WIRE_ERROR_CODES).sort();
  const wanted = [...contract, ...soloPinShape].sort();
  assert.deepEqual(
    accepted,
    wanted,
    `client ${accepted.join(',')} ≠ contract ${wanted.join(',')} — add the code to the union AND decide what the rider sees`,
  );
});

test('INVALID_PIN is not named anywhere the pooling feature reads a wire code', () => {
  for (const rel of [
    'src/features/mobility/types/pooling.ts',
    'src/features/mobility/utils/poolingWire.ts',
    'src/features/mobility/api/pooling.api.ts',
  ]) {
    const src = readFileSync(join(repoRoot, 'mobile-app', 'reactnative', rel), 'utf8');
    const codeOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .split('\n')
      .filter((line) => !/^\s*\/\//.test(line) && !/(^|[^:]):\/\/.*$/.test(line))
      .join('\n');
    assert.ok(!codeOnly.includes('INVALID_PIN'), `${rel} still uses INVALID_PIN as a code`);
  }
});

test('a code the client does not name still shows the server its own reason', () => {
  // Dropping an unlisted code out of `PoolError.code` must be invisible to the rider:
  // the switch has no case for it either way, so the wire text is what renders.
  const unknown = httpError(409, 'POOL_REASSIGNED_AWAY', 'this pool moved to another trip');
  assert.equal(toPoolError(unknown).code, undefined, 'unlisted codes are not laundered into the union');
  assert.equal(poolErrorMessage(unknown), 'this pool moved to another trip');
  // …and a listed code keeps its typed copy instead of raw wire text.
  assert.match(poolErrorMessage(httpError(409, 'POOL_FULL', 'raw')), /filled up/);
});
