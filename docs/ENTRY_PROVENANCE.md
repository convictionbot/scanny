# Prospective call-entry provenance

A Submit action takes a new price snapshot; preview/refresh/display remains unchanged. A usable
positive price and liquidity can be shown and recorded even if a provider has only fully diluted
valuation (FDV), not independently reported market cap. FDV must never be relabeled as market cap.

For a fresh submitted quote only, when GeckoTerminal provides a valid specific pool and a positive
quote but no real market cap, try the existing paced Jupiter Tokens search for that mint once.
Prefer the complete Jupiter quote only if it reports finite positive market cap, price and liquidity,
and a valid graduated pool **equal to the GeckoTerminal pool**. Preserve the selected provider's own
price, valuation, liquidity, risk-independent quote data and request timestamp; never combine fields
from the two providers. Ambiguous duplicate candidates, different/missing pools, FDV-only responses,
provider failures, queue expiry or cooldown leave the original usable quote intact and explicitly
unverified for market-cap outcomes. A successful GeckoTerminal response that omitted a retired or
missing pool is not backfilled by this optional path. Existing thrown-provider fallback remains.

Jupiter's documented keyless allowance is 30 requests/minute (0.5 RPS) and it supports batches of up to
100 mints; this patch preserves the existing conservative 2.1-second shared queue, 30-mint batches,
429 cooldown and keyless configuration. Optional evidence lookup expires if not dispatched within
2.5 seconds; an abandoned queue entry never issues a request. An already dispatched request uses
the existing 4.5-second transport timeout. No new paid provider/key requirement or historical data
migration is introduced.

The tracker still requires identical entry and horizon source/pool, actual market cap at both
timestamps, positive price/liquidity and existing horizon freshness checks. The new selection only
increases the opportunities for **future comparable evidence**; it creates no verified labels by
itself, does not guarantee execution or market-cap accuracy, and changes no eligibility threshold.
If future data remains unverified, retain diagnostics and investigate provider coverage.

Sources: [Jupiter Token Information](https://developers.jup.ag/docs/tokens/token-information),
[Jupiter Rate Limits](https://developers.jup.ag/docs/portal/rate-limits),
[CoinGecko pool documentation](https://docs.coingecko.com/demo/reference/pool-address).
