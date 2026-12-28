#!/usr/bin/env bash
# Build and rehearse the committed version with an isolated, throwaway Postgres.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
[[ -z $(git status --porcelain) ]] || { echo "Commit changes before verifying the Git archive." >&2; exit 1; }
pnpm release:check
pgbin=${PGBIN:-$(pg_config --bindir)}
[[ -x "$pgbin/initdb" && -x "$pgbin/pg_ctl" ]] || { echo "Set PGBIN to the PostgreSQL 18 bin directory." >&2; exit 1; }
export TZ=UTC
tmp=$(mktemp -d)
started=false
cleanup() {
  if [[ $started == true ]]; then "$pgbin/pg_ctl" -D "$tmp/db" -m fast -w stop || return; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
unset DATABASE_URL PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGOPTIONS
pnpm install --frozen-lockfile
pnpm --filter @workspace/api-spec run codegen
[[ -z $(git status --porcelain --untracked-files=all -- lib/api-client-react/src/generated lib/api-zod/src/generated) ]] || { echo "Commit regenerated contracts." >&2; exit 1; }
export GITHUB_SHA=$(git rev-parse HEAD)
export RELEASE_BASELINE=$(git ls-tree --name-only origin/main:lib/db/migrations | grep -c '\.sql$')
port=$(node -e 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port); s.close()})')
node -e 'console.log(require("node:crypto").randomUUID())' > "$tmp/password"
"$pgbin/initdb" -D "$tmp/db" -U scanny_ci --no-locale -E UTF8 --auth-local=trust --auth-host=scram-sha-256 --pwfile="$tmp/password"
"$pgbin/pg_ctl" -D "$tmp/db" -o "-h 127.0.0.1 -p $port -k '$tmp' -c timezone=UTC" -l "$tmp/server.log" -w start
started=true
export DATABASE_URL="postgresql://scanny_ci:$(cat "$tmp/password")@127.0.0.1:$port/scanny_ci"
node -e 'const {Client}=require("./lib/db/node_modules/pg"); const client=new Client({connectionString:process.env.DATABASE_URL.replace(/scanny_ci$/, "postgres")}); client.connect().then(()=>client.query("CREATE DATABASE scanny_ci")).then(()=>client.end())'
node --test scripts/ci/*.test.mjs
PORT=4310 BASE_PATH=/ pnpm run build
pnpm --filter @workspace/scanner-dashboard test
pnpm --filter @workspace/db run push
node lib/db/scripts/roles-release.mjs verify "$tmp/schema.json"
pnpm --filter @workspace/api-server run test:ci
(cd public-preview && pnpm --ignore-workspace install --frozen-lockfile && pnpm test)
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" && -z $(git status --porcelain) ]] || { echo "Checkout changed during verification." >&2; exit 1; }
bash scripts/ci/package-release.sh "$GITHUB_SHA" "$tmp/schema.json" "$tmp/release.tgz"
node .github/scripts/check-release-upgrade.mjs "$tmp/release.tgz"
echo "Local checks passed at $GITHUB_SHA. GitHub CI also boots the packaged Docker image."
