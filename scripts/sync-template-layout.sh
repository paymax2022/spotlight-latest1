#!/usr/bin/env bash
# Copy the authored geometry module into the admin console, byte for byte.
#
# WHY A COPY AND NOT AN IMPORT: frontend-web and frontend-admin are separate
# Railway services built from separate Docker contexts (frontend-web/Dockerfile:6,33),
# so a repo-root shared/ would exist in neither image. The alternative is a
# deploy-config change the owner has not asked for. One file is authored
# (frontend-web/src/lib/rendering/blend/layout-core.ts); this script moves it,
# and frontend-admin/tests/admin/contests/template-layout-sync.test.ts fails the
# build if the copy drifts. Edit the source, re-run this, commit both.
#
# `cmp` at the end so a silent partial write is a loud failure.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$root/frontend-web/src/lib/rendering/blend/layout-core.ts"
dst_dir="$root/frontend-admin/src/lib/template-layout/vendor"
dst="$dst_dir/layout-core.ts"

[ -f "$src" ] || { echo "sync-template-layout: missing $src" >&2; exit 1; }
mkdir -p "$dst_dir"
cp "$src" "$dst"
cmp "$src" "$dst"
echo "sync-template-layout: copied $(wc -l < "$dst" | tr -d ' ') lines to ${dst#"$root/"}"
