# Prospective call-entry provenance

A Submit action takes a new price snapshot; preview/refresh/display remains unchanged. A usable
positive price and liquidity may be shown and recorded even when a provider has only fully diluted
valuation (FDV), not independently reported market cap. FDV is never relabeled as market cap.

For fresh Submit only, when GeckoTerminal gave a valid specific base-token pool, a usable positive
quote and a known non-curve DEX but no actual market cap, an optional direct pool-address lookup
may improve evidence. The same provider's direct pool response must report the exact original pool
ID/address, same base mint and DEX, finite positive base price, reserve and separate positive
market_cap_usd. Use pricing, reserve, valuation and activity exclusively from that response, never
blend them with the earlier quote. Only display metadata may be carried over. A quote-side cap,
missing/mismatched/retired pool, ambiguous duplicate, null market cap, request failure, cooldown,
or expired deadline preserves the original FDV/unknown quote. The direct pool endpoint can also
legitimately return null cap; this is expected and remains blocked, not a reason to relax eligibility.

To avoid adding load to the scanner, the optional direct lane permits one batch per transport per
15 seconds and never queues or retries. An absolute four-second deadline is checked before actual
dispatch and after receipt; a late response cannot replace the original. Existing provider
cooldown, primary batch and fallback behavior remain unchanged.

## Jupiter token reference is not a pool-specific price

Jupiter Tokens search returns token-level usdPrice/liquidity/mcap; graduatedPool is a reported
migration/identity field, not explicit proof those metrics were measured from that pool. It remains
available through the existing provider fallback for token display and diagnostics. It is **not**
an optional pool-evidence upgrade. Future matching Jupiter token-reference checkpoints are
tagged unbound_token_quote, not verified; they cannot create new verified market-cap peaks
through either the horizon tracker or scan-peak reconciliation. No existing historical records are
rewritten. Existing Gecko exact source/pool and actual market cap requirements remain intact.
No newly accepted quote guarantees executable fills or market-cap accuracy. Independent executable
quotes are required for trading-performance research.

Official references: [CoinGecko Multiple Pools Data](https://docs.coingecko.com/reference/pools-addresses),
[CoinGecko Specific Pool Data](https://docs.coingecko.com/reference/pool-address),
[Jupiter Token Information](https://developers.jup.ag/docs/tokens/token-information).
