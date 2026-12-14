#!/usr/bin/env bash
set -u
IMAGE=ghcr.io/kunalgoesbyken/hydra-prove-it:latest
SECRETS=/workspaces/.codespaces/shared/.env-secrets
load() {
  [ -n "${!1:-}" ] && return
  local v
  v=$(grep "^$1=" "$SECRETS" 2>/dev/null | cut -d= -f2-)
  [ -n "$v" ] && export "$1=$(printf %s "$v" | base64 -d)"
}
load GEMINI_API_KEY
load CODESPACE_NAME
for _ in $(seq 1 60); do docker info >/dev/null 2>&1 && break; sleep 2; done
docker pull "$IMAGE"
docker rm -f dossier >/dev/null 2>&1 || true
docker run -d --name dossier --restart unless-stopped -p 7860:7860 \
  -e GEMINI_API_KEY -e CODESPACE_NAME -e GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN \
  "$IMAGE"
for _ in $(seq 1 100); do curl -sf localhost:7860/api/health >/dev/null && break; sleep 3; done
curl -s -o /dev/null -H 'content-type: application/json' -d '{"question":"What position did John Bruton hold in Oct 1996?","kind":"role"}' localhost:7860/api/ask || true
