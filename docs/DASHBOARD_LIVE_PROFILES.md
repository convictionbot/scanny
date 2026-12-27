# Live dashboard and caller profile links

Team-only existing caller details are linked by their exact stored group-profile ID. Feed entries expose the already-joined profile ID when one exists. Missing IDs remain plain text, with no display-name matching. The group profile IDs are not global caller IDs: a multi-group Caller P&L row displays each known profile separately. Neither viewer access nor API authorization changed.

The team activity ribbon displays the newest three already-returned callouts, not synthetic events or trade/payout confirmations. It uses the same existing 30-second overview refresh, no additional automatic endpoint or market-provider calls. Its seconds ticker is local, and it marks an errored or expired (over 75 seconds) snapshot as stale. Reduced-motion styling remains active. Links to callouts and review actions route through the same gated dashboard.

Selecting an admin group profile binds manual-action history to the global caller ID from the loaded exact profile and displays only actions associated with that group's actual returned calls. If the identity cannot be confirmed, history is unavailable; it must never use the group-profile ID as a global caller ID. Existing manual-action writes are additionally bound to the selected profile's calls. No payout, trading or certification policy changes.

Community-scoped end-user caller profiles are not exposed by this PR; a separate backend read boundary is required before linking those screens across roles.
