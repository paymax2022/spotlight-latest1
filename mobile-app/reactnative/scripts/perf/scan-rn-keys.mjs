#!/usr/bin/env node
/**
 * Step 6 — a render-key census that only reports things the AST can decide.
 *
 * Why this exists as a script rather than a grep: the first pass at this audit found
 * "5 FlatLists missing keyExtractor" with a regex, and all five were
 * `useRef<FlatList<Message>>(null)` — a generic argument, not a list. That number would
 * have been acted on. Parsing is cheap here (babel ships with the Expo toolchain already
 * installed) and it removes the entire false-positive class.
 *
 * Three measurements, each with a different confidence level, and the shape of the return
 * value keeps them apart:
 *
 *   lists       — JSX elements actually named FlatList/SectionList, with `hasKeyExtractor`
 *                 true, false, or null. null means the element has a spread prop, so the
 *                 extractor may well exist at runtime and the tool is not allowed to claim
 *                 otherwise. A guard that lies about an undecidable case gets ignored.
 *   indexKeys   — `key={i}` where `i` is a map callback's index parameter. Legitimate for a
 *                 fixed-length static row (a skeleton, five rating stars); a risk for anything
 *                 a user can delete or reorder. The tool cannot tell those apart, so it counts.
 *   collisions  — `key={i}` where `i` belongs to an ENCLOSING map and the element sits inside
 *                 a nested one. Undecidable-ness does not apply: two siblings in the inner
 *                 list necessarily share that key. This is the actual bug.
 *
 *   node scripts/perf/scan-rn-keys.mjs [--json] [dir...]
 */
import fs from 'node:fs';
import path from 'node:path';
import parserPkg from '@babel/parser';
import traversePkg from '@babel/traverse';

const parser = parserPkg.default ?? parserPkg;
const traverse = traversePkg.default ?? traversePkg;

const LIST_TAGS = new Set(['FlatList', 'SectionList', 'VirtualizedList']);
const EXTENSIONS = ['.tsx', '.jsx', '.ts', '.js'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '.expo', '.next', 'build', 'coverage', '__snapshots__']);

/** The map callback a path sits inside, innermost first. */
function enclosingMap(pathNode) {
  let cur = pathNode.parentPath;
  while (cur) {
    const n = cur.node;
    if (n.type === 'CallExpression'
      && n.callee.type === 'MemberExpression'
      && n.callee.property.type === 'Identifier'
      && n.callee.property.name === 'map'
      && n.arguments.length >= 1
      && (n.arguments[0].type === 'ArrowFunctionExpression' || n.arguments[0].type === 'FunctionExpression')) {
      return { call: n, cb: n.arguments[0], path: cur };
    }
    cur = cur.parentPath;
  }
  return null;
}

function isMapCallback(fnPath) {
  const p = fnPath.parentPath;
  if (!p || p.node.type !== 'CallExpression') return false;
  const c = p.node.callee;
  return p.node.arguments[0] === fnPath.node
    && c.type === 'MemberExpression'
    && c.property.type === 'Identifier'
    && c.property.name === 'map';
}

/**
 * The census rows, declared once so every consumer (the CLI, the budget gate, the ratchet
 * spec) sees the same shape instead of re-inventing it. These are comment-level types only:
 * checkJs is off for scripts/perf, and the runtime behaviour is unchanged by them.
 *
 * @typedef {{ file: string, message: string }} ParseError
 * @typedef {{ file: string, line: number, tag: string, hasKeyExtractor: boolean|null }} ListRow
 * @typedef {{ file: string, line: number, keyName: string, nested: boolean }} IndexKeyRow
 * @typedef {{ file: string, line: number, keyName: string, innerIndex: string|null, depth: number }} CollisionRow
 * @typedef {{ files: number, parsed: number, errors: ParseError[], lists: ListRow[],
 *   indexKeys: IndexKeyRow[], collisions: CollisionRow[] }} Census
 */

function paramIndexOf(cb, name) {
  return cb.params.findIndex((p) => p.type === 'Identifier' && p.name === name);
}

/**
 * @returns {Census}
 */
export function scanKeys(source, filename = 'input.tsx') {
  /** @type {Census} */
  const out = { files: 1, parsed: 0, errors: [], lists: [], indexKeys: [], collisions: [] };
  let ast;
  try {
    ast = parser.parse(source, {
      sourceType: 'module',
      errorRecovery: false,
      plugins: ['jsx', 'typescript', ['decorators', { decoratorsBeforeExport: true }], 'classProperties', 'optionalChaining', 'nullishCoalescingOperator'],
    });
  } catch (e) {
    out.errors.push({ file: filename, message: e.message });
    return out;
  }
  out.parsed = 1;

  const walk = (state) => (p) => {
    const node = p.node;

    if (node.type === 'JSXOpeningElement') {
      const name = node.name.type === 'JSXIdentifier' ? node.name.name : null;
      if (name && LIST_TAGS.has(name)) {
        const has = node.attributes.some((a) => a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier' && a.name.name === 'keyExtractor');
        const spread = node.attributes.some((a) => a.type === 'JSXSpreadAttribute');
        state.lists.push({
          file: filename,
          line: node.loc ? node.loc.start.line : 0,
          tag: name,
          hasKeyExtractor: has ? true : spread ? null : false,
        });
      }
      return;
    }

    if (node.type !== 'JSXAttribute' || node.name.type !== 'JSXIdentifier' || node.name.name !== 'key') return;
    const expr = node.value && node.value.type === 'JSXExpressionContainer' ? node.value.expression : null;
    if (!expr || expr.type !== 'Identifier') return; // string, template, member expression: not this rule

    const binding = p.scope.getBinding(expr.name);
    if (!binding || binding.kind !== 'param') return;
    const owner = binding.path.parentPath; // the callback whose params bind it
    if (!owner || owner.node.type !== 'ArrowFunctionExpression' && owner.node.type !== 'FunctionExpression') return;
    if (!isMapCallback(owner)) return; // a component prop named `i` is not our business
    const position = paramIndexOf(owner.node, expr.name);
    // params[0] is the item, params[2] the array; only params[1] is the index.
    if (position !== 1) return;

    const inner = enclosingMap(p);
    state.indexKeys.push({ file: filename, line: node.loc ? node.loc.start.line : 0, keyName: expr.name, nested: !!inner });

    if (inner && inner.cb !== owner.node) {
      const innerIndex = inner.cb.params[1];
      state.collisions.push({
        file: filename,
        line: node.loc ? node.loc.start.line : 0,
        keyName: expr.name,
        innerIndex: innerIndex && innerIndex.type === 'Identifier' ? innerIndex.name : null,
        depth: depthBetween(owner, inner.path),
      });
    }
  };

  // The innermost enclosing map is found by climbing, so "collides" means: the key's binding
  // belongs to a map callback that is strictly outside the one this element lives in.
  function depthBetween(fromPath, toPath) {
    let d = 0;
    let cur = toPath;
    while (cur && cur !== fromPath) { cur = cur.parentPath; d += 1; }
    return d;
  }

  traverse(ast, { enter: walk(out) });
  return out;
}

/** @returns {Census} */
export function scanTree(dir) {
  /** @type {Census} */
  const agg = { files: 0, parsed: 0, errors: [], lists: [], indexKeys: [], collisions: [] };
  const add = (k) => {
    const r = scanKeys(fs.readFileSync(k, 'utf8'), path.relative(dir, k).split(path.sep).join('/'));
    agg.files += 1;
    agg.parsed += r.parsed;
    for (const key of ['errors', 'lists', 'indexKeys', 'collisions']) agg[key].push(...r[key]);
  };
  const walk = (abs) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.name.startsWith('.') || (e.isDirectory() && SKIP_DIRS.has(e.name))) continue;
      const p = path.join(abs, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (EXTENSIONS.includes(path.extname(p))) add(p);
    }
  };
  if (fs.statSync(dir).isFile()) add(dir);
  else walk(dir);
  return agg;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const dirs = args.filter((a) => !a.startsWith('--'));
  const roots = dirs.length ? dirs : ['app', 'src'];
  let total = { files: 0, parsed: 0, errors: [], lists: [], indexKeys: [], collisions: [] };
  for (const r of roots) {
    const abs = path.resolve(r);
    if (!fs.existsSync(abs)) { console.error(`no such directory: ${r}`); process.exit(2); }
    const part = scanTree(abs);
    for (const k of ['files', 'parsed']) total[k] += part[k];
    for (const k of ['errors', 'lists', 'indexKeys', 'collisions']) total[k].push(...part[k]);
  }
  if (json) { process.stdout.write(`${JSON.stringify(total, null, 2)}\n`); }
  const missing = total.lists.filter((l) => l.hasKeyExtractor === false);
  const undecidable = total.lists.filter((l) => l.hasKeyExtractor === null);
  const byFile = (rows) => rows.reduce((m, r) => { m[r.file] = (m[r.file] || 0) + 1; return m; }, {});
  console.error(`${total.files} files parsed (${total.parsed} ok, ${total.errors.length} failed)`);
  console.error(`lists: ${total.lists.length} · missing keyExtractor: ${missing.length} · undecidable (spread props): ${undecidable.length}`);
  console.error(`index keys: ${total.indexKeys.length} in ${Object.keys(byFile(total.indexKeys)).length} files`);
  console.error(`nested-index collisions: ${total.collisions.length}`);
  for (const c of total.collisions.slice(0, 20)) console.error(`  ${c.file}:${c.line} key={${c.keyName}} inside a nested .map that binds ${c.innerIndex || '(no index param)'}`);
  for (const e of total.errors.slice(0, 5)) console.error(`  parse error ${e.file}: ${e.message.split('\n')[0]}`);
}
