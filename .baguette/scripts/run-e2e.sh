#!/usr/bin/env bash
# Playwright e2e: globalSetup builds client + template DB once; each worker spawns its own
# isolated Baguette server and Slack mock on ephemeral localhost ports (e2e/worker-server.mjs).
# Chromium binary is cached in ~/.cache/ms-playwright; OS deps come from the image
# (`playwright install-deps chromium` in the Dockerfile).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
pnpm exec playwright install chromium
pnpm exec playwright test "$@"
