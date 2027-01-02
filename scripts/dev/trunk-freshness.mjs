#!/usr/bin/env node
/**
 * trunk-freshness — refuse to serve screens that trunk does not contain.
 *
 * WHY THIS EXISTS
 * ----------------
 * On 2027-01-02 a developer opened http://localhost:8083 to look at the Film
 * Academy storefront that had just landed on main, and saw the old screens.
 * Nothing was broken and nothing was cached: `expo start` had been launched on
 * Dec 31 from /Users/…/spotlight/main/mobile-app/reactnative, a checkout that
 * was on feat/mobile-menu-visibility and 4094 commits behind main, so
 * app/film-academy/result.tsx did not exist in the tree the server reads. The
 * same was true of :3000 and :3001, and of :8090 in another worktree. A port
 * quietly pins itself to whichever branch its tree happens to hold, and trunk
 * moving on does not invalidate it, so "the app" silently becomes an old app.
 *
 * `make dev` does not protect against this either: MOBILE_DIR ?=
 * mobile-app/reactnative is relative to whatever checkout runs it, and the
 * dev-server scripts hardcode the canonical ports. The port is the promise a
 * developer relies on — the tree behind it is not.
 *
 * WHAT THIS CHECKS
 * -----------------
 * Not "are you on main". Feature work is supposed to serve its own branch.
 * The check is directional: does THIS tree contain trunk? A branch that is
 * ahead of trunk is fresh (it has everything trunk has, plus the work in
 * progress). A branch that is behind trunk is stale — it is serving screens
 * the product no longer has, which is the failure being prevented.
 *
 * Two modes:
 *   --check        the tree at --root (default: cwd) against the trunk ref.
 *                  Wired into the dev-server entry points as a pre-hook.
 *   --audit        for every canonical port, who owns it, which tree, and
 *                  whether that tree is stale. A server can go stale while it
 *                  runs (trunk moves under it), which a start-time hook cannot
 *                  catch — this is how you find out without guessing.
 *
 * Exit codes. npm aborts the wrapped script on ANY non-zero pre-hook, so the
 * rule is that only a KNOWN-stale tree may stop a start:
 *   0  fresh — or stale-but-allowed (ALLOW_STALE_TREE=1, TRUNK_FRESHNESS=warn/off)
 *      — or unknown, because an unprovable tree is not evidence of an old one
 *   1  stale and blocking — this tree is missing commits trunk has
 *   2  the guard itself failed to run (a bug, not a policy verdict)
 *
 * Policy: TRUNK_FRESHNESS=fail|warn|off selects the default behaviour (fail),
 * and ALLOW_STALE_TREE=1 downgrades one invocation to a warning — deliberately
 * reviewing an old branch on a canonical port is legitimate, it just has to be
 * on purpose rather than by accident.
 *
 * Usage:
 *   node scripts/dev/trunk-freshness.mjs [--check|--audit] [--root DIR]
 *                                        [--app-dir DIR] [--trunk REF] [--json]
 *   (--app-dir defaults to cwd — the npm lifecycle hook runs from the app dir, so
 *    that is the directory whose node_modules the bundler will walk.)
 */

import { existsSync, readlinkSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Ports a developer types from memory, so the screens behind them are read as
 * "the app". Anything else (the 313x/809x lane ports reviewers and agents use)
 * is explicitly a scratch surface and is never judged.
 */
export const CANONICAL_PORTS = {
  3000: 'frontend-web',
  3001: 'frontend-admin',
  8083: 'mobile-app/reactnative',
};

export const TRUNK_CANDIDATES = ['origin/main', 'main', 'origin/master', 'master'];

export function parseArgs(argv) {
  const opts = { mode: 'check', root: null, trunk: null, appDir: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--audit') opts.mode = 'audit';
    else if (a === '--check') opts.mode = 'check';
    else if (a === '--root') opts.root = argv[++i];
    else if (a === '--trunk') opts.trunk = argv[++i];
    else if (a === '--app-dir') opts.appDir = argv[++i];
    else if (a === '--json') opts.json = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return opts;
}

function run(cmd, args, cwd) {
  try {
    return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    return null;
  }
}

function gitOk(args, cwd) {
  return run('git', args, cwd) !== null;
}

/** Absolute-path fallbacks, because lsof/ps live in sbin dirs a minimal PATH omits. */
function systemBin(name) {
  for (const dir of ['/usr/sbin', '/usr/bin', '/bin', '/sbin']) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return name;
}

/**
 * The OTHER way a port lies — found the hard way while fixing the first one.
 * An app whose node_modules is a symlink into a different checkout resolves its
 * PROJECT ROOT through that link, so a bundler launched from a tree at trunk
 * still serves the linked tree: Expo started from .worktrees/leaderboard-started
 * on 2027-01-02 reported `originModulePath /Users/…/spotlight/main/.` — 4094
 * commits behind — even though its own checkout was current. Reported, never
 * blocking: a hoisted install that stays inside the repo is legal, and this is
 * advice about which screens will really appear, not a verdict on the tree.
 */
export function depsEscape(appDir, root) {
  if (!appDir) return null;
  const nm = path.join(appDir, 'node_modules');
  let link;
  try {
    link = readlinkSync(nm); // throws when absent, or when it is a real directory
  } catch {
    return null;
  }
  let real;
  try {
    real = realpathSync(nm);
  } catch {
    real = path.resolve(appDir, link); // dangling link — name where it aims anyway
  }
  if (!root) return real;
  return real === root || real.startsWith(root + path.sep) ? null : real;
}

export function escapeMessage(appDir, esc) {
  return 'trunk-freshness: WARNING — dependencies escape this checkout.\n' +
    `    ${appDir}/node_modules -> ${esc}\n` +
    `    The bundler resolves its project root through that link, so this port can serve\n` +
    `    screens from the checkout those dependencies live in, not the one you launched from.\n` +
    `    fix: cd ${appDir} && rm node_modules && npm ci   (real dependencies, inside this tree)`;
}

export function repoRoot(cwd) {
  const top = run('git', ['rev-parse', '--show-toplevel'], cwd);
  return top || null;
}

export function resolveTrunkRef(cwd, explicit) {
  if (explicit) return gitOk(['rev-parse', '--verify', `${explicit}^{commit}`], cwd) ? explicit : null;
  for (const ref of TRUNK_CANDIDATES) {
    if (gitOk(['rev-parse', '--verify', `${ref}^{commit}`], cwd)) return ref;
  }
  return null;
}

/** Everything the verdict needs, read from git. `null` head/trunk means "unknown". */
export function collectFacts({ root, trunkRef }) {
  if (!root) return { head: null, trunk: null, trunkRef: null, contains: false, behind: 0, ahead: 0 };
  const head = run('git', ['rev-parse', 'HEAD'], root);
  const trunk = trunkRef ? run('git', ['rev-parse', '--verify', `${trunkRef}^{commit}`], root) : null;
  if (!head || !trunk) return { head, trunk, trunkRef, contains: false, behind: 0, ahead: 0 };
  if (head === trunk) return { head, trunk, trunkRef, contains: true, behind: 0, ahead: 0 };
  return {
    head,
    trunk,
    trunkRef,
    // Author date of the trunk tip: if this reads as days old, the real fix is
    // `git fetch`, not a merge — the verdict is only as current as the local ref.
    trunkDate: run('git', ['log', '-1', '--format=%as', trunk], root) || 'unknown date',
    contains: gitOk(['merge-base', '--is-ancestor', trunk, head], root),
    behind: Number(run('git', ['rev-list', '--count', `HEAD..${trunk}`], root) ?? 0),
    ahead: Number(run('git', ['rev-list', '--count', `${trunk}..HEAD`], root) ?? 0),
  };
}

/**
 * Pure verdict — no git, no env — so the rule itself is testable.
 * `fresh` when the tree already carries trunk; `stale` when it does not.
 */
export function decide(facts, env = {}) {
  if (!facts.head || !facts.trunk) {
    // Undeterminable must not block a start: a dev with an unfetched remote, a
    // source-less checkout, or a machine without the trunk ref visible would be
    // locked out of their own work by the guard meant to help them.
    return { verdict: 'unknown', exitCode: 0, blocking: false, reason: 'trunk ref unresolved' };
  }
  if (facts.contains) {
    return { verdict: 'fresh', exitCode: 0, blocking: false, reason: null };
  }
  const policy = env.TRUNK_FRESHNESS || 'fail';
  const allowed = env.ALLOW_STALE_TREE === '1';
  // A bypass still reports `stale` — the tree IS stale. Only the exit code
  // changes, and `reason` records which dial was turned, so a green start never
  // reads as "fresh" to whoever reads the log next.
  if (allowed) return { verdict: 'stale', exitCode: 0, blocking: false, reason: 'ALLOW_STALE_TREE=1' };
  if (policy === 'off') return { verdict: 'stale', exitCode: 0, blocking: false, reason: 'TRUNK_FRESHNESS=off' };
  if (policy === 'warn') return { verdict: 'stale', exitCode: 0, blocking: false, reason: 'TRUNK_FRESHNESS=warn' };
  return { verdict: 'stale', exitCode: 1, blocking: true, reason: null };
}

export function checkMessage({ root, facts, trunkRef, result }) {
  const short = (sha) => (sha ? sha.slice(0, 9) : '?');
  if (result.verdict === 'unknown') {
    return 'trunk-freshness: could not determine the trunk ref from here (no git repo, or no ' +
      `${TRUNK_CANDIDATES.join('/')} exists) — not blocking, but this port is unverified. (root: ${root ?? 'unknown'})`;
  }
  if (result.verdict === 'fresh') {
    const where = facts.ahead > 0 ? `ahead of ${trunkRef} by ${facts.ahead}` : `at ${trunkRef}`;
    return `trunk-freshness: OK — this tree contains ${trunkRef} (${short(facts.head)}, ${where}).`;
  }
  const verb = result.blocking ? 'REFUSING' : `WARNING — allowed by ${result.reason}`;
  return `trunk-freshness: ${verb} — this tree is missing ` + facts.behind + ' commit(s) that ' +
    `${trunkRef} has (${short(facts.head)} vs ${short(facts.trunk)}, ${facts.trunkDate}):\n` +
    `    screens:  this port would serve versions older than trunk\n` +
    `    tree:     ${root}\n` +
    `    fix:      git -C ${root} merge ${trunkRef}   (or run the canonical ports from a worktree at trunk)\n` +
    `    bypass:   ALLOW_STALE_TREE=1 npm run <script>   (deliberate: you will be serving old screens)`;
}

function listenerPids(port) {
  const out = run(systemBin('lsof'), ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], process.cwd());
  if (!out) return [];
  // -Fp emits one `p<pid>` line per process (plus header lines we ignore).
  const pids = out.split('\n').filter((line) => /^p\d+$/.test(line)).map((line) => line.slice(1));
  return [...new Set(pids)];
}

function processCwd(pid) {
  const out = run(systemBin('lsof'), ['-a', '-d', 'cwd', '-p', pid, '-Fn'], process.cwd());
  if (!out) return null;
  for (const line of out.split('\n')) if (line.startsWith('n')) return line.slice(1);
  return null;
}

/** One row per canonical port: who owns it and whether that tree is stale. */
export function audit(cwd, { trunkRef: trunkOverride } = {}) {
  const root = repoRoot(cwd);
  const trunkRef = root ? resolveTrunkRef(root, trunkOverride) : null;
  const rows = [];
  for (const [port, expected] of Object.entries(CANONICAL_PORTS)) {
    const pids = listenerPids(Number(port));
    if (pids.length === 0) {
      rows.push({ port: Number(port), expected, state: 'free', pids: [] });
      continue;
    }
    const pid = pids[0];
    const dir = processCwd(pid);
    const srvRoot = dir ? repoRoot(dir) : null;
    const facts = collectFacts({ root: srvRoot, trunkRef });
    const result = decide(facts, process.env);
    // The port's own cwd is the honest app dir: expo/next were launched there, so
    // that is the tree whose node_modules the bundler walked out of.
    const deps = dir ? depsEscape(dir, srvRoot) : null;
    rows.push({
      port: Number(port),
      expected,
      state: result.verdict === 'fresh' ? 'fresh' : result.verdict === 'stale' ? 'stale' : 'unknown',
      pid,
      cwd: dir,
      root: srvRoot,
      deps,
      branch: srvRoot ? run('git', ['branch', '--show-current'], srvRoot) || '(detached)' : null,
      behind: facts.behind,
      head: facts.head ? facts.head.slice(0, 9) : null,
    });
  }
  return { trunkRef, rows };
}

export function auditMessage(auditResult) {
  const { trunkRef, rows } = auditResult;
  const lines = [`trunk-freshness audit (trunk: ${trunkRef ?? 'UNRESOLVED'})`];
  for (const r of rows) {
    const pad = String(r.port).padEnd(5);
    if (r.state === 'free') { lines.push(`  ${pad} ${r.expected.padEnd(24)} free — nothing serving it`); continue; }
    const tail = r.state === 'stale' ? `${r.behind} trunk commit(s) MISSING`
      : r.state === 'fresh' ? 'contains trunk' : 'undeterminable';
    lines.push(`  ${pad} ${r.expected.padEnd(24)} ${r.state.toUpperCase().padEnd(7)} pid ${r.pid} ${r.branch ?? '?'} @ ${r.head ?? '?'} — ${tail}`);
    if (r.state === 'stale') lines.push(`        tree: ${r.root ?? r.cwd ?? 'unreadable'}`);
    if (r.deps) lines.push(`        deps: ${r.cwd} -> ${r.deps} (the bundler serves THAT checkout's screens)`);
  }
  const stale = rows.filter((r) => r.state === 'stale');
  const escaped = rows.filter((r) => r.deps);
  if (stale.length) {
    lines.push(`  -> ${stale.length} canonical port(s) serve screens older than trunk: ${stale.map((r) => r.port).join(', ')}`);
  } else {
    lines.push('  -> no canonical port serves a tree behind trunk.');
  }
  if (escaped.length) {
    lines.push(`  -> ${escaped.length} port(s) resolve dependencies outside their own checkout: ${escaped.map((r) => r.port).join(', ')}`);
  }
  return lines.join('\n');
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.mode === 'audit') {
    const result = audit(process.cwd(), { trunkRef: opts.trunk });
    if (opts.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else process.stdout.write(auditMessage(result) + '\n');
    process.exit(result.rows.some((r) => r.state === 'stale') ? 1 : 0);
  }

  const root = opts.root ? path.resolve(opts.root) : repoRoot(process.cwd());
  const appDir = opts.appDir ? path.resolve(opts.appDir) : process.cwd();
  const trunkRef = root ? resolveTrunkRef(root, opts.trunk) : null;
  const facts = collectFacts({ root, trunkRef });
  const result = decide(facts, process.env);
  const esc = depsEscape(appDir, root);
  let message = checkMessage({ root, facts, trunkRef, result });
  if (esc) message += `\n${escapeMessage(appDir, esc)}`;
  if (opts.json) process.stdout.write(JSON.stringify({ ...result, root, appDir, trunkRef, depsEscape: esc, facts }, null, 2) + '\n');
  else process.stdout.write(message + '\n');
  process.exit(result.exitCode);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`trunk-freshness: probe failed — ${err.message}\n`);
    process.exit(2);
  });
}
