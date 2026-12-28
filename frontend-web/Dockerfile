# Production image for Railway. The standalone Next.js output removes the
# complete build dependency tree from the runtime image and keeps Node pinned
# to the project's CI major version.
FROM node:26-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci

FROM node:26-alpine AS builder
WORKDIR /app
# next.config.mjs reads GO_BACKEND_URL in rewrites(), which Next evaluates at
# BUILD time and bakes into the routes manifest. A Docker build does NOT inherit
# the environment, so without this ARG the variable is undefined during `npm run
# build` and the fallback rewrite is compiled as http://localhost:8080 - an
# address where nothing listens inside this container. Every /api/v1/* and
# /api/finance/* path with no Next route of its own then HANGS.
#
# That is not hypothetical: it was live on staging. Setting GO_BACKEND_URL to the
# private address AND to the public one both hung identically, because the value
# never reached the build either way. Route handlers kept working throughout,
# since they read process.env at runtime - which is what made it look like a
# networking problem rather than a build one.
#
# Railway passes service variables as build args, but only for names the
# Dockerfile declares.
ARG GO_BACKEND_URL
ENV GO_BACKEND_URL=$GO_BACKEND_URL
ENV NEXT_TELEMETRY_DISABLED=1
# The build is intentionally serialized in next.config.mjs; this is a build
# limit only and is not inherited by the small runtime container.
ENV NODE_OPTIONS=--max-old-space-size=3072
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build
# Turbopack prints "Dynamic filesystem access causes tracing of the whole project"
# because six filesystem reads are not statically analyzable (five in
# src/lib/storage/local-uploads.ts, one in src/server/registration/store.ts). With
# `output: 'standalone'` the bail writes the source tree into .next/standalone, and
# the COPY below makes that directory the image root — so a production container
# carried test helpers, docs, the Playwright report and, on a manual
# `railway up --no-gitignore` from a dirty tree, a developer log.
#
# Deleting HERE rather than in the runtime stage is the reason this line exists. The four
# figures below are one build lineage, not four builds: four Dockerfiles differing ONLY in
# which paths this single RUN names, with `COPY . .` and `RUN npm run build` both reported
# CACHED for all four, so every contrast is single-variable. Measured with
# `docker image inspect --format '{{.Size}}'` (sum of stored layer sizes; `docker images`
# reports compressed totals and is not comparable across these variants):
#
#   this RUN lists          image size     standalone COPY layer   /app files
#   nothing (control)       295,286,435 B  276 MB                  11,958
#   the five artifact paths 294,983,037 B  275 MB                  11,922
#   public only             195,278,532 B  170 MB                  11,958
#   both = this line        194,975,354 B  169 MB                  11,922
#
# `public` is 100,007,903 B of the 100,311,081 B saving (-33.9 %) and it deletes no files:
# /app file count is unchanged at 11,958 with and without it, because the traced copy is a
# pure duplicate of the explicit public COPY below — which was 105,513,272 B in all four
# images at that measurement (it is smaller now; see the prune note two paragraphs down).
# The five artifact paths are worth 303,398 B (-0.10 %); they stay on the list for content,
# not size. The two effects are additive to within 220 B.
#
# Moving this line after the COPYs makes it worse, not better: measured on the same
# context, deleting the same paths in the runtime stage gave 295,209,654 B against an
# unpruned control of 295,208,997 B — 657 B LARGER, on 8 layers instead of 7. Overlayfs
# whiteouts hide the files; the COPY layer still holds the bytes.
#
# Compare builds only within one lineage. Two separate `npm run build` runs of this tree
# differed by 77,438 B (0.026 %) at the unpruned control, and this Dockerfile is traced
# into its own image, so the numbers above move whenever this note is edited.
#
# Scope is deliberately narrow. Nothing under these paths is read at runtime — the server
# code's filesystem surface is exactly three modules: app/privacy-policy/page.tsx reads a
# process.cwd()-relative .md (which is why app/ and src/ must stay traced),
# src/server/registration/store.ts is an os.tmpdir() store keyed by a hash of cwd, and
# src/lib/storage/local-uploads.ts reads under LOCAL_UPLOAD_DIR or ~/.spotlight. All three
# targets are outside the traced tree. Cited by name, not line number: these files move.
#
# public/ is listed because COPY merges: the runtime stage's own
# `COPY /app/public ./public` already puts every public file in the image, while the
# traced copy holds one fewer (it lacks assets/css/main.css.map), so keeping it shipped
# the tree twice - 105,513,272 B over 438 files at that measurement, 77,046,819 B over 380 files
# after the 2026-12-18 unreferenced-asset prune recorded in docs/performance/PERFORMANCE_BUDGETS.md.
# Proven in the running containers rather than assumed: hashing every file
# under /app/public in the pruned image against the unpruned one gives 438 shared paths, 0
# digest mismatches, 0 one-sided paths; / HTML is byte-identical at 87,939 B; and eight
# asset responses (the largest images, a woff2, favicon.ico, a space-bearing filename,
# and the main.css.map seam) match on status, size, content-type and SHA-256.
# The prune was verified the same way, wider: /app/public holds 380 files in the new image, the
# 87-route crawl fetches an identical set of 286 public (path, status) pairs from both containers,
# all 87 documents match on status and byte length (4,178,715 B served by each), and 86 of 87 are
# byte-identical once the per-build buildId and hashed /_next/static segments are normalized. The
# holdout is one next/font subset URL on /service-details/reality-tv-show that each image serves
# from its own build with identical visible text — no deleted file is a font or a stylesheet. The
# only >=400 responses are the same six pre-existing /assets/img/supporters/* gaps. If that
# public COPY is ever removed or reordered below the standalone COPY, drop `public` from this list
# first — then the image ships no public files at all.
RUN rm -rf .next/standalone/tests .next/standalone/docs \
      .next/standalone/playwright-report .next/standalone/*.tsbuildinfo \
      .next/standalone/*.log .next/standalone/public

FROM node:26-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# Keep V8 below the 1 GB service allocation while allowing more than its
# conservative default heap, which caused the Next server to restart.
ENV NODE_OPTIONS=--max-old-space-size=768
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
# Overlay text is drawn through librsvg, which resolves families via fontconfig. The
# base image has neither /etc/fonts nor any font, so without these lines every
# `font-family` in `buildTextOverlaySVG` — and every weight — renders the same fallback
# sliver. Verified against this exact image: bare `node:26-alpine` produced an identical
# raster for "Kumbh Sans" and "Arial", normal and bold.
#
# `fc-cache` runs as root and writes its cache to /var/cache/fontconfig, which is
# world-readable, so the `USER node` renderer below still finds it. This is a build step,
# not an environment variable: nothing has to be set in Railway for the font to work.
RUN apk add --no-cache fontconfig \
 && mkdir -p /usr/local/share/fonts/kumbh \
 && cp /app/public/assets/fonts/KumbhSans.ttf /usr/local/share/fonts/kumbh/KumbhSans.ttf \
 && chmod -R a+rX /usr/local/share/fonts/kumbh \
 && fc-cache -f
# Run as the built-in non-root `node` user (trivy DS-0002). The COPYs above use
# --chown because Next writes to .next/cache at runtime; root-owned files would
# turn a clean image into a runtime permission failure. The service binds a
# high port, so nothing here needs privilege.
USER node
EXPOSE 8080

# Container-level liveness only (the process accepts connections) — no
# dedicated /healthz route exists, so this hits the root. node:20-alpine
# ships wget via busybox; no extra install needed.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider "http://127.0.0.1:${PORT:-3000}/" || exit 1

CMD ["node", "server.js"]
