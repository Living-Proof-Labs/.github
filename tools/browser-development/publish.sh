#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

: "${GH_TOKEN:?}" "${GITHUB_REPOSITORY:?}" "${GITHUB_SHA:?}" "${GITHUB_ACTOR:?}" "${RELEASE_TAG:?}"
[[ $RELEASE_TAG =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
  echo "Expected stable version tag, got: $RELEASE_TAG" >&2
  exit 1
}

# With contents:read, unpublished draft releases return 404 on /releases/tags/; reject
# already-published releases and any non-404 lookup failure before registry writes.
release_error=$(mktemp)
if gh api "repos/${GITHUB_REPOSITORY}/releases/tags/${RELEASE_TAG}" >/dev/null 2>"$release_error"; then
  rm -f "$release_error"
  echo "Refusing to publish image for already-published release: $RELEASE_TAG" >&2
  exit 1
fi
if ! grep -Fq '(HTTP 404)' "$release_error"; then
  cat "$release_error" >&2
  rm -f "$release_error"
  exit 1
fi
rm -f "$release_error"

owner="${GITHUB_REPOSITORY%%/*}"
image_repo="${owner,,}/browser-development"
image="ghcr.io/${image_repo}"

# Validate both tested candidate archives before querying or writing to GHCR.
pw_amd64=""
pw_arm64=""
for arch in amd64 arm64; do
  (cd artifacts/browser-development-candidate && sha256sum --check "${arch}.sha256")
  gzip -dc "artifacts/browser-development-candidate/${arch}.tar.gz" | docker load
  candidate="browser-development-candidate:${GITHUB_SHA}-${arch}"
  test "$(docker image inspect --format '{{.Architecture}}' "$candidate")" = "$arch"
  test "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$candidate")" = "$GITHUB_SHA"
  test "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.source"}}' "$candidate")" = "https://github.com/${GITHUB_REPOSITORY}"
  pw=$(docker image inspect --format '{{index .Config.Labels "dev.livingprooflabs.playwright.version"}}' "$candidate")
  test -n "$pw"
  if [[ "$arch" == amd64 ]]; then pw_amd64="$pw"; else pw_arm64="$pw"; fi
done

test "$pw_amd64" = "$pw_arm64"
playwright_version="$pw_amd64"

version_meta=$(mktemp)
trap 'rm -f "$version_meta"; docker logout ghcr.io >/dev/null 2>&1 || true' EXIT

node tools/browser-development/version.mjs \
  --image-repo "$image_repo" \
  --playwright-version "$playwright_version" \
  --floor-file tools/browser-development/version-floor.txt \
  --github-output "$version_meta"

image_version=$(sed -n 's/^version=//p' "$version_meta")
package_exists=$(sed -n 's/^package-exists=//p' "$version_meta")
[[ $image_version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || {
  echo "Invalid computed image version: $image_version" >&2
  exit 1
}

require_absent() {
  local ref=$1 error
  error=$(mktemp)
  if docker buildx imagetools inspect "$ref" > /dev/null 2> "$error"; then
    echo "Refusing to overwrite $ref" >&2
    rm -f "$error"
    return 1
  fi
  if grep -Eiq 'manifest unknown|no such manifest|manifest.*not found|:[[:space:]]*not found$' "$error"; then
    rm -f "$error"
    return 0
  fi
  if [[ "$package_exists" == false ]] && grep -Eiq 'denied|forbidden|name unknown|not found' "$error"; then
    rm -f "$error"
    return 0
  fi
  cat "$error" >&2
  rm -f "$error"
  return 1
}

printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
for suffix in '' -amd64 -arm64; do
  require_absent "${image}:${image_version}${suffix}"
done

for arch in amd64 arm64; do
  docker tag "browser-development-candidate:${GITHUB_SHA}-${arch}" "${image}:${image_version}-${arch}"
  docker push "${image}:${image_version}-${arch}"
done

docker buildx imagetools create -t "${image}:${image_version}" \
  "${image}:${image_version}-amd64" \
  "${image}:${image_version}-arm64"

mkdir -p artifacts
docker buildx imagetools inspect "${image}:${image_version}" --format '{{json .Manifest}}' > artifacts/browser-development-index.json
for arch in amd64 arm64; do
  docker buildx imagetools inspect "${image}:${image_version}-${arch}" --format '{{json .Manifest}}' > "artifacts/browser-development-${arch}.json"
done

node tools/browser-development/record-index.mjs "$image" "$image_version" "$GITHUB_SHA"
(cd artifacts && sha256sum browser-development-image.json > SHA256SUMS)

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  reference=$(node -e "console.log(JSON.parse(require('node:fs').readFileSync('artifacts/browser-development-image.json', 'utf8')).reference)")
  digest=$(node -e "console.log(JSON.parse(require('node:fs').readFileSync('artifacts/browser-development-image.json', 'utf8')).digest)")
  {
    echo "version=${image_version}"
    echo "digest=${digest}"
    echo "reference=${reference}"
  } >> "$GITHUB_OUTPUT"
fi

cat artifacts/browser-development-notes.md >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
