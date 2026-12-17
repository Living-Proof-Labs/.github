#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
task=$(find "$root/.tools" -maxdepth 3 -type f -name task -print -quit 2>/dev/null || true)
if [ -z "$task" ]; then
  task=$(command -v task || true)
fi
if [ -z "$task" ]; then
  echo 'Task is not installed. Install Task 3.54.0 or open the devcontainer.' >&2
  exit 69
fi
exec "$task" "$@"
