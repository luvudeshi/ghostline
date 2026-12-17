#!/usr/bin/env bash
# Convenience wrapper: tools/verify-local.sh --before b.jpg --after a.jpg --summary "..." [...]
# Paths are resolved against the directory you call it from.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node --import "$here/shims/register.mjs" "$here/verify-local.mjs" "$@"
