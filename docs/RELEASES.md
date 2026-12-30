# Connie release workflow

One version gets one branch, one PR to main and one protected deployment. Put the changes for a version together as ordinary commits. Keep the review, migrations and release notes on that PR. Merge only after release approval.

## Current transition

Scanny 0.2.5 is main commit `883fd230869a79d01bdf660f5dd50479a1d964e3`. Connie 1.0.0 continues [PR #60](https://github.com/scanny-cash/scanny/pull/60) on its existing `release/beta-0.2.6` branch to preserve its review history. That name is accepted only for the 0.2.5 to 1.0.0 transition. The root package version determines the artifact version. Service names, public URLs, bot identities, credentials and API routes remain unchanged.

## Start the next version

Use a clean checkout at the latest reviewed main. For example, after 1.0.0 reaches main, start a patch like this.

```sh
git switch main
git pull --ff-only origin main
pnpm release:start 1.0.1
pnpm release:check
git add package.json
git commit -m 'Start Connie 1.0.1'
git push -u origin HEAD
gh pr create --draft --base main --title "Connie 1.0.1" --body-file .github/pull_request_template.md
```

The start command creates only a local `release/v1.0.1` branch and updates the root `version` and `release.from`. It checks for outstanding remote release branches and refuses reused or older versions. To resume an open release, check out its branch and push new commits there. Use patch versions for fixes, minor versions for compatible additions and major versions for breaking changes. Keep library versions independent.

Open the draft early so GitHub tests each subsequent push. Incorporate dependency updates and fixes into the version PR. Standalone feature and dependency branches cannot pass the required release branch check against main. Keep security updates timely by preparing a patch version when needed.

## Verify

- `pnpm release:check` compares the version and migrations with local `origin/main`. Fetch main first. Do not edit previously released SQL. Append the next numbered migration and register it in `lib/db/scripts/roles-release.mjs` with any new table names. Extend the upgrade fixture when adding data that must survive replay.
- `pnpm release:verify` runs on a clean committed checkout with the Node version pinned in Dockerfile, pnpm from package.json, Bash and local PostgreSQL 18 binaries. Set `PGBIN` if `pg_config` is unavailable. Run as a non-root user. It uses a private disposable cluster on loopback, ignores the supplied database URL, and stops the cluster on exit. No production credentials are needed.
- GitHub runs the required **Typecheck, Build & Unit Tests** check on the proposed merge. It validates the version, checks generated clients, runs tests, rehearses migration and replay from the older scanner, Scanny 0.2.5 and the previous release, then builds and boots the Docker image without live workers. A newer PR commit cancels obsolete PR checks. Main deployments remain serialized.
- Resolve findings on the same branch. Check the exact head again and update the PR notes before marking ready. Use a normal merge commit to retain ancestry.

## Release and recovery

Main rebuilds and packages the exact merge commit. Only an authorized reviewer may approve the protected production job. Compare the job summary and production `/version.json` fields (product, version, from, revision) against the intended release. Confirm `/release.txt` equals the same full SHA. Versions before Connie only have the SHA marker. A green PR or merged main alone does not establish production status.

If a rollout fails, inspect the deployment ID and live marker before retrying. Follow [the Railway recovery procedure](RAILWAY.md#verification-and-rollback). Keep additive data intact. For a forward fix, start the next patch using the same process. Never redeploy an old workflow or overwrite branch history.
