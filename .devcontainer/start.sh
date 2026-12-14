#!/usr/bin/env bash
set -u
IMAGE=ghcr.io/kunalgoesbyken/dossier:latest
SECRETS=/workspaces/.codespaces/shared/.env-secrets
load() {
  [ -n "${!1:-}" ] && return
  local v
  v=$(grep "^$1=" "$SECRETS" 2>/dev/null | cut -d= -f2-)
  [ -n "$v" ] && export "$1=$(printf %s "$v" | base64 -d)"
}
load GEMINI_API_KEY
[ -z "${ANTHROPIC_API_KEY:-}" ] && [ -f "$HOME/.anthropic-key" ] && export ANTHROPIC_API_KEY=$(cat "$HOME/.anthropic-key")
load CODESPACE_NAME
for _ in $(seq 1 60); do docker info >/dev/null 2>&1 && break; sleep 2; done
docker pull "$IMAGE"
docker rm -f dossier >/dev/null 2>&1 || true
rm -rf "$HOME/hydra-store"
mkdir -m 777 "$HOME/hydra-store"
docker run -d --name dossier --restart unless-stopped -p 7860:7860 -v "$HOME/hydra-store:/tmp/hydradb" \
  -e DOSSIER_SKIP_LOAD=0 -e GEMINI_API_KEY -e ANTHROPIC_API_KEY -e CODESPACE_NAME -e GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN \
  "$IMAGE"
for _ in $(seq 1 300); do curl -sf localhost:7860/api/health >/dev/null && break; sleep 3; done
curl -s -o /dev/null -H 'content-type: application/json' -d '{"question":"What position did John Bruton hold in Oct 1996?","kind":"role"}' localhost:7860/api/ask || true
CF=$HOME/cloudflared
[ -x "$CF" ] || { curl -fsSL -o "$CF" https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 && chmod +x "$CF"; }
if ! pgrep -f "cloudflared tunnel" >/dev/null 2>&1; then
  rm -f "$HOME/tunnel-url.txt"
  setsid nohup "$CF" tunnel --no-autoupdate --url http://localhost:7860 >"$HOME/tunnel.log" 2>&1 </dev/null &
fi
for _ in $(seq 1 30); do
  u=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$HOME/tunnel.log" | head -1)
  [ -n "$u" ] && { echo "$u" >"$HOME/tunnel-url.txt"; break; }
  sleep 1
done
