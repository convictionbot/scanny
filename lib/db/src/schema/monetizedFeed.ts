import { pgTable, serial, text, integer, jsonb, timestamp, uniqueIndex, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// Only installed Discord guild owners may set these opt-ins. NULL timestamps
// mean disabled; enabling after the call never authorizes retroactive delivery.
export const monetizedFeedSettingsTable = pgTable("monetized_feed_settings", {
  guildId: text("guild_id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  sourceEnabledAt: timestamp("source_enabled_at", { withTimezone: true }),
  receiveChannelId: text("receive_channel_id"),
  receiveEnabledAt: timestamp("receive_enabled_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => ({
  receiveState: check("monetized_feed_settings_receive_state", sql`(${table.receiveChannelId} IS NULL) = (${table.receiveEnabledAt} IS NULL)`),
}));

// Internal routing IDs never appear in the public card. payload contains only
// allowlisted, public token facts, never the private team event.
export const monetizedFeedOutboxTable = pgTable("monetized_feed_outbox", {
  id: serial("id").primaryKey(),
  callId: integer("call_id").notNull(),
  sourceGuildId: text("source_guild_id").notNull(),
  sourceChannelId: text("source_channel_id").notNull(),
  sourceOwnerId: text("source_owner_id").notNull(),
  destinationGuildId: text("destination_guild_id").notNull(),
  destinationChannelId: text("destination_channel_id").notNull(),
  destinationOwnerId: text("destination_owner_id").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  calledAt: timestamp("called_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  messageId: text("message_id"),
  reason: text("reason"),
}, table => ({
  oneDestination: uniqueIndex("monetized_feed_outbox_destination_unique").on(table.callId, table.destinationGuildId),
  pending: index("monetized_feed_outbox_pending_idx").on(table.status, table.nextAttemptAt),
  attempts: check("monetized_feed_outbox_attempts", sql`${table.attempts} >= 0`),
  validStatus: check("monetized_feed_outbox_status", sql`${table.status} IN ('pending', 'sending', 'sent', 'canceled', 'failed', 'uncertain')`),
}));
