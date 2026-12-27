BEGIN;
CREATE TABLE IF NOT EXISTS "telegram_position_link_challenges" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"wallet_address" text NOT NULL,
	"created_by_principal" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"telegram_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "user_wallet_link_challenges" (
	"nonce" text PRIMARY KEY NOT NULL,
	"wallet_address" text NOT NULL,
	"discord_user_id" text NOT NULL,
	"discord_username" text,
	"message" text NOT NULL,
	"origin" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "user_wallet_links" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"provider_user_id" text NOT NULL,
	"provider_username" text,
	"wallet_address" text NOT NULL,
	"verified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_wallet_links_provider_check" CHECK ("user_wallet_links"."provider" in ('wallet', 'discord', 'telegram'))
);
CREATE TABLE IF NOT EXISTS "user_wallet_trades" (
	"id" serial PRIMARY KEY NOT NULL,
	"wallet_address" text NOT NULL,
	"transaction_signature" text NOT NULL,
	"slot" bigint,
	"block_time" timestamp NOT NULL,
	"side" text NOT NULL,
	"mint" text NOT NULL,
	"token_amount" double precision NOT NULL,
	"quote_asset" text NOT NULL,
	"quote_amount" double precision NOT NULL,
	"quote_usd" double precision,
	"effective_price_usd" double precision,
	"fee_lamports" bigint DEFAULT 0 NOT NULL,
	"dex_programs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"raw_deltas" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_wallet_trades_side_check" CHECK ("user_wallet_trades"."side" in ('buy', 'sell'))
);
CREATE TABLE IF NOT EXISTS "user_wallet_watcher_state" (
	"wallet_address" text PRIMARY KEY NOT NULL,
	"last_signature" text,
	"backfill_completed" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "telegram_position_link_challenges_active_principal" ON "telegram_position_link_challenges" USING btree ("created_by_principal") WHERE "telegram_position_link_challenges"."consumed_at" is null;
CREATE INDEX IF NOT EXISTS "telegram_position_link_challenges_expiry_idx" ON "telegram_position_link_challenges" USING btree ("expires_at");
CREATE UNIQUE INDEX IF NOT EXISTS "user_wallet_link_challenges_active_principal" ON "user_wallet_link_challenges" USING btree ("discord_user_id") WHERE "user_wallet_link_challenges"."consumed_at" is null;
CREATE INDEX IF NOT EXISTS "user_wallet_link_challenges_principal_expiry_idx" ON "user_wallet_link_challenges" USING btree ("discord_user_id","expires_at");
CREATE UNIQUE INDEX IF NOT EXISTS "user_wallet_links_provider_user_unique" ON "user_wallet_links" USING btree ("provider","provider_user_id");
CREATE INDEX IF NOT EXISTS "user_wallet_links_wallet_idx" ON "user_wallet_links" USING btree ("wallet_address");
CREATE UNIQUE INDEX IF NOT EXISTS "user_wallet_trades_wallet_tx_mint_side_unique" ON "user_wallet_trades" USING btree ("wallet_address","transaction_signature","mint","side");
CREATE INDEX IF NOT EXISTS "user_wallet_trades_wallet_block_time_idx" ON "user_wallet_trades" USING btree ("wallet_address","block_time");

CREATE TABLE IF NOT EXISTS "community_feature_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" text NOT NULL,
	"community_id" text NOT NULL,
	"features" jsonb DEFAULT '{"pnl":true,"scan":true,"autoScan":true,"callerStatus":true}'::jsonb NOT NULL,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "telegram_community_link_challenges" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"owner_principal" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "telegram_community_links" (
	"chat_id" text PRIMARY KEY NOT NULL,
	"community_id" text NOT NULL,
	"title" text NOT NULL,
	"chat_type" text NOT NULL,
	"owner_principal" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telegram_community_links_community_id_unique" UNIQUE("community_id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "community_feature_settings_platform_id_unique" ON "community_feature_settings" USING btree ("platform","community_id");
COMMIT;
