#!/usr/bin/env bash
# Stage 13.4: the end-to-end check the pipeline runs against an image.
#   docker/e2e-check.sh <image>      e.g. mcp-workbench:dev or ghcr.io/owner/mcp-workbench:sha-abc1234
# Starts the stack from compose.image.yml with that image, runs the kill test against it
# (auth on, two servers, Redis, a server dying), and always tears the stack down again.
set -euo pipefail

IMAGE="${1:?usage: docker/e2e-check.sh <image>}"
cd "$(dirname "$0")/.."

export MCP_IMAGE="$IMAGE"
COMPOSE=(docker compose -f docker/compose.image.yml)

cleanup() { "${COMPOSE[@]}" down -v >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "== e2e check on $IMAGE"
"${COMPOSE[@]}" up -d --wait

# The same image must run as the non-root user.
USER_ID="$(docker run --rm --entrypoint id "$IMAGE" -u)"
if [ "$USER_ID" = "0" ]; then echo "FAIL  image runs as root"; exit 1; fi
echo "PASS  image runs as uid $USER_ID"

COMPOSE_FILE=./compose.image.yml ISSUER_CLI=build/auth/issuer-cli.js node docker/kill-test.mjs
