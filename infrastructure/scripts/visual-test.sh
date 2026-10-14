#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
mkdir -p "$root/tests/visual/baselines" "$root/tests/visual/artifacts"

# Build in the container, keeping the shared checkout's node_modules and .next intact.
docker build --platform linux/amd64 --file "$root/tests/visual/Dockerfile" \
  --tag tappix-visual:1.62.1 "$root"
docker run --rm --init --ipc=host --platform linux/amd64 \
  --env "CI=${CI:-}" \
  --mount "type=bind,source=$root/tests/visual/baselines,target=/work/tests/visual/baselines" \
  --mount "type=bind,source=$root/tests/visual/artifacts,target=/work/tests/visual/artifacts" \
  tappix-visual:1.62.1 npx playwright test --config=playwright.visual.config.ts "$@"
