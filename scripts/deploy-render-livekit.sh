#!/usr/bin/env bash
# Deploy (or update) the Spotlight LiveKit SFU service on Render.
#
#   RENDER_API_KEY=... ./scripts/deploy-render-livekit.sh
#   RENDER_API_KEY=... ./scripts/deploy-render-livekit.sh --env-file infra/livekit/.env.render
#   RENDER_API_KEY=... ./scripts/deploy-render-livekit.sh --owner tea-xxxx
#
# RENDER_API_KEY: Render dashboard -> Settings -> API Keys. It is never read
# from a file in this repo, so it must come from the environment.
#
# The LiveKit key/secret come from LIVEKIT_API_KEY / LIVEKIT_API_SECRET in the
# environment, or from --env-file (default infra/livekit/.env.render, which is
# gitignored). The same pair must be set on the backend
# (LIVEKIT_API_KEY / LIVEKIT_API_SECRET) or it cannot mint join tokens.
#
# Idempotent: an existing service named spotlight-livekit is reused, its env
# vars are replaced, and a fresh deploy is triggered.
#
# Render API shapes used here (api-docs.render.com):
#   GET  /v1/owners                        -> workspaces ("tea-...")
#   GET  /v1/services                     -> [{service:{id,name,...}}]
#   POST /v1/services                     -> {service:{...}, deployId}
#   PUT  /v1/services/{id}/env-vars       -> REPLACES all env vars
#   POST /v1/services/{id}/deploys        -> trigger a deploy
#   GET  /v1/services/{id}/deploys/{did}  -> deploy status
set -euo pipefail

RENDER_API="https://api.render.com/v1"
SERVICE_NAME="spotlight-livekit"
REPO_URL="${LIVEKIT_RENDER_REPO:-https://github.com/paymax2022/spotlight-latest1}"
REPO_BRANCH="${LIVEKIT_RENDER_BRANCH:-main}"
PLAN="${LIVEKIT_RENDER_PLAN:-standard}"
REGION="${LIVEKIT_RENDER_REGION:-ohio}"
ENV_FILE="infra/livekit/.env.render"
OWNER_ID=""
MAX_WAIT_SECONDS=1200

while [ $# -gt 0 ]; do
  case "$1" in
    --env-file) ENV_FILE="$2"; shift 2 ;;
    --owner) OWNER_ID="$2"; shift 2 ;;
    --service-name) SERVICE_NAME="$2"; shift 2 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [ -z "${RENDER_API_KEY:-}" ]; then
  cat >&2 <<'EOF'
ERROR: RENDER_API_KEY is not set.

Create one in the Render dashboard (Settings -> API Keys), then run:
  RENDER_API_KEY=<key> scripts/deploy-render-livekit.sh
EOF
  exit 1
fi

if [ -z "${LIVEKIT_API_KEY:-}" ] || [ -z "${LIVEKIT_API_SECRET:-}" ]; then
  if [ -f "$ENV_FILE" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$ENV_FILE"
    set +a
  fi
fi
: "${LIVEKIT_API_KEY:?no LiveKit API key (set LIVEKIT_API_KEY or use --env-file $ENV_FILE)}"
: "${LIVEKIT_API_SECRET:?no LiveKit API secret (set LIVEKIT_API_SECRET or use --env-file $ENV_FILE)}"

api() {
  local method="$1" path="$2" body="${3:-}"
  if [ -n "$body" ]; then
    curl -sS -X "$method" \
      -H "Authorization: Bearer $RENDER_API_KEY" \
      -H "Content-Type: application/json" \
      "$RENDER_API$path" --data-binary "$body"
  else
    curl -sS -X "$method" \
      -H "Authorization: Bearer $RENDER_API_KEY" \
      -H "Content-Type: application/json" \
      "$RENDER_API$path"
  fi
}

# --- workspace (owner) ------------------------------------------------------
if [ -z "$OWNER_ID" ]; then
  owners=$(api GET /v1/owners)
  OWNER_ID=$(printf '%s' "$owners" | jq -r '.[0].owner.id // .[0].id // empty')
  if [ -z "$OWNER_ID" ]; then
    echo "ERROR: could not resolve a Render workspace id from GET /v1/owners" >&2
    printf '%s' "$owners" | jq . >&2 || printf '%s' "$owners" >&2
    exit 1
  fi
fi
echo "workspace: $OWNER_ID"

# --- service ----------------------------------------------------------------
services=$(api GET /v1/services)
SERVICE_ID=$(printf '%s' "$services" | jq -r --arg n "$SERVICE_NAME" \
  '.[] | select((.service.name // .name) == $n) | (.service.id // .id)' | head -1)

if [ -z "$SERVICE_ID" ]; then
  echo "creating service: $SERVICE_NAME"
  payload=$(jq -n \
    --arg name "$SERVICE_NAME" \
    --arg owner "$OWNER_ID" \
    --arg repo "$REPO_URL" \
    --arg branch "$REPO_BRANCH" \
    --arg plan "$PLAN" \
    --arg region "$REGION" \
    --arg keys "$LIVEKIT_API_KEY: $LIVEKIT_API_SECRET" \
    '{
      type: "web_service",
      name: $name,
      ownerId: $owner,
      repo: $repo,
      branch: $branch,
      autoDeployTrigger: "off",
      serviceDetails: {
        runtime: "docker",
        plan: $plan,
        region: $region,
        healthCheckPath: "/",
        numInstances: 1,
        envSpecificDetails: {
          dockerContext: "infra/livekit",
          dockerfilePath: "infra/livekit/Dockerfile"
        }
      },
      envVars: [
        {key: "LIVEKIT_KEYS", value: $keys},
        {key: "PORT", value: "7880"}
      ]
    }')
  created=$(api POST /v1/services "$payload")
  SERVICE_ID=$(printf '%s' "$created" | jq -r '.service.id // .id // empty')
  if [ -z "$SERVICE_ID" ]; then
    echo "ERROR: service creation failed" >&2
    printf '%s' "$created" | jq . >&2 || printf '%s' "$created" >&2
    exit 1
  fi
  echo "created service: $SERVICE_ID"
else
  echo "reusing service: $SERVICE_ID"
fi

# --- env vars (PUT replaces the whole set) ----------------------------------
envvars=$(jq -n --arg keys "$LIVEKIT_API_KEY: $LIVEKIT_API_SECRET" \
  '[{key: "LIVEKIT_KEYS", value: $keys}, {key: "PORT", value: "7880"}]')
api PUT "/v1/services/$SERVICE_ID/env-vars" "$envvars" >/dev/null
echo "env vars set: LIVEKIT_KEYS, PORT=7880"

# --- deploy -----------------------------------------------------------------
deploy=$(api POST "/v1/services/$SERVICE_ID/deploys" '{"clearCache":"do_not_clear"}')
DEPLOY_ID=$(printf '%s' "$deploy" | jq -r '.id // empty')
if [ -z "$DEPLOY_ID" ]; then
  echo "ERROR: could not trigger a deploy" >&2
  printf '%s' "$deploy" | jq . >&2 || printf '%s' "$deploy" >&2
  exit 1
fi
echo "deploy: $DEPLOY_ID"

waited=0
while :; do
  status=$(api GET "/v1/services/$SERVICE_ID/deploys/$DEPLOY_ID" | jq -r '.status // empty')
  case "$status" in
    live)
      echo "deploy status: live"
      break
      ;;
    build_failed|update_failed|pre_deploy_failed|canceled|deactivated)
      echo "ERROR: deploy ended as '$status'" >&2
      exit 1
      ;;
    "")
      echo "deploy status: (not reported yet)"
      ;;
    *)
      echo "deploy status: $status"
      ;;
  esac
  waited=$((waited + 10))
  if [ "$waited" -ge "$MAX_WAIT_SECONDS" ]; then
    echo "ERROR: deploy did not settle within ${MAX_WAIT_SECONDS}s (last status: $status)" >&2
    exit 1
  fi
  sleep 10
done

# --- summary ----------------------------------------------------------------
service=$(api GET "/v1/services/$SERVICE_ID")
url=$(printf '%s' "$service" | jq -r '.service.serviceDetails.url // .serviceDetails.url // empty')
host=$(printf '%s' "$service" | jq -r '.service.serviceDetails.url // .serviceDetails.url // empty' | sed -E 's#^https?://##; s#/$##')

cat <<EOF

LiveKit service is live.

  Render URL       : https://$host
  Backend LIVEKIT_URL : wss://$host
  Dashboard        : https://dashboard.render.com
  Service name     : $SERVICE_NAME ($SERVICE_ID)
  Region / plan    : $REGION / $PLAN

Backend variables to set on Railway (same values as the server's):
  LIVEKIT_URL        = wss://$host
  LIVEKIT_API_KEY    = <LIVEKIT_API_KEY from $ENV_FILE>
  LIVEKIT_API_SECRET = <LIVEKIT_API_SECRET from $ENV_FILE>

Media note: Render forwards one public HTTP port and has no public UDP ingress,
so this deployment carries signalling + the room API only. Audio/video still
needs a host with UDP ingress (the hosted LiveKit Cloud project, or a VM per
docs/runbooks/livekit.md).
EOF
