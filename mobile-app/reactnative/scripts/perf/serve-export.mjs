#!/usr/bin/env node
/**
 * Step 5 — a zero-dependency static server for the Expo web export that actually
 * honours the siblings `precompress.mjs` writes.
 *
 * Why this exists instead of a config change: `mobile-app/reactnative/Dockerfile:36`
 * serves the export with `serve -s public`, and the deployment matrix line for
 * `vercel.json` says the web export is a *preview* ("For the Expo web export preview,
 * not native builds"). Neither `serve` nor Vercel was reachable for a probe in this
 * session — the Docker daemon is off — so nothing here claims what the deployed host
 * does. What this file does claim is testable: `tests/unit/perf/serveExport.spec.ts`
 * opens a socket and asserts `content-encoding: br`, the decoded size, and the
 * `Vary: Accept-Encoding` that keeps a shared cache from handing that body to a client
 * that cannot read it.
 *
 *   node scripts/perf/serve-export.mjs <exportDir> [--port 8083]
 *
 * It is deliberately `serve -s` compatible in the one way the app depends on: an
 * extensionless route falls back to index.html, so client-side routing works.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
};

/** The type describes the *decoded* body, so it is taken from the source name, never from `.br`. */
export function contentTypeFor(sourceRel) {
  return TYPES[path.extname(sourceRel).toLowerCase()] || 'application/octet-stream';
}

/**
 * Pick an encoding from `Accept-Encoding`, preferring brotli whenever the client will
 * read it. q-values are honoured only as an opt-out: `br;q=0` refuses brotli, but a
 * lower q on `br` than on `gzip` does not outrank it, because a client that lists both
 * can read both and the smaller body is the one we want transferred.
 */
export function negotiate(acceptEncoding) {
  if (!acceptEncoding) return null;
  const weights = {};
  for (const part of String(acceptEncoding).split(',')) {
    const token = part.trim().toLowerCase();
    if (!token) continue;
    const [name, ...params] = token.split(';');
    let q = 1;
    for (const p of params) {
      const m = /^q\s*=\s*([0-9.]+)$/.exec(p.trim());
      if (m) q = Number(m[1]);
    }
    weights[name.trim()] = q;
  }
  if (weights.br > 0) return 'br';
  if (weights.gzip > 0 || weights['x-gzip'] > 0) return 'gzip';
  return null;
}

/** A sibling is usable only if it is not older than the file it claims to represent. */
function freshSibling(absSource, suffix) {
  const sibling = `${absSource}${suffix}`;
  if (!fs.existsSync(sibling)) return null;
  const a = fs.statSync(absSource).mtimeMs;
  const b = fs.statSync(sibling).mtimeMs;
  // Equal mtimes are common (both written in the same pass) and mean the sibling was
  // produced from this exact source. Only a strictly newer source makes it stale.
  return b >= a ? sibling : null;
}

/**
 * Map a request path to something to serve.
 *
 * Returns { status, file, source, encoding, contentType, cacheControl }. `file` is the
 * bytes to transfer (the sibling when one was chosen); `source` is what they decode to,
 * which is where the Content-Type and cache policy come from.
 *
 * A refusal carries only `status` — that is the point of the early returns above the read —
 * so the optional fields below are what the type says, not what a caller may assume: a
 * caller has to check the status before touching `file`.
 *
 * @typedef {{ status: number, file?: string, source?: string, encoding?: string|null,
 *   contentType?: string, cacheControl?: string, bytes?: number, vary?: string }} ServeDecision
 *
 * @returns {ServeDecision}
 */
export function resolveServing(dir, urlPath, acceptEncoding) {
  const root = path.resolve(dir);
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  } catch {
    return { status: 400 };
  }
  if (!decoded.startsWith('/') || decoded.includes('\0')) return { status: 400 };

  // `path.normalize` above is not a security measure — it collapses `/../x` back under the
  // root on posix and on win32 alike, which a mutation run confirmed by deleting the old
  // lexical `path.resolve` guard and seeing every test stay green. The containment rule is
  // the realpath check further down: the escape a static file server actually has here is a
  // symlink inside the export dir (or inside a `.br` sibling) pointing out of it.
  let rel = path.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, '');
  let abs = path.join(root, rel);
  if (abs.endsWith(path.sep) || decoded.endsWith('/')) {
    abs = path.join(abs, 'index.html');
  }

  const base = path.basename(abs);
  let sourceAbs = abs;
  let isFallback = false;
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      sourceAbs = path.join(abs, 'index.html');
    } else if (path.extname(base)) {
      // a request for a real asset that is absent is a broken bundle, not a route —
      // falling back to index.html here would hand HTML to a <script> tag and turn a
      // 404 into a confusing syntax error.
      return { status: 404 };
    } else {
      sourceAbs = path.join(root, 'index.html'); // SPA fallback, same as `serve -s`
      isFallback = true;
    }
  }
  if (!fs.existsSync(sourceAbs)) return { status: 404 };

  // The one containment rule that has teeth. A lexical prefix test does not: an earlier
  // version had `path.resolve(abs).startsWith(root)` here and a mutation run showed the
  // suite staying 13/13 green with it deleted, because `path.normalize` had already folded
  // the `..` away (posix and win32 both). Symlinks survive normalize, so realpath is what
  // decides — applied to the source and again to any sibling that would be transferred.
  const rootReal = fs.realpathSync(root);
  const sealed = (target) => {
    let real;
    try { real = fs.realpathSync(target); } catch { return false; }
    return real === rootReal || real.startsWith(rootReal + path.sep);
  };
  if (!sealed(sourceAbs)) return { status: 403 };

  const relSource = path.relative(root, sourceAbs).split(path.sep).join('/') || 'index.html';
  const want = negotiate(acceptEncoding);
  const suffix = want === 'br' ? '.br' : want === 'gzip' ? '.gz' : null;
  let file = sourceAbs;
  let encoding = null;
  if (suffix) {
    const sibling = freshSibling(sourceAbs, suffix);
    if (sibling && sealed(sibling)) { file = sibling; encoding = want; }
  }

  // Expo fingerprints everything under _expo/static with a content hash, so those URLs
  // can be cached forever; the shell cannot, or a user stays on an old bundle.
  const immutable = /^_expo\/static\//.test(relSource) || /-[0-9a-f]{16,}\.(js|css)$/.test(relSource);
  const stat = fs.statSync(file);

  return {
    status: 200,
    file,
    source: relSource,
    encoding,
    contentType: contentTypeFor(relSource),
    cacheControl: immutable
      ? 'public, max-age=31536000, immutable'
      : `public, max-age=0, must-revalidate${isFallback ? ', no-store' : ''}`,
    bytes: stat.size,
    vary: 'Accept-Encoding',
  };
}

/** @returns {import('node:http').Server} */
export function createExportServer(dir) {
  return http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' });
      res.end();
      return;
    }
    const r = resolveServing(dir, req.url || '/', req.headers['accept-encoding']);
    if (r.status !== 200) {
      res.writeHead(r.status, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(r.status === 404 ? 'not found' : `request not servable (${r.status})`);
      return;
    }
    const headers = {
      'content-type': r.contentType,
      'cache-control': r.cacheControl,
      vary: r.vary,
    };
    if (r.encoding) headers['content-encoding'] = r.encoding;
    if (!r.encoding) headers['content-length'] = String(r.bytes);
    // with an encoding set, content-length must describe the transferred bytes; the
    // sibling's own size does, so it is safe to send — but etag keeps revalidation honest.
    if (r.encoding) headers['content-length'] = String(r.bytes);
    headers.etag = `W/"${path.basename(r.source)}-${r.bytes}-${r.encoding || 'raw'}"`;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(r.file).pipe(res);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const portIdx = args.indexOf('--port');
  const port = portIdx > -1 ? Number(args[portIdx + 1]) : 8083;
  const dir = args.find((a) => !a.startsWith('--') && args[portIdx + 1] !== a);
  if (!dir) {
    console.error('usage: serve-export.mjs <exportDir> [--port 8083]');
    process.exit(2);
  }
  if (!fs.existsSync(path.join(dir, 'index.html'))) {
    console.error(`no index.html under ${dir} — run \`npm run perf:export\` first`);
    process.exit(1);
  }
  const brCount = fs.readdirSync(path.join(dir, '_expo/static/js/web').replace(/[^/]*$/, ''))
    .filter((f) => f.endsWith('.br')).length;
  if (!brCount && !fs.readdirSync(dir).some((f) => f.endsWith('.br'))) {
    console.error('note: no .br siblings found — run `npm run perf:precompress` to serve brotli, else this falls back to raw');
  }
  createExportServer(dir).listen(port, '127.0.0.1', () => {
    console.log(`serving ${dir} on http://127.0.0.1:${port} (brotli/gzip negotiation on)`);
  });
}
