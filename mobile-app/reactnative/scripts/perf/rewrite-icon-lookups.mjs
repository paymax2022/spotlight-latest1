#!/usr/bin/env node
/*
 * Converts the remaining `(Icons as …)[name]` barrel lookups to iconByName().
 *
 * Step 1 removed `import * as Icons from 'lucide-react-native'` and rewrote every
 * statically-membered use (`Icons.ChevronRight`). What it could not see is the
 * cast-index idiom, where the cast breaks the adjacency a `Alias[` guard looks
 * for:
 *
 *   const Icon = (Icons as unknown as Record<string, LucideIcon>)[meta.icon] ?? Star;
 *
 * Those 147 sites in 142 files are genuine runtime lookups, so the honest
 * replacement is the bounded table in src/lib/icons/byName.ts, not a per-site
 * import. Semantics are preserved: `iconByName` returns undefined for a name the
 * table does not hold, which is exactly what the property lookup did, so the
 * call site's own `?? Fallback` still decides what renders.
 *
 * Bracket matching is done by scanning, not by regex, because keys nest:
 * `(Icons as any)[CATEGORY_ICON[item.category]]`.
 *
 *   node scripts/perf/rewrite-icon-lookups.mjs [--dry|--write]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WRITE = process.argv.includes('--write');
const HEAD = /(\(\s*)Icons\s+as\s+[^()]*?\)\s*\[/g;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx|ts|jsx|js)$/.test(e.name) && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

/** Index just past the `]` that closes the bracket opened at `open`, or -1. */
function matchBracket(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      i++;
      while (i < src.length && (src[i] !== q || src[i - 1] === '\\')) i++;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

const stats = { files: 0, sites: 0, importsRemoved: 0, skipped: [], noImport: [] };
for (const abs of [...walk(path.join(ROOT, 'app')), ...walk(path.join(ROOT, 'src'))]) {
  const rel = path.relative(ROOT, abs);
  if (rel.includes(`scripts/perf/`)) continue;
  let src = fs.readFileSync(abs, 'utf8');
  if (!/\bIcons\s+as\s+/.test(src)) continue;

  let guard = 0;
  while (guard++ < 50) {
    HEAD.lastIndex = 0;
    const m = HEAD.exec(src);
    if (!m) break;
    const open = m.index + m[0].length - 1;   // the `[`
    const end = matchBracket(src, open);
    if (end === -1) { stats.skipped.push(`${rel}: unbalanced bracket at ${m[0]}`); break; }
    const key = src.slice(open + 1, end - 1).trim();
    // The cast's own parentheses are part of the match (`(Icons as T)[k]`), so the
    // replacement is a plain call. Any grouping the author wrote *around* it —
    // `((Icons as T)[k] ?? Y)` — is outside the match and survives.
    src = src.slice(0, m.index) + `iconByName(${key})` + src.slice(end);
    stats.sites++;
  }

  // Run standalone on a fresh tree (the barrel codemod now skips these files
  // precisely because of this idiom), the namespace import is still here — drop it,
  // otherwise the lookup is fixed and the barrel stays bundled.
  const before = src;
  src = src.replace(/^[ \t]*import\s+\*\s+as\s+Icons\s+from\s*['"]lucide-react-native['"];?\n/gm, '');
  if (src !== before) stats.importsRemoved++;

  // Anything still naming `Icons` is a shape this tool does not understand; leave
  // the file untouched rather than ship an unbound identifier.
  const kept = /\bIcons\b/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''));
  if (kept) { stats.skipped.push(`${rel}: an Icons reference the tool does not recognise survived`); continue; }

  if (!src.includes("from '@/lib/icons/byName'")) {
    const rows = src.split('\n');
    const at = rows.findIndex((l) => /^import\s/.test(l));
    const line = "import { iconByName } from '@/lib/icons/byName';";
    if (at === -1) rows.unshift(line); else rows.splice(at, 0, line);
    src = rows.join('\n');
    stats.noImport.push(rel);
  }

  stats.files++;
  if (WRITE) fs.writeFileSync(abs, src);
}

console.log(`${WRITE ? 'WROTE' : 'DRY   '} files=${stats.files} sites=${stats.sites} `
  + `imports-added=${stats.noImport.length} barrel-imports-removed=${stats.importsRemoved} skipped=${stats.skipped.length}`);
for (const s of stats.skipped) console.log(`  skip ${s}`);
