/**
 * Contract-gate coverage — the guard behind `npm run contract:check`.
 *
 * Why this file exists: the lane step was named "Contract check (implementation vs
 * openapi.yaml)", but the script conformed exactly one namespace (estate) and silently
 * accepted every other route. `GET /api/v1/home` (Step 7) passed that step while
 * appearing in no contract at all, and nothing in CI could notice. These specs make the
 * module registry itself assertable: dropping a module from `MODULES`, or deleting its
 * contract file, turns this red instead of quietly narrowing the gate.
 *
 * The pure functions are tested against fixtures (so drift in *both* directions is proven,
 * not assumed), and the last spec runs them against the real repository — the same code the
 * CLI runs, not a reimplementation.
 *
 * Placed under tests/unit/config on purpose: the lane's "Config contracts" step is
 * `vitest run tests/unit/config`. Anywhere else in this tree, CI would never execute it.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

import {
  MODULES,
  METHODS,
  deriveRoutePath,
  specOpsFrom,
  implOpsFrom,
  walkRouteFiles,
  diffOps,
} from '../../../scripts/contract-check.mjs';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const contracts = join(web, '..', 'contracts');

const specText = (rel: string) => readFileSync(join(contracts, rel), 'utf8');

describe('contract:check module registry', () => {
  it('conforms every namespace that has a module contract, not just estate', () => {
    expect(MODULES.map((m: { name: string }) => m.name)).toEqual(['estate', 'home']);
  });

  it('points each module at a contract file and a route root that exist', () => {
    const census = MODULES.map((m: { name: string; spec: string; route: string }) => ({
      name: m.name,
      spec: existsSync(join(contracts, m.spec)),
      routes: existsSync(join(web, 'app', 'api', 'v1', m.route)),
    }));
    expect(census).toEqual([
      { name: 'estate', spec: true, routes: true },
      { name: 'home', spec: true, routes: true },
    ]);
  });

  it('checks all five HTTP verbs a route.ts may export', () => {
    expect(METHODS).toEqual(['get', 'post', 'put', 'patch', 'delete']);
  });
});

describe('deriveRoutePath', () => {
  it('maps a route file onto the path its /api/v1 server prefix implies', () => {
    expect(deriveRoutePath('/repo/frontend-web/app/api/v1/home/route.ts')).toBe('/home');
    expect(deriveRoutePath('/repo/frontend-web/app/api/v1/estate/dues/[id]/pay/route.ts'))
      .toBe('/estate/dues/{id}/pay');
  });

  it('converts rest segments to the brace form OpenAPI uses', () => {
    expect(deriveRoutePath('/x/app/api/v1/estate/documents/[...key]/route.ts'))
      .toBe('/estate/documents/{key}');
  });
});

describe('specOpsFrom', () => {
  it('reads the methods declared under a path and ignores structural keys', () => {
    const ops = specOpsFrom([
      'paths:',
      '  /home:',
      '    parameters:',
      '      - name: activityLimit',
      '    get:',
      '      summary: Home',
      '  /dues/{id}:',
      '    get:',
      '    post:',
      '',
    ].join('\n'));
    expect([...ops].sort()).toEqual(['GET /dues/{id}', 'GET /home', 'POST /dues/{id}']);
  });

  it('stops at the first top-level key after paths:', () => {
    // components: reuses the same indentation for its children; without the dedent break a
    // `get:` under another block would be read as an operation.
    const ops = specOpsFrom(['paths:', '  /a:', '    get:', 'components:', '  /b:', '    post:', ''].join('\n'));
    expect([...ops]).toEqual(['GET /a']);
  });
});

describe('implOpsFrom', () => {
  it('counts only exported handlers, on the file it was given', () => {
    const ops = implOpsFrom([
      {
        file: '/repo/frontend-web/app/api/v1/home/route.ts',
        source: "export const dynamic = 'force-dynamic';\nexport async function GET(request: Request) {}\nfunction POST() {}\n",
      },
    ]);
    expect([...ops]).toEqual(['GET /home']);
  });

  it('sees each verb a route file exports', () => {
    const ops = implOpsFrom([{
      file: '/r/app/api/v1/estate/dues/[id]/pay/route.ts',
      source: 'export function POST() {}\nexport async function DELETE() {}\n',
    }]);
    expect([...ops].sort()).toEqual(['DELETE /estate/dues/{id}/pay', 'POST /estate/dues/{id}/pay']);
  });
});

describe('diffOps', () => {
  it('keeps the two directions of drift separate, sorted', () => {
    const spec = new Set(['GET /home', 'POST /stale']);
    const impl = new Set(['GET /home', 'GET /wallet']);
    expect(diffOps(spec, impl)).toEqual({ undocumented: ['GET /wallet'], unimplemented: ['POST /stale'] });
  });

  it('is empty when both sides agree', () => {
    expect(diffOps(new Set(['GET /home']), new Set(['GET /home'])))
      .toEqual({ undocumented: [], unimplemented: [] });
  });
});

describe('the real repository', () => {
  // The durable claim: for every registered module, the contract and the route tree say the
  // same thing. Written as a loop over MODULES so a new module is covered the moment it is
  // registered, with no second edit needed here.
  for (const m of MODULES as Array<{ name: string; spec: string; route: string }>) {
    it(`${m.name}: contract and implementation agree in both directions`, () => {
      const root = join(web, 'app', 'api', 'v1', m.route);
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const full = join(dir, name);
          if (statSync(full).isDirectory()) walk(full);
          else if (name === 'route.ts') files.push(full);
        }
      };
      walk(root);
      const impl = implOpsFrom(files.map((file) => ({ file, source: readFileSync(file, 'utf8') })));
      // the exported walker is the one the CLI uses; if the two ever disagree the gate and
      // this spec are testing different trees, which is worse than having no spec
      expect(walkRouteFiles(root).sort()).toEqual(files.sort());
      const { undocumented, unimplemented } = diffOps(specOpsFrom(specText(m.spec)), impl);
      expect({ undocumented, unimplemented }).toEqual({ undocumented: [], unimplemented: [] });
    });
  }
});
