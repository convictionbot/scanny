-- Additive opt-in configuration and destination-scoped public quote queue.
BEGIN;
CREATE TABLE IF NOT EXISTS "monetized_feed_settings" (
  guild_id text PRIMARY KEY,
  owner_id text NOT NULL,
  source_enabled_at timestamptz,
  receive_channel_id text,
  receive_enabled_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT monetized_feed_settings_receive_state CHECK ((receive_channel_id IS NULL) = (receive_enabled_at IS NULL))
);
CREATE TABLE IF NOT EXISTS "monetized_feed_outbox" (
  id serial PRIMARY KEY,
  call_id integer NOT NULL,
  source_guild_id text NOT NULL,
  source_channel_id text NOT NULL,
  source_owner_id text NOT NULL,
  destination_guild_id text NOT NULL,
  destination_channel_id text NOT NULL,
  destination_owner_id text NOT NULL,
  payload jsonb NOT NULL,
  called_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  message_id text,
  reason text,
  CONSTRAINT monetized_feed_outbox_attempts CHECK (attempts >= 0),
  CONSTRAINT monetized_feed_outbox_status CHECK (status IN ('pending', 'sending', 'sent', 'canceled', 'failed', 'uncertain'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "monetized_feed_outbox_destination_unique" ON "monetized_feed_outbox" USING btree (call_id, destination_guild_id);
CREATE INDEX IF NOT EXISTS "monetized_feed_outbox_pending_idx" ON "monetized_feed_outbox" USING btree (status, next_attempt_at);
COMMIT;
