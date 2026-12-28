#!/usr/bin/env node
/*
 * Rewrites `lucide-react-native` barrel imports into per-icon deep imports.
 *
 * Why: Metro performs no tree-shaking. `import { ChevronRight } from
 * 'lucide-react-native'` pulls the package barrel, and the barrel re-exports
 * every icon module — measured on the 2026-12-16 production export as
 * 1,895,877 bytes of the web entry bundle, 2,061 icon modules bundled to render
 * 376 distinct glyphs (docs/performance/PERFORMANCE_AUDIT.md §4). The package
 * ships an exports map with a `./icons/*` subpath under the react-native,
 * import, browser and require conditions, so each icon is reachable alone and
 * only the glyphs a route uses enter that route's chunk.
 *
 * The identifier → module map and the type/runtime classification are READ
 * from the installed package, never hard-coded: aliases (`Home` →
 * icons/home.mjs → house.mjs) and renamed icons stay correct across upgrades.
 *
 * Safety: a file is SKIPPED untouched rather than half-rewritten whenever the
 * tool is not certain — dynamic namespace lookups, unknown specifiers, or a
 * name that the file already binds. Skips are printed with the reason.
 *
 *   node scripts/perf/rewrite-lucide-imports.mjs [--dry|--write]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PKG = path.join(ROOT, 'node_modules', 'lucide-react-native');
const BARREL = path.join(PKG, 'dist', 'esm', 'lucide-react-native.mjs');
const TYPES = path.join(PKG, 'dist', 'types', 'lucide-react-native.d.ts');
const WRITE = process.argv.includes('--write');

/* ------------------------------------------------- authoritative name sets */

if (!fs.existsSync(BARREL)) {
  console.error(`FATAL: no lucide-react-native barrel at ${BARREL} — install dependencies first`);
  process.exit(2);
}
const barrelSrc = fs.readFileSync(BARREL, 'utf8');

/** PascalCase icon export -> bare deep specifier. */
const iconToSpecifier = new Map();
/** Names the barrel exports at runtime that are NOT icons (`Icon`, `LucideProvider`). */
const runtimeHelpers = new Set();
for (const line of barrelSrc.split('\n')) {
  const m = /^export\s*\{([^}]*)\}\s*from\s*'([^']+)'\s*;?$/.exec(line.trim());
  if (!m) continue;
  const [, clause, from] = m;
  const isIcon = /^\.\/icons\/[a-z0-9-]+\.mjs$/.test(from);
  for (const spec of clause.split(',')) {
    const as = /^\s*[\w$]+\s+as\s+([A-Za-z0-9_$]+)\s*$/.exec(spec);
    const plain = /^\s*([A-Za-z0-9_$]+)\s*$/.exec(spec);
    const name = as ? as[1] : plain ? plain[1] : null;
    if (!name) continue;
    if (isIcon) iconToSpecifier.set(name, `lucide-react-native/icons/${from.replace('./icons/', '').replace(/\.mjs$/, '')}`);
    else runtimeHelpers.add(name);
  }
}
/** Names exported only as types: `import type` keeps them, cost is zero bytes. */
const typeNames = new Set();
if (fs.existsSync(TYPES)) {
  for (const m of fs.readFileSync(TYPES, 'utf8').matchAll(/^(?:export\s+)?(?:declare\s+)?(?:type|interface)\s+([A-Za-z0-9_$]+)/gm)) {
    typeNames.add(m[1]);
  }
}
console.log(`package map: ${iconToSpecifier.size} icon names -> ${new Set(iconToSpecifier.values()).size} modules, `
  + `${runtimeHelpers.size} runtime helpers, ${typeNames.size} type-only names`);

/* ------------------------------------------------------------ discovery */

const SKIP_DIRS = new Set(['node_modules', 'dist', 'web-build', '.expo', 'build']);
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory() && (SKIP_DIRS.has(e.name) || e.name.startsWith('.'))) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx|ts|jsx|js)$/.test(e.name) && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
}
const files = ['app', 'src'].flatMap((d) => walk(path.join(ROOT, d))).filter((p) => !path.relative(ROOT, p).startsWith('scripts/perf'));

/* ------------------------------------------------------- binding analysis */

const ts = (await import('typescript')).default;

/** Every identifier the given source binds at any scope. */
function boundIdentifiers(code, fileName) {
  const sf = ts.createSourceFile(path.basename(fileName), code, ts.ScriptTarget.Latest, true,
    fileName.endsWith('.tsx') || fileName.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out = new Set();
  const addNames = (name) => {
    if (!name) return;
    if (ts.isIdentifier(name)) out.add(name.text);
    else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
      for (const e of name.elements) addNames(e.name);
    } else if (ts.isComputedPropertyName(name)) { /* not a binding */ }
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && node.importClause) {
      if (node.importClause.name) out.add(node.importClause.name.text);
      const b = node.importClause.namedBindings;
      if (b) addNames(b);
      if (b && ts.isNamedImports(b)) for (const e of b.elements) out.add(e.name.text);
    } else if (ts.isVariableDeclaration(node)) addNames(node.name);
    else if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)
      || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) {
      if (node.name) out.add(node.name.text);
    } else if (ts.isParameter(node)) addNames(node.name);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/* -------------------------------------------------------------- rewrite */

const BARREL_CLAUSE = /import\s+([^;'"]*?)\s+from\s*['"]lucide-react-native['"]\s*;?\n?/g;
const stats = {
  scanned: files.length, changed: [], skipped: [], helpersKept: 0, typesKept: 0,
  named: 0, namespace: 0, icons: 0, alreadyClean: 0,
};

for (const abs of files) {
  const rel = path.relative(ROOT, abs);
  const src = fs.readFileSync(abs, 'utf8');
  if (!src.includes('lucide-react-native')) continue;

  const deep = new Map();      // local identifier -> specifier
  const keptTypes = new Set();
  const keptHelpers = new Set();
  const namespaces = [];       // { alias, members: [name] }
  const handled = [];          // exact statement text to delete
  let skip = null;

  for (const m of src.matchAll(BARREL_CLAUSE)) {
    const [statement, rawClause] = m;
    const outerType = /^\s*type\b/.test(rawClause);
    const clause = rawClause.replace(/^\s*type\s+/, '');
    const brace = /^\s*\{([\s\S]*)\}\s*$/.exec(clause);
    if (!brace) {
      if (/^\s*\*\s+as\s+/.test(clause)) {
        namespaces.push({ alias: clause.replace(/^\s*\*\s+as\s+/, '').trim(), statement });
        continue;
      }
      skip = skip || `unhandled clause: ${clause.slice(0, 40)}`;
      continue;
    }
    // `import type { LucideIcon }` emits nothing at runtime — leave it verbatim.
    if (outerType) { stats.typesKept++; continue; }
    const values = [];
    for (let raw of brace[1].split(',')) {
      raw = raw.trim();
      if (!raw) continue;
      const inlineType = /^type\s+/.test(raw);
      raw = raw.replace(/^type\s+/, '');
      const m2 = /^([A-Za-z0-9_$]+)(?:\s+as\s+([A-Za-z0-9_$]+))?$/.exec(raw);
      if (!m2) { skip = skip || `unparsed specifier: ${raw}`; break; }
      const [, imported, local = imported] = m2;
      const as = imported === local ? imported : `${imported} as ${local}`;
      if (inlineType || typeNames.has(imported)) { keptTypes.add(as); stats.typesKept++; continue; }
      if (iconToSpecifier.has(imported) && !values.some((v) => v.local === local)) { values.push({ imported, local }); continue; }
      if (!iconToSpecifier.has(imported) && runtimeHelpers.has(imported)) { keptHelpers.add(as); stats.helpersKept++; continue; }
      skip = skip || `unknown specifier: ${imported}`;
    }
    if (skip) break;
    for (const v of values) {
      const spec = iconToSpecifier.get(v.imported);
      if (deep.has(v.local) && deep.get(v.local) !== spec) { skip = `identifier collision: ${v.local}`; break; }
      deep.set(v.local, spec);
      stats.icons++;
    }
    if (values.length) { handled.push(statement); stats.named++; }
  }
  if (skip) { stats.skipped.push([rel, skip]); continue; }

  /* namespace imports: only statically-membered ones qualify */
  for (const ns of namespaces) {
    const rest = src.replace(ns.statement, '');
    // A cast defeats the `Alias[` adjacency test — `(Icons as unknown as
    // Record<string, LucideIcon>)[name]` is a dynamic lookup too, and deleting the
    // import there leaves an unbound identifier (147 sites on 2026-12-16).
    const dynamic = new RegExp(`typeof\\s+${ns.alias}\\b|\\b${ns.alias}\\s*\\[|\\(\\s*${ns.alias}\\s+as\\b|\\b${ns.alias}\\s+as\\s`);
    if (dynamic.test(rest)) {
      skip = `dynamic namespace use (${ns.alias}[...] / typeof / ${ns.alias} as …)`; break;
    }
    const members = [...new Set([...rest.matchAll(new RegExp(`\\b${ns.alias}\\.([A-Z][A-Za-z0-9_]*)`, 'g'))].map((x) => x[1]))];
    if (!members.length) { skip = `namespace ${ns.alias} unused`; break; }
    const bad = members.filter((x) => !iconToSpecifier.has(x) && !typeNames.has(x) && !runtimeHelpers.has(x));
    if (bad.length) { skip = `namespace ${ns.alias} unknown members: ${bad.join(',')}`; break; }
    for (const x of members) {
      if (iconToSpecifier.has(x)) { deep.set(x, iconToSpecifier.get(x)); stats.icons++; }
      else if (typeNames.has(x)) keptTypes.add(x);
      else keptHelpers.add(x);
    }
    ns.members = members;
    handled.push(ns.statement);
    stats.namespace++;
  }
  if (skip) { stats.skipped.push([rel, skip]); continue; }
  if (!deep.size && !keptHelpers.size && !keptTypes.size) { stats.alreadyClean++; continue; }

  /* Binding collisions. The names we import must not already be bound by this
   * file (a local `const Mail = …` or another package's `Mail`). Decided by the
   * TypeScript parser rather than a regex, because multi-line imports,
   * destructuring and `as` aliases each defeat a textual pattern — and a
   * duplicate binding is a build break in 1,600 files, not one. */
  const base = handled.reduce((acc, s) => acc.replace(s, () => ''), src);
  const bound = boundIdentifiers(base, abs);
  const clash = [...deep.keys()].filter((n) => bound.has(n));
  if (clash.length) { stats.skipped.push([rel, `binding collision: ${clash.join(',')}`]); continue; }

  /* emit */
  let body = src;
  for (const ns of namespaces) {
    for (const name of ns.members) body = body.replace(new RegExp(`\\b${ns.alias}\\.(${name})\\b`, 'g'), name);
  }
  for (const statement of handled) body = body.replace(statement, () => '');

  const lines = [];
  if (keptHelpers.size) lines.push(`import { ${[...keptHelpers].sort().join(', ')} } from 'lucide-react-native';`);
  if (keptTypes.size) lines.push(`import type { ${[...keptTypes].sort().join(', ')} } from 'lucide-react-native';`);
  for (const [local, spec] of [...deep.entries()].sort((a, b) => a[0].localeCompare(b[0]))) lines.push(`import ${local} from '${spec}';`);
  const block = lines.join('\n');

  const rows = body.split('\n');
  const at = rows.findIndex((l) => /^import\s/.test(l));
  if (at === -1) rows.unshift(block); else rows.splice(at, 0, block);
  const finalSource = rows.join('\n').replace(/\n{3,}/g, '\n\n');
  if (finalSource === src) { stats.alreadyClean++; continue; }
  stats.changed.push(rel);
  if (WRITE) fs.writeFileSync(abs, finalSource);
}

/* --------------------------------------------------------------- report */

console.log(`${WRITE ? 'WROTE' : 'DRY   '} changed=${stats.changed.length} icons-emitted=${stats.icons} `
  + `named=${stats.named} namespace=${stats.namespace} helpers-kept=${stats.helpersKept} types-kept=${stats.typesKept} `
  + `skipped=${stats.skipped.length} already-clean=${stats.alreadyClean} of ${stats.scanned} scanned`);
for (const [f, why] of stats.skipped) console.log(`  skip ${f} — ${why}`);
