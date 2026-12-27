# W15 / W16: caller outcome and payout-address evidence

The Dec 27 UTC production read-only aggregate at release `afbf379` supplied by
the release coordinator showed 18 certified **group profiles** across 16 distinct
callers. Sixteen profiles had typed payout addresses; zero had matching verified
payout wallet identities. There were 15,496 outcome snapshots and 15,545 peak
observations with NULL quote quality, 14 unsupported-basis observations, zero
verified observations, and seven sender-confirmed submissions. These are the
observed baseline counts, not a statement of current live balances or performance.
The prior release retained all 18 certified profiles.

This change is presentation plus read-only metadata. It does not certify,
decertify, rewrite history, relabel quotes, add a payout route, alter any
recipient or ledger algorithm, execute a trade, or authorize funds.

- Counted calls require the existing complete 24-hour verified observation
  rules. Zero counted calls is a count, but the hit rate, scanner move and peaks
  are not measurable; display a dash rather than a 0% rate or 0× peak.
- Historical-review and unverified populations may overlap. Do not sum them.
  The status of a previously certified profile remains distinct from the
  current automated evidence assessment. Realized trade P&L and ledger points
  remain distinct from scanner observations and certification.
- Admin caller detail reports the read-only status of the displayed requested
  payout wallet against its **same platform identity**, requiring exact address
  equality and no conflicting account-level request for this view. A malformed
  identity or another account with the same typed wallet does not prove control.
  Missing, unverified, conflicting, and unavailable evidence are explicit.
  On unavailable or conflicting evidence, do not offer payout-oriented copying.
  The new status is not payment eligibility or approval; the existing treasury
  and separate human approval checks are untouched.
- Callers are directed to sign in as the identity that made the calls, link the
  wallet in Positions (and privately link Telegram if applicable), then request
  that exact address with /wallet in a private bot chat. Existing addresses
  need verification too. Never request secrets or a transfer.

The docs, privacy and EULA headers no longer show the exact
`scanny-shades-phone.webp` artwork. No legal copy or other artwork changed.
