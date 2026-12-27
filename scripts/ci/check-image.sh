#!/usr/bin/env bash
set -euo pipefail
archive=${1:?release archive}; sha=${2:?revision}
tmp=$(mktemp -d); cid=''; tag="scanny-ci:${sha}-$$"
cleanup() { if [[ -n "$cid" ]]; then docker rm -f "$cid" >/dev/null; fi; docker image rm "$tag" >/dev/null 2>&1 || :; rm -rf "$tmp"; }
trap cleanup EXIT
tar -xzf "$archive" -C "$tmp"
docker build --platform linux/amd64 --tag "$tag" "$tmp"
# No real DB, bot tokens, RPC keys or production workers. OAuth here checks redirect construction only.
cid=$(docker run -d --platform linux/amd64 -p 127.0.0.1::8080 -e NODE_ENV=test -e PORT=8080 \
  -e DATABASE_URL=postgresql://test:test@127.0.0.1:1/test -e SESSION_SECRET=ci-image-only-not-a-production-secret \
  -e ADMIN_ALLOWED_ORIGINS=https://scanny.cash,https://scannybot.fun -e ADMIN_DISCORD_TEAM_ORIGIN=https://scannybot.fun -e ADMIN_VAULT_ONLY=true \
  -e DISCORD_CLIENT_ID=100000000000000001 -e DISCORD_CLIENT_SECRET=ci-only -e DISCORD_BOT_TOKEN=ci-only "$tag")
origin="http://$(docker port "$cid" 8080/tcp)"
node "$tmp/scripts/ci/smoke.mjs" "$origin" "$sha" || { docker logs --tail 20 "$cid"; exit 1; }
