// THE GUARD. Design §8, "Mobile" row: the client never computes money.
// Run with npm run test:mobility
//
// Every kobo figure on a pooling screen comes from the server quote — primary,
// base, bonus, due, gross, fee, net, soloReferenceKobo. This test greps the shipped
// pooling files for arithmetic over any `*Kobo` identifier and fails if it finds
// one. `*.mock.ts` is exempt because the mock stands in for the backend, which is
// the only thing allowed to do this arithmetic (see pooling.mock.ts).
//
// Scope note: the operator rules are line-local and the call-shape rules span a
// few lines, which is exactly where a `reduce` over kobo fields lives. A value
// laundered through three variables would slip past — which is why the fixture
// replay tests assert the rendered integers instead. Together they are the rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url).slice(0, fileURLToPath(import.meta.url).lastIndexOf('/'));
// .../src/features/mobility/utils/__tests__ -> the reactnative app root
const appRoot = join(here, '..', '..', '..', '..', '..');

/** Files that render or transport a pool quote for a real user. */
function shippedPoolingFiles(): string[] {
  const roots = [join(appRoot, 'src', 'features', 'mobility'), join(appRoot, 'app', 'mobility')];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === '__tests__' || name === 'node_modules') continue;
        walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(name) || /\.mock\.ts$/.test(name)) continue;
      const src = readFileSync(full, 'utf8');
      const isPool = /pool/i.test(name) || /from '[^']*pooling(\.api)?'|usePooling|types\/pooling/.test(src);
      if (isPool) out.push(full);
    }
  };
  for (const r of roots) if (statSync(r).isDirectory()) walk(r);
  return out;
}

/** Line comments and block comments removed, so prose cannot trip the scan. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => line.replace(/(^|[^:]):\/\/.*$/, '$1').replace(/^\s*\/\/.*$/, ''))
    .join('\n');
}

const MONEY = '[A-Za-z0-9_]*Kobo\\b';
/** Same token reached through a member path, so `2 / q.dueKobo` is caught too. */
const PATH = '[A-Za-z0-9_.]*Kobo\\b';

interface Rule {
  name: string;
  re: RegExp;
  /** 'line' scans one line at a time; 'file' may span the call it is looking at. */
  scope: 'line' | 'file';
}

const FORBIDDEN: Rule[] = [
  { name: 'division of a kobo value', re: new RegExp(`${MONEY}\\s*(/|%)`), scope: 'line' },
  { name: 'kobo value used as a divisor', re: new RegExp(`(/|%)\\s*${PATH}`), scope: 'line' },
  { name: 'multiplication of a kobo value', re: new RegExp(`(${MONEY}\\s*\\*|\\*\\s*${PATH})`), scope: 'line' },
  { name: 'addition of a kobo value', re: new RegExp(`${MONEY}\\s*\\+`), scope: 'line' },
  { name: 'subtraction of a kobo value', re: new RegExp(`${MONEY}\\s*-`), scope: 'line' },
  { name: 'decimal formatting of a kobo value', re: new RegExp(`${MONEY}\\s*\\.toFixed`), scope: 'line' },
  { name: 'sum built over kobo fields', re: /\.reduce\s*\([\s\S]{0,240}?Kobo/, scope: 'file' },
  { name: 'rounding of a kobo value', re: /Math\.(?:round|floor|ceil|trunc)\s*\([\s\S]{0,120}?Kobo/, scope: 'file' },
  { name: 'float conversion of a kobo value', re: /(?:parseFloat|Number)\s*\(\s*[\s\S]{0,60}?Kobo/, scope: 'file' },
  { name: 'kobo value transformed at the display call', re: /formatNaira\s*\(\s*[^)\n]*[+*/%][^)\n]*\)/, scope: 'file' },
];

function lineOf(src: string, index: number): number {
  return src.slice(0, index).split('\n').length;
}

function violations(files: string[]): string[] {
  const out: string[] = [];
  for (const file of files) {
    const rel = relative(appRoot, file).split(sep).join('/');
    const code = stripComments(readFileSync(file, 'utf8'));
    for (const rule of FORBIDDEN) {
      if (rule.scope === 'line') {
        code.split('\n').forEach((line, i) => {
          if (rule.re.test(line)) out.push(`${rel}:${i + 1} ${rule.name}: ${line.trim().slice(0, 110)}`);
        });
      } else {
        for (const m of code.matchAll(new RegExp(rule.re.source, 'g'))) {
          out.push(`${rel}:${lineOf(code, m.index ?? 0)} ${rule.name}: ${m[0].replace(/\s+/g, ' ').slice(0, 110)}`);
        }
      }
    }
  }
  return out;
}

test('the guard actually sees the pooling feature (a rename must not empty it)', () => {
  const files = shippedPoolingFiles().map((f) => relative(appRoot, f).split(sep).join('/'));
  for (const required of [
    'src/features/mobility/api/pooling.api.ts',
    'src/features/mobility/hooks/usePooling.ts',
    'src/features/mobility/utils/poolingWire.ts',
    'src/features/mobility/types/pooling.ts',
    'src/features/mobility/components/PoolDisclosurePair.tsx',
    'src/features/mobility/components/PoolingMoneyCard.tsx',
    'src/features/mobility/components/PoolingParticipantRow.tsx',
    'app/mobility/trip/[id]/share.tsx',
    'app/mobility/ride-share/index.tsx',
    'app/mobility/ride-share/[offerId].tsx',
    'app/mobility/driver/pool/[id].tsx',
  ]) {
    assert.ok(files.includes(required), `guard is blind to ${required}`);
  }
  assert.ok(files.length >= 11, `expected the whole feature, scanned ${files.length} files`);
});

test('the scan itself fires: a guard that cannot fail guards nothing', () => {
  const bad: [string, string][] = [
    ['const half = quote.primaryDueKobo / 2', 'division of a kobo value'],
    ['const ratio = base / quote.dueKobo', 'kobo value used as a divisor'],
    ['const naira = row.dueKobo / 100', 'division of a kobo value'],
    ['fee: quote.grossKobo * 0.05', 'multiplication of a kobo value'],
    ['tip: joiner.dueKobo + 500', 'addition of a kobo value'],
    ['held: quote.commissionKobo - quote.reservedKobo', 'subtraction of a kobo value'],
    ['const solo = fares.reduce((n, f) => n + f.dueKobo, 0)', 'sum built over kobo fields'],
    ['<Text>{Math.round(row.dueKobo)}</Text>', 'rounding of a kobo value'],
    ['const x = parseFloat(row.netKobo)', 'float conversion of a kobo value'],
    ['{row.dueKobo.toFixed(2)}', 'decimal formatting of a kobo value'],
    ['{formatNaira(preview.dueKobo / 100)}', 'kobo value transformed at the display call'],
  ];
  for (const [line, expected] of bad) {
    const hit = FORBIDDEN.filter((r) => r.re.test(line)).map((r) => r.name);
    assert.ok(hit.length > 0, `NOT DETECTED: ${line}`);
    assert.ok(hit.includes(expected), `${line} → ${hit.join(', ')}`);
  }

  // A multi-line reduce is the shape that actually ships a bug.
  const spread = [
    'const total = pool.quote.participants',
    '  .filter((p) => p.state === "APPROVED")',
    '  .reduce((n, p) => n + p.dueKobo, 0);',
  ].join('\n');
  assert.match(spread, FORBIDDEN.find((r) => r.name === 'sum built over kobo fields')!.re);

  // And every shape the feature really uses stays clean.
  const good = [
    'dueKobo: p.dueKobo,',
    '<Text>{formatNaira(row.dueKobo)}</Text>',
    'const d = toDisclosure(pool.quote, meId);',
    'soloReferenceKobo={preview.soloReferenceKobo}',
    'if (typeof q.soloReferenceKobo === "number") return null;',
    'joinerDueKobo: Array.isArray(q.joinerDueKobo) ? [...q.joinerDueKobo] : [],',
    'rows.filter((r) => r.role === "joiner").length',
    '{seatsTaken}/{seatsTotal}',
  ];
  for (const line of good) {
    const hit = FORBIDDEN.filter((r) => r.re.test(line)).map((r) => r.name);
    assert.deepEqual(hit, [], `FALSE POSITIVE: ${line} → ${hit.join(', ')}`);
  }
});

test('no shipped pooling file adds, divides, reduces or rounds a *Kobo value', () => {
  const offenders = violations(shippedPoolingFiles());
  assert.deepEqual(offenders, [], `client-side money math found:\n${offenders.join('\n')}`);
});

test('commented-out maths does not count, but a live one two lines down does', () => {
  // Guards against the obvious way to "fix" this test.
  const sneaky = violations([join(appRoot, 'src', 'features', 'mobility', 'utils', 'poolingWire.ts')]);
  assert.deepEqual(sneaky, []);
  const withCode = stripComments(['// dueKobo: a.dueKobo / 2', 'const x = row.dueKobo * 2;'].join('\n'));
  assert.ok(!/\/ 2/.test(withCode), 'the commented line was removed');
  assert.match(withCode, FORBIDDEN.find((r) => r.name === 'multiplication of a kobo value')!.re);
});

test('the exemption is exactly *.mock.ts, and no other file may claim it', () => {
  const scanned = shippedPoolingFiles();
  assert.ok(scanned.length > 0, 'the walk found nothing, which would make the guard vacuous');
  assert.deepEqual(
    scanned.filter((f) => /\.mock\.ts$/.test(f)),
    [],
    'only the mock is exempt, and it is exempt by name — not by being missed',
  );
  const mockSrc = readFileSync(join(appRoot, 'src', 'features', 'mobility', 'mocks', 'pooling.mock.ts'), 'utf8');
  assert.ok(/Math\.(min|max|floor)/.test(mockSrc), 'the mock models the server, so it does arithmetic');
  // Its displayed money is the fixture's own integers, hard-coded, so the mock and
  // the live backend cannot drift into different numbers.
  assert.ok(/1_000_000/.test(mockSrc) && /433_333/.test(mockSrc) && /666_667/.test(mockSrc));
  const screens = ['app/mobility/trip/[id]/share.tsx', 'app/mobility/driver/pool/[id].tsx'];
  for (const rel of screens) {
    const src = readFileSync(join(appRoot, rel), 'utf8');
    assert.ok(!/pooling\.mock/.test(src), `${rel} must reach the mock through pooling.api.ts`);
  }
});
