BEGIN;
CREATE TABLE IF NOT EXISTS "telegram_login_challenges" (
  "start_hash" text PRIMARY KEY NOT NULL,
  "browser_hash" text NOT NULL,
  "origin" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "telegram_user_id" text,
  "telegram_username" text,
  "proof_hash" text,
  "consumed_at" timestamp with time zone
);
CREATE UNIQUE INDEX IF NOT EXISTS "telegram_login_challenges_browser_unique" ON "telegram_login_challenges" USING btree ("browser_hash");
CREATE INDEX IF NOT EXISTS "telegram_login_challenges_expiry_idx" ON "telegram_login_challenges" USING btree ("expires_at");
COMMIT;
