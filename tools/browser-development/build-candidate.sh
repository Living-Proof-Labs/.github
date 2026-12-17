#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

: "${ARCH:?}" "${GITHUB_SHA:?}" "${GITHUB_SERVER_URL:?}" "${GITHUB_REPOSITORY:?}"
case "$ARCH" in
  amd64|arm64) ;;
  *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
root_dir=$(CDPATH= cd -- "$script_dir/../.." && pwd)
cd "$root_dir"

playwright_version=$(node tools/browser-development/version.mjs --print-dockerfile-playwright Dockerfile)
image="browser-development-candidate:${GITHUB_SHA}-${ARCH}"

build_args=(
  --target browser-development
  --provenance=false
  --sbom=false
  --label "org.opencontainers.image.revision=${GITHUB_SHA}"
  --label "org.opencontainers.image.source=${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}"
  --label "dev.livingprooflabs.playwright.version=${playwright_version}"
  -t "$image"
)
ca_bundle="${HOST_BUILD_CA_FILE:-${SSL_CERT_FILE:-}}"
if [[ -n "$ca_bundle" && -r "$ca_bundle" ]]; then
  build_args+=(--secret "id=ca,src=${ca_bundle}")
fi

BUILDX_NO_DEFAULT_ATTESTATIONS=1 docker build "${build_args[@]}" .
actual_arch=$(docker image inspect --format '{{.Architecture}}' "$image")
test "$actual_arch" = "$ARCH"

# Verify offline execution as both root and the standard uid 1000 user.
docker run --rm --network none \
  -e "EXPECTED_PLAYWRIGHT_VERSION=${playwright_version}" \
  -v "${root_dir}/tools/browser-development/smoke-test.sh:/tmp/smoke-test.sh:ro" \
  "$image" bash /tmp/smoke-test.sh

docker run --rm --network none --user 1000:1000 \
  -e "EXPECTED_PLAYWRIGHT_VERSION=${playwright_version}" \
  -v "${root_dir}/tools/browser-development/smoke-test.sh:/tmp/smoke-test.sh:ro" \
  "$image" bash /tmp/smoke-test.sh

mkdir -p artifacts/browser-development-candidate
docker run --rm --network none "$image" node -e '
  const fs = require("node:fs");
  const { execFileSync } = require("node:child_process");
  const info = JSON.parse(fs.readFileSync("/ms-playwright/.docker-info", "utf8"));
  const uvOut = execFileSync("uv", ["--version"], { encoding: "utf8" }).trim();
  const taskOut = execFileSync("task", ["--version"], { encoding: "utf8" }).trim();
  const meta = {
    playwright_version: info.driverVersion,
    node_version: process.version.replace(/^v/, ""),
    uv_version: uvOut.replace(/^uv\s+/, "").split(/\s+/)[0],
    task_version: taskOut.replace(/^Task version:\s*/i, "").replace(/^v/, "").split(/\s+/)[0],
  };
  process.stdout.write(JSON.stringify(meta, null, 2) + "\n");
' > "artifacts/browser-development-candidate/${ARCH}.meta.json"

docker image inspect "$image" > "artifacts/browser-development-candidate/${ARCH}.json"
docker save "$image" | gzip > "artifacts/browser-development-candidate/${ARCH}.tar.gz"
(cd artifacts/browser-development-candidate && sha256sum "${ARCH}.tar.gz" > "${ARCH}.sha256")
