// Step 5 is only real if the compression is *served*. docs/performance/Dockerfile
// serves the export with `serve -s public`, which has no brotli support and cannot
// be probed here (no Docker daemon in this session), so the repo gets its own
// zero-dependency server for the export and the proof is a real HTTP round-trip
// against it rather than a claim about bytes on disk.
//
// The three ways this usually goes wrong are pinned here:
//   - `Vary: Accept-Encoding` missing. A shared cache then hands a brotli body to a
//     client that never asked for one, and the bug only appears for a fraction of users.
//   - Serving `main.js.br` with the Content-Type of `.br` (or none). The browser
//     decodes it but refuses to execute it, which looks like a broken bundle.
//   - A stale sibling. If `main.js` is rebuilt after `main.js.br` was written, serving
//     the sibling ships old code behind a new URL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { negotiate, resolveServing, createExportServer } from '../../../scripts/perf/serve-export.mjs';
import { precompress } from '../../../scripts/perf/precompress.mjs';

function fixture(files: Record<string, string | Buffer>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-serve-'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  }
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const js = (n: number) => 'const x = "' + 'b'.repeat(n) + '";\n';

/* ------------------------------------------------------------ negotiation */

test('brotli wins over gzip whichever order the client lists them in', () => {
  assert.equal(negotiate('br, gzip'), 'br');
  assert.equal(negotiate('gzip, br'), 'br');
  assert.equal(negotiate('gzip;q=1.0, br;q=0.9'), 'br', 'the client cannot make gzip outrank brotli here');
});

test('gzip is used when brotli is absent, identity when neither is offered', () => {
  assert.equal(negotiate('gzip'), 'gzip');
  assert.equal(negotiate('deflate, gzip'), 'gzip');
  assert.equal(negotiate('identity'), null);
  assert.equal(negotiate(''), null);
  assert.equal(negotiate(undefined), null);
});

test('q=0 means the client refuses that encoding', () => {
  assert.equal(negotiate('br;q=0, gzip'), 'gzip', 'a refused brotli must not be served');
  assert.equal(negotiate('br;q=0.0'), null);
  assert.equal(negotiate('gzip;q=0'), null);
});

/* ---------------------------------------------------------- file resolution */

test('a precompressed sibling is chosen for a client that accepts it', () => {
  const dir = fixture({ '_expo/static/js/web/main-abc.js': js(5000) });
  precompress(dir);
  const r = resolveServing(dir, '/_expo/static/js/web/main-abc.js', 'br, gzip');
  assert.equal(r.status, 200);
  assert.equal(r.encoding, 'br');
  assert.equal(r.file?.endsWith('main-abc.js.br'), true, 'serves the sibling file itself');
  assert.equal(r.contentType, 'text/javascript; charset=utf-8', 'the type describes the decoded body');
});

test('gzip clients get the gzip sibling and unencoded clients get the source', () => {
  const dir = fixture({ 'entry.js': js(5000) });
  precompress(dir);
  const gz = resolveServing(dir, '/entry.js', 'gzip');
  assert.equal(gz.status, 200);
  assert.equal(gz.encoding, 'gzip');
  assert.equal(gz.file?.endsWith('.gz'), true, 'the gzip sibling is what transfers');
  const identity = resolveServing(dir, '/entry.js', null);
  assert.equal(identity.status, 200);
  assert.equal(identity.encoding, null);
  assert.equal(identity.file?.endsWith('entry.js'), true, 'no Accept-Encoding means the source itself');
});

test('a sibling newer than its source is not served — stale compression ships old code', () => {
  const dir = fixture({ 'app.js': js(5000) });
  precompress(dir);
  // pretend the app was rebuilt after the precompression pass
  const future = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(dir, 'app.js'), future, future);
  const r = resolveServing(dir, '/app.js', 'br');
  assert.equal(r.encoding, null, 'falls back to the raw source');
  assert.equal(r.file?.endsWith('app.js'), true, 'transfers the source, not the stale sibling');
});

test('unknown encodings never select a sibling, and a missing file is 404', () => {
  const dir = fixture({ 'a.js': js(5000) });
  precompress(dir);
  assert.equal(resolveServing(dir, '/nope.js', 'br').status, 404);
  assert.equal(resolveServing(dir, '/a.js.zip', 'br').status, 404);
});

test('a path cannot escape the export root', () => {
  const secret = 'hunter2';
  const dir = fixture({ 'index.html': '<html>ok</html>' });
  const parent = path.dirname(dir);
  fs.writeFileSync(path.join(parent, 'outside-secret.txt'), secret);
  for (const attack of ['/../outside-secret.txt', '/..%2Foutside-secret.txt', '/.././outside-secret.txt']) {
    const r = resolveServing(dir, attack, 'br');
    assert.notEqual(r.status, 200, `${attack} must not resolve`);
    if (r.file) assert.ok(path.resolve(r.file).startsWith(path.resolve(dir) + path.sep), `${attack} escaped the root`);
  }
  fs.rmSync(path.join(parent, 'outside-secret.txt'), { force: true });
});

test('a symlink inside the export cannot read a file outside it', () => {
  // This is the case the lexical `/../` guard cannot catch: path.normalize already
  // collapses `/../x` back under the root on POSIX, so removing that guard changes no
  // observable behaviour (a mutation run proved it). A symlink is the escape vector a
  // static file server actually has — an export dir assembled by a build step can
  // contain one, and realpath is the only check that sees through it.
  const dir = fixture({ 'index.html': '<html>shell</html>' });
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-outside-'));
  test.after(() => fs.rmSync(outDir, { recursive: true, force: true }));
  const outside = path.join(outDir, 'secret.txt');
  fs.writeFileSync(outside, 'do-not-serve');
  fs.symlinkSync(outside, path.join(dir, 'leak.js'));

  const r = resolveServing(dir, '/leak.js', null);
  assert.notEqual(r.status, 200, 'a symlink out of the root must not be served');
  assert.ok(!r.file || !fs.realpathSync(r.file).startsWith(fs.realpathSync(path.dirname(outside))),
    'the resolved target must stay outside the served tree');
});

test('an extensionless route falls back to index.html, the way serve -s behaves', () => {
  const dir = fixture({ 'index.html': '<html><body>shell</body></html>' });
  const r = resolveServing(dir, '/wallet', null);
  assert.equal(r.status, 200);
  assert.equal(r.file?.endsWith('index.html'), true, 'the SPA shell is what transfers');
  assert.equal(r.contentType, 'text/html; charset=utf-8');
});

test('a symlinked .br sibling cannot carry bytes out of the export either', () => {
  // The source passes the check but the transferred file is the sibling, so sealing only
  // the source still leaks: `createReadStream(r.file)` follows the link just the same.
  const dir = fixture({ 'main.js': js(5000) });
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-outside-'));
  test.after(() => fs.rmSync(outDir, { recursive: true, force: true }));
  const outside = path.join(outDir, 'payload.js');
  fs.writeFileSync(outside, 'alert("not part of the export")');
  fs.symlinkSync(outside, path.join(dir, 'main.js.br'));

  const r = resolveServing(dir, '/main.js', 'br');
  assert.notEqual(r.encoding, 'br', 'the hostile sibling must be refused, not negotiated');
  assert.ok(!r.file || fs.realpathSync(r.file) !== fs.realpathSync(outside),
    'and the bytes to transfer must not be the linked target');
});

test('containment is a path boundary, not a string prefix', () => {
  // `real.startsWith(rootReal)` alone accepts a sibling directory whose name merely begins
  // with the root's path: /tmp/perf-serve-abc next to /tmp/perf-serve-abcevil. Reached here
  // the way a build step could reach it — a link inside the export.
  const dir = fixture({ 'index.html': '<html>shell</html>' });
  const neighbour = `${dir}evil`;
  fs.mkdirSync(neighbour, { recursive: true });
  test.after(() => fs.rmSync(neighbour, { recursive: true, force: true }));
  fs.writeFileSync(path.join(neighbour, 'secret.txt'), 'sibling directory bytes');
  fs.symlinkSync(path.join(neighbour, 'secret.txt'), path.join(dir, 'sneaky.js'));

  const r = resolveServing(dir, '/sneaky.js', null);
  assert.notEqual(r.status, 200, 'a path that only shares a prefix with the root is outside it');
});

/* ------------------------------------------------------------ the real server */

// Deliberately node:http and not fetch(): undici transparently decodes
// Content-Encoding, so `arrayBuffer().length` would report the *inflated* size and the
// byte-saving assertion below would pass even if the server sent the raw file.
/** The ephemeral port Node picked. `address()` is only AddressInfo once something is listening. */
function boundTo(server: http.Server): string {
  const addr = server.address();
  if (!addr || typeof addr === 'string') assert.fail(`server is not bound to a TCP port: ${JSON.stringify(addr)}`);
  return `http://127.0.0.1:${addr.port}`;
}

type Served = { status: number | undefined; headers: http.IncomingHttpHeaders; body: Buffer };

function get(url: string, headers: Record<string, string> = {}): Promise<Served> {
  return new Promise<Served>((resolve, reject) => {
    http.get(url, { headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

test('an HTTP round-trip transfers fewer brotli bytes than raw, with the headers that make it safe', async () => {
  const body = js(20000);
  const dir = fixture({
    'index.html': '<html><head><script src="/main.js"></script></head></html>',
    'main.js': body,
  });
  precompress(dir);
  const server = createExportServer(dir);
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const base = boundTo(server);
  try {
    const br = await get(`${base}/main.js`, { 'accept-encoding': 'br, gzip' });
    assert.equal(br.status, 200);
    assert.equal(br.headers['content-encoding'], 'br');
    assert.equal(br.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.equal(br.headers['vary'], 'Accept-Encoding', 'without this a cache poisons non-br clients');
    assert.equal(br.body.length, zlib.brotliCompressSync(Buffer.from(body)).length, 'the wire carries the brotli body');

    const raw = await get(`${base}/main.js`, { 'accept-encoding': 'identity' });
    assert.equal(raw.headers['content-encoding'], undefined);
    assert.equal(raw.body.length, Buffer.byteLength(body));
    assert.ok(br.body.length < raw.body.length, `brotli ${br.body.length} should beat raw ${raw.body.length}`);
    console.log(`   transferred: raw ${raw.body.length} B → brotli ${br.body.length} B (-${(100 - (100 * br.body.length) / raw.body.length).toFixed(1)} %)`);

    // the decoder side of the claim: the bytes must actually inflate to the source
    assert.equal(zlib.brotliDecompressSync(br.body).toString(), body);
  } finally {
    server.closeAllConnections();
    await new Promise((res) => server.close(res));
  }
});

test('the shell is never cached as immutable while hashed assets are', async () => {
  const dir = fixture({
    'index.html': '<html>shell</html>',
    '_expo/static/js/web/main-abc123.js': js(5000),
  });
  precompress(dir);
  const server = createExportServer(dir);
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const base = boundTo(server);
  try {
    const shell = await get(`${base}/`, { 'accept-encoding': 'identity' });
    assert.match(shell.headers['cache-control'] || '', /no-cache|max-age=0|no-store/);
    const asset = await get(`${base}/_expo/static/js/web/main-abc123.js`, { 'accept-encoding': 'identity' });
    assert.match(asset.headers['cache-control'] || '', /immutable/);
  } finally {
    server.closeAllConnections();
    await new Promise((res) => server.close(res));
  }
});
