#!/bin/sh
set -eu

ROOT=/tmp/hydradb
TOKEN="${HYDRADB_TOKEN:-local-development-token-32-bytes}"
PORT="${PORT:-7860}"
STORE="${DOSSIER_STORE_DIR:-$ROOT/store}"

mkdir -p "$ROOT" "$STORE"
printf '%s\n' "$TOKEN" > "$ROOT/auth-token"
chmod 600 "$ROOT/auth-token"
cd "$ROOT"

CLOUD_PROVIDER=local LOCAL_PATH="$STORE" \
GRAPH_NAMESPACE=default GRAPH_ID=default GRAPH_CELL_ID=cell-0 GRAPH_CELLS=cell-0 GRAPH_NODE_ID=node-0 \
GRAPH_BOLT_ADDR=127.0.0.1:7687 GRAPH_HTTP_ADDR=127.0.0.1:8443 GRAPH_ADMIN_ADDR=127.0.0.1:9090 \
GRAPH_ADVERTISED_BOLT_ADDR=127.0.0.1:7687 GRAPH_BOLT_NODE_ADDRESSES=node-0=127.0.0.1:7687 \
GRAPH_AUTH_TOKEN_FILE="$ROOT/auth-token" GRAPH_ALLOW_PLAINTEXT=true GRAPH_USAGE_REPORT_ENABLED=false \
RUST_MIN_STACK=33554432 \
graph-node &
DB_PID=$!

ready=0
for _ in $(seq 1 90); do
  if curl -fsS -o /dev/null http://127.0.0.1:9090/readyz; then
    ready=1
    break
  fi
  if ! kill -0 "$DB_PID" 2>/dev/null; then
    echo "hydradb exited before it was ready" >&2
    exit 1
  fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  echo "hydradb was not ready after 90 seconds" >&2
  exit 1
fi

cd /app
if [ -n "${CODESPACE_NAME:-}" ]; then
  export DOSSIER_ALLOWED_HOSTS="${DOSSIER_ALLOWED_HOSTS:-${CODESPACE_NAME}-${PORT}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}}"
  export DOSSIER_TRUST_PROXY=1
fi
if [ -n "${RENDER_EXTERNAL_HOSTNAME:-}" ]; then
  export DOSSIER_ALLOWED_HOSTS="${DOSSIER_ALLOWED_HOSTS:-$RENDER_EXTERNAL_HOSTNAME}"
  export DOSSIER_TRUST_PROXY=1
fi
if [ "${DOSSIER_SKIP_LOAD:-0}" != "1" ] && [ -f scripts/load_graphs.py ]; then
  python -m scripts.load_graphs
fi

exec uvicorn dossier.api:app --host 0.0.0.0 --port "$PORT"
