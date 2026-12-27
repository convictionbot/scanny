BEGIN;
CREATE TABLE IF NOT EXISTS "scanny_access_events" (
  id serial PRIMARY KEY,
  subject text NOT NULL,
  banned boolean NOT NULL,
  actor text NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "scanny_subject_idx" ON "scanny_access_events" USING btree (subject, id);

CREATE TABLE IF NOT EXISTS "scanny_requests" (
  delivery text PRIMARY KEY,
  sender text NOT NULL,
  mint text NOT NULL,
  action text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "scanny_sender_idx" ON "scanny_requests" USING btree (sender, created_at);
CREATE INDEX IF NOT EXISTS "scanny_mint_idx" ON "scanny_requests" USING btree (mint, created_at);
CREATE INDEX IF NOT EXISTS "scanny_expiry_idx" ON "scanny_requests" USING btree (created_at);
COMMIT;
