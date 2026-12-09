#!/usr/bin/env bash
# Publishes the current HEAD tree to the public GitHub repo as ONE new commit on top of
# GitHub's main. Private history (Forgejo) is never pushed. Run from the repo root.
#   scripts/publish-github.sh <github-remote-name> "<commit message>"
set -euo pipefail
remote=${1:?remote name}; msg=${2:?commit message}
[ -z "$(git status --porcelain)" ] || { echo "working tree not clean" >&2; exit 1; }
tree=$(git rev-parse 'HEAD^{tree}')
git fetch -q "$remote" 2>/dev/null || true
if parent=$(git rev-parse -q --verify "$remote/main" 2>/dev/null); then
  [ "$(git rev-parse "$parent^{tree}")" != "$tree" ] || { echo "GitHub main already has this tree"; exit 0; }
  commit=$(git commit-tree "$tree" -p "$parent" -m "$msg")
else
  commit=$(git commit-tree "$tree" -m "$msg")
fi
git push "$remote" "$commit:refs/heads/main"
echo "pushed $commit"
