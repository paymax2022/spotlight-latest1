#!/usr/bin/env bash
set -euo pipefail

mode="${1:---write}"
if [[ "$mode" != "--write" && "$mode" != "--check" ]]; then
  echo "Usage: $0 [--write|--check]" >&2
  exit 1
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

begin_marker="# >>> AUTO-MANAGED: update-gitignore >>>"
end_marker="# <<< AUTO-MANAGED: update-gitignore <<<"

root_target="$repo_root/.gitignore"
frontend_target="$repo_root/frontend-web/.gitignore"

render_root_managed() {
  cat <<'EOF'
# OS/editor artifacts
.DS_Store
Thumbs.db
.idea/
.vscode/
*.swp
*.swo

# Env files (keep examples)
.env
.env.*
!.env.example
!.env.*.example
frontend-web/.env
frontend-web/.env.*
!frontend-web/.env.example
!frontend-web/.env.*.example

# Node and package manager artifacts
node_modules/
**/node_modules/
.npm-cache/
**/.npm-cache/
.pnpm-store/
.yarn/

# Build outputs and caches
.next/
**/.next/
dist/
build/
out/
coverage/
*.tsbuildinfo

# Compiled Go binaries (build artifacts — never track). Anchored to the repo-root
# backend binaries so they never match the backend/cmd/* source packages.
# This block is GENERATED, so a rule added here is the only durable place for one:
# `8886475f5` hand-edited /backend/server.exe into .gitignore without saying so here,
# and the tree sat in drift for a month — which the pre-push hook reported by quietly
# REWRITING .gitignore without that line (see the --check fix below). Anything inside
# the AUTO-MANAGED markers that is not in the heredoc is deleted on the next --write.
/backend/server
/backend/server.exe
/backend/marketplace-cron

# Sensitive keys/certs (keep out of git by default)
*.pem
*.key
*.p12
*.pfx
*.jks
id_rsa
id_dsa

# Logs and temp
*.log
npm-debug.log*
yarn-debug.log*
yarn-error.log*
EOF
}

render_frontend_managed() {
  cat <<'EOF'
/.DS_Store

/.env
/.env.*
!.env.example
!.env.*.example

/.next/
/.npm-cache/
/node_modules/
/dist/
/out/
/coverage/
/tsconfig.tsbuildinfo

/*.pem
/*.key
/*.p12
/*.pfx
/*.jks
EOF
}

update_target() {
  local target="$1"
  local managed_content="$2"
  local tmp
  tmp="$(mktemp)"

  local prefix=""
  local suffix=""

  if [[ -f "$target" ]] && grep -qF "$begin_marker" "$target" && grep -qF "$end_marker" "$target"; then
    prefix="$(awk -v marker="$begin_marker" '$0 == marker {exit} {print}' "$target")"
    suffix="$(awk -v marker="$end_marker" 'seen {print} $0 == marker {seen = 1}' "$target")"
  fi

  if [[ -n "$prefix" ]]; then
    printf "%s\n" "$prefix" >>"$tmp"
  fi

  printf "%s\n" "$begin_marker" >>"$tmp"
  printf "%s\n" "$managed_content" >>"$tmp"
  printf "%s\n" "$end_marker" >>"$tmp"

  if [[ -n "$suffix" ]]; then
    printf "%s\n" "$suffix" >>"$tmp"
  fi

  if [[ -f "$target" ]] && cmp -s "$target" "$tmp"; then
    rm -f "$tmp"
    return 1
  fi

  # "--check" used to fall through to the mv below: it rewrote the tracked file and THEN
  # reported drift, so the caller's "run --write" advice had already happened to your tree,
  # and a second --check on the same repo passed. A check must not be a write — .githooks/
  # pre-push calls --check, so every push with an out-of-date managed block silently deleted
  # whatever hand-added rule had drifted. Returns 2 for "differs, nothing touched".
  if [[ "$mode" == "--check" ]]; then
    rm -f "$tmp"
    return 2
  fi

  mv "$tmp" "$target"
  return 0
}

changed=0

report() {
  # rc 0 = rewrote, rc 2 = drift (check mode only), rc 1 = already in sync.
  local rc="$1" target="$2"
  if (( rc == 0 )); then
    changed=1
    echo "updated: $target"
  elif (( rc == 2 )); then
    changed=1
    echo "drift: $target (left untouched because --check does not write)" >&2
  fi
}

rc=0
update_target "$root_target" "$(render_root_managed)" || rc=$?
report "$rc" "$root_target"

rc=0
update_target "$frontend_target" "$(render_frontend_managed)" || rc=$?
report "$rc" "$frontend_target"

if [[ "$mode" == "--check" && "$changed" -eq 1 ]]; then
  echo "gitignore drift detected. Run: bash scripts/update-gitignore.sh --write" >&2
  exit 2
fi

