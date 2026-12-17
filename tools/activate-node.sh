#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Source this file to opt into this checkout's Node runtime for the current shell.
root=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
node=$(find "$root/.tools" -maxdepth 3 -type f -path '*/bin/node' -print -quit 2>/dev/null || true)
if [ -n "$node" ]; then
  export PATH="$(dirname "$node"):$PATH"
  echo "Activated $(node --version) for this shell only."
elif command -v node >/dev/null 2>&1 && [[ "$(node --version)" =~ ^v2[24]\. ]]; then
  echo "Using $(node --version) from PATH."
else
  echo 'Node 22/24 is not installed. Run: bash tools/setup.sh' >&2
  return 69 2>/dev/null || exit 69
fi
