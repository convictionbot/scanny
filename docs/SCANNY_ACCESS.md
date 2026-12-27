# Scanny account access

## Moderation

Use a staff decision for deliberate abuse. Check distinct platform deliveries, timestamps and actions before deciding. A repeated delivery, a channel post or a historical refresh observation is insufficient evidence of intent. Throttling never bans anyone. No server membership, monetization, payout, reward, call or historical scan changes accompany a decision.

The team caller profile uses GET and same-origin POST `/api/admin/callers/:id/access`. Use the group profile ID from the existing caller detail route. Display **Ban from Scanny** or **Unban from Scanny** after a successful GET. Require confirmation describing the account-wide scope and a private reason. POST JSON `{"action":"ban","reason":"Reviewed repeated intentional spam"}` or use `unban` with an appeal decision. Reasons are trimmed and must contain 3–500 characters. Both responses have `banned` (boolean), `updatedAt` (ISO string or null) and `reason` (string or null). Handle 400 validation, 401 sign-in, 403 team/origin and 404 missing platform profile. Keep controls disabled on lookup failure. Show the returned state after writing. Keep reasons inside the team interface.

The audit log records each transition with server-resolved actor, target platform principal, reason and time. Repeating the same state is idempotent. A restriction follows the target across groups and applies to current verified social links. Removing a link ends inherited restrictions on the detached peer. Unbanning clears active restrictions across the current verified set. Names, legacy aliases and payout addresses do not establish links. Help, tickets, account history, payout setup and earned rewards remain available. Stored position history remains readable without live quotes. Requests already admitted can finish.

## Request policy for review

- PostgreSQL advisory locks serialize linked senders and same-mint decisions across replicas. No provider request runs under a lock. Missing policy storage stops new live scans.
- Rolling minute defaults are 10 reads per linked account, 3 reads per linked account and mint, and 20 reads per mint across accounts. A separate budget with the same limits protects fresh submissions after preview validation and existing cooldown checks. These are request limits. One scan can call multiple endpoints.
- Receipts use Discord interaction/message IDs or Telegram callback/chat-message IDs. Each accepted delivery consumes budget even on a provider failure. Cleanup removes up to 50 receipts older than a day per new admission. This ledger excludes previous scan history. Channel posts have a separate channel budget and cannot create submit previews. Anonymous Telegram group messages with `sender_chat` lack a trusted human delivery ID. Scans and live PnL from these messages fail closed. Use a personal account to request them.
- Both bots share in-flight reads per process by mint and mode. A 256-entry bound protects memory. Without Webacy, successful reads can be reused for three seconds. With Webacy enabled, settled enrichment reuse belongs to #53. Submit always loads its own fresh quote. Cards and attribution remain per request.

## Release plan

1. Before integrating #54, explicitly classify `/conditions`. Gate any user-triggered provider work with the same access and request checks, or document a deliberate utility exemption and its independent cost controls. The current patch does not cover that pending command.
2. Review limits against aggregate normal traffic, especially popular mints. Check concurrent clicks, duplicate deliveries, verified link changes, staff reversal and private appeal access in staging.
3. The packaged pre-deploy command applies 0008 and verifies its schema and indexes before new API instances start. Review together with #53 and retest freshness without changing that PR.
4. Ship the separate team profile control only after the API is available. Monitor denial rates, provider traffic, database latency and support appeals. If rollback is needed, disable the control and revert the API release. Retain both tables for audit and recovery. The previous API will no longer enforce restrictions.
