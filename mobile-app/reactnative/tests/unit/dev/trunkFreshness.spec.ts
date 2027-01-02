// Pins the guard for the 2027-01-02 incident: http://localhost:8083 was serving
// "the app" from a checkout on feat/mobile-menu-visibility, 4094 commits behind
// main, so the Film Academy storefront that had just landed on trunk was
// invisible and nobody suspected the port. A dev server pins itself to whatever
// tree it was started in; trunk moving on never invalidates it. This checks the
// one directional question that matters — does THIS tree contain trunk? — because
// a feature branch that is AHEAD of trunk is legitimately serving its own work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const CLI = path.join(REPO, 'scripts', 'dev', 'trunk-freshness.mjs');
const MOBILE_PKG = path.join(REPO, 'mobile-app', 'reactnative', 'package.json');
const WEB_PKG = path.join(REPO, 'frontend-web', 'package.json');
const ADMIN_PKG = path.join(REPO, 'frontend-admin', 'package.json');
const SUPERVISOR = path.join(REPO, 'scripts', 'dev', 'web-supervisor.sh');

function git(args: string[], cwd: string) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr ?? r.stdout}`);
  return (r.stdout ?? '').trim();
}

function commit(cwd: string, file: string, message: string) {
  fs.writeFileSync(path.join(cwd, file), `${message}\n`);
  git(['add', file], cwd);
  git(['commit', '-q', '-m', message], cwd);
}

/**
 * Fake checkout with a real `main` and a feature branch, arranged so the checked
 * out HEAD is at / ahead of / behind trunk, or a repo with no trunk ref at all.
 * No remote: TRUNK_CANDIDATES falls through origin/main to `main`.
 */
function mkRepo(state: 'at-trunk' | 'ahead' | 'behind' | 'no-trunk' | 'not-a-repo') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trunk-fresh-'));
  if (state === 'not-a-repo') return dir;
  git(['init', '-q'], dir);
  git(['config', 'user.email', 'guard@example.com'], dir);
  git(['config', 'user.name', 'Guard Test'], dir);
  if (state === 'no-trunk') {
    git(['checkout', '-q', '-b', 'scratch'], dir);
    commit(dir, 'only.txt', 'only commit on a branch with no trunk');
    return dir;
  }
  git(['checkout', '-q', '-b', 'main'], dir);
  commit(dir, 'base.txt', 'trunk baseline');
  git(['checkout', '-q', '-b', 'feature'], dir);
  if (state === 'behind') {
    git(['checkout', '-q', 'main'], dir);
    commit(dir, 'landed.txt', 'the storefront landed here');
    git(['checkout', '-q', 'feature'], dir);
  } else if (state === 'ahead') {
    commit(dir, 'work.txt', 'work in progress on top of trunk');
  }
  return dir;
}

function check(dir: string, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [CLI, '--check', '--root', dir], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

test('a tree sitting on trunk is fresh', () => {
  const dir = mkRepo('at-trunk');
  try {
    const { status, out } = check(dir);
    assert.equal(status, 0, `expected a clean start, got ${status}: ${out}`);
    assert.match(out, /OK/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch AHEAD of trunk is fresh — feature work must keep serving its own screens', () => {
  const dir = mkRepo('ahead');
  try {
    const { status, out } = check(dir);
    assert.equal(status, 0, `the guard must not police feature branches: ${out}`);
    assert.match(out, /ahead of main by 1/, `it should say how it relates to trunk: ${out}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a tree missing trunk commits is refused, and the refusal is actionable', () => {
  const dir = mkRepo('behind');
  try {
    const { status, out } = check(dir);
    assert.equal(status, 1, `a stale tree must block the start, got ${status}: ${out}`);
    assert.match(out, /REFUSING/, `it must name the verdict: ${out}`);
    assert.match(out, /missing 1 commit/, `it must count what is absent: ${out}`);
    assert.match(out, /older than trunk/, 'and say what that means for the screens');
    assert.match(out, new RegExp(`tree:\\s+${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 'it must name the checkout at fault');
    // The 2027-01-02 failure was invisible; the message has to carry the fix.
    assert.match(out, /git -C .+ merge main/, `it must give the merge command: ${out}`);
    assert.match(out, /ALLOW_STALE_TREE=1/, 'and the deliberate bypass');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the bypass lets the start through and still reports the tree as stale', () => {
  const dir = mkRepo('behind');
  try {
    const { status, out } = check(dir, { ALLOW_STALE_TREE: '1' });
    assert.equal(status, 0, `ALLOW_STALE_TREE=1 exists for deliberate old-branch review: ${out}`);
    assert.match(out, /stale|behind|missing/i, 'it must not pretend the tree is fresh');
    assert.match(out, /ALLOW_STALE_TREE/, 'and must credit the dial that allowed it');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TRUNK_FRESHNESS=warn and =off downgrade the block, not the truth', () => {
  const dir = mkRepo('behind');
  try {
    for (const TRUNK_FRESHNESS of ['warn', 'off']) {
      const { status, out } = check(dir, { TRUNK_FRESHNESS });
      assert.equal(status, 0, `${TRUNK_FRESHNESS} must not stop a dev: ${out}`);
      assert.match(out, /missing 1 commit/, `${TRUNK_FRESHNESS} still reports the staleness: ${out}`);
      assert.match(out, new RegExp(TRUNK_FRESHNESS), `and names which dial was set: ${out}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an unprovable tree never blocks a start — an unfetched or detached checkout is not an old one', () => {
  const noTrunk = mkRepo('no-trunk');
  const loose = mkRepo('not-a-repo');
  try {
    for (const dir of [noTrunk, loose]) {
      const { status, out } = check(dir);
      assert.equal(status, 0, `the guard must not lock anyone out of their own work: ${out}`);
      assert.match(out, /could not determine|unverified/i, `silence would be a lie: ${out}`);
    }
  } finally {
    fs.rmSync(noTrunk, { recursive: true, force: true });
    fs.rmSync(loose, { recursive: true, force: true });
  }
});

test('audit answers for every canonical port, and its exit code matches its own verdict', () => {
  const r = spawnSync(process.execPath, [CLI, '--audit', '--json'], { encoding: 'utf8', cwd: REPO });
  const report = JSON.parse(r.stdout ?? '');
  // 3000/3001/8083 are the ports a developer types from memory, so those are the
  // promises that get checked. Lane ports (313x/809x) are scratch by definition.
  assert.deepEqual(report.rows.map((row: { port: number }) => row.port), [3000, 3001, 8083]);
  let stale = 0;
  for (const row of report.rows) {
    assert.ok(['free', 'fresh', 'stale', 'unknown'].includes(row.state), `unexpected state ${row.state}`);
    if (row.state === 'stale') {
      stale += 1;
      assert.ok(row.behind > 0, 'a stale verdict must carry a count');
      assert.ok(row.root, 'and must name the tree at fault');
    }
  }
  // The count is live machine state, so assert the RULE rather than a fixed code:
  // audit fails exactly when it found a port serving old screens, never otherwise.
  assert.equal(r.status, stale > 0 ? 1 : 0, `exit ${r.status} with ${stale} stale port(s): ${r.stderr ?? ''}`);
});

test('a node_modules symlink out of the checkout is named, and is not the verdict', () => {
  // The second way :8083 lied: a worktree at trunk whose deps were symlinked to a
  // stale checkout. Metro resolves its project root through that link, so a fresh
  // tree still served old screens. Warning, never blocking — a hoisted install
  // inside the repo is legal, and the developer owns that choice.
  const dir = mkRepo('at-trunk');
  const foreign = fs.mkdtempSync(path.join(os.tmpdir(), 'trunk-fresh-foreign-'));
  const app = path.join(dir, 'app');
  fs.mkdirSync(path.join(app, 'src'), { recursive: true });
  fs.mkdirSync(path.join(foreign, 'node_modules'), { recursive: true });
  fs.symlinkSync(path.join(foreign, 'node_modules'), path.join(app, 'node_modules'), 'dir');
  try {
    const r = spawnSync(process.execPath, [CLI, '--check', '--root', dir, '--app-dir', app], { encoding: 'utf8' });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    assert.equal(r.status, 0, `an escaped dependency tree is advice, not a refusal: ${out}`);
    assert.match(out, /dependencies escape/i, `it must say the link leaves the checkout: ${out}`);
    assert.match(out, /node_modules/, 'and must name the link it found');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(foreign, { recursive: true, force: true });
  }
});

test('a real node_modules directory raises no escape warning', () => {
  const dir = mkRepo('at-trunk');
  const app = path.join(dir, 'app');
  fs.mkdirSync(path.join(app, 'node_modules'), { recursive: true });
  try {
    const r = spawnSync(process.execPath, [CLI, '--check', '--root', dir, '--app-dir', app], { encoding: 'utf8' });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    assert.equal(r.status, 0, out);
    assert.doesNotMatch(out, /dependencies escape/i, `a plain directory is the normal case: ${out}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('this checkout does not depend on another tree for its screens', () => {
  // Regression net for the trap itself: if someone re-links a canonical app's
  // dependencies into a different checkout, every port behind it can silently
  // serve that other tree, and no amount of freshness checking will explain it.
  for (const app of ['mobile-app/reactnative', 'frontend-web', 'frontend-admin']) {
    const nm = path.join(REPO, app, 'node_modules');
    let link = null;
    try {
      link = fs.readlinkSync(nm);
    } catch {
      continue; // absent (fresh clone) or a real directory — both fine
    }
    const real = fs.existsSync(nm) ? fs.realpathSync(nm) : path.resolve(path.dirname(nm), link);
    assert.ok(real === REPO || real.startsWith(REPO + path.sep), `${app}/node_modules escapes to ${real}`);
  }
});

test('every canonical-port entry point asks the guard before it serves', () => {
  assert.ok(fs.existsSync(CLI), 'scripts/dev/trunk-freshness.mjs must be the single source of this answer');
  const mobile = JSON.parse(fs.readFileSync(MOBILE_PKG, 'utf8')).scripts as Record<string, string>;
  const web = JSON.parse(fs.readFileSync(WEB_PKG, 'utf8')).scripts as Record<string, string>;
  const admin = JSON.parse(fs.readFileSync(ADMIN_PKG, 'utf8')).scripts as Record<string, string>;
  const supervisor = fs.readFileSync(SUPERVISOR, 'utf8');
  // :8083 (expo), :3000 (next via npm and via the supervisor), :3001 (next admin).
  for (const script of ['prestart', 'preweb']) {
    assert.match(mobile[script] ?? '', /trunk-freshness\.mjs/, `mobile ${script} must run the guard`);
    // The pre-existing :3000 reachability preflight must survive the addition.
    assert.match(mobile[script] ?? '', /check-web-api\.mjs/, `mobile ${script} must keep its API preflight`);
  }
  assert.match(web.predev ?? '', /trunk-freshness\.mjs/, 'frontend-web predev must run the guard');
  assert.match(admin.predev ?? '', /trunk-freshness\.mjs/, 'frontend-admin predev must run the guard');
  assert.match(supervisor, /trunk-freshness\.mjs/, 'the supervisor must ask the shared guard, not skip it');
  // `make dev` runs the supervisor from wherever the shell happened to be, so the
  // default app dir (cwd) would describe the wrong directory's dependencies.
  assert.match(supervisor, /--check[^\n]*--app-dir/, 'the supervisor must name the app dir it is about to serve');
  assert.doesNotMatch(supervisor, /TRUNK_FRESHNESS=(off|warn)/, 'the supervisor must not mute the guard for its child');
});

test('no script that opens a canonical port can skip the guard', () => {
  // The case-by-case asserts above only cover the entry points that existed when
  // this was written. `npm run dev` has a predev hook, but `npm run dev:clean`
  // does NOT run predev — it needed its own copy of the guard. So enumerate the
  // commands that actually bind a port and require each one to carry the check,
  // inline or through its own pre-hook: a future "dev:fast": "next dev" fails
  // here rather than quietly serving whatever tree it happens to sit in.
  const SERVES = /(next dev|next start|expo start)/;
  const apps: Array<[string, Record<string, string>]> = [
    ['frontend-web', webScripts()],
    ['frontend-admin', adminScripts()],
    ['mobile-app/reactnative', mobileScripts()],
  ];
  let seen = 0;
  for (const [app, scripts] of apps) {
    for (const [name, cmd] of Object.entries(scripts)) {
      if (name.startsWith('pre') || !SERVES.test(cmd)) continue;
      seen += 1;
      const covered = cmd.includes('trunk-freshness') || (scripts[`pre${name}`] ?? '').includes('trunk-freshness');
      assert.ok(covered, `${app}: "npm run ${name}" serves a canonical port without asking the guard`);
    }
  }
  // Guards the loop itself: if the command shapes change so nothing matches, an
  // empty pass would look like full coverage.
  assert.ok(seen >= 9, `expected the 9 known port-opening scripts, matched ${seen}`);
});

function webScripts() {
  return JSON.parse(fs.readFileSync(WEB_PKG, 'utf8')).scripts as Record<string, string>;
}

function adminScripts() {
  return JSON.parse(fs.readFileSync(ADMIN_PKG, 'utf8')).scripts as Record<string, string>;
}

function mobileScripts() {
  return JSON.parse(fs.readFileSync(MOBILE_PKG, 'utf8')).scripts as Record<string, string>;
}

test('the supervisor checks freshness once, before the restart loop', () => {
  const src = fs.readFileSync(SUPERVISOR, 'utf8');
  const loop = src.indexOf('while :; do');
  const guard = src.indexOf('trunk-freshness.mjs');
  assert.ok(loop > 0 && guard > 0, 'both the loop and the guard must exist');
  // Inside the loop a blocking pre-hook reads as a crash and the give-up text
  // would blame a broken checkout — the exact misdiagnosis this file already
  // carries a comment about. Check up front; a trunk that moves mid-run is the
  // audit's job.
  assert.ok(guard < loop, `guard must run before the loop, not inside it: supervisor line order is wrong`);
});
