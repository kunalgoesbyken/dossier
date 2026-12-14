#!/usr/bin/env bash
set -u
IMAGE=ghcr.io/kunalgoesbyken/hydra-prove-it:latest
for _ in $(seq 1 60); do docker info >/dev/null 2>&1 && break; sleep 2; done
docker pull "$IMAGE"
docker rm -f dossier >/dev/null 2>&1 || true
docker run -d --name dossier --restart unless-stopped -p 7860:7860 \
  -e GEMINI_API_KEY -e CODESPACE_NAME -e GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN \
  "$IMAGE"
