-- Additive only. Historical calls, qualification, and standings stay untouched.
BEGIN;
CREATE TABLE IF NOT EXISTS "call_previews" (
  id serial PRIMARY KEY,
  platform text NOT NULL,
  source_event_id text NOT NULL,
  sender_id text NOT NULL,
  guild_id text NOT NULL,
  channel_id text NOT NULL,
  mint text NOT NULL,
  chat_ca_attribution boolean NOT NULL DEFAULT false,
  scan jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  call_id integer,
  CONSTRAINT call_previews_state_check CHECK ((call_id IS NULL) = (submitted_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "call_previews_source_unique" ON "call_previews" USING btree (platform, guild_id, channel_id, source_event_id);
CREATE UNIQUE INDEX IF NOT EXISTS "call_previews_call_unique" ON "call_previews" USING btree (call_id);
CREATE INDEX IF NOT EXISTS "call_previews_sender_time_idx" ON "call_previews" USING btree (sender_id, submitted_at);
COMMIT;
