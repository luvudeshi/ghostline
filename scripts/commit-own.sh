#!/usr/bin/env bash
# Usage: scripts/commit-own.sh "message" path1 [path2 ...]
# Commits ONLY the given paths and pushes, retrying around concurrent git use by parallel agents.
set -u
msg="$1"; shift
for i in $(seq 1 20); do
  if git add -- "$@" 2>/dev/null && git commit -q -m "$msg" -- "$@" 2>/dev/null; then break; fi
  git diff --cached --quiet -- "$@" && git diff --quiet -- "$@" && { echo "nothing to commit"; break; }
  sleep $((RANDOM % 3 + 1))
done
for i in $(seq 1 20); do
  git push -q origin HEAD 2>/dev/null && { echo "pushed: $msg"; exit 0; }
  git pull -q --rebase --autostash origin "$(git branch --show-current)" 2>/dev/null
  sleep $((RANDOM % 3 + 1))
done
echo "push failed (will be retried by integrator)"; exit 0
