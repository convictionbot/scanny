#!/usr/bin/env bash
# Package Git objects, never the index, working directory, .env, or sibling worktrees.
set -euo pipefail
sha=${1:?expected full commit SHA}; schema=${2:?expected tested schema}; out=${3:?output archive}
reject() { printf '%s\n' "$1" >&2; exit 1; }
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || reject 'Expected a full Git object ID'
kind=$(git cat-file -t "$sha")
# A local no-commit rehearsal may supply an immutable tree from a temporary index.
# GitHub production packaging must always use the event's exact commit object.
if [[ ${GITHUB_ACTIONS:-false} == true ]]; then
  [[ "$kind" == commit && "$sha" == "${GITHUB_SHA:?}" ]] || reject 'Refusing to package anything except the event commit'
else
  [[ "$kind" == commit || "$kind" == tree ]] || reject 'Expected a commit or local rehearsal tree'
fi
[[ -s "$schema" && ! -e "$out" ]] || reject 'Missing schema or output archive already exists'
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
git archive "$sha" -- Dockerfile .dockerignore package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.base.json artifacts lib scripts shared | tar -x -C "$tmp"
# Packaging-only files: never accept an existing, source-supplied revision/schema stamp.
set -C
printf '%s\n' "$sha" > "$tmp/artifacts/scanner-dashboard/public/release.txt"
(cd "$tmp" && node scripts/ci/version.mjs stamp "$sha") > "$tmp/artifacts/scanner-dashboard/public/version.json"
cat "$schema" > "$tmp/lib/db/scripts/roles-schema.json"
cp "$tmp/scripts/ci/railway-api.json" "$tmp/railway.json"
tar -czf "$out" -C "$tmp" .
