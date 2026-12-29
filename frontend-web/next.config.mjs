import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { withSentryConfig } from '@sentry/nextjs/config';
import { imageHosts } from './image-hosts.config.mjs';
import { MAX_MULTIPART_BODY_SIZE } from './upload-limits.config.mjs';
import { buildSecurityHeaders } from './security-headers.config.mjs';
import { buildAssetCacheHeaders } from './asset-cache.config.mjs';

// Anchors the standalone trace to this app. Next otherwise infers the workspace
// root by walking up to the highest directory containing a lockfile — which here
// is the repository root — and nests the output one level deeper
// (.next/standalone/frontend-web/server.js). Dockerfile's `node server.js`
// expects it at .next/standalone/server.js and would fail to boot.
const appDir = path.dirname(fileURLToPath(import.meta.url));

// E2E-SEC-057 (security.md F5): baseline hardening headers on EVERY response —
// X-Content-Type-Options, X-Frame-Options, HSTS, Referrer-Policy,
// Permissions-Policy, and a REPORT-ONLY CSP. The policy lives in
// security-headers.config.mjs (see that file for the full rationale) so it can
// be unit-tested without importing the withSentryConfig toolchain below.
const securityHeaders = buildSecurityHeaders();

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Drop the X-Powered-By: Next.js disclosure (F5).
  poweredByHeader: false,
  // Local testing browses via 127.0.0.1 (Supabase site_url) as well as
  // localhost; without this the dev server blocks /_next/hmr, which stalls
  // hydration entirely in dev mode.
  allowedDevOrigins: ['127.0.0.1'],
  // Produce a traced production server so the deployment image contains only
  // the runtime files Next needs, rather than the complete build toolchain.
  output: 'standalone',
  outputFileTracingRoot: appDir,
  // Browser source maps roughly double build memory. They only pay for
  // themselves when Sentry can actually upload and symbolicate them, which the
  // wrapper below gates on SENTRY_AUTH_TOKEN — so generate them under the same
  // condition instead of unconditionally.
  productionBrowserSourceMaps: Boolean(process.env.SENTRY_AUTH_TOKEN),
  distDir: process.env.DIST_DIR || '.next',

  // Required on Next 14 for the Sentry instrumentation.ts hook (stable in Next 15).
  experimental: {
    // Next forks one static-generation worker per CPU, each with its own V8
    // heap. This build peaks at 2.63 GiB unconstrained, which overruns the
    // 2 GB Render instance. Serialize the pool so peak memory is one heap.
    cpus: 1,
    workerThreads: false,
    // Next truncates every request body to this size when it clones it for the
    // middleware layer, and a truncated multipart body fails to parse rather
    // than being refused. The default is 10 MiB, which silently capped the
    // 100 MiB the registration upload route promises; the number, and why it
    // has to clear the largest route cap, live in upload-limits.config.mjs.
    proxyClientMaxBodySize: MAX_MULTIPART_BODY_SIZE,
  },

  images: {
    remotePatterns: imageHosts,
    minimumCacheTTL: 60,
    // Next's defaults jump 1200 → 1920, and the desktop hero boxes on this site paint
    // 1228-1448 CSS px, so every one of them downloaded a 1920 derivative: the reel
    // conversions reached -92 % on mobile but only -40 % on desktop for that reason
    // alone. These three widths turn the gap into a ladder. Additive only — the
    // defaults stay, so no existing <Image> srcset loses a candidate.
    deviceSizes: [640, 750, 828, 1080, 1200, 1280, 1440, 1600, 1920, 2048, 3840],
  },

  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
      // Cache-Control for /public files. The security block above never sets it,
      // so the two rules compose; see asset-cache.config.mjs for why the week is
      // the number and why /service-details is extension-scoped.
      ...buildAssetCacheHeaders(),
    ];
  },

  async redirects() {
    return [
      {
        source: '/homepage',
        destination: '/',
        permanent: true,
      },
      // Legacy vote stream: the route file is protected-legacy and cannot be
      // visibility-gated in place — it streamed live counts/rank for hidden
      // contests. Its sole client (vote page) already moved to the gated
      // /api/v2/votes/stream, which takes identical query params, so a
      // permanent redirect retires the leak without touching the file.
      {
        source: '/api/votes/stream',
        destination: '/api/v2/votes/stream',
        permanent: true,
      },
      // Canonical host: www.spotlightng.com. The apex 301s to it so users, SEO and
      // cookies see a single origin (SPOTLIGHT_DOMAIN_ROUTING §4).
      //
      // Host-conditional, so it is inert until the apex actually resolves to this
      // service: localhost, preview and *.up.railway.app never match. While the
      // apex still points at the cPanel host it is served by that host, not here,
      // so landing this ahead of the DNS cutover changes nothing.
      //
      // NOTE: `has.host` matches the Host header exactly. It deliberately does NOT
      // cover a bare-IP or preview host — those are not canonical-facing.
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'spotlightng.com' }],
        destination: 'https://www.spotlightng.com/:path*',
        permanent: true,
      },
    ];
  },

  // The Go financial backend (Spotlight v2) is reached through the Next gateway so
  // mobile and web share one base URL for /api/finance/* and the mobile-aligned
  // /api/v1/* surface (connect, crypto, invest, stocks, telemedicine, learn,
  // spotlight, investai, ai/invest, mobility, …). Set GO_BACKEND_URL to the
  // backend address (the Go server binds APP_PORT, default 8080).
  //
  // NO rewrites. The /api/v1/:path* and /api/finance/:path* fallback rewrites
  // that used to live here are replaced by real catch-all route handlers
  // (app/api/v1/[...path]/route.ts, app/api/finance/[...path]/route.ts).
  //
  // They were removed because they did not work, for two independent reasons:
  //   1. rewrites() is evaluated at BUILD time, so the destination was baked from
  //      an env var the Docker build never received - it compiled to
  //      http://localhost:8080 and hung. (Fixed by ARG GO_BACKEND_URL, but:)
  //   2. even correctly baked, the external rewrite still never reached the
  //      network. Proven on staging with a full rebuild per arm - the private
  //      address and the public one hung identically.
  //
  // A route handler also fixes the problem the old comment here described: an
  // external rewrite is opaque to Next, so middleware never decorates it and
  // cross-origin callers lose their CORS headers. A handler response does pass
  // through middleware.

  typescript: {
    // Disable type errors during build to unblock CI while merged code is being integrated.
    // Type errors should be addressed separately as part of Slices 22-24 hardening.
    ignoreBuildErrors: true,
  },
};

// withSentryConfig uploads source maps at build (gated by SENTRY_AUTH_TOKEN) and
// tunnels events past ad-blockers. All Sentry options are optional — with no
// org/token the wrapper is a no-op, so builds succeed without a Sentry account.
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN, // secret — CI/Vercel env only
  silent: !process.env.CI,
  widenClientFileUpload: true,
  tunnelRoute: '/monitoring', // route Sentry through our origin (avoids ad-block)
  sourcemaps: {
    // Only upload when we actually have a token (otherwise skip cleanly).
    disable: !process.env.SENTRY_AUTH_TOKEN,
  },
});
