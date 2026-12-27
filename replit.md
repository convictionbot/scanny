# Scanny Solana Caller Feed

A Solana Discord and Telegram scanner bot with a live caller feed, caller performance analytics, an all-time 10-call / 60% eligibility gate where a hit requires a 1.5x market-cap peak from entry, automatic certification and manual review, monetization welcome cards, private payout-wallet instructions, and manual payment-card delivery. The app does not execute buys or use simulated vault accounting.

## User-facing copy

- Use Scanny as the sole product name across bot commands, embeds, dashboard copy, and documentation. Do not attribute the experience to other bots.

## Manual monetization exceptions

- Admins can explicitly monetize any existing non-monetized caller profile by exception, bypassing the automated thresholds for that caller in that group only. This does not change anyone else's qualification rules.
- Require confirmation, record the approving admin principal and optional reason in the audit trail, and use the normal private welcome/public announcement delivery.

## Card sharing domain

- `scannycards.fun` (including `www`) is reserved for public PnL and earnings card previews and PNGs only. Never serve dashboard HTML, frontend assets, or unrelated APIs on that host.
- Production is one Railway service. See `docs/RAILWAY.md`. The API process serves the dashboard after `/api` and still 404s dashboard HTML, assets, and non-share APIs on the card host. `serve.mjs` is the local preview server only. The API allows only GET/HEAD signed PnL and earnings share routes on this domain.
- Public share URLs use the origin in `shared/cardDomainPolicy.mjs`; card-host isolation is a separate rule.
- The owner chose public-link previews for both card types. X drafts include a card link, not a native uploaded photo; X controls preview rendering.
- Bot share buttons use short, random-capability `/api/share/{pnl|earnings}/{token}/x` redirects stored in the database so Discord's 512-character button URL limit cannot break card delivery. Redirects allow only X's draft endpoint and never point to the admin site.
- `scanny.cash` is the dashboard. Wallet sign-in proves a viewer identity; backend admin/support is Discord application-team only. Owners manage only their own communities. Personal positions are read-only and bound to the verified wallet/social identity; Telegram `/positions` is private-chat-only.

## Run & Operate

- Production: `docs/RAILWAY.md`. One linux/amd64 image, start command `node artifacts/api-server/dist/index.mjs`, image `NODE_ENV=production`, listen on Railway `PORT`. Dashboard host and `scannycards.fun` (including `www`) point at that same service with `targetPort` equal to `PORT`.
- Live Discord/Telegram consumers and the treasury watcher start only with `NODE_ENV=production`. Development serves the preview API without consuming live messages or watching payments, even when live credentials are present. Never run a second production-mode process using the same bot credentials.

- `pnpm --filter @workspace/api-server run dev` — API server & Discord bot (port 8080)
- `pnpm --filter @workspace/scanner-dashboard run dev` — Web dashboard (Vite React)
- `pnpm --filter @workspace/api-server exec vitest run` — Automated scanner, certification, wallet, and manual payment-card tests
- CI uses real disposable PostgreSQL, regenerated contracts, auto-discovered tests and a booted production image. Releases use the verified source artifact and the scoped pre-deploy migration. Never upload a dirty worktree or synchronize the entire production schema. See `docs/RAILWAY.md`.
- Required launch configuration includes `DATABASE_URL`, `PORT`, `SESSION_SECRET` and matching Discord credentials/callback for `scanny.cash`. Wallet allowlists do not grant backend admin.
- Optional env: `DISCORD_BOT_TOKEN` and `TELEGRAM_BOT_TOKEN` — Connect the bots to their live channels; bots are offline when their token is absent. `SOLANA_RPC_URL` — Custom Solana RPC endpoint (defaults to public mainnet-beta RPC); `WEBACY_API_KEY` — Webacy / dd.xyz trading-lite metrics (holders, snipers, bundlers, dev %). `SOLANA_TRACKER_API_KEY` is unused for scans (optional for PnL chart history only). Card previews use the dedicated domain, not `SCANNY_PUBLIC_URL`.

## Where things live

- `lib/db/src/schema/index.ts` — PostgreSQL tables for callers, scans, calls, theses, certification, legacy vault accounting, and idempotent treasury-payment notifications. Legacy vault tables remain unused; no destructive schema drop was applied.
- `artifacts/api-server/src/services/solanaScanner.ts` — Live Solana scanner (GeckoTerminal, RugCheck, Solana RPC, Webacy) and Discord embed builder
- `artifacts/api-server/src/services/certificationEngine.ts` — all-time 10-call / ≥60% hit-rate gate; each hit requires a ≥1.5x market-cap peak from entry
- `artifacts/api-server/src/services/monetizationCard.ts` and `certificationNotifications.ts` — monetization welcome card and private Discord/Telegram delivery after admin approval
- `artifacts/api-server/src/services/treasuryPaymentWatcher.ts` — finalized treasury SOL/USDC/USDT transfer monitoring, payout-wallet matching, and retry-safe private earnings-card delivery
- `artifacts/api-server/src/services/discordBot.ts` — Live `discord.js` bot commands (`/scan`, `/pnl`, `/status`, `/wallet`, `/treasury`, `/help`, `/commands`), auto-CA detection, thesis submission buttons, and private payout-wallet replies; scans create previews and only the sender can confirm a fresh entry using Submit
- `artifacts/api-server/src/services/callSubmission.ts` — Discord and Telegram preview identity, transactional submission, 120-second caller cooldown, first-call serialization and durable signal enqueue. Preview scans stay separate from scored entry data.
- `artifacts/api-server/src/routes/admin.ts` — One-time Solana sign-in challenges, caller review data, scan snapshots, and certification history
- `artifacts/api-server/src/services/adminWalletAuth.ts` — verified wallet and Discord session roles, origin checks, and HttpOnly admin sessions
- `artifacts/api-server/src/routes/scanner.ts` — Express 5 REST API for the live callout feed, overview, caller leaderboard, protected caller review and certification, and manual payment-card delivery
- `artifacts/scanner-dashboard/src/AdminPanel.tsx` — Discord-team-gated Caller Admin panel for eligibility review, call history, scan risk, manual payment cards, and certification audit records
- `artifacts/scanner-dashboard/` — Previewable React + Tailwind caller feed, leaderboard, and admin dashboard
