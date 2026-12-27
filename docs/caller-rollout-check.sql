-- Run as a standalone script on a copy with additive migrations 0003-0005.
-- Use psql -X -v ON_ERROR_STOP=1 -f docs/caller-rollout-check.sql
-- Expect three summaries. A missing table, timeout or partial run is inconclusive.
-- These overlapping counts guide review only. They cannot reconstruct ownership,
-- past scoring, previous approvals or the identities behind shared addresses.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '30s';
SET LOCAL TIME ZONE 'UTC';
SET LOCAL search_path = pg_catalog, public, pg_temp;

-- Count direct pointers only. Never transfer history or verification across them.
SELECT count(*) AS legacy_aliases,
       count(DISTINCT parent.id) AS referenced_accounts,
       count(*) FILTER (WHERE parent.id IS NULL) AS dangling_aliases,
       count(*) FILTER (WHERE parent.account_id IS NOT NULL) AS chained_or_self_aliases
FROM callers a LEFT JOIN callers parent ON parent.id = a.account_id
WHERE a.account_id IS NOT NULL;

-- No preview is a proxy for historical calls. A legacy call can still score.
-- Match certificationEngine's verified evidence filters, never cached price highs.
-- Count each call once even if it has many observations. A below-threshold peak
-- alone cannot establish a miss. Young calls have a separate observation window.
WITH observations AS (
  SELECT s.call_id, s.source, s.pair_address, s.market_cap_basis, s.quote_quality,
         s.price_usd, s.market_cap_usd, s.captured_at AS observed_at, true AS checkpoint
  FROM call_outcome_snapshots s JOIN calls c ON c.id = s.call_id
  WHERE s.mint = c.mint AND s.pair_dead = false
    AND s.captured_at >= s.target_at AND s.target_at > c.called_at
    AND s.liquidity_usd > 0 AND s.liquidity_usd < 'Infinity'::float8
    AND s.return_multiple > 0 AND s.return_multiple < 'Infinity'::float8
  UNION ALL
  SELECT call_id, source, pair_address, market_cap_basis, quote_quality,
         price_usd, market_cap_usd, observed_at, false
  FROM call_peak_observations
), evidence AS (
  SELECT o.call_id, bool_or(o.checkpoint) AS priced, max(o.market_cap_usd) AS peak
  FROM observations o JOIN calls c ON c.id = o.call_id
  WHERE o.source IN ('jupiter','geckoterminal')
    AND o.pair_address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
    AND o.market_cap_basis = 'market_cap' AND o.quote_quality = 'verified'
    AND o.price_usd > 0 AND o.price_usd < 'Infinity'::float8
    AND o.market_cap_usd > 0 AND o.market_cap_usd < 'Infinity'::float8
    AND o.observed_at > c.called_at AND o.observed_at <= c.called_at + interval '24 hours'
    AND o.observed_at <= now()
  GROUP BY o.call_id
), history AS (
  SELECT c.caller_id, c.guild_id, p.call_id IS NULL AS legacy,
         c.called_at <= now() - interval '24 hours' AS mature,
         e.call_id IS NULL AS no_verified_evidence,
         (e.priced OR e.peak::numeric >= c.entry_market_cap_usd::numeric * 1.5)
         AND c.entry_price_usd > 0 AND c.entry_price_usd < 'Infinity'::float8
         AND c.entry_market_cap_usd > 0 AND c.entry_market_cap_usd < 'Infinity'::float8
         AND NOT EXISTS (
           SELECT 1 FROM token_scans t
           WHERE t.guild_id = c.guild_id AND t.mint = c.mint
             AND t.scanned_at BETWEEN c.called_at - interval '30 seconds' AND c.called_at
             AND t.raw_snapshot #>> '{_outcomeReview,callId}' = c.id::text
             AND t.raw_snapshot #>> '{_outcomeReview,reason}' IN ('retired_pool','conflicting_pools')
         ) AS resolved
  FROM calls c
  LEFT JOIN call_previews p ON p.call_id = c.id
  LEFT JOIN evidence e ON e.call_id = c.id
)
-- Profile units are distinct caller/group pairs in call history, even if the
-- profile row no longer exists. Excluded history need not imply a status change.
SELECT count(*) AS total_calls,
       count(*) FILTER (WHERE legacy) AS calls_without_preview,
       count(*) FILTER (WHERE no_verified_evidence) AS calls_without_verified_provenance,
       count(*) FILTER (WHERE legacy AND no_verified_evidence) AS calls_missing_both,
       count(*) FILTER (WHERE NOT mature) AS calls_still_in_window,
       count(*) FILTER (WHERE mature AND resolved IS NOT TRUE) AS excluded_mature_calls,
       count(*) FILTER (WHERE legacy AND mature AND resolved IS NOT TRUE) AS excluded_legacy_calls,
       count(DISTINCT (caller_id, guild_id)) FILTER (
         WHERE legacy AND mature AND resolved IS NOT TRUE
       ) AS profiles_with_excluded_history
FROM history;

-- Match treasuryPaymentWatcher's platform IDs and group override / DM fallback.
-- Certification comes from profiles when present, otherwise the legacy caller.
-- A matching request can still be blocked by a different saved address or
-- competing claimant. No key decoding, signature check or payout authorization.
WITH links AS (
  SELECT CASE provider WHEN 'telegram' THEN 'telegram:' || provider_user_id
                       ELSE provider_user_id END AS platform_id, wallet_address
  FROM user_wallet_links
  WHERE provider IN ('telegram','discord') AND provider_user_id ~ '^[1-9][0-9]*$'
    AND verified_at IS NOT NULL AND wallet_address <> ''
), identities AS (
  SELECT c.id, l.wallet_address,
         bool_or(coalesce(p.certification_status, c.certification_status) = 'certified') AS certified,
         bool_or(nullif(coalesce(p.payout_wallet, c.payout_wallet), '') IS NOT NULL) AS requested,
         bool_or(coalesce(p.payout_wallet, c.payout_wallet) = l.wallet_address) AS matched,
         bool_or(coalesce(p.certification_status, c.certification_status) = 'certified'
                 AND coalesce(p.payout_wallet, c.payout_wallet) = l.wallet_address) AS certified_match,
         least(nullif(c.payout_wallet, ''), min(nullif(p.payout_wallet, ''))) <>
         greatest(nullif(c.payout_wallet, ''), max(nullif(p.payout_wallet, ''))) AS conflicting
  FROM callers c
  LEFT JOIN caller_group_profiles p ON p.caller_id = c.id
  LEFT JOIN links l ON l.platform_id = c.discord_user_id
  GROUP BY c.id, l.wallet_address
)
-- Shared social links include non-callers. Competing requests include even
-- uncertified claimants. A shared wallet can legitimately span platforms.
SELECT count(*) FILTER (WHERE certified) AS certified_identities,
       count(*) FILTER (WHERE certified AND NOT requested) AS certified_without_request,
       count(*) FILTER (WHERE certified AND wallet_address IS NULL) AS certified_without_link,
       count(*) FILTER (WHERE certified AND certified_match IS NOT TRUE) AS certified_without_verified_request,
       count(*) FILTER (WHERE requested AND wallet_address IS NOT NULL
                        AND (matched IS NOT TRUE OR conflicting)) AS identities_with_request_link_mismatch,
       count(*) FILTER (WHERE conflicting) AS identities_with_conflicting_requests,
       count(*) FILTER (WHERE certified AND conflicting) AS certified_with_conflicting_requests,
       (SELECT count(*) FROM (
          SELECT 1 FROM links GROUP BY wallet_address HAVING count(*) > 1
       ) shared) AS shared_linked_addresses,
       (SELECT count(*) FROM (
          SELECT 1 FROM identities WHERE matched GROUP BY wallet_address HAVING count(*) > 1
       ) competing) AS addresses_with_multiple_matching_callers
FROM identities;
ROLLBACK;
