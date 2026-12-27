-- No backfill. Earlier observations do not establish pool or valuation basis.
BEGIN;
ALTER TABLE call_outcome_snapshots
  ADD COLUMN IF NOT EXISTS source text,
  ADD COLUMN IF NOT EXISTS pair_address text,
  ADD COLUMN IF NOT EXISTS market_cap_basis text,
  ADD COLUMN IF NOT EXISTS quote_quality text;
ALTER TABLE call_peak_observations
  ADD COLUMN IF NOT EXISTS source text,
  ADD COLUMN IF NOT EXISTS pair_address text,
  ADD COLUMN IF NOT EXISTS market_cap_basis text,
  ADD COLUMN IF NOT EXISTS quote_quality text;
COMMIT;
