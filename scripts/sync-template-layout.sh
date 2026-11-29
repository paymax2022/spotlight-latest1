#!/usr/bin/env bash
# Copy the authored shared modules into the admin console, byte for byte.
#
# WHY A COPY AND NOT AN IMPORT: frontend-web and frontend-admin are separate
# Railway services built from separate Docker contexts (frontend-web/Dockerfile:6,33),
# so a repo-root shared/ would exist in neither image. The alternative is a
# deploy-config change the owner has not asked for. Each file is authored on the
# frontend-web side; this script moves it, and
# frontend-admin/tests/admin/contests/template-layout-sync.test.ts fails the build
# if the copy drifts. Edit the source, re-run this, commit both.
#
# TWO FILES NOW, and the loop exists so a third cannot be added to one side only:
#   layout-core.ts    — the slot geometry the canvas draws and the compositor places
#   overlay-core.ts   — the text rules (field types, weight, colour, limits) the
#                       overlay editor, the PUT validator and the SVG renderer share
# Both are zero-import by construction, which is what makes copying them safe: a
# vendored file that reached for `@/lib/...` would resolve in one app and not the
# other, and the drift test asserts the import-free property on the copy rather than
# trusting the author to remember it.
#
# `cmp` per file so a silent partial write is a loud failure.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dst_dir="$root/frontend-admin/src/lib/template-layout/vendor"
mkdir -p "$dst_dir"

# `<authored path>:<basename>` — the basename is the vendored name, kept identical so
# the two trees can be diffed by eye and `git log --follow` stays readable across apps.
for entry in \
  "frontend-web/src/lib/rendering/blend/layout-core.ts:layout-core.ts" \
  "frontend-web/src/lib/rendering/overlay-core.ts:overlay-core.ts"; do
  src="$root/${entry%%:*}"
  dst="$dst_dir/${entry##*:}"
  [ -f "$src" ] || { echo "sync-template-layout: missing $src" >&2; exit 1; }
  cp "$src" "$dst"
  cmp "$src" "$dst"
  echo "sync-template-layout: copied $(wc -l < "$dst" | tr -d ' ') lines to ${dst#"$root/"}"
done
