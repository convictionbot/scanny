# `/conditions` public market snapshot

In Discord or Telegram, use `/conditions` or `/conditions solana` (`sol` also works in typed commands). Discord offers the optional chain choice. The command is public market context, not a scan, a caller record, a trade, a price prediction or a recommendation. No user identity, private wallet data, provider key, database record or trading signal is needed. Discord and Telegram use the same executor and process-local cache. Installed Discord guilds reconcile the new command through the existing read-before-create command registry; existing `/ticket` and unrelated commands are not changed. Telegram includes it in group and private menus.

Only Solana is enabled. Chain definitions and the cache are chain-scoped and allowlisted. To support another chain later, explicitly add and verify all four source identifiers, mapping semantics and command choice; unknown chains are rejected before fetching anything. Never interpolate an arbitrary user-provided chain or URL into a provider route.

## Data and interpretation

Public no-key DefiLlama endpoints:

- `https://coins.llama.fi/prices/current/coingecko:solana`: native SOL/USD price and provider quote timestamp. The command does not claim native price change without a verified historical price series.
- `https://api.llama.fi/overview/dexs/solana?excludeTotalDataChart=false&excludeTotalDataChartBreakdown=true`: DEX daily volume from `totalDataChart` only. Today's UTC bucket is excluded even if the provider also reports a rolling `total24h`. The latest **completed UTC day** is compared with exactly one prior calendar day, and the sum of seven consecutive completed days with the sum of the seven days before them. Missing, invalid or duplicate dates are not interpolated, so unavailable comparisons are explicitly marked. Reported daily DEX volume is not a live/tick observation.
- `https://api.llama.fi/v2/historicalChainTvl/Solana`: latest valid completed-day-dated chain TVL snapshot, previous-calendar-day and seven-days-earlier point changes when exact dates exist.
- `https://stablecoins.llama.fi/stablecoincharts/Solana`: latest valid completed-day-dated `totalCirculatingUSD.peggedUSD` snapshot, prior-day and seven-days-earlier point changes. Other peg currencies are excluded; never substitute missing metrics with zero.

Every metric identifies its provider/source timestamp or UTC date and the actual provider read time. Missing data is `Unavailable`. A native price quote over one hour old, an older-than-yesterday daily snapshot, or a previous result following a failed refresh is labelled `STALE`. Cached fallbacks expire six hours after their last successful provider read; an old data date may still be shown as stale if the provider returns it as its latest source observation. No total-volume field that lacks an explicit date is treated as a completed calendar day.

## Capacity and failure handling

Successful rows are cached 30 minutes per allowlisted chain/endpoint, per process. Simultaneous requests for the same chain share one pending refresh. Independent rows refresh only when due. Each request has a four-second fetch/body timeout, a two-MiB decoded-body limit, no redirects, bounded daily row count and no automatic retries. On a failure, the affected row is retried no earlier than five minutes on a later user request; HTTP 429 honors a longer numeric/date `Retry-After` across that origin. Other origins remain independent; parallel outstanding requests cannot be retroactively canceled. No background polling is introduced.

Four first-time requests are made for the full snapshot; within the 30-minute success TTL subsequent requests make none. Actual provider quota or uptime is not guaranteed. Across multiple replicas the cache is not global. Operational verification after authorized release: confirm Discord/Telegram menus and typed responses, source ages and partial labels, and inspect provider rate/latency without increasing polling frequency. Local tests use fake HTTP responses and do not invoke real bot or market endpoints. No product version bump or deployment is part of this feature PR.
