#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

expected_playwright="${EXPECTED_PLAYWRIGHT_VERSION:-}"

python3 --version
git --version
curl --version >/dev/null

node_ver="$(node --version)"
echo "node: $node_ver"
[[ "$node_ver" =~ ^v24\. ]] || {
  echo "Expected Node.js 24.x, got: $node_ver" >&2
  exit 1
}
npm --version

uv_ver="$(uv --version)"
echo "uv: $uv_ver"
[[ "$uv_ver" =~ ^uv\  ]] || {
  echo "Unexpected uv --version output: $uv_ver" >&2
  exit 1
}

task_ver="$(task --version)"
echo "task: $task_ver"
test -n "$task_ver"

docker_info="${PLAYWRIGHT_BROWSERS_PATH:-/ms-playwright}/.docker-info"
test -f "$docker_info"
driver_version="$(node -e "const info = JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8')); if (!info.driverVersion) process.exit(1); process.stdout.write(info.driverVersion);" "$docker_info")"
echo "playwright driverVersion: $driver_version"
if [[ -n "$expected_playwright" && "$driver_version" != "$expected_playwright" ]]; then
  echo "Expected Playwright driverVersion $expected_playwright, got $driver_version" >&2
  exit 1
fi

browsers_dir="${PLAYWRIGHT_BROWSERS_PATH:-/ms-playwright}"
headless_bin="$(find "$browsers_dir" -maxdepth 3 -type f -name 'chrome-headless-shell' | head -n 1 || true)"
chrome_bin="$(find "$browsers_dir" -maxdepth 3 -type f -name 'chrome' | head -n 1 || true)"
browser_bin="${headless_bin:-$chrome_bin}"
if [[ -z "$browser_bin" || ! -x "$browser_bin" ]]; then
  echo "Could not find executable Chromium binary under $browsers_dir" >&2
  exit 1
fi

echo "Running headless Chromium smoke test with $browser_bin"
dom_out="$("$browser_bin" --headless --no-sandbox --disable-gpu --dump-dom 'data:text/html,<title>smoke</title><h1>browser-development-ok</h1>' 2>/dev/null || true)"
if [[ "$dom_out" != *"browser-development-ok"* ]]; then
  echo "Headless Chromium did not render expected DOM: $dom_out" >&2
  exit 1
fi

echo "browser-development smoke test passed"
