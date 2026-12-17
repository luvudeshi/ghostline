#!/usr/bin/env bash
# Convenience wrapper: tools/eval.sh [--only pass-tile] [--model claude-sonnet-5-5] [--concurrency 3]
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node --import "$here/shims/register.mjs" "$here/eval.mjs" "$@"
