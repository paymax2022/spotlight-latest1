#!/usr/bin/env node
/**
 * contract:check — OpenAPI contract guard.
 *
 * 1. Validates EVERY contracts/*.openapi.yaml parses and carries
 *    openapi+paths (AUD-DOC-003: 18 contract files existed but only estate
 *    was ever validated — a malformed contract was silently deployable).
 * 2. Module conformance: for each entry in MODULES, walks every route.ts under
 *    frontend-web/app/api/v1/<route>, derives (method, path) pairs,
 *    and asserts both directions of the implementation ↔ spec mapping hold
 *    against contracts/<spec>. A namespace is only gated once it is listed
 *    here; the run prints how many route namespaces are still ungated so the
 *    gap stays visible instead of reading as coverage.
 *
 * Adding a module takes one MODULES entry plus its contract file — and the
 * registry is itself asserted by tests/unit/config/contract-check.spec.ts, so
 * removing an entry is a red test rather than a silent narrowing.
 *
 * Exit 0 = all contracts valid + every registered module in sync; exit 1 =
 * drift or a missing contract (prints offending entries).
 *
 * The parse/diff logic is exported and pure (text and file lists in, sets out);
 * main() only reads disk and prints. That is what lets the spec exercise drift
 * in both directions without a fixture repository.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
export const CONTRACTS_DIR = join(repo, 'contracts');
const API_V1 = join(repo, 'frontend-web', 'app', 'api', 'v1');

export const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/**
 * Route namespaces that have a module contract and are therefore gated in both
 * directions. `spec` is a filename under contracts/, `route` a directory under
 * frontend-web/app/api/v1/. Contract paths are written relative to the module's
 * server (`servers: [/api/v1]`), which is what makes them comparable to the
 * derived route paths.
 */
export const MODULES = [
  { name: 'estate', spec: 'estate.openapi.yaml', route: 'estate' },
  { name: 'home', spec: 'home.openapi.yaml', route: 'home' },
];

function fail(msg, list) {
  console.error(`✗ contract:check — ${msg}`);
  for (const x of list ?? []) console.error('   - ' + x);
  process.exit(1);
}

// ── 1. Parse the spec's (path, method) pairs from the paths: block ──
export function specOpsFrom(text) {
  const lines = text.split('\n');
  const ops = new Set();
  let inPaths = false, curPath = null;
  for (const raw of lines) {
    if (/^paths:\s*$/.test(raw)) { inPaths = true; continue; }
    if (!inPaths) continue;
    if (/^\S/.test(raw)) break; // dedented to a new top-level key → end of paths
    const p = raw.match(/^  (\/\S*):\s*$/);
    if (p) { curPath = p[1]; continue; }
    const m = raw.match(/^    ([a-z]+):\s*$/);
    if (m && curPath && METHODS.includes(m[1])) ops.add(`${m[1].toUpperCase()} ${curPath}`);
  }
  return ops;
}

// ── 2. Walk route.ts files → (path, method) pairs ──
export function walkRouteFiles(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walkRouteFiles(full, acc);
    else if (name === 'route.ts') acc.push(full);
  }
  return acc;
}

/**
 * /…/app/api/v1/estate/dues/[id]/pay/route.ts → /estate/dues/{id}/pay
 * The /api/v1 cut is what aligns an on-disk route with a contract path written
 * against the module's `servers: [/api/v1]` base; `[x]` and `[...x]` both become
 * the brace form OpenAPI uses.
 */
export function deriveRoutePath(file) {
  const at = file.indexOf('/api/v1/');
  if (at < 0) throw new Error(`route path has no /api/v1/ segment: ${file}`);
  const rel = file.slice(at + '/api/v1'.length, -'/route.ts'.length);
  return rel.replace(/\[\.\.\.([^\]]+)\]/g, '{$1}').replace(/\[([^\]]+)\]/g, '{$1}');
}

export function implOpsFrom(routes) {
  const ops = new Set();
  for (const { file, source } of routes) {
    const path = deriveRoutePath(file);
    for (const m of METHODS) {
      const re = new RegExp(`export\\s+(async\\s+)?function\\s+${m.toUpperCase()}\\b`);
      if (re.test(source)) ops.add(`${m.toUpperCase()} ${path}`);
    }
  }
  return ops;
}

export function diffOps(spec, impl) {
  return {
    undocumented: [...impl].filter((o) => !spec.has(o)).sort(),
    unimplemented: [...spec].filter((o) => !impl.has(o)).sort(),
  };
}

// ── 0. Validate every contract file parses and is structurally OpenAPI ──
export function validateAllContracts() {
  const files = readdirSync(CONTRACTS_DIR).filter((f) => /\.(yaml|yml)$/.test(f));
  const bad = [];
  let totalOps = 0;
  for (const f of files) {
    try {
      const doc = parseYaml(readFileSync(join(CONTRACTS_DIR, f), 'utf8'));
      if (!doc?.openapi || typeof doc.paths !== 'object' || doc.paths === null) {
        throw new Error('missing openapi version or paths block');
      }
      for (const ops of Object.values(doc.paths)) {
        if (ops && typeof ops === 'object') {
          totalOps += Object.keys(ops).filter((m) => METHODS.includes(m)).length;
        }
      }
    } catch (e) {
      bad.push(`${f}: ${e.message}`);
    }
  }
  if (bad.length) fail('invalid contract files in contracts/', bad);
  console.log(`✓ ${files.length} contract files valid (${totalOps} documented operations)`);
}

function conformModule(mod) {
  const specFile = join(CONTRACTS_DIR, mod.spec);
  let specText;
  try { specText = readFileSync(specFile, 'utf8'); } catch { fail(`cannot read ${specFile}`); }
  const routesRoot = join(API_V1, mod.route);
  let files;
  try { files = walkRouteFiles(routesRoot); } catch { fail(`cannot read routes under ${routesRoot}`); }
  const impl = implOpsFrom(files.map((file) => ({ file, source: readFileSync(file, 'utf8') })));
  const spec = specOpsFrom(specText);
  const { undocumented, unimplemented } = diffOps(spec, impl);
  if (undocumented.length) fail(`${mod.name}: implemented routes missing from contracts/${mod.spec}`, undocumented);
  if (unimplemented.length) fail(`${mod.name}: spec paths with no route handler (stale contract)`, unimplemented);
  console.log(`✓ contract:check — ${mod.name} spec in sync (${impl.size} operations across ${spec.size} documented).`);
}

/** Route namespaces under app/api/v1 with no MODULES entry — gated for syntax only. */
function ungatedNamespaces() {
  const gated = new Set(MODULES.map((m) => m.route));
  let names = [];
  try {
    names = readdirSync(API_V1).filter((n) => statSync(join(API_V1, n)).isDirectory() && !gated.has(n));
  } catch { return []; }
  return names.sort();
}

export function main() {
  validateAllContracts();
  for (const mod of MODULES) conformModule(mod);
  const ungated = ungatedNamespaces();
  if (ungated.length) {
    console.log(`· ${ungated.length} route namespaces under app/api/v1 have no module contract (syntax-gated only): ${ungated.join(' ')}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main();
