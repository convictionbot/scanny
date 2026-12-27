# Scanny API and dashboard on Railway

`scanny.cash` is the dashboard. Its apex and `www` are attached to Railway `api:8080`, alongside the legacy `scannybot.fun` aliases. `scannycards.fun` and its `www` are **card-only** hosts: the dashboard, static assets and health endpoint must not be exposed there. Do not change DNS to release code. The public share-link origin is defined in `shared/cardDomainPolicy.mjs`, separately from the card-host restriction.

## Production approval and retries

The protected [GitHub Actions workflow](https://github.com/scanny-cash/scanny/actions/workflows/ci-deploy.yml) is the only production uploader. Leave native GitHub deployment disabled on Railway. A raw checkout lacks the packaged revision, tested schema and generated Railway configuration. Enabling a second branch trigger can start an unreviewed build before GitHub finishes the protected job.

Approve the run for the reviewed head of `main` after its checks pass. The job holds the `railway-production` lock through verification. It checks the head again before upload, records the Railway deployment ID and waits for that ID to succeed. It checks the migration log for that deployment and runs the same live smoke checks on a retry, even if the SHA is already live. A later push requires its own review.

If the job fails, compare the deployment ID in the job summary with Railway and check the live revision before retrying. For an ambiguous upload or an unknown pending build, inspect its status before taking further action. If only a card-host check failed after cutover, resolve that incident separately and recheck the current release. Never rerun a superseded workflow to restore an old revision.

## What is released

One glibc linux/amd64 Docker image serves the built Vite dashboard and Express API, and runs the production workers. Its entrypoint is `node artifacts/api-server/dist/index.mjs`. The Node version is pinned by tag and digest in the Dockerfile; CI reads it there. pnpm is pinned in the root `packageManager`; installs require the lockfile. Never start another production worker with live Discord/Telegram credentials for testing.

| Target | Identifier |
| --- | --- |
| Railway project `scanny` | `411bdb77-88bf-4374-bf43-7fd2c9c42825` |
| Environment `production` | `f3d7dcf8-f425-4341-8e1a-67a98962ed25` |
| Service `api` | `5dfae435-eb41-440e-8741-9cccc750676f` |
| Database `Postgres` | `1cf60d5b-c823-47da-8559-3693884a8750` |

The trader and training services are separate targets and are not released by this workflow.

## CI is the release boundary

- Pull requests, merge groups and `main` run the GitHub required check **Typecheck, Build & Unit Tests**. The original check name is intentional: branch protection uses it. A PR receives no production credentials and does not deploy.
- Checks regenerate OpenAPI outputs (including detection of unexpected untracked files), typecheck the workspace, build the API and dashboard, and run all discovered API tests against disposable PostgreSQL 18. Optional DB suites must actually run. The separately locked `public-preview` has its own build/tests.
- CI applies migrations 0003 through 0005 twice to a disposable database with historical outcome fixtures. It checks that earlier observations retain unknown provenance and compares the new columns, defaults, indexes and constraints against Drizzle.
- CI creates an allowlisted archive from the exact Git revision, adds its public revision stamp, the validated schema description, and API-only Railway configuration. CI builds and boots that archive as a linux/amd64 image with workers off, exercises the public and private boundaries, and only then publishes the archive for a main deployment. Untracked files and edits from a developer checkout cannot enter it.
- Production uses the protected GitHub `production` environment. Only a successful `main` push or a manual run on the **current** `main` can release. The job rejects a missing `RAILWAY_TOKEN`, a stale revision or mismatched artifact digest. It uploads the verified archive, not the deploy runner's checkout. Never use `railway up` from a development worktree.
- The pre-deploy command first checks the launch origin, required configuration and registered callback against the live Discord application. If any are wrong or unverifiable, it stops before writing to the database. It then runs the reviewed additive SQL transaction against the API's existing database, verifies the tested catalog before committing, and rejects the wrong Railway project, service or environment. It does **not** run `drizzle-kit push`, a whole-schema migration, or a destructive reset. Existing operator tables and earlier migrations must already be present. Roll back application code separately from additive tables.
- The production job verifies the public revision on `scanny.cash`, health JSON, dashboard/login bundles, anonymous rejection from protected endpoints and the Discord start/callback origin. Image CI exercises the card guard with both host headers. After deployment, a separate job checks HTTPS and the guard response on both legacy domains. A parked 404 fails this check. A legacy failure stays red and can be retried independently without uploading the app again. A 200 from an old deployment is not a pass. This smoke does not impersonate users: real Discord sign-in, wallet signatures and Telegram link redemption are separate acceptance checks. Telegram website sign-in is a separate viewer-only flow: the private bot replies with a second one-time code that must be entered in the original browser within five minutes. It does not create a wallet link.

## Call submission rollout

Before approving the release, verify that the API database contains the existing scanner tables, including `calls`, `token_scans`, `private_trader_signal_outbox`, `call_outcome_snapshots` and `call_peak_observations`. The migration role needs to create the preview table and indexes and add columns on both outcome tables. Check backup availability and schedule the rollout when short schema locks can be acquired. The release transaction has a five-second lock timeout.

The existing pre-deploy command runs these changes together, in order.

1. `0003_roles_positions.sql` establishes verified social links and community settings.
2. `0004_call_previews.sql` adds one durable preview per platform, group, channel and source event. Only new explicit submissions start the 120-second cooldown. Existing calls keep their original attribution.
3. `0005_outcome_provenance.sql` adds nullable source, pool, valuation basis and quote quality fields to both observation tables. Earlier rows retain unknown values. Do not infer or backfill evidence from a later quote.

Check the release in a test community with mocked providers and private signal delivery disabled. A pasted address should show a preview and no recorded call. Only its sender may submit. Confirm that a refresh adds no call and that a retry returns the previous result without a second event. Test across two groups and a verified Discord/Telegram link. Use the PostgreSQL suite for the exact 119-second rejection and 120-second acceptance boundaries.

The entry and cooldown use the stored submission time. A private v1 signal uses the selected provider's original request time for `calledAt` and the cutoff for prior observations. A missing request time or a quote older than 10 seconds at enqueue leaves the confirmed call and snapshot intact without a signal. A pre-click, invalid or future timestamp fails entry validation. The locked group profile must still be certified with a grant time at or before the quote for `certifiedAtCall` to be true. Retries preserve the decision timestamp, certification and call ID. A new transport signature cannot extend the execution window. Keep the receiver's independent age and eligibility checks enabled.

Keep the trader, payout settings and worker credentials unchanged. If an application rollback is needed, leave the additive schema and original observations in place. Older clients and bot code may resume automatic call recording, so verify the active bot version before reopening intake. Never replay previews as historical calls.

## Discord command visibility

The public scanner keeps its global command menu for server, bot-DM and user installs. On startup, when a new server installs Scanny and after a resumed connection, a separate serial queue reconciles the nine ordinary commands in each installed server's own registry: `display`, `scan`, `pnl`, `status`, `callstatus`, `wallet`, `treasury`, `help` and `commands`. It reads each guild before creating missing commands, patches only stale definitions with a verified exact ID, spaces writes, and confirms the registry afterward. There is no guild bulk overwrite, deletion or change to the separate ticket commands. Repeated startup against a current guild registry makes no guild command writes.

Review the `Verified Discord guild command registry` or incomplete/failure log for each guild and its verified IDs. An incomplete readback is not a successful registration. Startup work continues independently of the gateway listeners; a new guild arriving while the queue runs is deduplicated and processed in turn. The registry verifies the server-local IDs, not what every member can see. The Discord REST SDK handles its own rate limits and retry behavior. The reconciliation code adds no POST or PATCH retry of its own; a later pass reads the registry before attempting any further writes.

Before rollout, export the current per-guild command registry, including IDs and definitions, and retain the known global registry separately. If a rollback is required:

1. Revert or disable the guild reconciliation release first and verify the reconciler no longer runs, so it cannot recreate registrations during cleanup.
2. Export the current per-guild registry again and compare it with the before-state and the rollout's `created` IDs. Delete only exact guild-local command IDs that the rollout explicitly logged as newly created and that were absent before the rollout. Never delete preexisting commands, including `/ticket` or the guild-local `/callstatus` that was registered during the original test. Leave an ambiguous or unlogged creation untouched for review.
3. If the rollout patched a preexisting managed command, restore its original definition from the saved before-state using its exact existing ID. Do not replace the guild registry in bulk, change its unrelated command permissions, or delete or overwrite the global registrations.
4. Read back the guild and global registries and verify the server and bot-DM command pickers after rollback. A registry readback alone does not establish what an ordinary member can see.

For acceptance, open a normal member's Discord slash picker in a server and bot DM, compare the server-local IDs from `@Scanny help`, and check that server permissions still apply. Verify an already registered command keeps the same ID and an existing `/ticket` remains unaffected. Do not invoke a live scan or Submit just to smoke-test command discovery.

## Launch configuration and access

Set `DATABASE_URL` to the existing Railway Postgres and `PORT=8080`; set `SESSION_SECRET` (at least 32 characters). Configure matching `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, and `DISCORD_BOT_TOKEN`. Register **`https://scanny.cash/api/admin/auth/discord/callback`** and include `https://scanny.cash` in `ADMIN_ALLOWED_ORIGINS`. This is the only production dashboard and OAuth origin for all roles. An old `ADMIN_DISCORD_TEAM_ORIGIN` or additional origin in the environment cannot enable a second login. No legacy callback, DNS change, or separate admin site is needed. Existing Discord sessions must sign in again. Use Telegram's configured bot for personal linking and browser sign-in. No new Telegram credentials or portal settings are required. Do not print secret values when checking configuration.

Only verified Discord application-team sessions get backend admin/support. A signed Solana wallet or a Telegram sign-in gets viewer access, not operator access. Telegram sign-in exposes only its verified personal positions and own dashboard scan preferences; existing Discord/wallet community ownership is not inherited. A Discord owner manages only their own servers; a linked Telegram community belongs to its claimed principal. Personal positions require a verified social-wallet link; wallet sign-in alone permits Telegram enrollment, not access to position history, with private Telegram `/positions` and a separate team-only support endpoint. These routes do not sign trades or move funds. The legacy vault wallet must not confer admin access.

The public endpoints include health, the vault meter, narrowly scoped sign-in routes, and token-verified card previews. The team machine dataset and reward-recipient integrations have separate bearer checks; those credentials are not dashboard sessions. The landing Dashboard button marked “Soon” still leads to `/login`.

For CoinGecko Pro pool quotes and token links, set `COINGECKO_API_KEY` on the API service to `${{shared.COINGECKO_API_KEY}}` and apply the staged variables. Without it the scanner uses public GeckoTerminal. Keep the key server-side.

## Verification and rollback

Use Railway's read-only deployment status/logs for `api` and verify `https://scanny.cash/release.txt` against the approved revision after a release. Public health is `https://scanny.cash/api/healthz`. A valid HTTP response alone does not verify the version. If pre-deploy fails, inspect the mismatch and leave the current application running; never apply a force push to the DB. For an incident after cutover, restore the previously verified Railway deployment through the protected operator process. Do not remove additive tables as part of an application rollback. A workflow retry of an obsolete `main` revision is intentionally rejected.

## Optional caller reward notifications

The API can look up a caller's saved payout address and watch a second public address for finalized payments. Leave both settings unset to keep only the normal treasury watcher.

- Set `REWARD_PAYOUT_WALLET_ADDRESS` to the dedicated payer's public address, separate from the treasury. Keep all signing keys outside Scanny. Reserve this address for caller rewards because the watcher treats matching transfers as earnings.
- Set `REWARD_RECIPIENT_TOKEN` to a separate random secret of 32–256 printable, non-space ASCII characters. Share it only with the private payout operator. It allows only `GET /api/admin/trading/reward-recipient?callerId=<id>` with bearer authentication. Use a different token for dataset exports.
- The response contains the caller ID, wallet, payer and `watcherReady`. An unknown caller, revoked certification, conflicting registrations or a shared wallet yields a null wallet. Matching now also requires a verified wallet link for the same platform identity. A saved address alone cannot establish ownership. See the [caller rollout checks](#caller-rollout-checks).
- The first successful poll records the current chain position for that payer. Wait for `watcherReady` before sending. This flag indicates initialization only. Monitor watcher health separately. Later finalized payments feed the existing private earnings-card queue. Earlier transfers are skipped.

The API has no payout approval or signing route. Disabling the watcher does not cancel transactions already submitted.

## Caller standing

For certified callers, `/callstatus` requests the caller's current points and suspension flag from the private trader. The bot uses the existing HTTPS `PRIVATE_TRADER_WEBHOOK_URL` ending in `/signals` and signs a separate request to `/reward-standing`. No payout credentials or trade history are needed. Ledger calculations expire after 15 minutes. An unavailable or inconsistent response leaves the caller’s certification and recent calls visible without confirming monetization. Paper mode is labeled separately.

Discord replies are ephemeral. Telegram uses the originating group for call history and sends the result directly to the user. If the bot cannot open the DM, it posts only instructions to start a private conversation.

## Caller rollout checks

Before enabling verified scoring and wallet matching, compare the previous release with the candidate on the same protected database snapshot. Run [caller-rollout-check.sql](caller-rollout-check.sql) after applying the additive migrations to that copy. It runs in a read-only transaction and returns only totals. A timeout, missing table or partial response leaves the check incomplete.

1. Preserve the previous per-community qualification totals and statuses in the restricted release record. Compare them with the candidate's leaderboard at the same cutoff. The SQL totals identify groups of records to investigate. They cannot tell you an individual caller's prior score. Keep addresses, IDs and private records out of public logs.
2. Hits and misses enter rates only after the full 24-hour window. Individual hits may appear earlier. Older calls without comparable, verified observations can drop out of displayed totals. Preserve their original rows and existing certifications. Check the review count in `/status` or `/callstatus`. If old evidence warrants recovery, review the original timestamp, valuation, pool and provider before proposing a separately approved migration. Never use an unverified lifetime high as a verified observation.
3. Review any existing account aliases and historical ownership changes. A previous merge may have moved records to a surviving caller. The new code leaves those records in place and stops inferring control of another identity from a typed wallet. Reconcile affected cases privately using proof of control of both accounts. Never copy a verified link or transfer history based only on an alias.
4. Check for certified callers with missing links, mismatched requests or competing recipients. Give affected callers the [wallet instructions](../artifacts/scanner-dashboard/public/docs.html) before switching. A private `/wallet` request replaces the sender's registrations across that platform. A supported group update affects only that group. Neither action proves ownership. An unresolved registration leaves the recipient unavailable.
5. Reconcile finalized transfers against the authorized ledger around cutover. The notification watcher advances its cursor past unmatched transfers. Fixing a link later does not automatically recover a skipped announcement. Review unmatched receipts individually, preserve the transaction reference and avoid duplicate notifications or payments. A missing earnings card cannot establish whether money moved.

Record outstanding cases for review before release. When investigating a discrepancy, retain the last reviewed deployment, snapshot and existing evidence. A rollback of application code must preserve new records and additive schema.

Telegram sign-in adds the CREATE-only `0006_telegram_login.sql` migration (browser-bound hashed challenge, expiry, one-time redemption). Before release, verify the new route and migration in CI, then manually test a private bot DM, wrong-browser/expired code, and existing Discord/Solana sign-ins. Roll back the application without dropping the additive table.

### Public certified-call feed mirror (disabled by default)

The installed Discord server **owner**, not team staff, ordinary members or wallet-only accounts,
can manage the feed in Communities or use the guild-only Discord command: `/callfeed status`,
`/callfeed on channel:#channel`, `/callfeed off` (reception only), and `/callfeed share enabled:true|false`
(public source consent, separately). The command is guild-local and runtime owner-checked; it
never changes the global operator flag. Sharing public certified Submit events and receiving them are
separate opt-ins. Only future public guild text channel calls from opted-in owners are eligible;
DMs, ephemeral/role-private channels, threads, tickets, caller identities, internal strategy,
private wallets and the pre-existing team-only webhook are never syndicated. The receiving owner
selects one text channel where Scanny has view/send/embed permissions; "Off" stops reception.
The bot verifies ownership and permissions again before delivery; a change requires renewed consent.

Keep `MONETIZED_FEED_MIRROR_ENABLED` unset or false until this feature has been reviewed and tested;
the additive 0007 migration creates the opt-in settings and outbox without any backfill. The worker
is production-only and disabled by default; 100 destination cap, 5,000 pending cap, five-minute
message TTL, at most three attempts after explicit transient failures. A timeout or ambiguous
Discord acknowledgment is terminal/uncertain rather than blindly resending. Turning the flag off
and restarting the worker disables all new deliveries; leave stored consent and outbox records
intact for audit. Do not replay expired/uncertain events or repurpose the private webhook.
