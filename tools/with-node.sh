#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
node=$(find "$root/.tools" -maxdepth 3 -type f -path '*/bin/node' -print -quit 2>/dev/null || true)
if [ -n "$node" ]; then
  export PATH="$(dirname "$node"):$PATH"
elif command -v node >/dev/null 2>&1 && [[ "$(node --version)" =~ ^v2[24]\. ]]; then
  :
else
  echo 'Node 22/24 is not installed. Run: bash tools/setup.sh' >&2
  exit 69
fi
exec "$@"
