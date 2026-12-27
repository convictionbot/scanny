BEGIN;
CREATE TABLE IF NOT EXISTS "scanny_provider_starts" (
  id serial PRIMARY KEY,
  lane text NOT NULL,
  community text NOT NULL,
  principal text NOT NULL,
  started_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS "scanny_provider_window_idx" ON "scanny_provider_starts" USING btree (lane, started_at);
COMMIT;
