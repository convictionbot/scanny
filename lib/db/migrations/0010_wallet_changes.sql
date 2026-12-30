BEGIN;
CREATE TABLE IF NOT EXISTS "wallet_change_requests" (
  id serial PRIMARY KEY,
  provider text NOT NULL,
  subject text NOT NULL,
  previous text NOT NULL,
  replacement text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decision text,
  decided_at timestamptz,
  actor text,
  reason text
);
CREATE INDEX IF NOT EXISTS "wallet_change_account_idx" ON "wallet_change_requests" USING btree (provider, subject, id);
CREATE INDEX IF NOT EXISTS "wallet_change_queue_idx" ON "wallet_change_requests" USING btree (decision, requested_at);
COMMIT;
